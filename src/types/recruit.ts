export const RECRUIT_TYPES = ['CUSTOM', 'FLEX', 'ARAM'] as const;
export const RECRUIT_POSITION_MODES = ['LANE', 'FREE', 'AUTO'] as const;
export const RECRUIT_SERIES = ['TWO', 'BO3', 'BO5'] as const;
export const RECRUIT_BAN_PICKS = ['NORMAL', 'FEARLESS'] as const;
export const RECRUIT_ARAM_SIZES = [5, 10] as const;
/** 20·40명은 5인 팀으로 나눠 대진표를 만든다. */
export const RECRUIT_CUSTOM_SIZES = [10, 20, 40] as const;
export const RECRUIT_START_MODES = ['TIME', 'MOBASI'] as const;
export const RECRUIT_LANES = ['TOP', 'JUG', 'MID', 'ADC', 'SUP'] as const;
export const RECRUIT_ANY_LANE = 'ANY';
export const RECRUIT_TIERS = [
  'IRON',
  'BRONZE',
  'SILVER',
  'GOLD',
  'PLATINUM',
  'EMERALD',
  'DIAMOND',
  'MASTER',
  'GRANDMASTER',
  'CHALLENGER',
] as const;
export const RECRUIT_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export const RECRUIT_STATUSES = ['OPEN', 'CONFIRMED', 'ENDED'] as const;

export type RecruitType = (typeof RECRUIT_TYPES)[number];
export type RecruitPositionMode = (typeof RECRUIT_POSITION_MODES)[number];
export type RecruitSeries = (typeof RECRUIT_SERIES)[number];
export type RecruitBanPick = (typeof RECRUIT_BAN_PICKS)[number];
export type RecruitStartMode = (typeof RECRUIT_START_MODES)[number];
export type RecruitLane = (typeof RECRUIT_LANES)[number] | typeof RECRUIT_ANY_LANE;
export type RecruitTier = (typeof RECRUIT_TIERS)[number];
export type RecruitDay = (typeof RECRUIT_DAYS)[number];
export type RecruitStatus = (typeof RECRUIT_STATUSES)[number];

export const RECRUIT_TITLE_MAX = 30;
export const RECRUIT_PRIZE_GIVER_MAX = 20;
export const RECRUIT_PRIZE_ITEM_MAX = 30;
export const RECRUIT_CANCEL_REASON_MAX = 50;
export const RECRUIT_MIN_GAMES_MAX = 999;
export const RECRUIT_LIST_DEFAULT_LIMIT = 20;
export const RECRUIT_LIST_MAX_LIMIT = 50;

export const HOUR_MS = 60 * 60 * 1000;
export const RECRUIT_CLOSE_AFTER_MS = 6 * HOUR_MS;
export const RECRUIT_TIME_CONFLICT_MS = 2 * HOUR_MS;
export const RECRUIT_POST_HOUR_KST = 12;
/** 대타를 2명까지 허용한다. */
export const RECRUIT_END_MIN_MEMBERS = 8;
export const RECRUIT_BRACKET_TEAM_SIZE = 5;
/** 팀당 대타를 1명까지 허용한다(10명 내전 종료 기준과 같은 비율). */
export const RECRUIT_BRACKET_MIN_MEMBERS = 4;

/** 신청자가 있으면 바꿀 수 없는 필드. 이미 신청한 사람의 자격이나 자리가 달라진다. */
export const RECRUIT_LOCKED_FIELDS = [
  'recruitType',
  'positionMode',
  'aramSize',
  'customSize',
  'minTier',
  'maxTier',
  'minGames',
] as const;
export type RecruitLockedField = (typeof RECRUIT_LOCKED_FIELDS)[number];

export interface RecruitConfigInput {
  title: string;
  recruitType: RecruitType;
  positionMode?: RecruitPositionMode | null;
  series?: RecruitSeries | null;
  banPick?: RecruitBanPick | null;
  aramSize?: number | null;
  customSize?: number | null;
  startMode: RecruitStartMode;
  startDate?: string | null;
  minTier?: RecruitTier | null;
  maxTier?: RecruitTier | null;
  minGames?: number | null;
  prizeGiver?: string | null;
  prizeItem?: string | null;
}

export type RecruitUpdateInput = Partial<RecruitConfigInput>;

export interface RecruitScheduleInput {
  title: string;
  positionMode: RecruitPositionMode;
  series: RecruitSeries;
  banPick: RecruitBanPick;
  days: RecruitDay[];
  startTime: string;
  minTier?: RecruitTier | null;
  maxTier?: RecruitTier | null;
  minGames?: number | null;
  prizeGiver?: string | null;
  prizeItem?: string | null;
}

export type RecruitScheduleUpdateInput = Partial<RecruitScheduleInput> & { isActive?: boolean };

