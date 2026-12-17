import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { DonationRecord } from '../types/donation.js';

const getNextCode = jest.fn<(guildId: string) => Promise<{ code: string } | null>>();
jest.unstable_mockModule('./../services/tournament.service.js', () => ({
  tournamentService: { getNextCode },
}));

const { BotNotifyService } = await import('../services/botNotify.service.js');

const service = new BotNotifyService();
const fetchMock = jest.fn<typeof fetch>();
const realFetch = global.fetch;
const savedSecret = process.env.DISCORD_BOT_SECRET;

const donation = { id: 1, amount: 5000, depositorName: '홍길동' } as DonationRecord;

beforeEach(() => {
  process.env.DISCORD_BOT_SECRET = 'secret';
  delete process.env.BOT_CALLBACK_URL;
  global.fetch = fetchMock;
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
  getNextCode.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  global.fetch = realFetch;
  process.env.DISCORD_BOT_SECRET = savedSecret;
  jest.restoreAllMocks();
});

const sentRequest = () => {
  const [url, init] = fetchMock.mock.calls[0];
  return {
    url,
    secret: (init?.headers as Record<string, string>)['x-discord-bot'],
    body: JSON.parse(init?.body as string),
  };
};

describe('다음 코드 통지', () => {
  test('다음 코드를 채널과 함께 봇의 /post-next-code로 보낸다', async () => {
    getNextCode.mockResolvedValue({ code: 'KR-ABC' });

    await service.notifyNextCode('g1', 'c1');

    expect(sentRequest()).toEqual({
      url: 'http://127.0.0.1:19902/post-next-code',
      secret: 'secret',
      body: { channelId: 'c1', code: 'KR-ABC' },
    });
  });

  test('남은 코드가 없으면 보내지 않는다', async () => {
    getNextCode.mockResolvedValue(null);

    await service.notifyNextCode('g1', 'c1');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('코드 조회가 실패해도 throw하지 않는다', async () => {
    getNextCode.mockRejectedValue(new Error('db down'));

    await expect(service.notifyNextCode('g1', 'c1')).resolves.toBeUndefined();
  });
});

describe('후원 통지', () => {
  test('후원 레코드를 봇의 /post-donation으로 보낸다', async () => {
    await service.notifyDonation(donation);

    expect(sentRequest()).toMatchObject({
      url: 'http://127.0.0.1:19902/post-donation',
      body: { id: 1, amount: 5000 },
    });
  });

  test('시크릿이 없으면 보내지 않는다', async () => {
    delete process.env.DISCORD_BOT_SECRET;

    await service.notifyDonation(donation);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    ['봇 다운', () => fetchMock.mockRejectedValue(new TypeError('fetch failed'))],
    ['봇 오류 응답', () => fetchMock.mockResolvedValue(new Response(null, { status: 502 }))],
  ])('%s이어도 throw하지 않는다', async (_label, arrange) => {
    arrange();

    await expect(service.notifyDonation(donation)).resolves.toBeUndefined();
  });
});

describe('모집 시간 변경 통지', () => {
  const notice = {
    guildId: 'g1',
    recruitId: 31,
    title: '금요 정기 내전',
    from: new Date('2026-12-18T11:00:00Z'),
    to: null,
    members: [{ discordMemberId: '42', timeConflicts: [] }],
  };

  test('바뀐 시각과 신청자를 봇의 /post-recruit-time으로 보낸다', async () => {
    await service.notifyRecruitTime(notice);

    expect(sentRequest()).toMatchObject({
      url: 'http://127.0.0.1:19902/post-recruit-time',
      body: { ...notice, from: '2026-12-18T11:00:00.000Z' },
    });
  });

  test('봇이 꺼져 있어도 throw하지 않는다', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(service.notifyRecruitTime(notice)).resolves.toBeUndefined();
  });
});

describe('롤 계정 연동 통지', () => {
  test('결과와 대상을 봇의 /post-riot-link로 보낸다', async () => {
    await service.notifyRiotLink('verified', {
      discordMemberId: '42',
      riotName: 'Hide on bush',
      riotTag: 'KR1',
    });

    expect(sentRequest()).toMatchObject({
      url: 'http://127.0.0.1:19902/post-riot-link',
      body: { result: 'verified', discordMemberId: '42', riotName: 'Hide on bush', riotTag: 'KR1' },
    });
  });

  test('봇이 꺼져 있어도 throw하지 않는다', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(
      service.notifyRiotLink('expired', { discordMemberId: '42', riotName: 'a', riotTag: 'b' }),
    ).resolves.toBeUndefined();
  });
});
