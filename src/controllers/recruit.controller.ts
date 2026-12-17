import { NextFunction, Response } from 'express';
import { AuthRequest } from '../middlewares/authHandler.js';
import { hasGuildRole } from '../middlewares/requireRole.js';
import { recruitService } from '../services/recruit.service.js';
import { recruitScheduleService } from '../services/recruitSchedule.service.js';
import {
  RECRUIT_LIST_DEFAULT_LIMIT,
  RecruitActor,
  RecruitConfigInput,
  RecruitScheduleInput,
  RecruitScheduleUpdateInput,
  RecruitUpdateInput,
} from '../types/recruit.js';

type Params = {
  guildId: string;
  recruitId?: string;
  scheduleId?: string;
  matchKey?: string;
  memberId?: string;
};

const paramsOf = (req: AuthRequest) => req.params as unknown as Params;
// rejectBot·verifyAuth를 지난 요청이라 세션 멤버가 있다.
const memberOf = (req: AuthRequest) => req.discordMemberId as string;

const actorOf = async (req: AuthRequest, guildId: string): Promise<RecruitActor> => ({
  memberId: memberOf(req),
  isManager: await hasGuildRole(req, 'guildManager', guildId),
});

type Handler = (req: AuthRequest, res: Response) => Promise<unknown>;
const wrap = (handler: Handler) => async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await handler(req, res);
  } catch (error) {
    next(error);
  }
};

const ok = (res: Response, status: number, message: string, data: unknown) =>
  res.status(status).json({ status: 'success', message, data });

/**
 * @desc 게임모집 목록 조회
 * @route GET /api/recruits/:guildId
 * @access 그 클랜 멤버 (adminNormal 이상 통과)
 */
export const listRecruits = wrap(async (req, res) => {
  const { guildId } = paramsOf(req);
  const { status = 'open', limit = RECRUIT_LIST_DEFAULT_LIMIT } = req.query as unknown as {
    status?: 'open' | 'closed';
    limit?: number;
  };
  const data = await recruitService.list(guildId, status, limit, memberOf(req));
  return ok(res, 200, 'Recruits retrieved successfully', data);
});

/**
 * @desc 게임모집 상세 조회
 * @route GET /api/recruits/:guildId/:recruitId
 * @access 그 클랜 멤버 (adminNormal 이상 통과)
 */
export const getRecruit = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.getDetail(
    guildId,
    Number(recruitId),
    await actorOf(req, guildId),
  );
  return ok(res, 200, 'Recruit retrieved successfully', data);
});

/**
 * @desc 게임모집 참가자 카드 조회
 * @route GET /api/recruits/:guildId/:recruitId/entries/:memberId/card
 * @access 그 클랜 멤버 (adminNormal 이상 통과)
 */
export const getRecruitEntryCard = wrap(async (req, res) => {
  const { guildId, recruitId, memberId } = paramsOf(req);
  const data = await recruitService.getEntryCard(guildId, Number(recruitId), memberId as string);
  return ok(res, 200, 'Recruit entry card retrieved successfully', data);
});

/**
 * @desc 게임모집 만들기
 * @route POST /api/recruits/:guildId
 * @access 그 클랜 멤버 (adminNormal 이상 통과)
 */
export const createRecruit = wrap(async (req, res) => {
  const { guildId } = paramsOf(req);
  const data = await recruitService.create(
    guildId,
    req.body as RecruitConfigInput,
    await actorOf(req, guildId),
  );
  return ok(res, 201, 'Recruit created successfully', data);
});

/**
 * @desc 게임모집 수정
 * @route PATCH /api/recruits/:guildId/:recruitId
 * @access 그 클랜 멤버 (adminNormal 이상 통과), 만든 사람·운영진만
 */
export const updateRecruit = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.update(
    guildId,
    Number(recruitId),
    req.body as RecruitUpdateInput,
    await actorOf(req, guildId),
  );
  return ok(res, 200, 'Recruit updated successfully', data);
});

/**
 * @desc 게임모집 삭제
 * @route DELETE /api/recruits/:guildId/:recruitId
 * @access 그 클랜 멤버 (adminNormal 이상 통과), 만든 사람·운영진만
 */
export const deleteRecruit = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.remove(guildId, Number(recruitId), await actorOf(req, guildId));
  return ok(res, 200, 'Recruit deleted successfully', data);
});

