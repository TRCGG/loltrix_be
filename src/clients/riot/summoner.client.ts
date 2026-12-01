import { getRiotConfig } from './riotConfig.js';
import { riotRequest, RiotRequestOptions } from './riotHttp.js';
import { SummonerDto } from './types.js';

/** @desc Summoner-V4 puuid로 소환사 조회. 플랫폼(kr) 라우팅. */
export async function getSummonerByPuuid(
  puuid: string,
  caller: string,
  options: Pick<RiotRequestOptions, 'timeout' | 'maxRateLimitRetry'> = {},
): Promise<SummonerDto> {
  const cfg = getRiotConfig();
  return riotRequest<SummonerDto>(
    `${cfg.summonerBaseUrl}/summoners/by-puuid/${encodeURIComponent(puuid)}`,
    cfg.apiKey,
    { ...options, route: '/summoners/by-puuid/{puuid}', caller },
  );
}
