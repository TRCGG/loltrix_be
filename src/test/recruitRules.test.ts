import { describe, expect, test } from '@jest/globals';
import {
  closeDateAfter,
  dueOccurrence,
  hasOpenSeat,
  isAllFull,
  isDateAllowed,
  isTierEligible,
  layoutOf,
  nextOccurrence,
  normalizeLane,
  opensWait,
  pickPromotion,
  placeEntry,
  planLaneChange,
  SeatedEntry,
} from '../services/recruitRules.js';

const LANES = ['TOP', 'JUG', 'MID', 'ADC', 'SUP'];
const customOf = (positionMode: string, customSize: number) =>
  layoutOf({ recruitType: 'CUSTOM', positionMode, aramSize: null, customSize });
const laneCustom = customOf('LANE', 20);
const freeCustom = customOf('FREE', 20);
const flex = layoutOf({ recruitType: 'FLEX', positionMode: null, aramSize: null });
const aram10 = layoutOf({ recruitType: 'ARAM', positionMode: null, aramSize: 10 });

let nextId = 1;
const seat = (teamNo: number | null, lane: string | null): SeatedEntry => {
  const id = nextId;
  nextId += 1;
  return { id, teamNo, lane, seq: id };
};
const fullTeam = (teamNo: number | null) =>
  LANES.flatMap((lane) => [seat(teamNo, lane), seat(teamNo, lane)]);

const seats = (teamNo: number | null, count: number, lane: string | null = null) =>
  Array.from({ length: count }, () => seat(teamNo, lane));
const fullTeams = (count: number) =>
  Array.from({ length: count }, (_, i) => fullTeam(i + 1)).flat();

describe('placeEntry', () => {
  test('포지션 선택은 라인마다 낮은 번호 팀부터 채우고, 모든 팀의 그 라인이 차야 대기로 간다', () => {
    expect(placeEntry(laneCustom, [], 'TOP')).toEqual({ ok: true, teamNo: 1 });
    const two = seats(1, 2, 'TOP');
    expect(placeEntry(laneCustom, two, 'TOP')).toEqual({ ok: true, teamNo: 2 });
    expect(placeEntry(laneCustom, two, 'MID')).toEqual({ ok: true, teamNo: 1 });
    const four = [...two, ...seats(2, 2, 'TOP')];
    expect(placeEntry(laneCustom, four, 'TOP')).toEqual({ ok: true, teamNo: null });
    expect(placeEntry(laneCustom, four, 'MID')).toEqual({ ok: true, teamNo: 1 });
  });

  test('대기는 라인당 2명이고, 차면 그 라인만 막는다', () => {
    const entries = [...seats(1, 2, 'TOP'), ...seats(2, 2, 'TOP'), ...seats(null, 2, 'TOP')];
    expect(placeEntry(laneCustom, entries, 'TOP')).toEqual({
      ok: false,
      error: 'recruit-lane-full',
    });
    expect(placeEntry(laneCustom, entries, 'JUG')).toEqual({ ok: true, teamNo: 1 });
  });

  test('앞 팀에 난 빈자리부터 채운다', () => {
    const entries = [...seats(1, 9), ...seats(2, 3)];
    expect(placeEntry(freeCustom, entries, null)).toEqual({ ok: true, teamNo: 1 });
  });

  test.each([
    [10, 1],
    [20, 2],
    [40, 4],
  ])('%i명은 %i팀이 다 찬 뒤 대기 10명까지 받는다', (size, count) => {
    ['LANE', 'FREE'].forEach((mode) => {
      const layout = customOf(mode, size);
      const full = fullTeams(count);
      expect(placeEntry(layout, full.slice(0, -1), 'SUP')).toEqual({ ok: true, teamNo: count });
      const nineWaiting = fullTeam(null).slice(1);
      expect(placeEntry(layout, [...full, ...nineWaiting], 'TOP')).toEqual({
        ok: true,
        teamNo: null,
      });
      expect(placeEntry(layout, [...full, ...fullTeam(null)], 'TOP')).toEqual({
        ok: false,
        error: 'recruit-full',
      });
    });
  });

  test('인원이 없는 내전은 10명으로 본다', () => {
    const layout = layoutOf({ recruitType: 'CUSTOM', positionMode: 'FREE', aramSize: null });
    expect(layout.teamCount).toBe(1);
  });

  test('자랭은 5명, 칼바람 10인은 10명에서 끝나고 대기가 없다', () => {
    expect(placeEntry(flex, seats(1, 4), null)).toEqual({ ok: true, teamNo: 1 });
    expect(placeEntry(flex, seats(1, 5), null)).toEqual({ ok: false, error: 'recruit-full' });
    expect(placeEntry(aram10, seats(1, 9), null)).toEqual({ ok: true, teamNo: 1 });
    expect(placeEntry(aram10, seats(1, 10), null)).toEqual({ ok: false, error: 'recruit-full' });
  });
});

