import { jest, describe, test, expect, beforeEach } from '@jest/globals';
import { getTableName } from 'drizzle-orm';
import { CompetitionApplyInput } from '../types/competition.js';

/**
 * DB는 결과 큐로 대신한다 — 쿼리 빌더의 모든 체인 메서드는 자기 자신을 돌려주고,
 * await 하는 순간 큐에서 하나를 꺼낸다(Error를 넣으면 그 자리에서 던진다).
 * 따라서 각 테스트의 큐는 서비스가 실행하는 쿼리 순서 그대로다.
 */
let queue: unknown[] = [];
/** insert/update에 넘어간 값 — 저장 직전 정규화가 실제로 걸렸는지 보려고 모은다. */
let written: unknown[] = [];
/** .for(...)로 요청한 행 잠금 — 상태 확인과 상한 검사가 잠금 안에서 도는지 보려고 모은다. */
let locks: unknown[] = [];
/** select에 넘어간 필드 — 조회가 몇 번 도는지, 산식이 무엇인지 보려고 모은다. */
let selects: unknown[] = [];
let transactionCount = 0;
/** delete/update가 어느 테이블에 어떤 값으로 좁혀 나갔는지. */
let statements: { kind: string; table: string; where: unknown[] }[] = [];

/** where 조건에 묶인 컬럼명과 파라미터 값을 나온 순서대로 편다. */
const boundValues = (node: unknown): unknown[] => {
  if (Array.isArray(node)) return node.flatMap(boundValues);
  if (node === null || typeof node !== 'object') return [];
  const chunk = node as { queryChunks?: unknown; encoder?: unknown; columnType?: unknown };
  if (chunk.queryChunks !== undefined) return boundValues(chunk.queryChunks);
  if (chunk.encoder !== undefined) return [(node as { value: unknown }).value];
  if (chunk.columnType !== undefined) return [(node as { name: unknown }).name];
  return [];
};

const CHAIN_METHODS = [
  'from',
  'where',
  'limit',
  'returning',
  'orderBy',
  'innerJoin',
  'leftJoin',
  'groupBy',
  'onConflictDoUpdate',
  'onConflictDoNothing',
];

const makeBuilder = (statement?: { where: unknown[] }): Record<string, unknown> => {
  const builder: Record<string, unknown> = {};
  for (const method of CHAIN_METHODS) {
    builder[method] = () => builder;
  }
  builder.where = (condition: unknown) => {
    if (statement) statement.where.push(...boundValues(condition));
    return builder;
  };
  builder.values = (value: unknown) => {
    written.push(value);
    return builder;
  };
  builder.set = (value: unknown) => {
    written.push(value);
    return builder;
  };
  builder.for = (mode: unknown) => {
    locks.push(mode);
    return builder;
  };
  builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
    const value = queue.length > 0 ? queue.shift() : [];
    return value instanceof Error
      ? Promise.reject(value).then(resolve, reject)
      : Promise.resolve(value).then(resolve, reject);
  };
  return builder;
};

const track = (kind: string, table: unknown) => {
  const statement = { kind, table: getTableName(table as never), where: [] as unknown[] };
  statements.push(statement);
  return makeBuilder(statement);
};

const executor: Record<string, unknown> = {
  select: (fields: unknown) => {
    selects.push(fields);
    return makeBuilder();
  },
  selectDistinct: () => makeBuilder(),
  insert: () => makeBuilder(),
  update: (table: unknown) => track('update', table),
  delete: (table: unknown) => track('delete', table),
  transaction: async (callback: (tx: unknown) => unknown) => {
    transactionCount += 1;
    return callback(executor);
  },
};

jest.unstable_mockModule('../database/connectionPool.js', () => ({ db: executor }));
jest.unstable_mockModule('../services/systemConfig.service.js', () => ({
  systemConfigService: {
    getConfigOrDefault: jest.fn(async (_key: unknown, defaultValue: unknown) => defaultValue),
  },
}));

const {
  CompetitionTeamService,
  MAX_TEAMS_PER_COMPETITION,
  visibleApplicationStatus,
} = await import('../services/competitionTeam.service.js');

const service = new CompetitionTeamService();
const GUILD = 'guild-1';
const COMPETITION = 7;
const TEAM = 5;
const ACTOR = { memberId: 'member-1', source: 'web' } as const;

const applyInput = (extra: Partial<CompetitionApplyInput> = {}): CompetitionApplyInput => ({
  playerCode: 'PLR_000001',
  mainPosition: 'TOP',
  captainAvailable: false,
  practiceLevel: 'MODERATE',
  ...extra,
});

const linked = (playerCode = 'PLR_000001') => [{ playerCode }];

const rosterMember = (extra: { playerCode?: string } = {}) => ({
  playerCode: 'PLR_000001',
  ...extra,
});

const recruitingCompetition = [{ id: COMPETITION, status: 'RECRUITING', approvalRequired: true }];
const inProgressCompetition = [{ id: COMPETITION, status: 'IN_PROGRESS', approvalRequired: true }];
const closedCompetition = [{ id: COMPETITION, status: 'CLOSED', approvalRequired: true }];
const teamRow = [
  {
    id: TEAM,
    competitionId: COMPETITION,
    name: '1팀',
    captainPlayerCode: null,
    isWinner: false,
    createDate: new Date(),
  },
];

const uniqueViolation = (constraint: string) =>
  Object.assign(new Error('duplicate key value'), { cause: { code: '23505', constraint } });

const expectStatus = (promise: Promise<unknown>, status: number, type: string) =>
  expect(promise).rejects.toMatchObject({ status, type });

beforeEach(() => {
  queue = [];
  written = [];
  locks = [];
  selects = [];
  statements = [];
});

const rosterCleanup = () => ({
  removed: statements.find(
    (statement) => statement.kind === 'delete' && statement.table === 'competition_team_member',
  ),
  captainCleared: statements.find(
    (statement) => statement.kind === 'update' && statement.table === 'competition_team',
  ),
});

describe('종료된 대회는 잠긴다 (409)', () => {
  test('팀 생성', async () => {
    queue = [closedCompetition];
    await expectStatus(service.createTeam(GUILD, COMPETITION, '1팀'), 409, 'competition-closed');
  });

  test('로스터 등록', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.addMember(GUILD, COMPETITION, TEAM, rosterMember()),
      409,
      'competition-closed',
    );
  });

  test('로스터 제거', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.removeMember(GUILD, COMPETITION, TEAM, 'PLR_000001'),
      409,
      'competition-closed',
    );
  });

  test('신청 결정', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.decideApplications(GUILD, COMPETITION, [1], 'APPROVED', ACTOR),
      409,
      'competition-closed',
    );
  });

  test('본인 신청 수정', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.updateMyApplication(GUILD, COMPETITION, 'member-1', { mainPosition: 'MID' }),
      409,
      'competition-closed',
    );
  });

  test('본인 신청 취소', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.deleteMyApplication(GUILD, COMPETITION, 'member-1'),
      409,
      'competition-closed',
    );
  });

  test('로스터 전체 저장', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, { teams: [] }),
      409,
      'competition-closed',
    );
  });

  test('경기 팀 귀속', async () => {
    queue = [closedCompetition];
    await expectStatus(
      service.assignMatchTeams(
        GUILD,
        COMPETITION,
        'match-1',
        { blue: TEAM, red: null },
        { memberId: 'member-1', source: 'web' },
      ),
      409,
      'competition-closed',
    );
  });
});

