import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedQuota } from '../../../src/renderer/core/api/types';
import {
  MAX_USER_LEVEL,
  extractQuotaResetPercent,
  formatQuotaLabel,
  formatQuotaResetCardRowTitle,
  formatQuotaResetTimestamp,
  formatResetAt,
  isCodeMembershipPlan,
  isFreePlan,
  isQuotaResetBusinessErrorCode,
  moneyParts,
  monthlyBreakdown,
  quotaResetApiLanguage,
  quotaUsageRows,
  shouldShowUpgrade,
  usagePercent,
  usageSeverity,
} from '../../../src/renderer/core/lib/planUsage';

const zhStrings: Record<string, string> = {
  'settings.planUsage.weekLimit': '每周限额',
  'settings.planUsage.hourLimit': '{n} 小时限额',
  'settings.planUsage.monthlyLimit': '每月上限',
  'settings.planUsage.resetsIn': '{duration}后重置',
  'settings.planUsage.resetDone': '已重置',
  'settings.quotaReset.defaultCardName': '额度重置卡',
};

const enStrings: Record<string, string> = {
  'settings.planUsage.resetsIn': 'resets in {duration}',
  'settings.planUsage.resetDone': 'reset',
};

function makeT(strings: Record<string, string>) {
  return (key: string, params?: Record<string, unknown>): string => {
    let out = strings[key] ?? key;
    for (const [k, v] of Object.entries(params ?? {})) out = out.replace(`{${k}}`, String(v));
    return out;
  };
}

const t = makeT(zhStrings);
const tEn = makeT(enStrings);

function quota(partial: Partial<ManagedQuota>): ManagedQuota {
  return { usages: {}, extraUsage: null, ...partial };
}

describe('quotaUsageRows', () => {
  it('renders one row per window the backend served, in payload order', () => {
    const rows = quotaUsageRows(
      quota({
        usages: {
          limit5h: { usedRatio: 0.3, resetAt: '2026-09-11T18:00:00Z' },
          limit7d: { usedRatio: 0.2, resetAt: '2026-09-17T00:00:00Z' },
          monthTotal: { usedRatio: 0.4, resetAt: '2026-10-01T00:00:00Z' },
          monthCode: { usedRatio: 0.25 },
        },
      }),
    );
    expect(rows).toEqual([
      { key: 'limit5h', entry: { usedRatio: 0.3, resetAt: '2026-09-11T18:00:00Z' } },
      { key: 'limit7d', entry: { usedRatio: 0.2, resetAt: '2026-09-17T00:00:00Z' } },
      { key: 'monthTotal', entry: { usedRatio: 0.4, resetAt: '2026-10-01T00:00:00Z' } },
    ]);
  });

  it('skips entries the backend omitted', () => {
    expect(quotaUsageRows(quota({}))).toEqual([]);
    expect(
      quotaUsageRows(quota({ usages: { monthTotal: { usedRatio: 0.4 } } })).map((r) => r.key),
    ).toEqual(['monthTotal']);
  });
});

describe('monthlyBreakdown', () => {
  it('splits the monthly total into kimi and code shares', () => {
    expect(
      monthlyBreakdown(
        quota({
          usages: { monthTotal: { usedRatio: 0.4 }, monthCode: { usedRatio: 0.25 } },
        }),
      ),
    ).toEqual({ totalRatio: 0.4, codeRatio: 0.25, kimiRatio: 0.15 });
  });

  it('returns null when the monthly window is missing', () => {
    expect(monthlyBreakdown(quota({}))).toBeNull();
    expect(monthlyBreakdown(quota({ usages: { limit7d: { usedRatio: 0.2 } } }))).toBeNull();
  });

  it('clamps the kimi share against float noise and over-100 code shares', () => {
    expect(
      monthlyBreakdown(
        quota({
          usages: { monthTotal: { usedRatio: 0.2 }, monthCode: { usedRatio: 1.4 } },
        }),
      ),
    ).toEqual({ totalRatio: 0.2, codeRatio: 1, kimiRatio: 0 });
  });
});

describe('formatQuotaLabel', () => {
  it('localizes each quota window', () => {
    expect(formatQuotaLabel('limit5h', t)).toBe('5 小时限额');
    expect(formatQuotaLabel('limit7d', t)).toBe('每周限额');
    expect(formatQuotaLabel('monthTotal', t)).toBe('每月上限');
  });
});

