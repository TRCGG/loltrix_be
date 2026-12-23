import { NextFunction, Response } from 'express';
import { AuthRequest } from '../middlewares/authHandler.js';
import { riotLinkService } from '../services/riotLink.service.js';
import {
  MeResponse,
  MyProfile,
  RiotAccountLookup,
  RiotIdInput,
  RiotLinkChallengeResult,
  RiotLinkError,
  RiotLinkPositions,
  RiotLinkView,
  RiotRankView,
} from '../types/riotLink.js';

// 봇은 라우터에서 막히고 verifyAuth가 세션 멤버를 보장한다.
const memberId = (req: AuthRequest) => req.discordMemberId as string;

type Handler<T> = (req: AuthRequest) => Promise<{ status: number; message: string; data: T }>;

/** 프론트는 에러 본문의 message를 읽는다. 오류 처리기의 ProblemDetails에는 message가 없다. */
const handle =
  <T>(run: Handler<T>) =>
  async (req: AuthRequest, res: Response<MeResponse<T>>, next: NextFunction) => {
    try {
      const { status, message, data } = await run(req);
      return res.status(status).json({ status: 'success', message, data });
    } catch (error) {
      if (error instanceof RiotLinkError) {
        return res
          .status(error.status)
          .json({ status: 'error', message: error.message, data: null });
      }
      return next(error);
    }
  };

/**
 * @desc 마이페이지 (연동 계정·포지션·클랜별 부캐)
 * @route GET /api/me/profile
 */
export const getMyProfile = handle<MyProfile>(async (req) => ({
  status: 200,
  message: 'Profile retrieved successfully',
  data: await riotLinkService.profile(memberId(req)),
}));

/**
 * @desc 라이엇 ID로 계정 확인 (연동 전)
 * @route GET /api/me/riot-link/lookup
 */
export const lookupRiotAccount = handle<RiotAccountLookup>(async (req) => ({
  status: 200,
  message: 'Riot account found',
  data: await riotLinkService.lookup(memberId(req), req.query as unknown as RiotIdInput),
}));

/**
 * @desc 아이콘 인증 시작
 * @route POST /api/me/riot-link/challenge
 */
export const createRiotLinkChallenge = handle<RiotLinkChallengeResult>(async (req) => ({
  status: 201,
  message: 'Verification started',
  data: await riotLinkService.createChallenge(
    memberId(req),
    req.body as RiotIdInput & RiotLinkPositions,
  ),
}));

/**
 * @desc 아이콘 확인 후 연동 확정
 * @route POST /api/me/riot-link/verify
 */
export const verifyRiotLink = handle<RiotLinkView>(async (req) => ({
  status: 200,
  message: 'Riot account linked successfully',
  data: await riotLinkService.verify(memberId(req)),
}));

/**
 * @desc 진행 중인 아이콘 인증 취소
 * @route DELETE /api/me/riot-link/challenge
 */
export const cancelRiotLinkChallenge = handle<null>(async (req) => {
  await riotLinkService.cancelChallenge(memberId(req));
  return { status: 200, message: 'Verification cancelled', data: null };
});

/**
 * @desc 포지션 변경
 * @route PATCH /api/me/riot-link
 */
export const updateRiotLinkPositions = handle<RiotLinkView>(async (req) => ({
  status: 200,
  message: 'Positions updated successfully',
  data: await riotLinkService.updatePositions(memberId(req), req.body as RiotLinkPositions),
}));

/**
 * @desc 연동 해제
 * @route DELETE /api/me/riot-link
 */
export const deleteRiotLink = handle<null>(async (req) => {
  await riotLinkService.unlink(memberId(req));
  return { status: 200, message: 'Riot account unlinked successfully', data: null };
});

/**
 * @desc 관리자가 라이엇 ID로 연동 해제
 * @route DELETE /api/admin/riot-links
 */
export const adminDeleteRiotLink = handle<{ discordMemberId: string }>(async (req) => ({
  status: 200,
  message: 'Riot account unlinked successfully',
  data: await riotLinkService.adminUnlink(req.query as unknown as RiotIdInput),
}));

/**
 * @desc 라이엇 ID로 연동 계정 티어 조회 (비로그인 공개)
 * @route GET /api/riot-link/rank
 */
export const getRiotLinkRank = handle<RiotRankView | null>(async (req) => ({
  status: 200,
  message: 'Riot rank retrieved successfully',
  data: await riotLinkService.rankByRiotId(req.query as unknown as RiotIdInput),
}));