describe('신청은 모집중에만 받는다', () => {
  const apply = () => service.apply(GUILD, COMPETITION, applyInput(), 'member-1');

  test('진행중이면 거부한다 (409)', async () => {
    queue = [inProgressCompetition];
    await expectStatus(apply(), 409, 'competition-not-recruiting');
  });

  test('종료된 대회는 다른 쓰기 작업과 같은 competition-closed로 막는다', async () => {
    queue = [closedCompetition];
    await expectStatus(apply(), 409, 'competition-closed');
  });

  test('승인이 필요한 대회는 PENDING으로 들어간다', async () => {
    queue = [recruitingCompetition, linked(), [], [{ id: 1, champions: [] }]];
    await apply();
    expect(written).toEqual([expect.objectContaining({ status: 'PENDING', decidedDate: null })]);
  });

  test('승인이 필요 없는 대회는 신청 즉시 APPROVED가 된다', async () => {
    queue = [
      [{ id: COMPETITION, status: 'RECRUITING', approvalRequired: false }],
      linked(),
      [],
      [{ id: 1, champions: [] }],
    ];
    await apply();
    expect(written).toEqual([expect.objectContaining({ status: 'APPROVED' })]);
    expect((written[0] as { decidedByMemberId?: string }).decidedByMemberId).toBeUndefined();
    expect((written[0] as { decidedDate: Date | null }).decidedDate).toBeInstanceOf(Date);
  });

  test('팀·로스터 작업은 진행중에도 열려 있다', async () => {
    queue = [inProgressCompetition, [{ teams: 0 }], [{ id: 1 }]];
    await expect(service.createTeam(GUILD, COMPETITION, '1팀')).resolves.toEqual({ id: 1 });
  });
});

describe('연동한 본인 계정으로만 신청', () => {
  const apply = (playerCode = 'PLR_000001') =>
    service.apply(GUILD, COMPETITION, applyInput({ playerCode }), 'member-1');

  test('연동이 없으면 거부한다 (403)', async () => {
    queue = [recruitingCompetition, []];
    await expectStatus(apply(), 403, 'riot-link-required');
    expect(written).toEqual([]);
  });

  test('연동 계정에 내전 기록이 없으면 거부한다 (409)', async () => {
    queue = [recruitingCompetition, [{ playerCode: null }]];
    await expectStatus(apply(), 409, 'riot-link-no-record');
    expect(written).toEqual([]);
  });

  test('연동 계정과 다른 playerCode로는 신청할 수 없다 (403)', async () => {
    queue = [recruitingCompetition, linked('PLR_000009')];
    await expectStatus(apply('PLR_000001'), 403, 'riot-link-mismatch');
    expect(written).toEqual([]);
  });

  test('연동 계정의 playerCode면 신청이 저장된다', async () => {
    queue = [recruitingCompetition, linked('PLR_000009'), [], [{ id: 1, champions: [] }]];
    await apply('PLR_000009');
    expect(written).toEqual([
      expect.objectContaining({ playerCode: 'PLR_000009', appliedByMemberId: 'member-1' }),
    ]);
  });
});

describe('상한 (409)', () => {
  test(`대회당 팀은 ${MAX_TEAMS_PER_COMPETITION}개까지`, async () => {
    queue = [recruitingCompetition, [{ teams: MAX_TEAMS_PER_COMPETITION }]];
    await expectStatus(service.createTeam(GUILD, COMPETITION, '21팀'), 409, 'team-limit-exceeded');
  });

  test('인원 상한 검사 없이 선수를 등록한다', async () => {
    const created = { id: 1, competitionId: COMPETITION, teamId: TEAM, playerCode: 'PLR_000001' };
    queue = [recruitingCompetition, teamRow, [], [created]];
    await expect(service.addMember(GUILD, COMPETITION, TEAM, rosterMember())).resolves.toEqual(
      created,
    );
  });
});

describe('중복 (409)', () => {
  test('같은 대회에 두 번 신청', async () => {
    queue = [recruitingCompetition, linked(), [], uniqueViolation('uq_competition_application')];
    await expectStatus(
      service.apply(GUILD, COMPETITION, applyInput(), 'member-1'),
      409,
      'application-duplicate',
    );
  });

  test('같은 대회에 같은 팀 이름', async () => {
    queue = [recruitingCompetition, [{ teams: 0 }], uniqueViolation('uq_competition_team_name')];
    await expectStatus(service.createTeam(GUILD, COMPETITION, '1팀'), 409, 'team-name-exists');
  });

  test('한 선수가 대회 안 두 팀에 소속', async () => {
    queue = [
      recruitingCompetition,
      teamRow,
      [],
      uniqueViolation('uq_competition_team_member_player'),
    ];
    await expectStatus(
      service.addMember(GUILD, COMPETITION, TEAM, rosterMember()),
      409,
      'roster-duplicate',
    );
  });
});

describe('본계정 정규화', () => {
  const mainAccountRow = [{ riotName: '본캐', riotNameTag: 'KR1' }];

  test('부캐로는 신청할 수 없고, 어떤 계정으로 신청해야 하는지 알려준다', async () => {
    queue = [
      recruitingCompetition,
      linked('PLR_000200'),
      [{ account: 'PLR_000200', mainAccount: 'PLR_000100' }],
      mainAccountRow,
    ];
    await expect(
      service.apply(GUILD, COMPETITION, applyInput({ playerCode: 'PLR_000200' }), 'member-1'),
    ).rejects.toMatchObject({
      status: 400,
      type: 'sub-account-not-allowed',
      message: 'sub accounts cannot apply; use the main account (main: 본캐#KR1)',
    });
    expect(written).toEqual([]);
  });

  test('본계정으로 신청하면 그대로 저장된다', async () => {
    const saved = { id: 1, competitionId: COMPETITION, playerCode: 'PLR_000100', champions: [] };
    queue = [recruitingCompetition, linked('PLR_000100'), [], [saved]];
    await expect(
      service.apply(GUILD, COMPETITION, applyInput({ playerCode: 'PLR_000100' }), 'member-1'),
    ).resolves.toEqual(saved);
    expect(written).toEqual([expect.objectContaining({ playerCode: 'PLR_000100' })]);
  });

  test('자기 자신을 가리키는 링크는 부캐가 아니라 그대로 통과한다', async () => {
    const saved = { id: 1, competitionId: COMPETITION, playerCode: 'PLR_000100', champions: [] };
    queue = [
      recruitingCompetition,
      linked('PLR_000100'),
      [{ account: 'PLR_000100', mainAccount: 'PLR_000100' }],
      [saved],
    ];
    await expect(
      service.apply(GUILD, COMPETITION, applyInput({ playerCode: 'PLR_000100' }), 'member-1'),
    ).resolves.toEqual(saved);
    expect(written).toEqual([expect.objectContaining({ playerCode: 'PLR_000100' })]);
  });

  test('부캐로 로스터에 넣어도 본계정으로 저장된다', async () => {
    queue = [
      recruitingCompetition,
      teamRow,
      [{ account: 'PLR_000200', mainAccount: 'PLR_000100' }],
      [{ playerCode: 'PLR_000100' }],
      [{ id: 1 }],
    ];
    await service.addMember(GUILD, COMPETITION, TEAM, rosterMember({ playerCode: 'PLR_000200' }));
    expect(written).toEqual([
      expect.objectContaining({ playerCode: 'PLR_000100' }),
    ]);
  });

  test('본계정 링크가 가리키는 계정이 사라졌으면 신청 계정 문제와 구분한다', async () => {
    queue = [
      recruitingCompetition,
      linked('PLR_000200'),
      [{ account: 'PLR_000200', mainAccount: 'PLR_000100' }],
      [],
    ];
    await expectStatus(
      service.apply(GUILD, COMPETITION, applyInput({ playerCode: 'PLR_000200' }), 'member-1'),
      400,
      'main-account-not-found',
    );
  });
});

