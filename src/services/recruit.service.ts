import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, sql } from 'drizzle-orm';
import { db, DbOrTx } from '../database/connectionPool.js';
import {
  customMatch,
  discordGuildMember,
  discordMember,
  matchParticipant,
  InsertRecruitLog,
  Recruit,
  recruit,
  RecruitEntry,
  recruitEntry,
  recruitLog,
  RecruitMatch,
  recruitMatch,
  riotAccount,
  riotLink,
  riotPuuidMap,
} from '../database/schema.js';
import { mainAccountMap, subAccountLink } from '../database/subAccountLink.js';
import { BusinessError } from '../types/error.js';
import {
  HOUR_MS,
  MemberView,
  MyEntryView,
  RECRUIT_END_MIN_MEMBERS,
  RECRUIT_LOCKED_FIELDS,
  RECRUIT_TIME_CONFLICT_MS,
  RecruitActor,
  RecruitBanPick,
  RecruitBracketView,
  RecruitCancelView,
  RecruitConfigInput,
  RecruitDetail,
  RecruitEntryCard,
  RecruitEntryView,
  RecruitFieldChanges,
  RecruitLogView,
  RecruitType,
  RecruitLane,
  RecruitListItem,
  RecruitLockedField,
  RecruitPositionMode,
  RecruitSeries,
  RecruitStartMode,
  RecruitStatus,
  RecruitUpdateInput,
} from '../types/recruit.js';
import { matchParticipantService } from './matchParticipant.service.js';
import { systemConfigService } from './systemConfig.service.js';
import {
  BracketResult,
  bracketSlots,
  closeDateOf,
  confirmsWith,
  dependentsOf,
  drawFirstRound,
  initialTeamCount,
  isBracketComplete,
  isFull,
  isStartDateAllowed,
  isTierEligible,
  isTierRangeValid,
  layoutOf,
  matchReplay,
  normalizeLane,
  pickPromotion,
  placeEntry,
  planLaneChange,
  ReplaySides,
  resolveBracket,
  SeatedEntry,
} from './recruitRules.js';

// mmrBatch의 단일 키(bigint)와 겹치지 않도록 두 개짜리(int4, int4) 키 공간을 쓴다.
const MEMBER_LOCK_CLASS = 359_001;

const fail = (message: string, status: number, type: string) =>
  new BusinessError(message, status, { type, isLoggable: false });

const recruitNotFound = () => fail('Recruit not found', 404, 'recruit-not-found');
const forbidden = () => fail('You cannot manage this recruit', 403, 'recruit-forbidden');
const closed = () => fail('This recruit is closed', 409, 'recruit-closed');
const invalid = (message: string) => fail(message, 400, 'recruit-invalid-input');
const bracketNotFound = () => fail('Bracket not found', 404, 'bracket-not-found');

const WIN_RESULT = '승';
const CARD_MOST_PICKS = 3;

type Config = {
  title: string;
  recruitType: RecruitType;
  positionMode: RecruitPositionMode | null;
  series: RecruitSeries | null;
  banPick: RecruitBanPick | null;
  aramSize: number | null;
  customSize: number | null;
  startMode: RecruitStartMode;
  startDate: Date | null;
  minTier: string | null;
  maxTier: string | null;
  minGames: number;
  prizeGiver: string | null;
  prizeItem: string | null;
};

const CUSTOM_ONLY = ['positionMode', 'series', 'banPick'] as const;

/**
 * @desc 종류·시작 방식에 맞지 않는 필드는 비운다. 단, 요청이 그 필드를 직접 보냈으면 잘못 보낸 것이라 400이다.
 * 수정은 기존 값과 합친 뒤 검사하므로, 종류를 바꿀 때 예전 종류의 필드를 함께 지우지 않아도 된다.
 */
export const resolveConfig = (
  merged: Partial<Config> & Pick<Config, 'title' | 'recruitType' | 'startMode'>,
  sent: Partial<Record<keyof Config, unknown>>,
): Config => {
  const has = (key: keyof Config) => sent[key] !== undefined && sent[key] !== null;
  const drop = (key: keyof Config, reason: string) => {
    if (has(key)) throw invalid(`${key} is not allowed ${reason}`);
    return null;
  };
  const isCustom = merged.recruitType === 'CUSTOM';
  const customSize = isCustom ? (merged.customSize ?? 10) : drop('customSize', 'unless CUSTOM');
  const isBracket = isCustom && customSize !== 10;
  const series = () => {
    if (!isCustom) return drop('series', 'unless CUSTOM');
    return isBracket ? drop('series', 'for 20 or 40-player CUSTOM') : (merged.series ?? null);
  };
  const config: Config = {
    title: merged.title,
    recruitType: merged.recruitType,
    positionMode: isCustom ? (merged.positionMode ?? null) : drop('positionMode', 'unless CUSTOM'),
    series: series(),
    banPick: isCustom ? (merged.banPick ?? null) : drop('banPick', 'unless CUSTOM'),
    aramSize:
      merged.recruitType === 'ARAM' ? (merged.aramSize ?? null) : drop('aramSize', 'unless ARAM'),
    customSize,
    startMode: merged.startMode,
    startDate:
      merged.startMode === 'TIME' ? (merged.startDate ?? null) : drop('startDate', 'for MOBASI'),
    minTier: merged.minTier ?? null,
    maxTier: merged.maxTier ?? null,
    minGames: merged.minGames ?? 0,
    prizeGiver: merged.prizeGiver ?? null,
    prizeItem: merged.prizeItem ?? null,
  };
  if (isCustom) {
    CUSTOM_ONLY.forEach((key) => {
      if (!config[key] && !(key === 'series' && isBracket)) {
        throw invalid(`${key} is required for CUSTOM`);
      }
    });
  }
  if (config.recruitType === 'ARAM' && !config.aramSize)
    throw invalid('aramSize is required for ARAM');
  if (config.startMode === 'TIME' && !config.startDate) {
    throw invalid('startDate is required for TIME');
  }
  if (!isTierRangeValid(config.minTier, config.maxTier)) {
    throw invalid('minTier cannot be higher than maxTier');
  }
  return config;
};

const toConfigPatch = (input: RecruitUpdateInput): Partial<Config> => {
  const patch: Partial<Config> = {};
  (Object.keys(input) as (keyof RecruitUpdateInput)[]).forEach((key) => {
    const value = input[key];
    if (value === undefined) return;
    if (key === 'startDate') patch.startDate = value ? new Date(value as string) : null;
    else if (key === 'minGames') patch.minGames = (value as number | null) ?? 0;
    else (patch as Record<string, unknown>)[key] = value;
  });
  return patch;
};

