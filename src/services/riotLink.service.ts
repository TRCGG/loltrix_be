import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, gt, gte, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../database/connectionPool.js';
import {
  discordMember,
  guild,
  guildMember,
  riotAccount,
  riotLink,
  riotLinkChallenge,
} from '../database/schema.js';
import {
  getAccountByPuuid,
  getAccountByRiotId,
  getLeagueEntriesByPuuid,
  getPlayerChallenges,
  getSummonerByPuuid,
} from '../clients/riot/index.js';
import {
  LeagueEntryDto,
  PlayerChallengesDto,
  RiotAccountDto,
  SummonerDto,
} from '../clients/riot/types.js';
import { SystemError } from '../types/error.js';
import { RiotCallLimiter } from '../utils/riotCallLimiter.js';
import { createPromiseCache } from '../utils/promiseCache.js';
import {
  CHALLENGE_ICONS,
  CHALLENGE_TTL_MS,
  EXPIRED_NOTICE_WINDOW_MS,
  LADDER_CHALLENGE_ID,
  LADDER_TIERS,
  LOOKUP_CACHE_TTL_MS,
  MyProfile,
  RANK_REFRESH_MAX_FAIL_STREAK,
  RANK_REFRESH_MIN_AGE_MS,
  RANK_REFRESH_PAUSE_MS,
  RIOT_POLL_PER_RUN,
  RIOT_REQUESTS_PER_MEMBER_PER_MINUTE,
  RIOT_REQUESTS_PER_MINUTE,
  RiotAccountLookup,
  RiotIdInput,
  RiotLinkChallengeResult,
  RiotLinkError,
  RiotLinkNotice,
  RiotLinkPollResult,
  RiotLinkPositions,
  RiotLinkView,
  RiotRank,
  RiotRankView,
  SubAccountView,
} from '../types/riotLink.js';

const CALLER = 'riotLink';
const POLL_CALLER = 'job.riotLinkPolling';
const RANK_CALLER = 'job.riotRankRefresh';
// 사용자가 응답을 기다리는 요청이라 Retry-After(수십 초~2분)만큼 붙잡지 않고 바로 실패시킨다.
// 백그라운드 확인도 다음 주기에 다시 보면 되므로 기다리지 않는다.
const RIOT_OPTIONS = { maxRateLimitRetry: 0 };
const PG_UNIQUE_VIOLATION = '23505';

const ALREADY_LINKED = 'This Riot account is already linked to another user. Contact an admin';

const noticeView = {
  discordMemberId: riotLinkChallenge.discordMemberId,
  riotName: riotLinkChallenge.riotName,
  riotTag: riotLinkChallenge.riotNameTag,
};

const linkView = {
  riotName: riotLink.riotName,
  riotTag: riotLink.riotNameTag,
  mainPosition: riotLink.mainPosition,
  subPositions: riotLink.subPositions,
  verifiedDate: riotLink.verifiedDate,
  profileIconId: riotLink.profileIconId,
  playerCode: riotLink.playerCode,
};

type RiotAccountFound = { account: RiotAccountDto; summoner: SummonerDto };

const isUniqueViolation = (error: unknown) =>
  ((error as { cause?: { code?: string } })?.cause ?? (error as { code?: string }))?.code ===
  PG_UNIQUE_VIOLATION;

const sameRiotId = (riotName: string, riotTag: string) =>
  and(
    sql`lower(${riotAccount.riotName}) = lower(${riotName})`,
    sql`lower(${riotAccount.riotNameTag}) = lower(${riotTag})`,
    eq(riotAccount.isDeleted, false),
  );

const PLAYER_CODE_UNIQUE = 'uq_riot_link_player_code';

const rankView = {
  soloTier: riotLink.soloTier,
  soloDivision: riotLink.soloDivision,
  soloLp: riotLink.soloLp,
  peakTier: riotLink.peakTier,
  peakAchievedDate: riotLink.peakAchievedDate,
  rankUpdateDate: riotLink.rankUpdateDate,
};

const violatedConstraint = (error: unknown) =>
  isUniqueViolation(error)
    ? ((error as { cause?: { constraint?: string } })?.cause ?? (error as { constraint?: string }))
        ?.constraint
    : undefined;

/**
 * 현재 아이콘과, 같은 계정에 걸린 다른 사람의 인증 아이콘을 뺀 기본 아이콘.
 * 남은 게 없으면 null이다.
 */
export const pickChallengeIcon = (
  currentIconId: number,
  takenIconIds: number[] = [],
  random = randomInt,
): number | null => {
  const excluded = new Set([currentIconId, ...takenIconIds]);
  const candidates = [...CHALLENGE_ICONS.keys()].filter((icon) => !excluded.has(icon));
  return candidates.length === 0 ? null : candidates[random(candidates.length)];
};

const isRiotAccountMissing = (error: unknown) =>
  error instanceof SystemError &&
  (error.code === 'riot_upstream_404' || error.code === 'riot_upstream_400');

