import {
  HOUR_MS,
  RECRUIT_ANY_LANE,
  RECRUIT_CLOSE_AFTER_MS,
  RECRUIT_DAYS,
  RECRUIT_LANES,
  RECRUIT_POST_HOUR_KST,
  RECRUIT_TIERS,
  RecruitDay,
  RecruitLane,
  RecruitStartMode,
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
  capacity: number;
  hasWait: boolean;
  maxTeams: number;
}

export const layoutOf = (r: RecruitLayoutSource): RecruitLayout => {
  if (r.recruitType === 'CUSTOM') {
    return {
      byLane: r.positionMode === 'LANE',
      capacity: CUSTOM_TEAM_SIZE,
      hasWait: true,
      maxTeams: (r.customSize ?? CUSTOM_TEAM_SIZE) / CUSTOM_TEAM_SIZE,
    };
  }
  if (r.recruitType === 'FLEX') return { byLane: false, capacity: 5, hasWait: false, maxTeams: 1 };
  return { byLane: false, capacity: r.aramSize ?? 5, hasWait: false, maxTeams: 1 };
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

export const fillsFirstTeam = (
  layout: RecruitLayout,
  entries: SeatedEntry[],
  teamNo: number | null,
  lane: string | null,
) => teamNo === 1 && isFull(layout, [...entries, { id: 0, teamNo, lane, seq: 0 }], 1);

export type PlacementError = 'recruit-full' | 'recruit-wait-not-open' | 'recruit-lane-full';

export type Placement =
  | { ok: true; teamNo: number | null; waitOpen: boolean; promoteWaitTo: number | null }
  | { ok: false; error: PlacementError };

/** 확정된 팀끼리는 사람을 옮기지 않으므로 기존 자리는 건드리지 않는다. */
export const placeEntry = (
  layout: RecruitLayout,
  state: { teamCount: number; waitOpen: boolean },
  entries: SeatedEntry[],
  lane: string | null,
): Placement => {
  for (let teamNo = 1; teamNo <= state.teamCount; teamNo += 1) {
    if (isVacant(layout, entries, teamNo, lane)) {
      const after = [...entries, { id: 0, teamNo, lane, seq: 0 }];
      const waitOpen = state.waitOpen || (layout.hasWait && isFull(layout, after, teamNo));
      return { ok: true, teamNo, waitOpen, promoteWaitTo: null };
    }
  }
  if (!layout.hasWait) return { ok: false, error: 'recruit-full' };
  if (!state.waitOpen) return { ok: false, error: 'recruit-wait-not-open' };
  if (isFull(layout, entries, null)) return { ok: false, error: 'recruit-full' };
  if (!isVacant(layout, entries, null, lane)) return { ok: false, error: 'recruit-lane-full' };

  const after = [...entries, { id: 0, teamNo: null, lane, seq: 0 }];
  const canAddTeam = state.teamCount < layout.maxTeams;
  const promoteWaitTo = canAddTeam && isFull(layout, after, null) ? state.teamCount + 1 : null;
  return { ok: true, teamNo: null, waitOpen: true, promoteWaitTo };
};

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
 * 지금 있는 칸 안에서만 라인을 바꾼다(확정된 팀끼리는 옮기지 않는다).
 * 대기에서 바꾼 라인에 팀 빈자리가 있으면 그 팀으로 올린다. 그대로 두면 나중에 온 새 신청이 그 자리를 먼저 차지한다.
 */
export const planLaneChange = (
  layout: RecruitLayout,
  teamCount: number,
  entries: SeatedEntry[],
  entry: SeatedEntry,
  lane: string | null,
): LaneChangePlan => {
  if (!layout.byLane) return { ok: true, teamNo: entry.teamNo, promote: null };
  const others = entries.filter((e) => e.id !== entry.id);

  if (entry.teamNo === null) {
    for (let teamNo = 1; teamNo <= teamCount; teamNo += 1) {
      if (isVacant(layout, others, teamNo, lane)) return { ok: true, teamNo, promote: null };
    }
    return isVacant(layout, others, null, lane)
      ? { ok: true, teamNo: null, promote: null }
      : { ok: false, error: 'recruit-lane-full' };
  }

  if (!isVacant(layout, others, entry.teamNo, lane))
    return { ok: false, error: 'recruit-lane-full' };
  const after = [...others, { ...entry, lane }];
  return {
    ok: true,
    teamNo: entry.teamNo,
    promote: pickPromotion(layout, after, { teamNo: entry.teamNo, lane: entry.lane }),
  };
};

export type LaneError = 'lane-required' | 'lane-not-allowed' | 'lane-invalid';

/** 종류·포지션 방식에 맞는 저장값. 자랭은 생략하면 상관없음이다. */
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
  if (r.recruitType === 'FLEX') {
    if (!lane) return { ok: true, lane: RECRUIT_ANY_LANE };
    return isLaneName(lane) || lane === RECRUIT_ANY_LANE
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

export const closeDateOf = (
  startMode: RecruitStartMode | string,
  startDate: Date | null,
  createDate: Date,
): Date => {
  const base = startMode === 'TIME' && startDate ? startDate : createDate;
  return new Date(base.getTime() + RECRUIT_CLOSE_AFTER_MS);
};

/** KST 기준 자정(UTC epoch ms). */
const kstMidnight = (ms: number) =>
  Math.floor((ms + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;

export const kstDateKey = (date: Date): string =>
  new Date(date.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);

const kstDayOf = (ms: number): RecruitDay => {
  const sundayFirst = new Date(ms + KST_OFFSET_MS).getUTCDay();
  return RECRUIT_DAYS[(sundayFirst + 6) % 7];
};

/** 시각 모집은 지금 이후, KST로 오늘·내일·모레 안이어야 한다. */
export const isStartDateAllowed = (startDate: Date, now: Date): boolean => {
  if (startDate.getTime() <= now.getTime()) return false;
  return startDate.getTime() < kstMidnight(now.getTime()) + 3 * DAY_MS;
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
