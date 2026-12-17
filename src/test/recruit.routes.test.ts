import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express, { NextFunction, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { AuthRequest } from '../middlewares/authHandler.js';
import { BusinessError, SystemError } from '../types/error.js';
import { DISCORD_TOKEN_REJECTED } from '../types/discordAuth.js';

type Actor = { memberId: string; isManager: boolean };

const list = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const getDetail = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const create = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const apply = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const cancel = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const changeLane = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const listLogs = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const getEntryCard = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const setMatchResult = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const scheduleCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const scheduleList = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const getActiveRolesByGuild =
  jest.fn<
    (memberId: string, guildId: string) => Promise<{ role: string; guildId: string | null }[]>
  >();
const isDiscordGuildMemberNow = jest.fn<(...args: unknown[]) => Promise<boolean>>();
const isDiscordGuildManagerNow = jest.fn<(...args: unknown[]) => Promise<boolean>>();

jest.unstable_mockModule('../services/recruit.service.js', () => ({
  recruitService: {
    list,
    getDetail,
    getEntryCard,
    create,
    apply,
    cancel,
    changeLane,
    listLogs,
    setMatchResult,
  },
}));
jest.unstable_mockModule('../services/recruitSchedule.service.js', () => ({
  recruitScheduleService: { list: scheduleList, create: scheduleCreate },
}));
jest.unstable_mockModule('../services/discordMemberRole.service.js', () => ({
  discordMemberRoleService: { getActiveRolesByGuild, syncGuildManagerRoles: jest.fn() },
}));
jest.unstable_mockModule('../services/guild.service.js', () => ({ guildService: {} }));
jest.unstable_mockModule('../services/discordGuildAccess.service.js', () => ({
  discordGuildAccessService: { isDiscordGuildMemberNow, isDiscordGuildManagerNow },
}));

const { default: recruitRoutes, recruitScheduleRoutes } = await import(
  '../routes/recruit.routes.js'
);

const GUILD = '111111111111111111';
const encoded = Buffer.from(GUILD).toString('base64');
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: AuthRequest, _res, next) => {
    req.discordMemberId = req.get('x-test-member');
    req.accessToken = req.get('x-test-token');
    req.isBot = req.get('x-test-bot') === '1';
    next();
  });
  app.use('/api/recruits', recruitRoutes);
  app.use('/api/recruit-schedules', recruitScheduleRoutes);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: BusinessError, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.status ?? 500).json({ type: error.type, message: error.message });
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

const member = { role: 'userNormal', guildId: GUILD };
const manager = { role: 'guildManager', guildId: GUILD };

beforeEach(() => {
  [
    list,
    getDetail,
    create,
    apply,
    cancel,
    changeLane,
    listLogs,
    setMatchResult,
    scheduleCreate,
    scheduleList,
  ].forEach((fn) => fn.mockReset().mockResolvedValue({}));
  getActiveRolesByGuild.mockReset().mockResolvedValue([member]);
  isDiscordGuildMemberNow.mockReset().mockResolvedValue(true);
  isDiscordGuildManagerNow.mockReset().mockResolvedValue(false);
});

type Who = { member?: string; token?: string; bot?: boolean };
const me: Who = { member: '222', token: 'tok' };

