import { schedule, type ScheduledTask } from 'node-cron';
import { riotLinkService } from '../services/riotLink.service.js';
import { botNotifyService } from '../services/botNotify.service.js';
import { readCronConfig } from './cronConfig.js';

const CRON_KEY = 'RIOT_LINK_POLL_CRON';
// 0초에 도는 토너먼트 폴링과 같은 순간에 Riot 초당 한도를 나눠 쓰지 않도록 30초에 돈다.
const DEFAULT_CRON = '30 * * * * *';

let task: ScheduledTask | null = null;

export async function runRiotLinkPollingOnce(now = new Date()): Promise<void> {
  const { verified, expired } = await riotLinkService.pollChallenges(now);
  await Promise.all([
    ...verified.map((notice) => botNotifyService.notifyRiotLink('verified', notice)),
    ...expired.map((notice) => botNotifyService.notifyRiotLink('expired', notice)),
  ]);
}

/** Riot에 아이콘 변경이 반영되기까지 몇 분 걸려, 사용자가 화면을 닫아도 인증이 끝나게 서버가 계속 확인한다. */
export async function startRiotLinkPolling(): Promise<void> {
  if (task) return;
  const cron = await readCronConfig(CRON_KEY, DEFAULT_CRON, 'riotLinkPolling');
  task = schedule(
    cron,
    async () => {
      try {
        await runRiotLinkPollingOnce();
      } catch (error) {
        console.error('[riotLinkPolling] 실행 실패', error);
      }
    },
    { name: 'riot-link-polling', noOverlap: true },
  );
  console.log(`[riotLinkPolling] 스케줄러 기동 (cron='${cron}').`);
}