const toRiotLinkError = (error: unknown): unknown => {
  if (error instanceof RiotLinkError) return error;
  if (!(error instanceof SystemError)) {
    console.error('[riotLink] Riot API 호출 실패', error);
    return new RiotLinkError('Riot API is unavailable. Try again later', 503);
  }
  if (isRiotAccountMissing(error)) {
    return new RiotLinkError('Riot account not found', 404);
  }
  if (error.code === 'riot_upstream_429') {
    return new RiotLinkError('Riot API is busy. Try again in a minute', 429);
  }
  if (error.code === 'riot_upstream_401' || error.code === 'riot_upstream_403') {
    // 키 만료는 사용자 응답(503)만으로는 드러나지 않는다.
    console.error('[riotLink] Riot API 키 거부', error.code);
  }
  if (error.code?.startsWith('riot_upstream_') || error.status === 504) {
    return new RiotLinkError('Riot API is unavailable. Try again later', 503);
  }
  return error;
};

const callRiot = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (error) {
    throw toRiotLinkError(error);
  }
};

const APEX_TIERS = new Set(['MASTER', 'GRANDMASTER', 'CHALLENGER']);
const tierOrder = (tier: string) => (LADDER_TIERS as readonly string[]).indexOf(tier);

/** challenges가 null이면 도전과제를 못 읽은 것이고, 역대 최고는 지금 티어로만 정한다(저장된 값은 saveRank가 지킨다). */
export const toRiotRank = (
  entries: LeagueEntryDto[],
  challenges: PlayerChallengesDto | null,
  now: Date,
): RiotRank => {
  const solo = entries.find((entry) => entry.queueType === 'RANKED_SOLO_5x5');
  const ladder = challenges?.challenges.find((c) => c.challengeId === LADDER_CHALLENGE_ID);
  // 달성 기록이 없는 도전과제가 value 0으로 오면 0이 챌린저라 그대로 읽으면 안 된다.
  const achieved = ladder && ladder.level !== 'NONE' && ladder.achievedTime ? ladder : null;
  let peakTier: string | null = (achieved && LADDER_TIERS[achieved.value]) ?? null;
  let peakAchievedDate = peakTier && achieved ? new Date(achieved.achievedTime as number) : null;
  // 도전과제가 늦게 반영되면 지금 티어가 더 높을 수 있다.
  if (
    solo &&
    tierOrder(solo.tier) >= 0 &&
    (!peakTier || tierOrder(solo.tier) < tierOrder(peakTier))
  ) {
    peakTier = solo.tier;
    peakAchievedDate = now;
  }
  return {
    soloTier: solo?.tier ?? null,
    soloDivision: solo && !APEX_TIERS.has(solo.tier) ? solo.rank : null,
    soloLp: solo?.leaguePoints ?? null,
    peakTier,
    peakAchievedDate,
    rankUpdateDate: now,
  };
};

const fetchRank = async (apiPuuid: string, caller: string, now: Date): Promise<RiotRank> => {
  const [entries, challenges] = await Promise.all([
    getLeagueEntriesByPuuid(apiPuuid, caller, RIOT_OPTIONS),
    // 도전과제만 실패해도 솔랭은 저장한다.
    getPlayerChallenges(apiPuuid, caller, RIOT_OPTIONS).catch((error: unknown) => {
      console.error('[riotLink] 도전과제 조회 실패', error);
      return null;
    }),
  ]);
  return toRiotRank(entries, challenges, now);
};

const isRiotKeyBlocked = (error: unknown) =>
  error instanceof SystemError &&
  ['riot_upstream_429', 'riot_upstream_401', 'riot_upstream_403'].includes(error.code ?? '');

const LADDER_TIER_ARRAY = sql.raw(
  `ARRAY[${LADDER_TIERS.map((tier) => `'${tier}'`).join(',')}]::varchar[]`,
);

/** 연동 계정이 바뀌면 이전 계정의 티어를 비운다. */
const keepForSameAccount = (column: AnyPgColumn) =>
  sql`CASE WHEN ${riotLink.apiPuuid} = excluded.api_puuid THEN ${column} END`;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const fetchAccount = ({ riotName, riotTag }: RiotIdInput): Promise<RiotAccountFound> =>
  callRiot(async () => {
    const account = await getAccountByRiotId(riotName, riotTag, CALLER, RIOT_OPTIONS);
    const summoner = await getSummonerByPuuid(account.puuid, CALLER, RIOT_OPTIONS);
    return { account, summoner };
  });

export class RiotLinkService {
  // 같은 라이엇 ID를 반복 조회해 전체 호출 제한을 소진하는 것을 막는다. 인증 시작·확인은 쓰지 않는다:
  // 캐시된 옛 아이콘을 기준으로 지정하면 지금 아이콘과 같은 걸 지정해 바꾸지 않아도 인증될 수 있다.
  private readonly lookupCache = createPromiseCache<RiotAccountFound>(LOOKUP_CACHE_TTL_MS);