describe('경기 팀 귀속 검증 (400)', () => {
  test('양쪽 다 용병전으로는 지정할 수 없다', async () => {
    await expectStatus(
      service.assignMatchTeams(
        GUILD,
        COMPETITION,
        'match-1',
        { blue: null, red: null },
        { memberId: 'member-1', source: 'web' },
      ),
      400,
      'match-team-required',
    );
  });

  test('양쪽에 같은 팀은 지정할 수 없다', async () => {
    await expectStatus(
      service.assignMatchTeams(
        GUILD,
        COMPETITION,
        'match-1',
        { blue: TEAM, red: TEAM },
        { memberId: 'member-1', source: 'web' },
      ),
      400,
      'match-team-duplicate',
    );
  });

  test('이 대회 팀이 아니면 거부한다', async () => {
    queue = [recruitingCompetition, [{ id: 'match-1' }], []];
    await expectStatus(
      service.assignMatchTeams(
        GUILD,
        COMPETITION,
        'match-1',
        { blue: TEAM, red: null },
        { memberId: 'member-1', source: 'web' },
      ),
      400,
      'team-not-in-competition',
    );
  });
});

describe('행 잠금', () => {
  test('팀 생성은 대회 행을 FOR UPDATE로 잡고 20팀을 센다', async () => {
    queue = [recruitingCompetition, [{ teams: 0 }], [{ id: 1 }]];
    await service.createTeam(GUILD, COMPETITION, '1팀');
    expect(locks).toEqual(['update']);
  });

  test('로스터 등록은 대회를 FOR SHARE, 팀을 FOR UPDATE로 잡는다', async () => {
    queue = [recruitingCompetition, teamRow, [], [{ id: 1 }]];
    await service.addMember(GUILD, COMPETITION, TEAM, rosterMember());
    expect(locks).toEqual(['share', 'update']);
  });
});

describe('자동 배정 결과', () => {
  const sideMembers = (gameTeam: string, prefix: string) =>
    [1, 2, 3].map((n) => ({ gameTeam, playerCode: `PLR_${prefix}${n}` }));
  const autoAssign = (participants: { gameTeam: string; playerCode: string }[]) =>
    service.tryAutoAssignMatchTeams(
      { guildId: GUILD, competitionId: COMPETITION, customMatchId: 'match-1' },
      participants,
      executor as never,
    );

  test('양 진영이 다수결로 잡히면 assigned', async () => {
    const participants = [...sideMembers('blue', 'b'), ...sideMembers('red', 'r')];
    queue = [
      [],
      participants.map((p) => ({
        playerCode: p.playerCode,
        teamId: p.gameTeam === 'blue' ? 1 : 2,
      })),
    ];

    await expect(autoAssign(participants)).resolves.toEqual({
      status: 'assigned',
      blueTeamId: 1,
      redTeamId: 2,
    });
  });

  test('한쪽만 로스터면 mercenary', async () => {
    const participants = [...sideMembers('blue', 'b'), ...sideMembers('red', 'r')];
    queue = [[], sideMembers('blue', 'b').map((p) => ({ playerCode: p.playerCode, teamId: 1 }))];

    await expect(autoAssign(participants)).resolves.toEqual({
      status: 'mercenary',
      blueTeamId: 1,
      redTeamId: null,
    });
  });

  test('로스터에 아무도 없으면 unassigned', async () => {
    queue = [[], []];
    await expect(autoAssign(sideMembers('blue', 'b'))).resolves.toEqual({ status: 'unassigned' });
  });

  test('savepoint 안에서 터져도 리플 저장을 실패시키지 않고 unassigned', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    queue = [new Error('roster lookup failed')];

    await expect(autoAssign([{ gameTeam: 'blue', playerCode: 'PLR_000001' }])).resolves.toEqual({
      status: 'unassigned',
    });

    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  test('대회 경기가 아니면 쿼리조차 하지 않는다', async () => {
    queue = [new Error('should not run')];
    await expect(
      service.tryAutoAssignMatchTeams(
        { guildId: GUILD, competitionId: null, customMatchId: 'match-1' },
        [{ gameTeam: 'blue', playerCode: 'PLR_000001' }],
        executor as never,
      ),
    ).resolves.toEqual({ status: 'unassigned' });
    expect(queue).toHaveLength(1);
  });
});

describe('팀 수정으로 우승 여부 변경', () => {
  test.each(['RECRUITING', 'IN_PROGRESS', 'CLOSED'])(
    '%s 대회에서 우승팀을 지정하고 대회 행을 잠근다',
    async (status) => {
      const winner = { ...teamRow[0], isWinner: true };
      queue = [[{ ...inProgressCompetition[0], status }], teamRow, [], [winner]];
      await expect(
        service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner: true }),
      ).resolves.toEqual(winner);
      expect(locks).toEqual(['update']);
      expect(written).toEqual([{ isWinner: true }]);
      expect(statements[0].where).toEqual(['competition_id', COMPETITION, 'id', TEAM]);
    },
  );

  test('다른 팀 지정 시 이전 표시를 먼저 해제한다', async () => {
    queue = [closedCompetition, teamRow, [{ id: 9 }], [], [{ ...teamRow[0], isWinner: true }]];
    await service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner: true });
    expect(written).toEqual([{ isWinner: false }, { isWinner: true }]);
    expect(statements.map((statement) => statement.where)).toEqual([
      ['competition_id', COMPETITION, 'id', 9],
      ['competition_id', COMPETITION, 'id', TEAM],
    ]);
  });

  test('false로 현재 우승팀 지정을 해제한다', async () => {
    queue = [closedCompetition, [{ ...teamRow[0], isWinner: true }], teamRow];
    const updated = await service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner: false });
    expect(updated.isWinner).toBe(false);
    expect(written).toEqual([{ isWinner: false }]);
  });

  test.each([true, false])('동일한 우승 여부 %s는 다시 쓰지 않는다', async (isWinner) => {
    queue = [closedCompetition, [{ ...teamRow[0], isWinner }]];
    await service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner });
    expect(written).toEqual([]);
  });

  test('우승팀이 아닌 팀에 false를 보내면 다른 우승팀을 건드리지 않는다', async () => {
    queue = [closedCompetition, teamRow];
    await service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner: false });
    expect(statements).toEqual([]);
    expect(selects).toHaveLength(2);
  });

  test('우승 여부 생략 시 이름만 변경하고 기존 우승 표시를 유지한다', async () => {
    const winner = { ...teamRow[0], isWinner: true };
    queue = [inProgressCompetition, [winner], [{ ...winner, name: '수정한 팀' }]];
    await service.updateTeam(GUILD, COMPETITION, TEAM, { name: '수정한 팀' });
    expect(locks).toEqual(['share']);
    expect(written).toEqual([{ name: '수정한 팀' }]);
  });

  test('이름과 우승 여부를 한 요청으로 저장한다', async () => {
    queue = [
      inProgressCompetition,
      teamRow,
      [],
      [{ ...teamRow[0], name: '우승팀', isWinner: true }],
    ];
    await service.updateTeam(GUILD, COMPETITION, TEAM, { name: '우승팀', isWinner: true });
    expect(written[0]).toEqual({ name: '우승팀', isWinner: true });
  });

  test.each([{ name: '수정' }, { captainPlayerCode: null }])(
    '종료 후 이름·팀장을 함께 수정하면 우승 표시도 변경하지 않는다: %j',
    async (input) => {
      queue = [closedCompetition];
      await expectStatus(
        service.updateTeam(GUILD, COMPETITION, TEAM, { ...input, isWinner: true }),
        409,
        'competition-closed',
      );
      expect(written).toEqual([]);
    },
  );

  test('다른 대회 팀은 이전 표시를 해제하지 않는다', async () => {
    queue = [inProgressCompetition, []];
    await expectStatus(
      service.updateTeam(GUILD, COMPETITION, 999, { isWinner: true }),
      404,
      'team-not-found',
    );
    expect(written).toEqual([]);
  });

  test('없는 대회나 다른 길드 대회는 쓰지 않는다', async () => {
    queue = [[]];
    await expectStatus(
      service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner: true }),
      404,
      'competition-not-found',
    );
    expect(written).toEqual([]);
  });

  test.each([0, 1])('쓰기 단계 %s 실패는 한 트랜잭션의 오류로 전파한다', async (stage) => {
    const error = new Error('write failed');
    queue = [closedCompetition, teamRow, [{ id: 9 }], ...Array(stage).fill([]), error];
    await expect(service.updateTeam(GUILD, COMPETITION, TEAM, { isWinner: true })).rejects.toBe(
      error,
    );
    expect(written).toHaveLength(stage + 1);
  });

  test('종료 대회 팀 조회에 우승 표시가 포함된다', async () => {
    queue = [closedCompetition, [{ ...teamRow[0], isWinner: true }], [], []];
    const teams = await service.listTeams(GUILD, COMPETITION);
    expect(teams[0]).toMatchObject({ id: TEAM, isWinner: true, roster: [] });
  });
});