const send = (method: string, path: string, body?: unknown, who: Who = me) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(who.member ? { 'x-test-member': who.member } : {}),
      ...(who.token ? { 'x-test-token': who.token } : {}),
      ...(who.bot ? { 'x-test-bot': '1' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe('클랜 멤버 확인', () => {
  test('디스코드 서버에 지금 들어가 있으면 통과한다', async () => {
    const res = await send('GET', `/recruits/${encoded}`);
    expect(res.status).toBe(200);
    expect(isDiscordGuildMemberNow).toHaveBeenCalledWith('222', 'tok', GUILD);
    expect(list).toHaveBeenCalledWith(GUILD, 'open', 20, '222');
  });

  test('DB 역할이 남아 있어도 디스코드에서 나갔으면 403', async () => {
    isDiscordGuildMemberNow.mockResolvedValue(false);
    const res = await send('GET', `/recruits/${encoded}/1`);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ type: 'guild-member-required' });
    expect(getDetail).not.toHaveBeenCalled();
  });

  test('디스코드 장애면 DB 역할로 판단한다', async () => {
    isDiscordGuildMemberNow.mockRejectedValue(new SystemError('down', 500));
    expect((await send('GET', `/recruits/${encoded}`)).status).toBe(200);

    getActiveRolesByGuild.mockResolvedValue([]);
    expect((await send('GET', `/recruits/${encoded}`)).status).toBe(403);
  });

  test('디스코드가 토큰을 거부하면 막는다', async () => {
    isDiscordGuildMemberNow.mockRejectedValue(
      new SystemError('rejected', 500, { code: DISCORD_TOKEN_REJECTED }),
    );
    expect((await send('GET', `/recruits/${encoded}`)).status).toBe(403);
  });

  test('액세스 토큰이 없으면 DB 역할로 판단한다', async () => {
    expect((await send('GET', `/recruits/${encoded}`, undefined, { member: '222' })).status).toBe(
      200,
    );
    expect(isDiscordGuildMemberNow).not.toHaveBeenCalled();
    getActiveRolesByGuild.mockResolvedValue([]);
    expect((await send('GET', `/recruits/${encoded}`, undefined, { member: '222' })).status).toBe(
      403,
    );
  });

  test('사이트 관리자는 클랜 멤버가 아니어도 통과한다', async () => {
    getActiveRolesByGuild.mockResolvedValue([{ role: 'adminNormal', guildId: null }]);
    isDiscordGuildMemberNow.mockResolvedValue(false);
    expect((await send('GET', `/recruits/${encoded}`)).status).toBe(200);
  });

  test('봇은 받지 않는다', async () => {
    expect((await send('GET', `/recruits/${encoded}`, undefined, { bot: true })).status).toBe(403);
  });
});

describe('운영진 판정', () => {
  test('운영진이면 isManager=true로 넘긴다', async () => {
    getActiveRolesByGuild.mockResolvedValue([manager]);
    isDiscordGuildManagerNow.mockResolvedValue(true);
    await send('POST', `/recruits/${encoded}/7/entries/cancel`, {
      reason: '노쇼',
      memberId: '333',
    });
    const actor = cancel.mock.calls[0][3] as Actor;
    expect(actor).toEqual({ memberId: '222', isManager: true });
    expect(cancel.mock.calls[0].slice(0, 3)).toEqual([
      GUILD,
      7,
      { reason: '노쇼', memberId: '333' },
    ]);
  });

  test('일반 멤버는 isManager=false', async () => {
    await send('POST', `/recruits/${encoded}/7/entries`, { lane: 'MID' });
    expect(apply.mock.calls[0]).toEqual([GUILD, 7, 'MID', { memberId: '222', isManager: false }]);
  });
});

