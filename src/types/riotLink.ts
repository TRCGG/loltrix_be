import { CompetitionPosition, CompetitionSubPosition } from './competition.js';

/**
 * 인증에 지정하는 아이콘. 모든 계정이 처음부터 가진 기본 아이콘(0–28) 가운데 서로 헷갈리지 않는 것만 골랐다
 * (파랑·빨강 팀 미니언처럼 비슷한 그림은 뺐다). 이름은 롤 클라이언트 아이콘 화면에 보이는 그대로이며,
 * Data Dragon에는 이름이 없어 Community Dragon의 ko_kr summoner-icons.json title에서 옮겼다.
 */
export const CHALLENGE_ICONS: ReadonlyMap<number, string> = new Map([
  [4, '푸른 산 아이콘'],
  [6, '발바닥 아이콘'],
  [7, '연미복 장미 아이콘'],
  [8, '고대 골렘 아이콘'],
  [9, '단검 아이콘'],
  [18, '믹스 믹스 아이콘'],
  [19, '타곤 아이콘'],
  [20, '슈리마 아이콘'],
  [21, '생명의 나무 아이콘'],
  [28, '티버 아이콘'],
]);

export const CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const LOOKUP_CACHE_TTL_MS = 60 * 1000;

/**
 * lookup·challenge·verify 요청 수(인증 성공 시 티어 조회까지 요청 1건이 Riot을 최대 3번 부른다).
 * 연동이 Riot 키 한도를 다 쓰면 같은 키를 쓰는 리플 검증까지 막히므로 회원별과 전체를 함께 건다.
 */
export const RIOT_REQUESTS_PER_MEMBER_PER_MINUTE = 10;
export const RIOT_REQUESTS_PER_MINUTE = 15;
/** 백그라운드 인증 확인 1회에 Riot을 부르는 최대 건수. */
export const RIOT_POLL_PER_RUN = 10;
/** 서버가 꺼져 있다 켜졌을 때 한참 지난 만료까지 알리지 않도록, 이 안에 만료된 것만 알린다. */
export const EXPIRED_NOTICE_WINDOW_MS = 5 * 60 * 1000;

export const RIOT_NAME_MAX = 32;
export const RIOT_TAG_MAX = 8;

export interface RiotLinkPositions {
  mainPosition: CompetitionPosition;
  subPositions: CompetitionSubPosition[];
}

export interface RiotIdInput {
  riotName: string;
  riotTag: string;
}

export interface RiotAccountLookup {
  riotName: string;
  riotTag: string;
  profileIconId: number;
  summonerLevel: number;
}

export interface RiotLinkChallengeResult {
  riotName: string;
  riotTag: string;
  iconId: number;
  iconName: string;
  expiresDate: Date;
}

/**
 * 도전과제 "사다리 오르기"의 value는 그 계정이 찍은 가장 높은 솔로랭크 티어다(0=챌린저 … 9=아이언).
 * Riot 문서에는 없고 래더 실측으로 맞춘 값이다. 도전과제가 생긴 2022년 5월 이후 기록만 있고 LP는 없다.
 */
export const LADDER_CHALLENGE_ID = 210004;
export const LADDER_TIERS = [
  'CHALLENGER',
  'GRANDMASTER',
  'MASTER',
  'DIAMOND',
  'EMERALD',
  'PLATINUM',
  'GOLD',
  'SILVER',
  'BRONZE',
  'IRON',
] as const;

/** 매일 갱신에서 연동 1건(Riot 4콜)마다 쉬는 시간. 리플 검증과 같은 키 한도(2분 100콜)의 60%만 쓴다. */
export const RANK_REFRESH_PAUSE_MS = 8000;
export const RANK_REFRESH_MAX_FAIL_STREAK = 3;
/** 이보다 최근에 갱신된 연동(예: 오늘 인증)은 매일 갱신에서 건너뛴다. */
export const RANK_REFRESH_MIN_AGE_MS = 12 * 60 * 60 * 1000;

export interface RiotRank {
  /** null이면 솔로랭크 배치를 안 했다. */
  soloTier: string | null;
  /** 마스터 이상은 디비전이 없어 null이다. */
  soloDivision: string | null;
  soloLp: number | null;
  peakTier: string | null;
  /** 화면에는 연도만 보여 준다. */
  peakAchievedDate: Date | null;
  rankUpdateDate: Date;
}

/** 내전 전적 검색에 싣는 연동 계정의 티어. */
export interface RiotRankView {
  soloTier: string | null;
  soloDivision: string | null;
  soloLp: number | null;
  peakTier: string | null;
  peakAchievedDate: Date | null;
  /** null이면 아직 티어를 못 가져왔다(인증 직후 Riot 오류 등). 다음 매일 갱신에서 채운다. */
  rankUpdateDate: Date | null;
}

export interface RiotLinkView {
  riotName: string;
  riotTag: string;
  mainPosition: string;
  subPositions: string[];
  verifiedDate: Date;
  /** 인증에 지정한 아이콘이 아니라 원래 프로필 아이콘이다. */
  profileIconId: number | null;
  /** 이 계정의 내전 기록. 내전 기록이 아직 없으면 null이다. */
  playerCode: string | null;
}

export interface RiotLinkNotice {
  discordMemberId: string;
  riotName: string;
  riotTag: string;
}

export interface RiotLinkPollResult {
  verified: RiotLinkNotice[];
  expired: RiotLinkNotice[];
}

export interface SubAccountView {
  guildId: string;
  guildName: string;
  riotName: string;
  riotTag: string;
}

export interface MyProfile {
  /** 사이트 가입일(첫 디스코드 로그인 시각). */
  joinDate: Date | null;
  riotLink: RiotLinkView | null;
  subAccounts: SubAccountView[];
  /** 연동돼 있어도 다른 계정으로 바꾸는 중이면 있다. */
  pendingRiotLink: RiotLinkChallengeResult | null;
}

export interface MeResponse<T> {
  status: 'success' | 'error';
  message: string;
  data: T | null;
}

export class RiotLinkError extends Error {
  constructor(
    message: string,
    public readonly status: 404 | 409 | 429 | 503,
  ) {
    super(message);
    this.name = 'RiotLinkError';
  }
}
