import { describe, it, expect } from 'vitest';

import {
  formatDuration,
  formatTokenCount,
  quotaUsageRows,
  renderProgressBar,
  ratioSeverity,
  safeUsageRatio,
  usagePercent,
  usagePercentFromRatio,
} from '#/utils/usage/usage-format';

describe('formatDuration', () => {
  it('formats days/hours/minutes', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(45)).toBe('45s');
    expect(formatDuration(90)).toBe('1m');
    expect(formatDuration(3600)).toBe('1h');
    expect(formatDuration(3661)).toBe('1h 1m');
    expect(formatDuration(86_400 + 7200 + 600)).toBe('1d 2h 10m');
  });
});

describe('formatTokenCount', () => {
  it('passes small values through unchanged', () => {
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(1)).toBe('1');
    expect(formatTokenCount(999)).toBe('999');
  });

  it('switches to k at 1024 and trims a redundant ".0"', () => {
    expect(formatTokenCount(1_000)).toBe('1000');
    expect(formatTokenCount(1_024)).toBe('1k');
    expect(formatTokenCount(1_536)).toBe('1.5k');
    expect(formatTokenCount(2_048)).toBe('2k');
  });

  it('rounds k values to 1 decimal', () => {
    expect(formatTokenCount(50_552)).toBe('49.4k');
    expect(formatTokenCount(262_144)).toBe('256k');
  });

  it('rounds k values at or above 100k to whole k', () => {
    expect(formatTokenCount(102_400)).toBe('100k');
    expect(formatTokenCount(999_999)).toBe('977k');
  });

  it('switches to M at 1024*1024', () => {
    expect(formatTokenCount(1_048_576)).toBe('1M');
    expect(formatTokenCount(1_572_864)).toBe('1.5M');
    expect(formatTokenCount(10_485_760)).toBe('10M');
  });

  it('clamps negatives and NaN to 0', () => {
    expect(formatTokenCount(-1)).toBe('0');
    expect(formatTokenCount(Number.NaN)).toBe('0');
    expect(formatTokenCount(Number.POSITIVE_INFINITY)).toBe('0');
  });
});

describe('usagePercent', () => {
  it('returns 0 for zero usage', () => {
    expect(usagePercent(0, 1000)).toBe(0);
  });

  it('ceil-guarantees at least 1% for any non-zero usage', () => {
    expect(usagePercent(4, 10_000)).toBe(1);
  });

  it('ceils fractional percentages', () => {
    expect(usagePercent(427, 1000)).toBe(43);
    expect(usagePercent(992, 1000)).toBe(100);
  });

  it('clamps to 100 when used meets or exceeds max', () => {
    expect(usagePercent(1000, 1000)).toBe(100);
    expect(usagePercent(1200, 1000)).toBe(100);
  });

  it('returns 0 for a non-positive or non-finite max', () => {
    expect(usagePercent(500, 0)).toBe(0);
    expect(usagePercent(500, -1)).toBe(0);
    expect(usagePercent(500, Number.NaN)).toBe(0);
  });
});

describe('usagePercentFromRatio', () => {
  it('coerces NaN to 0', () => {
    expect(usagePercentFromRatio(Number.NaN)).toBe(0);
  });

  it('returns 0 for zero usage', () => {
    expect(usagePercentFromRatio(0)).toBe(0);
  });

  it('ceil-guarantees at least 1% for any non-zero ratio', () => {
    expect(usagePercentFromRatio(0.004)).toBe(1);
  });

  it('ceils fractional percentages and clamps above 100', () => {
    expect(usagePercentFromRatio(0.427)).toBe(43);
    expect(usagePercentFromRatio(1.5)).toBe(100);
  });
});

describe('renderProgressBar', () => {
  it('empty bar at ratio 0', () => {
    expect(renderProgressBar(0, 10)).toBe('░'.repeat(10));
  });
  it('full bar at ratio 1', () => {
    expect(renderProgressBar(1, 10)).toBe('█'.repeat(10));
  });
  it('half bar at ratio 0.5', () => {
    expect(renderProgressBar(0.5, 10)).toBe('█'.repeat(5) + '░'.repeat(5));
  });
  it('clamps ratios outside [0,1]', () => {
    expect(renderProgressBar(-1, 8)).toBe('░'.repeat(8));
    expect(renderProgressBar(2, 8)).toBe('█'.repeat(8));
  });
  it('coerces NaN to 0', () => {
    expect(renderProgressBar(Number.NaN, 6)).toBe('░'.repeat(6));
  });
});

describe('safeUsageRatio', () => {
  it('matches footer context usage clamping semantics', () => {
    expect(safeUsageRatio(Number.NaN)).toBe(0);
    expect(safeUsageRatio(-1)).toBe(0);
    expect(safeUsageRatio(0.427)).toBe(0.427);
    expect(safeUsageRatio(1.5)).toBe(1);
  });
});

describe('ratioSeverity', () => {
  it('green below 0.5', () => {
    expect(ratioSeverity(0)).toBe('ok');
    expect(ratioSeverity(0.49)).toBe('ok');
  });
  it('yellow in [0.5, 0.85)', () => {
    expect(ratioSeverity(0.5)).toBe('warn');
    expect(ratioSeverity(0.7)).toBe('warn');
    expect(ratioSeverity(0.849)).toBe('warn');
  });
  it('red at or above 0.85', () => {
    expect(ratioSeverity(0.85)).toBe('danger');
    expect(ratioSeverity(1)).toBe('danger');
  });
});

describe('quotaUsageRows', () => {
  it('renders one row per window the backend served, in payload order', () => {
    const rows = quotaUsageRows({
      usages: {
        limit5h: { usedRatio: 0.3, resetAt: '2026-09-11T18:00:00Z' },
        limit7d: { usedRatio: 0.2, resetAt: '2026-09-17T00:00:00Z' },
        monthTotal: { usedRatio: 0.4, resetAt: '2026-10-01T00:00:00Z' },
        monthCode: { usedRatio: 0.25 },
      },
      extraUsage: null,
    });
    expect(rows).toEqual([
      { name: '5h limit', usedRatio: 0.3, resetAt: '2026-09-11T18:00:00Z', breakdown: undefined },
      { name: 'Weekly limit', usedRatio: 0.2, resetAt: '2026-09-17T00:00:00Z', breakdown: undefined },
      {
        name: 'Monthly limit',
        usedRatio: 0.4,
        resetAt: '2026-10-01T00:00:00Z',
        breakdown: { kimiRatio: 0.15, codeRatio: 0.25 },
      },
    ]);
  });

  it('skips entries the backend omitted', () => {
    expect(quotaUsageRows({ usages: {}, extraUsage: null })).toEqual([]);
    expect(
      quotaUsageRows({
        usages: { monthTotal: { usedRatio: 0.4 } },
        extraUsage: null,
      }),
    ).toEqual([
      {
        name: 'Monthly limit',
        usedRatio: 0.4,
        resetAt: undefined,
        breakdown: { kimiRatio: 0.4, codeRatio: 0 },
      },
    ]);
  });

  it('clamps the kimi share against float noise and over-100 code shares', () => {
    const rows = quotaUsageRows({
      usages: {
        monthTotal: { usedRatio: 0.2 },
        monthCode: { usedRatio: 0.25 },
      },
      extraUsage: null,
    });
    expect(rows[0]?.breakdown).toEqual({ kimiRatio: 0, codeRatio: 0.25 });
  });
});