// 정기 내전이 올린 글처럼 인원을 따로 정하지 않은 내전은 10명이다.
const customSizeOf = (r: Pick<Recruit, 'recruitType' | 'customSize'>) =>
  r.recruitType === 'CUSTOM' ? (r.customSize ?? 10) : null;

const configOf = (r: Recruit): Config => ({
  title: r.title,
  recruitType: r.recruitType as RecruitType,
  positionMode: r.positionMode as RecruitPositionMode | null,
  series: r.series as RecruitSeries | null,
  banPick: r.banPick as RecruitBanPick | null,
  aramSize: r.aramSize,
  customSize: customSizeOf(r),
  startMode: r.startMode as RecruitStartMode,
  startDate: r.startDate,
  minTier: r.minTier,
  maxTier: r.maxTier,
  minGames: r.minGames,
  prizeGiver: r.prizeGiver,
  prizeItem: r.prizeItem,
});

/**
 * @desc 수정 전후 설정에서 바뀐 필드만 from/to로 뽑는다(UPDATE 로그용).
 */
export const configChanges = (before: Config, after: Config): RecruitFieldChanges => {
  const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
  const changes: RecruitFieldChanges = {};
  (Object.keys(after) as (keyof Config)[]).forEach((key) => {
    const from = plain(before[key]);
    const to = plain(after[key]);
    if (from !== to) changes[key] = { from, to };
  });
  return changes;
};

/**
 * @desc 참가 로그 기록. 기록과 변경이 함께 남거나 함께 사라지도록 변경과 같은 트랜잭션에서 부른다.
 */
export const insertRecruitLogs = async (executor: DbOrTx, logs: InsertRecruitLog[]) => {
  if (logs.length > 0) await executor.insert(recruitLog).values(logs);
};

const isClosedAt = (r: Pick<Recruit, 'closeDate'>, now: Date) =>
  r.closeDate.getTime() <= now.getTime();

const statusOf = (r: Pick<Recruit, 'closeDate' | 'confirmDate'>, now: Date): RecruitStatus => {
  if (isClosedAt(r, now)) return 'ENDED';
  return r.confirmDate ? 'CONFIRMED' : 'OPEN';
};

const isActive = (e: RecruitEntry) => e.cancelDate === null;

const toResult = (m: RecruitMatch): BracketResult => ({
  key: m.matchKey,
  teamA: m.teamA,
  teamB: m.teamB,
  winnerTeam: m.winnerTeam,
});

const seated = (entries: RecruitEntry[]): SeatedEntry[] =>
  entries.filter(isActive).map((e) => ({ id: e.id, teamNo: e.teamNo, lane: e.lane, seq: e.seq }));

type Profile = { displayName: string; avatarUrl: string | null };
type RiotInfo = {
  riotName: string;
  riotTag: string;
  soloTier: string | null;
  soloDivision: string | null;
};

/**
 * @desc 게임모집(내전신청) 서비스
 */
export class RecruitService {
  /**
   * @desc 그 클랜 별명(없으면 디스코드 이름)과 프로필 사진 조회
   */
  async loadProfiles(guildId: string, memberIds: string[], executor: DbOrTx = db) {
    const ids = [...new Set(memberIds)];
    const profiles = new Map<string, Profile>();
    if (ids.length === 0) return profiles;
    const rows = await executor
      .select({
        id: discordMember.id,
        displayName: discordMember.displayName,
        avatarUrl: discordMember.avatarUrl,
        nickname: discordGuildMember.nickname,
      })
      .from(discordMember)
      .leftJoin(
        discordGuildMember,
        and(
          eq(discordGuildMember.memberId, discordMember.id),
          eq(discordGuildMember.guildId, guildId),
          eq(discordGuildMember.isDeleted, false),
        ),
      )
      .where(inArray(discordMember.id, ids));
    rows.forEach((row) =>
      profiles.set(row.id, {
        displayName: row.nickname ?? row.displayName ?? row.id,
        avatarUrl: row.avatarUrl,
      }),
    );
    return profiles;
  }

  private async loadRiotInfo(memberIds: string[], executor: DbOrTx = db) {
    const ids = [...new Set(memberIds)];
    const info = new Map<string, RiotInfo>();
    if (ids.length === 0) return info;
    const rows = await executor
      .select({
        memberId: riotLink.discordMemberId,
        riotName: riotLink.riotName,
        riotTag: riotLink.riotNameTag,
        soloTier: riotLink.soloTier,
        soloDivision: riotLink.soloDivision,
      })
      .from(riotLink)
      .where(inArray(riotLink.discordMemberId, ids));
    rows.forEach(({ memberId, ...rest }) => info.set(memberId, rest));
    return info;
  }

  private async findRecruit(guildId: string, id: number, executor: DbOrTx = db, lock = false) {
    const query = executor
      .select()
      .from(recruit)
      .where(and(eq(recruit.id, id), eq(recruit.guildId, guildId)));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw recruitNotFound();
    return row;
  }

  private async findEntries(recruitIds: number[], executor: DbOrTx = db) {
    if (recruitIds.length === 0) return [];
    return executor
      .select()
      .from(recruitEntry)
      .where(inArray(recruitEntry.recruitId, recruitIds))
      .orderBy(asc(recruitEntry.seq));
  }

  /**
   * @desc 모집 상세 조회 (팀·대기·취소 인원·내 자리)
   */
  async getDetail(
    guildId: string,
    id: number,
    actor: RecruitActor,
    now = new Date(),
    executor: DbOrTx = db,
  ): Promise<RecruitDetail> {
    const row = await this.findRecruit(guildId, id, executor);
    const entries = await this.findEntries([row.id], executor);
    return this.buildDetail(row, entries, actor, now, executor);
  }

  /**
   * @desc 참가자 카드: 솔랭 티어와 이번 시즌 일반내전 판수·모스트 챔피언
   */
  async getEntryCard(guildId: string, id: number, memberId: string): Promise<RecruitEntryCard> {
    const row = await this.findRecruit(guildId, id);
    const entries = await this.findEntries([row.id]);
    // 모집에 없는 디스코드 ID로 남의 롤 계정을 알아내지 못하게 한다.
    if (!entries.some((e) => isActive(e) && e.memberId === memberId)) {
      throw fail('Entry not found', 404, 'entry-not-found');
    }
    const [riotInfo, account] = await Promise.all([
      this.loadRiotInfo([memberId]),
      this.findLinkedAccount(memberId, db),
    ]);
    const riot = riotInfo.get(memberId);
    const record = await this.loadSeasonRecord(guildId, account?.playerCode ?? null);
    return {
      memberId,
      riotName: riot?.riotName ?? null,
      riotTag: riot?.riotTag ?? null,
      soloTier: riot?.soloTier ?? null,
      soloDivision: riot?.soloDivision ?? null,
      ...record,
    };
  }

