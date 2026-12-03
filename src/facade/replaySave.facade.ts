import { db, TransactionType } from '../database/connectionPool.js';
import { guildService } from '../services/guild.service.js';
import { replayService } from '../services/replay.service.js';
import { riotAccountService } from '../services/riotAccount.service.js';
import { customMatchService } from '../services/customMatch.service.js';
import { matchParticipantService } from '../services/matchParticipant.service.js';
import { competitionTeamService } from '../services/competitionTeam.service.js';
import { mmrMetricService } from '../services/mmrMetric.service.js';
import { riotPuuidMapService } from '../services/riotPuuidMap.service.js';
import { ReplaySaveResult, ReplayFileRequest } from '../types/replay.js';
import { TeamAssignmentResult } from '../types/competition.js';
import { guildMemberService } from '../services/guildMember.service.js';
import {
  replayGameModeService,
  unsupportedGameModeError,
} from '../services/replayGameMode.service.js';
import { SystemError } from '../types/error.js';
/**
 * @desc 여러 저장 Service 로직 관리
 */
export class ReplaySaveFacade {
  /**
   * 디스코드 봇 리플레이 업로드
   * (파일 다운로드 + 길드 upsert + 저장)
   */
  public async allSave(fileData: ReplayFileRequest, caller: string): Promise<ReplaySaveResult> {
    const pendingLookup = replayGameModeService.lookupMatch(fileData.fileName, caller);

    // 파일 다운로드+파싱은 트랜잭션 밖에서 수행한다.
    // (네트워크 I/O 동안 DB 커넥션을 idle-in-transaction 으로 붙잡지 않도록)
    const { rawData, patchVersion } = await replayService.getRawData(fileData, caller);

    const gameMode = await replayGameModeService.check(rawData, () => pendingLookup, caller);
    if (replayGameModeService.isRejected(gameMode)) {
      throw unsupportedGameModeError();
    }

    const renamed: string[] = [];
    const saved = await db.transaction(async (tx: TransactionType) => {
      // 1. 길드 저장
      await guildService.upsertGuild(fileData.guild, tx);

      // 2. 리플레이 저장
      const savedReplay = await replayService.replaySave(fileData, rawData, tx, patchVersion);

      const teamAssignment = await this.saveMatchData(rawData, savedReplay, tx, renamed);

      return { ...savedReplay, teamAssignment };
    });
    this.mapPuuids(rawData, renamed);
    return saved;
  }

  /**
   * 웹 리플레이 업로드
   * (파싱된 rawData를 직접 받아서 저장, 길드 upsert 생략)
   */
  public async webSave(
    rawData: any[],
    fileName: string,
    guildId: string,
    gameType: string | undefined,
    competitionId: number | undefined,
    nick: string,
    patchVersion: string,
  ): Promise<ReplaySaveResult> {
    const renamed: string[] = [];
    const saved = await db.transaction(async (tx: TransactionType) => {
      const savedReplay = await replayService.replaySave(
        { fileName, fileUrl: 'web', gameType, competitionId, createUser: nick, guildId },
        rawData,
        tx,
        patchVersion,
      );

      const teamAssignment = await this.saveMatchData(rawData, savedReplay, tx, renamed);

      return { ...savedReplay, teamAssignment };
    });
    this.mapPuuids(rawData, renamed);
    return saved;
  }

  /** Riot 호출 동안 트랜잭션을 붙잡지 않게 커밋 뒤에 돌리고, 실패해도 업로드는 성공으로 둔다. */
  private mapPuuids(rawData: any[], renamed: string[]): void {
    const participants = rawData.map(
      (d: { PUUID: string; RIOT_ID_GAME_NAME: string; RIOT_ID_TAG_LINE: string }) => ({
        puuid: d.PUUID,
        riotName: d.RIOT_ID_GAME_NAME,
        riotTag: d.RIOT_ID_TAG_LINE,
      }),
    );
    riotPuuidMapService
      .mapReplayParticipants(participants, new Set(renamed))
      .catch((error) => console.error('[replaySave] puuid 매핑 실패', error));
  }

  /**
   * 공통: riot 계정, 내전, 참여자, 길드멤버 저장
   */
  private async saveMatchData(
    rawData: any[],
    savedReplay: ReplaySaveResult,
    tx: TransactionType,
    renamed: string[],
  ): Promise<TeamAssignmentResult | null> {
    renamed.push(...(await riotAccountService.upsertRiotAccount(rawData, tx)));

    const rawDataPuuids = new Set<string>(rawData.map((d: { PUUID: string }) => d.PUUID));
    const riotAccounts = await riotAccountService.findRiotAccountsByPuuids(rawData, tx);

    const foundPuuids = new Set(riotAccounts.map((acc) => acc.puuid));
    const missingPuuids = [...rawDataPuuids].filter((p) => !foundPuuids.has(p));

    if (missingPuuids.length > 0) {
      throw new SystemError(
        `Missing riot accounts for PUUIDs: ${missingPuuids.join(', ')}. ` +
          `Expected ${rawDataPuuids.size}, found ${foundPuuids.size}.`,
        500,
      );
    }

    // 부캐 병합 없이 항상 실제 계정 코드로 저장한다.
    // 부캐 → 본캐 해석은 조회 시점에 subAccountLink 헬퍼로 처리 (TRC-243 A안).
    const puuidToPlayerCodeMap = new Map<string, string>();
    riotAccounts.forEach((acc) => {
      puuidToPlayerCodeMap.set(acc.puuid, acc.playerCode);
    });

    const customMatchData = {
      id: savedReplay.replayCode,
      gameType: savedReplay.gameType,
      competitionId: savedReplay.competitionId,
      guildId: savedReplay.guildId,
      season: savedReplay.season,
    };

    const savedCustomMatch = await customMatchService.insertCustomMatch(customMatchData, tx);

    const participants = await matchParticipantService.insertMatchParticipants(
      rawData,
      customMatchData.id,
      tx,
      puuidToPlayerCodeMap,
    );

    const teamAssignment = await competitionTeamService.tryAutoAssignMatchTeams(
      {
        guildId: savedReplay.guildId,
        competitionId: savedReplay.competitionId,
        customMatchId: customMatchData.id,
      },
      participants,
      tx,
    );

    await guildMemberService.insertGuildMember(riotAccounts, savedReplay.guildId, tx);

    // mmr_participant_metric 적재 — 모든 길드 (구독 여부 무관).
    // raw에 게임시각이 없어 played_date는 업로드 시각(custom_match.create_date) 사용.
    const metricRows = await mmrMetricService.buildMetricRows(
      {
        rawData,
        customMatchId: customMatchData.id,
        guildId: savedReplay.guildId,
        season: savedReplay.season,
        gameType: savedReplay.gameType,
        playedDate: savedCustomMatch.createDate,
        puuidToPlayerCodeMap,
      },
      tx,
    );
    await mmrMetricService.insertMetrics(metricRows, tx);

    // 대회 경기가 아니면 귀속 개념 자체가 없다 — 수동 지정이 필요한 'unassigned'와 구분해 null로 알린다.
    return savedReplay.competitionId == null ? null : teamAssignment;
  }
}

export const replaySaveFacade = new ReplaySaveFacade();