  constructor(
    private readonly memberLimiter = new RiotCallLimiter(
      RIOT_REQUESTS_PER_MEMBER_PER_MINUTE,
      'Too many Riot account requests. Try again in a minute',
    ),
    private readonly globalLimiter = new RiotCallLimiter(
      RIOT_REQUESTS_PER_MINUTE,
      'Riot account service is busy. Try again in a minute',
    ),
  ) {}

  public async lookup(memberId: string, input: RiotIdInput): Promise<RiotAccountLookup> {
    const key = `${input.riotName.toLowerCase()}#${input.riotTag.toLowerCase()}`;
    let found = this.lookupCache.peek(key);
    if (!found) {
      this.consume(memberId);
      found = this.lookupCache.get(key, () => fetchAccount(input));
    }
    const { account, summoner } = await found;
    return {
      riotName: account.gameName,
      riotTag: account.tagLine,
      profileIconId: summoner.profileIconId,
      summonerLevel: summoner.summonerLevel,
    };
  }

  public async createChallenge(
    memberId: string,
    input: RiotIdInput & RiotLinkPositions,
    now = new Date(),
  ): Promise<RiotLinkChallengeResult> {
    this.consume(memberId);
    const { account, summoner } = await fetchAccount(input);

    // 연동된 계정을 다른 사람이 인증으로 가져갈 수 있으면, 주인이 원래 아이콘으로 되돌리는 순간을
    // 노린 탈취를 막을 수 없다. 옮기는 건 관리자가 연동을 풀어 준 뒤에만 된다.
    const [linked] = await db
      .select({ discordMemberId: riotLink.discordMemberId })
      .from(riotLink)
      .where(and(eq(riotLink.apiPuuid, account.puuid), ne(riotLink.discordMemberId, memberId)));
    if (linked) throw new RiotLinkError(ALREADY_LINKED, 409);

    // 지난 인증 아이콘으로 바꿔 둔 채 다시 시작하면 지금 아이콘은 원래 아이콘이 아니다.
    // 만료 행 정리가 이 행도 지우므로 그 전에 읽는다.
    const [previous] = await db
      .select({ iconId: riotLinkChallenge.iconId, profileIconId: riotLinkChallenge.profileIconId })
      .from(riotLinkChallenge)
      .where(
        and(
          eq(riotLinkChallenge.discordMemberId, memberId),
          eq(riotLinkChallenge.apiPuuid, account.puuid),
        ),
      );
    const profileIconId =
      previous?.iconId === summoner.profileIconId ? previous.profileIconId : summoner.profileIconId;

    // 만료된 인증도 (api_puuid, icon_id) 유니크 자리를 차지하므로 먼저 치운다.
    await db
      .delete(riotLinkChallenge)
      .where(
        and(eq(riotLinkChallenge.apiPuuid, account.puuid), lte(riotLinkChallenge.expiresDate, now)),
      );
    const taken = await db
      .select({ iconId: riotLinkChallenge.iconId })
      .from(riotLinkChallenge)
      .where(
        and(
          eq(riotLinkChallenge.apiPuuid, account.puuid),
          ne(riotLinkChallenge.discordMemberId, memberId),
        ),
      );
    const iconId = pickChallengeIcon(
      summoner.profileIconId,
      taken.map((row) => row.iconId),
    );
    if (iconId === null) {
      throw new RiotLinkError(
        'Too many pending verifications for this account. Try again later',
        409,
      );
    }

    const values = {
      apiPuuid: account.puuid,
      riotName: account.gameName,
      riotNameTag: account.tagLine,
      mainPosition: input.mainPosition,
      subPositions: input.subPositions,
      iconId,
      profileIconId,
      expiresDate: new Date(now.getTime() + CHALLENGE_TTL_MS),
      // 덮어쓴 새 인증이 지난 인증의 확인 순서를 물려받지 않게 한다.
      lastCheckedDate: null,
      // complete()가 이 값으로 인증 행을 동등 비교해 잡는다. DB 기본값(µs)에 맡기면 JS Date(ms)와 달라져
      // 버튼 인증은 늘 404가 되고 백그라운드 확인도 영영 끝나지 않는다.
      createDate: now,
    };
    try {
      await db
        .insert(riotLinkChallenge)
        .values({ discordMemberId: memberId, ...values })
        .onConflictDoUpdate({ target: riotLinkChallenge.discordMemberId, set: values });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new RiotLinkError(
          'Another verification just started for this account. Try again',
          409,
        );
      }
      throw error;
    }
    return {
      riotName: values.riotName,
      riotTag: values.riotNameTag,
      iconId: values.iconId,
      iconName: CHALLENGE_ICONS.get(values.iconId) ?? '',
      expiresDate: values.expiresDate,
    };
  }

  public async verify(memberId: string, now = new Date()): Promise<RiotLinkView> {
    const [challenge] = await db
      .select()
      .from(riotLinkChallenge)
      .where(eq(riotLinkChallenge.discordMemberId, memberId));
    if (!challenge || challenge.expiresDate <= now) {
      if (challenge) {
        await db
          .delete(riotLinkChallenge)
          .where(
            and(
              eq(riotLinkChallenge.discordMemberId, memberId),
              lte(riotLinkChallenge.expiresDate, now),
            ),
          );
      }
      throw new RiotLinkError('No active verification. Start again', 404);
    }

    this.consume(memberId);
    const summoner = await callRiot(() =>
      getSummonerByPuuid(challenge.apiPuuid, CALLER, RIOT_OPTIONS),
    );
    if (summoner.profileIconId !== challenge.iconId) {
      throw new RiotLinkError(`Profile icon does not match (expected ${challenge.iconId})`, 409);
    }

    const link = await this.complete(challenge, now);
    if (link) {
      await this.refreshRankQuietly(memberId, challenge.apiPuuid, CALLER, now);
      return link;
    }
    // 백그라운드 확인이 먼저 끝낸 경우다. 같은 계정의 예전 연동을 이번 인증 결과로 돌려주지 않도록
    // 이 인증이 시작된 뒤에 맺어진 연동만 인정한다.
    const [done] = await db
      .select(linkView)
      .from(riotLink)
      .where(
        and(
          eq(riotLink.discordMemberId, memberId),
          eq(riotLink.apiPuuid, challenge.apiPuuid),
          gte(riotLink.verifiedDate, challenge.createDate),
        ),
      );
    if (done) return done;
    throw new RiotLinkError('No active verification. Start again', 404);
  }

  /**
   * 화면을 닫아도 인증되도록 주기적으로 불린다. 끝낸 연동과 방금 만료된 인증을 돌려주며, 알림은 호출부가 보낸다.
   * Riot 한도는 리플 검증과 같이 쓰므로 한 번에 RIOT_POLL_PER_RUN건만 확인한다.
   */
  public async pollChallenges(now = new Date()): Promise<RiotLinkPollResult> {
    const expired = await db
      .delete(riotLinkChallenge)
      .where(lte(riotLinkChallenge.expiresDate, now))
      .returning({ ...noticeView, expiresDate: riotLinkChallenge.expiresDate });
    const pending = await db
      .select()
      .from(riotLinkChallenge)
      .where(gt(riotLinkChallenge.expiresDate, now))
      // 대기가 한도보다 많아도 모두 돌아가며 확인받도록 오래 확인 안 된 것부터 본다.
      .orderBy(
        sql`${riotLinkChallenge.lastCheckedDate} ASC NULLS FIRST`,
        asc(riotLinkChallenge.createDate),
      )
      .limit(RIOT_POLL_PER_RUN);

    const verified: RiotLinkNotice[] = [];
    // 한 건씩 확인해야 Riot이 한도 초과·장애·키 거부일 때 나머지 호출을 멈출 수 있다.
    for (const challenge of pending) {
      let summoner: SummonerDto | null = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        summoner = await getSummonerByPuuid(challenge.apiPuuid, POLL_CALLER, RIOT_OPTIONS);
      } catch (error) {
        console.error('[riotLink] 백그라운드 인증 확인 실패', challenge.discordMemberId, error);
        // 확인받지 못한 건은 표시하지 않아 다음 회차에 먼저 본다.
        if (!isRiotAccountMissing(error)) break;
      }
      // 아이콘이 맞은 건은 연동되며 지워지고, 연동이 실패하면 표시 없이 남아 다음 회차에 먼저 다시 본다.
      if (summoner?.profileIconId !== challenge.iconId) {
        try {
          // 그사이 인증을 새로 시작했으면 새 인증은 아직 확인 전이다.
          // eslint-disable-next-line no-await-in-loop
          await db
            .update(riotLinkChallenge)
            .set({ lastCheckedDate: now })
            .where(
              and(
                eq(riotLinkChallenge.discordMemberId, challenge.discordMemberId),
                eq(riotLinkChallenge.createDate, challenge.createDate),
              ),
            );
        } catch (error) {
          // 순서 정보일 뿐이라, 실패로 이번 회차에 이미 끝낸 연동의 알림까지 잃지 않게 넘긴다.
          console.error('[riotLink] 인증 확인 시각 기록 실패', challenge.discordMemberId, error);
        }
        continue;
      }

      try {
        // eslint-disable-next-line no-await-in-loop
        if (await this.complete(challenge, now)) {
          verified.push({
            discordMemberId: challenge.discordMemberId,
            riotName: challenge.riotName,
            riotTag: challenge.riotNameTag,
          });
          // eslint-disable-next-line no-await-in-loop
          await this.refreshRankQuietly(
            challenge.discordMemberId,
            challenge.apiPuuid,
            POLL_CALLER,
            now,
          );
        }
      } catch (error) {
        console.error('[riotLink] 백그라운드 연동 실패', challenge.discordMemberId, error);
        // 인증을 시작한 직후 다른 사람이 먼저 연동한 경우다. 지우지 않으면 만료까지 매분 다시 시도한다.
        if (error instanceof RiotLinkError && error.status === 409) {
          // eslint-disable-next-line no-await-in-loop
          await db
            .delete(riotLinkChallenge)
            .where(
              and(
                eq(riotLinkChallenge.discordMemberId, challenge.discordMemberId),
                eq(riotLinkChallenge.createDate, challenge.createDate),
              ),
            );
        }
      }
    }

    const noticeFrom = now.getTime() - EXPIRED_NOTICE_WINDOW_MS;
    return {
      verified,
      expired: expired
        .filter((row) => row.expiresDate.getTime() > noticeFrom)
        .map(({ expiresDate: _expiresDate, ...notice }) => notice),
    };
  }

  /**
   * 매일 한 번 연동된 계정의 이름과 티어를 갱신한다. 리플 검증과 같은 Riot 키 한도를 쓰므로 한 건씩 쉬어 가며,
   * Riot이 막히면 멈춘다. 가장 오래 갱신 안 된 연동부터 돌아서 멈춰도 다음 날 이어진다.
   */
  public async refreshAllRanks(
    now: () => Date = () => new Date(),
    pause: (ms: number) => Promise<void> = sleep,
  ): Promise<{ updated: number; failed: number }> {
    const staleBefore = new Date(now().getTime() - RANK_REFRESH_MIN_AGE_MS);
    const links = await db
      .select({
        discordMemberId: riotLink.discordMemberId,
        apiPuuid: riotLink.apiPuuid,
        riotName: riotLink.riotName,
        riotNameTag: riotLink.riotNameTag,
        playerCode: riotLink.playerCode,
      })
      .from(riotLink)
      .where(or(isNull(riotLink.rankUpdateDate), lt(riotLink.rankUpdateDate, staleBefore)))
      .orderBy(sql`${riotLink.rankUpdateDate} ASC NULLS FIRST`);

    let updated = 0;
    let failed = 0;
    let failStreak = 0;
    for (const [i, link] of links.entries()) {
      // eslint-disable-next-line no-await-in-loop
      if (i > 0) await pause(RANK_REFRESH_PAUSE_MS);
      try {
        // eslint-disable-next-line no-await-in-loop
        const current = await getAccountByPuuid(link.apiPuuid, RANK_CALLER, RIOT_OPTIONS);
        // Riot 문서상 이름이 빠질 수 있다.
        const named = Boolean(current.gameName && current.tagLine);
        if (named) {
          // eslint-disable-next-line no-await-in-loop
          await this.syncName(link, current);
        }
        if (!link.playerCode) {
          // eslint-disable-next-line no-await-in-loop
          await this.fillPlayerCode(link.discordMemberId, {
            playerCode: null,
            riotName: named ? current.gameName : link.riotName,
            riotTag: named ? current.tagLine : link.riotNameTag,
          });
        }
        // eslint-disable-next-line no-await-in-loop
        const [rank, summoner] = await Promise.all([
          fetchRank(link.apiPuuid, RANK_CALLER, now()),
          getSummonerByPuuid(link.apiPuuid, RANK_CALLER, RIOT_OPTIONS),
        ]);
        // eslint-disable-next-line no-await-in-loop
        await this.saveRank(link.discordMemberId, link.apiPuuid, rank, summoner.profileIconId);
        updated += 1;
        failStreak = 0;
      } catch (error) {
        failed += 1;
        console.error('[riotLink] 티어 갱신 실패', link.discordMemberId, error);
        // 한 계정에서만 나는 오류로 매일 전체가 멈추지 않게, 키가 막혔거나 연달아 실패할 때만 멈춘다.
        if (isRiotAccountMissing(error)) failStreak = 0;
        else if (isRiotKeyBlocked(error)) break;
        else {
          failStreak += 1;
          if (failStreak >= RANK_REFRESH_MAX_FAIL_STREAK) break;
        }
      }
    }
    return { updated, failed };
  }

  /**
   * 연동된 기록의 이름은 개명하지 않은 날에도 맞춘다. 같은 계정을 다시 인증하면 연동 이름만 먼저 바뀌어 개명으로
   * 잡히지 않기 때문이다. 기록에 옛 이름이 남으면 연동 해제 뒤 그 이름을 가져간 사람에게 이 기록이 붙고,
   * 새 주인의 기록과 같은 이름이 둘이 돼 그 사람의 기록도 찾지 못한다.
   */
  private async syncName(
    link: { discordMemberId: string; apiPuuid: string; riotName: string; riotNameTag: string },
    current: RiotAccountDto,
  ): Promise<void> {
    const name = { riotName: current.gameName, riotNameTag: current.tagLine };
    await db.transaction(async (tx) => {
      if (current.gameName !== link.riotName || current.tagLine !== link.riotNameTag) {
        await tx
          .update(riotLink)
          .set(name)
          .where(
            and(
              eq(riotLink.discordMemberId, link.discordMemberId),
              eq(riotLink.apiPuuid, link.apiPuuid),
              eq(riotLink.riotName, link.riotName),
              eq(riotLink.riotNameTag, link.riotNameTag),
            ),
          );
      }
      // 그사이 다른 계정으로 다시 연동했으면 api_puuid가 달라 아무 기록도 바꾸지 않는다.
      await tx
        .update(riotAccount)
        .set(name)
        .where(
          and(
            eq(
              riotAccount.playerCode,
              sql`(SELECT ${riotLink.playerCode} FROM ${riotLink} WHERE ${riotLink.discordMemberId} = ${link.discordMemberId} AND ${riotLink.apiPuuid} = ${link.apiPuuid})`,
            ),
            or(
              ne(riotAccount.riotName, current.gameName),
              ne(riotAccount.riotNameTag, current.tagLine),
            ),
          ),
        );
    });
  }

  /** 연동은 이미 끝났으므로 티어를 못 가져와도 실패시키지 않는다. 비워 두면 매일 갱신에서 채운다. */
  private async refreshRankQuietly(
    memberId: string,
    apiPuuid: string,
    caller: string,
    now: Date,
  ): Promise<void> {
    try {
      await this.saveRank(memberId, apiPuuid, await fetchRank(apiPuuid, caller, now));
    } catch (error) {
      console.error('[riotLink] 티어 조회 실패', memberId, error);
    }
  }

  /** 인증 확인 때는 지정 아이콘으로 바뀌어 있으므로 profileIconId는 매일 갱신에서만 넘긴다. */
  private async saveRank(
    memberId: string,
    apiPuuid: string,
    rank: RiotRank,
    profileIconId?: number,
  ): Promise<void> {
    const { peakTier, peakAchievedDate, ...current } = rank;
    // 역대 최고는 내려가지 않는다. 도전과제를 못 읽었거나 늦게 반영돼도 저장된 더 높은 기록을 지킨다.
    const higher = sql`(${peakTier}::varchar IS NOT NULL AND (${riotLink.peakTier} IS NULL OR array_position(${LADDER_TIER_ARRAY}, ${peakTier}::varchar) < array_position(${LADDER_TIER_ARRAY}, ${riotLink.peakTier})))`;
    // 그사이 연동을 풀었거나 다른 계정으로 바꿨으면 옛 계정 티어를 쓰지 않는다.
    await db
      .update(riotLink)
      .set({
        ...current,
        ...(profileIconId === undefined ? {} : { profileIconId }),
        peakTier: sql`CASE WHEN ${higher} THEN ${peakTier}::varchar ELSE ${riotLink.peakTier} END`,
        peakAchievedDate: sql`CASE WHEN ${higher} THEN ${peakAchievedDate}::timestamptz ELSE ${riotLink.peakAchievedDate} END`,
        // update_date는 연동 정보가 바뀐 시각이다. 매일 갱신이 덮지 않게 둔다.
        updateDate: sql`${riotLink.updateDate}`,
      })
      .where(and(eq(riotLink.discordMemberId, memberId), eq(riotLink.apiPuuid, apiPuuid)));
  }

  /**
   * 버튼과 백그라운드 확인이 같은 인증을 동시에 끝내거나, 그사이 새로 시작한 인증을 옛 값으로 덮지 않도록
   * 그 인증 행을 지울 수 있을 때만 연동한다. 이미 처리됐으면 null이다.
   */
  private async complete(
    challenge: typeof riotLinkChallenge.$inferSelect,
    now: Date,
    foundPlayerCode?: string | null,
  ): Promise<RiotLinkView | null> {
    const memberId = challenge.discordMemberId;
    const values = {
      apiPuuid: challenge.apiPuuid,
      playerCode:
        foundPlayerCode !== undefined
          ? foundPlayerCode
          : await this.findPlayerCode(memberId, challenge.riotName, challenge.riotNameTag),
      riotName: challenge.riotName,
      riotNameTag: challenge.riotNameTag,
      mainPosition: challenge.mainPosition,
      subPositions: challenge.subPositions,
      profileIconId: challenge.profileIconId,
      verifiedDate: now,
    };
    try {
      return await db.transaction(async (tx) => {
        const [claimed] = await tx
          .delete(riotLinkChallenge)
          .where(
            and(
              eq(riotLinkChallenge.discordMemberId, memberId),
              eq(riotLinkChallenge.apiPuuid, challenge.apiPuuid),
              eq(riotLinkChallenge.createDate, challenge.createDate),
            ),
          )
          .returning({ discordMemberId: riotLinkChallenge.discordMemberId });
        if (!claimed) return null;

        const [link] = await tx
          .insert(riotLink)
          .values({ discordMemberId: memberId, ...values })
          .onConflictDoUpdate({
            target: riotLink.discordMemberId,
            set: {
              ...values,
              playerCode: sql`COALESCE(${keepForSameAccount(riotLink.playerCode)}, excluded.player_code)`,
              soloTier: keepForSameAccount(riotLink.soloTier),
              soloDivision: keepForSameAccount(riotLink.soloDivision),
              soloLp: keepForSameAccount(riotLink.soloLp),
              peakTier: keepForSameAccount(riotLink.peakTier),
              peakAchievedDate: keepForSameAccount(riotLink.peakAchievedDate),
              rankUpdateDate: keepForSameAccount(riotLink.rankUpdateDate),
            },
          })
          .returning(linkView);
        await tx
          .delete(riotLinkChallenge)
          .where(eq(riotLinkChallenge.apiPuuid, challenge.apiPuuid));
        return link;
      });
    } catch (error) {
      // 찾은 기록을 그사이 다른 연동이 가져갔으면 기록 없이 연동하고 나중에 채운다.
      // 인증 행 삭제가 같은 트랜잭션이라 롤백으로 되살아나야 다시 시도할 수 있다.
      if (violatedConstraint(error) === PLAYER_CODE_UNIQUE) {
        return this.complete(challenge, now, null);
      }
      // 인증 대기 중에 다른 사람이 먼저 연동을 마친 경우다(api_puuid 유니크).
      if (isUniqueViolation(error)) throw new RiotLinkError(ALREADY_LINKED, 409);
      throw error;
    }
  }

  public async updatePositions(
    memberId: string,
    positions: RiotLinkPositions,
  ): Promise<RiotLinkView> {
    const [link] = await db
      .update(riotLink)
      .set(positions)
      .where(eq(riotLink.discordMemberId, memberId))
      .returning(linkView);
    if (!link) throw new RiotLinkError('Riot account is not linked', 404);
    return link;
  }

  public async unlink(memberId: string): Promise<void> {
    await db.delete(riotLinkChallenge).where(eq(riotLinkChallenge.discordMemberId, memberId));
    const deleted = await db
      .delete(riotLink)
      .where(eq(riotLink.discordMemberId, memberId))
      .returning({ discordMemberId: riotLink.discordMemberId });
    if (deleted.length === 0) throw new RiotLinkError('Riot account is not linked', 404);
  }

  /**
   * 진짜 주인이 디스코드를 새로 만든 경우처럼, 연동된 계정을 옮겨야 할 때 관리자가 푼다.
   * 연동 뒤 이름이 바뀌었어도 찾도록 저장된 이름이 아니라 Riot API로 api_puuid를 구한다.
   */
  public async adminUnlink(input: RiotIdInput): Promise<{ discordMemberId: string }> {
    const account = await callRiot(() =>
      getAccountByRiotId(input.riotName, input.riotTag, CALLER, RIOT_OPTIONS),
    );
    return db.transaction(async (tx) => {
      await tx.delete(riotLinkChallenge).where(eq(riotLinkChallenge.apiPuuid, account.puuid));
      const [deleted] = await tx
        .delete(riotLink)
        .where(eq(riotLink.apiPuuid, account.puuid))
        .returning({ discordMemberId: riotLink.discordMemberId });
      if (!deleted) throw new RiotLinkError('Riot account is not linked', 404);
      return deleted;
    });
  }

  public async rankForAccount(playerCode: string): Promise<RiotRankView | null> {
    const [rank] = await db
      .select(rankView)
      .from(riotLink)
      .where(eq(riotLink.playerCode, playerCode));
    return rank ?? null;
  }

  public async rankByRiotId({ riotName, riotTag }: RiotIdInput): Promise<RiotRankView | null> {
    // 연동 이름은 매일 갱신 때 개명을 따라가므로, 그 사이엔 이름을 넘긴 옛 주인의 연동에도 같은 이름이 남아 있다.
    const [rank] = await db
      .select(rankView)
      .from(riotLink)
      .where(
        and(
          sql`lower(${riotLink.riotName}) = lower(${riotName})`,
          sql`lower(${riotLink.riotNameTag}) = lower(${riotTag})`,
        ),
      )
      .orderBy(desc(riotLink.verifiedDate))
      .limit(1);
    return rank ?? null;
  }

  public async profile(memberId: string, now = new Date()): Promise<MyProfile> {
    // discord_member는 첫 웹 로그인 때 만들어지고 재로그인은 create_date를 건드리지 않아 사이트 가입일로 쓴다.
    const [member] = await db
      .select({ joinDate: discordMember.createDate })
      .from(discordMember)
      .where(eq(discordMember.id, memberId));
    const joinDate = member?.joinDate ?? null;
    const pendingRiotLink = await this.pendingChallenge(memberId, now);

    const [link] = await db
      .select(linkView)
      .from(riotLink)
      .where(eq(riotLink.discordMemberId, memberId));
    if (!link) return { joinDate, riotLink: null, subAccounts: [], pendingRiotLink };

    const playerCode = await this.fillPlayerCode(memberId, link);
    return {
      joinDate,
      riotLink: { ...link, playerCode },
      subAccounts: playerCode ? await this.subAccounts(playerCode) : [],
      pendingRiotLink,
    };
  }

  /** 만료 행은 백그라운드 확인이 1분마다 지우므로 그사이 남은 것을 거른다. */
  private async pendingChallenge(
    memberId: string,
    now: Date,
  ): Promise<RiotLinkChallengeResult | null> {
    const [pending] = await db
      .select({
        riotName: riotLinkChallenge.riotName,
        riotTag: riotLinkChallenge.riotNameTag,
        iconId: riotLinkChallenge.iconId,
        expiresDate: riotLinkChallenge.expiresDate,
      })
      .from(riotLinkChallenge)
      .where(
        and(
          eq(riotLinkChallenge.discordMemberId, memberId),
          gt(riotLinkChallenge.expiresDate, now),
        ),
      );
    if (!pending) return null;
    return { ...pending, iconName: CHALLENGE_ICONS.get(pending.iconId) ?? '' };
  }

  /**
   * 대회 신청 계정으로 쓰므로 한번 채운 값은 이름이 어긋나도 바꾸지 않는다. 개명 직후(매일 갱신 전) 옛 이름으로
   * 다시 찾으면 비거나 그 이름을 가져간 남의 기록으로 바뀐다. 다른 계정으로 다시 연동할 때만 새로 정한다.
   */
  private async fillPlayerCode(
    memberId: string,
    link: { playerCode: string | null; riotName: string; riotTag: string },
  ): Promise<string | null> {
    if (link.playerCode) return link.playerCode;
    const found = await this.findPlayerCode(memberId, link.riotName, link.riotTag);
    if (!found) return null;
    try {
      // 그사이 개명을 따라 이름이 바뀌었으면 옛 이름으로 찾은 값을 넣지 않는다.
      const [filled] = await db
        .update(riotLink)
        .set({ playerCode: found })
        .where(
          and(
            eq(riotLink.discordMemberId, memberId),
            isNull(riotLink.playerCode),
            eq(riotLink.riotName, link.riotName),
            eq(riotLink.riotNameTag, link.riotTag),
          ),
        )
        .returning({ playerCode: riotLink.playerCode });
      if (filled) return filled.playerCode;
      // 매일 갱신 등이 먼저 채웠을 수 있다.
      const [stored] = await db
        .select({ playerCode: riotLink.playerCode })
        .from(riotLink)
        .where(eq(riotLink.discordMemberId, memberId));
      return stored?.playerCode ?? null;
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /**
   * API puuid로는 riot_account를 찾을 수 없어 라이엇 ID로 찾는다. 같은 이름이 여럿이면 고르지 않고,
   * 남이 버린 이름을 가져와 연동해도 그 사람이 연동해 둔 기록은 가져오지 않는다.
   */
  private async findPlayerCode(
    memberId: string,
    riotName: string,
    riotTag: string,
  ): Promise<string | null> {
    const rows = await db
      .select({ playerCode: riotAccount.playerCode })
      .from(riotAccount)
      .where(
        and(
          sameRiotId(riotName, riotTag),
          sql`NOT EXISTS (SELECT 1 FROM ${riotLink} WHERE ${riotLink.playerCode} = ${riotAccount.playerCode} AND ${riotLink.discordMemberId} <> ${memberId})`,
        ),
      )
      .orderBy(desc(riotAccount.updateDate))
      .limit(2);
    return rows.length === 1 ? rows[0].playerCode : null;
  }

  /** 클랜 부캐 목록 화면처럼 가입(status 1) 중인 부캐만 보인다. 전적 합산은 탈퇴 부캐도 포함한다. */
  private async subAccounts(playerCode: string): Promise<SubAccountView[]> {
    return db
      .select({
        guildId: guildMember.guildId,
        guildName: guild.name,
        riotName: riotAccount.riotName,
        riotTag: riotAccount.riotNameTag,
      })
      .from(guildMember)
      .innerJoin(
        riotAccount,
        and(eq(riotAccount.playerCode, guildMember.account), eq(riotAccount.isDeleted, false)),
      )
      .innerJoin(guild, and(eq(guild.id, guildMember.guildId), eq(guild.isDeleted, false)))
      .where(
        and(
          eq(guildMember.mainAccount, playerCode),
          eq(guildMember.isMain, false),
          eq(guildMember.isDeleted, false),
          eq(guildMember.status, '1'),
        ),
      )
      .orderBy(asc(guild.name), asc(riotAccount.riotName), asc(riotAccount.riotNameTag));
  }

  private consume(memberId: string) {
    this.memberLimiter.consume(memberId);
    this.globalLimiter.consume('all');
  }
}

export const riotLinkService = new RiotLinkService();
