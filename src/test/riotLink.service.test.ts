import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { SystemError } from '../types/error.js';

type Call = { op: string; inTx: boolean; args: Record<string, unknown[]> };

let queue: unknown[] = [];
let calls: Call[] = [];

const CHAIN_METHODS = [
  'from',
  'innerJoin',
  'where',
  'orderBy',
  'limit',
  'values',
  'set',
  'onConflictDoUpdate',
  'returning',
];

const start = (op: string, inTx: boolean) => (first?: unknown) => {
  const args: Record<string, unknown[]> = { [op]: [first] };
  calls.push({ op, inTx, args });
  const builder: Record<string, unknown> = {};
  CHAIN_METHODS.forEach((m) => {
    builder[m] = (...received: unknown[]) => {
      // 조인은 여러 번 불리므로 [테이블, 조건] 쌍을 순서대로 쌓는다.
      args[m] = m === 'innerJoin' ? [...(args[m] ?? []), received] : received;
      return builder;
    };
  });
  builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    const next = queue.length > 0 ? queue.shift() : [];
    return (next instanceof Error ? Promise.reject(next) : Promise.resolve(next)).then(
      resolve,
      reject,
    );
  };
  return builder;
};

const builders = (inTx: boolean) => ({
  select: start('select', inTx),
  insert: start('insert', inTx),
  update: start('update', inTx),
  delete: start('delete', inTx),
});

jest.unstable_mockModule('../database/connectionPool.js', () => ({
  db: {
    ...builders(false),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(builders(true)),
  },
}));

const getAccountByRiotId =
  jest.fn<(name: string, tag: string, caller: string, options: unknown) => Promise<unknown>>();
const getAccountByPuuid =
  jest.fn<(puuid: string, caller: string, options: unknown) => Promise<unknown>>();
const getSummonerByPuuid =
  jest.fn<(puuid: string, caller: string, options: unknown) => Promise<unknown>>();
const getLeagueEntriesByPuuid =
  jest.fn<(puuid: string, caller: string, options: unknown) => Promise<unknown>>();
const getPlayerChallenges =
  jest.fn<(puuid: string, caller: string, options: unknown) => Promise<unknown>>();
jest.unstable_mockModule('../clients/riot/index.js', () => ({
  getAccountByRiotId,
  getAccountByPuuid,
  getSummonerByPuuid,
  getLeagueEntriesByPuuid,
  getPlayerChallenges,
}));

const { RiotLinkService, pickChallengeIcon, toRiotRank } = await import(
  '../services/riotLink.service.js'
);
const { RiotCallLimiter } = await import('../utils/riotCallLimiter.js');
const { CHALLENGE_ICONS } = await import('../types/riotLink.js');
const { riotAccount, riotLink } = await import('../database/schema.js');

const dialect = new PgDialect();
const render = (chunk: unknown) => dialect.sqlToQuery(sql`${chunk as SQL}`);

const ALREADY_LINKED = 'This Riot account is already linked to another user. Contact an admin';
const account = { puuid: 'enc-puuid', gameName: 'Hide on bush', tagLine: 'KR1' };
const summoner = (profileIconId: number) => ({
  puuid: 'enc-puuid',
  profileIconId,
  summonerLevel: 500,
});
const input = {
  riotName: 'hide on bush',
  riotTag: 'kr1',
  mainPosition: 'MID' as const,
  subPositions: ['TOP' as const],
};
const uniqueViolation = () => Object.assign(new Error('dup'), { cause: { code: '23505' } });
const roomy = () => new RiotCallLimiter(100, 'limit');

let service: InstanceType<typeof RiotLinkService>;

