import { and, asc, eq } from 'drizzle-orm';
import { db, DbOrTx } from '../database/connectionPool.js';
import { recruit, RecruitSchedule, recruitSchedule } from '../database/schema.js';
import { BusinessError } from '../types/error.js';
import {
  RecruitBanPick,
  RecruitDay,
  RecruitPositionMode,
  RecruitScheduleInput,
  RecruitScheduleUpdateInput,
  RecruitScheduleView,
  RecruitSeries,
} from '../types/recruit.js';
import { insertRecruitLogs, recruitService } from './recruit.service.js';
import { closeDateOf, dueOccurrence, isTierRangeValid, nextOccurrence } from './recruitRules.js';

const notFound = () =>
  new BusinessError('Recruit schedule not found', 404, {
    type: 'recruit-schedule-not-found',
    isLoggable: false,
  });

/**
 * @desc 정기 내전 서비스
 */
export class RecruitScheduleService {
  private async findSchedule(guildId: string, id: number, executor: DbOrTx, lock = false) {
    const query = executor
      .select()
      .from(recruitSchedule)
      .where(
        and(
          eq(recruitSchedule.id, id),
          eq(recruitSchedule.guildId, guildId),
          eq(recruitSchedule.isDeleted, false),
        ),
      );
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound();
    return row;
  }

  private async toViews(rows: RecruitSchedule[], now: Date, executor: DbOrTx = db) {
    if (rows.length === 0) return [];
    const profiles = await recruitService.loadProfiles(
      rows[0].guildId,
      rows.map((r) => r.createdBy),
      executor,
    );
    return rows.map((row): RecruitScheduleView => {
      const next = row.isActive ? nextOccurrence(row, now) : null;
      return {
        id: row.id,
        title: row.title,
        positionMode: row.positionMode as RecruitPositionMode,
        series: row.series as RecruitSeries,
        banPick: row.banPick as RecruitBanPick,
        customSize: row.customSize,
        days: row.days as RecruitDay[],
        startTime: row.startTime,
        condition: { minTier: row.minTier, maxTier: row.maxTier, minGames: row.minGames },
        prize:
          row.prizeGiver || row.prizeItem ? { giver: row.prizeGiver, item: row.prizeItem } : null,
        isActive: row.isActive,
        createdBy: {
          memberId: row.createdBy,
          displayName: profiles.get(row.createdBy)?.displayName ?? row.createdBy,
        },
        nextPostDate: next?.postDate ?? null,
        nextStartDate: next?.startDate ?? null,
      };
    });
  }

  /** 지금 올릴 차례인 회차가 있으면 올린다. 호출하는 쪽이 정기 내전 행을 잠근 상태여야 한다. */
  private async postIfDue(tx: DbOrTx, row: RecruitSchedule, now: Date) {
    if (!row.isActive || row.isDeleted) return row;
    const occurrence = dueOccurrence(row, now);
    if (!occurrence) return row;

    const [posted] = await tx
      .insert(recruit)
      .values({
        guildId: row.guildId,
        scheduleId: row.id,
        title: row.title,
        recruitType: 'CUSTOM',
        positionMode: row.positionMode,
        series: row.series,
        banPick: row.banPick,
        customSize: row.customSize,
        startMode: 'TIME',
        startDate: occurrence.startDate,
        closeDate: closeDateOf('TIME', occurrence.startDate, now),
        minTier: row.minTier,
        maxTier: row.maxTier,
        minGames: row.minGames,
        prizeGiver: row.prizeGiver,
        prizeItem: row.prizeItem,
        createdBy: row.createdBy,
        createDate: now,
      })
      .returning({ id: recruit.id });
    await insertRecruitLogs(tx, [
      {
        recruitId: posted.id,
        eventType: 'SCHEDULE_POST',
        detail: { scheduleId: row.id },
        createDate: now,
      },
    ]);
    const [updated] = await tx
      .update(recruitSchedule)
      .set({ lastPostDate: occurrence.dateKey })
      .where(eq(recruitSchedule.id, row.id))
      .returning();
    return updated;
  }

  /**
   * @desc 정기 내전 목록 조회 (다음 회차 글 올림·시작 시각 포함)
   */
  async list(guildId: string, now = new Date()) {
    const rows = await db
      .select()
      .from(recruitSchedule)
      .where(and(eq(recruitSchedule.guildId, guildId), eq(recruitSchedule.isDeleted, false)))
      .orderBy(asc(recruitSchedule.startTime), asc(recruitSchedule.id));
    return this.toViews(rows, now);
  }

