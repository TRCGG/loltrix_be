import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../middlewares/validateRequest.js';
import { decodeGuildIdMiddleware } from '../middlewares/decodeGuildId.js';
import { rejectBot } from '../middlewares/rejectBot.js';
import { requireGuildMember, requireGuildRole } from '../middlewares/requireRole.js';
import {
  addTeamMember,
  assignMatchTeams,
  changeCompetitionStatus,
  changeMatchGameType,
  closeCompetition,
  createApplication,
  createCompetition,
  createTeam,
  decideApplications,
  deleteCompetition,
  deleteMyApplication,
  deleteTeam,
  exportApplicationsCsv,
  getCompetitionDetail,
  getMyApplication,
  getStandings,
  getTeamHeadToHead,
  getTeamRecords,
  listApplications,
  listPlayerCompetitions,
  listCompetitionMatches,
  listCompetitions,
  listTeams,
  removeTeamMember,
  resolveCompetition,
  saveRoster,
  updateCompetition,
  updateMyApplication,
  updateTeam,
} from '../controllers/competition.controller.js';
import {
  getCompetitionChampionStats,
  getCompetitionUserStats,
} from '../controllers/competitionStatistics.controller.js';
import { COMPETITION_STATUS_VALUES } from '../types/competition.js';
import {
  COMPETITION_GAME_TYPES,
  COMPETITION_POSITIONS,
  COMPETITION_SUB_POSITIONS,
  CompetitionStatus,
  MAX_APPLICATION_CHAMPIONS,
  PRACTICE_LEVELS,
} from '../types/competition.js';

const router: Router = Router();

const competitionStatus = z.enum(
  COMPETITION_STATUS_VALUES as [CompetitionStatus, ...CompetitionStatus[]],
);

const guildParams = z.object({
  guildId: z.string().min(1, 'Guild ID is required').max(128),
});

const competitionParams = guildParams.extend({
  competitionId: z.string().regex(/^\d{1,9}$/, 'competitionId must be a number'),
});

// 봇(!대회개설 등) 경유 시 body.actorMemberId로 명령 사용자를 전달 (감사 로그용)
const actorBody = z.object({ actorMemberId: z.string().min(1).max(64).optional() }).optional();

const competitionName = z
  .string()
  .trim()
  .min(1, 'name is required')
  .max(64, 'name must be 64 characters or less');

const createSchema = z.object({
  params: guildParams,
  body: z.object({
    name: competitionName,
    status: z.enum(['RECRUITING', 'IN_PROGRESS']).optional(),
    approvalRequired: z.boolean().optional(),
    actorMemberId: z.string().min(1).max(64).optional(),
  }),
});

const updateSchema = z.object({
  params: competitionParams,
  body: z
    .object({
      name: competitionName.optional(),
      approvalRequired: z.boolean().optional(),
      actorMemberId: z.string().min(1).max(64).optional(),
    })
    .refine((body) => body.name !== undefined || body.approvalRequired !== undefined, {
      message: 'name or approvalRequired is required',
    }),
});

const changeStatusSchema = z.object({
  params: competitionParams,
  body: z.object({
    status: competitionStatus,
    actorMemberId: z.string().min(1).max(64).optional(),
  }),
});

const listSchema = z.object({
  params: guildParams,
  query: z.object({
    season: z.string().max(32).optional(),
    status: competitionStatus.optional(),
  }),
});

const resolveSchema = z.object({
  params: guildParams,
  query: z.object({ name: z.string().max(64).optional() }),
});

const detailSchema = z.object({ params: competitionParams });

const playerCompetitionsSchema = z.object({
  params: guildParams.extend({
    playerCode: z.string().trim().min(1, 'playerCode is required').max(64),
  }),
  query: z.object({ status: competitionStatus.optional() }),
});
const mutateSchema = z.object({ params: competitionParams, body: actorBody });

const deleteSchema = z.object({
  params: competitionParams,
  body: actorBody.unwrap().extend({ confirmName: competitionName }),
});

const statisticsSchema = z.object({
  params: competitionParams,
  query: z.object({
    position: z.enum(['ALL', ...COMPETITION_POSITIONS]).optional(),
    sortBy: z.enum(['totalCount', 'winRate']).optional(),
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
    gameType: z
      .string()
      .regex(/^[234](,[234])*$/, 'gameType must be 2|3|4 (comma separated)')
      .optional(),
  }),
});

const manager = requireGuildRole('guildManager', { from: 'params', key: 'guildId' });

/**
 * @route POST /api/competitions/:guildId
 * @desc 대회 개설 (기본 모집중, 길드당 진행중 하나)
 * @access guildManager 이상
 */
router.post(
  '/:guildId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 개설'
    #swagger.description = '클랜 내 대회(멸망전 1회 등)를 만듭니다. status 생략 시 RECRUITING(모집중), 신청 단계 없이 바로 태깅하려면 IN_PROGRESS. 길드당 진행중 대회는 하나 — 이미 있으면 409(competition-in-progress-exists), 같은 이름이 있으면 409(competition-name-exists). approvalRequired=false면 신청이 들어오는 즉시 APPROVED가 됩니다(기본 true). guildId는 Base64. 세션 guildManager 이상 또는 봇.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { name: '멸망전 1회', status: 'RECRUITING', approvalRequired: true, actorMemberId: '123456789012345678' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(createSchema),
  createCompetition,
);

