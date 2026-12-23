import { validate } from 'node-cron';
import { systemConfigService } from '../services/systemConfig.service.js';

/**
 * 잡 주기를 system_config에서 읽는다. 스케줄을 만들 때 한 번만 읽으므로 값을 바꾸면 서버를 재시작해야 반영된다.
 * 행이 없거나 값이 잘못됐거나 DB를 못 읽으면 기본값으로 돌아 잡 자체가 멈추지는 않는다.
 */
export async function readCronConfig(
  key: string,
  fallback: string,
  label: string,
): Promise<string> {
  let value: string | undefined;
  try {
    value = (await systemConfigService.getConfig(key))?.trim();
  } catch (error) {
    console.error(`[${label}] ${key} 조회 실패 — 기본값 '${fallback}' 사용.`, error);
    return fallback;
  }
  if (value && validate(value)) return value;
  if (value) console.warn(`[${label}] 잘못된 ${key}='${value}' — 기본값 '${fallback}' 사용.`);
  return fallback;
}
