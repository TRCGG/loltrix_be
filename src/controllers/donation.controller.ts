import { NextFunction, Response } from 'express';
import { AuthRequest } from '../middlewares/authHandler.js';
import { currentKstMonth, donationService } from '../services/donation.service.js';
import {
  AdminDonationItem,
  DonationCreateInput,
  DonationCreateResult,
  DonationDecision,
  DonationRankingItem,
  DonationRecentItem,
  DonationRecord,
  DonationRequestError,
  DonationRecentPreset,
  DonationResponse,
  DonationStatus,
} from '../types/donation.js';

const DEFAULT_LIMIT = 10;

type Query = {
  month?: string;
  limit?: number;
  datePreset?: DonationRecentPreset;
  status?: DonationStatus;
};
const query = (req: AuthRequest) => req.query as unknown as Query;

// 프론트·봇은 에러 본문의 message를 읽는다. 오류 처리기의 ProblemDetails에는 message가 없다.
const requestFailed = <T>(res: Response<DonationResponse<T>>, error: DonationRequestError) =>
  res.status(error.status).json({ status: 'error', message: error.message, data: null });

/**
 * @desc 후원 등록 (승인 대기로 저장)
 * @route POST /api/donations
 * @access 로그인 사용자
 */
export const createDonation = async (
  req: AuthRequest,
  res: Response<DonationResponse<DonationCreateResult>>,
  next: NextFunction,
) => {
  try {
    // 봇은 라우터에서 막히고 verifyAuth가 세션 멤버를 보장한다.
    const memberId = req.discordMemberId as string;
    const data = await donationService.create(req.body as DonationCreateInput, memberId);
    return res
      .status(201)
      .json({ status: 'success', message: 'Donation submitted successfully', data });
  } catch (error) {
    if (error instanceof DonationRequestError) return requestFailed(res, error);
    return next(error);
  }
};

/**
 * @desc 월별 후원 랭킹 (승인된 후원만)
 * @route GET /api/donations/ranking
 * @access 비로그인 허용
 */
export const getDonationRanking = async (
  req: AuthRequest,
  res: Response<DonationResponse<DonationRankingItem[]>>,
  next: NextFunction,
) => {
  try {
    const { month = currentKstMonth(), limit = DEFAULT_LIMIT } = query(req);
    const data = await donationService.ranking(month, limit);
    return res
      .status(200)
      .json({ status: 'success', message: 'Donation ranking retrieved successfully', data });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc 최근 후원 리스트 (승인된 후원만, datePreset=recent30이면 최근 30일만)
 * @route GET /api/donations/recent
 * @access 비로그인 허용
 */
export const getRecentDonations = async (
  req: AuthRequest,
  res: Response<DonationResponse<DonationRecentItem[]>>,
  next: NextFunction,
) => {
  try {
    const { limit = DEFAULT_LIMIT, datePreset } = query(req);
    const data = await donationService.recent(limit, datePreset);
    return res
      .status(200)
      .json({ status: 'success', message: 'Recent donations retrieved successfully', data });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc 관리용 후원 목록 (기본: 승인 대기, 오래된 순)
 * @route GET /api/admin/donations
 * @access adminNormal 이상 또는 봇
 */
export const listAdminDonations = async (
  req: AuthRequest,
  res: Response<DonationResponse<AdminDonationItem[]>>,
  next: NextFunction,
) => {
  try {
    const { status = 'pending', limit = DEFAULT_LIMIT } = query(req);
    const data = await donationService.listForAdmin(status, limit);
    return res
      .status(200)
      .json({ status: 'success', message: 'Donations retrieved successfully', data });
  } catch (error) {
    return next(error);
  }
};

/**
 * @desc 후원 승인·거절
 * @route PATCH /api/admin/donations/:id
 * @access adminNormal 이상 또는 봇(actorId 필수)
 */
export const decideDonation = async (
  req: AuthRequest,
  res: Response<DonationResponse<DonationRecord>>,
  next: NextFunction,
) => {
  try {
    const { id } = req.params as unknown as { id: number };
    const { status, actorId } = req.body as { status: DonationDecision; actorId?: string };
    // 봇은 버튼을 누른 관리자를 actorId로 넘긴다. 웹 관리자는 세션이 곧 처리자다.
    const actor = req.isBot ? actorId : req.discordMemberId;
    if (!actor) {
      return res
        .status(400)
        .json({ status: 'error', message: 'actorId is required for bot requests', data: null });
    }

    const data = await donationService.decide(id, status, actor);
    if (!data) {
      return res.status(404).json({ status: 'error', message: 'Donation not found', data: null });
    }
    return res
      .status(200)
      .json({ status: 'success', message: 'Donation processed successfully', data });
  } catch (error) {
    if (error instanceof DonationRequestError) return requestFailed(res, error);
    return next(error);
  }
};
