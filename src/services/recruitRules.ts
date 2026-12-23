import {
  HOUR_MS,
  RECRUIT_CLOSE_AFTER_MS,
  RECRUIT_DAYS,
  RECRUIT_LANES,
  RECRUIT_POST_HOUR_KST,
  RECRUIT_TIERS,
  RecruitDay,
  RecruitLane,
} from '../types/recruit.js';

const DAY_MS = 24 * HOUR_MS;
const KST_OFFSET_MS = 9 * HOUR_MS;
const LANE_CAPACITY = 2;
const CUSTOM_TEAM_SIZE = 10;

export interface RecruitLayoutSource {
  recruitType: string;
  positionMode: string | null;
  aramSize: number | null;
  customSize?: number | null;
}

export interface RecruitLayout {
  byLane: boolean;
  /** 팀 하나의 정원. 대기 칸의 정원이기도 하다. */
  capacity: number;
  hasWait: boolean;
  teamCount: number;
}

export const layoutOf = (r: RecruitLayoutSource): RecruitLayout => {
  if (r.recruitType === 'CUSTOM') {
    return {
      byLane: r.positionMode === 'LANE',
      capacity: CUSTOM_TEAM_SIZE,
      hasWait: true,
      teamCount: (r.customSize ?? CUSTOM_TEAM_SIZE) / CUSTOM_TEAM_SIZE,
    };
  }
  if (r.recruitType === 'FLEX') return { byLane: false, capacity: 5, hasWait: false, teamCount: 1 };
  return { byLane: false, capacity: r.aramSize ?? 5, hasWait: false, teamCount: 1 };
};

export interface SeatedEntry {
  id: number;
  teamNo: number | null;
  lane: string | null;
  seq: number;
}

const inSeat = (entries: SeatedEntry[], teamNo: number | null) =>
  entries.filter((e) => e.teamNo === teamNo);

export const isVacant = (
  layout: RecruitLayout,
  entries: SeatedEntry[],
  teamNo: number | null,
  lane: string | null,
): boolean => {
  const seated = inSeat(entries, teamNo);
  if (layout.byLane) return seated.filter((e) => e.lane === lane).length < LANE_CAPACITY;
  return seated.length < layout.capacity;
};

export const isFull = (layout: RecruitLayout, entries: SeatedEntry[], teamNo: number | null) =>
  inSeat(entries, teamNo).length >= layout.capacity;

const teamNosOf = (layout: RecruitLayout) =>
  Array.from({ length: layout.teamCount }, (_, i) => i + 1);

export const isAllFull = (layout: RecruitLayout, entries: SeatedEntry[]) =>
  teamNosOf(layout).every((teamNo) => isFull(layout, entries, teamNo));

const findVacantTeam = (layout: RecruitLayout, entries: SeatedEntry[], lane: string | null) =>
  teamNosOf(layout).find((teamNo) => isVacant(layout, entries, teamNo, lane)) ?? null;

export const opensWait = (layout: RecruitLayout, entries: SeatedEntry[], lane: string | null) =>
  layout.hasWait && findVacantTeam(layout, entries, lane) === null;

export type PlacementError = 'recruit-full' | 'recruit-lane-full';

export type Placement = { ok: true; teamNo: number | null } | { ok: false; error: PlacementError };

/** 낮은 번호 팀부터 채운다. 이미 앉은 사람의 팀은 옮기지 않는다. */
export const placeEntry = (
  layout: RecruitLayout,
  entries: SeatedEntry[],
  lane: string | null,
): Placement => {
  const teamNo = findVacantTeam(layout, entries, lane);
  if (teamNo !== null) return { ok: true, teamNo };
  if (!layout.hasWait || isFull(layout, entries, null)) return { ok: false, error: 'recruit-full' };
  if (!isVacant(layout, entries, null, lane)) return { ok: false, error: 'recruit-lane-full' };
  return { ok: true, teamNo: null };
};

/** 어느 라인으로든 신청해서 들어갈 자리(팀이나 대기)가 있는지. */
export const hasOpenSeat = (layout: RecruitLayout, entries: SeatedEntry[]): boolean =>
  (layout.byLane ? [...RECRUIT_LANES] : [null]).some(
    (lane) => placeEntry(layout, entries, lane).ok,
  );

export const pickPromotion = (
  layout: RecruitLayout,
  activeEntries: SeatedEntry[],
  vacated: { teamNo: number | null; lane: string | null },
): SeatedEntry | null => {
  if (!layout.hasWait || vacated.teamNo === null) return null;
  const candidates = inSeat(activeEntries, null)
    .filter((e) => !layout.byLane || e.lane === vacated.lane)
    .sort((a, b) => a.seq - b.seq);
  return candidates[0] ?? null;
};

export type LaneChangePlan =
  | { ok: true; teamNo: number | null; promote: SeatedEntry | null }
  | { ok: false; error: 'recruit-lane-full' };

/**
 * 팀에서는 같은 팀의 빈자리를 먼저 보고, 없으면 다른 팀의 빈자리로 간다. 팀에서 대기로는 내려가지 않는다.
 * 대기에서 바꾼 라인에 팀 빈자리가 있으면 그 팀으로 올린다. 그대로 두면 나중에 온 새 신청이 그 자리를 먼저 차지한다.
 */
