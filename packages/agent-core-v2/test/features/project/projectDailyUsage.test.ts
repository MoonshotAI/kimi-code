import { describe, expect, it } from 'vitest';

import {
  type DayTokens,
  dayNamer,
  emptyTokens,
  fitToTotal,
  QUARTER_MS,
  sumByDay,
} from '#/features/project/projectDailyUsage';

const tokens = (input: number, cacheRead = 0): DayTokens => ({ ...emptyTokens(), input, cacheRead });
const at = (iso: string) => Math.floor(Date.parse(iso) / QUARTER_MS);

describe('usage by local day', () => {
  it('puts the quarter hours around midnight on the local day they belong to', () => {
    const { dayOf } = dayNamer('Asia/Shanghai');
    const days = sumByDay(
      [
        [at('2026-12-24T15:45:00Z'), tokens(1)], // 23:45 on the 24th in Shanghai
        [at('2026-12-24T16:00:00Z'), tokens(2)], // midnight, the 25th
      ],
      dayOf,
    );
    expect(Object.fromEntries([...days].map(([day, value]) => [day, value.input]))).toEqual({
      '2026-12-24': 1,
      '2026-12-25': 2,
    });
  });

  it('keeps a day of 23 hours whole when the clocks go forward', () => {
    const { dayOf } = dayNamer('Europe/Berlin');
    const days = sumByDay(
      [
        [at('2026-03-28T23:00:00Z'), tokens(1)], // 00:00 CET on the 29th
        [at('2026-03-29T21:45:00Z'), tokens(2)], // 23:45 CEST on the 29th
        [at('2026-03-29T22:00:00Z'), tokens(4)], // 00:00 on the 30th
      ],
      dayOf,
    );
    expect(days.get('2026-03-29')?.input).toBe(3);
    expect(days.get('2026-03-30')?.input).toBe(4);
  });

  it('falls back to the engine time zone for an unknown name', () => {
    expect(dayNamer('Not/AZone').timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('makes the days add up to the total, kind by kind', () => {
    const days = new Map([
      ['2026-12-23', tokens(10, 300)],
      ['2026-12-24', tokens(20, 0)],
    ]);
    const fitted = fitToTotal(days, { input: 31, output: 5, cacheCreation: 0, cacheRead: 300 }, '2026-12-25');
    const sum = (kind: keyof DayTokens) => [...fitted.values()].reduce((total, day) => total + day[kind], 0);
    expect([sum('input'), sum('output'), sum('cacheRead')]).toEqual([31, 5, 300]);
    expect(fitted.get('2026-12-23')?.cacheRead).toBe(300);
    expect(fitted.has('2026-12-25')).toBe(false);
    expect(fitToTotal(new Map(), tokens(7), '2026-12-25').get('2026-12-25')?.input).toBe(7);
  });
});