/**
 * @desc 게임모집 참가 신청
 * @route POST /api/recruits/:guildId/:recruitId/entries
 * @access 그 클랜 멤버 (adminNormal 이상 통과), 롤 계정 연동 필수
 */
export const applyRecruit = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const { lane } = req.body as { lane?: string };
  const data = await recruitService.apply(
    guildId,
    Number(recruitId),
    lane,
    await actorOf(req, guildId),
  );
  return ok(res, 201, 'Applied successfully', data);
});

/**
 * @desc 게임모집 신청 취소
 * @route POST /api/recruits/:guildId/:recruitId/entries/cancel
 * @access 그 클랜 멤버 (adminNormal 이상 통과), 다른 사람 신청은 운영진만
 */
export const cancelRecruitEntry = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.cancel(
    guildId,
    Number(recruitId),
    req.body as { reason: string; memberId?: string },
    await actorOf(req, guildId),
  );
  return ok(res, 200, 'Entry cancelled successfully', data);
});

/**
 * @desc 게임모집 내 라인 변경
 * @route PATCH /api/recruits/:guildId/:recruitId/entries/me
 * @access 그 클랜 멤버 (adminNormal 이상 통과)
 */
export const changeRecruitLane = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const { lane } = req.body as { lane: string };
  const data = await recruitService.changeLane(
    guildId,
    Number(recruitId),
    lane,
    await actorOf(req, guildId),
  );
  return ok(res, 200, 'Lane changed successfully', data);
});

/**
 * @desc 대진표 한 칸의 결과 입력·수정·비우기
 * @route PUT /api/recruits/:guildId/:recruitId/bracket/:matchKey
 * @access 만든 사람, 운영진
 */
export const setRecruitMatchResult = wrap(async (req, res) => {
  const { guildId, recruitId, matchKey } = paramsOf(req);
  const { winnerTeam } = req.body as { winnerTeam: number | null };
  const data = await recruitService.setMatchResult(
    guildId,
    Number(recruitId),
    matchKey as string,
    winnerTeam,
    await actorOf(req, guildId),
  );
  return ok(res, 200, 'Match result updated successfully', data);
});

/**
 * @desc 게임모집 참가 로그 조회
 * @route GET /api/recruits/:guildId/:recruitId/logs
 * @access 그 클랜 멤버 (adminNormal 이상 통과)
 */
export const listRecruitLogs = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.listLogs(guildId, Number(recruitId));
  return ok(res, 200, 'Recruit logs retrieved successfully', data);
});

/**
 * @desc 정기 내전 목록 조회
 * @route GET /api/recruit-schedules/:guildId
 * @access guildManager 이상
 */
export const listRecruitSchedules = wrap(async (req, res) => {
  const data = await recruitScheduleService.list(paramsOf(req).guildId);
  return ok(res, 200, 'Recruit schedules retrieved successfully', data);
});

/**
 * @desc 정기 내전 만들기
 * @route POST /api/recruit-schedules/:guildId
 * @access guildManager 이상
 */
export const createRecruitSchedule = wrap(async (req, res) => {
  const data = await recruitScheduleService.create(
    paramsOf(req).guildId,
    req.body as RecruitScheduleInput,
    memberOf(req),
  );
  return ok(res, 201, 'Recruit schedule created successfully', data);
});

/**
 * @desc 정기 내전 수정·끄기
 * @route PATCH /api/recruit-schedules/:guildId/:scheduleId
 * @access guildManager 이상
 */
export const updateRecruitSchedule = wrap(async (req, res) => {
  const { guildId, scheduleId } = paramsOf(req);
  const data = await recruitScheduleService.update(
    guildId,
    Number(scheduleId),
    req.body as RecruitScheduleUpdateInput,
  );
  return ok(res, 200, 'Recruit schedule updated successfully', data);
});

/**
 * @desc 정기 내전 삭제
 * @route DELETE /api/recruit-schedules/:guildId/:scheduleId
 * @access guildManager 이상
 */
export const deleteRecruitSchedule = wrap(async (req, res) => {
  const { guildId, scheduleId } = paramsOf(req);
  const data = await recruitScheduleService.remove(guildId, Number(scheduleId));
  return ok(res, 200, 'Recruit schedule deleted successfully', data);
});
