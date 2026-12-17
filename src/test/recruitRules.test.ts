import { describe, expect, test } from '@jest/globals';
import {
  closeDateOf,
  dueOccurrence,
  fillsFirstTeam,
  isStartDateAllowed,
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

describe('placeEntry — 포지션 선택 내전', () => {
  test('1팀 빈 라인에 들어간다', () => {
    expect(placeEntry(laneCustom, { teamCount: 1, waitOpen: false }, [], 'MID')).toEqual({
      ok: true,
      teamNo: 1,
      waitOpen: false,
      promoteWaitTo: null,
    });
  });

  test('1팀의 한 라인이 차면 대기 칸이 열리고, 1팀이 덜 찼어도 그 라인은 대기로 간다', () => {
    const state = { teamCount: 1, waitOpen: false };
    const one = [seat(1, 'MID')];
    expect(placeEntry(laneCustom, state, one, 'TOP')).toMatchObject({ teamNo: 1, waitOpen: false });
    expect(placeEntry(laneCustom, state, one, 'MID')).toMatchObject({ teamNo: 1, waitOpen: true });
    const two = [...one, seat(1, 'MID')];
    expect(placeEntry(laneCustom, state, two, 'MID')).toEqual({
      ok: true,
      teamNo: null,
      waitOpen: true,
      promoteWaitTo: null,
    });
    const waiting = [...two, seat(null, 'MID'), seat(null, 'MID')];
    expect(placeEntry(laneCustom, state, waiting, 'MID')).toEqual({
      ok: false,
      error: 'recruit-lane-full',
    });
    expect(placeEntry(laneCustom, state, waiting, 'TOP')).toMatchObject({ ok: true, teamNo: 1 });
  });

  test('1팀이 차면 대기 칸으로 가고, 대기 칸의 라인이 차면 막는다', () => {
    const entries = [...fullTeam(1), seat(null, 'TOP')];
    const state = { teamCount: 1, waitOpen: true };
    expect(placeEntry(laneCustom, state, entries, 'TOP')).toMatchObject({ ok: true, teamNo: null });
    expect(placeEntry(laneCustom, state, [...entries, seat(null, 'TOP')], 'TOP')).toEqual({
      ok: false,
      error: 'recruit-lane-full',
    });
  });

  test('대기 칸이 다 차면 다음 번호 팀으로 확정된다', () => {
    const wait = fullTeam(null).slice(1);
    const result = placeEntry(
      laneCustom,
      { teamCount: 1, waitOpen: true },
      [...fullTeam(1), ...wait],
      'TOP',
    );
    expect(result).toEqual({ ok: true, teamNo: null, waitOpen: true, promoteWaitTo: 2 });
  });

  test('빈자리가 있는 낮은 번호 팀부터 채운다', () => {
    const team1 = fullTeam(1);
    const team2 = fullTeam(2).filter((e, i) => !(e.lane === 'SUP' && i === 9));
    const result = placeEntry(
      laneCustom,
      { teamCount: 2, waitOpen: true },
      [...team1, ...team2],
      'SUP',
    );
    expect(result).toMatchObject({ ok: true, teamNo: 2 });
  });
});

describe('placeEntry — 내전 인원', () => {
  const state = (teamCount: number) => ({ teamCount, waitOpen: true });
  const teams = (count: number) => Array.from({ length: count }, (_, i) => fullTeam(i + 1)).flat();

  test.each([
    [10, 1],
    [20, 2],
    [40, 4],
  ])('%i명은 %i팀까지만 생기고 그 뒤의 대기는 팀이 되지 않는다', (size, max) => {
    ['LANE', 'FREE'].forEach((mode) => {
      const layout = customOf(mode, size);
      const nineWaiting = fullTeam(null).slice(1);
      if (max > 1) {
        expect(
          placeEntry(layout, state(max - 1), [...teams(max - 1), ...nineWaiting], 'TOP'),
        ).toMatchObject({ ok: true, teamNo: null, promoteWaitTo: max });
      }
      expect(placeEntry(layout, state(max), [...teams(max), ...nineWaiting], 'TOP')).toMatchObject({
        ok: true,
        teamNo: null,
        promoteWaitTo: null,
      });
      expect(placeEntry(layout, state(max), [...teams(max), ...fullTeam(null)], 'TOP')).toEqual({
        ok: false,
        error: 'recruit-full',
      });
    });
  });

  test('인원이 없는 내전은 10명으로 본다', () => {
    expect(layoutOf({ recruitType: 'CUSTOM', positionMode: 'FREE', aramSize: null }).maxTeams).toBe(
      1,
    );
  });
});

describe('placeEntry — 그 밖의 종류', () => {
  test('수동 내전은 라인 없이 10명, 다 차면 대기 칸이 열린다', () => {
    const nine = Array.from({ length: 9 }, () => seat(1, null));
    expect(placeEntry(freeCustom, { teamCount: 1, waitOpen: false }, nine, null)).toMatchObject({
      ok: true,
      teamNo: 1,
      waitOpen: true,
    });
  });

  test('자랭은 5명이 차면 끝이다', () => {
    const four = Array.from({ length: 4 }, () => seat(1, null));
    expect(placeEntry(flex, { teamCount: 1, waitOpen: false }, four, null)).toMatchObject({
      ok: true,
      teamNo: 1,
      waitOpen: false,
    });
    expect(
      placeEntry(flex, { teamCount: 1, waitOpen: false }, [...four, seat(1, null)], null),
    ).toEqual({ ok: false, error: 'recruit-full' });
  });

  test('칼바람 10인은 10명까지', () => {
    const ten = Array.from({ length: 10 }, () => seat(1, null));
    expect(placeEntry(aram10, { teamCount: 1, waitOpen: false }, ten, null)).toEqual({
      ok: false,
      error: 'recruit-full',
    });
  });
});

describe('fillsFirstTeam', () => {
  test('1팀 마지막 자리를 채우면 참', () => {
    const nine = fullTeam(1).slice(1);
    expect(fillsFirstTeam(laneCustom, nine, 1, 'TOP')).toBe(true);
    expect(fillsFirstTeam(laneCustom, nine.slice(1), 1, 'TOP')).toBe(false);
  });

  test('대기나 2팀에 들어가는 건 확정이 아니다', () => {
    expect(fillsFirstTeam(freeCustom, fullTeam(1), null, null)).toBe(false);
    expect(fillsFirstTeam(laneCustom, [...fullTeam(1), ...fullTeam(2).slice(1)], 2, 'TOP')).toBe(
      false,
    );
  });

  test('자랭은 5명, 칼바람 10인은 10명에서 찬다', () => {
    const four = Array.from({ length: 4 }, () => seat(1, null));
    expect(fillsFirstTeam(flex, four, 1, null)).toBe(true);
    expect(fillsFirstTeam(aram10, four, 1, null)).toBe(false);
  });
});

describe('opensWait', () => {
  test('라인이 있으면 그 라인이, 없으면 1팀 전체가 차야 열린다. 자랭·칼바람은 열리지 않는다', () => {
    expect(opensWait(laneCustom, [seat(1, 'TOP'), seat(1, 'TOP')], 'TOP')).toBe(true);
    expect(opensWait(laneCustom, [seat(1, 'TOP'), seat(1, 'TOP')], 'MID')).toBe(false);
    const ten = Array.from({ length: 10 }, () => seat(1, null));
    expect(opensWait(freeCustom, ten.slice(1), null)).toBe(false);
    expect(opensWait(freeCustom, ten, null)).toBe(true);
    expect(opensWait(aram10, ten, null)).toBe(false);
    expect(opensWait(flex, ten.slice(5), null)).toBe(false);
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
  test('팀 안에서 빈 라인으로만 바꾸고, 비운 라인에는 대기의 같은 라인 사람이 올라온다', () => {
    const team = fullTeam(1).filter((e) => e.lane !== 'TOP' || e.id % 2 === 0);
    const me = team.find((e) => e.lane === 'MID') as SeatedEntry;
    const waitMid = seat(null, 'MID');
    const plan = planLaneChange(laneCustom, 1, [...team, waitMid], me, 'TOP');
    expect(plan).toEqual({ ok: true, teamNo: 1, promote: waitMid });
  });

  test('바꿀 라인이 찼으면 막는다. 다른 팀 빈자리로 옮기지 않는다', () => {
    const team1 = fullTeam(1);
    const team2 = fullTeam(2).filter((e) => e.lane !== 'TOP' || e.id % 2 === 0);
    const me = team1.find((e) => e.lane === 'MID') as SeatedEntry;
    expect(planLaneChange(laneCustom, 2, [...team1, ...team2], me, 'TOP')).toEqual({
      ok: false,
      error: 'recruit-lane-full',
    });
  });

  test('대기에서 바꾼 라인에 팀 빈자리가 있으면 그 팀으로 올라간다', () => {
    const team = fullTeam(1).filter((e) => e.lane !== 'SUP' || e.id % 2 === 0);
    const me = seat(null, 'MID');
    expect(planLaneChange(laneCustom, 1, [...team, me], me, 'SUP')).toEqual({
      ok: true,
      teamNo: 1,
      promote: null,
    });
  });

  test('대기에서 올라갈 때는 빈자리가 있는 가장 낮은 번호 팀으로 간다. 대기 칸의 그 라인이 차 있어도 된다', () => {
    const team1 = fullTeam(1).filter((e) => e.lane !== 'ADC' || e.id % 2 === 0);
    const team2 = fullTeam(2).filter((e) => e.lane !== 'ADC' || e.id % 2 === 0);
    const me = seat(null, 'MID');
    const wait = [seat(null, 'ADC'), seat(null, 'ADC'), me];
    expect(planLaneChange(laneCustom, 2, [...team2, ...team1, ...wait], me, 'ADC')).toEqual({
      ok: true,
      teamNo: 1,
      promote: null,
    });
  });

  test('대기 칸 안에서도 바꿀 라인이 찼으면 막는다', () => {
    const me = seat(null, 'MID');
    const wait = [seat(null, 'TOP'), seat(null, 'TOP'), me];
    expect(planLaneChange(laneCustom, 1, [...fullTeam(1), ...wait], me, 'TOP')).toEqual({
      ok: false,
      error: 'recruit-lane-full',
    });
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
  test('KST 오늘~모레, 지금 이후만 된다', () => {
    expect(isStartDateAllowed(new Date('2026-12-05T05:00:00.000Z'), now)).toBe(false);
    expect(isStartDateAllowed(new Date('2026-12-07T14:59:00.000Z'), now)).toBe(true);
    expect(isStartDateAllowed(new Date('2026-12-07T15:00:00.000Z'), now)).toBe(false);
  });
  test('시각 모집은 시작 + 6시간, 모바시는 만든 시각 + 6시간', () => {
    const start = new Date('2026-12-05T12:00:00.000Z');
    expect(closeDateOf('TIME', start, now).toISOString()).toBe('2026-12-05T18:00:00.000Z');
    expect(closeDateOf('MOBASI', null, now).toISOString()).toBe('2026-12-05T12:00:00.000Z');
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
