import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../middlewares/validateRequest.js';
import { decodeGuildIdMiddleware } from '../middlewares/decodeGuildId.js';
import { rejectBot } from '../middlewares/rejectBot.js';
import { requireGuildMember, requireGuildRole } from '../middlewares/requireRole.js';
import {
  applyRecruit,
  cancelRecruitEntry,
  changeRecruitLane,
  createRecruit,
  createRecruitSchedule,
  deleteRecruit,
  deleteRecruitSchedule,
  getRecruit,
  getRecruitEntryCard,
  listRecruitLogs,
  listRecruits,
  listRecruitSchedules,
  setRecruitMatchResult,
  updateRecruit,
  updateRecruitSchedule,
} from '../controllers/recruit.controller.js';
import {
  RECRUIT_ANY_LANE,
  RECRUIT_BAN_PICKS,
  RECRUIT_CANCEL_REASON_MAX,
  RECRUIT_DAYS,
  RECRUIT_TYPES,
  RECRUIT_LANES,
  RECRUIT_LIST_MAX_LIMIT,
  RECRUIT_MIN_GAMES_MAX,
  RECRUIT_POSITION_MODES,
  RECRUIT_PRIZE_GIVER_MAX,
  RECRUIT_PRIZE_ITEM_MAX,
  RECRUIT_SERIES,
  RECRUIT_START_MODES,
  RECRUIT_TIERS,
  RECRUIT_TITLE_MAX,
} from '../types/recruit.js';

const guildSource = { from: 'params', key: 'guildId' } as const;
const guildId = z.string().min(1).max(128);
const id = z.string().regex(/^\d{1,9}$/, 'must be a number');

const guildParams = z.object({ guildId });
const recruitParams = z.object({ guildId, recruitId: id });
const scheduleParams = z.object({ guildId, scheduleId: id });

const title = z.string().trim().min(1).max(RECRUIT_TITLE_MAX);
const tier = z.enum(RECRUIT_TIERS).nullish();
const minGames = z.number().int().min(0).max(RECRUIT_MIN_GAMES_MAX).nullish();
const prizeGiver = z.string().trim().max(RECRUIT_PRIZE_GIVER_MAX).nullish();
const prizeItem = z.string().trim().max(RECRUIT_PRIZE_ITEM_MAX).nullish();

const recruitFields = {
  title,
  recruitType: z.enum(RECRUIT_TYPES),
  positionMode: z.enum(RECRUIT_POSITION_MODES).nullish(),
  series: z.enum(RECRUIT_SERIES).nullish(),
  banPick: z.enum(RECRUIT_BAN_PICKS).nullish(),
  aramSize: z.union([z.literal(5), z.literal(10)]).nullish(),
  customSize: z.union([z.literal(10), z.literal(20), z.literal(40)]).nullish(),
  startMode: z.enum(RECRUIT_START_MODES),
  startDate: z.iso.datetime({ offset: true }).nullish(),
  minTier: tier,
  maxTier: tier,
  minGames,
  prizeGiver,
  prizeItem,
};

export const recruitListSchema = z.object({
  params: guildParams,
  query: z.object({
    status: z.enum(['open', 'closed']).optional(),
    limit: z
      .string()
      .regex(/^\d+$/, 'Must be a positive number')
      .transform(Number)
      .pipe(z.number().int().min(1).max(RECRUIT_LIST_MAX_LIMIT))
      .optional(),
  }),
});
export const recruitDetailSchema = z.object({ params: recruitParams });
export const recruitCreateSchema = z.object({
  params: guildParams,
  body: z.object(recruitFields),
});
export const recruitUpdateSchema = z.object({
  params: recruitParams,
  body: z.object(recruitFields).partial(),
});
export const recruitApplySchema = z.object({
  params: recruitParams,
  body: z.object({ lane: z.enum([...RECRUIT_LANES, RECRUIT_ANY_LANE]).optional() }),
});
export const recruitLaneSchema = z.object({
  params: recruitParams,
  body: z.object({ lane: z.enum([...RECRUIT_LANES, RECRUIT_ANY_LANE]) }),
});
export const recruitMatchResultSchema = z.object({
  params: recruitParams.extend({ matchKey: z.string().regex(/^[A-Z0-9-]{1,16}$/) }),
  body: z.object({ winnerTeam: z.number().int().min(1).nullable() }),
});
export const recruitEntryCardSchema = z.object({
  params: recruitParams.extend({ memberId: z.string().regex(/^\d{1,64}$/) }),
});
export const recruitCancelSchema = z.object({
  params: recruitParams,
  body: z.object({
    reason: z.string().trim().min(1).max(RECRUIT_CANCEL_REASON_MAX),
    memberId: z
      .string()
      .regex(/^\d{1,64}$/)
      .optional(),
  }),
});

