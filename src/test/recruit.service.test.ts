import { describe, expect, jest, test } from '@jest/globals';

jest.unstable_mockModule('../database/connectionPool.js', () => ({ db: {} }));

const { configChanges, resolveConfig } = await import('../services/recruit.service.js');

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

  test('20·40명 내전은 판수를 받지 않고, 인원을 생략하면 10명이다', () => {
    const { series: _series, ...noSeries } = custom;
    const bracket = { ...noSeries, customSize: 20 };
    expect(resolveConfig(bracket, bracket)).toMatchObject({ customSize: 20, series: null });
    expect(() =>
      resolveConfig({ ...custom, customSize: 40 }, { ...custom, customSize: 40 }),
    ).toThrow('series is not allowed');
    expect(resolveConfig(custom, custom).customSize).toBe(10);
    expect(() => resolveConfig(noSeries, noSeries)).toThrow('series is required');
    expect(resolveConfig({ ...custom, customSize: 20 }, { customSize: 20 }).series).toBeNull();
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