describe('formatResetAt', () => {
  const NOW = Date.UTC(2026, 6, 28, 0, 0, 0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function after(ms: number): string {
    return new Date(NOW + ms).toISOString();
  }

  it('formats the remaining time to minute precision without omitting zero units', () => {
    expect(formatResetAt(after((3 * 86400 + 4 * 60) * 1000), t, 'zh')).toBe('3 天 0 小时 4 分钟后重置');
    expect(formatResetAt(after((3 * 86400 + 4 * 60) * 1000), tEn, 'en')).toBe('resets in 3d 0h 4m');
    expect(formatResetAt(after((1 * 86400 + 2 * 3600 + 10 * 60) * 1000), t, 'zh')).toBe('1 天 2 小时 10 分钟后重置');
    expect(formatResetAt(after((1 * 86400 + 2 * 3600 + 10 * 60) * 1000), tEn, 'en')).toBe('resets in 1d 2h 10m');
    expect(formatResetAt(after(4 * 3600 * 1000), t, 'zh')).toBe('4 小时 0 分钟后重置');
    expect(formatResetAt(after(4 * 3600 * 1000), tEn, 'en')).toBe('resets in 4h 0m');
    expect(formatResetAt(after((4 * 3600 + 32 * 60) * 1000), t, 'zh')).toBe('4 小时 32 分钟后重置');
    expect(formatResetAt(after(30 * 60 * 1000), t, 'zh')).toBe('30 分钟后重置');
    expect(formatResetAt(after((30 * 60 + 45) * 1000), t, 'zh')).toBe('30 分钟后重置');
    expect(formatResetAt(after((30 * 60 + 45) * 1000), tEn, 'en')).toBe('resets in 30m');
    expect(formatResetAt(after(45 * 1000), tEn, 'en')).toBe('resets in 45s');
  });

  it('reads an already-passed timestamp as reset', () => {
    expect(formatResetAt(after(-1000), t)).toBe('已重置');
    expect(formatResetAt(after(0), t)).toBe('已重置');
  });

  it('returns an empty string for unparseable timestamps', () => {
    expect(formatResetAt('not-a-date', t)).toBe('');
  });
});

describe('usageSeverity / usagePercent', () => {
  it('applies the TUI thresholds (50% warn, 85% danger)', () => {
    expect(usageSeverity(0.12)).toBe('ok');
    expect(usageSeverity(0.5)).toBe('warn');
    expect(usageSeverity(0.85)).toBe('danger');
    expect(usageSeverity(Number.NaN)).toBe('ok');
  });

  it('computes a clamped percentage', () => {
    expect(usagePercent(0.12)).toBe(12);
    expect(usagePercent(1.5)).toBe(100);
    expect(usagePercent(Number.NaN)).toBe(0);
  });
});

describe('shouldShowUpgrade', () => {
  it('shows below the top level and hides at/above it', () => {
    expect(shouldShowUpgrade(0)).toBe(true);
    expect(shouldShowUpgrade(MAX_USER_LEVEL - 1)).toBe(true);
    expect(shouldShowUpgrade(MAX_USER_LEVEL)).toBe(false);
    expect(shouldShowUpgrade(MAX_USER_LEVEL + 1)).toBe(false);
  });

  it('hides when the level is unknown', () => {
    expect(shouldShowUpgrade(undefined)).toBe(false);
  });
});

describe('isFreePlan', () => {
  it('treats level 10 and below as free on the v1 plan (and when the version is unknown)', () => {
    expect(isFreePlan(10)).toBe(true);
    expect(isFreePlan(10, 1)).toBe(true);
    expect(isFreePlan(11, 1)).toBe(false);
    expect(isFreePlan(10, undefined)).toBe(true);
    expect(isFreePlan(11, undefined)).toBe(false);
  });

  it('raises the free boundary to level 15 on the v2 plan', () => {
    expect(isFreePlan(15, 2)).toBe(true);
    expect(isFreePlan(11, 2)).toBe(true);
    expect(isFreePlan(16, 2)).toBe(false);
    expect(isFreePlan(30, 2)).toBe(false);
  });
});

describe('isCodeMembershipPlan', () => {
  it.each<[number, number | undefined, boolean]>([
    [10, 1, false],
    [10, undefined, false],
    [11, 1, true],
    [20, 1, true],
    [30, 1, true],
    [10, 2, false],
    [15, 2, false],
    [16, 2, true],
    [20, 2, true],
    [30, 2, true],
  ])('treats userLevel %i with goodsVersion %s as code membership: %s', (userLevel, goodsVersion, expected) => {
    expect(isCodeMembershipPlan(userLevel, goodsVersion)).toBe(expected);
  });
});

describe('moneyParts', () => {
  it('uses currency symbols for CNY/USD and embeds the ISO code otherwise', () => {
    expect(moneyParts(325, 'CNY')).toEqual({ symbol: '¥', number: '3.25' });
    expect(moneyParts(1000, 'USD')).toEqual({ symbol: '$', number: '10.00' });
    expect(moneyParts(250, 'EUR')).toEqual({ symbol: '', number: '2.50 EUR' });
  });
});

describe('quota reset card helpers', () => {
  it('extracts card percentage and returns verbatim card_name with a fallback', () => {
    expect(extractQuotaResetPercent('额度重置卡 · 25%')).toBe('25%');
    expect(extractQuotaResetPercent('Quota Reset Card · 12.5%')).toBe('12.5%');
    expect(extractQuotaResetPercent('额度重置卡')).toBeNull();
    expect(formatQuotaResetCardRowTitle('额度重置卡 · 25%', t)).toBe('额度重置卡 · 25%');
    expect(formatQuotaResetCardRowTitle('Credit Reset Card · 11%', t)).toBe('Credit Reset Card · 11%');
    expect(formatQuotaResetCardRowTitle('   ', t)).toBe('额度重置卡');
  });

  it('formats valid timestamps as YYYY/MM/DD HH:mm and ignores invalid strings', () => {
    const localDate = new Date(2026, 11, 20, 23, 59, 0);
    expect(formatQuotaResetTimestamp(localDate.toISOString())).toBe('2026/12/20 23:59');
    expect(formatQuotaResetTimestamp('invalid-date')).toBe('');
  });

  it('maps UI locales to X-Language values and recognizes quota reset business error codes', () => {
    expect(quotaResetApiLanguage('zh')).toBe('zh-CN');
    expect(quotaResetApiLanguage('zh-CN')).toBe('zh-CN');
    expect(quotaResetApiLanguage('en')).toBe('en-US');
    expect(isQuotaResetBusinessErrorCode('REASON_QUOTA_RESET_CARD_USED')).toBe(true);
    expect(isQuotaResetBusinessErrorCode('invalid_request_error')).toBe(false);
    expect(isQuotaResetBusinessErrorCode(undefined)).toBe(false);
  });
});
