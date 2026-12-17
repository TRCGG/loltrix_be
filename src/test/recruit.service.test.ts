import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { getTableName, SQL } from 'drizzle-orm';
import { PgDialect, PgTable } from 'drizzle-orm/pg-core';
import { RecruitDetail } from '../types/recruit.js';

/** 테이블 이름별 조회 결과. 같은 테이블을 여러 번 읽으면 앞에서부터 쓰고 마지막 것은 계속 쓴다. */
let rows: Record<string, unknown[][]> = {};
let written: { kind: string; table: string; value: unknown }[] = [];
let executed: SQL[] = [];
let candidates: unknown[] = [];

const read = (table: string) => {
  const results = rows[table] ?? [[]];
  return results.length > 1 ? (results.shift() as unknown[]) : results[0];
};
const builder = (kind: string, name = '') => {
  let table = name;
  let value: Record<string, unknown> = {};
  const self: Record<string, unknown> = {};
  ['where', 'orderBy', 'innerJoin', 'leftJoin', 'for', 'limit', 'returning'].forEach((method) => {
    self[method] = () => self;
  });
  self.from = (t: PgTable) => {
    table = getTableName(t);
    return self;
  };
  self.set = (v: Record<string, unknown>) => {
    value = v;
    written.push({ kind, table, value });
    return self;
  };
  self.values = self.set;
  self.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(
      kind === 'update' ? [{ ...(rows[table]?.[0][0] as object), ...value }] : read(table),
    ).then(resolve);
  return self;
};
const db: Record<string, unknown> = {
  select: () => builder('select'),
  update: (t: PgTable) => builder('update', getTableName(t)),
  insert: (t: PgTable) => builder('insert', getTableName(t)),
  execute: async (query: SQL) => {
    executed.push(query);
    return { rows: candidates };
  },
  transaction: async (run: (tx: unknown) => unknown) => run(db),
};
jest.unstable_mockModule('../database/connectionPool.js', () => ({ db }));

const { configChanges, recruitService, resolveConfig, timeNotice } = await import(
  '../services/recruit.service.js'
);

beforeEach(() => {
  rows = {};
  written = [];
  executed = [];
  candidates = [];
});

const base = { title: '내전', recruitType: 'CUSTOM' as const, startMode: 'MOBASI' as const };
const custom = {
  ...base,
  positionMode: 'LANE' as const,
  series: 'BO3' as const,
  banPick: 'NORMAL' as const,
};

describe('resolveConfig', () => {
  test('내전은 포지션 방식·판수·밴픽이 필수다', () => {
    expect(() => resolveConfig(base, base)).toThrow('positionMode is required');
    expect(resolveConfig(custom, custom)).toMatchObject({ positionMode: 'LANE', aramSize: null });
  });

  test('내전 인원은 생략하면 10명이고, 내전이 아니면 받지 않는다', () => {
    expect(resolveConfig(custom, custom).customSize).toBe(10);
    expect(resolveConfig({ ...custom, customSize: 40 }, { customSize: 40 }).customSize).toBe(40);
    const flex = { ...base, recruitType: 'FLEX' as const };
    expect(resolveConfig({ ...flex, customSize: 20 }, flex).customSize).toBeNull();
    expect(() => resolveConfig(flex, { ...flex, customSize: 20 })).toThrow(
      'customSize is not allowed',
    );
  });

  test('종류에 안 맞는 필드를 직접 보내면 400', () => {
    const flex = { ...base, recruitType: 'FLEX' as const, positionMode: 'LANE' as const };
    expect(() => resolveConfig(flex, flex)).toThrow('positionMode is not allowed');
  });

  test('수정으로 종류를 바꾸면 예전 종류의 필드는 보내지 않아도 비운다', () => {
    const merged = { ...custom, recruitType: 'ARAM' as const, aramSize: 10 };
    expect(resolveConfig(merged, { recruitType: 'ARAM', aramSize: 10 })).toMatchObject({
      recruitType: 'ARAM',
      positionMode: null,
      series: null,
      banPick: null,
      aramSize: 10,
    });
  });

  test('모바시로 바꾸면 시작 시각을 비우고, 시각 모집은 시작 시각이 필수다', () => {
    const start = new Date('2026-12-05T12:00:00.000Z');
    expect(
      resolveConfig({ ...custom, startDate: start }, { startMode: 'MOBASI' }).startDate,
    ).toBeNull();
    expect(() => resolveConfig({ ...custom, startMode: 'TIME' }, {})).toThrow(
      'startDate is required',
    );
  });

  test('종료 시각은 모바시만 받고, 시간 정하기로 바꾸면 비운다', () => {
    const start = new Date('2026-12-05T12:00:00.000Z');
    const end = new Date('2026-12-05T15:00:00.000Z');
    const timed = { ...custom, startMode: 'TIME' as const, startDate: start, closeDate: end };
    expect(resolveConfig({ ...custom, closeDate: end }, { closeDate: end }).closeDate).toBe(end);
    expect(() => resolveConfig(timed, { closeDate: end })).toThrow(
      'closeDate is not allowed for TIME',
    );
    expect(resolveConfig(timed, { startMode: 'TIME', startDate: start }).closeDate).toBeNull();
  });

  test('최소 티어가 최대 티어보다 높으면 400', () => {
    const c = { ...custom, minTier: 'DIAMOND', maxTier: 'GOLD' };
    expect(() => resolveConfig(c, c)).toThrow('minTier cannot be higher');
  });
});

