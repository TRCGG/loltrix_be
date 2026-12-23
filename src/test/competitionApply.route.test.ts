import { jest, describe, test, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express, { Request, Response, NextFunction } from 'express';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';

type AuthLike = Request & { isBot?: boolean };

const GUILD_ID = '123456789012345678';

const reached = jest.fn<(name: string) => void>();
const controller = (name: string) => (_req: Request, res: Response) => {
  reached(name);
  res.json({ ok: true });
};
const memberGate = (req: Request, res: Response, next: NextFunction) => {
  if (req.params.guildId !== GUILD_ID)
    return res.status(400).json({ type: 'guild-id-not-decoded' });
  if (req.headers['x-test-member'] === 'yes') return next();
  return res.status(403).json({ type: 'guild-member-required' });
};
jest.unstable_mockModule('../middlewares/requireRole.js', () => ({
  requireGuildRole: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireGuildMember: () => memberGate,
}));
jest.unstable_mockModule('../controllers/competition.controller.js', () =>
  Object.fromEntries(
    [
      'addTeamMember',
      'assignMatchTeams',
      'changeCompetitionStatus',
      'changeMatchGameType',
      'closeCompetition',
      'createApplication',
      'createCompetition',
      'createTeam',
      'decideApplications',
      'deleteCompetition',
      'deleteMyApplication',
      'deleteTeam',
      'exportApplicationsCsv',
      'getCompetitionDetail',
      'getMyApplication',
      'getStandings',
      'getTeamHeadToHead',
      'getTeamRecords',
      'listApplications',
      'listPlayerCompetitions',
      'listCompetitionMatches',
      'listCompetitions',
      'listTeams',
      'removeTeamMember',
      'resolveCompetition',
      'saveRoster',
      'updateCompetition',
      'updateMyApplication',
      'updateTeam',
    ].map((name) => [name, controller(name)]),
  ),
);
jest.unstable_mockModule('../controllers/competitionStatistics.controller.js', () => ({
  getCompetitionChampionStats: controller('getCompetitionChampionStats'),
  getCompetitionUserStats: controller('getCompetitionUserStats'),
}));

const app = express();
app.use(express.json());
app.use((req: AuthLike, _res, next) => {
  req.isBot = req.headers['x-test-bot'] === 'yes';
  next();
});
const { default: competitionRoutes } = await import('../routes/competition.routes.js');
app.use('/competitions', competitionRoutes);
const server = createServer(app);
let baseUrl: string;
const guild = Buffer.from(GUILD_ID).toString('base64');
const applyBody = {
  playerCode: 'PLR_000123',
  mainPosition: 'TOP',
  captainAvailable: true,
  practiceLevel: 'MODERATE',
};

const apply = (headers: Record<string, string>) =>
  fetch(`${baseUrl}/competitions/${guild}/7/applications`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(applyBody),
  });

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});
beforeEach(() => {
  jest.clearAllMocks();
});

describe('대회 신청 클랜 멤버 확인', () => {
  test('클랜 멤버가 아니면 신청이 403 guild-member-required다', async () => {
    const response = await apply({});
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ type: 'guild-member-required' });
    expect(reached).not.toHaveBeenCalled();
  });

  test('클랜 멤버는 신청할 수 있다', async () => {
    expect((await apply({ 'x-test-member': 'yes' })).status).toBe(200);
    expect(reached).toHaveBeenCalledWith('createApplication');
  });

  test('봇 요청은 멤버 확인 전에 Bot cannot apply로 거부한다', async () => {
    const response = await apply({ 'x-test-bot': 'yes' });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      status: 'error',
      message: 'Bot cannot apply',
      data: null,
    });
    expect(reached).not.toHaveBeenCalled();
  });

  test.each([
    ['GET', undefined],
    ['PATCH', { comment: '수정' }],
    ['DELETE', undefined],
  ])('내 신청 %s는 클랜 멤버가 아니어도 된다', async (method, body) => {
    const response = await fetch(`${baseUrl}/competitions/${guild}/7/applications/me`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    expect(response.status).toBe(200);
  });
});