beforeEach(() => {
  queue = [];
  calls = [];
  getAccountByRiotId.mockReset().mockResolvedValue(account);
  getAccountByPuuid
    .mockReset()
    .mockImplementation(async (puuid) => ({ puuid, gameName: 'Hide on bush', tagLine: 'KR1' }));
  getSummonerByPuuid.mockReset().mockResolvedValue(summoner(5));
  // 티어 조회는 연동 성공 뒤 조용히 실패해도 되는 부가 단계라, 따로 다루는 테스트 밖에서는 실패시켜 DB 호출 순서를 단순하게 둔다.
  getLeagueEntriesByPuuid.mockReset().mockRejectedValue(new Error('rank not mocked'));
  getPlayerChallenges.mockReset().mockResolvedValue({ challenges: [] });
  service = new RiotLinkService(roomy(), roomy());
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('인증 아이콘 선택', () => {
  const all = [...CHALLENGE_ICONS.keys()];

  test('지정 후보는 서로 헷갈리지 않게 고른 기본 아이콘 10개다', () => {
    expect(all).toEqual([4, 6, 7, 8, 9, 18, 19, 20, 21, 28]);
    expect(CHALLENGE_ICONS.get(8)).toBe('고대 골렘 아이콘');
  });

  test('현재 아이콘과 남이 받아 둔 아이콘은 고르지 않는다', () => {
    const taken = [4, 7, 28];
    const picked = new Set(all.map((_, r) => pickChallengeIcon(8, taken, (n) => r % n)));

    expect([...picked].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
      all.filter((i) => i !== 8 && !taken.includes(i)),
    );
  });

  test('현재 아이콘이 후보가 아니면 10개 모두 후보', () => {
    const picked = new Set(all.map((_, r) => pickChallengeIcon(4000, [], () => r)));
    expect(picked.size).toBe(10);
  });

  test('후보가 없으면 null', () => {
    expect(pickChallengeIcon(all[0], all.slice(1))).toBeNull();
  });
});

describe('Riot 호출 제한', () => {
  test('키별 1분 창, 넘으면 지정한 message로 429', () => {
    const limiter = new RiotCallLimiter(2, 'busy');
    limiter.consume('u', 0);
    limiter.consume('u', 1000);

    expect(() => limiter.consume('u', 2000)).toThrow(
      expect.objectContaining({ status: 429, message: 'busy' }),
    );
    expect(() => limiter.consume('other', 2000)).not.toThrow();
    expect(() => limiter.consume('u', 60_001)).not.toThrow();
  });

  test('1분 넘게 조용한 키는 지운다', () => {
    const limiter = new RiotCallLimiter(5, 'busy');
    limiter.consume('a', 0);
    limiter.consume('b', 61_000);

    expect((limiter as unknown as { calls: Map<string, number[]> }).calls.has('a')).toBe(false);
  });

  test('회원별 제한에 걸리면 Riot을 부르지 않는다', async () => {
    const limited = new RiotLinkService(new RiotCallLimiter(0, 'member'), roomy());

    await expect(limited.lookup('u', input)).rejects.toMatchObject({
      status: 429,
      message: 'member',
    });
    expect(getAccountByRiotId).not.toHaveBeenCalled();
  });

  test('전체 제한은 회원이 달라도 함께 센다', async () => {
    const shared = new RiotLinkService(roomy(), new RiotCallLimiter(1, 'global'));

    await shared.lookup('a', input);

    await expect(shared.lookup('b', { ...input, riotName: 'someone else' })).rejects.toMatchObject({
      status: 429,
      message: 'global',
    });
    expect(getAccountByRiotId).toHaveBeenCalledTimes(1);
  });
});

describe('계정 확인과 Riot 오류', () => {
  test('Riot이 돌려준 정확한 이름·태그를 주고, 429를 기다리지 않게 부른다', async () => {
    await expect(service.lookup('u', input)).resolves.toEqual({
      riotName: 'Hide on bush',
      riotTag: 'KR1',
      profileIconId: 5,
      summonerLevel: 500,
    });
    expect(getAccountByRiotId).toHaveBeenCalledWith('hide on bush', 'kr1', 'riotLink', {
      maxRateLimitRetry: 0,
    });
    expect(getSummonerByPuuid).toHaveBeenCalledWith('enc-puuid', 'riotLink', {
      maxRateLimitRetry: 0,
    });
  });

  test('같은 라이엇 ID(대소문자 무시)는 1분간 재사용하고 호출 제한도 쓰지 않는다', async () => {
    const once = new RiotLinkService(new RiotCallLimiter(1, 'member'), roomy());

    await once.lookup('u', input);
    await expect(
      once.lookup('u', { ...input, riotName: 'HIDE ON BUSH', riotTag: 'KR1' }),
    ).resolves.toMatchObject({ riotName: 'Hide on bush' });

    expect(getAccountByRiotId).toHaveBeenCalledTimes(1);
  });

  test('실패한 조회는 재사용하지 않는다', async () => {
    getAccountByRiotId.mockRejectedValueOnce(
      new SystemError('x', 502, { code: 'riot_upstream_503' }),
    );

    await expect(service.lookup('u', input)).rejects.toMatchObject({ status: 503 });
    await expect(service.lookup('u', input)).resolves.toMatchObject({ riotName: 'Hide on bush' });
  });

  test.each([
    ['riot_upstream_404', 502, 404, 'Riot account not found'],
    ['riot_upstream_400', 502, 404, 'Riot account not found'],
    ['riot_upstream_429', 502, 429, 'Riot API is busy. Try again in a minute'],
    ['riot_upstream_403', 502, 503, 'Riot API is unavailable. Try again later'],
    ['riot_upstream_503', 502, 503, 'Riot API is unavailable. Try again later'],
    [undefined, 504, 503, 'Riot API is unavailable. Try again later'],
  ])('%s(%s)는 message가 있는 %s로 바꾼다', async (code, status, expected, message) => {
    getAccountByRiotId.mockRejectedValue(new SystemError('x', status, { code }));

    await expect(service.lookup('u', input)).rejects.toMatchObject({ status: expected, message });
  });

  test('키 거부(401·403)는 에러 로그를 남긴다', async () => {
    getAccountByRiotId.mockRejectedValue(new SystemError('x', 502, { code: 'riot_upstream_401' }));

    await expect(service.lookup('u', input)).rejects.toMatchObject({ status: 503 });
    expect(console.error).toHaveBeenCalledWith('[riotLink] Riot API 키 거부', 'riot_upstream_401');
  });

  test('네트워크 오류도 message가 있는 503', async () => {
    getAccountByRiotId.mockRejectedValue(new TypeError('fetch failed'));

    await expect(service.lookup('u', input)).rejects.toMatchObject({ status: 503 });
  });

  test('설정 오류(Riot 키 없음)는 그대로 던진다', async () => {
    const config = new SystemError('RIOT_API_KEY 환경변수가 설정되지 않았습니다.', 500);
    getAccountByRiotId.mockRejectedValue(config);

    await expect(service.lookup('u', input)).rejects.toBe(config);
  });
});

describe('인증 시작', () => {
  const now = new Date('2026-12-02T00:00:00Z');

  test('만료된 인증을 치우고, 현재·남의 아이콘을 피해 10분 유효로 저장한다', async () => {
    queue = [[], [], [], [{ iconId: 4 }, { iconId: 6 }]];

    const result = await service.createChallenge('u', input, now);

    expect([4, 6]).not.toContain(result.iconId);
    expect([...CHALLENGE_ICONS.keys()]).toContain(result.iconId);
    expect(result.iconName).toMatch(/ 아이콘$/);
    expect(result.expiresDate).toEqual(new Date('2026-12-02T00:10:00Z'));
    const [linkedCheck, previous, cleanup, taken, insert] = calls;
    expect(render(linkedCheck.args.where[0]).params).toEqual(['enc-puuid', 'u']);
    expect(render(previous.args.where[0])).toMatchObject({
      sql: '("riot_link_challenge"."discord_member_id" = $1 and "riot_link_challenge"."api_puuid" = $2)',
      params: ['u', 'enc-puuid'],
    });
    expect(cleanup.op).toBe('delete');
    expect(render(cleanup.args.where[0]).params).toEqual(['enc-puuid', now.toISOString()]);
    expect(render(taken.args.where[0]).sql).toContain(
      '"riot_link_challenge"."discord_member_id" <> $',
    );
    expect(insert.args.values[0]).toMatchObject({
      discordMemberId: 'u',
      apiPuuid: 'enc-puuid',
      iconId: result.iconId,
      // 지정 아이콘으로 바꾸기 전 아이콘을 남겨 연동 때 옮긴다.
      profileIconId: 5,
      lastCheckedDate: null,
      mainPosition: 'MID',
      subPositions: ['TOP'],
    });
  });

  test('이미 다른 사람에게 연동된 계정이면 인증을 만들지 않고 409', async () => {
    queue = [[{ discordMemberId: 'other' }]];

    await expect(service.createChallenge('u', input, now)).rejects.toMatchObject({
      status: 409,
      message: ALREADY_LINKED,
    });
    expect(calls.map((c) => c.op)).toEqual(['select']);
  });

  test('계정 확인 캐시를 쓰지 않고 지금 아이콘을 다시 조회한다', async () => {
    await service.lookup('u', input);
    queue = [[], [], [], []];

    await service.createChallenge('u', input, now);

    expect(getSummonerByPuuid).toHaveBeenCalledTimes(2);
  });

  test('남은 아이콘이 없으면 저장하지 않고 409', async () => {
    queue = [[], [], [], [...CHALLENGE_ICONS.keys()].map((iconId) => ({ iconId }))];

    await expect(service.createChallenge('u', input, now)).rejects.toMatchObject({ status: 409 });
    expect(calls.map((c) => c.op)).toEqual(['select', 'select', 'delete', 'select']);
  });

  test('지난 인증 아이콘으로 바꿔 둔 채 다시 시작하면 지난번에 남긴 원래 아이콘을 이어받는다', async () => {
    queue = [[], [{ iconId: 5, profileIconId: 1234 }], [], []];

    await service.createChallenge('u', input, now);

    expect(calls[4].args.values[0]).toMatchObject({ profileIconId: 1234 });
  });

  test('지난 인증 아이콘과 지금 아이콘이 다르면 지금 아이콘을 원래 아이콘으로 본다', async () => {
    queue = [[], [{ iconId: 7, profileIconId: 1234 }], [], []];

    await service.createChallenge('u', input, now);

    expect(calls[4].args.values[0]).toMatchObject({ profileIconId: 5 });
  });

  test('동시에 같은 아이콘이 잡히면(유니크 위반) 409', async () => {
    queue = [[], [], [], [], uniqueViolation()];

    await expect(service.createChallenge('u', input, now)).rejects.toMatchObject({
      status: 409,
      message: 'Another verification just started for this account. Try again',
    });
  });
});

describe('인증 확인', () => {
  const now = new Date('2026-12-02T00:05:00Z');
  const challenge = {
    discordMemberId: 'u',
    apiPuuid: 'enc-puuid',
    riotName: 'Hide on bush',
    riotNameTag: 'KR1',
    mainPosition: 'MID',
    subPositions: ['TOP'],
    iconId: 7,
    profileIconId: 12,
    expiresDate: new Date('2026-12-02T00:10:00Z'),
    createDate: new Date('2026-12-02T00:00:00Z'),
  };
  const view = {
    riotName: 'Hide on bush',
    riotTag: 'KR1',
    mainPosition: 'MID',
    subPositions: ['TOP'],
    verifiedDate: now,
    profileIconId: 12,
  };

  test('인증 대기가 없으면 제한도 쓰지 않고 Riot도 부르지 않고 404', async () => {
    const limited = new RiotLinkService(new RiotCallLimiter(0, 'member'), roomy());
    queue = [[]];

    await expect(limited.verify('u', now)).rejects.toMatchObject({ status: 404 });
    expect(getSummonerByPuuid).not.toHaveBeenCalled();
  });

  test('만료됐으면 만료된 것만 지우고 404', async () => {
    queue = [[{ ...challenge, expiresDate: now }]];

    await expect(service.verify('u', now)).rejects.toMatchObject({ status: 404 });
    expect(calls.map((c) => c.op)).toEqual(['select', 'delete']);
    expect(render(calls[1].args.where[0]).sql).toContain(
      '"riot_link_challenge"."expires_date" <= $',
    );
  });

  test('아이콘이 다르면 409, 연동은 건드리지 않는다', async () => {
    queue = [[challenge]];

    await expect(service.verify('u', now)).rejects.toMatchObject({
      status: 409,
      message: 'Profile icon does not match (expected 7)',
    });
    expect(calls.map((c) => c.op)).toEqual(['select']);
  });

  test('성공하면 라이엇 ID로 찾은 player_code와 저장하고, 이 계정의 인증을 모두 끝낸다', async () => {
    queue = [[challenge], [{ playerCode: 'PLR_000001' }], [{ discordMemberId: 'u' }], [view], []];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await expect(service.verify('u', now)).resolves.toEqual(view);

    const findCode = render(calls[1].args.where[0]);
    expect(findCode.sql).toContain('lower("riot_account"."riot_name") = lower($1)');
    expect(findCode.sql).toContain(
      'NOT EXISTS (SELECT 1 FROM "riot_link" WHERE "riot_link"."player_code" = "riot_account"."player_code" AND "riot_link"."discord_member_id" <> $4)',
    );
    expect(findCode.params).toEqual(['Hide on bush', 'KR1', false, 'u']);
    const txCalls = calls.filter((c) => c.inTx);
    expect(txCalls.map((c) => c.op)).toEqual(['delete', 'insert', 'delete']);
    const claim = render(txCalls[0].args.where[0]);
    expect(claim.sql).toBe(
      '("riot_link_challenge"."discord_member_id" = $1 and "riot_link_challenge"."api_puuid" = $2 and "riot_link_challenge"."create_date" = $3)',
    );
    expect(claim.params).toEqual(['u', 'enc-puuid', challenge.createDate.toISOString()]);
    expect(txCalls[1].args.values[0]).toMatchObject({
      discordMemberId: 'u',
      apiPuuid: 'enc-puuid',
      playerCode: 'PLR_000001',
      profileIconId: 12,
      verifiedDate: now,
    });
    expect(txCalls[1].args.returning[0]).toMatchObject({ profileIconId: riotLink.profileIconId });
    const conflictSet = (txCalls[1].args.onConflictDoUpdate[0] as { set: Record<string, unknown> })
      .set;
    // 같은 계정을 다시 인증하면 이미 정해진 기록을 바꾸지 않는다.
    expect(render(conflictSet.playerCode).sql).toBe(
      'COALESCE(CASE WHEN "riot_link"."api_puuid" = excluded.api_puuid THEN "riot_link"."player_code" END, excluded.player_code)',
    );
    const clearChallenges = render(txCalls[2].args.where[0]);
    expect(clearChallenges.sql).toBe('"riot_link_challenge"."api_puuid" = $1');
    expect(clearChallenges.params).toEqual(['enc-puuid']);
  });

  test('같은 이름의 우리 계정이 여럿이면 player_code를 고르지 않는다', async () => {
    queue = [
      [challenge],
      [{ playerCode: 'PLR_A' }, { playerCode: 'PLR_B' }],
      [{ discordMemberId: 'u' }],
      [view],
      [],
    ];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await service.verify('u', now);

    expect(calls.find((c) => c.op === 'insert')?.args.values[0]).toMatchObject({
      playerCode: null,
    });
  });

  test('백그라운드 확인이 먼저 끝냈으면 저장된 연동을 그대로 돌려준다', async () => {
    queue = [[challenge], [], [], [view]];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await expect(service.verify('u', now)).resolves.toEqual(view);
    expect(calls.some((c) => c.op === 'insert')).toBe(false);
    const fallback = render(calls[calls.length - 1].args.where[0]);
    expect(fallback.sql).toContain('"riot_link"."verified_date" >= $3');
    expect(fallback.params[2]).toBe(challenge.createDate.toISOString());
  });

  test('인증 행이 그사이 사라졌고 연동도 없으면(새로 시작 등) 404', async () => {
    queue = [[challenge], [], [], []];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await expect(service.verify('u', now)).rejects.toMatchObject({ status: 404 });
  });

  test('찾은 기록을 그사이 다른 연동이 가져갔으면 기록 없이 연동한다', async () => {
    const taken = Object.assign(new Error('dup'), {
      cause: { code: '23505', constraint: 'uq_riot_link_player_code' },
    });
    queue = [
      [challenge],
      [{ playerCode: 'PLR_000001' }],
      [{ discordMemberId: 'u' }],
      taken,
      [{ discordMemberId: 'u' }],
      [view],
      [],
    ];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await expect(service.verify('u', now)).resolves.toEqual(view);

    const inserts = calls.filter((c) => c.op === 'insert');
    expect(inserts.map((c) => (c.args.values[0] as { playerCode: unknown }).playerCode)).toEqual([
      'PLR_000001',
      null,
    ]);
  });

  test('기록 없이 다시 시도해도 같은 계정을 다른 사람이 먼저 연동했으면 409 이미 연동됨', async () => {
    const violation = (constraint: string) =>
      Object.assign(new Error('dup'), { cause: { code: '23505', constraint } });
    queue = [
      [challenge],
      [{ playerCode: 'PLR_000001' }],
      [{ discordMemberId: 'u' }],
      violation('uq_riot_link_player_code'),
      [{ discordMemberId: 'u' }],
      violation('riot_link_api_puuid_key'),
    ];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await expect(service.verify('u', now)).rejects.toMatchObject({
      status: 409,
      message: ALREADY_LINKED,
    });
    expect(calls.filter((c) => c.op === 'insert')).toHaveLength(2);
  });

  test('그사이 다른 사람이 먼저 연동했으면(유니크 위반) 409 이미 연동됨', async () => {
    queue = [[challenge], [], [{ discordMemberId: 'u' }], uniqueViolation()];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await expect(service.verify('u', now)).rejects.toMatchObject({
      status: 409,
      message: ALREADY_LINKED,
    });
  });
});

describe('백그라운드 인증 확인', () => {
  const now = new Date('2026-12-02T00:05:00Z');
  const pendingChallenge = (memberId: string, apiPuuid: string, iconId: number) => ({
    discordMemberId: memberId,
    apiPuuid,
    riotName: `name-${memberId}`,
    riotNameTag: 'KR1',
    mainPosition: 'MID',
    subPositions: [],
    iconId,
    expiresDate: new Date('2026-12-02T00:10:00Z'),
    createDate: new Date('2026-12-02T00:00:00Z'),
  });
  const linked = { riotName: 'x', riotTag: 'KR1', mainPosition: 'MID', subPositions: [] };

  test('만료된 인증은 지우고, 방금 만료된 것만 알린다', async () => {
    queue = [
      [
        { discordMemberId: 'a', riotName: 'A', riotTag: 'KR1', expiresDate: now },
        {
          discordMemberId: 'b',
          riotName: 'B',
          riotTag: 'KR1',
          expiresDate: new Date('2026-12-01T23:59:00Z'),
        },
      ],
      [],
    ];

    await expect(service.pollChallenges(now)).resolves.toEqual({
      verified: [],
      expired: [{ discordMemberId: 'a', riotName: 'A', riotTag: 'KR1' }],
    });
    expect(render(calls[0].args.where[0]).sql).toBe('"riot_link_challenge"."expires_date" <= $1');
    expect(render(calls[1].args.where[0]).sql).toBe('"riot_link_challenge"."expires_date" > $1');
    expect(render(calls[1].args.orderBy[0]).sql).toBe(
      '"riot_link_challenge"."last_checked_date" ASC NULLS FIRST',
    );
    expect(render(calls[1].args.orderBy[1]).sql).toBe('"riot_link_challenge"."create_date" asc');
    expect(calls[1].args.limit).toEqual([10]);
    expect(getSummonerByPuuid).not.toHaveBeenCalled();
  });

  test('아이콘이 맞는 인증만 연동하고 알린다. 버튼이 먼저 끝낸 건 알리지 않는다', async () => {
    queue = [
      [],
      [
        pendingChallenge('a', 'p-a', 3),
        pendingChallenge('b', 'p-b', 4),
        pendingChallenge('c', 'p-c', 5),
      ],
      [], // a: player_code
      [{ discordMemberId: 'a' }],
      [linked],
      [],
      [], // b: 확인 표시
      [], // c: player_code
      [], // c: 이미 처리됨
    ];
    getSummonerByPuuid.mockImplementation(async (puuid) =>
      summoner(({ 'p-a': 3, 'p-b': 9, 'p-c': 5 } as Record<string, number>)[puuid]),
    );

    await expect(service.pollChallenges(now)).resolves.toEqual({
      verified: [{ discordMemberId: 'a', riotName: 'name-a', riotTag: 'KR1' }],
      expired: [],
    });
    expect(getSummonerByPuuid).toHaveBeenCalledWith('p-a', 'job.riotLinkPolling', {
      maxRateLimitRetry: 0,
    });
    expect(calls.filter((c) => c.op === 'insert')).toHaveLength(1);
    // 아이콘이 맞은 a·c는 연동되며 지워지므로 아이콘이 다른 b만 확인 시각을 남긴다.
    const stamps = calls.filter((c) => c.op === 'update');
    expect(stamps.map((c) => c.args.set[0])).toEqual([{ lastCheckedDate: now }]);
    const stampWhere = render(stamps[0].args.where[0]);
    expect(stampWhere.sql).toBe(
      '("riot_link_challenge"."discord_member_id" = $1 and "riot_link_challenge"."create_date" = $2)',
    );
    expect(stampWhere.params).toEqual(['b', '2026-12-02T00:00:00.000Z']);
  });

  test('계정이 없어진 건만 건너뛰고, 한도 초과·장애·키 거부면 이번 회차를 멈춘다', async () => {
    queue = [
      [],
      [
        pendingChallenge('a', 'p-a', 3),
        pendingChallenge('b', 'p-b', 4),
        pendingChallenge('c', 'p-c', 5),
      ],
    ];
    getSummonerByPuuid
      .mockRejectedValueOnce(new SystemError('gone', 502, { code: 'riot_upstream_404' }))
      .mockRejectedValueOnce(new SystemError('busy', 502, { code: 'riot_upstream_429' }));

    await expect(service.pollChallenges(now)).resolves.toEqual({ verified: [], expired: [] });
    expect(getSummonerByPuuid).toHaveBeenCalledTimes(2);
    const stamps = calls.filter((c) => c.op === 'update');
    expect(stamps).toHaveLength(1);
    expect(render(stamps[0].args.where[0]).params[0]).toBe('a');
  });

  test.each([
    ['장애', new SystemError('down', 502, { code: 'riot_upstream_503' })],
    ['키 거부', new SystemError('denied', 502, { code: 'riot_upstream_403' })],
    ['타임아웃', new SystemError('timeout', 504)],
  ])('Riot %s면 첫 건에서 멈춘다', async (_label, error) => {
    queue = [[], [pendingChallenge('a', 'p-a', 3), pendingChallenge('b', 'p-b', 4)]];
    getSummonerByPuuid.mockRejectedValue(error);

    await service.pollChallenges(now);

    expect(getSummonerByPuuid).toHaveBeenCalledTimes(1);
  });

  test('그사이 다른 사람이 연동한 계정이면 그 인증을 지우고 다음 건을 계속 본다', async () => {
    queue = [
      [],
      [pendingChallenge('a', 'p-a', 3), pendingChallenge('b', 'p-b', 4)],
      [], // a: player_code
      [{ discordMemberId: 'a' }],
      uniqueViolation(),
      [], // a: 인증 삭제
      [], // b: player_code
      [{ discordMemberId: 'b' }],
      [linked],
      [],
    ];
    getSummonerByPuuid.mockImplementation(async (puuid) =>
      summoner(({ 'p-a': 3, 'p-b': 4 } as Record<string, number>)[puuid]),
    );

    await expect(service.pollChallenges(now)).resolves.toMatchObject({
      verified: [{ discordMemberId: 'b' }],
    });
    const cleanup = calls.find((c) => c.op === 'delete' && !c.inTx && calls.indexOf(c) > 1);
    const where = render(cleanup?.args.where[0]);
    expect(where.sql).toBe(
      '("riot_link_challenge"."discord_member_id" = $1 and "riot_link_challenge"."create_date" = $2)',
    );
    expect(where.params).toEqual(['a', '2026-12-02T00:00:00.000Z']);
  });

  test('확인 시각 기록이 실패해도 멈추지 않고 이번 회차에 연동한 건을 알린다', async () => {
    queue = [
      [],
      [pendingChallenge('a', 'p-a', 3), pendingChallenge('b', 'p-b', 4)],
      [], // a: player_code
      [{ discordMemberId: 'a' }],
      [linked],
      [],
      new Error('db down'), // b: 확인 표시
    ];
    getSummonerByPuuid.mockImplementation(async (puuid) =>
      summoner(({ 'p-a': 3, 'p-b': 9 } as Record<string, number>)[puuid]),
    );

    await expect(service.pollChallenges(now)).resolves.toMatchObject({
      verified: [{ discordMemberId: 'a' }],
    });
    expect(console.error).toHaveBeenCalledWith(
      '[riotLink] 인증 확인 시각 기록 실패',
      'b',
      expect.objectContaining({ message: 'db down' }),
    );
  });

  test('정확히 알림 창 경계(5분 전)에 만료된 건은 알리지 않는다', async () => {
    queue = [
      [
        {
          discordMemberId: 'a',
          riotName: 'A',
          riotTag: 'KR1',
          expiresDate: new Date('2026-12-02T00:00:00Z'),
        },
      ],
      [],
    ];

    await expect(service.pollChallenges(now)).resolves.toEqual({ verified: [], expired: [] });
  });
});

describe('티어', () => {
  const now = new Date('2026-12-02T05:00:00Z');
  const achievedTime = Date.parse('2023-03-03T11:44:04Z');
  const solo = (tier: string, rank: string, leaguePoints: number) => ({
    queueType: 'RANKED_SOLO_5x5',
    tier,
    rank,
    leaguePoints,
    wins: 1,
    losses: 1,
  });
  const ladder = (value: number) => ({
    challenges: [{ challengeId: 210004, level: 'MASTER', value, achievedTime }],
  });

  test('현재 솔랭과 도전과제의 역대 최고 티어를 합친다. 마스터 이상은 디비전이 없다', () => {
    expect(toRiotRank([solo('MASTER', 'I', 139)], ladder(1), now)).toEqual({
      soloTier: 'MASTER',
      soloDivision: null,
      soloLp: 139,
      peakTier: 'GRANDMASTER',
      peakAchievedDate: new Date(achievedTime),
      rankUpdateDate: now,
    });
    expect(toRiotRank([solo('DIAMOND', 'II', 40)], ladder(3), now)).toMatchObject({
      soloDivision: 'II',
      peakTier: 'DIAMOND',
    });
  });

  test('자유랭크만 했으면 솔랭은 비우고, 역대 최고는 도전과제대로', () => {
    const flex = { ...solo('GOLD', 'I', 10), queueType: 'RANKED_FLEX_SR' };
    expect(toRiotRank([flex], ladder(4), now)).toMatchObject({
      soloTier: null,
      soloDivision: null,
      soloLp: null,
      peakTier: 'EMERALD',
    });
  });

  test('도전과제가 아직 반영 안 돼 지금 티어가 더 높으면 지금을 최고로 본다', () => {
    expect(toRiotRank([solo('EMERALD', 'IV', 0)], ladder(5), now)).toMatchObject({
      peakTier: 'EMERALD',
      peakAchievedDate: now,
    });
    expect(toRiotRank([solo('SILVER', 'I', 0)], { challenges: [] }, now)).toMatchObject({
      peakTier: 'SILVER',
      peakAchievedDate: now,
    });
  });

  test('배치도 안 했고 도전과제 기록도 없으면 모두 비운다', () => {
    expect(toRiotRank([], { challenges: [] }, now)).toMatchObject({
      soloTier: null,
      peakTier: null,
      peakAchievedDate: null,
    });
  });

  test('달성 기록이 없는(NONE) 도전과제 값 0을 챌린저로 읽지 않는다', () => {
    const none = { challenges: [{ challengeId: 210004, level: 'NONE', value: 0 }] };
    expect(toRiotRank([], none, now)).toMatchObject({ peakTier: null, peakAchievedDate: null });
    expect(toRiotRank([solo('GOLD', 'II', 5)], none, now)).toMatchObject({ peakTier: 'GOLD' });
  });

  test('도전과제를 못 읽었으면(null) 솔랭은 그대로 두고 역대 최고는 지금 티어로만 정한다', () => {
    expect(toRiotRank([solo('GOLD', 'II', 5)], null, now)).toMatchObject({
      soloTier: 'GOLD',
      peakTier: 'GOLD',
      peakAchievedDate: now,
    });
  });

  const pendingChallenge = {
    discordMemberId: 'u',
    apiPuuid: 'enc-puuid',
    riotName: 'Hide on bush',
    riotNameTag: 'KR1',
    mainPosition: 'MID',
    subPositions: [],
    iconId: 7,
    profileIconId: 12,
    expiresDate: new Date('2026-12-02T05:10:00Z'),
    createDate: new Date('2026-12-02T05:00:00Z'),
  };

  test('인증에 성공하면 티어를 바로 저장한다(응답에는 싣지 않는다). 역대 최고는 내려가지 않고 update_date는 그대로다', async () => {
    const linked = { riotName: 'Hide on bush', riotTag: 'KR1' };
    queue = [[pendingChallenge], [], [{ discordMemberId: 'u' }], [linked], [], []];
    getSummonerByPuuid.mockResolvedValue(summoner(7));
    getLeagueEntriesByPuuid.mockResolvedValue([solo('MASTER', 'I', 139)]);
    getPlayerChallenges.mockResolvedValue(ladder(1));

    await expect(service.verify('u', now)).resolves.toEqual(linked);
    expect(calls.find((c) => c.op === 'update')?.args.returning).toBeUndefined();

    const save = calls[calls.length - 1];
    expect(save.op).toBe('update');
    const set = save.args.set[0] as Record<string, unknown>;
    expect(set).toMatchObject({ soloTier: 'MASTER', soloDivision: null, soloLp: 139 });
    // 인증 확인 때 아이콘은 지정 아이콘이라 프로필 아이콘으로 저장하지 않는다.
    expect(set).not.toHaveProperty('profileIconId');
    const peak = render(set.peakTier);
    expect(peak.sql).toContain("array_position(ARRAY['CHALLENGER','GRANDMASTER'");
    expect(peak.sql).toContain('ELSE "riot_link"."peak_tier" END');
    expect(peak.params).toContain('GRANDMASTER');
    expect(render(set.updateDate).sql).toBe('"riot_link"."update_date"');
    expect(render(save.args.where[0]).params).toEqual(['u', 'enc-puuid']);
  });

  test('도전과제 조회만 실패해도 솔랭은 저장한다', async () => {
    queue = [[pendingChallenge], [], [{ discordMemberId: 'u' }], [{ riotName: 'x' }], [], [{}]];
    getSummonerByPuuid.mockResolvedValue(summoner(7));
    getLeagueEntriesByPuuid.mockResolvedValue([solo('GOLD', 'II', 5)]);
    getPlayerChallenges.mockRejectedValue(
      new SystemError('down', 502, { code: 'riot_upstream_503' }),
    );

    await service.verify('u', now);

    const save = calls[calls.length - 1];
    expect(save.op).toBe('update');
    expect(save.args.set[0]).toMatchObject({ soloTier: 'GOLD', soloLp: 5 });
  });

  test('다른 계정으로 다시 연동하면 이전 계정의 티어를 비운다', async () => {
    queue = [[pendingChallenge], [], [{ discordMemberId: 'u' }], [{ riotName: 'x' }], []];
    getSummonerByPuuid.mockResolvedValue(summoner(7));

    await service.verify('u', now);

    const insert = calls.find((c) => c.op === 'insert');
    const set = (insert?.args.onConflictDoUpdate[0] as { set: Record<string, unknown> }).set;
    for (const column of [
      'soloTier',
      'soloDivision',
      'soloLp',
      'peakTier',
      'peakAchievedDate',
      'rankUpdateDate',
    ]) {
      expect(render(set[column]).sql).toMatch(
        /^CASE WHEN "riot_link"\."api_puuid" = excluded\.api_puuid THEN "riot_link"\."[a-z_]+" END$/,
      );
    }
  });

  const links = (...ids: string[]) =>
    ids.map((id) => ({
      discordMemberId: id,
      apiPuuid: `p-${id}`,
      riotName: 'Hide on bush',
      riotNameTag: 'KR1',
      playerCode: `PLR_${id}`,
    }));

  test('매일 갱신: 오래된 것부터, 계정이 없어진 건과 한 번 실패한 건은 건너뛰고 계속한다', async () => {
    const pause = jest.fn(async () => {});
    queue = [links('a', 'b', 'c', 'd'), [], [{}]];
    getLeagueEntriesByPuuid
      .mockResolvedValueOnce([solo('GOLD', 'I', 10)])
      .mockRejectedValueOnce(new SystemError('gone', 502, { code: 'riot_upstream_404' }))
      .mockRejectedValueOnce(new SystemError('down', 502, { code: 'riot_upstream_503' }))
      .mockResolvedValueOnce([]);

    await expect(service.refreshAllRanks(() => now, pause)).resolves.toEqual({
      updated: 2,
      failed: 2,
    });
    expect(getLeagueEntriesByPuuid).toHaveBeenCalledWith('p-a', 'job.riotRankRefresh', {
      maxRateLimitRetry: 0,
    });
    expect(pause).toHaveBeenCalledTimes(3);
    expect(getSummonerByPuuid).toHaveBeenCalledWith('p-a', 'job.riotRankRefresh', {
      maxRateLimitRetry: 0,
    });
    const save = calls.find((c) => c.op === 'update' && c.args.update[0] === riotLink);
    expect(save?.args.set[0]).toMatchObject({ soloTier: 'GOLD', profileIconId: 5 });
    const select = render(calls[0].args.where[0]);
    expect(select.sql).toBe(
      '("riot_link"."rank_update_date" is null or "riot_link"."rank_update_date" < $1)',
    );
    expect(select.params).toEqual(['2026-12-01T17:00:00.000Z']);
    expect(render(calls[0].args.orderBy[0]).sql).toBe(
      '"riot_link"."rank_update_date" ASC NULLS FIRST',
    );
  });

  test.each([
    ['한도 초과', 'riot_upstream_429'],
    ['키 거부', 'riot_upstream_403'],
  ])('매일 갱신: Riot %s면 바로 멈춘다', async (_label, code) => {
    queue = [links('a', 'b')];
    getLeagueEntriesByPuuid.mockRejectedValue(new SystemError('x', 502, { code }));

    await service.refreshAllRanks(
      () => now,
      async () => {},
    );

    expect(getLeagueEntriesByPuuid).toHaveBeenCalledTimes(1);
  });

  const renamedTo = { puuid: 'p-a', gameName: 'Faker', tagLine: 'T1' };

  const syncWhere = (call: Call) => render(call.args.where[0]);

  test('매일 갱신: 개명했으면 연동 이름과 연동된 기록의 이름을 함께 바꾸고, player_code는 그대로 둔다', async () => {
    queue = [links('a'), [], [], []];
    getAccountByPuuid.mockResolvedValue(renamedTo);
    getLeagueEntriesByPuuid.mockResolvedValue([]);

    await service.refreshAllRanks(
      () => now,
      async () => {},
    );

    expect(getAccountByPuuid).toHaveBeenCalledWith('p-a', 'job.riotRankRefresh', {
      maxRateLimitRetry: 0,
    });
    const [renameLink, renameAccount] = calls.filter((c) => c.inTx);
    expect(renameLink.args.update[0]).toBe(riotLink);
    expect(renameLink.args.set[0]).toEqual({ riotName: 'Faker', riotNameTag: 'T1' });
    // 그사이 다시 인증했거나 해제했으면 옛 값으로 덮지 않는다.
    expect(render(renameLink.args.where[0]).params).toEqual(['a', 'p-a', 'Hide on bush', 'KR1']);

    expect(renameAccount.args.update[0]).toBe(riotAccount);
    expect(renameAccount.args.set[0]).toEqual({ riotName: 'Faker', riotNameTag: 'T1' });
    const where = syncWhere(renameAccount);
    // 지금 이 회원·이 계정에 연동된 기록만 바꾼다(그사이 다른 계정으로 다시 연동했으면 아무것도 안 바뀐다).
    expect(where.sql).toBe(
      '("riot_account"."player_code" = (SELECT "riot_link"."player_code" FROM "riot_link" WHERE "riot_link"."discord_member_id" = $1 AND "riot_link"."api_puuid" = $2) and ("riot_account"."riot_name" <> $3 or "riot_account"."riot_name_tag" <> $4))',
    );
    expect(where.params).toEqual(['a', 'p-a', 'Faker', 'T1']);
    expect(
      calls.some(
        (c) => c.op === 'update' && c.args.set[0] && 'playerCode' in (c.args.set[0] as object),
      ),
    ).toBe(false);
  });

  test('매일 갱신: 개명하지 않았어도(같은 계정을 다시 인증해 연동 이름만 먼저 바뀐 경우 등) 기록 이름은 맞춘다', async () => {
    queue = [links('a'), [], []];
    getLeagueEntriesByPuuid.mockResolvedValue([]);

    await service.refreshAllRanks(
      () => now,
      async () => {},
    );

    const updates = calls.filter((c) => c.op === 'update');
    expect(updates.map((c) => c.args.update[0])).toEqual([riotAccount, riotLink]);
    expect(syncWhere(updates[0]).params).toEqual(['a', 'p-a', 'Hide on bush', 'KR1']);
  });

  test('매일 갱신: Riot이 이름을 빼고 주면 이름은 건드리지 않는다', async () => {
    queue = [links('a'), []];
    getAccountByPuuid.mockResolvedValue({ puuid: 'p-a' });
    getLeagueEntriesByPuuid.mockResolvedValue([]);

    await service.refreshAllRanks(
      () => now,
      async () => {},
    );

    expect(calls.map((c) => c.op)).toEqual(['select', 'update']);
    expect(calls[1].args.update[0]).toBe(riotLink);
  });

  test('매일 갱신: 연동된 기록이 없으면 새 이름으로 기록을 찾아 채운다', async () => {
    queue = [
      [{ ...links('a')[0], playerCode: null }],
      [],
      [],
      [{ playerCode: 'PLR_000009' }],
      [{ playerCode: 'PLR_000009' }],
      [],
    ];
    getAccountByPuuid.mockResolvedValue(renamedTo);
    getLeagueEntriesByPuuid.mockResolvedValue([]);

    await service.refreshAllRanks(
      () => now,
      async () => {},
    );

    expect(calls.map((c) => c.op)).toEqual([
      'select',
      'update',
      'update',
      'select',
      'update',
      'update',
    ]);
    expect(render(calls[3].args.where[0]).params).toEqual(['Faker', 'T1', false, 'a']);
    expect(calls[4].args.set[0]).toEqual({ playerCode: 'PLR_000009' });
    expect(render(calls[4].args.where[0]).params).toEqual(['a', 'Faker', 'T1']);
  });

  test('매일 갱신: 찾은 기록을 다른 연동이 가져갔어도 멈추지 않고 티어를 저장한다', async () => {
    queue = [
      [{ ...links('a')[0], playerCode: null }],
      [],
      [{ playerCode: 'PLR_000009' }],
      uniqueViolation(),
      [],
    ];
    getLeagueEntriesByPuuid.mockResolvedValue([]);

    await expect(
      service.refreshAllRanks(
        () => now,
        async () => {},
      ),
    ).resolves.toEqual({ updated: 1, failed: 0 });
    expect(calls[calls.length - 1].args.set[0]).toMatchObject({ soloTier: null });
  });

  test('매일 갱신: 이름 조회에서 계정이 없으면 다음 건으로, 한도 초과면 멈추고, 어느 쪽이든 티어는 부르지 않는다', async () => {
    queue = [links('a', 'b', 'c')];
    getAccountByPuuid
      .mockRejectedValueOnce(new SystemError('gone', 502, { code: 'riot_upstream_404' }))
      .mockRejectedValueOnce(new SystemError('busy', 502, { code: 'riot_upstream_429' }));

    await expect(
      service.refreshAllRanks(
        () => now,
        async () => {},
      ),
    ).resolves.toEqual({ updated: 0, failed: 2 });
    expect(getAccountByPuuid).toHaveBeenCalledTimes(2);
    expect(getLeagueEntriesByPuuid).not.toHaveBeenCalled();
  });

  test('매일 갱신: 개명 반영이 실패하면 티어도 저장하지 않는다', async () => {
    queue = [links('a'), new Error('db down')];
    getAccountByPuuid.mockResolvedValue(renamedTo);

    await expect(
      service.refreshAllRanks(
        () => now,
        async () => {},
      ),
    ).resolves.toEqual({ updated: 0, failed: 1 });
    expect(getLeagueEntriesByPuuid).not.toHaveBeenCalled();
  });

  test('매일 갱신: 3번 연달아 실패하면 멈춘다', async () => {
    queue = [links('a', 'b', 'c', 'd')];
    getLeagueEntriesByPuuid.mockRejectedValue(
      new SystemError('x', 502, { code: 'riot_upstream_503' }),
    );

    await expect(
      service.refreshAllRanks(
        () => now,
        async () => {},
      ),
    ).resolves.toEqual({
      updated: 0,
      failed: 3,
    });
  });
});

describe('포지션 변경·해제', () => {
  test('연동 전이면 포지션 변경 404', async () => {
    queue = [[]];

    await expect(
      service.updatePositions('u', { mainPosition: 'JUG', subPositions: [] }),
    ).rejects.toMatchObject({ status: 404 });
  });

  test('해제는 인증 대기도 지우고, 연동이 없었으면 404', async () => {
    queue = [[], []];

    await expect(service.unlink('u')).rejects.toMatchObject({ status: 404 });
    expect(calls.map((c) => c.op)).toEqual(['delete', 'delete']);
  });

  test('관리자 해제는 Riot API로 찾은 api_puuid 기준으로 연동과 인증을 지운다', async () => {
    queue = [[], [{ discordMemberId: 'owner' }]];

    await expect(service.adminUnlink({ riotName: 'a', riotTag: 'KR1' })).resolves.toEqual({
      discordMemberId: 'owner',
    });
    const txCalls = calls.filter((c) => c.inTx);
    expect(txCalls.map((c) => c.op)).toEqual(['delete', 'delete']);
    expect(render(txCalls[1].args.where[0]).params).toEqual(['enc-puuid']);
  });

  test('관리자 해제할 연동이 없으면 404', async () => {
    queue = [[], []];

    await expect(service.adminUnlink({ riotName: 'a', riotTag: 'KR1' })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('마이페이지', () => {
  const link = {
    riotName: 'Hide on bush',
    riotTag: 'KR1',
    mainPosition: 'MID',
    subPositions: [],
    verifiedDate: new Date(),
    profileIconId: 5,
  };
  const subs = [{ guildId: 'g1', guildName: '클랜', riotName: '부캐', riotTag: 'KR2' }];
  const joinDate = new Date('2026-01-05T03:00:00Z');
  const member = [{ joinDate }];

  test('연동 전이면 riotLink null, 가입일은 그대로 준다', async () => {
    queue = [member, [], []];

    await expect(service.profile('u')).resolves.toEqual({
      joinDate,
      riotLink: null,
      subAccounts: [],
      pendingRiotLink: null,
    });
    expect(calls).toHaveLength(3);
    const memberWhere = render(calls[0].args.where[0]);
    expect(memberWhere.sql).toBe('"discord_member"."id" = $1');
    expect(memberWhere.params).toEqual(['u']);
  });

  test('회원 행이 없으면 가입일 null', async () => {
    queue = [[], [], []];

    await expect(service.profile('u')).resolves.toMatchObject({ joinDate: null });
  });

  test('저장된 player_code는 이름이 어긋나 있어도 다시 찾지 않고 그대로 써서 가입 중인 부캐를 찾는다', async () => {
    const linked = { ...link, playerCode: 'PLR_000001' };
    queue = [member, [], [linked], subs];

    const result = await service.profile('u');

    expect(result).toEqual({
      joinDate,
      riotLink: linked,
      subAccounts: subs,
      pendingRiotLink: null,
    });
    expect(calls[2].args.select[0]).toMatchObject({
      profileIconId: riotLink.profileIconId,
      playerCode: riotLink.playerCode,
    });
    expect(calls.map((c) => c.op)).toEqual(['select', 'select', 'select', 'select']);
    const query = calls[3];
    const where = render(query.args.where[0]);
    expect(where.sql).toBe(
      '("guild_member"."main_account" = $1 and "guild_member"."is_main" = $2 and "guild_member"."is_deleted" = $3 and "guild_member"."status" = $4)',
    );
    expect(where.params).toEqual(['PLR_000001', false, false, '1']);
    const [subJoin, guildJoin] = (query.args.innerJoin as [unknown, unknown][]).map(([, on]) =>
      render(on),
    );
    expect(subJoin.sql).toBe(
      '("riot_account"."player_code" = "guild_member"."account" and "riot_account"."is_deleted" = $1)',
    );
    expect(guildJoin.sql).toContain('"guild"."is_deleted" = $');
  });

  test('비어 있다가 리플이 올라와 찾으면, 그사이 다른 값이 들어가지 않았을 때만 채운다', async () => {
    queue = [
      member,
      [],
      [{ ...link, playerCode: null }],
      [{ playerCode: 'PLR_000009' }],
      [{ playerCode: 'PLR_000009' }],
      subs,
    ];

    const result = await service.profile('u');

    expect(result.riotLink?.playerCode).toBe('PLR_000009');
    expect(result.subAccounts).toEqual(subs);
    const fill = calls[4];
    expect(fill.args.set[0]).toEqual({ playerCode: 'PLR_000009' });
    const fillWhere = render(fill.args.where[0]);
    expect(fillWhere.sql).toBe(
      '("riot_link"."discord_member_id" = $1 and "riot_link"."player_code" is null and "riot_link"."riot_name" = $2 and "riot_link"."riot_name_tag" = $3)',
    );
    expect(fillWhere.params).toEqual(['u', 'Hide on bush', 'KR1']);
  });

  test('찾은 기록을 그사이 다른 연동이 가져갔으면 비워 두고 부캐는 빈 배열', async () => {
    queue = [
      member,
      [],
      [{ ...link, playerCode: null }],
      [{ playerCode: 'PLR_000009' }],
      uniqueViolation(),
    ];

    await expect(service.profile('u')).resolves.toEqual({
      joinDate,
      riotLink: { ...link, playerCode: null },
      subAccounts: [],
      pendingRiotLink: null,
    });
  });

  test('채우려는 사이 다른 요청이 먼저 채웠으면 저장된 값을 다시 읽어 쓴다', async () => {
    queue = [
      member,
      [],
      [{ ...link, playerCode: null }],
      [{ playerCode: 'PLR_000009' }],
      [],
      [{ playerCode: 'PLR_000009' }],
      subs,
    ];

    const result = await service.profile('u');

    expect(result.riotLink?.playerCode).toBe('PLR_000009');
    expect(result.subAccounts).toEqual(subs);
  });

  test('비어 있고 여전히 못 찾으면 저장하지 않는다', async () => {
    queue = [member, [], [{ ...link, playerCode: null }], []];

    await expect(service.profile('u')).resolves.toEqual({
      joinDate,
      riotLink: { ...link, playerCode: null },
      subAccounts: [],
      pendingRiotLink: null,
    });
    expect(calls.map((c) => c.op)).toEqual(['select', 'select', 'select', 'select']);
  });

  test('진행 중인 인증이 있으면 지정 아이콘 이름과 만료 시각을 함께 준다. 만료된 것은 거른다', async () => {
    const now = new Date('2026-12-03T12:30:00Z');
    const expiresDate = new Date('2026-12-03T12:34:56Z');
    queue = [member, [{ riotName: 'Hide on bush', riotTag: 'KR1', iconId: 28, expiresDate }], []];

    await expect(service.profile('u', now)).resolves.toEqual({
      joinDate,
      riotLink: null,
      subAccounts: [],
      pendingRiotLink: {
        riotName: 'Hide on bush',
        riotTag: 'KR1',
        iconId: 28,
        iconName: '티버 아이콘',
        expiresDate,
      },
    });
    const where = render(calls[1].args.where[0]);
    expect(where.sql).toBe(
      '("riot_link_challenge"."discord_member_id" = $1 and "riot_link_challenge"."expires_date" > $2)',
    );
    expect(where.params).toEqual(['u', now.toISOString()]);
  });

  test('연동돼 있어도 다른 계정으로 바꾸는 인증이 진행 중이면 함께 준다', async () => {
    const pending = {
      riotName: '새 계정',
      riotTag: 'KR2',
      iconId: 4,
      expiresDate: new Date('2026-12-03T12:34:56Z'),
    };
    queue = [member, [pending], [{ ...link, playerCode: null }], []];

    const result = await service.profile('u');

    expect(result.riotLink).toEqual({ ...link, playerCode: null });
    expect(result.pendingRiotLink).toEqual({ ...pending, iconName: '푸른 산 아이콘' });
  });
});

describe('전적 검색 티어', () => {
  test('그 기록이 연동된 기록이면 연동의 티어를 준다', async () => {
    const rank = { soloTier: 'MASTER', soloDivision: null, soloLp: 139 };
    queue = [[rank]];

    await expect(service.rankForAccount('PLR_000001')).resolves.toEqual(rank);

    const where = render(calls[0].args.where[0]);
    expect(where.sql).toBe('"riot_link"."player_code" = $1');
    expect(where.params).toEqual(['PLR_000001']);
  });

  test('연동이 없으면 null', async () => {
    queue = [[]];

    await expect(service.rankForAccount('PLR_000001')).resolves.toBeNull();
  });
});

describe('라이엇 ID로 연동 티어', () => {
  test('연동 이름·태그를 대소문자 구분 없이 찾고, 같은 이름이 둘이면 최근 인증을 고른다', async () => {
    const rank = { soloTier: 'GOLD', soloDivision: 'II', soloLp: 57 };
    queue = [[rank]];

    await expect(
      service.rankByRiotId({ riotName: 'hide on bush', riotTag: 'kr1' }),
    ).resolves.toEqual(rank);

    const [select] = calls;
    expect(select.args.from[0]).toBe(riotLink);
    const where = render(select.args.where[0]);
    expect(where.sql).toBe(
      '(lower("riot_link"."riot_name") = lower($1) and lower("riot_link"."riot_name_tag") = lower($2))',
    );
    expect(where.params).toEqual(['hide on bush', 'kr1']);
    expect(render(select.args.orderBy[0]).sql).toBe('"riot_link"."verified_date" desc');
    expect(select.args.limit).toEqual([1]);
  });

  test('연동이 없으면 null', async () => {
    queue = [[]];

    await expect(service.rankByRiotId({ riotName: 'a', riotTag: 'KR1' })).resolves.toBeNull();
  });
});