describe('configChanges', () => {
  test('바뀐 필드만 전후 값으로 남기고, 시각은 ISO 문자열로 남긴다', () => {
    const before = resolveConfig(
      { ...custom, startMode: 'TIME', startDate: new Date('2026-12-05T12:00:00.000Z') },
      {},
    );
    const after = {
      ...before,
      title: '바뀐 제목',
      startDate: new Date('2026-12-05T13:00:00.000Z'),
    };
    expect(configChanges(before, after)).toEqual({
      title: { from: '내전', to: '바뀐 제목' },
      startDate: { from: '2026-12-05T12:00:00.000Z', to: '2026-12-05T13:00:00.000Z' },
    });
    expect(configChanges(before, { ...before })).toEqual({});
  });
});

describe('확정과 풀림', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const confirmDate = new Date('2026-12-18T11:00:00Z');
  const row = {
    id: 1,
    guildId: 'g1',
    title: '내전',
    recruitType: 'CUSTOM',
    positionMode: 'FREE',
    customSize: 20,
    startMode: 'MOBASI',
    startDate: null,
    closeDate: new Date('2026-12-18T18:00:00Z'),
    confirmDate: null,
    endMatchId: null,
    minGames: 0,
    waitOpen: false,
    entrySeq: 30,
    createdBy: 'owner',
  };
  const entriesOf = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      recruitId: 1,
      memberId: `u${i + 1}`,
      lane: null,
      teamNo: i < 20 ? Math.floor(i / 10) + 1 : null,
      seq: i + 1,
      applyDate: now,
      cancelDate: null as Date | null,
      cancelReason: null,
      cancelledBy: null,
    }));
  const loggedTypes = () =>
    written
      .filter((w) => w.table === 'recruit_log')
      .flatMap((w) => (w.value as { eventType: string }[]).map((l) => l.eventType));
  const actor = (memberId: string) => ({ memberId, isManager: false });

  const applyAs = async (count: number) => {
    rows = {
      recruit: [[row]],
      riot_link: [[{ soloTier: null, playerCode: null }], []],
      recruit_entry: [entriesOf(count - 1), entriesOf(count)],
    };
    return recruitService.apply('g1', 1, undefined, actor(`u${count}`), now);
  };
  const cancelFrom = async (count: number, memberId: string, confirmed: Date | null) => {
    const entries = entriesOf(count);
    rows = {
      recruit: [[{ ...row, confirmDate: confirmed, waitOpen: true }]],
      recruit_entry: [entries, entries.filter((e) => e.memberId !== memberId)],
    };
    return recruitService.cancel('g1', 1, { reason: '사정' }, actor(memberId), now);
  };

  test('20명 모집은 20번째 신청에서 확정된다', async () => {
    expect(await applyAs(10)).toMatchObject({ status: 'OPEN', confirmDate: null, wait: null });
    expect(loggedTypes()).toEqual(['APPLY']);
    written = [];
    expect(await applyAs(20)).toMatchObject({
      status: 'CONFIRMED',
      confirmDate: now,
      wait: { entries: [] },
    });
    expect(loggedTypes()).toEqual(['APPLY', 'CONFIRM']);
  });

  test('확정 뒤 대기로 들어온 신청은 확정 시각을 바꾸지 않는다', async () => {
    await applyAs(21);
    expect(loggedTypes()).toEqual(['APPLY']);
  });

  test('올라올 대기자가 없으면 2팀에서 빠져도 확정이 풀린다', async () => {
    expect(await cancelFrom(20, 'u20', confirmDate)).toMatchObject({
      status: 'OPEN',
      confirmDate: null,
    });
    expect(written).toContainEqual({
      kind: 'update',
      table: 'recruit',
      value: { confirmDate: null },
    });
    expect(loggedTypes()).toEqual(['CANCEL', 'REOPEN']);
  });

  test('대기자가 올라오면 확정이 유지된다', async () => {
    expect((await cancelFrom(21, 'u5', confirmDate)).status).toBe('CONFIRMED');
    expect(loggedTypes()).toEqual(['CANCEL', 'PROMOTE']);
  });

  test('확정 전이거나 대기에서 빠지면 REOPEN을 남기지 않는다', async () => {
    await cancelFrom(12, 'u3', null);
    await cancelFrom(21, 'u21', confirmDate);
    expect(loggedTypes()).toEqual(['CANCEL', 'CANCEL']);
  });
});

