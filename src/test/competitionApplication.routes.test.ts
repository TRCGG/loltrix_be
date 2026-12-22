import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import express, { NextFunction, Request, Response } from 'express';
import { once } from 'node:events';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { AuthRequest } from '../middlewares/authHandler.js';
import { BusinessError } from '../types/error.js';
import { CompetitionApplicationUpdateInput } from '../types/competition.js';

const updateMyApplication =
  jest.fn<
    (
      guildId: string,
      competitionId: number,
      memberId: string,
      input: CompetitionApplicationUpdateInput,
    ) => Promise<unknown>
  >();

jest.unstable_mockModule('../services/competition.service.js', () => ({ competitionService: {} }));
jest.unstable_mockModule('../services/competitionTeam.service.js', () => ({
  competitionTeamService: { updateMyApplication },
  visibleApplicationStatus: jest.fn(),
}));
jest.unstable_mockModule('../services/competitionPlayer.service.js', () => ({
  competitionPlayerService: {},
}));
jest.unstable_mockModule('../services/statistics.service.js', () => ({ statisticsService: {} }));
jest.unstable_mockModule('../services/discordMemberRole.service.js', () => ({
  discordMemberRoleService: {},
}));
jest.unstable_mockModule('../services/guild.service.js', () => ({ guildService: {} }));
jest.unstable_mockModule('../services/discordGuildAccess.service.js', () => ({
  discordGuildAccessService: {},
}));

const { default: router } = await import('../routes/competition.routes.js');
let server: Server;
let endpoint: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: AuthRequest, _res, next) => {
    req.discordMemberId = 'member-1';
    next();
  });
  app.use('/api/competitions', router);
  // Express는 인자 네 개로 오류 처리 미들웨어를 구분한다.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: BusinessError, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.status ?? 500).json({ type: error.type });
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const guildId = Buffer.from('guild-1').toString('base64');
  endpoint = `http://127.0.0.1:${port}/api/competitions/${guildId}/7/applications/me`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

beforeEach(() => {
  updateMyApplication.mockReset().mockResolvedValue({ id: 1, champions: [] });
});

const patch = (body: unknown) =>
  fetch(endpoint, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('본인 신청 수정', () => {
  test('playerCode를 보내면 400이고 수정하지 않는다', async () => {
    const res = await patch({ playerCode: 'PLR_000002', comment: '수정' });
    expect(res.status).toBe(400);
    expect(updateMyApplication).not.toHaveBeenCalled();
  });

  test('playerCode 없이 다른 항목은 수정된다', async () => {
    const res = await patch({ comment: '수정' });
    expect(res.status).toBe(200);
    expect(updateMyApplication).toHaveBeenCalledWith('guild-1', 7, 'member-1', {
      comment: '수정',
    });
  });
});
