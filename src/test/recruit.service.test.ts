import { describe, expect, jest, test } from '@jest/globals';
import { RecruitDetail } from '../types/recruit.js';

jest.unstable_mockModule('../database/connectionPool.js', () => ({ db: {} }));

const { configChanges, progressOf, resolveConfig, timeNotice } = await import(
  '../services/recruit.service.js'
);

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

describe('progressOf', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const confirmDate = new Date('2026-12-18T11:00:00Z');
  const open = { closeDate: new Date('2026-12-18T18:00:00Z'), confirmDate, endMatchId: null };

  test('1팀이 다 차 있으면 확정, 빈자리가 남으면 확정이 풀린다', () => {
    expect(progressOf(open, true, now)).toEqual({ status: 'CONFIRMED', confirmDate });
    expect(progressOf(open, false, now)).toEqual({ status: 'OPEN', confirmDate: null });
  });

  test('리플로 종료됐으면 빈자리가 있었어도 확정 시각을 보여 준다', () => {
    const ended = { ...open, closeDate: now, endMatchId: 'm1' };
    expect(progressOf(ended, false, now)).toEqual({ status: 'ENDED', confirmDate });
    expect(progressOf({ ...ended, endMatchId: null }, false, now).confirmDate).toBeNull();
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
