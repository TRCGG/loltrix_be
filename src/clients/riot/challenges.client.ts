import { getRiotConfig } from './riotConfig.js';
import { riotRequest, RiotRequestOptions } from './riotHttp.js';
import { PlayerChallengesDto } from './types.js';

/** @desc Challenges-V1 플레이어 도전과제 진행도 조회. */
export async function getPlayerChallenges(
  puuid: string,
  caller: string,
  options: Pick<RiotRequestOptions, 'timeout' | 'maxRateLimitRetry'> = {},
): Promise<PlayerChallengesDto> {
  const cfg = getRiotConfig();
  return riotRequest<PlayerChallengesDto>(
    `${cfg.challengesBaseUrl}/player-data/${encodeURIComponent(puuid)}`,
    cfg.apiKey,
    { ...options, route: '/player-data/{puuid}', caller },
  );
}