describe('endByReplays', () => {
  test('확정 여부와 팀을 가리지 않고, 리플보다 먼저 신청한 사람만 센다', async () => {
    await recruitService.endByReplays(new Date('2026-12-18T12:00:00Z'));
    const { sql } = new PgDialect().sqlToQuery(executed[0]);
    expect(sql).not.toContain('AND r.confirm_date');
    expect(sql).toContain('GROUP BY r.id, cm.id, cm.create_date\n');
    expect(sql).toContain('e.team_no IS NOT NULL');
    expect(sql).toContain('cm.create_date >= e.apply_date');
    expect(sql).toContain('COALESCE(r.start_date, s.switch_date, r.create_date)');
    expect(sql).toContain('c.member_count DESC, c.is_confirmed DESC, c.start_date DESC');
  });

  const matchDate = new Date('2026-12-18T11:00:00Z');
  const candidate = (recruitId: number, matchId: string) => ({
    recruit_id: recruitId,
    match_id: matchId,
    match_date: matchDate,
  });
  const openRow = (id: number) => [
    { id, endMatchId: null, closeDate: new Date('2026-12-18T18:00:00Z') },
  ];
  const ends = () =>
    written
      .filter((w) => w.table === 'recruit_log')
      .flatMap((w) => w.value as { recruitId: number; detail: { customMatchId: string } }[])
      .map((l) => [l.recruitId, l.detail.customMatchId]);

  test('한 경기는 앞에 온 모집 하나만, 한 모집은 첫 경기로만 종료한다', async () => {
    candidates = [candidate(2, 'm1'), candidate(1, 'm1'), candidate(2, 'm2'), candidate(3, 'm2')];
    rows = { recruit: [openRow(2), openRow(3)] };
    expect(await recruitService.endByReplays()).toEqual({ ended: 2, failed: 0 });
    expect(ends()).toEqual([
      [2, 'm1'],
      [3, 'm2'],
    ]);
  });

  test('이미 마감된 모집은 건너뛰고 그 경기를 다음 후보가 쓴다', async () => {
    candidates = [candidate(2, 'm1'), candidate(1, 'm1')];
    rows = { recruit: [[{ ...openRow(2)[0], closeDate: matchDate }], openRow(1)] };
    expect(await recruitService.endByReplays()).toEqual({ ended: 1, failed: 0 });
    expect(ends()).toEqual([[1, 'm1']]);
  });

  test('종료에 실패하면 그 경기를 다른 모집에 넘기지 않는다', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const transaction = db.transaction;
    db.transaction = async () => {
      throw new Error('db');
    };
    candidates = [candidate(2, 'm1'), candidate(1, 'm1')];
    expect(await recruitService.endByReplays()).toEqual({ ended: 0, failed: 1 });
    db.transaction = transaction;
    error.mockRestore();
  });
});

describe('timeNotice', () => {
  const from = new Date('2026-12-18T11:00:00Z');
  const entry = (memberId: string, isMe = false) => ({ memberId, isMe, timeConflicts: [] });
  const detail = (overrides: object) =>
    ({
      id: 31,
      title: '내전',
      startDate: new Date('2026-12-18T12:00:00Z'),
      teams: [{ teamNo: 1, isFull: false, entries: [entry('1'), entry('2', true)] }],
      wait: { entries: [entry('3')] },
      ...overrides,
    }) as unknown as RecruitDetail;

  test('팀과 대기 모두에게 알리고, 바꾼 사람은 뺀다', () => {
    const notice = timeNotice('g1', from, detail({}));
    expect(notice).toMatchObject({ guildId: 'g1', recruitId: 31, title: '내전', from });
    expect(notice?.members.map((m) => m.discordMemberId)).toEqual(['1', '3']);
  });

  test('알릴 사람이 없으면 보내지 않는다', () => {
    expect(timeNotice('g1', from, detail({ teams: [], wait: null }))).toBeNull();
  });
});
