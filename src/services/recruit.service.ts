import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, ne, sql } from 'drizzle-orm';
import { db, DbOrTx } from '../database/connectionPool.js';
import {
  discordGuildMember,
  discordMember,
  InsertRecruitLog,
  Recruit,
  recruit,
  RecruitEntry,
  recruitEntry,
  recruitLog,
  riotAccount,
  riotLink,
  riotPuuidMap,
} from '../database/schema.js';
import { mainAccountMap } from '../database/subAccountLink.js';
import { BusinessError } from '../types/error.js';
import { botNotifyService } from './botNotify.service.js';
import {
  HOUR_MS,
  MemberView,
  MyEntryView,
  RECRUIT_END_MIN_MEMBERS,
  RECRUIT_LOCKED_FIELDS,
  RECRUIT_CLOSE_DATE_DAYS,
  RECRUIT_START_DATE_DAYS,
  RECRUIT_TIME_CONFLICT_MS,
  RecruitActor,
  RecruitApplyBlock,
  RecruitBanPick,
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
  RecruitTimeConflict,
  RecruitTimeNotice,
  RecruitUpdateInput,
} from '../types/recruit.js';
import { matchParticipantService } from './matchParticipant.service.js';
import { systemConfigService } from './systemConfig.service.js';
import {
  closeDateAfter,
  hasOpenSeat,
  isAllFull,
  isDateAllowed,
  isFull,
  isTierEligible,
  isTierRangeValid,
  layoutOf,
  normalizeLane,
  opensWait,
  pickPromotion,
  placeEntry,
  planLaneChange,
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
  /** 모바시만. 시각 모집의 마감은 시작 시각에서 정해진다. */
  closeDate: Date | null;
  minTier: string | null;
  maxTier: string | null;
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
  const config: Config = {
    title: merged.title,
    recruitType: merged.recruitType,
    positionMode: isCustom ? (merged.positionMode ?? null) : drop('positionMode', 'unless CUSTOM'),
    series: isCustom ? (merged.series ?? null) : drop('series', 'unless CUSTOM'),
    banPick: isCustom ? (merged.banPick ?? null) : drop('banPick', 'unless CUSTOM'),
    aramSize:
      merged.recruitType === 'ARAM' ? (merged.aramSize ?? null) : drop('aramSize', 'unless ARAM'),
    customSize: isCustom ? (merged.customSize ?? 10) : drop('customSize', 'unless CUSTOM'),
    startMode: merged.startMode,
    startDate:
      merged.startMode === 'TIME' ? (merged.startDate ?? null) : drop('startDate', 'for MOBASI'),
    closeDate:
      merged.startMode === 'MOBASI' ? (merged.closeDate ?? null) : drop('closeDate', 'for TIME'),
    minTier: merged.minTier ?? null,
    maxTier: merged.maxTier ?? null,
    prizeGiver: merged.prizeGiver ?? null,
    prizeItem: merged.prizeItem ?? null,
  };
  if (isCustom) {
    CUSTOM_ONLY.forEach((key) => {
      if (!config[key]) throw invalid(`${key} is required for CUSTOM`);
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
    else if (key === 'closeDate') {
      if (value) patch.closeDate = new Date(value as string);
    } else (patch as Record<string, unknown>)[key] = value;
  });
  return patch;
};

const assertDateAllowed = (key: 'startDate' | 'closeDate', date: Date | null, now: Date) => {
  const days = key === 'startDate' ? RECRUIT_START_DATE_DAYS : RECRUIT_CLOSE_DATE_DAYS;
  if (date && !isDateAllowed(date, now, days)) {
    throw invalid(`${key} must be later than now and within ${days} days from today (KST)`);
  }
};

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
  closeDate: r.startMode === 'MOBASI' ? r.closeDate : null,
  minTier: r.minTier,
  maxTier: r.maxTier,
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

const prizeOf = (r: Recruit) =>
  r.prizeGiver || r.prizeItem ? { giver: r.prizeGiver, item: r.prizeItem } : null;

/** findTimeConflicts와 같은 기준을 이미 읽은 열린 모집 안에서 계산한다. */
const conflictsAmong = (row: Recruit, others: Recruit[], now: Date): RecruitTimeConflict[] => {
  if (row.startMode !== 'TIME' || !row.startDate || isClosedAt(row, now)) return [];
  const start = row.startDate.getTime();
  return others
    .filter(
      (o) =>
        o.id !== row.id &&
        o.startMode === 'TIME' &&
        o.startDate !== null &&
        !isClosedAt(o, now) &&
        Math.abs(o.startDate.getTime() - start) < RECRUIT_TIME_CONFLICT_MS,
    )
    .sort(
      (a, b) => (a.startDate as Date).getTime() - (b.startDate as Date).getTime() || a.id - b.id,
    )
    .map((o) => ({ recruitId: o.id, title: o.title, startDate: o.startDate as Date }));
};

const seated = (entries: RecruitEntry[]): SeatedEntry[] =>
  entries.filter(isActive).map((e) => ({ id: e.id, teamNo: e.teamNo, lane: e.lane, seq: e.seq }));

/**
 * @desc 시작 시각 변경을 알릴 대상과 내용. 바꾼 사람은 뺀다
 */
export const timeNotice = (
  guildId: string,
  from: Date | null,
  detail: RecruitDetail,
): RecruitTimeNotice | null => {
  const members = [...detail.teams.flatMap((t) => t.entries), ...(detail.wait?.entries ?? [])]
    .filter((e) => !e.isMe)
    .map((e) => ({ discordMemberId: e.memberId, timeConflicts: e.timeConflicts }));
  if (members.length === 0) return null;
  return {
    guildId,
    recruitId: detail.id,
    title: detail.title,
    from,
    to: detail.startDate,
    members,
  };
};

type Profile = { displayName: string; avatarUrl: string | null };
type RiotInfo = {
  riotName: string;
  riotTag: string;
  soloTier: string | null;
  soloDivision: string | null;
  mainPosition: string;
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
        mainPosition: riotLink.mainPosition,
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
    const memberIds = [
      row.createdBy,
      ...entries.map((e) => e.memberId),
      ...cancelled.flatMap((e) => (e.cancelledBy ? [e.cancelledBy] : [])),
    ];
    const activeIds = active.map((e) => e.memberId);
    const [profiles, riot, conflicts] = await Promise.all([
      this.loadProfiles(row.guildId, memberIds, executor),
      this.loadRiotInfo(activeIds, executor),
      this.findTimeConflicts(row, activeIds, now, executor),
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
        mainPosition: r?.mainPosition ?? null,
        applyDate: e.applyDate,
        isMe: e.memberId === actor.memberId,
        timeConflicts: conflicts.get(e.memberId) ?? [],
      };
    };

    const seats = seated(entries);
    const teams = Array.from({ length: layout.teamCount }, (_, i) => i + 1).map((teamNo) => ({
      teamNo,
      isFull: isFull(layout, seats, teamNo),
      entries: active.filter((e) => e.teamNo === teamNo).map(entryView),
    }));
    const listed = new Set(active.map((e) => e.memberId));
    const cancels: RecruitCancelView[] = cancelled
      .sort(
        (a, b) =>
          (b.cancelDate as Date).getTime() - (a.cancelDate as Date).getTime() || b.id - a.id,
      )
      .filter((e) => !listed.has(e.memberId) && listed.add(e.memberId))
      .map((e) => ({
        memberId: e.memberId,
        displayName: memberView(e.memberId).displayName,
        lane: e.lane as RecruitLane | null,
        teamNo: e.teamNo,
        reason: e.cancelReason ?? '',
        cancelledBy: e.cancelledBy ? memberView(e.cancelledBy) : null,
        cancelDate: e.cancelDate as Date,
      }));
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
      condition: { minTier: row.minTier, maxTier: row.maxTier },
      prize: prizeOf(row),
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
    };
  }

  /**
   * @desc 모집 목록 조회. open은 시작 시각 순(모바시는 만든 시각), closed는 최근 마감 순.
   * 신청 가능 여부(applyBlock)는 신청 API의 검사 순서를 따른다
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
    const [entries, account] = await Promise.all([
      this.findEntries(rows.map((r) => r.id)).then((all) => all.filter(isActive)),
      status === 'open' ? this.findLinkedAccount(memberId, db) : null,
    ]);
    // 열린 목록에는 그 클랜의 마감 전 모집이 모두 있으므로 겹침을 추가 조회 없이 계산한다.
    const myRecruits = rows.filter((r) =>
      entries.some((e) => e.recruitId === r.id && e.memberId === memberId),
    );

    return rows.map((row) => {
      const layout = layoutOf(row);
      const own = entries.filter((e) => e.recruitId === row.id);
      const seats = seated(own);
      const mine = own.find((e) => e.memberId === memberId);
      let fullTeamCount = 0;
      for (let teamNo = 1; teamNo <= layout.teamCount; teamNo += 1) {
        if (isFull(layout, seats, teamNo)) fullTeamCount += 1;
      }
      const myTimeConflicts = conflictsAmong(row, myRecruits, now);
      const applyBlock = (): RecruitApplyBlock | null => {
        if (mine || isClosedAt(row, now)) return null;
        if (!account) return 'riot-link-required';
        if (!isTierEligible(row, account.soloTier)) return 'recruit-tier-not-eligible';
        if (myTimeConflicts.length > 0) return 'recruit-time-conflict';
        return hasOpenSeat(layout, seats) ? null : 'recruit-full';
      };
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
        condition: { minTier: row.minTier, maxTier: row.maxTier },
        prize: prizeOf(row),
        entryCount: own.length,
        waitCount: own.filter((e) => e.teamNo === null).length,
        fullTeamCount,
        capacity: layout.capacity,
        myEntry: mine ? { teamNo: mine.teamNo, lane: mine.lane as RecruitLane | null } : null,
        myTimeConflicts,
        applyBlock: applyBlock(),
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
    assertDateAllowed('startDate', config.startDate, now);
    assertDateAllowed('closeDate', config.closeDate, now);
    return db.transaction(async (tx) => {
      const [row] = await tx
        .insert(recruit)
        .values({
          guildId,
          ...config,
          closeDate: config.closeDate ?? closeDateAfter(config.startDate ?? now),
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
   * @desc 모집 수정. 신청자가 있으면 잠긴 필드는 바꿀 수 없다.
   * 시작 시각이 바뀌면 겹치더라도 신청은 그대로 두고, 바꾼 사람을 뺀 신청자에게 알린다.
   */
  async update(
    guildId: string,
    id: number,
    input: RecruitUpdateInput,
    actor: RecruitActor,
    now = new Date(),
  ): Promise<RecruitDetail> {
    const { detail, notice } = await db.transaction(async (tx) => {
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
      if (startChanged) assertDateAllowed('startDate', config.startDate, now);
      if (config.closeDate?.getTime() !== current.closeDate?.getTime()) {
        assertDateAllowed('closeDate', config.closeDate, now);
      }
      if (config.startMode === 'MOBASI') config.closeDate ??= closeDateAfter(now);

      // 잠금이 풀려 있다는 건 남은 신청자가 없다는 뜻이다.
      const layoutChanged =
        config.recruitType !== current.recruitType ||
        config.positionMode !== current.positionMode ||
        config.aramSize !== current.aramSize ||
        config.customSize !== current.customSize;
      const [updated] = await tx
        .update(recruit)
        .set({
          ...config,
          closeDate: config.closeDate ?? closeDateAfter(config.startDate as Date),
          ...(layoutChanged ? { waitOpen: false } : {}),
        })
        .where(eq(recruit.id, row.id))
        .returning();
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
      const result = await this.buildDetail(updated, entries, actor, now, tx);
      return {
        detail: result,
        notice: startChanged ? timeNotice(guildId, current.startDate, result) : null,
      };
    });
    // 커밋 전에 보내면 롤백된 변경을 알릴 수 있다.
    if (notice) botNotifyService.notifyRecruitTime(notice);
    return detail;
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

      const entries = await this.findEntries([row.id], tx);
      if (entries.some((e) => isActive(e) && e.memberId === actor.memberId)) {
        throw fail('Already applied', 409, 'entry-duplicate');
      }
      const conflicts = await this.findTimeConflicts(row, [actor.memberId], now, tx);
      const conflict = conflicts.get(actor.memberId)?.[0];
      if (conflict) {
        throw fail(
          `Already applied to "${conflict.title}" starting at ${conflict.startDate.toISOString()}`,
          409,
          'recruit-time-conflict',
        );
      }

      const layout = layoutOf(row);
      const placement = placeEntry(layout, seated(entries), lane.lane);
      if (!placement.ok) {
        const messages = {
          'recruit-full': 'This recruit is full',
          'recruit-lane-full': 'This lane is full',
        };
        throw fail(messages[placement.error], 409, placement.error);
      }

      const seq = row.entrySeq + 1;
      await tx.insert(recruitEntry).values({
        recruitId: row.id,
        memberId: actor.memberId,
        lane: lane.lane,
        teamNo: placement.teamNo,
        seq,
        applyDate: now,
      });
      const applied = await this.findEntries([row.id], tx);
      const confirms = placement.teamNo !== null && isAllFull(layout, seated(applied));
      const [updated] = await tx
        .update(recruit)
        .set({
          entrySeq: seq,
          waitOpen: row.waitOpen || opensWait(layout, seated(applied), lane.lane),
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
      await insertRecruitLogs(tx, logs);
      return this.buildDetail(updated, applied, actor, now, tx);
    });
  }

  /**
   * @desc 사람마다 시작 시각이 겹치는 다른 모집(종류 무관). 모바시는 시작 시각이 없어 보지 않고,
   * 이 모집이나 상대 모집이 종료됐으면 겹침으로 보지 않는다
   */
  private async findTimeConflicts(
    row: Recruit,
    memberIds: string[],
    now: Date,
    executor: DbOrTx,
  ): Promise<Map<string, RecruitTimeConflict[]>> {
    const conflicts = new Map<string, RecruitTimeConflict[]>();
    if (
      row.startMode !== 'TIME' ||
      !row.startDate ||
      isClosedAt(row, now) ||
      memberIds.length === 0
    ) {
      return conflicts;
    }
    const start = row.startDate.getTime();
    const rows = await executor
      .select({
        memberId: recruitEntry.memberId,
        recruitId: recruit.id,
        title: recruit.title,
        startDate: recruit.startDate,
      })
      .from(recruitEntry)
      .innerJoin(recruit, eq(recruit.id, recruitEntry.recruitId))
      .where(
        and(
          inArray(recruitEntry.memberId, memberIds),
          isNull(recruitEntry.cancelDate),
          eq(recruit.guildId, row.guildId),
          ne(recruit.id, row.id),
          eq(recruit.startMode, 'TIME'),
          gt(recruit.closeDate, now),
          gt(recruit.startDate, new Date(start - RECRUIT_TIME_CONFLICT_MS)),
          lt(recruit.startDate, new Date(start + RECRUIT_TIME_CONFLICT_MS)),
        ),
      )
      .orderBy(asc(recruit.startDate), asc(recruit.id));
    rows.forEach(({ memberId, startDate, ...rest }) => {
      const list = conflicts.get(memberId) ?? [];
      list.push({ ...rest, startDate: startDate as Date });
      conflicts.set(memberId, list);
    });
    return conflicts;
  }

  /**
   * @desc 신청 취소. 본인 또는 운영진만. 팀에서 빠지면 대기 칸의 같은 라인 사람이 올라오고,
   * 올라올 사람이 없어 빈자리가 남으면 확정이 풀린다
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
      const reopens = row.confirmDate !== null && entry.teamNo !== null && !promoted;
      const updated = reopens ? { ...row, confirmDate: null } : row;
      if (reopens) {
        await tx.update(recruit).set({ confirmDate: null }).where(eq(recruit.id, row.id));
        logs.push({ recruitId: row.id, eventType: 'REOPEN', createDate: now });
      }
      await insertRecruitLogs(tx, logs);
      return this.buildDetail(updated, await this.findEntries([row.id], tx), actor, now, tx);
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
   * @desc 내 라인 변경. 바꿀 라인에 빈자리가 있어야 하고 신청 순서는 그대로다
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
      const layout = layoutOf(row);
      const plan = planLaneChange(
        layout,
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
          detail: {
            teamNo: entry.teamNo === null ? null : plan.teamNo,
            from: entry.lane,
            to: lane.lane,
          },
          createDate: now,
        },
      ];
      if (entry.teamNo === null && plan.teamNo !== null) {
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
      const changed = await this.findEntries([row.id], tx);
      // 다른 라인이 덜 찬 채로도 대기를 받으므로, 라인 변경으로 정원이 다 찰 수 있다.
      const confirms = !row.confirmDate && isAllFull(layout, seated(changed));
      if (confirms) logs.push({ recruitId: row.id, eventType: 'CONFIRM', createDate: now });
      const [updated] = await tx
        .update(recruit)
        .set({
          waitOpen: row.waitOpen || opensWait(layout, seated(changed), lane.lane),
          ...(confirms ? { confirmDate: now } : {}),
        })
        .where(eq(recruit.id, row.id))
        .returning();
      await insertRecruitLogs(tx, logs);
      return this.buildDetail(updated, changed, actor, now, tx);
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
    if (isClosedAt(row, now) && !row.endMatchId) {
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
   * @desc 그 경기 리플이 올라온 내전을 종료한다. 정원이 덜 찬 채로도 경기를 하므로 확정 여부는 보지 않는다. 잡에서 부른다.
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
      SELECT c.recruit_id, c.match_id, c.match_date
      FROM (
        SELECT r.id AS recruit_id, cm.id AS match_id, cm.create_date::timestamptz AS match_date,
          COUNT(DISTINCT e.member_id) AS member_count,
          r.confirm_date IS NOT NULL AS is_confirmed,
          COALESCE(r.start_date, r.create_date) AS start_date
        FROM recruit r
        JOIN recruit_entry e ON e.recruit_id = r.id AND e.cancel_date IS NULL AND e.team_no IS NOT NULL
        LEFT JOIN LATERAL (
          SELECT MAX(l.create_date) AS switch_date
          FROM recruit_log l
          WHERE l.recruit_id = r.id
            AND l.event_type = 'UPDATE'
            AND l.detail #>> '{changes,startMode,to}' = 'MOBASI'
        ) s ON TRUE
        JOIN riot_link rl ON rl.discord_member_id = e.member_id
        JOIN riot_puuid_map pm ON pm.api_puuid = rl.api_puuid
        JOIN riot_account ra ON ra.puuid = pm.puuid AND ra.is_deleted = false
        JOIN match_participant mp ON mp.player_code = ra.player_code AND mp.is_deleted = false
        JOIN custom_match cm ON cm.id = mp.custom_match_id
        WHERE r.recruit_type = 'CUSTOM'
          AND r.end_match_id IS NULL
          AND r.close_date > ${lookback}
          AND cm.guild_id = r.guild_id
          AND cm.game_type = '1'
          AND cm.is_deleted = false
          AND cm.create_date >= COALESCE(r.start_date, s.switch_date, r.create_date)
          AND cm.create_date >= e.apply_date
          AND cm.create_date < r.close_date
          AND NOT EXISTS (SELECT 1 FROM recruit u WHERE u.end_match_id = cm.id)
        GROUP BY r.id, cm.id, cm.create_date
        HAVING COUNT(DISTINCT e.member_id) >= ${RECRUIT_END_MIN_MEMBERS}
      ) c
      ORDER BY c.match_date, c.match_id,
        c.member_count DESC, c.is_confirmed DESC, c.start_date DESC, c.recruit_id
    `);

    let ended = 0;
    let failed = 0;
    // 같은 사람들이 두 모집에 신청해 두면 한 경기가 양쪽 후보가 된다. 더 잘 맞는 모집이 앞에 오도록 정렬해 두었으니 앞의 것만 쓴다.
    const usedMatches = new Set<string>();
    const doneRecruits = new Set<number>();
    const settle = (candidate: { recruit_id: number; match_id: string }) => {
      usedMatches.add(candidate.match_id);
      doneRecruits.add(candidate.recruit_id);
    };
    for (const candidate of rows) {
      if (usedMatches.has(candidate.match_id) || doneRecruits.has(candidate.recruit_id)) continue;
      const matchDate = new Date(candidate.match_date);
      try {
        await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(recruit)
            .where(eq(recruit.id, candidate.recruit_id))
            .for('update');
          if (!row || row.endMatchId || isClosedAt(row, matchDate)) return;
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
          settle(candidate);
        });
      } catch (error) {
        failed += 1;
        // 덜 맞는 모집이 이 경기를 가져가지 않게 남겨 두고 다음 실행에서 다시 한다.
        settle(candidate);
        console.error(`[recruitEnd] 모집 ${candidate.recruit_id} 종료 실패`, error);
      }
    }
    return { ended, failed };
  }
}

export const recruitService = new RecruitService();
