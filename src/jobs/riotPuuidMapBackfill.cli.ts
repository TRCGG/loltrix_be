import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * 리플 puuid ↔ Riot API puuid 매핑을 최근 90일 안에 경기한 계정만 한 번 채운다. 그보다 오래된 계정은
 * 다음 리플이 올라올 때 채워진다. 이미 매핑된 계정은 건너뛰므로 중간에 멈춰도 다시 돌리면 이어진다.
 *
 *   node dist/jobs/riotPuuidMapBackfill.cli.js --ecosystem=./ecosystem.config.cjs [--app=<PM2 앱 이름>]
 *
 * Riot 호출이 실패하면 멈춘다. Riot API 키를 바꾸면 api_puuid가 모두 바뀌므로 표를 비우고 다시 돌려야 한다.
 */

const DAYS = 90;
// 리플 게임 모드 확인(429면 거르지 못하고 통과)과 키 한도(2분 100회)를 나눠 쓰므로 3분의 1쯤만 쓴다.
// 그래도 업로드가 몰리면 모자랄 수 있어 내전이 없는 시간에 돌린다.
const PAUSE_MS = 4000;

const arg = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const ecosystemPath = arg('ecosystem');
if (ecosystemPath) {
  const { apps } = createRequire(import.meta.url)(path.resolve(ecosystemPath)) as {
    apps: { name: string; env: Record<string, unknown> }[];
  };
  const appName = arg('app');
  const app = appName ? apps.find((a) => a.name === appName) : apps[0];
  if (!app) throw new Error(`no PM2 app named ${appName}`);
  // connectionPool이 import 시점에 env를 읽으므로 그 전에 넣는다.
  Object.entries(app.env).forEach(([key, value]) => {
    process.env[key] = String(value);
  });
}

const { sql } = await import('drizzle-orm');
const { db, initializeDB, closeDB } = await import('../database/connectionPool.js');
const { riotPuuidMapService } = await import('../services/riotPuuidMap.service.js');

type Candidate = { puuid: string; riotName: string; riotTag: string };

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const run = async (): Promise<void> => {
  // 최근 경기 순으로 돌아야 같은 api_puuid를 두고 겹칠 때 더 최근 경기의 매핑이 남는다(mapIfFree).
  const { rows } = await db.execute<Candidate>(sql`
    SELECT ra.puuid, ra.riot_name AS "riotName", ra.riot_name_tag AS "riotTag"
    FROM riot_account ra
    JOIN (
      SELECT player_code, max(create_date) AS last_game
      FROM match_participant
      WHERE is_deleted = false
      GROUP BY player_code
    ) played ON played.player_code = ra.player_code
    WHERE ra.is_deleted = false
      AND played.last_game > now() - make_interval(days => ${DAYS})
      AND NOT EXISTS (SELECT 1 FROM riot_puuid_map m WHERE m.puuid = ra.puuid)
    ORDER BY played.last_game DESC
  `);
  console.log(`[riotPuuidMapBackfill] ${rows.length} accounts to map`);

  const counts = { mapped: 0, skipped: 0 };
  for (const [i, account] of rows.entries()) {
    // eslint-disable-next-line no-await-in-loop
    if (i > 0) await sleep(PAUSE_MS);
    // eslint-disable-next-line no-await-in-loop
    const result = await riotPuuidMapService.mapIfFree(account);
    if (result === 'blocked') {
      console.log(`[riotPuuidMapBackfill] Riot call failed — stopped at ${i}/${rows.length}`);
      break;
    }
    counts[result] += 1;
    if ((i + 1) % 50 === 0) {
      console.log(`[riotPuuidMapBackfill] ${i + 1}/${rows.length}`, counts);
    }
  }
  console.log('[riotPuuidMapBackfill] done', counts);
};

try {
  if (!(await initializeDB())) throw new Error('database connection failed');
  await run();
  await closeDB();
  process.exit(0);
} catch (error) {
  console.error('[riotPuuidMapBackfill] failed', error);
  await closeDB().catch(() => undefined);
  process.exit(1);
}
