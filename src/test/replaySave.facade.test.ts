import { jest, describe, test, expect, beforeEach } from '@jest/globals';

type AsyncFn = (...args: any[]) => Promise<any>;

const calls: string[] = [];
const transaction = jest.fn<AsyncFn>(async () => ({ replayCode: 'RPY-1' }));
const getRawData = jest.fn<AsyncFn>();
const lookupMatch = jest.fn<AsyncFn>();
const check = jest.fn<AsyncFn>();
const mapReplayParticipants = jest.fn<AsyncFn>(async () => undefined);
const services: Record<string, Record<string, AsyncFn>> = {
  guild: {},
  replay: {},
  riotAccount: {},
  customMatch: {},
  matchParticipant: {},
  competitionTeam: {},
  mmrMetric: {},
  guildMember: {},
};

jest.unstable_mockModule('../database/connectionPool.js', () => ({ db: { transaction } }));
jest.unstable_mockModule('../services/guild.service.js', () => ({
  guildService: services.guild,
}));
services.replay.getRawData = getRawData;
jest.unstable_mockModule('../services/replay.service.js', () => ({
  replayService: services.replay,
}));
jest.unstable_mockModule('../services/riotAccount.service.js', () => ({
  riotAccountService: services.riotAccount,
}));
jest.unstable_mockModule('../services/customMatch.service.js', () => ({
  customMatchService: services.customMatch,
}));
jest.unstable_mockModule('../services/matchParticipant.service.js', () => ({
  matchParticipantService: services.matchParticipant,
}));
jest.unstable_mockModule('../services/competitionTeam.service.js', () => ({
  competitionTeamService: services.competitionTeam,
}));
jest.unstable_mockModule('../services/mmrMetric.service.js', () => ({
  mmrMetricService: services.mmrMetric,
}));
jest.unstable_mockModule('../services/guildMember.service.js', () => ({
  guildMemberService: services.guildMember,
}));
jest.unstable_mockModule('../services/riotPuuidMap.service.js', () => ({
  riotPuuidMapService: { mapReplayParticipants },
}));

const gameMode = await import('../services/replayGameMode.service.js');
jest.unstable_mockModule('../services/replayGameMode.service.js', () => ({
  ...gameMode,
  replayGameModeService: {
    lookupMatch,
    check,
    isRejected: gameMode.replayGameModeService.isRejected,
  },
}));

const { replaySaveFacade } = await import('../facade/replaySave.facade.js');

const fileData = {
  fileName: 'KR-8409716056',
  fileUrl: 'https://cdn.discordapp.com/attachments/1/2/KR-8409716056.rofl',
  createUser: 'user',
  guild: { id: 'g1' },
} as any;

