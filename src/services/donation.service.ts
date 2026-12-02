import { and, asc, count, desc, eq, sql } from 'drizzle-orm';
import { db } from '../database/connectionPool.js';
import { discordMember, donation } from '../database/schema.js';
import { botNotifyService } from './botNotify.service.js';
import {
  AdminDonationItem,
  DONATION_PENDING_LIMIT,
  DonationCreateInput,
  DonationCreateResult,
  DonationDecision,
  DonationRankingItem,
  DonationRecord,
  DonationRequestError,
  DonationRecentItem,
  DonationRecentPreset,
  DonationStatus,
} from '../types/donation.js';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 현재 KST 기준 'YYYY-MM'. */
export const currentKstMonth = (now = new Date()): string =>
  new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 7);

/** 'YYYY-MM'(KST)의 [시작, 끝) UTC 시각. */
export const kstMonthRange = (month: string): { from: Date; to: Date } => {
  const [year, mon] = month.split('-').map(Number);
  return {
    from: new Date(Date.UTC(year, mon - 1, 1) - KST_OFFSET_MS),
    to: new Date(Date.UTC(year, mon, 1) - KST_OFFSET_MS),
  };
};

const adminColumns = {
  id: donation.id,
  discordMemberId: donation.discordMemberId,
  amount: donation.amount,
  message: donation.message,
  depositorName: donation.depositorName,
  displayName: donation.displayName,
  isAnonymous: donation.isAnonymous,
  status: donation.status,
  processedBy: donation.processedBy,
  processedDate: donation.processedDate,
  createDate: donation.createDate,
};

const adminFields = { ...adminColumns, memberName: discordMember.displayName };

export class DonationService {
  public async create(
    input: DonationCreateInput,
    discordMemberId: string,
  ): Promise<DonationCreateResult> {
    const [{ pending }] = await db
      .select({ pending: count() })
      .from(donation)
      .where(and(eq(donation.discordMemberId, discordMemberId), eq(donation.status, 'pending')));
    if (pending >= DONATION_PENDING_LIMIT) {
      throw new DonationRequestError('Too many pending donations', 429);
    }

    const [row] = await db
      .insert(donation)
      .values({
        discordMemberId,
        amount: input.amount,
        message: input.message || null,
        depositorName: input.depositorName,
        displayName: input.isAnonymous ? null : (input.displayName ?? null),
        isAnonymous: input.isAnonymous,
      })
      .returning(adminColumns);

    // 응답을 봇 상태에 묶지 않는다. 알림이 빠져도 관리자는 봇의 대기 목록 명령으로 찾는다.
    botNotifyService.notifyDonation(row);

    return {
      id: row.id,
      amount: row.amount,
      status: row.status as DonationStatus,
      createDate: row.createDate,
    };
  }

  /**
   * 공개 후원은 사용자별로 합산하고 이름은 그 달 가장 최근 것을 쓴다.
   * 익명 후원은 합산하면 금액으로 누구인지 추측되므로 건별로 따로 올린다.
   */
  public async ranking(month: string, limit: number): Promise<DonationRankingItem[]> {
    const { from, to } = kstMonthRange(month);
    const result = await db.execute<DonationRankingItem & Record<string, unknown>>(sql`
      WITH confirmed AS (
        SELECT * FROM ${donation}
        WHERE status = 'confirmed' AND create_date >= ${from.toISOString()}::timestamptz
          AND create_date < ${to.toISOString()}::timestamptz
      ), entries AS (
        SELECT (array_agg(display_name ORDER BY create_date DESC, id DESC))[1] AS display_name,
          false AS is_anonymous, SUM(amount)::float8 AS total_amount,
          COUNT(*)::integer AS donation_count, MIN(create_date) AS first_date, MIN(id) AS first_id
        FROM confirmed WHERE NOT is_anonymous GROUP BY discord_member_id
        UNION ALL
        SELECT NULL, true, amount::float8, 1, create_date, id
        FROM confirmed WHERE is_anonymous
      )
      SELECT RANK() OVER (ORDER BY total_amount DESC)::integer AS "rank",
        display_name AS "displayName", is_anonymous AS "isAnonymous",
        total_amount AS "totalAmount", donation_count AS "donationCount"
      FROM entries
      ORDER BY total_amount DESC, first_date ASC, first_id ASC
      LIMIT ${limit}
    `);
    return result.rows;
  }

  public async recent(
    limit: number,
    datePreset?: DonationRecentPreset,
  ): Promise<DonationRecentItem[]> {
    return db
      .select({
        id: donation.id,
        displayName: donation.displayName,
        isAnonymous: donation.isAnonymous,
        amount: donation.amount,
        message: donation.message,
        createDate: donation.createDate,
      })
      .from(donation)
      .where(
        and(
          eq(donation.status, 'confirmed'),
          datePreset === 'recent30'
            ? sql`${donation.createDate} >= NOW() - INTERVAL '30 days'`
            : undefined,
        ),
      )
      .orderBy(desc(donation.createDate), desc(donation.id))
      .limit(limit);
  }

  /** 대기 건은 처리할 순서(오래된 순), 처리된 건은 최근 순. */
  public async listForAdmin(status: DonationStatus, limit: number): Promise<AdminDonationItem[]> {
    const order = status === 'pending' ? asc : desc;
    return db
      .select(adminFields)
      .from(donation)
      .leftJoin(discordMember, eq(discordMember.id, donation.discordMemberId))
      .where(eq(donation.status, status))
      .orderBy(order(donation.createDate), order(donation.id))
      .limit(limit);
  }

  /** 없으면 null. pending이 아니면 409 DonationRequestError. */
  public async decide(
    id: number,
    decision: DonationDecision,
    actorId: string,
  ): Promise<DonationRecord | null> {
    // pending 조건을 UPDATE에 걸어야 동시에 눌린 승인·거절 중 하나만 반영된다.
    const [row] = await db
      .update(donation)
      .set({ status: decision, processedBy: actorId, processedDate: sql`NOW()` })
      .where(and(eq(donation.id, id), eq(donation.status, 'pending')))
      .returning(adminColumns);
    if (row) return row;

    const [existing] = await db
      .select({ status: donation.status })
      .from(donation)
      .where(eq(donation.id, id));
    if (!existing) return null;
    // 봇이 이 문구 끝의 상태로 '이미 승인됨/거절됨' 안내를 고른다.
    throw new DonationRequestError(`Donation already ${existing.status}`, 409);
  }
}

export const donationService = new DonationService();
