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

type Params = { guildId: string; recruitId?: string; scheduleId?: string };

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

/** @route GET /api/recruits/:guildId */
export const listRecruits = wrap(async (req, res) => {
  const { guildId } = paramsOf(req);
  const { status = 'open', limit = RECRUIT_LIST_DEFAULT_LIMIT } = req.query as unknown as {
    status?: 'open' | 'closed';
    limit?: number;
  };
  const data = await recruitService.list(guildId, status, limit, memberOf(req));
  return ok(res, 200, 'Recruits retrieved successfully', data);
});

/** @route GET /api/recruits/:guildId/:recruitId */
export const getRecruit = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.getDetail(
    guildId,
    Number(recruitId),
    await actorOf(req, guildId),
  );
  return ok(res, 200, 'Recruit retrieved successfully', data);
});

/** @route POST /api/recruits/:guildId */
export const createRecruit = wrap(async (req, res) => {
  const { guildId } = paramsOf(req);
  const data = await recruitService.create(
    guildId,
    req.body as RecruitConfigInput,
    await actorOf(req, guildId),
  );
  return ok(res, 201, 'Recruit created successfully', data);
});

/** @route PATCH /api/recruits/:guildId/:recruitId */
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

/** @route DELETE /api/recruits/:guildId/:recruitId */
export const deleteRecruit = wrap(async (req, res) => {
  const { guildId, recruitId } = paramsOf(req);
  const data = await recruitService.remove(guildId, Number(recruitId), await actorOf(req, guildId));
  return ok(res, 200, 'Recruit deleted successfully', data);
});

/** @route POST /api/recruits/:guildId/:recruitId/entries */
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

/** @route POST /api/recruits/:guildId/:recruitId/entries/cancel */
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

/** @route GET /api/recruit-schedules/:guildId */
export const listRecruitSchedules = wrap(async (req, res) => {
  const data = await recruitScheduleService.list(paramsOf(req).guildId);
  return ok(res, 200, 'Recruit schedules retrieved successfully', data);
});

/** @route POST /api/recruit-schedules/:guildId */
export const createRecruitSchedule = wrap(async (req, res) => {
  const data = await recruitScheduleService.create(
    paramsOf(req).guildId,
    req.body as RecruitScheduleInput,
    memberOf(req),
  );
  return ok(res, 201, 'Recruit schedule created successfully', data);
});

/** @route PATCH /api/recruit-schedules/:guildId/:scheduleId */
export const updateRecruitSchedule = wrap(async (req, res) => {
  const { guildId, scheduleId } = paramsOf(req);
  const data = await recruitScheduleService.update(
    guildId,
    Number(scheduleId),
    req.body as RecruitScheduleUpdateInput,
  );
  return ok(res, 200, 'Recruit schedule updated successfully', data);
});

/** @route DELETE /api/recruit-schedules/:guildId/:scheduleId */
export const deleteRecruitSchedule = wrap(async (req, res) => {
  const { guildId, scheduleId } = paramsOf(req);
  const data = await recruitScheduleService.remove(guildId, Number(scheduleId));
  return ok(res, 200, 'Recruit schedule deleted successfully', data);
});