  /**
   * @desc 정기 내전 생성. 이번 회차 글 올림 시각이 이미 지났으면 바로 올린다
   */
  async create(guildId: string, input: RecruitScheduleInput, memberId: string, now = new Date()) {
    if (!isTierRangeValid(input.minTier, input.maxTier)) {
      throw new BusinessError('minTier cannot be higher than maxTier', 400, {
        type: 'recruit-invalid-input',
        isLoggable: false,
      });
    }
    return db.transaction(async (tx) => {
      const [row] = await tx
        .insert(recruitSchedule)
        .values({
          guildId,
          title: input.title,
          positionMode: input.positionMode,
          series: input.series,
          banPick: input.banPick,
          customSize: input.customSize,
          days: input.days,
          startTime: input.startTime,
          minTier: input.minTier ?? null,
          maxTier: input.maxTier ?? null,
          minGames: input.minGames ?? 0,
          prizeGiver: input.prizeGiver ?? null,
          prizeItem: input.prizeItem ?? null,
          createdBy: memberId,
          createDate: now,
        })
        .returning();
      const posted = await this.postIfDue(tx, row, now);
      const [view] = await this.toViews([posted], now, tx);
      return view;
    });
  }

  /**
   * @desc 정기 내전 수정·끄기·켜기. 앞으로 올라올 글부터 바뀐다
   */
  async update(guildId: string, id: number, input: RecruitScheduleUpdateInput, now = new Date()) {
    return db.transaction(async (tx) => {
      const row = await this.findSchedule(guildId, id, tx, true);
      const minTier = input.minTier === undefined ? row.minTier : input.minTier;
      const maxTier = input.maxTier === undefined ? row.maxTier : input.maxTier;
      if (!isTierRangeValid(minTier, maxTier)) {
        throw new BusinessError('minTier cannot be higher than maxTier', 400, {
          type: 'recruit-invalid-input',
          isLoggable: false,
        });
      }
      const set: Partial<RecruitSchedule> = {};
      (Object.keys(input) as (keyof RecruitScheduleUpdateInput)[]).forEach((key) => {
        const value = input[key];
        if (value === undefined) return;
        (set as Record<string, unknown>)[key] = key === 'minGames' ? (value ?? 0) : value;
      });
      const [updated] =
        Object.keys(set).length > 0
          ? await tx
              .update(recruitSchedule)
              .set(set)
              .where(eq(recruitSchedule.id, row.id))
              .returning()
          : [row];
      const posted = await this.postIfDue(tx, updated, now);
      const [view] = await this.toViews([posted], now, tx);
      return view;
    });
  }

  /**
   * @desc 정기 내전 삭제. 이미 올라온 글은 남는다
   */
  async remove(guildId: string, id: number) {
    const row = await this.findSchedule(guildId, id, db);
    await db
      .update(recruitSchedule)
      .set({ isDeleted: true, isActive: false })
      .where(eq(recruitSchedule.id, row.id));
    return { id: row.id };
  }

  /**
   * @desc 올릴 차례인 회차를 모두 올린다. 잡에서 부른다.
   * 정기 내전마다 따로 처리해 하나가 실패해도 나머지는 올린다.
   */
  async postAllDue(now = new Date()) {
    const targets = await db
      .select({ id: recruitSchedule.id, guildId: recruitSchedule.guildId })
      .from(recruitSchedule)
      .where(and(eq(recruitSchedule.isActive, true), eq(recruitSchedule.isDeleted, false)));
    let posted = 0;
    let failed = 0;
    for (const target of targets) {
      try {
        const changed = await db.transaction(async (tx) => {
          const row = await this.findSchedule(target.guildId, target.id, tx, true);
          const after = await this.postIfDue(tx, row, now);
          return after.lastPostDate !== row.lastPostDate;
        });
        if (changed) posted += 1;
      } catch (error) {
        failed += 1;
        console.error(`[recruitSchedule] 정기 내전 ${target.id} 글 올리기 실패`, error);
      }
    }
    return { posted, failed };
  }
}

export const recruitScheduleService = new RecruitScheduleService();