  private async loadSeasonRecord(
    guildId: string,
    playerCode: string | null,
  ): Promise<Pick<RecruitEntryCard, 'games' | 'mostPicks'>> {
    if (!playerCode) return { games: 0, mostPicks: [] };
    const [accounts, season] = await Promise.all([
      mainAccountMap(guildId, [playerCode]),
      systemConfigService.getConfigOrDefault('LOL_SEASON', 'error_season'),
    ]);
    const main = accounts.get(playerCode) as string;
    const [lines, { mostPicks }] = await Promise.all([
      matchParticipantService.getLineRecord(main, season, guildId),
      matchParticipantService.getMostPicks(main, season, guildId, 1, CARD_MOST_PICKS),
    ]);
    return {
      games: lines.reduce((sum, line) => sum + line.totalCount, 0),
      mostPicks: mostPicks.map((p) => ({
        champName: p.champName,
        champNameEng: p.champNameEng,
        games: p.totalCount,
      })),
    };
  }

  private async buildDetail(
    row: Recruit,
    entries: RecruitEntry[],
    actor: RecruitActor,
    now: Date,
    executor: DbOrTx,
  ): Promise<RecruitDetail> {
    const layout = layoutOf(row);
    const active = entries.filter(isActive);
    const cancelled = entries.filter((e) => !isActive(e));
    const matches = layout.fixedTeams ? await this.findMatches(row.id, executor) : [];
    const memberIds = [
      row.createdBy,
      ...entries.map((e) => e.memberId),
      ...cancelled.flatMap((e) => (e.cancelledBy ? [e.cancelledBy] : [])),
      ...matches.flatMap((m) => (m.decidedBy ? [m.decidedBy] : [])),
    ];
    const [profiles, riot] = await Promise.all([
      this.loadProfiles(row.guildId, memberIds, executor),
      this.loadRiotInfo(
        active.map((e) => e.memberId),
        executor,
      ),
    ]);
    const memberView = (memberId: string): MemberView => ({
      memberId,
      displayName: profiles.get(memberId)?.displayName ?? memberId,
    });
    const entryView = (e: RecruitEntry): RecruitEntryView => {
      const r = riot.get(e.memberId);
      return {
        entryId: e.id,
        order: e.seq,
        memberId: e.memberId,
        displayName: memberView(e.memberId).displayName,
        avatarUrl: profiles.get(e.memberId)?.avatarUrl ?? null,
        riotName: r?.riotName ?? null,
        riotTag: r?.riotTag ?? null,
        soloTier: r?.soloTier ?? null,
        soloDivision: r?.soloDivision ?? null,
        lane: e.lane as RecruitLane | null,
        applyDate: e.applyDate,
        isMe: e.memberId === actor.memberId,
      };
    };

    const seats = seated(entries);
    const teams = Array.from({ length: row.teamCount }, (_, i) => i + 1).map((teamNo) => ({
      teamNo,
      isFull: isFull(layout, seats, teamNo),
      entries: active.filter((e) => e.teamNo === teamNo).map(entryView),
    }));
    const cancels: RecruitCancelView[] = cancelled
      .sort(
        (a, b) =>
          (b.cancelDate as Date).getTime() - (a.cancelDate as Date).getTime() || b.id - a.id,
      )
      .map((e) => ({
        memberId: e.memberId,
        displayName: memberView(e.memberId).displayName,
        lane: e.lane as RecruitLane | null,
        teamNo: e.teamNo,
        reason: e.cancelReason ?? '',
        cancelledBy: e.cancelledBy ? memberView(e.cancelledBy) : null,
        cancelDate: e.cancelDate as Date,
      }));
    const bracket: RecruitBracketView | null =
      layout.fixedTeams && matches.length > 0
        ? {
            matches: resolveBracket(layout.fixedTeams, matches.map(toResult)).map((m) => {
              const s = matches.find((x) => x.matchKey === m.key);
              const decided = m.winnerTeam !== null;
              return {
                key: m.key,
                round: m.round,
                room: m.room,
                from: m.from,
                teamA: m.teamA,
                teamB: m.teamB,
                winnerTeam: m.winnerTeam,
                customMatchId: decided ? (s?.customMatchId ?? null) : null,
                decidedBy: decided && s?.decidedBy ? memberView(s.decidedBy) : null,
                decideDate: decided ? (s?.decideDate ?? null) : null,
              };
            }),
          }
        : null;
    const mine = active.find((e) => e.memberId === actor.memberId);
    const myEntry: MyEntryView | null = mine
      ? { entryId: mine.id, order: mine.seq, teamNo: mine.teamNo, lane: mine.lane as RecruitLane }
      : null;

    return {
      id: row.id,
      title: row.title,
      scheduleId: row.scheduleId,
      recruitType: row.recruitType as RecruitType,
      positionMode: row.positionMode as RecruitPositionMode | null,
      series: row.series as RecruitSeries | null,
      banPick: row.banPick as RecruitBanPick | null,
      aramSize: row.aramSize,
      customSize: customSizeOf(row),
      startMode: row.startMode as RecruitStartMode,
      startDate: row.startDate,
      closeDate: row.closeDate,
      isClosed: isClosedAt(row, now),
      status: statusOf(row, now),
      confirmDate: row.confirmDate,
      endMatchId: row.endMatchId,
      condition: { minTier: row.minTier, maxTier: row.maxTier, minGames: row.minGames },
      prize:
        row.prizeGiver || row.prizeItem ? { giver: row.prizeGiver, item: row.prizeItem } : null,
      createdBy: memberView(row.createdBy),
      teams,
      wait:
        layout.hasWait && row.waitOpen
          ? { entries: active.filter((e) => e.teamNo === null).map(entryView) }
          : null,
      cancels,
      me: {
        entry: myEntry,
        canEdit: actor.isManager || row.createdBy === actor.memberId,
        canCancelOthers: actor.isManager,
      },
      lockedFields: active.length > 0 ? [...RECRUIT_LOCKED_FIELDS] : [],
      bracket,
    };
  }

  private async findMatches(recruitId: number, executor: DbOrTx = db) {
    return executor.select().from(recruitMatch).where(eq(recruitMatch.recruitId, recruitId));
  }