export interface MemberView {
  memberId: string;
  displayName: string;
}

export interface RecruitEntryView {
  entryId: number;
  order: number;
  memberId: string;
  displayName: string;
  avatarUrl: string | null;
  riotName: string | null;
  riotTag: string | null;
  soloTier: string | null;
  soloDivision: string | null;
  lane: RecruitLane | null;
  applyDate: Date;
  isMe: boolean;
}

export interface RecruitEntryCard {
  memberId: string;
  riotName: string | null;
  riotTag: string | null;
  soloTier: string | null;
  soloDivision: string | null;
  games: number;
  mostPicks: { champName: string | null; champNameEng: string | null; games: number }[];
}

export interface RecruitCancelView {
  memberId: string;
  displayName: string;
  lane: RecruitLane | null;
  teamNo: number | null;
  reason: string;
  cancelledBy: MemberView | null;
  cancelDate: Date;
}

export interface MyEntryView {
  entryId: number;
  order: number;
  teamNo: number | null;
  lane: RecruitLane | null;
}

export interface RecruitDetail {
  id: number;
  title: string;
  scheduleId: number | null;
  recruitType: RecruitType;
  positionMode: RecruitPositionMode | null;
  series: RecruitSeries | null;
  banPick: RecruitBanPick | null;
  aramSize: number | null;
  customSize: number | null;
  startMode: RecruitStartMode;
  startDate: Date | null;
  closeDate: Date;
  isClosed: boolean;
  status: RecruitStatus;
  confirmDate: Date | null;
  endMatchId: string | null;
  condition: { minTier: string | null; maxTier: string | null; minGames: number };
  prize: { giver: string | null; item: string | null } | null;
  createdBy: MemberView;
  teams: { teamNo: number; isFull: boolean; entries: RecruitEntryView[] }[];
  wait: { entries: RecruitEntryView[] } | null;
  cancels: RecruitCancelView[];
  me: { entry: MyEntryView | null; canEdit: boolean; canCancelOthers: boolean };
  lockedFields: RecruitLockedField[];
  bracket: RecruitBracketView | null;
}

export interface RecruitBracketSourceView {
  key: string;
  take: 'WIN' | 'LOSE';
}

export interface RecruitBracketMatchView {
  key: string;
  round: number;
  room: number | null;
  /** [0]이 teamA, [1]이 teamB 자리로 들어간다. 1판은 null. */
  from: [RecruitBracketSourceView, RecruitBracketSourceView] | null;
  teamA: number | null;
  teamB: number | null;
  winnerTeam: number | null;
  customMatchId: string | null;
  decidedBy: MemberView | null;
  decideDate: Date | null;
}

export interface RecruitBracketView {
  matches: RecruitBracketMatchView[];
}

export interface RecruitListItem {
  id: number;
  title: string;
  scheduleId: number | null;
  recruitType: RecruitType;
  positionMode: RecruitPositionMode | null;
  customSize: number | null;
  startMode: RecruitStartMode;
  startDate: Date | null;
  closeDate: Date;
  isClosed: boolean;
  status: RecruitStatus;
  confirmDate: Date | null;
  endMatchId: string | null;
  entryCount: number;
  fullTeamCount: number;
  capacity: number;
  myEntry: { teamNo: number | null; lane: RecruitLane | null } | null;
}

export interface RecruitScheduleView {
  id: number;
  title: string;
  positionMode: RecruitPositionMode;
  series: RecruitSeries;
  banPick: RecruitBanPick;
  days: RecruitDay[];
  startTime: string;
  condition: { minTier: string | null; maxTier: string | null; minGames: number };
  prize: { giver: string | null; item: string | null } | null;
  isActive: boolean;
  createdBy: MemberView;
  nextPostDate: Date | null;
  nextStartDate: Date | null;
}

export const RECRUIT_LOG_TYPES = [
  'CREATE',
  'SCHEDULE_POST',
  'UPDATE',
  'APPLY',
  'CANCEL',
  'LANE_CHANGE',
  'PROMOTE',
  'TEAM_CONFIRM',
  'CONFIRM',
  'BRACKET_DRAW',
  'MATCH_RESULT',
  'END',
  'CLOSE',
] as const;
export type RecruitLogType = (typeof RECRUIT_LOG_TYPES)[number];

export type RecruitFieldChanges = Record<string, { from: unknown; to: unknown }>;

export interface RecruitLogView {
  type: RecruitLogType;
  actor: MemberView | null;
  target: MemberView | null;
  detail: Record<string, unknown> | null;
  createDate: Date;
}

/** 요청 주체. 권한 판정은 라우트 쪽에서 끝내고 결과만 넘긴다. */
export interface RecruitActor {
  memberId: string;
  isManager: boolean;
}
