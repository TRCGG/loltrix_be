import { Router } from 'express';
import { validateRequest } from '../middlewares/validateRequest.js';
import { getRiotLinkRank } from '../controllers/me.controller.js';
import { riotLookupSchema } from './me.routes.js';

const router: Router = Router();

router.get(
  '/rank',
  /* #swagger.tags = ['Me']
    #swagger.summary = '연동 계정 티어 조회 (공개)'
    #swagger.description = '세션 없이 라이엇 ID로 사이트에 연동된 계정의 티어를 조회합니다. 내전 기록이 없어 전적 검색(dashboard)이 404인 연동 계정의 티어를 보여 줄 때 씁니다. data는 dashboard의 rank와 같은 모양이고, 연동된 계정이 아니면 null입니다(200). 이름·태그는 대소문자를 가리지 않고, 연동 이름은 매일 오전 8시(KST) 갱신 때 개명을 따라갑니다.'
    #swagger.security = []
    #swagger.parameters['riotName'] = { in: 'query', type: 'string', required: true }
    #swagger.parameters['riotTag'] = { in: 'query', type: 'string', required: true, description: '앞의 #은 떼고 읽습니다' }
    #swagger.responses[200] = {
      description: '조회 성공',
      schema: {
        status: 'success',
        message: 'Riot rank retrieved successfully',
        data: { soloTier: 'GOLD', soloDivision: 'II', soloLp: 57, peakTier: 'PLATINUM', peakAchievedDate: '2024-05-01T00:00:00.000Z', rankUpdateDate: '2026-12-04T23:00:00.000Z' }
      }
    }
  */
  validateRequest(riotLookupSchema),
  getRiotLinkRank,
);

export default router;
