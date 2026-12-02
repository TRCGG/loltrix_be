import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { DonationRequestError } from '../types/donation.js';

type Call = { op: string; args: Record<string, unknown[]> };

let queue: unknown[] = [];
let calls: Call[] = [];

const CHAIN_METHODS = [
  'from',
  'leftJoin',
  'where',
  'orderBy',
  'limit',
  'values',
  'set',
  'returning',
];

const start = (op: string) => (first?: unknown) => {
  const args: Record<string, unknown[]> = { [op]: [first] };
  calls.push({ op, args });
  const builder: Record<string, unknown> = {};
  CHAIN_METHODS.forEach((m) => {
    builder[m] = (...received: unknown[]) => {
      args[m] = received;
      return builder;
    };
  });
  builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(queue.length > 0 ? queue.shift() : []).then(resolve, reject);
  return builder;
};

const execute = jest.fn<(query: SQL) => Promise<{ rows: unknown[] }>>();

jest.unstable_mockModule('../database/connectionPool.js', () => ({
  db: { select: start('select'), insert: start('insert'), update: start('update'), execute },
}));

const notifyDonation = jest.fn<(row: unknown) => Promise<void>>();
jest.unstable_mockModule('../services/botNotify.service.js', () => ({
  botNotifyService: { notifyDonation },
}));

const { DonationService, currentKstMonth, kstMonthRange } = await import(
  '../services/donation.service.js'
);

const service = new DonationService();
const dialect = new PgDialect();
const render = (chunk: unknown) => dialect.sqlToQuery(sql`${chunk as SQL}`);

beforeEach(() => {
  queue = [];
  calls = [];
  execute.mockReset().mockResolvedValue({ rows: [] });
  notifyDonation.mockReset().mockResolvedValue();
});

describe('KST 월 경계', () => {
  test('월 범위는 KST 1일 0시부터 다음 달 1일 0시 전까지', () => {
    expect(kstMonthRange('2026-12')).toEqual({
      from: new Date('2026-11-30T15:00:00.000Z'),
      to: new Date('2026-12-31T15:00:00.000Z'),
    });
  });

  test('UTC로는 전달 말일이어도 KST로 넘어갔으면 이번 달', () => {
    expect(currentKstMonth(new Date('2026-11-30T15:00:00.000Z'))).toBe('2026-12');
    expect(currentKstMonth(new Date('2026-11-30T14:59:59.999Z'))).toBe('2026-11');
  });
});

describe('후원 등록', () => {
  const input = { amount: 5000, depositorName: '홍길동', isAnonymous: false, displayName: '요정' };

  test('pending으로 저장하고 봇에 알린다', async () => {
    const row = { id: 1, amount: 5000, status: 'pending', createDate: new Date() };
    queue = [[{ pending: 0 }], [row]];

    const result = await service.create({ ...input, message: '' }, 'user-1');

    expect(calls[1].args.values[0]).toEqual({
      discordMemberId: 'user-1',
      amount: 5000,
      message: null,
      depositorName: '홍길동',
      displayName: '요정',
      isAnonymous: false,
    });
    expect(notifyDonation).toHaveBeenCalledWith(row);
    expect(result).toEqual({ id: 1, amount: 5000, status: 'pending', createDate: row.createDate });
  });

  test('익명이면 displayName을 보내도 저장하지 않는다', async () => {
    queue = [[{ pending: 0 }], [{ id: 1 }]];

    await service.create({ ...input, isAnonymous: true }, 'user-1');

    expect(calls[1].args.values[0]).toMatchObject({ isAnonymous: true, displayName: null });
  });

  test('승인 대기가 3건이면 저장도 알림도 하지 않고 429', async () => {
    queue = [[{ pending: 3 }]];

    await expect(service.create(input, 'user-1')).rejects.toMatchObject({ status: 429 });

    expect(calls.map((c) => c.op)).toEqual(['select']);
    expect(notifyDonation).not.toHaveBeenCalled();
  });

  test('봇 알림이 끝나기를 기다리지 않는다', async () => {
    queue = [[{ pending: 0 }], [{ id: 1 }]];
    notifyDonation.mockReturnValue(new Promise(() => {}));

    await expect(service.create(input, 'user-1')).resolves.toMatchObject({ id: 1 });
  });
});

describe('승인·거절', () => {
  test('pending 조건을 UPDATE에 걸고 처리자·처리 시각을 남긴다', async () => {
    queue = [[{ id: 3, status: 'confirmed' }]];

    const result = await service.decide(3, 'confirmed', 'admin-1');

    expect(result).toEqual({ id: 3, status: 'confirmed' });
    const [update] = calls;
    const where = render(update.args.where[0]);
    expect(where.sql).toContain('"donation"."status" = $');
    expect(where.params).toEqual([3, 'pending']);
    expect(update.args.set[0]).toMatchObject({ status: 'confirmed', processedBy: 'admin-1' });
  });

  test('이미 처리된 건은 현재 상태를 담아 409', async () => {
    queue = [[], [{ status: 'rejected' }]];

    const error = await service.decide(3, 'confirmed', 'admin-1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DonationRequestError);
    expect(error).toMatchObject({ status: 409, message: 'Donation already rejected' });
  });

  test('없는 건은 null', async () => {
    queue = [[], []];

    await expect(service.decide(9, 'rejected', 'admin-1')).resolves.toBeNull();
  });
});

describe('조회', () => {
  test('랭킹은 승인된 후원만, KST 월 범위로, 익명은 건별로 집계한다', async () => {
    await service.ranking('2026-12', 10);

    const { sql: text, params } = render(execute.mock.calls[0][0]);
    expect(text).toContain("status = 'confirmed'");
    expect(text).toContain('WHERE NOT is_anonymous GROUP BY discord_member_id');
    expect(text).toContain('FROM confirmed WHERE is_anonymous');
    expect(text).toContain('ORDER BY total_amount DESC, first_date ASC, first_id ASC');
    expect(text).not.toContain('depositor_name');
    expect(params).toEqual(['2026-11-30T15:00:00.000Z', '2026-12-31T15:00:00.000Z', 10]);
  });

  test('최근 리스트는 승인된 후원만, 입금자명 없이 최신순', async () => {
    await service.recent(5);

    const [list] = calls;
    expect(list.args.select[0]).not.toHaveProperty('depositorName');
    const where = render(list.args.where[0]);
    expect(where.params).toEqual(['confirmed']);
    expect(where.sql).not.toContain('INTERVAL');
    expect(list.args.limit).toEqual([5]);
  });

  test('recent30이면 최근 30일 후원만', async () => {
    await service.recent(5, 'recent30');

    const where = render(calls[0].args.where[0]);
    expect(where.sql).toContain(`"donation"."create_date" >= NOW() - INTERVAL '30 days'`);
    expect(where.params).toEqual(['confirmed']);
  });

  test('처리된 건의 관리 목록은 최근 순', async () => {
    await service.listForAdmin('confirmed', 10);

    expect(calls[0].args.orderBy.map((o) => render(o).sql)).toEqual([
      '"donation"."create_date" desc',
      '"donation"."id" desc',
    ]);
  });

  test('대기 건의 관리 목록은 오래된 순이고 입금자명·디스코드 표시명을 싣는다', async () => {
    await service.listForAdmin('pending', 10);

    const [list] = calls;
    expect(list.args.select[0]).toHaveProperty('depositorName');
    expect(list.args.select[0]).toHaveProperty('memberName');
    expect(list.args.orderBy.map((o) => render(o).sql)).toEqual([
      '"donation"."create_date" asc',
      '"donation"."id" asc',
    ]);
  });
});
