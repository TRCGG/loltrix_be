import { RiotLinkError } from '../types/riotLink.js';

const MINUTE_MS = 60 * 1000;

/** 1분 이동 창 호출 제한. 프로세스 메모리 기준이라 재시작하면 초기화된다. */
export class RiotCallLimiter {
  private readonly calls = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly message: string,
  ) {}

  consume(key: string, now = Date.now()): void {
    const recent = (this.calls.get(key) ?? []).filter((t) => now - t < MINUTE_MS);
    if (recent.length >= this.limit) {
      this.calls.set(key, recent);
      throw new RiotLinkError(this.message, 429);
    }
    recent.push(now);
    this.calls.set(key, recent);
    this.evictIdle(now);
  }

  private evictIdle(now: number): void {
    this.calls.forEach((times, key) => {
      if (times.every((t) => now - t >= MINUTE_MS)) this.calls.delete(key);
    });
  }
}
