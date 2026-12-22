import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express, { NextFunction, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { AuthRequest } from '../middlewares/authHandler.js';
import { BusinessError } from '../types/error.js';
import { RiotLinkError } from '../types/riotLink.js';

const profile = jest.fn<(memberId: string) => Promise<unknown>>();
const lookup = jest.fn<(memberId: string, input: unknown) => Promise<unknown>>();
const createChallenge = jest.fn<(memberId: string, input: unknown) => Promise<unknown>>();
const verify = jest.fn<(memberId: string) => Promise<unknown>>();
const updatePositions = jest.fn<(memberId: string, input: unknown) => Promise<unknown>>();
const cancelChallenge = jest.fn<(memberId: string) => Promise<void>>();
const unlink = jest.fn<(memberId: string) => Promise<void>>();
const adminUnlink = jest.fn<(input: unknown) => Promise<unknown>>();
const rankByRiotId = jest.fn<(input: unknown) => Promise<unknown>>();
const getActiveRoles = jest.fn<(memberId: string) => Promise<{ role: string }[]>>();

jest.unstable_mockModule('../services/riotLink.service.js', () => ({
  riotLinkService: {
    profile,
    lookup,
    createChallenge,
    verify,
    updatePositions,
    cancelChallenge,
    unlink,
    adminUnlink,
    rankByRiotId,
  },
}));
jest.unstable_mockModule('../services/discordMemberRole.service.js', () => ({
  discordMemberRoleService: { getActiveRoles },
}));
jest.unstable_mockModule('../services/guild.service.js', () => ({ guildService: {} }));
jest.unstable_mockModule('../services/discordGuildAccess.service.js', () => ({
  discordGuildAccessService: {},
}));

const { default: meRoutes } = await import('../routes/me.routes.js');
const { default: adminRiotLinkRoutes } = await import('../routes/adminRiotLink.routes.js');
const { default: riotLinkRoutes } = await import('../routes/riotLink.routes.js');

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
  app.use('/api/me', meRoutes);
  app.use('/api/admin/riot-links', adminRiotLinkRoutes);
  app.use('/api/riot-link', riotLinkRoutes);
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
  [
    profile,
    lookup,
    createChallenge,
    verify,
    updatePositions,
    cancelChallenge,
    unlink,
    adminUnlink,
    rankByRiotId,
  ].forEach((fn) => fn.mockReset());
  getActiveRoles.mockReset().mockResolvedValue([]);
});