describe('경기 유형 일괄 변경', () => {
  beforeEach(() => {
    transactionCount = 0;
  });
  const changeToMain = (ids: string[]) =>
    service.changeMatchGameType(GUILD, COMPETITION, ids, '4', ACTOR);

  test('종료된 대회는 잠긴다', async () => {
    queue = [closedCompetition];
    await expectStatus(changeToMain(['m1']), 409, 'competition-closed');
  });

  test('하나라도 이 대회 경기가 아니면 404이고 아무것도 쓰지 않는다', async () => {
    queue = [inProgressCompetition, [{ id: 'm1', gameType: '2' }]];
    await expect(changeToMain(['m1', 'm2'])).rejects.toMatchObject({
      status: 404,
      type: 'match-not-found',
      message: expect.stringContaining('m2'),
    });
    expect(written).toEqual([]);
  });

  test('이미 목표 유형이면 skipped로 빠지고 쓰지 않는다', async () => {
    queue = [inProgressCompetition, [{ id: 'm1', gameType: '4' }]];
    await expect(changeToMain(['m1'])).resolves.toEqual({ changed: [], skipped: ['m1'] });
    expect(written).toEqual([]);
  });

  test('바뀐 경기는 세 테이블을 갱신하고 경기마다 감사 로그를 남긴다', async () => {
    queue = [
      inProgressCompetition,
      [
        { id: 'm1', gameType: '3' },
        { id: 'm2', gameType: '4' },
      ],
    ];

    await expect(changeToMain(['m1', 'm2'])).resolves.toEqual({
      changed: ['m1'],
      skipped: ['m2'],
    });
    expect(written.slice(0, 3)).toEqual([
      { gameType: '4' },
      { gameType: '4', updateDate: expect.any(Date) },
      { gameType: '4' },
    ]);
    expect(written[3]).toEqual([
      {
        guildId: GUILD,
        eventType: 'matchGameTypeChange',
        actorMemberId: ACTOR.memberId,
        detail: {
          competitionId: COMPETITION,
          customMatchId: 'm1',
          from: '3',
          to: '4',
          source: 'web',
        },
      },
    ]);
    expect(transactionCount).toBe(1);
  });

  test('본선에서 예선으로도 세 테이블과 감사 로그를 함께 변경한다', async () => {
    queue = [inProgressCompetition, [{ id: 'm1', gameType: '4' }]];
    await expect(
      service.changeMatchGameType(GUILD, COMPETITION, ['m1'], '3', ACTOR),
    ).resolves.toEqual({ changed: ['m1'], skipped: [] });
    expect(written.slice(0, 3)).toEqual([
      { gameType: '3' },
      { gameType: '3', updateDate: expect.any(Date) },
      { gameType: '3' },
    ]);
    expect(written[3]).toEqual([
      expect.objectContaining({
        eventType: 'matchGameTypeChange',
        detail: expect.objectContaining({ from: '4', to: '3' }),
      }),
    ]);
    expect(transactionCount).toBe(1);
  });

  test.each([0, 1, 2, 3])(
    '쓰기 단계 %s 실패는 트랜잭션 밖으로 전파되고 후속 쓰기를 하지 않는다',
    async (stage) => {
      const error = new Error('write failed');
      queue = [
        inProgressCompetition,
        [{ id: 'm1', gameType: '3' }],
        ...Array(stage).fill([]),
        error,
      ];
      await expect(changeToMain(['m1'])).rejects.toBe(error);
      expect(transactionCount).toBe(1);
      expect(written).toHaveLength(stage + 1);
    },
  );

  test('대회는 FOR SHARE, 대상 경기는 FOR UPDATE로 잡는다', async () => {
    queue = [inProgressCompetition, [{ id: 'm1', gameType: '2' }]];
    await changeToMain(['m1']);
    expect(locks).toEqual(['share', 'update']);
  });
});

describe('전적 집계의 승자 해석', () => {
  const side = (gameTeam: string, won: boolean) => ({
    customMatchId: 'm1',
    gameTeam,
    won,
    kill: 10,
    death: 5,
    assist: 20,
  });
  const assignedMatch = {
    competitionId: COMPETITION,
    customMatchId: 'm1',
    gameType: '2',
    date: new Date('2026-08-01T00:00:00Z'),
    blueTeamId: 1,
    redTeamId: 2,
  };
  const headToHead = () => service.getHeadToHead(GUILD, COMPETITION, 1, 2);

  test('blue 진영이 이기면 blueTeamId가 승자', async () => {
    queue = [
      recruitingCompetition,
      teamRow,
      teamRow,
      [assignedMatch],
      [side('blue', true), side('red', false)],
    ];
    const result = await headToHead();
    expect(result.scrim).toEqual({ games: 1, win: 1, lose: 0 });
    expect(result.matches).toEqual([
      { customMatchId: 'm1', gameType: '2', date: assignedMatch.date, winnerTeamId: 1 },
    ]);
  });

  test('red 진영이 이기면 redTeamId가 승자', async () => {
    queue = [
      recruitingCompetition,
      teamRow,
      teamRow,
      [assignedMatch],
      [side('blue', false), side('red', true)],
    ];
    const result = await headToHead();
    expect(result.scrim).toEqual({ games: 1, win: 0, lose: 1 });
    expect(result.matches[0].winnerTeamId).toBe(2);
  });

  test('승자 행이 없으면 판수만 세고 승패는 비운다', async () => {
    queue = [recruitingCompetition, teamRow, teamRow, [assignedMatch], []];
    const result = await headToHead();
    expect(result.scrim).toEqual({ games: 1, win: 0, lose: 0 });
    expect(result.matches[0].winnerTeamId).toBeNull();
  });

  test('한쪽이라도 귀속이 없으면 집계에서 빠진다', async () => {
    queue = [recruitingCompetition, teamRow, teamRow, [{ ...assignedMatch, redTeamId: null }]];
    const result = await headToHead();
    expect(result.scrim).toEqual({ games: 0, win: 0, lose: 0 });
    expect(result.matches).toEqual([]);
  });

  test('같은 팀끼리는 조회할 수 없다', async () => {
    await expectStatus(service.getHeadToHead(GUILD, COMPETITION, 1, 1), 400, 'team-same');
  });
});

const aatrox = { id: 'CHN_1', champNameEng: 'Aatrox' };
const ahri = { id: 'CHN_2', champNameEng: 'Ahri' };