describe('allSave — 게임 모드 검증', () => {
  beforeEach(() => {
    calls.length = 0;
    lookupMatch.mockImplementation(async () => {
      calls.push('lookup');
      return { result: 'not_found', matchId: 'KR_8409716056' };
    });
    getRawData.mockImplementation(async () => {
      calls.push('download');
      return { rawData: [], patchVersion: '26.20' };
    });
    check.mockImplementation(async (_stats: unknown, lookup: () => Promise<{ result: string }>) => {
      return (await lookup()).result;
    });
  });

  test('조회를 다운로드보다 먼저 띄우고, 봇이 보낸 파일명 그대로 넘긴다', async () => {
    await replaySaveFacade.allSave(fileData, 'bot.replayUpload');
    expect(calls).toEqual(['lookup', 'download']);
    expect(lookupMatch).toHaveBeenCalledWith('KR-8409716056', 'bot.replayUpload');
  });

  test.each(['aram', 'matched'])(
    '%s면 트랜잭션을 열지 않고 unsupported-game-mode 400',
    async (result) => {
      check.mockResolvedValue(result);
      await expect(replaySaveFacade.allSave(fileData, 'bot.replayUpload')).rejects.toMatchObject({
        status: 400,
        type: 'unsupported-game-mode',
      });
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  test.each(['not_matched', 'not_found', 'lookup_failed', 'no_match_id'])(
    '%s면 그대로 저장한다',
    async (result) => {
      check.mockResolvedValue(result);
      await replaySaveFacade.allSave(fileData, 'bot.replayUpload');
      expect(transaction).toHaveBeenCalledTimes(1);
    },
  );

  test('다운로드가 실패하면 그 에러가 그대로 나간다', async () => {
    getRawData.mockRejectedValue(new Error('cdn 504'));
    await expect(replaySaveFacade.allSave(fileData, 'bot.replayUpload')).rejects.toThrow('cdn 504');
    expect(check).not.toHaveBeenCalled();
  });
});

describe('저장 뒤 puuid 매핑', () => {
  const rawData = [
    { PUUID: 'p1', RIOT_ID_GAME_NAME: 'Faker', RIOT_ID_TAG_LINE: 'KR1' },
    { PUUID: 'p2', RIOT_ID_GAME_NAME: 'Chovy', RIOT_ID_TAG_LINE: 'KR2' },
  ];
  const save = () =>
    replaySaveFacade.webSave(rawData, 'f.rofl', 'g1', '1', undefined, 'nick', '26.1');

  beforeEach(() => {
    calls.length = 0;
    mapReplayParticipants.mockReset().mockImplementation(async () => {
      calls.push('map');
    });
    transaction.mockReset().mockImplementation(async (run: AsyncFn) => {
      const result = await run({});
      calls.push('commit');
      return result;
    });
    services.guild.upsertGuild = async () => undefined;
    services.replay.replaySave = async () => ({ replayCode: 'RPY-1', guildId: 'g1' });
    services.riotAccount.upsertRiotAccount = async () => ['p2'];
    services.riotAccount.findRiotAccountsByPuuids = async () => [
      { puuid: 'p1', playerCode: 'PLR_1' },
      { puuid: 'p2', playerCode: 'PLR_2' },
    ];
    services.customMatch.insertCustomMatch = async () => ({ createDate: new Date() });
    services.matchParticipant.insertMatchParticipants = async () => [];
    services.competitionTeam.tryAutoAssignMatchTeams = async () => null;
    services.guildMember.insertGuildMember = async () => undefined;
    services.mmrMetric.buildMetricRows = async () => [];
    services.mmrMetric.insertMetrics = async () => undefined;
  });

  test('커밋한 뒤 참가자 라이엇 ID와 이번에 이름이 바뀐 puuid를 넘긴다', async () => {
    await save();

    expect(calls).toEqual(['commit', 'map']);
    expect(mapReplayParticipants).toHaveBeenCalledWith(
      [
        { puuid: 'p1', riotName: 'Faker', riotTag: 'KR1' },
        { puuid: 'p2', riotName: 'Chovy', riotTag: 'KR2' },
      ],
      new Set(['p2']),
    );
  });

  test('봇 업로드도 커밋한 뒤 매핑한다', async () => {
    lookupMatch.mockResolvedValue({ result: 'not_found', matchId: 'KR_1' });
    check.mockResolvedValue('not_found');
    getRawData.mockReset().mockResolvedValue({ rawData, patchVersion: '26.1' });

    await replaySaveFacade.allSave(fileData, 'bot.replayUpload');

    expect(calls).toEqual(['commit', 'map']);
    expect(mapReplayParticipants).toHaveBeenCalledWith(expect.any(Array), new Set(['p2']));
  });

  test('매핑이 실패해도 업로드는 성공한다', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mapReplayParticipants.mockRejectedValue(new Error('riot down'));

    await expect(save()).resolves.toMatchObject({ replayCode: 'RPY-1' });
  });

  test('저장이 롤백되면 매핑하지 않는다', async () => {
    services.customMatch.insertCustomMatch = async () => {
      throw new Error('db');
    };

    await expect(save()).rejects.toThrow('db');
    expect(mapReplayParticipants).not.toHaveBeenCalled();
  });
});