export const planLaneChange = (
  layout: RecruitLayout,
  entries: SeatedEntry[],
  entry: SeatedEntry,
  lane: string | null,
): LaneChangePlan => {
  const others = entries.filter((e) => e.id !== entry.id);
  const keepsSeat = entry.teamNo !== null && isVacant(layout, others, entry.teamNo, lane);
  const teamNo = keepsSeat ? entry.teamNo : findVacantTeam(layout, others, lane);

  if (teamNo === null) {
    return entry.teamNo === null && isVacant(layout, others, null, lane)
      ? { ok: true, teamNo: null, promote: null }
      : { ok: false, error: 'recruit-lane-full' };
  }
  return { ok: true, teamNo, promote: pickPromotion(layout, others, entry) };
};

export type LaneError = 'lane-required' | 'lane-not-allowed' | 'lane-invalid';

export const normalizeLane = (
  r: { recruitType: string; positionMode: string | null },
  lane: string | undefined | null,
): { ok: true; lane: RecruitLane | null } | { ok: false; error: LaneError } => {
  const isLaneName = (v: string) => (RECRUIT_LANES as readonly string[]).includes(v);
  if (r.recruitType === 'CUSTOM' && r.positionMode === 'LANE') {
    if (!lane) return { ok: false, error: 'lane-required' };
    return isLaneName(lane)
      ? { ok: true, lane: lane as RecruitLane }
      : { ok: false, error: 'lane-invalid' };
  }
  return lane ? { ok: false, error: 'lane-not-allowed' } : { ok: true, lane: null };
};

const tierRank = (tier: string) => (RECRUIT_TIERS as readonly string[]).indexOf(tier);

const hasTierCondition = (r: { minTier: string | null; maxTier: string | null }) =>
  Boolean(r.minTier || r.maxTier);

export const isTierEligible = (
  r: { minTier: string | null; maxTier: string | null },
  soloTier: string | null,
): boolean => {
  if (!hasTierCondition(r)) return true;
  if (!soloTier || tierRank(soloTier) < 0) return false;
  const rank = tierRank(soloTier);
  if (r.minTier && rank < tierRank(r.minTier)) return false;
  if (r.maxTier && rank > tierRank(r.maxTier)) return false;
  return true;
};

export const isTierRangeValid = (minTier?: string | null, maxTier?: string | null) =>
  !minTier || !maxTier || tierRank(minTier) <= tierRank(maxTier);

export const closeDateAfter = (from: Date): Date =>
  new Date(from.getTime() + RECRUIT_CLOSE_AFTER_MS);

/** KST 기준 자정(UTC epoch ms). */
const kstMidnight = (ms: number) =>
  Math.floor((ms + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;

export const kstDateKey = (date: Date): string =>
  new Date(date.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);

const kstDayOf = (ms: number): RecruitDay => {
  const sundayFirst = new Date(ms + KST_OFFSET_MS).getUTCDay();
  return RECRUIT_DAYS[(sundayFirst + 6) % 7];
};

/** 지금 이후이고, KST로 오늘부터 세어 days일 안이어야 한다. */
export const isDateAllowed = (date: Date, now: Date, days: number): boolean => {
  if (date.getTime() <= now.getTime()) return false;
  return date.getTime() < kstMidnight(now.getTime()) + days * DAY_MS;
};

const parseStartTime = (startTime: string) => {
  const [h, m] = startTime.split(':').map(Number);
  return { hour: h, minute: m };
};

export interface ScheduleTiming {
  days: string[];
  startTime: string;
  lastPostDate: string | null;
}

export interface Occurrence {
  postDate: Date;
  startDate: Date;
  dateKey: string;
}

/** 12:00 이전(12:00 포함) 시작은 전날 12시에 올린다. */
const occurrenceOn = (dayMidnight: number, startTime: string): Occurrence => {
  const { hour, minute } = parseStartTime(startTime);
  const start = dayMidnight + hour * HOUR_MS + minute * 60 * 1000;
  // 12:00 시작을 그날 12:00에 올리면 올림과 시작이 같아 영영 올라가지 않는다.
  const isBeforePost = hour * 60 + minute <= RECRUIT_POST_HOUR_KST * 60;
  const postDay = isBeforePost ? dayMidnight - DAY_MS : dayMidnight;
  return {
    postDate: new Date(postDay + RECRUIT_POST_HOUR_KST * HOUR_MS),
    startDate: new Date(start),
    dateKey: kstDateKey(new Date(dayMidnight)),
  };
};

const isPending = (s: ScheduleTiming, o: Occurrence, now: Date) =>
  s.days.includes(kstDayOf(o.startDate.getTime())) &&
  o.startDate.getTime() > now.getTime() &&
  (!s.lastPostDate || o.dateKey > s.lastPostDate);

/**
 * 지금 올려야 하는 회차. 올림 시각이 지났고 아직 시작 전이며 올린 적 없는 회차다.
 * 올림 구간은 하루 하나뿐이라(12시~다음 12시) 이 구간에 시작하는 회차만 본다.
 */
export const dueOccurrence = (s: ScheduleTiming, now: Date): Occurrence | null => {
  const today = kstMidnight(now.getTime());
  const candidates = [today - DAY_MS, today, today + DAY_MS].map((d) =>
    occurrenceOn(d, s.startTime),
  );
  return (
    candidates.find((o) => o.postDate.getTime() <= now.getTime() && isPending(s, o, now)) ?? null
  );
};

/** 아직 올리지 않은 다음 회차(지금 올릴 차례인 회차 포함). */
export const nextOccurrence = (s: ScheduleTiming, now: Date): Occurrence | null => {
  const today = kstMidnight(now.getTime());
  for (let i = -1; i <= 8; i += 1) {
    const o = occurrenceOn(today + i * DAY_MS, s.startTime);
    if (isPending(s, o, now)) return o;
  }
  return null;
};