describe('신청 v2 검증', () => {
  test('부포지션에 주포지션이 들어가면 거부한다 (400)', async () => {
    queue = [recruitingCompetition, linked()];
    await expectStatus(
      service.apply(GUILD, COMPETITION, applyInput({ subPositions: ['TOP', 'MID'] }), 'member-1'),
      400,
      'sub-position-invalid',
    );
  });

  test('부포지션이 중복이면 거부한다 (400)', async () => {
    queue = [recruitingCompetition, linked()];
    await expectStatus(
      service.apply(GUILD, COMPETITION, applyInput({ subPositions: ['MID', 'MID'] }), 'member-1'),
      400,
      'sub-position-invalid',
    );
  });

  test('부포지션 ALL은 단독이면 그대로 저장한다', async () => {
    queue = [recruitingCompetition, linked(), [], [{ id: 1, champions: [] }]];
    await service.apply(GUILD, COMPETITION, applyInput({ subPositions: ['ALL'] }), 'member-1');
    expect(written).toEqual([expect.objectContaining({ subPositions: ['ALL'] })]);
  });

  test('부포지션 ALL을 다른 값과 섞으면 거부한다 (400)', async () => {
    queue = [recruitingCompetition, linked()];
    await expectStatus(
      service.apply(GUILD, COMPETITION, applyInput({ subPositions: ['ALL', 'MID'] }), 'member-1'),
      400,
      'sub-position-invalid',
    );
  });

  test('선호 챔피언이 중복이면 거부한다 (400)', async () => {
    queue = [recruitingCompetition, linked()];
    await expectStatus(
      service.apply(
        GUILD,
        COMPETITION,
        applyInput({ champions: ['Aatrox', 'Aatrox'] }),
        'member-1',
      ),
      400,
      'champion-duplicate',
    );
  });

  test('등록되지 않은 영문명은 찾지 못한 이름을 그대로 알려준다 (400)', async () => {
    queue = [recruitingCompetition, linked(), [aatrox]];
    await expect(
      service.apply(GUILD, COMPETITION, applyInput({ champions: ['Aatrox', 'Foo'] }), 'member-1'),
    ).rejects.toMatchObject({
      status: 400,
      type: 'champion-not-found',
      message: 'champion not found: Foo',
    });
  });

  test('부포지션과 함께 챔피언 영문명이 내부 id로 저장된다', async () => {
    queue = [recruitingCompetition, linked(), [aatrox], [], [{ id: 1, champions: [] }]];
    await service.apply(
      GUILD,
      COMPETITION,
      applyInput({ subPositions: ['MID'], champions: ['Aatrox'] }),
      'member-1',
    );
    expect(written).toEqual([
      expect.objectContaining({
        mainPosition: 'TOP',
        subPositions: ['MID'],
        champions: ['CHN_1'],
        practiceLevel: 'MODERATE',
        captainAvailable: false,
      }),
    ]);
  });

  test('조회 순서와 무관하게 입력 순서대로 id를 저장한다', async () => {
    queue = [recruitingCompetition, linked(), [aatrox, ahri], [], [{ id: 1, champions: [] }]];
    await service.apply(
      GUILD,
      COMPETITION,
      applyInput({ champions: ['Ahri', 'Aatrox'] }),
      'member-1',
    );
    expect(written).toEqual([expect.objectContaining({ champions: ['CHN_2', 'CHN_1'] })]);
  });

  test('응답 챔피언은 보낸 영문명을 보낸 순서로 돌려준다', async () => {
    queue = [
      recruitingCompetition,
      linked(),
      [aatrox, ahri],
      [],
      [{ id: 1, champions: ['CHN_2', 'CHN_1'] }],
      [aatrox, ahri],
    ];
    const created = await service.apply(
      GUILD,
      COMPETITION,
      applyInput({ champions: ['Ahri', 'Aatrox'] }),
      'member-1',
    );
    expect(created.champions).toEqual(['Ahri', 'Aatrox']);
  });
});

const applicationRow = (champions: string[], appliedByMemberId = 'member-1') => ({
  competition_application: { id: 1, competitionId: COMPETITION, champions, appliedByMemberId },
  riot_account: { riotName: '소환사', riotNameTag: 'KR1' },
});

const displayNameSelects = () =>
  selects.filter(
    (fields) => typeof fields === 'object' && fields !== null && 'displayName' in fields,
  );

const championSelects = () =>
  selects.filter(
    (fields) => typeof fields === 'object' && fields !== null && 'champNameEng' in fields,
  );

describe('본인 신청 조회', () => {
  test('신청이 없으면 404', async () => {
    queue = [recruitingCompetition, []];
    await expectStatus(
      service.getMyApplication(GUILD, COMPETITION, 'member-1'),
      404,
      'application-not-found',
    );
  });

  test('챔피언 id를 이름으로 채운다', async () => {
    queue = [
      recruitingCompetition,
      [applicationRow(['266'])],
      [{ id: '266', champName: '아트록스', champNameEng: 'Aatrox', riotKey: 266 }],
      [{ memberId: 'member-1', displayName: '폿신' }],
    ];
    const item = await service.getMyApplication(GUILD, COMPETITION, 'member-1');
    expect(item.riotName).toBe('소환사');
    expect(item.champions).toEqual([
      { id: '266', champName: '아트록스', champNameEng: 'Aatrox', riotKey: 266 },
    ]);
    expect(item.appliedByDisplayName).toBe('폿신');
  });
});

describe('신청자 표시명', () => {
  test('디스코드 행이 없으면 member id가 그대로 남는다', async () => {
    queue = [recruitingCompetition, [applicationRow([], 'member-9')], []];
    const [item] = await service.listApplications(GUILD, COMPETITION);
    expect(item.appliedByDisplayName).toBe('member-9');
  });

  test('신청자가 여럿이어도 조회는 한 번', async () => {
    queue = [
      recruitingCompetition,
      [applicationRow([], 'member-1'), applicationRow([], 'member-2'), applicationRow([])],
      [
        { memberId: 'member-1', displayName: '폿신' },
        { memberId: 'member-2', displayName: '탑신' },
      ],
    ];
    const items = await service.listApplications(GUILD, COMPETITION);
    expect(items.map((item) => item.appliedByDisplayName)).toEqual(['폿신', '탑신', '폿신']);
    expect(displayNameSelects()).toHaveLength(1);
  });

  test('신청이 없으면 조회하지 않는다', async () => {
    queue = [recruitingCompetition, []];
    expect(await service.listApplications(GUILD, COMPETITION)).toEqual([]);
    expect(displayNameSelects()).toHaveLength(0);
  });

  test('표시명은 길드 별명 → 전역 표시명 → member id 순으로 정해진다', async () => {
    queue = [recruitingCompetition, [applicationRow([])], []];
    await service.listApplications(GUILD, COMPETITION);

    const [fields] = displayNameSelects() as { displayName: { queryChunks?: unknown[] } }[];
    const columns = (fields.displayName.queryChunks ?? [])
      .filter(
        (chunk): chunk is { name: string } =>
          typeof (chunk as { name?: unknown })?.name === 'string',
      )
      .map((chunk) => chunk.name);
    expect(columns).toEqual(['nickname', 'display_name', 'id']);
  });
});