  /**
   * @desc 모집 목록 조회. open은 시작 시각 순(모바시는 만든 시각), closed는 최근 마감 순
   */
  async list(
    guildId: string,
    status: 'open' | 'closed',
    limit: number,
    memberId: string,
    now = new Date(),
  ): Promise<RecruitListItem[]> {
    const rows =
      status === 'open'
        ? await db
            .select()
            .from(recruit)
            .where(and(eq(recruit.guildId, guildId), gt(recruit.closeDate, now)))
            .orderBy(sql`COALESCE(${recruit.startDate}, ${recruit.createDate})`, asc(recruit.id))
        : await db
            .select()
            .from(recruit)
            .where(and(eq(recruit.guildId, guildId), lte(recruit.closeDate, now)))
            .orderBy(desc(recruit.closeDate), desc(recruit.id))
            .limit(limit);
    const entries = (await this.findEntries(rows.map((r) => r.id))).filter(isActive);

    return rows.map((row) => {
      const layout = layoutOf(row);
      const own = entries.filter((e) => e.recruitId === row.id);
      const seats = seated(own);
      const mine = own.find((e) => e.memberId === memberId);
      let fullTeamCount = 0;
      for (let teamNo = 1; teamNo <= row.teamCount; teamNo += 1) {
        if (isFull(layout, seats, teamNo)) fullTeamCount += 1;
      }
      return {
        id: row.id,
        title: row.title,
        scheduleId: row.scheduleId,
        recruitType: row.recruitType as RecruitType,
        positionMode: row.positionMode as RecruitPositionMode | null,
        customSize: customSizeOf(row),
        startMode: row.startMode as RecruitStartMode,
        startDate: row.startDate,
        closeDate: row.closeDate,
        isClosed: isClosedAt(row, now),
        status: statusOf(row, now),
        confirmDate: row.confirmDate,
        endMatchId: row.endMatchId,
        entryCount: own.length,
        fullTeamCount,
        capacity: layout.capacity,
        myEntry: mine ? { teamNo: mine.teamNo, lane: mine.lane as RecruitLane | null } : null,
      };
    });
  }

  /**
   * @desc 모집 생성
   */
  async create(
    guildId: string,
    input: RecruitConfigInput,
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    const config = resolveConfig(toConfigPatch(input) as Config, input);
    if (config.startDate && !isStartDateAllowed(config.startDate, now)) {
      throw invalid('startDate must be later than now and within the day after tomorrow (KST)');
    }
    return db.transaction(async (tx) => {
      const [row] = await tx
        .insert(recruit)
        .values({
          guildId,
          ...config,
          closeDate: closeDateOf(config.startMode, config.startDate, now),
          teamCount: initialTeamCount(layoutOf(config)),
          createdBy: actor.memberId,
          createDate: now,
        })
        .returning();
      await insertRecruitLogs(tx, [
        { recruitId: row.id, eventType: 'CREATE', actorMemberId: actor.memberId, createDate: now },
      ]);
      return this.buildDetail(row, [], actor, now, tx);
    });
  }

  /**
   * @desc 모집 수정. 신청자가 있으면 잠긴 필드는 바꿀 수 없다
   */
  async update(
    guildId: string,
    id: number,
    input: RecruitUpdateInput,
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    return db.transaction(async (tx) => {
      const row = await this.findRecruit(guildId, id, tx, true);
      if (!actor.isManager && row.createdBy !== actor.memberId) throw forbidden();
      if (isClosedAt(row, now)) throw closed();

      const current = configOf(row);
      const patch = toConfigPatch(input);
      const entries = await this.findEntries([row.id], tx);
      if (entries.some(isActive)) {
        const changed = RECRUIT_LOCKED_FIELDS.filter(
          (key: RecruitLockedField) => patch[key] !== undefined && patch[key] !== current[key],
        );
        if (changed.length > 0) {
          throw fail(
            `Cannot change ${changed.join(', ')} while there are entries`,
            409,
            'recruit-field-locked',
          );
        }
      }

      const config = resolveConfig({ ...current, ...patch }, input);
      const startChanged =
        config.startMode !== current.startMode ||
        config.startDate?.getTime() !== current.startDate?.getTime();
      if (startChanged && config.startDate && !isStartDateAllowed(config.startDate, now)) {
        throw invalid('startDate must be later than now and within the day after tomorrow (KST)');
      }

      // 잠금이 풀려 있다는 건 남은 신청자가 없다는 뜻이다. 예전 팀 수가 남으면 새 정원에 곱해진다.
      const layoutChanged =
        config.recruitType !== current.recruitType ||
        config.positionMode !== current.positionMode ||
        config.aramSize !== current.aramSize ||
        config.customSize !== current.customSize;
      if (row.scheduleId !== null && config.customSize !== current.customSize) {
        throw invalid('customSize cannot be changed for a scheduled recruit');
      }
      // 대진은 한 번만 추첨한다. 추첨 뒤 신청자가 모두 빠져 잠금이 풀려도 자리 모양은 바꾸지 않는다.
      if (layoutChanged && row.confirmDate && layoutOf(row).fixedTeams) {
        throw fail(
          'Cannot change the layout after the bracket is drawn',
          409,
          'recruit-field-locked',
        );
      }
      const [updated] = await tx
        .update(recruit)
        .set({
          ...config,
          closeDate: closeDateOf(config.startMode, config.startDate, row.createDate),
          ...(layoutChanged
            ? {
                teamCount: initialTeamCount(layoutOf(config)),
                waitOpen: false,
                confirmDate: null,
              }
            : {}),
        })
        .where(eq(recruit.id, row.id))
        .returning();
      if (layoutChanged) await tx.delete(recruitMatch).where(eq(recruitMatch.recruitId, row.id));
      const changes = configChanges(current, config);
      if (Object.keys(changes).length > 0) {
        await insertRecruitLogs(tx, [
          {
            recruitId: row.id,
            eventType: 'UPDATE',
            actorMemberId: actor.memberId,
            detail: { changes },
            createDate: now,
          },
        ]);
      }
      return this.buildDetail(updated, entries, actor, now, tx);
    });
  }

  /**
   * @desc 모집 삭제. 만든 사람·운영진만. 신청·취소 기록과 참가 로그도 함께 지워진다
   */
  async remove(guildId: string, id: number, actor: RecruitActor): Promise<{ id: number }> {
    const row = await this.findRecruit(guildId, id);
    if (!actor.isManager && row.createdBy !== actor.memberId) throw forbidden();
    await db.delete(recruit).where(eq(recruit.id, row.id));
    return { id: row.id };
  }

