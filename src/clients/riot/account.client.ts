import { getRiotConfig } from './riotConfig.js';
import { riotRequest, RiotRequestOptions } from './riotHttp.js';
import { RiotAccountDto } from './types.js';

/**
 * @desc Account-V1 라이엇 ID로 계정 조회. 리저널(asia) 라우팅.
 * 돌려주는 puuid는 API 키마다 다르게 암호화된 값이라 리플의 puuid와 다르다.
 */
export async function getAccountByRiotId(
  gameName: string,
  tagLine: string,
  caller: string,
  options: Pick<RiotRequestOptions, 'timeout' | 'maxRateLimitRetry'> = {},
): Promise<RiotAccountDto> {
  const cfg = getRiotConfig();
  return riotRequest<RiotAccountDto>(
    `${cfg.accountBaseUrl}/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`,
    cfg.apiKey,
    { ...options, route: '/accounts/by-riot-id/{gameName}/{tagLine}', caller },
  );
}

/** @desc Account-V1 puuid로 지금 라이엇 ID 조회. puuid는 이 API 키로 받은 암호화 값이어야 한다. */
export async function getAccountByPuuid(
  puuid: string,
  caller: string,
  options: Pick<RiotRequestOptions, 'timeout' | 'maxRateLimitRetry'> = {},
): Promise<RiotAccountDto> {
  const cfg = getRiotConfig();
  return riotRequest<RiotAccountDto>(
    `${cfg.accountBaseUrl}/accounts/by-puuid/${encodeURIComponent(puuid)}`,
    cfg.apiKey,
    { ...options, route: '/accounts/by-puuid/{puuid}', caller },
  );
}