describe('본인 신청 수정·취소', () => {
  const current = {
    id: 11,
    competitionId: COMPETITION,
    mainPosition: 'TOP',
    subPositions: ['MID'],
    champions: [],
    status: 'APPROVED',
  };

  test('Editing application mainPosition leaves the roster unchanged', async () => {
    queue = [recruitingCompetition, [current], [{ ...current, mainPosition: 'JUG' }]];
    await service.updateMyApplication(GUILD, COMPETITION, 'member-1', { mainPosition: 'JUG' });
    expect(locks[0]).toBe('share');
    expect(written).toEqual([{ mainPosition: 'JUG' }]);
    expect(statements.some((statement) => statement.table === 'competition_team_member')).toBe(
      false,
    );
  });

  test('진행중 대회는 수정할 수 없다 (409)', async () => {
    queue = [inProgressCompetition];
    await expectStatus(
      service.updateMyApplication(GUILD, COMPETITION, 'member-1', { comment: '수정' }),
      409,
      'competition-not-recruiting',
    );
  });

  test('신청이 없으면 404', async () => {
    queue = [recruitingCompetition, []];
    await expectStatus(
      service.updateMyApplication(GUILD, COMPETITION, 'member-1', { comment: '수정' }),
      404,
      'application-not-found',
    );
  });

  test('주포지션만 바꿔도 남아 있던 부포지션과 겹치면 거부한다 (400)', async () => {
    queue = [recruitingCompetition, [current]];
    await expectStatus(
      service.updateMyApplication(GUILD, COMPETITION, 'member-1', { mainPosition: 'MID' }),
      400,
      'sub-position-invalid',
    );
  });

  test('수정해도 승인 상태는 건드리지 않는다', async () => {
    queue = [recruitingCompetition, [current], [{ ...current, comment: '수정' }]];
    await service.updateMyApplication(GUILD, COMPETITION, 'member-1', { comment: '수정' });
    expect(written).toEqual([{ comment: '수정' }]);
  });

  test('챔피언은 영문명으로 받아 내부 id로 바꿔 저장한다', async () => {
    queue = [recruitingCompetition, [current], [aatrox, ahri], [current]];
    await service.updateMyApplication(GUILD, COMPETITION, 'member-1', {
      champions: ['Ahri', 'Aatrox'],
    });
    expect(written).toEqual([{ champions: ['CHN_2', 'CHN_1'] }]);
  });

  test('빈 배열을 보내면 챔피언을 비운다', async () => {
    queue = [recruitingCompetition, [current], [current]];
    await service.updateMyApplication(GUILD, COMPETITION, 'member-1', { champions: [] });
    expect(written).toEqual([{ champions: [] }]);
  });

  test('수정 응답도 저장한 id 대신 영문명을 돌려준다', async () => {
    queue = [
      recruitingCompetition,
      [current],
      [ahri],
      [{ ...current, champions: ['CHN_2'] }],
      [ahri],
    ];
    const updated = await service.updateMyApplication(GUILD, COMPETITION, 'member-1', {
      champions: ['Ahri'],
    });
    expect(updated.champions).toEqual(['Ahri']);
  });

  test('등록되지 않은 영문명은 거부한다 (400)', async () => {
    queue = [recruitingCompetition, [current], [ahri]];
    await expect(
      service.updateMyApplication(GUILD, COMPETITION, 'member-1', { champions: ['Ahri', 'Foo'] }),
    ).rejects.toMatchObject({
      status: 400,
      type: 'champion-not-found',
      message: 'champion not found: Foo',
    });
  });

  test('취소는 조회·수정이 고르는 한 건을 찾아 그 행만 지운다', async () => {
    const newest = {
      id: 12,
      competitionId: COMPETITION,
      playerCode: 'PLR_000002',
      champions: [],
    };
    queue = [recruitingCompetition, [newest], [newest]];
    await expect(service.deleteMyApplication(GUILD, COMPETITION, 'member-1')).resolves.toEqual(
      newest,
    );
    expect(queue).toHaveLength(0);
  });

  test('취소 응답도 챔피언을 영문명으로 돌려준다', async () => {
    const removed = {
      id: 12,
      competitionId: COMPETITION,
      playerCode: 'PLR_000002',
      champions: ['CHN_1'],
    };
    queue = [recruitingCompetition, [removed], [removed], [], [], [aatrox]];
    const result = await service.deleteMyApplication(GUILD, COMPETITION, 'member-1');
    expect(result.champions).toEqual(['Aatrox']);
  });

  test('취소하면 이 대회 로스터에서도 빼고 팀장 자리를 비운다', async () => {
    const removed = {
      id: 12,
      competitionId: COMPETITION,
      playerCode: 'PLR_000002',
      champions: [],
    };
    queue = [recruitingCompetition, [removed], [removed]];
    await expect(service.deleteMyApplication(GUILD, COMPETITION, 'member-1')).resolves.toEqual(
      removed,
    );

    const { removed: rosterDelete, captainCleared } = rosterCleanup();
    expect(rosterDelete?.where).toEqual([
      'competition_id',
      COMPETITION,
      'player_code',
      'PLR_000002',
    ]);
    expect(captainCleared?.where).toEqual([
      'competition_id',
      COMPETITION,
      'captain_player_code',
      'PLR_000002',
    ]);
    expect(written).toContainEqual({ captainPlayerCode: null });
  });

  test('취소할 신청이 없으면 404', async () => {
    queue = [recruitingCompetition, []];
    await expectStatus(
      service.deleteMyApplication(GUILD, COMPETITION, 'member-1'),
      404,
      'application-not-found',
    );
  });
});

describe('신청 일괄 결정', () => {
  test('없는 id가 섞이면 404이고 감사 로그도 남지 않는다', async () => {
    queue = [recruitingCompetition, [{ id: 1, playerCode: 'PLR_000001' }]];
    await expectStatus(
      service.decideApplications(GUILD, COMPETITION, [1, 2], 'APPROVED', ACTOR),
      404,
      'application-not-found',
    );
    expect(written).toHaveLength(1);
  });

  test('PENDING으로 되돌리면 결정 기록을 지운다', async () => {
    queue = [recruitingCompetition, [{ id: 1, playerCode: 'PLR_000001', champions: [] }], []];
    await service.decideApplications(GUILD, COMPETITION, [1], 'PENDING', ACTOR);
    expect(written[0]).toEqual({ status: 'PENDING', decidedByMemberId: null, decidedDate: null });
  });

  test('APPROVED는 결정자를 찍고 신청마다 감사 로그를 남긴다', async () => {
    queue = [
      recruitingCompetition,
      [
        { id: 1, playerCode: 'PLR_000001', champions: [] },
        { id: 2, playerCode: 'PLR_000002', champions: [] },
      ],
      [],
    ];
    await service.decideApplications(GUILD, COMPETITION, [1, 2], 'APPROVED', ACTOR);
    expect(written[0]).toMatchObject({ status: 'APPROVED', decidedByMemberId: 'member-1' });
    expect(written[1]).toEqual([
      {
        guildId: GUILD,
        eventType: 'applicationDecide',
        actorMemberId: 'member-1',
        detail: {
          competitionId: COMPETITION,
          applicationId: 1,
          playerCode: 'PLR_000001',
          status: 'APPROVED',
          source: 'web',
        },
      },
      {
        guildId: GUILD,
        eventType: 'applicationDecide',
        actorMemberId: 'member-1',
        detail: {
          competitionId: COMPETITION,
          applicationId: 2,
          playerCode: 'PLR_000002',
          status: 'APPROVED',
          source: 'web',
        },
      },
    ]);
  });

  test('REJECTED는 결정된 신청자 전원을 로스터에서 한 번에 빼고 팀장 자리를 비운다', async () => {
    queue = [
      recruitingCompetition,
      [
        { id: 1, playerCode: 'PLR_000001', champions: [] },
        { id: 2, playerCode: 'PLR_000002', champions: [] },
      ],
      [],
      [],
      [],
    ];
    await service.decideApplications(GUILD, COMPETITION, [1, 2], 'REJECTED', ACTOR);

    const { removed, captainCleared } = rosterCleanup();
    expect(removed?.where).toEqual([
      'competition_id',
      COMPETITION,
      'player_code',
      'PLR_000001',
      'PLR_000002',
    ]);
    expect(captainCleared?.where).toEqual([
      'competition_id',
      COMPETITION,
      'captain_player_code',
      'PLR_000001',
      'PLR_000002',
    ]);
  });

  test.each(['APPROVED', 'PENDING'] as const)('%s는 로스터를 건드리지 않는다', async (status) => {
    queue = [recruitingCompetition, [{ id: 1, playerCode: 'PLR_000001', champions: [] }], []];
    await service.decideApplications(GUILD, COMPETITION, [1], status, ACTOR);

    const { removed, captainCleared } = rosterCleanup();
    expect(removed).toBeUndefined();
    expect(captainCleared).toBeUndefined();
  });

  test('여러 건을 결정해도 챔피언 이름은 한 번만 조회해 붙인다', async () => {
    queue = [
      recruitingCompetition,
      [
        { id: 1, playerCode: 'PLR_000001', champions: ['CHN_1'] },
        { id: 2, playerCode: 'PLR_000002', champions: ['CHN_2', 'CHN_1'] },
      ],
      [],
      [aatrox, ahri],
    ];
    const rows = await service.decideApplications(GUILD, COMPETITION, [1, 2], 'APPROVED', ACTOR);
    expect(rows.map((row) => row.champions)).toEqual([['Aatrox'], ['Ahri', 'Aatrox']]);
    expect(championSelects()).toHaveLength(1);
  });
});