describe('isAllFull', () => {
  test('모든 팀이 차야 하고 대기는 세지 않는다', () => {
    expect(isAllFull(laneCustom, fullTeams(1))).toBe(false);
    expect(isAllFull(freeCustom, [...fullTeams(2).slice(1), ...seats(null, 1)])).toBe(false);
    expect(isAllFull(laneCustom, fullTeams(2))).toBe(true);
    expect(isAllFull(flex, seats(1, 5))).toBe(true);
    expect(isAllFull(aram10, seats(1, 5))).toBe(false);
  });
});

describe('hasOpenSeat', () => {
  test('어느 라인이든 팀이나 대기에 자리가 하나라도 있으면 들어갈 수 있다', () => {
    const topWaitFull = [...fullTeams(2), ...seats(null, 2, 'TOP')];
    expect(hasOpenSeat(laneCustom, topWaitFull)).toBe(true);
    const waitFull = [...fullTeams(2), ...LANES.flatMap((lane) => seats(null, 2, lane))];
    expect(hasOpenSeat(laneCustom, waitFull)).toBe(false);
    expect(hasOpenSeat(freeCustom, [...fullTeams(2), ...seats(null, 9)])).toBe(true);
    expect(hasOpenSeat(freeCustom, [...fullTeams(2), ...seats(null, 10)])).toBe(false);
    expect(hasOpenSeat(flex, seats(1, 4))).toBe(true);
    expect(hasOpenSeat(flex, seats(1, 5))).toBe(false);
  });
});

describe('opensWait', () => {
  test('라인이 있으면 모든 팀의 그 라인이, 없으면 정원이 차야 열린다. 자랭·칼바람은 열리지 않는다', () => {
    const four = [...seats(1, 2, 'TOP'), ...seats(2, 2, 'TOP')];
    expect(opensWait(laneCustom, four.slice(1), 'TOP')).toBe(false);
    expect(opensWait(laneCustom, four, 'TOP')).toBe(true);
    expect(opensWait(laneCustom, four, 'MID')).toBe(false);
    expect(opensWait(freeCustom, [...seats(1, 10), ...seats(2, 9)], null)).toBe(false);
    expect(opensWait(freeCustom, [...seats(1, 10), ...seats(2, 10)], null)).toBe(true);
    expect(opensWait(aram10, seats(1, 10), null)).toBe(false);
    expect(opensWait(flex, seats(1, 5), null)).toBe(false);
  });
});

describe('pickPromotion', () => {
  test('대기 칸의 같은 라인 사람이 신청 순서대로 올라온다', () => {
    const early = seat(null, 'MID');
    const late = seat(null, 'MID');
    const other = seat(null, 'TOP');
    expect(pickPromotion(laneCustom, [late, other, early], { teamNo: 1, lane: 'MID' })).toBe(early);
  });

  test('같은 라인 대기자가 없으면 빈자리로 둔다', () => {
    expect(pickPromotion(laneCustom, [seat(null, 'TOP')], { teamNo: 1, lane: 'MID' })).toBeNull();
  });

  test('수동 내전은 라인과 관계없이 올라온다', () => {
    const first = seat(null, null);
    expect(pickPromotion(freeCustom, [first, seat(null, null)], { teamNo: 2, lane: null })).toBe(
      first,
    );
  });

  test('대기 칸에서 빠지거나 대기가 없는 종류는 아무도 올라오지 않는다', () => {
    expect(
      pickPromotion(laneCustom, [seat(null, 'MID')], { teamNo: null, lane: 'MID' }),
    ).toBeNull();
    expect(pickPromotion(flex, [seat(null, 'MID')], { teamNo: 1, lane: 'MID' })).toBeNull();
  });
});

