import { tournamentService } from './tournament.service.js';
import { DonationRecord } from '../types/donation.js';
import { RecruitTimeNotice } from '../types/recruit.js';
import { RiotLinkNotice } from '../types/riotLink.js';

/**
 * @desc 봇에게 무언가를 게시하라고 지시하는 fire-and-forget 통지.
 *
 * ⚠️ 불변식: 이 서비스는 **절대 throw하지 않는다**. 어떤 실패도 로그만 남기고 흡수한다.
 * 통지가 콜백 응답(200 ack)이나 폴링 루프, 후원 등록을 깨면 안 되기 때문 — 호출부가 await하든 안 하든 예외가 전파되지 않는다.
 *
 * 통신: POST {BOT_CALLBACK_URL}{path}
 *  - 헤더 x-discord-bot: DISCORD_BOT_SECRET (봇→백엔드와 동일 시크릿 역방향 재사용)
 */
const DEFAULT_BOT_CALLBACK_URL = 'http://127.0.0.1:19902';
const NOTIFY_TIMEOUT_MS = 5000;

export class BotNotifyService {
  private get callbackBaseUrl(): string {
    return process.env.BOT_CALLBACK_URL || DEFAULT_BOT_CALLBACK_URL;
  }

  private async send(path: string, body: unknown): Promise<void> {
    const secret = process.env.DISCORD_BOT_SECRET;
    if (!secret) {
      console.warn(`[botNotify] DISCORD_BOT_SECRET 미설정 — 봇 통지(${path})를 생략합니다.`);
      return;
    }

    const url = `${this.callbackBaseUrl}${path}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), NOTIFY_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-discord-bot': secret,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        console.warn(`[botNotify] 봇 통지 실패 status=${response.status} url=${url}`);
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * @desc guild의 다음 PENDING 코드를 조회해 봇의 /post-next-code로 게시 지시한다.
   * 다음 코드가 없으면 아무것도 하지 않는다.
   * @param guildId 길드 id
   * @param channelId 게시 대상 채널 id (방금 적재된 코드의 metadata에서 추출)
   */
  public async notifyNextCode(guildId: string, channelId: string): Promise<void> {
    try {
      const next = await tournamentService.getNextCode(guildId);
      if (!next) return; // 남은 코드 없음 — 통지 불필요.
      await this.send('/post-next-code', { channelId, code: next.code });
    } catch (error) {
      // fire-and-forget: 어떤 실패(네트워크·타임아웃·봇 다운 등)도 상위로 전파하지 않는다.
      console.error('[botNotify] 다음 코드 통지 중 오류(무시):', error);
    }
  }

  /**
   * @desc 새 후원을 봇의 /post-donation으로 보내 관리 채널에 승인 버튼 메시지를 올리게 한다.
   * 게시 채널은 봇 설정이 정한다.
   */
  public async notifyDonation(donation: DonationRecord): Promise<void> {
    try {
      await this.send('/post-donation', donation);
    } catch (error) {
      console.error('[botNotify] 후원 통지 중 오류(무시):', error);
    }
  }

  /** 롤 계정 연동 결과를 봇의 /post-riot-link로 보내 본인에게 DM을 보내게 한다. */
  public async notifyRiotLink(
    result: 'verified' | 'expired',
    notice: RiotLinkNotice,
  ): Promise<void> {
    try {
      await this.send('/post-riot-link', { result, ...notice });
    } catch (error) {
      console.error('[botNotify] 롤 계정 연동 통지 중 오류(무시):', error);
    }
  }

  /** 모집 시작 시각 변경을 봇의 /post-recruit-time으로 보내 신청자들에게 DM을 보내게 한다. */
  public async notifyRecruitTime(notice: RecruitTimeNotice): Promise<void> {
    try {
      await this.send('/post-recruit-time', notice);
    } catch (error) {
      console.error('[botNotify] 모집 시간 변경 통지 중 오류(무시):', error);
    }
  }
}

export const botNotifyService = new BotNotifyService();
