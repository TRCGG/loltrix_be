import { schedule, type ScheduledTask } from 'node-cron';
import { recruitService } from '../services/recruit.service.js';
import { recruitScheduleService } from '../services/recruitSchedule.service.js';

// 올릴 회차는 실행 시각이 아니라 지금 시각으로 계산하고 이미 올린 회차는 건너뛴다.
// 그래서 12시 정각 한 번이 아니라 자주 돌려, 12시에 서버가 꺼져 있었거나 DB가 실패해도 다음 실행에서 채운다.
// 12시대에 시작하는 회차는 12시에 올리므로 간격이 길면 시작 전에 못 채운다.
const CRON = '*/10 * * * *';
const TIMEZONE = 'Asia/Seoul';

let task: ScheduledTask | null = null;

const run = async () => {
  try {
    const { posted, failed } = await recruitScheduleService.postAllDue();
    if (posted > 0 || failed > 0) {
      console.log(`[recruitSchedule] 정기 내전 글 ${posted}건 올림, 실패 ${failed}건`);
    }
  } catch (error) {
    console.error('[recruitSchedule] 실행 실패', error);
  }
  // 리플 저장 경로는 건드리지 않기로 해서 리플로 하는 종료·대진 결과는 여기서 확인한다. 그래서 최대 10분 늦게 반영된다.
  try {
    const { ended, failed } = await recruitService.endByReplays();
    if (ended > 0 || failed > 0) {
      console.log(`[recruitSchedule] 리플로 모집 ${ended}건 종료, 실패 ${failed}건`);
    }
  } catch (error) {
    console.error('[recruitSchedule] 리플 종료 확인 실패', error);
  }
  try {
    const { decided, failed } = await recruitService.advanceBrackets();
    if (decided > 0 || failed > 0) {
      console.log(`[recruitSchedule] 리플로 대진 결과 ${decided}건 반영, 실패 ${failed}건`);
    }
  } catch (error) {
    console.error('[recruitSchedule] 대진 결과 확인 실패', error);
  }
};

export function startRecruitSchedule(): void {
  if (task) return;
  task = schedule(CRON, run, { name: 'recruit-schedule', timezone: TIMEZONE, noOverlap: true });
  run();
  console.log(`[recruitSchedule] 스케줄러 기동 (cron='${CRON}', ${TIMEZONE}).`);
}
