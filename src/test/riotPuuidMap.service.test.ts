import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { SystemError } from '../types/error.js';

type Call = { op: string; inTx: boolean; args: Record<string, unknown[]> };

let queue: unknown[] = [];
let calls: Call[] = [];

const start = (op: string, inTx: boolean) => (first?: unknown) => {
  const args: Record<string, unknown[]> = { [op]: [first] };
  calls.push({ op, inTx, args });
  const builder: Record<string, unknown> = {};
  ['from', 'where', 'values', 'onConflictDoUpdate', 'onConflictDoNothing', 'returning'].forEach(
    (m) => {
      builder[m] = (...received: unknown[]) => {
        args[m] = received;
        return builder;
      };
    },
  );
  builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    const next = queue.length > 0 ? queue.shift() : [];
    return (next instanceof Error ? Promise.reject(next) : Promise.resolve(next)).then(
      resolve,
      reject,
    );
  };
  return builder;
};

const builders = (inTx: boolean) => ({
  select: start('select', inTx),
  insert: start('insert', inTx),
  delete: start('delete', inTx),
});

jest.unstable_mockModule('../database/connectionPool.js', () => ({
  db: {
    ...builders(false),
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(builders(true)),
  },
}));

const getAccountByRiotId =
  jest.fn<(name: string, tag: string, caller: string, options: unknown) => Promise<unknown>>();
const riotErrors = await import('../clients/riot/errors.js');
jest.unstable_mockModule('../clients/riot/index.js', () => ({
  ...riotErrors,
  getAccountByRiotId,
}));

const { RiotPuuidMapService } = await import('../services/riotPuuidMap.service.js');

const dialect = new PgDialect();
const render = (chunk: unknown) => dialect.sqlToQuery(sql`${chunk as SQL}`);

const riotError = (code: string) => new SystemError(code, 502, { code });
const uniqueViolation = () => Object.assign(new Error('dup'), { cause: { code: '23505' } });
const player = (puuid: string) => ({ puuid, riotName: `name-${puuid}`, riotTag: 'KR1' });
const apiPuuidOf = (name: string) => `api-${name.replace('name-', '')}`;
const writes = () => calls.filter((c) => c.inTx);

let service: InstanceType<typeof RiotPuuidMapService>;

beforeEach(() => {
  queue = [];
  calls = [];
  getAccountByRiotId
    .mockReset()
    .mockImplementation(async (name) => ({ puuid: apiPuuidOf(name), gameName: name }));
  service = new RiotPuuidMapService();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('리플 저장 뒤 매핑', () => {
  test('매핑이 없는 참가자만 리플 속 라이엇 ID로 조회하고, 같은 api_puuid를 가진 옛 매핑을 지운 뒤 넣는다', async () => {
    queue = [[{ puuid: 'p1', apiPuuid: 'api-p1' }]];

    await service.mapReplayParticipants([player('p1'), player('p2')], new Set());

    expect(getAccountByRiotId).toHaveBeenCalledTimes(1);
    expect(getAccountByRiotId).toHaveBeenCalledWith('name-p2', 'KR1', 'replay.puuidMap', {
      maxRateLimitRetry: 0,
    });
    const [takeOver, upsert] = writes();
    expect(takeOver.op).toBe('delete');
    const where = render(takeOver.args.where[0]);
    expect(where.sql).toBe(
      '("riot_puuid_map"."api_puuid" = $1 and "riot_puuid_map"."puuid" <> $2)',
    );
    expect(where.params).toEqual(['api-p2', 'p2']);
    expect(upsert.op).toBe('insert');
    expect(upsert.args.values[0]).toEqual({ puuid: 'p2', apiPuuid: 'api-p2' });
    const { set } = upsert.args.onConflictDoUpdate[0] as { set: Record<string, unknown> };
    expect(set.apiPuuid).toBe('api-p2');
    expect(set.updateDate).toBeInstanceOf(Date);
  });

  test('이번 리플에서 이름이 바뀐 참가자는 매핑이 있어도 새 이름으로 다시 조회한다. 같은 계정이면 그대로 둔다', async () => {
    queue = [
      [
        { puuid: 'p1', apiPuuid: 'api-p1' },
        { puuid: 'p2', apiPuuid: 'api-old' },
      ],
    ];

    await service.mapReplayParticipants([player('p1'), player('p2')], new Set(['p1', 'p2']));

    expect(getAccountByRiotId).toHaveBeenCalledTimes(2);
    expect(writes().map((c) => c.op)).toEqual(['delete', 'insert']);
    expect(writes()[1].args.values[0]).toEqual({ puuid: 'p2', apiPuuid: 'api-p2' });
  });

  test('없는 이름은 건너뛰고, Riot이 막히거나 불안정하면 이번 리플은 멈춘다', async () => {
    getAccountByRiotId
      .mockRejectedValueOnce(riotError('riot_upstream_404'))
      .mockRejectedValueOnce(riotError('riot_upstream_429'));

    await service.mapReplayParticipants([player('p1'), player('p2'), player('p3')], new Set());

    expect(getAccountByRiotId).toHaveBeenCalledTimes(2);
    expect(writes()).toHaveLength(0);
  });

  test('같은 계정이 든 리플이 동시에 저장돼 유니크가 겹치면 넘어가고 다음 참가자를 계속한다', async () => {
    queue = [[], [], uniqueViolation()];

    await service.mapReplayParticipants([player('p1'), player('p2')], new Set());

    expect(writes().filter((c) => c.op === 'insert')).toHaveLength(2);
  });

  test('참가자가 없으면 조회하지 않는다', async () => {
    await service.mapReplayParticipants([], new Set());

    expect(calls).toHaveLength(0);
  });
});

describe('백필', () => {
  test('옛 매핑을 지우지 않고, 어느 쪽이든 이미 있으면 덮지 않고 넣는다', async () => {
    queue = [[{ puuid: 'p1' }]];

    await expect(service.mapIfFree(player('p1'))).resolves.toBe('mapped');

    expect(calls.map((c) => c.op)).toEqual(['insert']);
    expect(calls[0].args.values[0]).toEqual({ puuid: 'p1', apiPuuid: 'api-p1' });
    expect(calls[0].args.onConflictDoNothing).toEqual([]);
  });

  test('그 puuid나 api_puuid가 이미 매핑돼 있어 넣지 못하면 건너뛴다', async () => {
    queue = [[]];

    await expect(service.mapIfFree(player('p1'))).resolves.toBe('skipped');
  });

  test('없는 이름은 건너뛰고, Riot 호출이 실패하면 멈추라고 알린다', async () => {
    getAccountByRiotId
      .mockRejectedValueOnce(riotError('riot_upstream_404'))
      .mockRejectedValueOnce(new SystemError('timeout', 504));

    await expect(service.mapIfFree(player('p1'))).resolves.toBe('skipped');
    await expect(service.mapIfFree(player('p2'))).resolves.toBe('blocked');
    expect(calls).toHaveLength(0);
  });
});