describe('로스터 전체 저장', () => {
  const team = (extra: Record<string, unknown> = {}) => ({
    name: '1팀',
    members: [rosterMember()],
    ...extra,
  });

  test('Roster payload stores player codes without position', async () => {
    queue = [recruitingCompetition, [], [], [], [{ id: 30, name: '1팀' }], [], [], []];
    await service.saveRoster(GUILD, COMPETITION, {
      teams: [team({ members: [rosterMember(), rosterMember({ playerCode: 'PLR_000002' })] })],
    });
    expect(written).toContainEqual([
      { competitionId: COMPETITION, teamId: 30, playerCode: 'PLR_000001' },
      { competitionId: COMPETITION, teamId: 30, playerCode: 'PLR_000002' },
    ]);
  });

  test.each([6, 7])('일괄 저장은 %d명도 받아들인다', async (size) => {
    const members = Array.from({ length: size }, (_, index) =>
      rosterMember({ playerCode: `PLR_${index}` }),
    );
    queue = [recruitingCompetition, [], [], [], [{ id: 30, name: '1팀' }], [], [], []];
    await service.saveRoster(GUILD, COMPETITION, { teams: [team({ members })] });
    expect(written).toContainEqual(
      members.map((member) => ({ competitionId: COMPETITION, teamId: 30, ...member })),
    );
  });

  test('같은 팀이 두 번 오면 거부한다 (400)', async () => {
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, {
        teams: [team({ id: TEAM }), team({ id: TEAM, name: '2팀' })],
      }),
      400,
      'team-duplicate',
    );
  });

  test(`저장도 대회당 ${MAX_TEAMS_PER_COMPETITION}팀까지 (409)`, async () => {
    const teams = Array.from({ length: MAX_TEAMS_PER_COMPETITION + 1 }, (_, index) => ({
      name: `${index + 1}팀`,
      members: [],
    }));
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, { teams }),
      409,
      'team-limit-exceeded',
    );
  });

  test('같은 선수가 두 팀에 있으면 거부한다 (409)', async () => {
    queue = [recruitingCompetition, []];
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, { teams: [team(), team({ name: '2팀' })] }),
      409,
      'roster-duplicate',
    );
  });

  test('팀장이 그 팀 로스터에 없으면 거부한다 (400)', async () => {
    queue = [recruitingCompetition, []];
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, {
        teams: [team({ captainPlayerCode: 'PLR_000009' })],
      }),
      400,
      'captain-not-in-roster',
    );
  });

  test('이 대회 팀이 아닌 id는 404', async () => {
    queue = [recruitingCompetition, [], [{ id: TEAM }]];
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, { teams: [team({ id: 99 })] }),
      404,
      'team-not-found',
    );
  });

  test('지워질 팀에 귀속된 경기가 있으면 전체가 실패한다 (409)', async () => {
    queue = [recruitingCompetition, [{ id: TEAM }], [{ matches: 1 }]];
    await expectStatus(
      service.saveRoster(GUILD, COMPETITION, { teams: [] }),
      409,
      'team-has-matches',
    );
  });

  test('payload에 없는 팀은 지우고 새 팀은 만든다', async () => {
    queue = [
      recruitingCompetition,
      [], // 본계정 링크
      [{ id: TEAM }], // 기존 팀
      [{ matches: 0 }], // 삭제 대상 팀의 귀속 경기
      [], // 귀속 경기 행
      [], // 팀 삭제
      [], // 기존 로스터
      [{ id: 30, name: '2팀' }], // 새 팀
      [], // 로스터 삽입
      [{ id: 30, name: '2팀' }], // 응답용 팀
      [
        {
          teamId: 30,
          playerCode: 'PLR_000001',
          position: 'TOP',
          riotName: '소환사',
          riotNameTag: 'KR1',
        },
      ],
    ];
    const saved = await service.saveRoster(GUILD, COMPETITION, { teams: [team({ name: '2팀' })] });
    expect(saved).toEqual([
      {
        id: 30,
        name: '2팀',
        roster: [
          { playerCode: 'PLR_000001', position: 'TOP', riotName: '소환사', riotNameTag: 'KR1' },
        ],
      },
    ]);
    expect(written).toContainEqual([
      { competitionId: COMPETITION, teamId: 30, playerCode: 'PLR_000001' },
    ]);
  });

  test('그대로인 자리는 두고 바뀐 자리만 다시 넣는다', async () => {
    queue = [
      recruitingCompetition,
      [], // 본계정 링크
      [{ id: TEAM, name: '1팀', captainPlayerCode: null }], // 기존 팀
      [
        { id: 1, teamId: TEAM, playerCode: 'PLR_000001' },
        { id: 2, teamId: TEAM, playerCode: 'PLR_000002' },
      ],
      [{ id: TEAM, name: '1팀' }],
      [],
    ];
    await service.saveRoster(GUILD, COMPETITION, {
      teams: [
        team({
          id: TEAM,
          members: [rosterMember(), rosterMember({ playerCode: 'PLR_000002' })],
        }),
      ],
    });
    // 이름·팀장이 그대로면 팀 UPDATE 자체가 나가지 않는다.
    expect(written).toEqual([]);
  });

  test('우승팀 이름·로스터를 수정해도 우승 표시는 유지된다', async () => {
    queue = [
      inProgressCompetition,
      [], // 본계정 링크
      [{ ...teamRow[0], isWinner: true }],
      [], // 기존 멤버
      [], // 이름 자리표
      [], // 최종 이름
      [], // 새 로스터
      [{ ...teamRow[0], name: '우승팀', isWinner: true }],
      [],
    ];
    const [saved] = await service.saveRoster(GUILD, COMPETITION, {
      teams: [team({ id: TEAM, name: '우승팀' })],
    });
    expect(saved).toMatchObject({ id: TEAM, name: '우승팀', isWinner: true });
    expect(written.filter((value) => !Array.isArray(value))).toEqual([
      { name: `\u0001${TEAM}` },
      { name: '우승팀', captainPlayerCode: null },
    ]);
  });

  test('두 팀이 이름을 맞바꾸면 자리표를 거쳐 이름 유니크를 피한다', async () => {
    queue = [
      recruitingCompetition,
      [], // 본계정 링크
      [
        { id: 1, name: 'A팀', captainPlayerCode: null },
        { id: 2, name: 'B팀', captainPlayerCode: null },
      ],
      [
        { id: 10, teamId: 1, playerCode: 'PLR_000001' },
        { id: 11, teamId: 2, playerCode: 'PLR_000002' },
      ],
      [], // 자리표 UPDATE
      [], // 자리표 UPDATE
      [], // 최종 이름 UPDATE
      [], // 최종 이름 UPDATE
      [
        { id: 1, name: 'B팀' },
        { id: 2, name: 'A팀' },
      ],
      [],
    ];
    await service.saveRoster(GUILD, COMPETITION, {
      teams: [
        { id: 1, name: 'B팀', members: [rosterMember()] },
        { id: 2, name: 'A팀', members: [rosterMember({ playerCode: 'PLR_000002' })] },
      ],
    });
    expect(written).toEqual([
      { name: '\u00011' },
      { name: '\u00012' },
      { name: 'B팀', captainPlayerCode: null },
      { name: 'A팀', captainPlayerCode: null },
    ]);
  });
});