/**
 * @route GET /api/competitions/:guildId
 * @desc 대회 목록 (유형별 경기 수 포함)
 */
router.get(
  '/:guildId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 목록'
    #swagger.description = '길드의 대회 목록을 최신순으로 반환합니다. 각 항목에 scrimCount(스크림)·preliminaryCount(예선)·mainCount(본선) 활성 경기 수와 applicationCount·pendingCount(신청)·teamCount·participantCount(로스터) 포함. season·status 필터는 선택.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['season'] = { in: 'query', type: 'string' }
    #swagger.parameters['status'] = { in: 'query', type: 'string', enum: ['RECRUITING', 'IN_PROGRESS', 'CLOSED'] }
  */
  decodeGuildIdMiddleware,
  validateRequest(listSchema),
  listCompetitions,
);

/**
 * @route GET /api/competitions/:guildId/resolve
 * @desc 대회명 해석 — name 생략 시 진행중(없으면 최근 종료), 정확 일치 → 부분일치 1건 → 후보 목록
 */
router.get(
  '/:guildId/resolve',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회명 해석'
    #swagger.description = 'name 생략: 진행중 대회, 없으면 최근 종료 대회. name 지정: 정확 일치 1건 → 없으면 부분일치가 정확히 1건일 때만 match, 2건 이상이면 candidates로 반환(사용자가 고르게). 봇 !전적대회·!대회통계의 대회명 인자 처리용.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['name'] = { in: 'query', type: 'string' }
  */
  decodeGuildIdMiddleware,
  validateRequest(resolveSchema),
  resolveCompetition,
);

/**
 * @route GET /api/competitions/:guildId/players/:playerCode/competitions
 * @desc 한 선수가 참여한 대회 목록 (소속 팀·신청 상태·본인 전적·팀 순위)
 */
