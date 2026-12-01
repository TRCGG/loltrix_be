import { beforeEach, expect, jest, test } from '@jest/globals';
import { RiotLinkPollResult } from '../types/riotLink.js';

const pollChallenges = jest.fn<(now?: Date) => Promise<RiotLinkPollResult>>();
const notifyRiotLink = jest.fn<(result: string, notice: unknown) => Promise<void>>();
jest.unstable_mockModule('../services/riotLink.service.js', () => ({
  riotLinkService: { pollChallenges },
}));
jest.unstable_mockModule('../services/botNotify.service.js', () => ({
  botNotifyService: { notifyRiotLink },
}));

const { runRiotLinkPollingOnce } = await import('../jobs/riotLinkPolling.job.js');

beforeEach(() => {
  pollChallenges.mockReset();
  notifyRiotLink.mockReset().mockResolvedValue(undefined);
});

test('끝낸 연동은 성공으로, 만료된 인증은 만료로 알린다', async () => {
  const a = { discordMemberId: 'a', riotName: 'A', riotTag: 'KR1' };
  const b = { discordMemberId: 'b', riotName: 'B', riotTag: 'KR1' };
  pollChallenges.mockResolvedValue({ verified: [a], expired: [b] });
  const now = new Date('2026-12-02T00:00:30Z');

  await runRiotLinkPollingOnce(now);

  expect(pollChallenges).toHaveBeenCalledWith(now);
  expect(notifyRiotLink.mock.calls).toEqual([
    ['verified', a],
    ['expired', b],
  ]);
});
