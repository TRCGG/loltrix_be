import { schedule, type ScheduledTask } from 'node-cron';
import { riotLinkService } from '../services/riotLink.service.js';
import { readCronConfig } from './cronConfig.js';

const CRON_KEY = 'RIOT_RANK_REFRESH_CRON';
const DEFAULT_CRON = '0 8 * * *';
const TIMEZONE = 'Asia/Seoul';

let task: ScheduledTask | null = null;

export async function startRiotRankRefresh(): Promise<void> {
  if (task) return;
  const cron = await readCronConfig(CRON_KEY, DEFAULT_CRON, 'riotRankRefresh');
  task = schedule(
    cron,
    async () => {
      try {
        const { updated, failed } = await riotLinkService.refreshAllRanks();
        console.log(`[riotRankRefresh] 티어 갱신 ${updated}건, 실패 ${failed}건`);
      } catch (error) {
        console.error('[riotRankRefresh] 실행 실패', error);
      }
    },
    { name: 'riot-rank-refresh', timezone: TIMEZONE, noOverlap: true },
  );
  console.log(`[riotRankRefresh] 스케줄러 기동 (cron='${cron}', ${TIMEZONE}).`);
}