describe('planLaneChange', () => {
  const without = (entries: SeatedEntry[], lane: string) => {
    const gone = entries.find((e) => e.lane === lane);
    return entries.filter((e) => e !== gone);
  };
  const laneFull = { ok: false, error: 'recruit-lane-full' };

  test('같은 팀에 빈자리가 있으면 다른 팀보다 먼저 쓰고, 비운 라인에는 대기자가 올라온다', () => {
    const team2 = without(fullTeam(2), 'TOP');
    const me = team2.find((e) => e.lane === 'MID') as SeatedEntry;
    const waitMid = seat(null, 'MID');
    const entries = [...without(fullTeam(1), 'TOP'), ...team2, waitMid];
    expect(planLaneChange(laneCustom, entries, me, 'TOP')).toEqual({
      ok: true,
      teamNo: 2,
      promote: waitMid,
    });
  });

  test('같은 팀의 그 라인이 찼으면 다른 팀의 빈자리로 간다', () => {
    const team1 = fullTeam(1);
    const me = team1.find((e) => e.lane === 'MID') as SeatedEntry;
    const waitMid = seat(null, 'MID');
    const entries = [...team1, ...without(fullTeam(2), 'TOP'), waitMid];
    expect(planLaneChange(laneCustom, entries, me, 'TOP')).toEqual({
      ok: true,
      teamNo: 2,
      promote: waitMid,
    });
  });

  test('모든 팀의 그 라인이 찼으면 막는다. 대기에 자리가 있어도 팀에서 내려가지 않는다', () => {
    const entries = fullTeams(2);
    expect(planLaneChange(laneCustom, entries, entries[0], 'MID')).toEqual(laneFull);
  });

  test('대기에서 바꾼 라인에 팀 빈자리가 있으면 대기 칸의 그 라인이 차 있어도 팀으로 올라간다', () => {
    const me = seat(null, 'MID');
    const entries = [...fullTeam(1), ...without(fullTeam(2), 'ADC'), ...seats(null, 2, 'ADC'), me];
    expect(planLaneChange(laneCustom, entries, me, 'ADC')).toEqual({
      ok: true,
      teamNo: 2,
      promote: null,
    });
  });

  test('팀 빈자리가 없으면 대기 칸 안에서 바꾸고, 그 라인도 찼으면 막는다', () => {
    const me = seat(null, 'MID');
    const entries = [...fullTeams(2), me, seat(null, 'TOP')];
    expect(planLaneChange(laneCustom, entries, me, 'TOP')).toEqual({
      ok: true,
      teamNo: null,
      promote: null,
    });
    expect(planLaneChange(laneCustom, [...entries, seat(null, 'TOP')], me, 'TOP')).toEqual(
      laneFull,
    );
  });
});

describe('normalizeLane', () => {
  const lane = { recruitType: 'CUSTOM', positionMode: 'LANE' };
  test('포지션 선택 내전은 라인 필수, 모르는 라인 불가', () => {
    expect(normalizeLane(lane, undefined)).toEqual({ ok: false, error: 'lane-required' });
    expect(normalizeLane(lane, 'ANY')).toEqual({ ok: false, error: 'lane-invalid' });
    expect(normalizeLane(lane, 'ADC')).toEqual({ ok: true, lane: 'ADC' });
  });
  test('포지션 자유·자동 배정 내전과 자랭·칼바람은 라인을 받지 않는다', () => {
    const flexRecruit = { recruitType: 'FLEX', positionMode: null };
    expect(normalizeLane(flexRecruit, undefined)).toEqual({ ok: true, lane: null });
    expect(normalizeLane(flexRecruit, 'TOP')).toEqual({ ok: false, error: 'lane-not-allowed' });
    expect(normalizeLane({ recruitType: 'CUSTOM', positionMode: 'FREE' }, 'TOP')).toEqual({
      ok: false,
      error: 'lane-not-allowed',
    });
    expect(normalizeLane({ recruitType: 'CUSTOM', positionMode: 'AUTO' }, 'TOP')).toEqual({
      ok: false,
      error: 'lane-not-allowed',
    });
    expect(normalizeLane({ recruitType: 'ARAM', positionMode: null }, undefined)).toEqual({
      ok: true,
      lane: null,
    });
  });
});

describe('isTierEligible', () => {
  const range = { minTier: 'GOLD', maxTier: 'DIAMOND' };
  test('범위 안만 통과한다', () => {
    expect(isTierEligible(range, 'GOLD')).toBe(true);
    expect(isTierEligible(range, 'DIAMOND')).toBe(true);
    expect(isTierEligible(range, 'SILVER')).toBe(false);
    expect(isTierEligible(range, 'MASTER')).toBe(false);
  });
  test('조건이 있으면 티어 없음(언랭·미조회)은 막고, 조건이 없으면 통과한다', () => {
    expect(isTierEligible(range, null)).toBe(false);
    expect(isTierEligible({ minTier: null, maxTier: null }, null)).toBe(true);
  });
});

