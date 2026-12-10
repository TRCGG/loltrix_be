import {
  HOUR_MS,
  RECRUIT_BRACKET_MIN_MEMBERS,
  RECRUIT_BRACKET_TEAM_SIZE,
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

export interface RecruitLayoutSource {
  recruitType: string;
  positionMode: string | null;
  aramSize: number | null;
  customSize?: number | null;
}

export interface RecruitLayout {
  byLane: boolean;
  capacity: number;
  laneCapacity: number;
  hasWait: boolean;
  /** 대진표 내전의 팀 수. 처음부터 이 수만큼 팀을 두고 대기 칸은 없다. */
  fixedTeams: number | null;
}

export const layoutOf = (r: RecruitLayoutSource): RecruitLayout => {
  const byLane = r.recruitType === 'CUSTOM' && r.positionMode === 'LANE';
  if (r.recruitType === 'CUSTOM') {
    const size = r.customSize ?? 10;
    if (size === 10) {
      return { byLane, capacity: 10, laneCapacity: LANE_CAPACITY, hasWait: true, fixedTeams: null };
    }
    return {
      byLane,
      capacity: RECRUIT_BRACKET_TEAM_SIZE,
      laneCapacity: 1,
      hasWait: false,
      fixedTeams: size / RECRUIT_BRACKET_TEAM_SIZE,
    };
  }
  const capacity = r.recruitType === 'FLEX' ? 5 : (r.aramSize ?? 5);
  return { byLane, capacity, laneCapacity: LANE_CAPACITY, hasWait: false, fixedTeams: null };
};

export const initialTeamCount = (layout: RecruitLayout) => layout.fixedTeams ?? 1;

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
  if (layout.byLane) return seated.filter((e) => e.lane === lane).length < layout.laneCapacity;
  return seated.length < layout.capacity;
};

export const isFull = (layout: RecruitLayout, entries: SeatedEntry[], teamNo: number | null) =>
  inSeat(entries, teamNo).length >= layout.capacity;

const teamNos = (teamCount: number) => Array.from({ length: teamCount }, (_, i) => i + 1);

export const confirmsWith = (
  layout: RecruitLayout,
  teamCount: number,
  entries: SeatedEntry[],
  teamNo: number | null,
  lane: string | null,
) => {
  if (teamNo === null) return false;
  const after = [...entries, { id: 0, teamNo, lane, seq: 0 }];
  if (layout.fixedTeams) return teamNos(teamCount).every((t) => isFull(layout, after, t));
  return teamNo === 1 && isFull(layout, after, 1);
};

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
  if (!layout.hasWait) {
    const allFull = teamNos(state.teamCount).every((t) => isFull(layout, entries, t));
    return { ok: false, error: layout.byLane && !allFull ? 'recruit-lane-full' : 'recruit-full' };
  }
  if (!state.waitOpen) return { ok: false, error: 'recruit-wait-not-open' };
  if (!isVacant(layout, entries, null, lane)) return { ok: false, error: 'recruit-lane-full' };

  const after = [...entries, { id: 0, teamNo: null, lane, seq: 0 }];
  const promoteWaitTo = isFull(layout, after, null) ? state.teamCount + 1 : null;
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

export interface BracketSource {
  key: string;
  take: 'WIN' | 'LOSE';
}

export interface BracketSlot {
  key: string;
  round: number;
  room: number | null;
  from: [BracketSource, BracketSource] | null;
}

const firstRound = (rooms: number): BracketSlot[] =>
  teamNos(rooms).map((room) => ({ key: `R1-${room}`, round: 1, room, from: null }));

const nextMatch = (
  key: string,
  round: number,
  a: string,
  b: string,
  take: BracketSource['take'],
): BracketSlot => ({
  key,
  round,
  room: null,
  from: [
    { key: a, take },
    { key: b, take },
  ],
});

