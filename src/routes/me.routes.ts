import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../middlewares/validateRequest.js';
import { rejectBot } from '../middlewares/rejectBot.js';
import {
  cancelRiotLinkChallenge,
  createRiotLinkChallenge,
  deleteRiotLink,
  getMyProfile,
  lookupRiotAccount,
  updateRiotLinkPositions,
  verifyRiotLink,
} from '../controllers/me.controller.js';
import { COMPETITION_POSITIONS, COMPETITION_SUB_POSITIONS } from '../types/competition.js';
import { RIOT_NAME_MAX, RIOT_TAG_MAX } from '../types/riotLink.js';

export const riotId = {
  riotName: z.string().trim().min(1).max(RIOT_NAME_MAX),
  riotTag: z
    .string()
    .trim()
    .transform((tag) => tag.replace(/^#/, ''))
    .pipe(z.string().min(1).max(RIOT_TAG_MAX)),
};

const subPositionList = z
  .array(z.enum(COMPETITION_SUB_POSITIONS))
  .max(COMPETITION_POSITIONS.length - 1);

// 대회 신청서와 같은 규칙: 중복 금지, 주포지션과 겹치지 않음, ALL은 단독으로만.
const validSubPositions = ({
  mainPosition,
  subPositions,
}: {
  mainPosition: string;
  subPositions: string[];
}) => {
  const distinct = new Set(subPositions);
  return (
    distinct.size === subPositions.length &&
    !distinct.has(mainPosition) &&
    !(distinct.has('ALL') && subPositions.length !== 1)
  );
};

const subPositionRule = {
  message:
    'subPositions must be distinct, must not include mainPosition, and ALL must be the only value',
  path: ['subPositions'],
};

export const riotLookupSchema = z.object({ query: z.object(riotId) });

export const riotChallengeSchema = z.object({
  body: z
    .object({
      ...riotId,
      mainPosition: z.enum(COMPETITION_POSITIONS),
      subPositions: subPositionList.default([]),
    })
    .refine(validSubPositions, subPositionRule),
});

// 생략을 빈 배열로 채우면 주포지션만 바꾸려던 요청이 기존 부포지션을 지워 버린다.
export const riotPositionsSchema = z.object({
  body: z
    .object({ mainPosition: z.enum(COMPETITION_POSITIONS), subPositions: subPositionList })
    .refine(validSubPositions, subPositionRule),
});

const router: Router = Router();

router.use(rejectBot('Bot has no personal account'));

router.get(
  '/profile',
  /* #swagger.tags = ['Me']
    #swagger.summary = '마이페이지'
    #swagger.description = '사이트 가입일(joinDate, 첫 디스코드 로그인 시각), 연동한 라이엇 계정(이름·태그·포지션·인증 시각·프로필 아이콘·내전 기록 playerCode), 그 계정에 클랜별로 묶인 부캐 목록입니다. 연동 전이면 riotLink는 null, subAccounts는 빈 배열이고 joinDate는 그대로 나옵니다. pendingRiotLink는 진행 중인 아이콘 인증(challenge 응답과 같은 모양)이고, 없거나 만료됐으면 null입니다. 이미 연동돼 있어도 다른 계정으로 바꾸는 인증이 진행 중이면 riotLink와 함께 옵니다. 연동 화면에 다시 들어왔을 때 이 값이 있으면 challenge를 다시 부르지 말고 같은 아이콘과 남은 시간을 이어서 보여 주면 됩니다. playerCode는 그 계정의 내전 기록이 아직 없으면 null이고, 그 계정이 든 리플이 저장되고 잠시 뒤 채워집니다. 내전 기록이 없는 계정은 부캐도 없습니다.'
    #swagger.security = [{ "cookieAuth": [] }]
  */
  getMyProfile,
);

router.get(
  '/riot-link/lookup',
  /* #swagger.tags = ['Me']
    #swagger.summary = '라이엇 계정 확인'
    #swagger.description = '연동 전에 라이엇 ID로 계정을 찾습니다. riotTag 앞의 #은 떼고 받습니다. 같은 라이엇 ID는 1분간 결과를 재사용합니다. 없으면 404, 1분에 10회(lookup·challenge·verify 합산) 또는 사이트 전체 한도를 넘으면 429, Riot API 장애는 503입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.parameters['riotName'] = { in: 'query', type: 'string', required: true }
    #swagger.parameters['riotTag'] = { in: 'query', type: 'string', required: true }
  */
  validateRequest(riotLookupSchema),
  lookupRiotAccount,
);

router.post(
  '/riot-link/challenge',
  /* #swagger.tags = ['Me']
    #swagger.summary = '아이콘 인증 시작'
    #swagger.description = '계정을 다시 확인하고 지금 아이콘과 다른 기본 아이콘 하나를 지정합니다(서로 헷갈리지 않게 고른 10개 중 무작위). iconName은 롤 클라이언트 아이콘 화면에 보이는 한국어 이름입니다. 10분 안에 롤 클라이언트에서 그 아이콘으로 바꾼 뒤 verify를 호출해야 합니다. 다시 호출하면 새 아이콘으로 덮어씁니다. 포지션 규칙은 대회 신청서와 같습니다. 이미 다른 사람에게 연동된 계정이면 409(관리자에게 문의)입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { riotName: 'Hide on bush', riotTag: 'KR1', mainPosition: 'MID', subPositions: ['TOP'] } }
  */
  validateRequest(riotChallengeSchema),
  createRiotLinkChallenge,
);

router.post(
  '/riot-link/verify',
  /* #swagger.tags = ['Me']
    #swagger.summary = '아이콘 확인 후 연동'
    #swagger.description = '지정한 아이콘으로 바뀌었으면 연동을 확정합니다. 응답은 profile의 riotLink와 같은 모양입니다. 내가 다른 계정을 연동해 두었다면 이 계정으로 바뀝니다. 화면을 닫아도 서버가 1분마다 확인해 연동되면 디스코드 DM으로 알립니다. 아이콘이 다르면 409(Riot 반영에 몇 분 걸릴 수 있어 잠시 후 다시), 그사이 다른 사람이 이 계정을 먼저 연동했으면 409, 인증 대기가 없거나 만료됐으면 404입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
  */
  verifyRiotLink,
);

router.delete(
  '/riot-link/challenge',
  /* #swagger.tags = ['Me']
    #swagger.summary = '아이콘 인증 취소'
    #swagger.description = '진행 중인 아이콘 인증을 지웁니다. 라이엇 ID를 잘못 입력해 인증을 시작했을 때 만료(10분)를 기다리지 않고 다시 시작할 수 있게 합니다. 이미 연동된 계정은 그대로 둡니다(연동 해제는 DELETE /riot-link). 인증 대기가 없거나 만료됐어도 200이고, 취소한 인증은 만료 DM이 가지 않습니다.'
    #swagger.security = [{ "cookieAuth": [] }]
  */
  cancelRiotLinkChallenge,
);

router.patch(
  '/riot-link',
  /* #swagger.tags = ['Me']
    #swagger.summary = '포지션 변경'
    #swagger.description = '연동된 계정의 포지션만 바꿉니다(재인증 없음). mainPosition·subPositions를 둘 다 보내야 합니다(부포지션을 비우려면 빈 배열). 연동 전이면 404입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.parameters['body'] = { in: 'body', required: true, schema: { mainPosition: 'JUG', subPositions: ['ALL'] } }
  */
  validateRequest(riotPositionsSchema),
  updateRiotLinkPositions,
);

router.delete(
  '/riot-link',
  /* #swagger.tags = ['Me']
    #swagger.summary = '연동 해제'
    #swagger.description = '연동과 진행 중인 인증 대기를 지웁니다. 연동 전이면 404입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
  */
  deleteRiotLink,
);

export default router;