describe('신청 목록 가시성', () => {
  test('운영진이 아니면 필터를 생략해도 승인된 것만 본다', () => {
    expect(visibleApplicationStatus(undefined, false)).toBe('APPROVED');
  });

  test('운영진이 아니면 PENDING 지정은 403', () => {
    expect(() => visibleApplicationStatus('PENDING', false)).toThrow(
      expect.objectContaining({
        status: 403,
        type: 'application-status-forbidden',
      }) as unknown as Error,
    );
  });

  test('운영진이 아니면 REJECTED 지정도 403', () => {
    expect(() => visibleApplicationStatus('REJECTED', false)).toThrow(
      expect.objectContaining({
        status: 403,
        type: 'application-status-forbidden',
      }) as unknown as Error,
    );
  });

  test('운영진은 지정한 대로, 생략하면 전체를 본다', () => {
    expect(visibleApplicationStatus('PENDING', true)).toBe('PENDING');
    expect(visibleApplicationStatus(undefined, true)).toBeUndefined();
  });
});

describe('팀 목록', () => {
  test('신청서가 없는 선수의 포지션은 null로 반환한다', async () => {
    queue = [
      recruitingCompetition,
      [{ id: TEAM, name: '1팀' }],
      [{ teamId: TEAM, playerCode: 'PLR_1', position: null, riotName: 'a', riotNameTag: 'KR1' }],
    ];
    const [saved] = await service.listTeams(GUILD, COMPETITION);
    expect(saved.roster[0].position).toBeNull();
  });

  test('같은 포지션 선수들도 팀 목록에 모두 유지된다', async () => {
    const members = [
      { teamId: TEAM, playerCode: 'PLR_1', position: 'JUG', riotName: 'a', riotNameTag: 'KR1' },
      { teamId: TEAM, playerCode: 'PLR_2', position: 'JUG', riotName: 'b', riotNameTag: 'KR1' },
    ];
    queue = [recruitingCompetition, [{ id: TEAM, name: '1팀' }], members];
    const [saved] = await service.listTeams(GUILD, COMPETITION);
    expect(saved.roster).toEqual(members.map(({ teamId: _teamId, ...member }) => member));
  });

  test('로스터는 TOP·JUG·MID·ADC·SUP 순으로 나온다', async () => {
    queue = [
      recruitingCompetition,
      [{ id: TEAM, name: '1팀' }],
      [
        { teamId: TEAM, playerCode: 'PLR_3', position: 'SUP', riotName: 'c', riotNameTag: 'KR1' },
        { teamId: TEAM, playerCode: 'PLR_1', position: 'MID', riotName: 'b', riotNameTag: 'KR1' },
        { teamId: TEAM, playerCode: 'PLR_2', position: 'TOP', riotName: 'a', riotNameTag: 'KR1' },
      ],
    ];
    const [saved] = await service.listTeams(GUILD, COMPETITION);
    expect(saved.roster.map((member) => member.position)).toEqual(['TOP', 'MID', 'SUP']);
  });

  test('팀마다 상대를 가리지 않은 전체 전적이 붙는다', async () => {
    queue = [
      recruitingCompetition,
      [
        { id: TEAM, name: '1팀' },
        { id: 6, name: '2팀' },
      ],
      [],
      [
        {
          competitionId: COMPETITION,
          customMatchId: 'm1',
          gameType: '2',
          date: new Date(),
          blueTeamId: TEAM,
          redTeamId: 6,
        },
        {
          competitionId: COMPETITION,
          customMatchId: 'm2',
          gameType: '3',
          date: new Date(),
          blueTeamId: 6,
          redTeamId: TEAM,
        },
      ],
      [
        { customMatchId: 'm1', gameTeam: 'blue', won: true, kill: 1, death: 1, assist: 1 },
        { customMatchId: 'm1', gameTeam: 'red', won: false, kill: 1, death: 1, assist: 1 },
        { customMatchId: 'm2', gameTeam: 'blue', won: true, kill: 1, death: 1, assist: 1 },
        { customMatchId: 'm2', gameTeam: 'red', won: false, kill: 1, death: 1, assist: 1 },
      ],
    ];
    const [first, second] = await service.listTeams(GUILD, COMPETITION);

    expect(first.records).toEqual({
      scrim: { games: 1, win: 1, lose: 0 },
      preliminary: { games: 1, win: 0, lose: 1 },
      main: { games: 0, win: 0, lose: 0 },
    });
    expect(second.records).toEqual({
      scrim: { games: 1, win: 0, lose: 1 },
      preliminary: { games: 1, win: 1, lose: 0 },
      main: { games: 0, win: 0, lose: 0 },
    });
  });

  test('귀속된 경기가 없는 팀은 0판으로 남는다', async () => {
    queue = [recruitingCompetition, [{ id: TEAM, name: '1팀' }], [], []];
    const [team] = await service.listTeams(GUILD, COMPETITION);

    expect(team.records).toEqual({
      scrim: { games: 0, win: 0, lose: 0 },
      preliminary: { games: 0, win: 0, lose: 0 },
      main: { games: 0, win: 0, lose: 0 },
    });
  });
});

describe('대회 순위표', () => {
  test('팀 목록과 귀속 경기를 합쳐 유형별 순위를 낸다', async () => {
    queue = [
      recruitingCompetition,
      [
        { competitionId: COMPETITION, id: TEAM, name: '1팀' },
        { competitionId: COMPETITION, id: 6, name: '2팀' },
      ],
      [
        {
          competitionId: COMPETITION,
          customMatchId: 'm1',
          gameType: '2',
          date: new Date(),
          blueTeamId: TEAM,
          redTeamId: 6,
        },
      ],
      [
        { customMatchId: 'm1', gameTeam: 'blue', won: true, kill: 20, death: 5, assist: 10 },
        { customMatchId: 'm1', gameTeam: 'red', won: false, kill: 5, death: 20, assist: 5 },
      ],
    ];
    const { scrim, main } = await service.getStandings(GUILD, COMPETITION);

    expect(scrim.map((team) => [team.name, team.rank, team.winRate, team.avgKda])).toEqual([
      ['1팀', 1, 100, 6],
      ['2팀', 2, 0, 0.5],
    ]);
    expect(main.every((team) => team.games === 0)).toBe(true);
  });
});

describe('대회 경기 목록', () => {
  const matchRow = (extra: Record<string, unknown> = {}) => ({
    customMatchId: 'm1',
    gameType: '2',
    date: new Date('2026-08-01T00:00:00Z'),
    blueTeamId: TEAM,
    redTeamId: 6,
    blueTeamName: '1팀',
    redTeamName: '2팀',
    ...extra,
  });
  const participant = (gameTeam: string, gameResult: string, timePlayed: number) => ({
    customMatchId: 'm1',
    gameTeam,
    gameResult,
    timePlayed,
    playerCode: `PLR_${gameTeam}`,
    riotName: gameTeam,
    riotNameTag: 'KR1',
  });

  test('팀 이름·승자 팀·경기 길이가 붙는다', async () => {
    queue = [
      recruitingCompetition,
      [matchRow()],
      [participant('blue', '패', 1800), participant('red', '승', 1802)],
    ];
    const [match] = await service.listMatches(GUILD, COMPETITION, false);

    expect(match).toMatchObject({
      blueTeamName: '1팀',
      redTeamName: '2팀',
      winnerTeamId: 6,
      gameLength: 1802,
    });
    expect(match.blue.map((player) => player.playerCode)).toEqual(['PLR_blue']);
  });

  test('용병전 진영은 팀 이름이 없고, 그 쪽이 이기면 승자도 없다', async () => {
    queue = [
      recruitingCompetition,
      [matchRow({ redTeamId: null, redTeamName: null })],
      [participant('blue', '패', 1500), participant('red', '승', 1500)],
    ];
    const [match] = await service.listMatches(GUILD, COMPETITION, false);

    expect(match).toMatchObject({ redTeamName: null, winnerTeamId: null, gameLength: 1500 });
  });

  test('참가자가 없으면 경기 길이는 비운다', async () => {
    queue = [recruitingCompetition, [matchRow()], []];
    const [match] = await service.listMatches(GUILD, COMPETITION, false);

    expect(match).toMatchObject({ gameLength: null, winnerTeamId: null });
  });
});
