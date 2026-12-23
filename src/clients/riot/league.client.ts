import { getRiotConfig } from './riotConfig.js';
import { riotRequest, RiotRequestOptions } from './riotHttp.js';
import { LeagueEntryDto } from './types.js';

/** @desc League-V4 puuid로 큐별 현재 랭크 조회. 배치를 안 했으면 빈 배열이다. */
export async function getLeagueEntriesByPuuid(
  puuid: string,
  caller: string,
  options: Pick<RiotRequestOptions, 'timeout' | 'maxRateLimitRetry'> = {},
): Promise<LeagueEntryDto[]> {
  const cfg = getRiotConfig();
  return riotRequest<LeagueEntryDto[]>(
    `${cfg.leagueBaseUrl}/entries/by-puuid/${encodeURIComponent(puuid)}`,
    cfg.apiKey,
    { ...options, route: '/entries/by-puuid/{puuid}', caller },
  );
}
