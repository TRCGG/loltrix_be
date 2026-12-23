import { and, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../database/connectionPool.js';
import { riotPuuidMap } from '../database/schema.js';
import { getAccountByRiotId, isRiotAccountMissing } from '../clients/riot/index.js';
import { isUniqueViolation } from '../utils/pgError.js';

const CALLER = 'replay.puuidMap';
// 리플 검증과 같은 키 한도를 쓰므로 재시도로 버티지 않는다. 못 채운 계정은 다음 리플에서 다시 채운다.
const RIOT_OPTIONS = { maxRateLimitRetry: 0 };

export interface ReplayRiotId {
  puuid: string;
  riotName: string;
  riotTag: string;
}

export class RiotPuuidMapService {
  /**
   * 리플 저장을 커밋한 뒤 부른다. 매핑이 없는 참가자와, 이 리플에서 이름이 바뀐 참가자를 리플 속 이름으로 조회한다.
   * 이름은 조회 시점의 주인만 가리키므로, 다른 puuid가 같은 api_puuid를 갖고 있으면 지금 올라온 리플 쪽을 믿는다.
   */
  public async mapReplayParticipants(
    participants: ReplayRiotId[],
    renamedPuuids: ReadonlySet<string>,
  ): Promise<void> {
    if (participants.length === 0) return;
    const mapped = await db
      .select({ puuid: riotPuuidMap.puuid, apiPuuid: riotPuuidMap.apiPuuid })
      .from(riotPuuidMap)
      .where(
        inArray(
          riotPuuidMap.puuid,
          participants.map((p) => p.puuid),
        ),
      );
    const current = new Map(mapped.map((row) => [row.puuid, row.apiPuuid]));

    for (const participant of participants) {
      if (current.has(participant.puuid) && !renamedPuuids.has(participant.puuid)) continue;
      // eslint-disable-next-line no-await-in-loop
      const apiPuuid = await this.lookup(participant);
      // Riot이 막혔거나 불안정하면 남은 참가자도 실패할 테니 이번 리플은 여기서 멈춘다.
      if (apiPuuid === undefined) return;
      if (apiPuuid === null || apiPuuid === current.get(participant.puuid)) continue;
      // eslint-disable-next-line no-await-in-loop
      await this.replace(participant.puuid, apiPuuid);
    }
  }

  /** 백필용. 최근 경기 순으로 돌므로, 다른 puuid가 먼저 가져간 api_puuid는 그쪽 매핑을 믿고 넣지 않는다. */
  public async mapIfFree(account: ReplayRiotId): Promise<'mapped' | 'skipped' | 'blocked'> {
    const apiPuuid = await this.lookup(account);
    if (apiPuuid === undefined) return 'blocked';
    if (apiPuuid === null) return 'skipped';
    // 실행 중에 리플 저장이 먼저 매핑했어도 그쪽이 더 최근이라 덮지 않는다.
    const inserted = await db
      .insert(riotPuuidMap)
      .values({ puuid: account.puuid, apiPuuid })
      .onConflictDoNothing()
      .returning({ puuid: riotPuuidMap.puuid });
    return inserted.length > 0 ? 'mapped' : 'skipped';
  }

  /** 없는 이름이면 null, Riot 호출이 실패하면 undefined다. */
  private async lookup({ riotName, riotTag }: ReplayRiotId): Promise<string | null | undefined> {
    try {
      return (await getAccountByRiotId(riotName, riotTag, CALLER, RIOT_OPTIONS)).puuid;
    } catch (error) {
      if (isRiotAccountMissing(error)) return null;
      console.error('[riotPuuidMap] Riot 계정 조회 실패', error);
      return undefined;
    }
  }

  private async replace(puuid: string, apiPuuid: string): Promise<void> {
    try {
      await db.transaction(async (tx) => {
        await tx
          .delete(riotPuuidMap)
          .where(and(eq(riotPuuidMap.apiPuuid, apiPuuid), ne(riotPuuidMap.puuid, puuid)));
        await tx
          .insert(riotPuuidMap)
          .values({ puuid, apiPuuid })
          .onConflictDoUpdate({
            target: riotPuuidMap.puuid,
            set: { apiPuuid, updateDate: new Date() },
          });
      });
    } catch (error) {
      // 다른 리플 저장이 같은 api_puuid를 다른 puuid로 동시에 넣었다. 먼저 커밋한 쪽을 둔다.
      if (!isUniqueViolation(error)) throw error;
    }
  }
}

export const riotPuuidMapService = new RiotPuuidMapService();