  /** @desc 연동 계정의 그 클랜 일반내전 판수. 같은 클랜에 연결된 부캐 기록도 합친다. */
  async countCustomGames(guildId: string, playerCode: string | null, executor: DbOrTx = db) {
    if (!playerCode) return 0;
    const main = (await mainAccountMap(guildId, [playerCode], executor)).get(playerCode) as string;
    const link = subAccountLink('recruit_games_link', guildId, matchParticipant.playerCode);
    const [row] = await executor
      .select({ count: sql<number>`COUNT(DISTINCT ${customMatch.id})::int` })
      .from(matchParticipant)
      .innerJoin(customMatch, eq(customMatch.id, matchParticipant.customMatchId))
      .where(
        and(
          eq(customMatch.guildId, guildId),
          eq(customMatch.gameType, '1'),
          eq(customMatch.isDeleted, false),
          eq(matchParticipant.isDeleted, false),
          link.isPlayer(main),
        ),
      );
    return row?.count ?? 0;
  }

  private async findLinkedAccount(memberId: string, executor: DbOrTx) {
    const [row] = await executor
      .select({ soloTier: riotLink.soloTier, playerCode: riotAccount.playerCode })
      .from(riotLink)
      .leftJoin(riotPuuidMap, eq(riotPuuidMap.apiPuuid, riotLink.apiPuuid))
      .leftJoin(
        riotAccount,
        and(eq(riotAccount.puuid, riotPuuidMap.puuid), eq(riotAccount.isDeleted, false)),
      )
      .where(eq(riotLink.discordMemberId, memberId));
    return row ?? null;
  }

