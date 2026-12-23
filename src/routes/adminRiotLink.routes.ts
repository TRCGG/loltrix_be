import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../middlewares/validateRequest.js';
import { requireAdmin } from '../middlewares/requireRole.js';
import { rejectBot } from '../middlewares/rejectBot.js';
import { adminDeleteRiotLink } from '../controllers/me.controller.js';
import { riotId } from './me.routes.js';

export const adminRiotLinkDeleteSchema = z.object({ query: z.object(riotId) });

const router: Router = Router();

router.use(rejectBot('Bot cannot manage riot links'), requireAdmin('adminNormal'));

router.delete(
  '/',
  /* #swagger.tags = ['Me']
    #swagger.summary = '라이엇 계정 연동 해제 (관리자)'
    #swagger.description = 'adminNormal 이상. 이미 다른 사람에게 연동된 계정은 인증으로 가져갈 수 없으므로, 진짜 주인이 문의하면 관리자가 이 API로 연동을 풉니다. 연동 뒤 이름이 바뀌었어도 찾도록 Riot API로 계정을 조회합니다. 풀린 연동의 디스코드 회원 id를 돌려줍니다. 연동이 없으면 404입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.parameters['riotName'] = { in: 'query', type: 'string', required: true }
    #swagger.parameters['riotTag'] = { in: 'query', type: 'string', required: true }
  */
  validateRequest(adminRiotLinkDeleteSchema),
  adminDeleteRiotLink,
);

export default router;