const send = (method: string, path: string, body?: unknown, bot = false) =>
  fetch(`${base}${path.startsWith('/admin') ? '' : '/me'}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(bot ? { 'x-test-bot': '1' } : { 'x-test-member': 'user-1' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const challengeBody = {
  riotName: 'Hide on bush',
  riotTag: 'KR1',
  mainPosition: 'MID',
  subPositions: ['TOP'],
};

describe('마이페이지', () => {
  test('세션 멤버의 프로필을 돌려준다', async () => {
    profile.mockResolvedValue({ riotLink: null, subAccounts: [] });

    const res = await send('GET', '/profile');

    expect(res.status).toBe(200);
    expect(profile).toHaveBeenCalledWith('user-1');
    expect(await res.json()).toMatchObject({ data: { riotLink: null, subAccounts: [] } });
  });

  test('봇은 403', async () => {
    const res = await send('GET', '/profile', undefined, true);

    expect(res.status).toBe(403);
    expect(profile).not.toHaveBeenCalled();
  });
});

describe('계정 확인', () => {
  test('태그 앞 #과 공백을 떼고 넘긴다', async () => {
    lookup.mockResolvedValue({ riotName: 'Hide on bush' });

    const res = await send(
      'GET',
      `/riot-link/lookup?riotName=${encodeURIComponent(' Hide on bush ')}&riotTag=${encodeURIComponent('#KR1')}`,
    );

    expect(res.status).toBe(200);
    expect(lookup).toHaveBeenCalledWith('user-1', { riotName: 'Hide on bush', riotTag: 'KR1' });
  });

  test.each([
    'riotName=a',
    'riotTag=KR1',
    'riotName=a&riotTag=%23',
    'riotName=a&riotTag=123456789',
  ])('잘못된 쿼리는 400: %s', async (qs) => {
    const res = await send('GET', `/riot-link/lookup?${qs}`);

    expect(res.status).toBe(400);
    expect(lookup).not.toHaveBeenCalled();
  });

  test('서비스 오류는 상태코드와 message로 내려간다', async () => {
    lookup.mockRejectedValue(new RiotLinkError('Riot account not found', 404));

    const res = await send('GET', '/riot-link/lookup?riotName=a&riotTag=KR1');

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      status: 'error',
      message: 'Riot account not found',
      data: null,
    });
  });
});

describe('인증 시작', () => {
  test('포지션과 함께 넘기고 201', async () => {
    createChallenge.mockResolvedValue({ iconId: 7 });

    const res = await send('POST', '/riot-link/challenge', challengeBody);

    expect(res.status).toBe(201);
    expect(createChallenge).toHaveBeenCalledWith('user-1', challengeBody);
  });

  test('부포지션을 생략하면 빈 배열', async () => {
    createChallenge.mockResolvedValue({ iconId: 7 });

    await send('POST', '/riot-link/challenge', { ...challengeBody, subPositions: undefined });

    expect(createChallenge).toHaveBeenCalledWith('user-1', { ...challengeBody, subPositions: [] });
  });

  test.each([
    ['주포지션이 ALL', { mainPosition: 'ALL' }],
    ['없는 포지션', { mainPosition: 'BOT' }],
    ['부포지션이 주포지션과 겹침', { subPositions: ['MID'] }],
    ['부포지션 중복', { subPositions: ['TOP', 'TOP'] }],
    ['ALL을 다른 값과 섞음', { subPositions: ['ALL', 'TOP'] }],
    ['라이엇 이름 없음', { riotName: '  ' }],
  ])('잘못된 본문은 400: %s', async (_label, patch) => {
    const res = await send('POST', '/riot-link/challenge', { ...challengeBody, ...patch });

    expect(res.status).toBe(400);
    expect(createChallenge).not.toHaveBeenCalled();
  });

  test('부포지션 ALL 단독은 허용', async () => {
    createChallenge.mockResolvedValue({ iconId: 7 });

    const res = await send('POST', '/riot-link/challenge', {
      ...challengeBody,
      subPositions: ['ALL'],
    });

    expect(res.status).toBe(201);
  });

  test('호출 제한은 429와 message', async () => {
    createChallenge.mockRejectedValue(
      new RiotLinkError('Too many Riot account requests. Try again in a minute', 429),
    );

    const res = await send('POST', '/riot-link/challenge', challengeBody);

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ status: 'error', data: null });
  });
});

describe('인증 확인·변경·해제', () => {
  test('아이콘 불일치는 409', async () => {
    verify.mockRejectedValue(new RiotLinkError('Profile icon does not match (expected 7)', 409));

    const res = await send('POST', '/riot-link/verify');

    expect(res.status).toBe(409);
    expect(verify).toHaveBeenCalledWith('user-1');
  });

  test('포지션 변경은 포지션만 넘긴다', async () => {
    updatePositions.mockResolvedValue({ mainPosition: 'JUG' });

    const res = await send('PATCH', '/riot-link', {
      mainPosition: 'JUG',
      subPositions: ['ALL'],
      riotName: 'x',
    });

    expect(res.status).toBe(200);
    expect(updatePositions).toHaveBeenCalledWith('user-1', {
      mainPosition: 'JUG',
      subPositions: ['ALL'],
    });
  });

  test('인증 취소는 연동 해제를 부르지 않는다', async () => {
    cancelChallenge.mockResolvedValue();

    const res = await send('DELETE', '/riot-link/challenge');

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'success', data: null });
    expect(cancelChallenge).toHaveBeenCalledWith('user-1');
    expect(unlink).not.toHaveBeenCalled();
  });

  test('연동 해제', async () => {
    unlink.mockResolvedValue();

    const res = await send('DELETE', '/riot-link');

    expect(res.status).toBe(200);
    expect(unlink).toHaveBeenCalledWith('user-1');
  });

  test('연동 전 해제는 404', async () => {
    unlink.mockRejectedValue(new RiotLinkError('Riot account is not linked', 404));

    const res = await send('DELETE', '/riot-link');

    expect(res.status).toBe(404);
  });
});

describe('관리자 연동 해제', () => {
  test('adminNormal이면 라이엇 ID로 해제하고 풀린 회원을 돌려준다', async () => {
    getActiveRoles.mockResolvedValue([{ role: 'adminNormal' }]);
    adminUnlink.mockResolvedValue({ discordMemberId: 'owner' });

    const res = await send('DELETE', '/admin/riot-links?riotName=a&riotTag=%23KR1');

    expect(res.status).toBe(200);
    expect(adminUnlink).toHaveBeenCalledWith({ riotName: 'a', riotTag: 'KR1' });
    expect(await res.json()).toMatchObject({ data: { discordMemberId: 'owner' } });
  });

  test('관리자가 아니면 403', async () => {
    const res = await send('DELETE', '/admin/riot-links?riotName=a&riotTag=KR1');

    expect(res.status).toBe(403);
    expect(adminUnlink).not.toHaveBeenCalled();
  });

  test('봇은 403', async () => {
    const res = await send('DELETE', '/admin/riot-links?riotName=a&riotTag=KR1', undefined, true);

    expect(res.status).toBe(403);
    expect(adminUnlink).not.toHaveBeenCalled();
  });
});

describe('연동 계정 티어 (공개)', () => {
  const rankUrl = (qs: string) => `${base}/riot-link/rank?${qs}`;

  test('세션 없이 라이엇 ID로 조회한다. 태그 앞 #은 뗀다', async () => {
    const rank = { soloTier: 'GOLD', soloDivision: 'II', soloLp: 57 };
    rankByRiotId.mockResolvedValue(rank);

    const res = await fetch(rankUrl(`riotName=${encodeURIComponent('철수')}&riotTag=%23KR1`));

    expect(res.status).toBe(200);
    expect(rankByRiotId).toHaveBeenCalledWith({ riotName: '철수', riotTag: 'KR1' });
    expect(await res.json()).toEqual({
      status: 'success',
      message: 'Riot rank retrieved successfully',
      data: rank,
    });
  });

  test('연동된 계정이 아니면 200에 data null', async () => {
    rankByRiotId.mockResolvedValue(null);

    const res = await fetch(rankUrl('riotName=a&riotTag=KR1'));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'success', data: null });
  });

  test.each(['riotName=a', 'riotTag=KR1', 'riotName=a&riotTag=%23'])(
    '잘못된 쿼리는 400: %s',
    async (qs) => {
      const res = await fetch(rankUrl(qs));

      expect(res.status).toBe(400);
      expect(rankByRiotId).not.toHaveBeenCalled();
    },
  );
});
