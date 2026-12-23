import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

const {
  getAccountByRiotId,
  getSummonerByPuuid,
  getLeagueEntriesByPuuid,
  getPlayerChallenges,
  resetRiotConfigCache,
} = await import('../clients/riot/index.js');

const fetchMock = jest.fn<typeof fetch>();
const originalFetch = globalThis.fetch;
const savedEnv = { ...process.env };

beforeEach(() => {
  process.env.RIOT_API_KEY = 'key';
  delete process.env.RIOT_MATCH_HOST;
  delete process.env.RIOT_PLATFORM_HOST;
  resetRiotConfigCache();
  globalThis.fetch = fetchMock;
  fetchMock.mockReset().mockResolvedValue(new Response('{"puuid":"p"}', { status: 200 }));
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.env = { ...savedEnv };
  resetRiotConfigCache();
  jest.restoreAllMocks();
});

const calledUrl = () => fetchMock.mock.calls[0][0] as string;

describe('Riot 계정 연동용 클라이언트', () => {
  test('account-v1은 리저널(asia) 호스트로, 이름·태그를 인코딩해 부른다', async () => {
    await getAccountByRiotId('Hide on bush', 'KR 1', 'test');

    expect(calledUrl()).toBe(
      'https://asia.api.riotgames.com/riot/account/v1/accounts/by-riot-id/Hide%20on%20bush/KR%201',
    );
  });

  test('summoner-v4는 플랫폼(kr) 호스트로 부른다', async () => {
    await getSummonerByPuuid('abc', 'test');

    expect(calledUrl()).toBe('https://kr.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/abc');
  });

  test('플랫폼 호스트는 RIOT_PLATFORM_HOST로 바꿀 수 있다', async () => {
    process.env.RIOT_PLATFORM_HOST = 'jp1.api.riotgames.com';
    resetRiotConfigCache();

    await getSummonerByPuuid('abc', 'test');

    expect(calledUrl()).toMatch(/^https:\/\/jp1\.api\.riotgames\.com\/lol\/summoner\/v4\//);
  });

  test('없는 계정은 riot_upstream_404로 던진다', async () => {
    fetchMock.mockResolvedValue(new Response('not found', { status: 404 }));

    await expect(getAccountByRiotId('없음', 'KR1', 'test')).rejects.toMatchObject({
      code: 'riot_upstream_404',
    });
  });
});

describe('티어 조회용 클라이언트', () => {
  test('league-v4와 challenges-v1은 플랫폼(kr) 호스트로 부른다', async () => {
    fetchMock.mockImplementation(async () => new Response('[]', { status: 200 }));

    await getLeagueEntriesByPuuid('abc', 'test');
    await getPlayerChallenges('abc', 'test');

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://kr.api.riotgames.com/lol/league/v4/entries/by-puuid/abc',
      'https://kr.api.riotgames.com/lol/challenges/v1/player-data/abc',
    ]);
  });
});