const scheduleFields = {
  title,
  positionMode: z.enum(RECRUIT_POSITION_MODES),
  series: z.enum(RECRUIT_SERIES),
  banPick: z.enum(RECRUIT_BAN_PICKS),
  days: z
    .array(z.enum(RECRUIT_DAYS))
    .min(1)
    .max(7)
    .refine((days) => new Set(days).size === days.length, 'days must not repeat'),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'startTime must be HH:mm'),
  minTier: tier,
  maxTier: tier,
  minGames,
  prizeGiver,
  prizeItem,
};

export const scheduleCreateSchema = z.object({
  params: guildParams,
  body: z.object(scheduleFields),
});
export const scheduleUpdateSchema = z.object({
  params: scheduleParams,
  body: z.object({ ...scheduleFields, isActive: z.boolean() }).partial(),
});
const scheduleListSchema = z.object({ params: guildParams });
const scheduleDeleteSchema = z.object({ params: scheduleParams });

const member = [
  rejectBot('Bot cannot use recruits'),
  decodeGuildIdMiddleware,
  requireGuildMember(guildSource),
];

const router: Router = Router();

router.get(
  '/:guildId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 목록'
    #swagger.description = 'status=open(기본)은 마감 전 모집을 시작 시각 순(모바시는 만든 시각), closed는 마감된 모집을 최근 순으로 limit(기본 20, 최대 50)개. guildId는 Base64. 그 클랜 멤버만(아니면 403 guild-member-required).'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['status'] = { in: 'query', type: 'string', enum: ['open', 'closed'] }
    #swagger.parameters['limit'] = { in: 'query', type: 'integer', minimum: 1, maximum: 50 }
  */
  ...member,
  validateRequest(recruitListSchema),
  listRecruits,
);

router.post(
  '/:guildId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 만들기'
    #swagger.description = '그 클랜 멤버면 누구나. CUSTOM은 positionMode·banPick 필수, customSize(10·20·40, 생략 시 10)가 10이면 series도 필수이고 20·40이면 series를 보내지 않는다. ARAM은 aramSize 필수. TIME이면 startDate 필수(지금 이후, KST 오늘~모레). 응답은 상세와 같다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitCreateSchema),
  createRecruit,
);

router.get(
  '/:guildId/:recruitId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 상세'
    #swagger.description = '팀별·대기 참가자, 취소 인원, 내 자리(me), 잠긴 필드. wait가 null이면 대기 칸이 아직 안 열린 것. status는 OPEN(모집)·CONFIRMED(1팀이 다 참)·ENDED(리플로 종료 또는 마감), 리플로 종료됐으면 endMatchId가 있다. 20·40명 내전은 5인 팀이 4·8개이고 대기가 없으며, 정원이 다 차면 추첨한 대진표가 bracket에 나온다(추첨 전 null). 칸마다 from은 어느 칸의 승자(WIN)·패자(LOSE)가 teamA·teamB로 들어오는지이고 1판은 null.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitDetailSchema),
  getRecruit,
);

router.patch(
  '/:guildId/:recruitId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 수정'
    #swagger.description = '만든 사람과 운영진만. 신청자가 있으면 recruitType·positionMode·aramSize·customSize·minTier·maxTier·minGames는 바꿀 수 없다(409 recruit-field-locked). 마감되면 409 recruit-closed.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitUpdateSchema),
  updateRecruit,
);

router.delete(
  '/:guildId/:recruitId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 삭제'
    #swagger.description = '만든 사람과 운영진만. 신청·취소 기록도 함께 지워진다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitDetailSchema),
  deleteRecruit,
);

router.post(
  '/:guildId/:recruitId/entries',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 신청'
    #swagger.description = '롤 계정 연동 필수. 포지션 선택 내전은 lane(TOP·JUG·MID·ADC·SUP) 필수, 자랭은 선택(생략 시 ANY), 포지션 자유·자동 배정 내전과 칼바람은 보내지 않는다. 자리는 서버가 정한다. 실패 type: recruit-closed, riot-link-required, recruit-tier-not-eligible, recruit-games-not-eligible, entry-duplicate, recruit-time-conflict, recruit-wait-not-open, recruit-lane-full, recruit-full.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitApplySchema),
  applyRecruit,
);

router.post(
  '/:guildId/:recruitId/entries/cancel',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 신청 취소'
    #swagger.description = 'reason 필수(1~50자). memberId를 생략하면 내 신청, 넣으면 운영진이 그 사람 신청을 취소한다(운영진이 아니면 403 recruit-forbidden). 확정 팀에서 빠지면 대기 칸의 같은 라인 사람이 올라온다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitCancelSchema),
  cancelRecruitEntry,
);