/** 앞 칸이 뒤 칸보다 먼저 오도록 적는다(resolveBracket이 이 순서로 채운다). */
const BRACKETS: Record<number, BracketSlot[]> = {
  4: [
    ...firstRound(2),
    nextMatch('WIN', 2, 'R1-1', 'R1-2', 'WIN'),
    nextMatch('LOSE', 2, 'R1-1', 'R1-2', 'LOSE'),
  ],
  8: [
    ...firstRound(4),
    nextMatch('WIN-A', 2, 'R1-1', 'R1-2', 'WIN'),
    nextMatch('WIN-B', 2, 'R1-3', 'R1-4', 'WIN'),
    nextMatch('LOSE-A', 2, 'R1-1', 'R1-2', 'LOSE'),
    nextMatch('LOSE-B', 2, 'R1-3', 'R1-4', 'LOSE'),
    nextMatch('WIN-WIN', 3, 'WIN-A', 'WIN-B', 'WIN'),
    nextMatch('WIN-LOSE', 3, 'WIN-A', 'WIN-B', 'LOSE'),
    nextMatch('LOSE-WIN', 3, 'LOSE-A', 'LOSE-B', 'WIN'),
  ],
};

export const bracketSlots = (teams: number): BracketSlot[] => BRACKETS[teams] ?? [];

export const drawFirstRound = (teams: number, randomInt: (max: number) => number) => {
  const order = teamNos(teams);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return teamNos(teams / 2).map((room) => ({
    key: `R1-${room}`,
    teamA: order[room * 2 - 2],
    teamB: order[room * 2 - 1],
  }));
};

export interface BracketResult {
  key: string;
  teamA: number | null;
  teamB: number | null;
  winnerTeam: number | null;
}

export type ResolvedMatch = BracketSlot & Omit<BracketResult, 'key'>;

/** 저장된 승자가 지금 두 팀이 아니면 결과 없음으로 본다. */
export const resolveBracket = (teams: number, stored: BracketResult[]): ResolvedMatch[] => {
  const byKey = new Map(stored.map((s) => [s.key, s]));
  const resolved = new Map<string, ResolvedMatch>();
  const pick = ({ key, take }: BracketSource) => {
    const m = resolved.get(key);
    if (!m || m.winnerTeam === null) return null;
    if (take === 'WIN') return m.winnerTeam;
    return m.winnerTeam === m.teamA ? m.teamB : m.teamA;
  };
  bracketSlots(teams).forEach((slot) => {
    const s = byKey.get(slot.key);
    const teamA = slot.from ? pick(slot.from[0]) : (s?.teamA ?? null);
    const teamB = slot.from ? pick(slot.from[1]) : (s?.teamB ?? null);
    const winner = s?.winnerTeam ?? null;
    const valid =
      winner !== null && teamA !== null && teamB !== null && [teamA, teamB].includes(winner);
    resolved.set(slot.key, { ...slot, teamA, teamB, winnerTeam: valid ? winner : null });
  });
  return [...resolved.values()];
};

export const dependentsOf = (teams: number, key: string) =>
  bracketSlots(teams).filter((s) => s.from?.some((f) => f.key === key));

export const isBracketComplete = (resolved: ResolvedMatch[]) => {
  const last = Math.max(...resolved.map((m) => m.round));
  return (
    resolved.length > 0 &&
    resolved.filter((m) => m.round === last).every((m) => m.winnerTeam !== null)
  );
};

/** 리플 진영별 팀 인원(팀 번호 → 그 진영에 든 사람 수). */
export interface ReplaySides {
  winner: Map<number, number>;
  loser: Map<number, number>;
}

export const matchReplay = (
  resolved: ResolvedMatch[],
  sides: ReplaySides,
  isSkipped: (key: string) => boolean,
): { key: string; winnerTeam: number } | null => {
  const enough = (side: Map<number, number>, team: number) =>
    (side.get(team) ?? 0) >= RECRUIT_BRACKET_MIN_MEMBERS;
  for (const m of resolved) {
    if (m.winnerTeam !== null || m.teamA === null || m.teamB === null || isSkipped(m.key)) continue;
    if (enough(sides.winner, m.teamA) && enough(sides.loser, m.teamB)) {
      return { key: m.key, winnerTeam: m.teamA };
    }
    if (enough(sides.winner, m.teamB) && enough(sides.loser, m.teamA)) {
      return { key: m.key, winnerTeam: m.teamB };
    }
  }
  return null;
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