  /**
   * @desc 참가 신청. 자리(팀·대기)는 서버가 정한다
   */
  async apply(
    guildId: string,
    id: number,
    laneInput: string | undefined,
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    return db.transaction(async (tx) => {
      // 같은 사람의 두 신청이 서로의 시간 겹침을 못 보고 둘 다 들어가지 않게, 모집 잠금보다 먼저 잡는다.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${MEMBER_LOCK_CLASS}::int, hashtext(${actor.memberId}))`,
      );
      const row = await this.findRecruit(guildId, id, tx, true);
      if (isClosedAt(row, now)) throw closed();
      const lane = normalizeLane(row, laneInput);
      if (!lane.ok) throw invalid(`lane: ${lane.error}`);

      const account = await this.findLinkedAccount(actor.memberId, tx);
      if (!account) throw fail('Link your Riot account first', 403, 'riot-link-required');
      if (!isTierEligible(row, account.soloTier)) {
        throw fail('Your solo tier does not meet the condition', 403, 'recruit-tier-not-eligible');
      }
      if (row.minGames > 0) {
        const games = await this.countCustomGames(guildId, account.playerCode, tx);
        if (games < row.minGames) {
          throw fail(
            `Requires ${row.minGames} custom games in this clan (you have ${games})`,
            403,
            'recruit-games-not-eligible',
          );
        }
      }

      const entries = await this.findEntries([row.id], tx);
      if (entries.some((e) => isActive(e) && e.memberId === actor.memberId)) {
        throw fail('Already applied', 409, 'entry-duplicate');
      }
      if (row.recruitType === 'CUSTOM' && row.startMode === 'TIME' && row.startDate) {
        await this.assertNoTimeConflict(tx, row, actor.memberId);
      }

      const layout = layoutOf(row);
      const placement = placeEntry(layout, row, seated(entries), lane.lane);
      if (!placement.ok) {
        const messages = {
          'recruit-full': 'This recruit is full',
          'recruit-wait-not-open': 'The wait list opens after team 1 is full',
          'recruit-lane-full': 'This lane is full',
        };
        throw fail(messages[placement.error], 409, placement.error);
      }

      const confirms =
        row.confirmDate === null &&
        confirmsWith(layout, row.teamCount, seated(entries), placement.teamNo, lane.lane);

      const seq = row.entrySeq + 1;
      await tx.insert(recruitEntry).values({
        recruitId: row.id,
        memberId: actor.memberId,
        lane: lane.lane,
        teamNo: placement.teamNo,
        seq,
        applyDate: now,
      });
      if (placement.promoteWaitTo !== null) {
        await tx
          .update(recruitEntry)
          .set({ teamNo: placement.promoteWaitTo })
          .where(
            and(
              eq(recruitEntry.recruitId, row.id),
              isNull(recruitEntry.cancelDate),
              isNull(recruitEntry.teamNo),
            ),
          );
      }
      const [updated] = await tx
        .update(recruit)
        .set({
          entrySeq: seq,
          waitOpen: placement.waitOpen,
          teamCount: placement.promoteWaitTo ?? row.teamCount,
          ...(confirms ? { confirmDate: now } : {}),
        })
        .where(eq(recruit.id, row.id))
        .returning();
      const logs: InsertRecruitLog[] = [
        {
          recruitId: row.id,
          eventType: 'APPLY',
          actorMemberId: actor.memberId,
          targetMemberId: actor.memberId,
          detail: { teamNo: placement.teamNo, lane: lane.lane },
          createDate: now,
        },
      ];
      if (confirms) logs.push({ recruitId: row.id, eventType: 'CONFIRM', createDate: now });
      if (confirms && layout.fixedTeams) {
        logs.push(await this.drawBracket(tx, row.id, layout.fixedTeams, now));
      }
      if (placement.promoteWaitTo !== null) {
        logs.push({
          recruitId: row.id,
          eventType: 'TEAM_CONFIRM',
          detail: { teamNo: placement.promoteWaitTo },
          createDate: now,
        });
      }
      await insertRecruitLogs(tx, logs);
      return this.buildDetail(updated, await this.findEntries([row.id], tx), actor, now, tx);
    });
  }

  private async assertNoTimeConflict(tx: DbOrTx, row: Recruit, memberId: string) {
    const start = (row.startDate as Date).getTime();
    const [conflict] = await tx
      .select({ title: recruit.title, startDate: recruit.startDate })
      .from(recruitEntry)
      .innerJoin(recruit, eq(recruit.id, recruitEntry.recruitId))
      .where(
        and(
          eq(recruitEntry.memberId, memberId),
          isNull(recruitEntry.cancelDate),
          eq(recruit.guildId, row.guildId),
          ne(recruit.id, row.id),
          eq(recruit.recruitType, 'CUSTOM'),
          eq(recruit.startMode, 'TIME'),
          gt(recruit.startDate, new Date(start - RECRUIT_TIME_CONFLICT_MS)),
          lt(recruit.startDate, new Date(start + RECRUIT_TIME_CONFLICT_MS)),
        ),
      )
      .limit(1);
    if (conflict) {
      throw fail(
        `Already applied to "${conflict.title}" starting at ${(conflict.startDate as Date).toISOString()}`,
        409,
        'recruit-time-conflict',
      );
    }
  }

  /**
   * @desc 신청 취소. 본인 또는 운영진만. 확정 팀에서 빠지면 대기 칸의 같은 라인 사람이 올라온다
   */
  async cancel(
    guildId: string,
    id: number,
    input: { reason: string; memberId?: string },
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    const target = input.memberId ?? actor.memberId;
    if (target !== actor.memberId && !actor.isManager) throw forbidden();

    return db.transaction(async (tx) => {
      const row = await this.findRecruit(guildId, id, tx, true);
      if (isClosedAt(row, now)) throw closed();
      const entries = await this.findEntries([row.id], tx);
      const entry = entries.find((e) => isActive(e) && e.memberId === target);
      if (!entry) throw fail('Entry not found', 404, 'entry-not-found');

      await tx
        .update(recruitEntry)
        .set({
          cancelDate: now,
          cancelReason: input.reason,
          cancelledBy: target === actor.memberId ? null : actor.memberId,
        })
        .where(eq(recruitEntry.id, entry.id));

      const remaining = seated(entries).filter((e) => e.id !== entry.id);
      const promoted = pickPromotion(layoutOf(row), remaining, entry);
      const logs: InsertRecruitLog[] = [
        {
          recruitId: row.id,
          eventType: 'CANCEL',
          actorMemberId: actor.memberId,
          targetMemberId: target,
          detail: { teamNo: entry.teamNo, lane: entry.lane, reason: input.reason },
          createDate: now,
        },
      ];
      if (promoted) {
        await tx
          .update(recruitEntry)
          .set({ teamNo: entry.teamNo })
          .where(eq(recruitEntry.id, promoted.id));
        logs.push(this.promoteLog(row.id, entries, promoted, entry.teamNo as number, now));
      }
      await insertRecruitLogs(tx, logs);
      return this.buildDetail(row, await this.findEntries([row.id], tx), actor, now, tx);
    });
  }

  private promoteLog(
    recruitId: number,
    entries: RecruitEntry[],
    promoted: SeatedEntry,
    teamNo: number,
    now: Date,
  ): InsertRecruitLog {
    const memberId = entries.find((e) => e.id === promoted.id)?.memberId as string;
    return {
      recruitId,
      eventType: 'PROMOTE',
      targetMemberId: memberId,
      detail: { teamNo, lane: promoted.lane },
      createDate: now,
    };
  }

  /**
   * @desc 내 라인 변경. 지금 있는 칸(팀 또는 대기) 안에서만 바꾸고 신청 순서는 그대로다
   */
  async changeLane(
    guildId: string,
    id: number,
    laneInput: string,
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    return db.transaction(async (tx) => {
      const row = await this.findRecruit(guildId, id, tx, true);
      if (isClosedAt(row, now)) throw closed();
      const lane = normalizeLane(row, laneInput);
      if (!lane.ok) throw invalid(`lane: ${lane.error}`);

      const entries = await this.findEntries([row.id], tx);
      const entry = entries.find((e) => isActive(e) && e.memberId === actor.memberId);
      if (!entry) throw fail('Entry not found', 404, 'entry-not-found');
      if (entry.lane === lane.lane) return this.buildDetail(row, entries, actor, now, tx);

      const seats = seated(entries);
      const plan = planLaneChange(
        layoutOf(row),
        row.teamCount,
        seats,
        seats.find((e) => e.id === entry.id) as SeatedEntry,
        lane.lane,
      );
      if (!plan.ok) throw fail('This lane is full', 409, plan.error);

      await tx
        .update(recruitEntry)
        .set({ lane: lane.lane, teamNo: plan.teamNo })
        .where(eq(recruitEntry.id, entry.id));
      const logs: InsertRecruitLog[] = [
        {
          recruitId: row.id,
          eventType: 'LANE_CHANGE',
          actorMemberId: actor.memberId,
          targetMemberId: actor.memberId,
          detail: { teamNo: entry.teamNo, from: entry.lane, to: lane.lane },
          createDate: now,
        },
      ];
      if (plan.teamNo !== entry.teamNo) {
        logs.push({
          recruitId: row.id,
          eventType: 'PROMOTE',
          targetMemberId: actor.memberId,
          detail: { teamNo: plan.teamNo, lane: lane.lane },
          createDate: now,
        });
      }
      if (plan.promote) {
        await tx
          .update(recruitEntry)
          .set({ teamNo: entry.teamNo })
          .where(eq(recruitEntry.id, plan.promote.id));
        logs.push(this.promoteLog(row.id, entries, plan.promote, entry.teamNo as number, now));
      }
      await insertRecruitLogs(tx, logs);
      return this.buildDetail(row, await this.findEntries([row.id], tx), actor, now, tx);
    });
  }

  /**
   * @desc 참가 로그 조회 (오래된 순). 리플 없이 시간으로 마감됐으면 끝에 CLOSE를 붙인다
   */
  async listLogs(guildId: string, id: number, now = new Date()): Promise<RecruitLogView[]> {
    const row = await this.findRecruit(guildId, id);
    const rows = await db
      .select()
      .from(recruitLog)
      .where(eq(recruitLog.recruitId, row.id))
      .orderBy(asc(recruitLog.createDate), asc(recruitLog.id));
    const profiles = await this.loadProfiles(
      guildId,
      rows.flatMap((r) => [r.actorMemberId, r.targetMemberId].filter((m): m is string => !!m)),
    );
    const view = (memberId: string | null): MemberView | null =>
      memberId ? { memberId, displayName: profiles.get(memberId)?.displayName ?? memberId } : null;
    const logs: RecruitLogView[] = rows.map((r) => ({
      type: r.eventType,
      actor: view(r.actorMemberId),
      target: view(r.targetMemberId),
      detail: r.detail ?? null,
      createDate: r.createDate,
    }));
    if (isClosedAt(row, now) && !rows.some((r) => r.eventType === 'END')) {
      logs.push({
        type: 'CLOSE',
        actor: null,
        target: null,
        detail: null,
        createDate: row.closeDate,
      });
    }
    return logs;
  }

  /**
   * @desc 확정된 내전 중 그 경기 리플이 올라온 모집을 종료한다. 잡에서 부른다.
   */
  async endByReplays(now = new Date()) {
    // 잡이 잠시 멈췄어도 마감 직전에 올라온 리플을 놓치지 않게 마감 직후 모집까지 본다.
    const lookback = new Date(now.getTime() - HOUR_MS);
    // custom_match.create_date는 스키마상 TZ 없는 timestamp라 캐스팅 없이 읽으면 로컬 시각으로 해석될 수 있다.
    const { rows } = await db.execute<{
      recruit_id: number;
      match_id: string;
      match_date: Date;
    }>(sql`
      SELECT DISTINCT ON (c.recruit_id) c.recruit_id, c.match_id, c.match_date
      FROM (
        SELECT r.id AS recruit_id, cm.id AS match_id, cm.create_date::timestamptz AS match_date
        FROM recruit r
        JOIN recruit_entry e ON e.recruit_id = r.id AND e.cancel_date IS NULL AND e.team_no IS NOT NULL
        JOIN riot_link rl ON rl.discord_member_id = e.member_id
        JOIN riot_puuid_map pm ON pm.api_puuid = rl.api_puuid
        JOIN riot_account ra ON ra.puuid = pm.puuid AND ra.is_deleted = false
        JOIN match_participant mp ON mp.player_code = ra.player_code AND mp.is_deleted = false
        JOIN custom_match cm ON cm.id = mp.custom_match_id
        WHERE r.recruit_type = 'CUSTOM'
          AND COALESCE(r.custom_size, 10) = 10
          AND r.confirm_date IS NOT NULL
          AND r.end_match_id IS NULL
          AND r.close_date > ${lookback}
          AND cm.guild_id = r.guild_id
          AND cm.game_type = '1'
          AND cm.is_deleted = false
          AND cm.create_date >= COALESCE(r.start_date, r.confirm_date)
          AND cm.create_date < r.close_date
          AND NOT EXISTS (SELECT 1 FROM recruit u WHERE u.end_match_id = cm.id)
          AND NOT EXISTS (SELECT 1 FROM recruit_match x WHERE x.custom_match_id = cm.id)
        GROUP BY r.id, cm.id, cm.create_date, e.team_no
        HAVING COUNT(DISTINCT e.member_id) >= ${RECRUIT_END_MIN_MEMBERS}
      ) c
      ORDER BY c.recruit_id, c.match_date, c.match_id
    `);

    let ended = 0;
    let failed = 0;
    // 같은 경기가 두 모집의 후보로 동시에 잡히면 먼저 처리한 쪽만 쓴다(end_match_id 유니크).
    const used = new Set<string>();
    for (const candidate of rows) {
      if (used.has(candidate.match_id)) continue;
      const matchDate = new Date(candidate.match_date);
      try {
        await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(recruit)
            .where(eq(recruit.id, candidate.recruit_id))
            .for('update');
          if (!row || row.endMatchId || !row.confirmDate || isClosedAt(row, matchDate)) return;
          await tx
            .update(recruit)
            .set({ closeDate: matchDate, endMatchId: candidate.match_id })
            .where(eq(recruit.id, row.id));
          await insertRecruitLogs(tx, [
            {
              recruitId: row.id,
              eventType: 'END',
              detail: { customMatchId: candidate.match_id },
              createDate: matchDate,
            },
          ]);
          ended += 1;
          used.add(candidate.match_id);
        });
      } catch (error) {
        failed += 1;
        console.error(`[recruitEnd] 모집 ${candidate.recruit_id} 종료 실패`, error);
      }
    }
    return { ended, failed };
  }

  private async drawBracket(
    tx: DbOrTx,
    recruitId: number,
    teams: number,
    now: Date,
  ): Promise<InsertRecruitLog> {
    const firstRound = drawFirstRound(teams, randomInt);
    await tx.insert(recruitMatch).values(
      bracketSlots(teams).map((slot) => {
        const drawn = firstRound.find((m) => m.key === slot.key);
        return {
          recruitId,
          matchKey: slot.key,
          teamA: drawn?.teamA ?? null,
          teamB: drawn?.teamB ?? null,
        };
      }),
    );
    return {
      recruitId,
      eventType: 'BRACKET_DRAW',
      detail: { matches: firstRound },
      createDate: now,
    };
  }

  private async endBracketIfDone(
    tx: DbOrTx,
    row: Recruit,
    teams: number,
    stored: RecruitMatch[],
  ): Promise<InsertRecruitLog | null> {
    const resolved = resolveBracket(teams, stored.map(toResult));
    if (!isBracketComplete(resolved)) return null;
    const lastRound = Math.max(...resolved.map((m) => m.round));
    const finals = new Set(resolved.filter((m) => m.round === lastRound).map((m) => m.key));
    const at = Math.max(
      ...stored.filter((m) => finals.has(m.matchKey)).map((m) => (m.decideDate as Date).getTime()),
    );
    if (at >= row.closeDate.getTime()) return null;
    const [ended] = await tx
      .select({ id: recruitLog.id })
      .from(recruitLog)
      .where(and(eq(recruitLog.recruitId, row.id), eq(recruitLog.eventType, 'END')))
      .limit(1);
    if (ended) return null;
    const endDate = new Date(at);
    await tx.update(recruit).set({ closeDate: endDate }).where(eq(recruit.id, row.id));
    return { recruitId: row.id, eventType: 'END', createDate: endDate };
  }

  /**
   * @desc 진행자가 대진 칸의 승자를 정하거나 바꾸거나 비운다(winnerTeam null). 다음 칸 결과가 이미 났으면 바꿀 수 없다
   */
  async setMatchResult(
    guildId: string,
    id: number,
    matchKey: string,
    winnerTeam: number | null,
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    return db.transaction(async (tx) => {
      const row = await this.findRecruit(guildId, id, tx, true);
      if (!actor.isManager && row.createdBy !== actor.memberId) throw forbidden();
      const teams = layoutOf(row).fixedTeams;
      if (!teams) throw bracketNotFound();
      const stored = await this.findMatches(row.id, tx);
      if (stored.length === 0) throw bracketNotFound();
      const current = stored.find((m) => m.matchKey === matchKey);
      if (!current) throw fail('Bracket match not found', 404, 'bracket-match-not-found');

      const resolved = resolveBracket(teams, stored.map(toResult));
      const slot = resolved.find((m) => m.key === matchKey) as (typeof resolved)[number];
      if (slot.teamA === null || slot.teamB === null) {
        throw fail('Both teams are not decided yet', 409, 'bracket-match-not-ready');
      }
      if (winnerTeam !== null && winnerTeam !== slot.teamA && winnerTeam !== slot.teamB) {
        throw invalid('winnerTeam must be one of the two teams');
      }
      if (winnerTeam === slot.winnerTeam) return this.getDetail(guildId, id, actor, now, tx);
      const locked = dependentsOf(teams, matchKey).some(
        (d) => resolved.find((m) => m.key === d.key)?.winnerTeam !== null,
      );
      if (locked) throw fail('Clear the next match first', 409, 'bracket-match-locked');

      const change = {
        winnerTeam,
        customMatchId: null,
        // 진행자가 고친 리플 결과를 다음 잡이 다시 채우지 않게 한다.
        skipMatchIds: current.customMatchId
          ? [...current.skipMatchIds, current.customMatchId]
          : current.skipMatchIds,
        decidedBy: winnerTeam === null ? null : actor.memberId,
        decideDate: winnerTeam === null ? null : now,
      };
      await tx
        .update(recruitMatch)
        .set(change)
        .where(and(eq(recruitMatch.recruitId, row.id), eq(recruitMatch.matchKey, matchKey)));
      Object.assign(current, change);

      const logs: InsertRecruitLog[] = [
        {
          recruitId: row.id,
          eventType: 'MATCH_RESULT',
          actorMemberId: actor.memberId,
          detail: { matchKey, winnerTeam },
          createDate: now,
        },
      ];
      const end = await this.endBracketIfDone(tx, row, teams, stored);
      if (end) logs.push(end);
      await insertRecruitLogs(tx, logs);
      return this.getDetail(guildId, id, actor, now, tx);
    });
  }

  /**
   * @desc 20·40명 내전 대진표의 빈 칸을 올라온 리플 결과로 채운다. 잡에서 부른다.
   */
  async advanceBrackets(now = new Date()) {
    const lookback = new Date(now.getTime() - HOUR_MS);
    const targets = await db
      .select({ id: recruit.id })
      .from(recruit)
      .where(
        and(
          eq(recruit.recruitType, 'CUSTOM'),
          inArray(recruit.customSize, [20, 40]),
          isNotNull(recruit.confirmDate),
          gt(recruit.closeDate, lookback),
          sql`EXISTS (SELECT 1 FROM recruit_match m WHERE m.recruit_id = ${recruit.id} AND m.winner_team IS NULL)`,
        ),
      );
    let decided = 0;
    let failed = 0;
    for (const { id } of targets) {
      try {
        decided += await db.transaction((tx) => this.advanceBracket(tx, id));
      } catch (error) {
        failed += 1;
        console.error(`[recruitBracket] 모집 ${id} 대진 반영 실패`, error);
      }
    }
    return { decided, failed };
  }

  private async advanceBracket(tx: DbOrTx, id: number) {
    const [row] = await tx.select().from(recruit).where(eq(recruit.id, id)).for('update');
    const teams = row ? layoutOf(row).fixedTeams : null;
    if (!row || !teams || !row.confirmDate) return 0;
    const stored = await this.findMatches(row.id, tx);
    const replays = await this.findBracketReplays(tx, row);

    const used = new Set<string>();
    const logs: InsertRecruitLog[] = [];
    // 앞 칸 결과가 나야 뒤 칸 팀이 정해지므로, 칸이 하나 채워질 때마다 처음 리플부터 다시 본다.
    let progressed = true;
    while (progressed) {
      progressed = false;
      const resolved = resolveBracket(teams, stored.map(toResult));
      for (const replay of replays) {
        if (used.has(replay.matchId)) continue;
        const hit = matchReplay(resolved, replay.sides, (key) =>
          stored.some((m) => m.matchKey === key && m.skipMatchIds.includes(replay.matchId)),
        );
        if (!hit) continue;
        const slot = stored.find((m) => m.matchKey === hit.key) as RecruitMatch;
        const change = {
          winnerTeam: hit.winnerTeam,
          customMatchId: replay.matchId,
          decidedBy: null,
          decideDate: replay.matchDate,
        };
        await tx
          .update(recruitMatch)
          .set(change)
          .where(and(eq(recruitMatch.recruitId, row.id), eq(recruitMatch.matchKey, hit.key)));
        Object.assign(slot, change);
        logs.push({
          recruitId: row.id,
          eventType: 'MATCH_RESULT',
          detail: { matchKey: hit.key, winnerTeam: hit.winnerTeam, customMatchId: replay.matchId },
          createDate: replay.matchDate,
        });
        used.add(replay.matchId);
        progressed = true;
        break;
      }
    }
    if (logs.length === 0) return 0;
    const end = await this.endBracketIfDone(tx, row, teams, stored);
    if (end) logs.push(end);
    await insertRecruitLogs(tx, logs);
    return logs.filter((l) => l.eventType === 'MATCH_RESULT').length;
  }

  private async findBracketReplays(tx: DbOrTx, row: Recruit) {
    // 시각 모집은 시작 뒤에도 정원이 차 추첨될 수 있다. 추첨 전에 한 경기는 대진 경기가 아니다.
    const from = new Date(
      Math.max(row.startDate?.getTime() ?? 0, (row.confirmDate as Date).getTime()),
    );
    // 스키마상 create_date는 TZ 없는 timestamp라 Date를 넘기면 로컬 시각으로 비교될 수 있다. ISO(UTC)로 넘긴다.
    const { rows } = await tx.execute<{
      match_id: string;
      match_date: Date;
      team_no: number;
      win: boolean;
      members: number;
    }>(sql`
      SELECT cm.id AS match_id, cm.create_date::timestamptz AS match_date, e.team_no,
             mp.game_result = ${WIN_RESULT} AS win, COUNT(DISTINCT e.member_id)::int AS members
      FROM recruit_entry e
      JOIN riot_link rl ON rl.discord_member_id = e.member_id
      JOIN riot_puuid_map pm ON pm.api_puuid = rl.api_puuid
      JOIN riot_account ra ON ra.puuid = pm.puuid AND ra.is_deleted = false
      JOIN match_participant mp ON mp.player_code = ra.player_code AND mp.is_deleted = false
      JOIN custom_match cm ON cm.id = mp.custom_match_id
      WHERE e.recruit_id = ${row.id}
        AND e.cancel_date IS NULL
        AND e.team_no IS NOT NULL
        AND cm.guild_id = ${row.guildId}
        AND cm.game_type = '1'
        AND cm.is_deleted = false
        AND cm.create_date >= ${from.toISOString()}
        AND cm.create_date < ${row.closeDate.toISOString()}
        AND NOT EXISTS (SELECT 1 FROM recruit u WHERE u.end_match_id = cm.id)
        AND NOT EXISTS (SELECT 1 FROM recruit_match x WHERE x.custom_match_id = cm.id)
      GROUP BY cm.id, cm.create_date, e.team_no, mp.game_result
      ORDER BY match_date, match_id
    `);
    const replays: { matchId: string; matchDate: Date; sides: ReplaySides }[] = [];
    rows.forEach((r) => {
      let replay = replays.find((x) => x.matchId === r.match_id);
      if (!replay) {
        replay = {
          matchId: r.match_id,
          matchDate: new Date(r.match_date),
          sides: { winner: new Map(), loser: new Map() },
        };
        replays.push(replay);
      }
      (r.win ? replay.sides.winner : replay.sides.loser).set(r.team_no, r.members);
    });
    return replays;
  }
}

export const recruitService = new RecruitService();