router.patch(
  '/:guildId/:recruitId/entries/me',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 내 라인 변경'
    #swagger.description = '포지션 선택 내전·자랭만. 지금 있는 칸(팀 또는 대기) 안에서 바꿀 라인에 빈자리가 있을 때만 바꾸고 신청 순서는 그대로다(없으면 409 recruit-lane-full). 대기에서 바꾼 라인에 팀 빈자리가 있으면 그 팀으로 올라가고, 팀에서 비운 라인에는 대기 칸의 같은 라인 사람이 올라온다. 같은 라인이면 아무것도 바꾸지 않는다. 응답은 상세와 같다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitLaneSchema),
  changeRecruitLane,
);

router.get(
  '/:guildId/:recruitId/entries/:memberId/card',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 참가자 카드'
    #swagger.description = '프로필·닉네임을 눌렀을 때 쓴다. 솔랭 티어, 이번 시즌 그 클랜 일반내전 판수(games)와 모스트 챔피언 최대 3개(mostPicks). 부캐 기록을 합친다. 올라온 리플이 없으면 0판·빈 배열. 이 모집에 신청 중인 사람만(취소했거나 신청하지 않았으면 404 entry-not-found).'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['memberId'] = { in: 'path', description: '참가자 디스코드 ID', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitEntryCardSchema),
  getRecruitEntryCard,
);

router.get(
  '/:guildId/:recruitId/logs',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 참가 로그'
    #swagger.description = '오래된 순. type: CREATE, SCHEDULE_POST, UPDATE, APPLY, CANCEL, LANE_CHANGE, PROMOTE, TEAM_CONFIRM, CONFIRM, BRACKET_DRAW, MATCH_RESULT, END, CLOSE. actor가 null이면 서버가 한 일. 리플로 종료되면 END(detail.customMatchId), 대진표가 끝나 종료되면 END(detail 없음), 그 밖에 마감되면 끝에 CLOSE(createDate=closeDate)가 붙는다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitDetailSchema),
  listRecruitLogs,
);

router.put(
  '/:guildId/:recruitId/bracket/:matchKey',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '게임모집 대진 결과 입력'
    #swagger.description = '만든 사람과 운영진만. 20·40명 내전 대진표 한 칸의 승자 팀 번호를 정하거나 바꾸고, null이면 비운다. 마감 뒤에도 된다. 실패 type: bracket-not-found(추첨 전), bracket-match-not-found, bracket-match-not-ready(두 팀이 아직 안 정해짐), bracket-match-locked(다음 칸 결과가 이미 남), recruit-invalid-input(두 팀이 아닌 번호). 응답은 상세와 같다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['matchKey'] = { in: 'path', description: 'R1-1~R1-4, WIN·LOSE(20명), WIN-A·WIN-B·LOSE-A·LOSE-B·WIN-WIN·WIN-LOSE·LOSE-WIN(40명)', required: true, type: 'string' }
  */
  ...member,
  validateRequest(recruitMatchResultSchema),
  setRecruitMatchResult,
);

const manager = [
  rejectBot('Bot cannot manage recruit schedules'),
  decodeGuildIdMiddleware,
  requireGuildRole('guildManager', guildSource),
];

export const recruitScheduleRoutes: Router = Router();

recruitScheduleRoutes.get(
  '/:guildId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '정기 내전 목록'
    #swagger.description = '운영진만. nextPostDate·nextStartDate는 아직 올리지 않은 다음 회차, 꺼져 있으면 null.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...manager,
  validateRequest(scheduleListSchema),
  listRecruitSchedules,
);

recruitScheduleRoutes.post(
  '/:guildId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '정기 내전 만들기'
    #swagger.description = '운영진만. days(MON~SUN, 시작일 기준)와 startTime(KST HH:mm). 글은 시작일 12:00 KST(시작이 12시 전이면 전날 12:00)에 올라온다. 이번 회차 올림 시각이 이미 지났으면 바로 올린다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...manager,
  validateRequest(scheduleCreateSchema),
  createRecruitSchedule,
);

recruitScheduleRoutes.patch(
  '/:guildId/:scheduleId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '정기 내전 수정·끄기'
    #swagger.description = '운영진만. 바꿀 필드만 보낸다. isActive로 끄고 켠다. 앞으로 올라올 글부터 바뀐다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...manager,
  validateRequest(scheduleUpdateSchema),
  updateRecruitSchedule,
);

recruitScheduleRoutes.delete(
  '/:guildId/:scheduleId',
  /* #swagger.tags = ['Recruit']
    #swagger.summary = '정기 내전 삭제'
    #swagger.description = '운영진만. 이미 올라온 글은 남는다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
  */
  ...manager,
  validateRequest(scheduleDeleteSchema),
  deleteRecruitSchedule,
);

export default router;