router.get(
  '/:guildId/players/:playerCode/competitions',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '선수의 대회 목록'
    #swagger.description = '로스터에 올랐거나, 신청했거나, 한 판이라도 뛴 대회를 최신순으로 반환합니다. playerCode는 본계정으로 정규화하고, 링크된 부계정으로 뛴 경기도 본인 전적에 합칩니다. record는 팀 귀속과 무관한 본인 전적(스크림+예선+본선 합산, 삭제 경기 제외), teamRank(scrim·preliminary·main)는 소속 팀의 유형별 순위표 등수(팀이 없으면 null), recent는 최근 6경기 결과를 최신순으로 담습니다. status로 모집중·진행중·종료를 걸러낼 수 있습니다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['playerCode'] = { in: 'path', required: true, type: 'string' }
    #swagger.parameters['status'] = { in: 'query', type: 'string', enum: ['RECRUITING', 'IN_PROGRESS', 'CLOSED'] }
  */
  decodeGuildIdMiddleware,
  validateRequest(playerCompetitionsSchema),
  listPlayerCompetitions,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId
 * @desc 대회 상세 (경기 목록 포함). 개인 통계는 /statistics·/matches에 competitionId를 넘겨 조회
 */
router.get(
  '/:guildId/:competitionId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 상세'
    #swagger.description = '대회 정보 + 유형별 경기 수 + 신청·팀 규모 + 활성 경기 목록(gameId·gameType·createDate). 개인 랭킹·전적은 /api/statistics, /api/matches 에 competitionId 파라미터로 조회합니다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(detailSchema),
  getCompetitionDetail,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId/close
 * @desc 대회 종료 — status 전이의 별칭(봇 !대회종료용)
 * @access guildManager 이상
 */
router.patch(
  '/:guildId/:competitionId/close',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 종료'
    #swagger.description = 'PATCH /status 에 status=CLOSED를 보낸 것과 같습니다. 진행중(IN_PROGRESS) 대회만 종료할 수 있고(아니면 409 competition-invalid-transition), 없으면 404(competition-not-found). 종료 뒤엔 리플 태깅과 신청·팀·로스터 수정이 모두 막히니 리플을 다 올린 뒤 종료하세요.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(mutateSchema),
  closeCompetition,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId/status
 * @desc 대회 상태 전이 (모집중 ↔ 진행중 ↔ 종료)
 * @access guildManager 이상
 */
router.patch(
  '/:guildId/:competitionId/status',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 상태 변경'
    #swagger.description = '허용되는 전이는 RECRUITING→IN_PROGRESS, IN_PROGRESS→RECRUITING, IN_PROGRESS→CLOSED, CLOSED→IN_PROGRESS(되돌리기)뿐입니다. 그 외는 409(competition-invalid-transition), 길드에 이미 진행중 대회가 있으면 409(competition-in-progress-exists), 대회가 없으면 404(competition-not-found). CLOSED로 가면 closeDate가 찍히고, 종료에서 나오면 다시 비워집니다. 신청은 모집중에만 받고(진행중이면 409 competition-not-recruiting), 종료 대회는 신청·승인·팀·로스터·경기 귀속이 모두 409(competition-closed)로 막힙니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { status: 'IN_PROGRESS', actorMemberId: '123456789012345678' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(changeStatusSchema),
  changeCompetitionStatus,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId
 * @desc 대회 이름·승인 필요 여부 수정 (상태는 /status)
 * @access guildManager 이상
 */
router.patch(
  '/:guildId/:competitionId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 수정'
    #swagger.description = 'name·approvalRequired 중 최소 하나가 필요합니다(둘 다 없으면 400). 이름은 대회 개설과 같은 공백 정규화를 거치고, 같은 이름이 있으면 409(competition-name-exists). approvalRequired=false로 바꾸면 이후 들어오는 신청이 즉시 APPROVED가 됩니다(이미 들어온 신청은 그대로). 상태 변경은 PATCH /status. guild_audit_log(competitionUpdate)에 남습니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { name: '멸망전 2회', approvalRequired: false, actorMemberId: '123456789012345678' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(updateSchema),
  updateCompetition,
);

/**
 * @route DELETE /api/competitions/:guildId/:competitionId
 * @desc 대회 삭제 — 활성 경기도 함께 soft-delete. 대회명 확인 필수
 * @access guildManager 이상
 */
router.delete(
  '/:guildId/:competitionId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 삭제'
    #swagger.description = 'body.confirmName에 지울 대회의 이름을 그대로 넣어야 합니다(앞뒤·연속 공백은 무시). 다르면 400(competition-name-mismatch). 대회에 남은 활성 경기는 !drop과 똑같이 함께 삭제되어 개인 전적·통계·팀 순위에서 사라지고, 화면에서 되돌릴 방법은 없습니다. 지워진 경기 id는 관리 로그(competitionDelete)의 deletedMatchIds에 남습니다. 응답 data는 삭제된 대회에 deletedMatchCount(함께 지운 경기 수)를 더한 값입니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { confirmName: '멸망전 1회', actorMemberId: '123456789012345678' } }
    #swagger.responses[200] = {
      description: '삭제 완료',
      schema: {
        status: 'success',
        message: 'Competition deleted successfully',
        data: { id: 1, guildId: '123456789012345678', name: '멸망전 1회', status: 'CLOSED', deletedMatchCount: 2 }
      }
    }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(deleteSchema),
  deleteCompetition,
);

const teamParams = competitionParams.extend({
  teamId: z.string().regex(/^\d{1,9}$/, 'teamId must be a number'),
});

const position = z.enum(COMPETITION_POSITIONS);
const playerCode = z.string().trim().min(1, 'playerCode is required').max(64);

const applicationBody = {
  playerCode,
  mainPosition: position,
  subPositions: z
    .array(z.enum(COMPETITION_SUB_POSITIONS))
    .max(COMPETITION_POSITIONS.length - 1)
    .optional(),
  champions: z
    .array(z.string().trim().min(1).max(64))
    .max(MAX_APPLICATION_CHAMPIONS, `champions must be ${MAX_APPLICATION_CHAMPIONS} or fewer`)
    .optional(),
  availableTime: z.string().trim().max(128).nullable().optional(),
  captainAvailable: z.boolean(),
  practiceLevel: z.enum(PRACTICE_LEVELS),
  comment: z.string().trim().max(100).nullable().optional(),
};

const applySchema = z.object({ params: competitionParams, body: z.object(applicationBody) });

const applicationMeSchema = z.object({ params: competitionParams });

const updateApplicationSchema = z.object({
  params: competitionParams,
  body: z
    .object({
      ...applicationBody,
      // 선언하지 않으면 zod가 조용히 버려, 신청자를 바꾸려던 요청이 성공처럼 보인다.
      playerCode: z.never({ error: 'playerCode cannot be changed' }),
    })
    .partial()
    .refine((body) => Object.keys(body).length > 0, { message: 'at least one field is required' }),
});

const listApplicationsSchema = z.object({
  params: competitionParams,
  query: z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional() }),
});

const decideApplicationsSchema = z.object({
  params: competitionParams,
  body: z.object({
    applicationIds: z
      .array(z.number().int().positive())
      .min(1, 'applicationIds is required')
      .max(200, 'applicationIds must be 200 or fewer')
      .refine((ids) => new Set(ids).size === ids.length, {
        message: 'applicationIds must be unique',
      }),
    status: z.enum(['APPROVED', 'REJECTED', 'PENDING']),
    actorMemberId: z.string().min(1).max(64).optional(),
  }),
});

const createTeamSchema = z.object({
  params: competitionParams,
  body: z.object({
    name: z
      .string()
      .trim()
      .min(1, 'name is required')
      .max(64, 'name must be 64 characters or less'),
  }),
});

const listTeamsSchema = z.object({ params: competitionParams });

const updateTeamSchema = z.object({
  params: teamParams,
  body: z.object({
    name: z.string().trim().min(1).max(64).optional(),
    captainPlayerCode: z.string().trim().min(1).max(64).nullable().optional(),
    isWinner: z.boolean().optional(),
  }),
});

const teamSchema = z.object({ params: teamParams });

const addMemberSchema = z.object({
  params: teamParams,
  body: z.object({ playerCode }),
});

const rosterSaveSchema = z.object({
  params: competitionParams,
  body: z.object({
    teams: z.array(
      z.object({
        id: z.number().int().positive().optional(),
        name: z
          .string()
          .trim()
          .min(1, 'name is required')
          .max(64, 'name must be 64 characters or less'),
        captainPlayerCode: z.string().trim().min(1).max(64).nullable().optional(),
        members: z.array(z.object({ playerCode })),
      }),
    ),
  }),
});

const removeMemberSchema = z.object({
  params: teamParams.extend({ playerCode: z.string().min(1).max(64) }),
});

const listMatchesSchema = z.object({
  params: competitionParams,
  query: z.object({ unassigned: z.enum(['true', 'false']).optional() }),
});

const assignMatchTeamsSchema = z.object({
  params: competitionParams.extend({ customMatchId: z.string().min(1).max(255) }),
  body: z.object({
    blue: z.number().int().positive().nullable(),
    red: z.number().int().positive().nullable(),
    actorMemberId: z.string().min(1).max(64).optional(),
  }),
});

const changeMatchGameTypeSchema = z.object({
  params: competitionParams,
  body: z.object({
    customMatchIds: z
      .array(z.string().min(1).max(255))
      .min(1, 'customMatchIds is required')
      .max(100, 'customMatchIds must be 100 or fewer')
      .refine((ids) => new Set(ids).size === ids.length, 'customMatchIds must be unique'),
    gameType: z.enum(COMPETITION_GAME_TYPES, {
      error: '경기 유형은 2(스크림)/3(예선)/4(본선) 중 하나여야 합니다.',
    }),
    actorMemberId: z.string().min(1).max(64).optional(),
  }),
});

const headToHeadSchema = z.object({
  params: competitionParams,
  query: z.object({
    teamA: z.string().regex(/^\d{1,9}$/, 'teamA must be a number'),
    teamB: z.string().regex(/^\d{1,9}$/, 'teamB must be a number'),
  }),
});

/**
 * @route POST /api/competitions/:guildId/:competitionId/applications
 * @desc 대회 개인 신청 (그 클랜 멤버 본인)
 */
router.post(
  '/:guildId/:competitionId/applications',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 신청'
    #swagger.description = '그 클랜 멤버가 대회에 개인 신청합니다. 클랜 멤버가 아니면 403(guild-member-required), 봇 요청은 403 — 신청자를 특정할 세션이 없습니다. mainPosition·practiceLevel·captainAvailable은 필수, subPositions는 mainPosition과 겹치거나 중복되면 400(sub-position-invalid)이고, TOP/JUG/MID/ADC/SUP 외에 ALL(전체 가능)을 보낼 수 있으나 ALL은 단독으로만 유효해 다른 값과 섞으면 400(sub-position-invalid)입니다. champions는 챔피언 영문명(champNameEng, Data Dragon 챔피언 id와 동일) 최대 3개로 등록되지 않은 이름이 있으면 400(champion-not-found), 같은 이름이 반복되면 400(champion-duplicate) — 저장은 내부 id, 응답의 champions는 영문명입니다. 롤 계정 연동 필수이고, playerCode는 연동한 계정의 playerCode여야 합니다 — 연동이 없으면 403(riot-link-required), 연동 계정에 내전 기록이 없으면 409(riot-link-no-record), 다른 계정이면 403(riot-link-mismatch). 연동 계정이 이 클랜에서 부계정으로 묶여 있으면 400(sub-account-not-allowed)이고, 응답 메시지에 연결된 본계정(main: 이름#태그)을 담습니다. 한 대회에 한 계정은 한 번만 신청할 수 있습니다(409 application-duplicate). 모집중(RECRUITING) 대회만 신청을 받습니다 — 종료된 대회는 409(competition-closed), 진행중 대회는 409(competition-not-recruiting). 대회의 approvalRequired가 false면 신청이 바로 APPROVED로 저장됩니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { playerCode: 'PLR_000123', mainPosition: 'TOP', subPositions: ['JUG'], champions: ['Aatrox', 'Ahri'], availableTime: '평일 21시 이후', captainAvailable: true, practiceLevel: 'MODERATE', comment: '잘 부탁드립니다' } }
  */
  rejectBot('Bot cannot apply'),
  decodeGuildIdMiddleware,
  requireGuildMember({ from: 'params', key: 'guildId' }),
  validateRequest(applySchema),
  createApplication,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/applications/me
 * @desc 본인 신청 조회
 */
router.get(
  '/:guildId/:competitionId/applications/me',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '내 대회 신청 조회'
    #swagger.description = '로그인한 사용자가 이 대회에 넣은 신청 한 건을 반환합니다(riotName·riotNameTag, champions는 id·한글명·영문명·riotKey(Data Dragon 이미지 조회용 라이엇 챔피언 key, 미상이면 null)로 채워집니다). appliedByDisplayName은 신청자의 디스코드 표시명으로, 이 길드의 별명 → 전역 표시명 → member id 순으로 정해집니다(예: 폿신). 신청이 없으면 404(application-not-found), 봇 요청은 403.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(applicationMeSchema),
  getMyApplication,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId/applications/me
 * @desc 본인 신청 수정 — 승인 상태는 건드리지 않는다
 */
router.patch(
  '/:guildId/:competitionId/applications/me',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '내 대회 신청 수정'
    #swagger.description = '신청 필드 중 최소 하나가 필요합니다. 신청 계정(playerCode)은 바꿀 수 없어 보내면 400이고, 롤 계정 연동은 검사하지 않습니다. subPositions는 저장된 mainPosition과 합친 뒤 검사하고(400 sub-position-invalid), TOP/JUG/MID/ADC/SUP 외에 ALL(전체 가능)을 보낼 수 있으나 ALL은 단독으로만 유효해 다른 값과 섞으면 400(sub-position-invalid)입니다. champions는 보낸 배열로 통째로 대체됩니다(400 champion-not-found / champion-duplicate). champions는 챔피언 영문명(champNameEng, Data Dragon 챔피언 id와 동일) 최대 3개로 보내고 저장은 내부 id, 응답의 champions는 영문명이며, 빈 배열을 보내면 비웁니다. 수정해도 승인 상태(status)는 그대로입니다. 모집중 대회만 수정할 수 있습니다 — 진행중은 409(competition-not-recruiting), 종료는 409(competition-closed). 신청이 없으면 404(application-not-found), 봇 요청은 403.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { mainPosition: 'MID', subPositions: ['ADC'], champions: ['Ahri'], captainAvailable: false, practiceLevel: 'OFTEN', comment: '수정합니다' } }
  */
  decodeGuildIdMiddleware,
  validateRequest(updateApplicationSchema),
  updateMyApplication,
);

/**
 * @route DELETE /api/competitions/:guildId/:competitionId/applications/me
 * @desc 본인 신청 취소
 */
router.delete(
  '/:guildId/:competitionId/applications/me',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '내 대회 신청 취소'
    #swagger.description = '조회·수정과 같은 신청 한 건을 삭제합니다(복구 없음) — 지운 신청을 그대로 돌려주고 champions는 영문명입니다. 취소하면 이 대회의 로스터에서도 빠지고, 팀장이었다면 팀장 자리는 비워집니다. 모집중 대회만 취소할 수 있습니다 — 진행중은 409(competition-not-recruiting), 종료는 409(competition-closed). 신청이 없으면 404(application-not-found), 봇 요청은 403.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(applicationMeSchema),
  deleteMyApplication,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/applications
 * @desc 신청 목록 (status 필터)
 */
router.get(
  '/:guildId/:competitionId/applications',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 신청 목록'
    #swagger.description = '최신순. 각 항목에 riotName·riotNameTag와 champions(id·champName·champNameEng·riotKey — riotKey는 Data Dragon 이미지 조회용 라이엇 챔피언 key, 미상이면 null), 그리고 신청자의 디스코드 표시명 appliedByDisplayName(이 길드의 별명 → 전역 표시명 → member id 순, 예: 폿신)이 붙습니다. 보이는 범위는 권한에 따라 다릅니다 — guildManager 이상과 봇은 status로 PENDING/APPROVED/REJECTED를 고르거나 생략해 전체를 보고, 그 아래 권한은 승인된 신청만 봅니다(status 생략 시 APPROVED만, PENDING·REJECTED를 지정하면 403 application-status-forbidden).'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['status'] = { in: 'query', type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] }
  */
  decodeGuildIdMiddleware,
  validateRequest(listApplicationsSchema),
  listApplications,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/applications/export.csv
 * @desc 대회 신청자 명단 CSV 다운로드
 * @access guildManager 이상
 */
router.get(
  '/:guildId/:competitionId/applications/export.csv',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 신청자 명단 CSV 다운로드'
    #swagger.description = '운영진이 해당 대회의 전체 신청자를 CSV로 내려받습니다. 라이엇 이름·태그, 한글 포지션·챔피언명·연습량, 가능 시간, 팀장 가능 여부, 한마디를 포함합니다. UTF-8 BOM을 붙이며 신청 상태와 내부 식별자는 포함하지 않습니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.produces = ['text/csv']
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(applicationMeSchema),
  exportApplicationsCsv,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId/applications/decide
 * @desc 신청 일괄 결정 — 승인이 팀 배정을 만들지는 않는다 (편성은 로스터 API로)
 * @access guildManager 이상
 */
router.patch(
  '/:guildId/:competitionId/applications/decide',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 신청 일괄 결정'
    #swagger.description = 'applicationIds(1~200개, 중복 불가)를 APPROVED/REJECTED/PENDING 중 하나로 한 번에 바꿉니다. 하나라도 이 대회 신청이 아니면 404(application-not-found, 메시지에 없는 id 나열)로 전체가 실패하고 아무것도 저장되지 않습니다. PENDING으로 되돌리면 decidedByMemberId·decidedDate가 지워지고, APPROVED/REJECTED면 채워집니다. 응답 각 행의 champions는 영문명입니다. REJECTED로 결정된 신청자는 이 대회의 로스터에서도 빠집니다(팀장이면 팀장 자리 비움). APPROVED·PENDING은 로스터를 건드리지 않습니다. 신청당 guild_audit_log(applicationDecide) 한 줄이 남습니다. 종료된 대회는 409(competition-closed). 승인은 로스터 등록의 전제가 아닙니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { applicationIds: [1, 2, 3], status: 'APPROVED', actorMemberId: '123456789012345678' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(decideApplicationsSchema),
  decideApplications,
);

/**
 * @route POST /api/competitions/:guildId/:competitionId/teams
 * @desc 팀 생성 (대회당 최대 20팀)
 * @access guildManager 이상
 */
router.post(
  '/:guildId/:competitionId/teams',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 팀 생성'
    #swagger.description = '대회명과 같은 공백 정규화를 거칩니다. 대회당 20팀을 넘으면 409(team-limit-exceeded), 같은 이름이 있으면 409(team-name-exists), 종료된 대회는 409(competition-closed).'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { name: '1팀' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(createTeamSchema),
  createTeam,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/teams
 * @desc 팀 목록 + 로스터
 */
router.get(
  '/:guildId/:competitionId/teams',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 팀 목록'
    #swagger.description = '각 팀에 isWinner(우승팀 여부)와 roster(playerCode·position·riotName·riotNameTag)가 붙고, roster는 TOP→JUG→MID→ADC→SUP 순으로 정렬됩니다. 우승 표시는 대회 종료 뒤에도 유지됩니다. records에는 상대를 가리지 않은 팀 전체 전적이 scrim·preliminary·main으로 나뉘어 담기며, 양 진영이 모두 팀에 귀속된 경기만 셉니다(용병전·미배정·삭제 경기 제외).'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(listTeamsSchema),
  listTeams,
);

/**
 * @route PUT /api/competitions/:guildId/:competitionId/roster
 * @desc 팀 편성 전체 저장 (payload에 없는 팀은 삭제)
 * @access guildManager 이상
 */
router.put(
  '/:guildId/:competitionId/roster',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 로스터 전체 저장'
    #swagger.description = '보낸 teams가 이 대회의 편성 전체가 됩니다 — id를 준 팀은 이름·팀장·로스터가 payload대로 맞춰지고, id 없는 팀은 새로 만들어지며, payload에 없는 기존 팀은 삭제됩니다. 기존 팀 id를 유지하면 isWinner도 유지되고, 우승팀을 삭제하면 우승 표시도 사라집니다. 삭제 대상 팀에 귀속된 활성 경기가 있으면 409(team-has-matches)로 전체가 실패합니다. 팀은 20개까지(409 team-limit-exceeded), 팀당 인원 제한은 없고, 같은 팀의 포지션 중복은 허용하며, 한 선수는 한 팀에만(409 roster-duplicate), 이름은 중복 불가(409 team-name-exists), captainPlayerCode는 그 팀 members 안에 있어야 합니다(400 captain-not-in-roster). id가 이 대회 팀이 아니면 404(team-not-found), 같은 id가 두 번 오면 400(team-duplicate), 종료된 대회는 409(competition-closed). 로스터 포지션은 신청서의 mainPosition으로 조회하며 신청서가 없으면 null입니다. playerCode는 본계정으로 정규화해 저장하고, 응답은 GET /teams의 팀·로스터 부분과 같습니다(전적 records는 빠집니다).'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { teams: [{ id: 1, name: '1팀', captainPlayerCode: 'PLR_000123', members: [{ playerCode: 'PLR_000123' }, { playerCode: 'PLR_000124' }] }] } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(rosterSaveSchema),
  saveRoster,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/teams/:teamId/records
 * @desc 상대 팀별 전적 (스크림/예선/본선 분리)
 */
router.get(
  '/:guildId/:competitionId/teams/:teamId/records',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '팀의 상대별 전적'
    #swagger.description = '상대 팀마다 scrim·preliminary·main의 games/win/lose. 양 진영이 모두 팀에 귀속된 경기만 셉니다(용병전 제외). 삭제된 경기는 빠집니다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['teamId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(teamSchema),
  getTeamRecords,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId/teams/:teamId
 * @desc 팀 이름·팀장·우승 여부 변경
 * @access guildManager 이상
 */
router.patch(
  '/:guildId/:competitionId/teams/:teamId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 팀 수정'
    #swagger.description = 'name·captainPlayerCode·isWinner를 선택적으로 수정합니다. captainPlayerCode는 그 팀 로스터에 있는 계정이어야 합니다(400 captain-not-in-roster). null을 보내면 팀장을 비웁니다. isWinner=true면 이 팀을 우승팀으로 지정하고 이전 우승팀의 표시를 해제합니다. false면 이 팀의 표시만 해제하며 다른 팀의 표시는 유지합니다. 생략하면 우승 여부를 바꾸지 않습니다. 우승팀은 대회당 최대 한 팀이고 GET /teams의 isWinner로 표시합니다. 종료된 대회에서는 우승 여부만 지정·정정 가능하며 이름·팀장 수정은 409(competition-closed).'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['teamId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { name: '1팀', captainPlayerCode: 'PLR_000123', isWinner: true } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(updateTeamSchema),
  updateTeam,
);

/**
 * @route DELETE /api/competitions/:guildId/:competitionId/teams/:teamId
 * @desc 팀 삭제 — 귀속 경기가 없을 때만
 * @access guildManager 이상
 */
router.delete(
  '/:guildId/:competitionId/teams/:teamId',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 팀 삭제'
    #swagger.description = '이 팀으로 귀속된 활성 경기가 하나라도 있으면 409(team-has-matches). 로스터는 함께 지워집니다. 종료된 대회는 409(competition-closed).'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['teamId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(teamSchema),
  deleteTeam,
);

/**
 * @route POST /api/competitions/:guildId/:competitionId/teams/:teamId/members
 * @desc 로스터 등록 (팀당 인원 제한 없음, 포지션 중복 허용)
 * @access guildManager 이상
 */
router.post(
  '/:guildId/:competitionId/teams/:teamId/members',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '로스터 등록'
    #swagger.description = 'playerCode는 본계정으로 정규화해 저장합니다. 같은 팀의 포지션 중복은 허용하며, 이미 이 대회의 다른 팀에 있으면 409(roster-duplicate), 종료된 대회는 409(competition-closed). 로스터 포지션은 신청서의 mainPosition으로 조회하며 신청서가 없으면 null입니다. 편성 전체를 한 번에 저장하려면 PUT /roster. 승인(APPROVED)은 전제가 아닙니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['teamId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { playerCode: 'PLR_000123' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(addMemberSchema),
  addTeamMember,
);

/**
 * @route DELETE /api/competitions/:guildId/:competitionId/teams/:teamId/members/:playerCode
 * @desc 로스터 제거 — 팀장이면 팀장도 비운다
 * @access guildManager 이상
 */
router.delete(
  '/:guildId/:competitionId/teams/:teamId/members/:playerCode',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '로스터 제거'
    #swagger.description = '교체는 제거 후 등록입니다. 제거 대상이 팀장이면 captainPlayerCode가 NULL이 됩니다. 종료된 대회는 409(competition-closed).'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['teamId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['playerCode'] = { in: 'path', required: true, type: 'string' }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(removeMemberSchema),
  removeTeamMember,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/matches
 * @desc 대회 경기 목록 (unassigned=true면 자동 배정 실패분만)
 */
router.get(
  '/:guildId/:competitionId/matches',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 경기 목록 (팀 귀속)'
    #swagger.description = '경기마다 blueTeamId·redTeamId(미배정이면 null, 용병전도 null)와 팀 이름(blueTeamName·redTeamName, 팀이 없으면 null), 이긴 팀(winnerTeamId — 이긴 진영이 팀이 아니거나 승자를 못 찾으면 null), 경기 길이(gameLength, 초), 양 진영 참가자 요약을 반환합니다. unassigned=true면 귀속 행이 아예 없는 경기(운영진 수동 지정 대상)만 반환합니다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['unassigned'] = { in: 'query', type: 'string', enum: ['true', 'false'] }
  */
  decodeGuildIdMiddleware,
  validateRequest(listMatchesSchema),
  listCompetitionMatches,
);

/**
 * @route PUT /api/competitions/:guildId/:competitionId/matches/:customMatchId/teams
 * @desc 경기의 팀 귀속 지정·정정 (대회 종료 전까지)
 * @access guildManager 이상
 */
router.put(
  '/:guildId/:competitionId/matches/:customMatchId/teams',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '경기 팀 귀속 지정'
    #swagger.description = 'blue·red에 팀 id를 주거나 null(용병전)을 줍니다. 양쪽 null·같은 팀 양쪽은 400, 이 대회 팀이 아니면 400(team-not-in-competition), 이 길드·이 대회 경기가 아니면 404. 종료된 대회는 409(competition-closed) — 정정이 필요하면 상태를 IN_PROGRESS로 되돌린 뒤 고칩니다. guild_audit_log(matchTeamAssign)에 남습니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['customMatchId'] = { in: 'path', required: true, type: 'string' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { blue: 1, red: 2, actorMemberId: '123456789012345678' } }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(assignMatchTeamsSchema),
  assignMatchTeams,
);

/**
 * @route PATCH /api/competitions/:guildId/:competitionId/matches/game-type
 * @desc 대회 경기의 유형(스크림/예선/본선) 일괄 변경
 * @access guildManager 이상
 */
router.patch(
  '/:guildId/:competitionId/matches/game-type',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '경기 유형 일괄 변경'
    #swagger.description = 'customMatchIds(1~100개, 중복 불가)의 유형을 gameType으로 한 번에 바꿉니다. 대회 경기는 스크림(2)·예선(3)·본선(4)뿐이라 일반내전(1)로는 오갈 수 없습니다. 하나라도 이 길드·이 대회의 살아있는 경기가 아니면 404(match-not-found, 메시지에 해당 id 나열)이고 아무것도 바뀌지 않습니다. 이미 그 유형인 경기는 skipped로 빠지고 요청은 성공합니다. 종료된 대회는 409(competition-closed). 바뀐 경기마다 guild_audit_log(matchGameTypeChange)에 한 줄 남습니다.'
    #swagger.security = [{ "session": [] }]
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { customMatchIds: ['RPY-260310-game1-1'], gameType: '3', actorMemberId: '123456789012345678' } }
    #swagger.responses[200] = {
      description: '변경 완료',
      schema: {
        status: 'success',
        message: 'Match game type changed successfully',
        data: { changed: ['RPY-260310-game1-1'], skipped: ['RPY-260310-game2-2'] }
      }
    }
  */
  decodeGuildIdMiddleware,
  manager,
  validateRequest(changeMatchGameTypeSchema),
  changeMatchGameType,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/standings
 * @desc 대회 순위표 (스크림/예선/본선 분리)
 */
router.get(
  '/:guildId/:competitionId/standings',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 순위표'
    #swagger.description = 'scrim(스크림)·preliminary(예선)·main(본선) 세 순위표를 따로 반환하며 절대 합치지 않습니다. 각 행은 rank·teamId·name·games·win·lose·winRate·avgKda. 양 진영이 모두 팀에 귀속된 경기만 셉니다 — 용병전(한쪽이 팀이 아닌 경기)·미배정 경기·삭제된 경기는 빠집니다. 대회의 모든 팀이 0판이어도 세 목록에 모두 나옵니다. 정렬은 승률 내림차순 → 승 내림차순 → 패 오름차순 → 이름 오름차순이고, 경기가 없는 팀은 맨 아래에 같은 순위로 모입니다. 정렬 키가 모두 같은 팀들은 같은 등수를 공유합니다(다음 팀은 자기 자리 번호를 받아 1,1,3이 됩니다). winRate는 퍼센트(소수 둘째 자리), avgKda는 (킬+어시)/데스이며 데스가 0이면 9999.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(detailSchema),
  getStandings,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/records
 * @desc 두 팀 맞대결 전적 + 경기 목록
 */
router.get(
  '/:guildId/:competitionId/records',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '팀 맞대결 전적'
    #swagger.description = 'teamA 관점의 scrim·preliminary·main 전적과 해당 경기 목록(customMatchId·gameType·date·winnerTeamId)을 반환합니다. 양 진영이 모두 팀에 귀속된 경기만 셉니다.'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['teamA'] = { in: 'query', required: true, type: 'integer' }
    #swagger.parameters['teamB'] = { in: 'query', required: true, type: 'integer' }
  */
  decodeGuildIdMiddleware,
  validateRequest(headToHeadSchema),
  getTeamHeadToHead,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/statistics/users
 * @desc 대회 범위 유저 랭킹 (대회 지표 포함)
 */
router.get(
  '/:guildId/:competitionId/statistics/users',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 유저 랭킹'
    #swagger.description = '이 대회의 경기만 모아 유저별 통계를 냅니다. 시즌·기간 조건은 무시하고(대회가 시즌 경계를 넘어도 반 토막 나지 않게), 승률 정렬의 최소 판수 하한도 두지 않으며, 대회 종료 후 길드를 떠난 사람도 그대로 남습니다. 각 항목에 대회 지표 7개가 함께 옵니다 — killParticipation은 (킬+어시) 합 ÷ 팀 킬 합 × 100(분모 0이면 0), damageShare는 챔피언 피해 합 ÷ 팀 챔피언 피해 합 × 100(분모 0이면 0), goldPerMin은 골드 합 ÷ (플레이 시간 합 ÷ 60), avgVisionScore는 시야 점수 평균, damagePerDeath는 챔피언 피해 합 ÷ 데스 합(데스가 0이면 피해 합), deadTimePct는 사망 시간 합 ÷ 게임 시간 합 × 100, multiKills는 { double, triple, quadra, penta } 합계입니다. 비율은 0~100이고 소수 둘째 자리에서 반올림합니다. 총 개수·페이지는 X-Total-Count·X-Page·X-Limit·X-Total-Pages 헤더로 옵니다. 대회가 이 길드 것이 아니면 404(competition-not-found).'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['position'] = { in: 'query', description: '포지션 필터', type: 'string', enum: ['ALL', 'TOP', 'JUG', 'MID', 'ADC', 'SUP'] }
    #swagger.parameters['sortBy'] = { in: 'query', description: '정렬 기준', type: 'string', enum: ['totalCount', 'winRate'] }
    #swagger.parameters['page'] = { in: 'query', description: '페이지 번호', type: 'integer' }
    #swagger.parameters['limit'] = { in: 'query', description: '페이지당 개수 (기본 50)', type: 'integer' }
    #swagger.parameters['gameType'] = { in: 'query', description: '2=스크림 / 3=예선 / 4=본선. 콤마 구분 가능(예: 2,3,4). 생략 시 세 유형 모두', type: 'string' }
  */
  decodeGuildIdMiddleware,
  validateRequest(statisticsSchema),
  getCompetitionUserStats,
);

/**
 * @route GET /api/competitions/:guildId/:competitionId/statistics/champions
 * @desc 대회 범위 챔피언 통계
 */
router.get(
  '/:guildId/:competitionId/statistics/champions',
  /* #swagger.auto = false
    #swagger.tags = ['Competition']
    #swagger.summary = '대회 챔피언 통계'
    #swagger.description = '이 대회의 경기에서 플레이된 챔피언 통계입니다. 시즌·기간 조건은 무시하고, 승률 정렬의 최소 판수 하한도 두지 않으며, 대회 후 길드를 떠난 사람의 기록도 포함합니다. 대회 지표 7개는 유저 랭킹에만 붙습니다. 총 개수·페이지는 X-Total-Count·X-Page·X-Limit·X-Total-Pages 헤더로 옵니다. 대회가 이 길드 것이 아니면 404(competition-not-found).'
    #swagger.parameters['guildId'] = { in: 'path', description: '길드 ID (Base64)', required: true, type: 'string' }
    #swagger.parameters['competitionId'] = { in: 'path', required: true, type: 'integer' }
    #swagger.parameters['position'] = { in: 'query', description: '포지션 필터', type: 'string', enum: ['ALL', 'TOP', 'JUG', 'MID', 'ADC', 'SUP'] }
    #swagger.parameters['sortBy'] = { in: 'query', description: '정렬 기준', type: 'string', enum: ['totalCount', 'winRate'] }
    #swagger.parameters['page'] = { in: 'query', description: '페이지 번호', type: 'integer' }
    #swagger.parameters['limit'] = { in: 'query', description: '페이지당 개수 (기본 20)', type: 'integer' }
    #swagger.parameters['gameType'] = { in: 'query', description: '2=스크림 / 3=예선 / 4=본선. 콤마 구분 가능(예: 2,3,4). 생략 시 세 유형 모두', type: 'string' }
  */
  decodeGuildIdMiddleware,
  validateRequest(statisticsSchema),
  getCompetitionChampionStats,
);

export default router;
