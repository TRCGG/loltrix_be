import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express, { NextFunction, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { AuthRequest } from '../middlewares/authHandler.js';
import { BusinessError } from '../types/error.js';
import { DonationCreateInput, DonationRequestError } from '../types/donation.js';

const create = jest.fn<(input: DonationCreateInput, memberId: string) => Promise<unknown>>();
const ranking = jest.fn<(month: string, limit: number) => Promise<unknown>>();
const recent = jest.fn<(limit: number, datePreset?: string) => Promise<unknown>>();
const listForAdmin = jest.fn<(status: string, limit: number) => Promise<unknown>>();
const decide = jest.fn<(id: number, status: string, actor: string) => Promise<unknown>>();
const getActiveRoles = jest.fn<(memberId: string) => Promise<{ role: string }[]>>();

jest.unstable_mockModule('../services/donation.service.js', () => ({
  donationService: { create, ranking, recent, listForAdmin, decide },
  currentKstMonth: () => '2026-12',
}));
jest.unstable_mockModule('../services/discordMemberRole.service.js', () => ({
  discordMemberRoleService: { getActiveRoles },
}));
jest.unstable_mockModule('../services/guild.service.js', () => ({ guildService: {} }));
jest.unstable_mockModule('../services/discordGuildAccess.service.js', () => ({
  discordGuildAccessService: {},
}));

const { default: donationRoutes, publicDonationRoutes } = await import(
  '../routes/donation.routes.js'
);
const { default: adminDonationRoutes } = await import('../routes/adminDonation.routes.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: AuthRequest, _res, next) => {
    req.discordMemberId = req.get('x-test-member');
    req.isBot = req.get('x-test-bot') === '1';
    next();
  });
  app.use('/api/donations', publicDonationRoutes);
  app.use('/api/donations', donationRoutes);
  app.use('/api/admin/donations', adminDonationRoutes);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: BusinessError, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.status ?? 500).json({ message: error.message });
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}/api`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

beforeEach(() => {
  [create, ranking, recent, listForAdmin, decide].forEach((fn) => fn.mockReset());
  getActiveRoles.mockReset().mockResolvedValue([]);
});

type Who = { member?: string; bot?: boolean };

const send = (method: string, path: string, body?: unknown, who: Who = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(who.member ? { 'x-test-member': who.member } : {}),
      ...(who.bot ? { 'x-test-bot': '1' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const user = { member: 'user-1' };
const valid = {
  amount: 5000,
  depositorName: '홍길동',
  displayName: '커피요정',
  isAnonymous: false,
};

describe('공개 조회', () => {
  test('랭킹은 month를 생략하면 현재 KST 월·10개', async () => {
    ranking.mockResolvedValue([]);

    const res = await send('GET', '/donations/ranking');

    expect(res.status).toBe(200);
    expect(ranking).toHaveBeenCalledWith('2026-12', 10);
  });

  test('랭킹은 month·limit을 그대로 넘긴다', async () => {
    ranking.mockResolvedValue([]);

    await send('GET', '/donations/ranking?month=2026-01&limit=50');

    expect(ranking).toHaveBeenCalledWith('2026-01', 50);
  });

  test.each(['month=2026-13', 'month=2026-1', 'month=26-01', 'limit=51', 'limit=0'])(
    '잘못된 랭킹 쿼리는 400: %s',
    async (qs) => {
      const res = await send('GET', `/donations/ranking?${qs}`);

      expect(res.status).toBe(400);
      expect(ranking).not.toHaveBeenCalled();
    },
  );

  test('최근 리스트는 기본 10개', async () => {
    recent.mockResolvedValue([{ id: 1 }]);

    const res = await send('GET', '/donations/recent');

    expect(res.status).toBe(200);
    expect(recent).toHaveBeenCalledWith(10, undefined);
    expect(await res.json()).toMatchObject({ status: 'success', data: [{ id: 1 }] });
  });

  test('datePreset=recent30이면 최근 30일로 좁히고, limit은 그대로 받는다', async () => {
    recent.mockResolvedValue([{ id: 1 }]);

    const res = await send('GET', '/donations/recent?limit=20&datePreset=recent30');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'success', data: [{ id: 1 }] });
    expect(recent).toHaveBeenCalledWith(20, 'recent30');
  });

  test.each(['limit=51', 'datePreset=recent', 'datePreset=season', 'datePreset=30'])(
    '잘못된 최근 리스트 쿼리는 400: %s',
    async (qs) => {
      const res = await send('GET', `/donations/recent?${qs}`);

      expect(res.status).toBe(400);
      expect(recent).not.toHaveBeenCalled();
    },
  );
});

describe('후원 등록', () => {
  test('세션 멤버로 등록하고 201', async () => {
    create.mockResolvedValue({ id: 1, status: 'pending' });

    const res = await send('POST', '/donations', { ...valid, message: '  응원해요 ' }, user);

    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledWith({ ...valid, message: '응원해요' }, 'user-1');
  });

  test.each([undefined, null, '', '   '])(
    '익명이면 displayName이 %p여도 등록된다',
    async (displayName) => {
      create.mockResolvedValue({ id: 1 });

      const res = await send(
        'POST',
        '/donations',
        { ...valid, displayName, isAnonymous: true },
        user,
      );

      expect(res.status).toBe(201);
    },
  );

  test.each([
    ['공개인데 displayName 없음', { ...valid, displayName: undefined }],
    ['공개인데 displayName 공백', { ...valid, displayName: '   ' }],
    ['공개인데 displayName null', { ...valid, displayName: null }],
    ['displayName 21자', { ...valid, displayName: '가'.repeat(21) }],
    ['최소 금액 미만', { ...valid, amount: 999 }],
    ['최대 금액 초과', { ...valid, amount: 10_000_001 }],
    ['금액이 정수가 아님', { ...valid, amount: 1000.5 }],
    ['입금자명 공백', { ...valid, depositorName: '   ' }],
    ['입금자명 21자', { ...valid, depositorName: '가'.repeat(21) }],
    ['한마디 101자', { ...valid, message: '가'.repeat(101) }],
    ['isAnonymous 없음', { ...valid, isAnonymous: undefined }],
  ])('잘못된 본문은 400: %s', async (_label, body) => {
    const res = await send('POST', '/donations', body, user);

    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  test('봇은 후원할 수 없다', async () => {
    const res = await send('POST', '/donations', valid, { bot: true });

    expect(res.status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });

  test('승인 대기가 너무 많으면 429와 message', async () => {
    create.mockRejectedValue(new DonationRequestError('Too many pending donations', 429));

    const res = await send('POST', '/donations', valid, user);

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      status: 'error',
      message: 'Too many pending donations',
      data: null,
    });
  });
});

describe('관리 승인·거절', () => {
  test('봇은 버튼을 누른 관리자를 actorId로 넘긴다', async () => {
    decide.mockResolvedValue({ id: 3, status: 'confirmed' });

    const res = await send(
      'PATCH',
      '/admin/donations/3',
      { status: 'confirmed', actorId: '123456789012345678' },
      { bot: true },
    );

    expect(res.status).toBe(200);
    expect(decide).toHaveBeenCalledWith(3, 'confirmed', '123456789012345678');
  });

  test('봇이 actorId를 빠뜨리면 400', async () => {
    const res = await send('PATCH', '/admin/donations/3', { status: 'confirmed' }, { bot: true });

    expect(res.status).toBe(400);
    expect(decide).not.toHaveBeenCalled();
  });

  test('웹 관리자는 세션 멤버가 처리자다 (actorId 무시)', async () => {
    getActiveRoles.mockResolvedValue([{ role: 'adminNormal' }]);
    decide.mockResolvedValue({ id: 3 });

    await send(
      'PATCH',
      '/admin/donations/3',
      { status: 'rejected', actorId: '999' },
      { member: 'admin-1' },
    );

    expect(decide).toHaveBeenCalledWith(3, 'rejected', 'admin-1');
  });

  test('관리 권한이 없으면 403', async () => {
    const res = await send('PATCH', '/admin/donations/3', { status: 'confirmed' }, user);

    expect(res.status).toBe(403);
    expect(decide).not.toHaveBeenCalled();
  });

  test.each([
    ['pending으로 되돌리기', { status: 'pending', actorId: '1' }],
    ['숫자가 아닌 actorId', { status: 'confirmed', actorId: 'abc' }],
  ])('잘못된 본문은 400: %s', async (_label, body) => {
    const res = await send('PATCH', '/admin/donations/3', body, { bot: true });

    expect(res.status).toBe(400);
  });

  test('없는 후원은 404', async () => {
    decide.mockResolvedValue(null);

    const res = await send(
      'PATCH',
      '/admin/donations/9',
      { status: 'confirmed', actorId: '1' },
      { bot: true },
    );

    expect(res.status).toBe(404);
  });

  test('이미 처리된 후원은 409와 현재 상태를 담은 message', async () => {
    decide.mockRejectedValue(new DonationRequestError('Donation already rejected', 409));

    const res = await send(
      'PATCH',
      '/admin/donations/9',
      { status: 'confirmed', actorId: '1' },
      { bot: true },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ message: 'Donation already rejected' });
  });

  test('관리 목록은 기본 pending·10개', async () => {
    listForAdmin.mockResolvedValue([]);

    const res = await send('GET', '/admin/donations', undefined, { bot: true });

    expect(res.status).toBe(200);
    expect(listForAdmin).toHaveBeenCalledWith('pending', 10);
  });
});