describe('입력 검증', () => {
  test('취소 사유가 없으면 400', async () => {
    expect((await send('POST', `/recruits/${encoded}/7/entries/cancel`, {})).status).toBe(400);
    expect(
      (await send('POST', `/recruits/${encoded}/7/entries/cancel`, { reason: '   ' })).status,
    ).toBe(400);
  });

  test('모르는 라인이면 400', async () => {
    expect((await send('POST', `/recruits/${encoded}/7/entries`, { lane: 'BOT' })).status).toBe(
      400,
    );
  });

  test('라인 변경은 라인이 필수이고, 받은 라인과 recruitId를 넘긴다', async () => {
    expect((await send('PATCH', `/recruits/${encoded}/7/entries/me`, {})).status).toBe(400);
    expect((await send('PATCH', `/recruits/${encoded}/7/entries/me`, { lane: 'BOT' })).status).toBe(
      400,
    );
    expect(changeLane).not.toHaveBeenCalled();
    const res = await send('PATCH', `/recruits/${encoded}/7/entries/me`, { lane: 'ANY' });
    expect(res.status).toBe(200);
    expect(changeLane).toHaveBeenCalledWith(GUILD, 7, 'ANY', { memberId: '222', isManager: false });
  });

  test('참가 로그는 클랜 멤버면 볼 수 있고, 아니면 403', async () => {
    expect((await send('GET', `/recruits/${encoded}/7/logs`)).status).toBe(200);
    expect(listLogs).toHaveBeenCalledWith(GUILD, 7);
    isDiscordGuildMemberNow.mockResolvedValue(false);
    const res = await send('GET', `/recruits/${encoded}/7/logs`);
    expect([res.status, ((await res.json()) as { type: string }).type]).toEqual([
      403,
      'guild-member-required',
    ]);
  });

  test('인원은 10·20·40명만 받는다', async () => {
    const body = {
      title: '대진',
      recruitType: 'CUSTOM',
      positionMode: 'FREE',
      banPick: 'NORMAL',
      startMode: 'MOBASI',
    };
    expect((await send('POST', `/recruits/${encoded}`, { ...body, customSize: 30 })).status).toBe(
      400,
    );
    expect((await send('POST', `/recruits/${encoded}`, { ...body, customSize: 40 })).status).toBe(
      201,
    );
    expect(create).toHaveBeenCalledWith(
      GUILD,
      { ...body, customSize: 40 },
      { memberId: '222', isManager: false },
    );
  });

  test('대진 결과는 승자 팀 번호나 null, 칸 이름은 대문자·숫자·하이픈', async () => {
    const path = `/recruits/${encoded}/7/bracket`;
    expect((await send('PUT', `${path}/R1-1`, {})).status).toBe(400);
    expect((await send('PUT', `${path}/R1-1`, { winnerTeam: 0 })).status).toBe(400);
    expect((await send('PUT', `${path}/r1;drop`, { winnerTeam: 1 })).status).toBe(400);
    expect(setMatchResult).not.toHaveBeenCalled();
    expect((await send('PUT', `${path}/WIN-A`, { winnerTeam: null })).status).toBe(200);
    expect(setMatchResult).toHaveBeenCalledWith(GUILD, 7, 'WIN-A', null, {
      memberId: '222',
      isManager: false,
    });
  });

  test('참가자 카드는 디스코드 ID로 조회한다', async () => {
    const path = `/recruits/${encoded}/7/entries`;
    expect((await send('GET', `${path}/abc/card`)).status).toBe(400);
    expect(getEntryCard).not.toHaveBeenCalled();
    expect((await send('GET', `${path}/333/card`)).status).toBe(200);
    expect(getEntryCard).toHaveBeenCalledWith(GUILD, 7, '333');
  });

  test('제목은 30자까지', async () => {
    const res = await send('POST', `/recruits/${encoded}`, {
      title: 'a'.repeat(31),
      recruitType: 'FLEX',
      startMode: 'MOBASI',
    });
    expect(res.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('정기 내전', () => {
  const body = {
    title: '정기 내전',
    positionMode: 'LANE',
    series: 'BO3',
    banPick: 'NORMAL',
    days: ['MON', 'FRI'],
    startTime: '21:00',
  };

  test('운영진이 아니면 403', async () => {
    expect((await send('GET', `/recruit-schedules/${encoded}`)).status).toBe(403);
    expect(scheduleList).not.toHaveBeenCalled();
  });

  test('운영진은 만들 수 있다', async () => {
    getActiveRolesByGuild.mockResolvedValue([manager]);
    isDiscordGuildManagerNow.mockResolvedValue(true);
    const res = await send('POST', `/recruit-schedules/${encoded}`, body);
    expect(res.status).toBe(201);
    expect(scheduleCreate).toHaveBeenCalledWith(GUILD, body, '222');
  });

  test('요일 중복·잘못된 시각은 400', async () => {
    getActiveRolesByGuild.mockResolvedValue([manager]);
    isDiscordGuildManagerNow.mockResolvedValue(true);
    expect(
      (await send('POST', `/recruit-schedules/${encoded}`, { ...body, days: ['MON', 'MON'] }))
        .status,
    ).toBe(400);
    expect(
      (await send('POST', `/recruit-schedules/${encoded}`, { ...body, startTime: '24:00' })).status,
    ).toBe(400);
  });
});
