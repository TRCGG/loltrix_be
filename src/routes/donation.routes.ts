import { Router } from 'express';
import { z } from 'zod';
import { validateRequest } from '../middlewares/validateRequest.js';
import { rejectBot } from '../middlewares/rejectBot.js';
import {
  createDonation,
  getDonationRanking,
  getRecentDonations,
} from '../controllers/donation.controller.js';
import {
  DONATION_AMOUNT_MAX,
  DONATION_AMOUNT_MIN,
  DONATION_MESSAGE_MAX,
  DONATION_NAME_MAX,
  DONATION_RECENT_PRESETS,
} from '../types/donation.js';

export const donationLimit = z
  .string()
  .regex(/^\d+$/, 'Must be a positive number')
  .transform(Number)
  .pipe(z.number().int().min(1).max(50));

const name = z.string().trim().min(1).max(DONATION_NAME_MAX);

export const donationCreateSchema = z.object({
  body: z
    .object({
      amount: z.number().int().min(DONATION_AMOUNT_MIN).max(DONATION_AMOUNT_MAX),
      message: z.string().trim().max(DONATION_MESSAGE_MAX).nullable().optional(),
      depositorName: name,
      // 익명이면 무시하므로 프론트가 빈 값·null을 보내도 막지 않는다.
      displayName: z.string().trim().max(DONATION_NAME_MAX).nullish(),
      isAnonymous: z.boolean(),
    })
    .refine((body) => body.isAnonymous || Boolean(body.displayName), {
      message: 'displayName is required unless isAnonymous',
      path: ['displayName'],
    }),
});

export const donationRankingSchema = z.object({
  query: z.object({
    month: z
      .string()
      .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'month must be YYYY-MM')
      .optional(),
    limit: donationLimit.optional(),
  }),
});

export const donationRecentSchema = z.object({
  query: z.object({
    limit: donationLimit.optional(),
    datePreset: z.enum(DONATION_RECENT_PRESETS).optional(),
  }),
});

/** 비로그인 공개 조회. 인증 체인보다 위에 단다. */
export const publicDonationRoutes: Router = Router();

publicDonationRoutes.get(
  '/ranking',
  /* #swagger.tags = ['Donation']
    #swagger.summary = '월별 후원 랭킹'
    #swagger.description = '세션 없이 승인된 후원만 집계합니다. 기준 월은 후원(송금완료) 시각의 KST 월입니다. 공개 후원은 사용자별로 합산하고 이름은 그 달 가장 최근 이름을 씁니다. 익명 후원은 합산하지 않고 건별로 한 줄씩 나오며 displayName은 null입니다. 동액이면 같은 rank이고, 먼저 후원한 쪽이 앞에 옵니다.'
    #swagger.security = []
    #swagger.parameters['month'] = { in: 'query', type: 'string', description: 'YYYY-MM (생략 시 현재 KST 월)' }
    #swagger.parameters['limit'] = { in: 'query', type: 'integer', minimum: 1, maximum: 50, default: 10 }
    #swagger.responses[200] = {
      description: '조회 성공',
      schema: {
        status: 'success',
        message: 'Donation ranking retrieved successfully',
        data: [
          { rank: 1, displayName: '커피요정', isAnonymous: false, totalAmount: 30000, donationCount: 2 },
          { rank: 2, displayName: null, isAnonymous: true, totalAmount: 10000, donationCount: 1 }
        ]
      }
    }
  */
  validateRequest(donationRankingSchema),
  getDonationRanking,
);

publicDonationRoutes.get(
  '/recent',
  /* #swagger.tags = ['Donation']
    #swagger.summary = '최근 후원 리스트'
    #swagger.description = '세션 없이 승인된 후원을 후원 시각 최신순으로 조회합니다. datePreset=recent30이면 최근 30일 안에 후원한 것만 나옵니다(통계·리더보드의 datePreset과 같은 이름). 기간 안의 후원이 limit보다 적으면 그만큼만 나옵니다. 익명이면 displayName은 null입니다.'
    #swagger.security = []
    #swagger.parameters['limit'] = { in: 'query', type: 'integer', minimum: 1, maximum: 50, default: 10 }
    #swagger.parameters['datePreset'] = { in: 'query', type: 'string', enum: ['recent30'], description: 'recent30=최근 30일 (생략하면 기간 제한 없음)' }
    #swagger.responses[200] = {
      description: '조회 성공',
      schema: {
        status: 'success',
        message: 'Recent donations retrieved successfully',
        data: [
          { id: 12, displayName: '커피요정', isAnonymous: false, amount: 5000, message: '잘 쓰고 있어요', createDate: '2026-12-01T10:00:00.000Z' }
        ]
      }
    }
  */
  validateRequest(donationRecentSchema),
  getRecentDonations,
);

/** 로그인 사용자 전용. verifyAuth 아래에 단다. */
const donationRoutes: Router = Router();

donationRoutes.post(
  '/',
  /* #swagger.tags = ['Donation']
    #swagger.summary = '후원 등록 (송금완료)'
    #swagger.description = '송금완료 버튼을 누르면 호출합니다. 승인 대기(pending)로 저장되고, 관리자가 입금 내역과 대조해 승인해야 랭킹·최근 리스트에 나옵니다. depositorName은 대조용이라 공개되지 않습니다. isAnonymous=false면 displayName이 필수이고, true면 displayName은 무시됩니다. 승인 대기가 3건 이상이면 429입니다.'
    #swagger.security = [{ "cookieAuth": [] }]
    #swagger.requestBody = {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['amount', 'depositorName', 'isAnonymous'],
        properties: {
          amount: { type: 'integer', minimum: 1000, maximum: 10000000 },
          message: { type: 'string', maxLength: 100, nullable: true },
          depositorName: { type: 'string', maxLength: 20 },
          displayName: { type: 'string', maxLength: 20 },
          isAnonymous: { type: 'boolean' }
        }
      } } }
    }
    #swagger.responses[201] = {
      description: '등록 성공',
      schema: { status: 'success', message: 'Donation submitted successfully', data: { id: 12, amount: 5000, status: 'pending', createDate: '2026-12-01T10:00:00.000Z' } }
    }
    #swagger.responses[429] = { description: '승인 대기 건이 너무 많음', schema: { status: 'error', message: 'Too many pending donations', data: null } }
  */
  rejectBot('Bot cannot donate'),
  validateRequest(donationCreateSchema),
  createDonation,
);

export default donationRoutes;