// 2026-12-05(토) 15:00 KST
const now = new Date('2026-12-05T06:00:00.000Z');

describe('시작 시각·마감', () => {
  test('지금 이후이고 KST 오늘부터 days일 안만 된다', () => {
    expect(isDateAllowed(new Date('2026-12-05T05:00:00.000Z'), now, 3)).toBe(false);
    expect(isDateAllowed(new Date('2026-12-07T14:59:00.000Z'), now, 3)).toBe(true);
    expect(isDateAllowed(new Date('2026-12-07T15:00:00.000Z'), now, 3)).toBe(false);
    // 14일: 12-05(토)부터 12-18(금) 23:59 KST까지
    expect(isDateAllowed(new Date('2026-12-18T14:59:00.000Z'), now, 14)).toBe(true);
    expect(isDateAllowed(new Date('2026-12-18T15:00:00.000Z'), now, 14)).toBe(false);
  });
  test('마감 기본값은 6시간 뒤다', () => {
    const start = new Date('2026-12-05T12:00:00.000Z');
    expect(closeDateAfter(start).toISOString()).toBe('2026-12-05T18:00:00.000Z');
  });
});

describe('정기 내전 회차', () => {
  const daily = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

  test('12시가 지났으면 오늘 21시 회차를 바로 올린다', () => {
    const o = dueOccurrence({ days: daily, startTime: '21:00', lastPostDate: null }, now);
    expect(o?.startDate.toISOString()).toBe('2026-12-05T12:00:00.000Z');
    expect(o?.postDate.toISOString()).toBe('2026-12-05T03:00:00.000Z');
    expect(o?.dateKey).toBe('2026-12-05');
  });

  test('12시 전에는 오늘 21시 회차를 아직 올리지 않는다', () => {
    const morning = new Date('2026-12-05T02:00:00.000Z');
    expect(dueOccurrence({ days: daily, startTime: '21:00', lastPostDate: null }, morning)).toBe(
      null,
    );
  });

  test('12시보다 이른 시작은 전날 12시에 올린다(요일은 시작일 기준)', () => {
    const o = dueOccurrence({ days: ['SUN'], startTime: '01:00', lastPostDate: null }, now);
    expect(o?.startDate.toISOString()).toBe('2026-12-05T16:00:00.000Z');
    expect(o?.dateKey).toBe('2026-12-06');
    expect(dueOccurrence({ days: ['SAT'], startTime: '01:00', lastPostDate: null }, now)).toBe(
      null,
    );
  });

  test('정확히 12:00 시작은 전날 12시에 올리고, 12:30 시작은 그날 12시에 올린다', () => {
    const noon = nextOccurrence({ days: ['SUN'], startTime: '12:00', lastPostDate: null }, now);
    expect(noon?.postDate.toISOString()).toBe('2026-12-05T03:00:00.000Z');
    expect(noon?.startDate.toISOString()).toBe('2026-12-06T03:00:00.000Z');
    expect(dueOccurrence({ days: ['SUN'], startTime: '12:00', lastPostDate: null }, now)).not.toBe(
      null,
    );
    const half = nextOccurrence({ days: ['SUN'], startTime: '12:30', lastPostDate: null }, now);
    expect(half?.postDate.toISOString()).toBe('2026-12-06T03:00:00.000Z');
  });

  test('이미 올린 날의 회차는 다시 올리지 않는다', () => {
    expect(
      dueOccurrence({ days: daily, startTime: '23:00', lastPostDate: '2026-12-05' }, now),
    ).toBe(null);
  });

  test('시작 시각이 지난 회차는 올리지 않는다', () => {
    expect(dueOccurrence({ days: daily, startTime: '14:00', lastPostDate: null }, now)).toBe(null);
  });

  test('요일에 없는 날은 건너뛰고 다음 회차를 찾는다', () => {
    const o = nextOccurrence({ days: ['WED'], startTime: '21:00', lastPostDate: null }, now);
    expect(o?.startDate.toISOString()).toBe('2026-12-09T12:00:00.000Z');
    expect(o?.postDate.toISOString()).toBe('2026-12-09T03:00:00.000Z');
  });
});
