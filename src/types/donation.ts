export const DONATION_AMOUNT_MIN = 1_000;
export const DONATION_AMOUNT_MAX = 10_000_000;
export const DONATION_MESSAGE_MAX = 100;
export const DONATION_NAME_MAX = 20;
/** 승인 대기 건이 이만큼 쌓이면 새 후원 등록을 막는다. 관리 채널 도배 방지. */
export const DONATION_PENDING_LIMIT = 3;
/** 통계·리더보드의 datePreset과 같은 이름을 쓴다. recent30=최근 30일. */
export const DONATION_RECENT_PRESETS = ['recent30'] as const;
export type DonationRecentPreset = (typeof DONATION_RECENT_PRESETS)[number];

export const DONATION_STATUSES = ['pending', 'confirmed', 'rejected'] as const;
export type DonationStatus = (typeof DONATION_STATUSES)[number];

export const DONATION_DECISIONS = ['confirmed', 'rejected'] as const;
export type DonationDecision = (typeof DONATION_DECISIONS)[number];

export interface DonationCreateInput {
  amount: number;
  message?: string | null;
  depositorName: string;
  displayName?: string | null;
  isAnonymous: boolean;
}

export interface DonationCreateResult {
  id: number;
  amount: number;
  status: DonationStatus;
  createDate: Date;
}

/** 익명이면 displayName은 null이다. */
export interface DonationRankingItem {
  rank: number;
  displayName: string | null;
  isAnonymous: boolean;
  totalAmount: number;
  donationCount: number;
}

export interface DonationRecentItem {
  id: number;
  displayName: string | null;
  isAnonymous: boolean;
  amount: number;
  message: string | null;
  createDate: Date;
}

export interface AdminDonationItem {
  id: number;
  discordMemberId: string;
  memberName: string | null;
  amount: number;
  message: string | null;
  depositorName: string;
  displayName: string | null;
  isAnonymous: boolean;
  status: string;
  processedBy: string | null;
  processedDate: Date | null;
  createDate: Date;
}

/** 저장 결과(RETURNING)라 조인이 필요한 memberName은 없다. */
export type DonationRecord = Omit<AdminDonationItem, 'memberName'>;

export interface DonationResponse<T> {
  status: 'success' | 'error';
  message: string;
  data: T | null;
}

/** 429: 승인 대기가 너무 많음 / 409: 이미 처리된 건을 다시 처리(관리자 두 명이 동시에 누르거나 버튼을 두 번 누른 경우). */
export class DonationRequestError extends Error {
  constructor(
    message: string,
    public readonly status: 409 | 429,
  ) {
    super(message);
    this.name = 'DonationRequestError';
  }
}
