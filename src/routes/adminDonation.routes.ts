import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../middlewares/validateRequest.js';
import { requireAdmin } from '../middlewares/requireRole.js';
import { decideDonation, listAdminDonations } from '../controllers/donation.controller.js';
import { DONATION_DECISIONS, DONATION_STATUSES } from '../types/donation.js';
import { donationLimit } from './donation.routes.js';

const INT4_MAX = 2_147_483_647;

export const adminDonationListSchema = z.object({
  query: z.object({
    status: z.enum(DONATION_STATUSES).optional(),
    limit: donationLimit.optional(),
  }),
});

export const donationDecideSchema = z.object({
  params: z.object({
    id: z
      .string()
      .regex(/^\d+$/, 'Must be a positive number')
      .transform(Number)
      .pipe(z.number().int().min(1).max(INT4_MAX)),
  }),
  body: z.object({
    status: z.enum(DONATION_DECISIONS),
    actorId: z
      .string()
      .regex(/^\d{1,64}$/, 'actorId must be a Discord id')
      .optional(),
  }),
});

const router: Router = Router();

// 봇은 requireAdmin을 통과한다. 관리 채널 버튼이 봇을 통해 이 API를 부른다.
router.use(requireAdmin('adminNormal'));

router.get(
  '/',
  /* #swagger.tags = ['Donation']
    #swagger.summary = '후원 관리 목록'
    #swagger.description = 'adminNormal 이상 또는 봇. 기본은 승인 대기(pending)를 오래된 순으로 반환합니다. 입금 대조용 depositorName과 후원자 디스코드 표시명(memberName)이 포함됩니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.parameters['status'] = { in: 'query', type: 'string', enum: ['pending', 'confirmed', 'rejected'], default: 'pending' }
    #swagger.parameters['limit'] = { in: 'query', type: 'integer', minimum: 1, maximum: 50, default: 10 }
  */
  validateRequest(adminDonationListSchema),
  listAdminDonations,
);

router.patch(
  '/:id',
  /* #swagger.tags = ['Donation']
    #swagger.summary = '후원 승인·거절'
    #swagger.description = 'adminNormal 이상 또는 봇. 봇은 버튼을 누른 관리자의 디스코드 id를 actorId로 넘겨야 합니다. 승인 대기 건만 처리하며, 이미 처리된 건은 409입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.requestBody = {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['status'],
        properties: {
          status: { type: 'string', enum: ['confirmed', 'rejected'] },
          actorId: { type: 'string', description: '봇 요청일 때 필수' }
        }
      } } }
    }
    #swagger.responses[404] = { description: '없는 후원' }
    #swagger.responses[409] = { description: '이미 처리된 후원', schema: { status: 'error', message: 'Donation already confirmed', data: null } }
  */
  validateRequest(donationDecideSchema),
  decideDonation,
);

export default router;
