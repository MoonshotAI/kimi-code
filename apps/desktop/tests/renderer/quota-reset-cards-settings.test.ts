// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import planUsageCardSource from '../../src/renderer/components/settings/PlanUsageCard.vue?raw';
import usageMeterSource from '../../src/renderer/features/settings/ui/UsageMeter.vue?raw';
import {
  createKimiToast,
  initClientApi,
  resetClientApi,
  resetKimiClientDeps,
  setKimiClientDeps,
  startKimiClient,
} from '../../src/renderer/client/client';
import { AppToasts } from '../../src/renderer/features';
import { authStore, clientPinia } from '../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../src/renderer/client/testing';
import type {
  KimiWebApi,
  ManagedQuotaResult,
  QuotaResetCard,
  QuotaResetCardEligibilityResult,
  QuotaResetCardsResult,
  QuotaResetCardUseResult,
} from '../../src/renderer/api/types';

vi.mock('../../src/renderer/markdown', () => ({
  Markdown: defineComponent({ render: () => h('div') }),
  HistoryImageCacheKey: Symbol('HistoryImageCache'),
  createHistoryImageCache: () => ({}),
}));

let app: App | null = null;
let stopClient: () => void = () => {};

afterEach(() => {
  stopClient();
  stopClient = () => {};
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
  resetClientApi();
  resetKimiClientDeps();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await nextTick();
}

const CARD_25: QuotaResetCard = {
  id: 'card-25-a',
  cardName: '额度重置卡 · 25%',
  status: 'available',
  expiredAt: new Date(2026, 11, 20, 23, 59, 0).toISOString(),
};

const CARD_50: QuotaResetCard = {
  id: 'card-50-b',
  cardName: '额度重置卡 · 50%',
  status: 'available',
  expiredAt: new Date(2027, 2, 1, 23, 59, 0).toISOString(),
};

const HISTORY_USED: QuotaResetCard = {
  id: 'card-hist-used',
  cardName: '额度重置卡 · 25%',
  status: 'used',
  expiredAt: new Date(2026, 11, 27, 23, 59, 0).toISOString(),
  usedAt: new Date(2026, 11, 16, 14, 2, 0).toISOString(),
};

const HISTORY_EXPIRED: QuotaResetCard = {
  id: 'card-hist-expired',
  cardName: '额度重置卡 · 25%',
  status: 'expired',
  expiredAt: new Date(2026, 11, 1, 23, 59, 0).toISOString(),
};

interface MountOptions {
  apiOverrides?: Partial<KimiWebApi>;
  onFetchUsage?: () => Promise<ManagedQuotaResult>;
  membership?: 'member' | 'free';
}

async function mountAccountSettings(options: MountOptions = {}): Promise<{
  onFetchUsage: ReturnType<typeof vi.fn<() => Promise<ManagedQuotaResult>>>;
}> {
  const { IconResolverKey } = await import('../../src/renderer/ui');
  const { KimiI18nKey } = await import('../../src/renderer/i18n');
  const { default: i18n } = await import('../../src/renderer/locale');
  const { default: SettingsDialog } = await import(
    '../../src/renderer/components/settings/SettingsDialog.vue'
  );

  i18n.global.locale.value = 'zh';

  const onFetchUsage = vi.fn<() => Promise<ManagedQuotaResult>>(
    options.onFetchUsage ??
      (async () => ({
        kind: 'ok',
        quota: {
          usages: {
            limit5h: { usedRatio: 0.42 },
            monthTotal: { usedRatio: 0.18 },
            monthCode: { usedRatio: 0.1 },
          },
          extraUsage: null,
        },
      })),
  );

  const api = createFakeKimiWebApi({
    getAuth: async () => ({
      modelsReady: true,
      providersCount: 1,
      managedProvider: { status: 'authenticated' } as never,
    }),
    getQuotaResetCardEligibility: async () => ({
      kind: 'ok',
      usable: true,
      reason: 'none',
      isLegacyPlan: true,
      resetCode5h: true,
      resetCode7d: true,
    }),
    ...options.apiOverrides,
  });

  initClientApi(api);
  setKimiClientDeps({
    t: (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params)),
  });
  stopClient = startKimiClient();

  const host = document.createElement('div');
  document.body.append(host);

  app = createApp({
    render: () =>
      h('div', [
        h(AppToasts),
        h(SettingsDialog, {
          initialTab: 'account',
          managedProviderStatus: 'authenticated',
          managedUserInfo: {
            userId: 'u_1',
            nickname: 'Moonshot',
            status: 'NORMAL',
            region: 'REGION_CN',
            userLevel: options.membership === 'free' ? 10 : 20,
            userLevelName: options.membership === 'free' ? '免费' : '会员',
            domain: 1,
            domainName: 'kimi',
          },
          colorScheme: 'light',
          fontScale: 'medium',
          notify: false,
          notifySound: false,
          onFetchUsage,
        }),
      ]),
  });

  app.use(i18n);
  app.use(clientPinia);
  authStore().managedProviderStatus = 'authenticated';
  authStore().managedMembership = options.membership ?? 'member';
  app.provide(KimiI18nKey, {
    t: (key, params) => i18n.global.t(key, params as never),
  });
  app.provide(IconResolverKey, () => defineComponent({ render: () => h('svg') }));
  app.use(createKimiToast(AppToasts));
  app.mount(host);
  await flush();

  return { onFetchUsage };
}

describe('Quota reset cards in Settings › Account', () => {
  it('renders available cards, navigates to 90-day history subpage, and loads more pages (Q1, Q2)', async () => {
    const listQuotaResetCards = vi
      .fn<(query?: { pageSize?: number; pageToken?: string; language?: string }) => Promise<QuotaResetCardsResult>>()
      .mockResolvedValueOnce({
        kind: 'ok',
        availableCards: [CARD_25, CARD_50],
        historyCards: [HISTORY_USED],
        nextPageToken: 'page_2',
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        availableCards: [CARD_25, CARD_50],
        historyCards: [HISTORY_EXPIRED],
      });

    await mountAccountSettings({ apiOverrides: { listQuotaResetCards } });

    expect(listQuotaResetCards).toHaveBeenCalledWith({
      pageSize: 20,
      pageToken: undefined,
      language: 'zh-CN',
    });
    expect(document.body.textContent).toContain('额度重置卡');
    expect(document.body.textContent).toContain('可用 2 张');
    expect(document.body.textContent).toContain('额度重置卡 · 25%');
    expect(document.body.textContent).toContain('2026/12/20 23:59 到期');
    expect(document.body.textContent).toContain('额度重置卡 · 50%');

    document.querySelector<HTMLButtonElement>('.qr-history-link')!.click();
    await flush();

    expect(document.body.textContent).toContain('重置卡历史记录');
    expect(document.body.textContent).toContain('已于 2026/12/16 14:02 使用');
    expect(document.body.textContent).toContain('已使用');
    expect(document.body.textContent).toContain('仅显示过去 90 天的记录');

    document.querySelector<HTMLButtonElement>('.qr-history-more button')!.click();
    await flush();

    expect(listQuotaResetCards).toHaveBeenLastCalledWith({
      pageSize: 20,
      pageToken: 'page_2',
      language: 'zh-CN',
    });
    expect(document.body.textContent).toContain('已于 2026/12/01 23:59 到期');
    expect(document.body.textContent).toContain('已过期');
    expect(document.querySelector('.qr-history-more')).toBeNull();
  });

  it('renders empty states when available and history cards are empty (Q3, Q4)', async () => {
    await mountAccountSettings({
      apiOverrides: {
        listQuotaResetCards: async () => ({
          kind: 'ok',
          availableCards: [],
          historyCards: [],
        }),
      },
    });

    expect(document.body.textContent).toContain('暂无可用重置卡');
    expect(document.body.textContent).not.toContain('可用 0 张');

    document.querySelector<HTMLButtonElement>('.qr-history-link')!.click();
    await flush();

    expect(document.body.textContent).toContain('过去 90 天没有使用或过期的重置卡');
  });

  it('disables Use buttons when current plan does not support reset cards (Q5)', async () => {
    await mountAccountSettings({
      apiOverrides: {
        listQuotaResetCards: async () => ({
          kind: 'ok',
          availableCards: [CARD_25],
          historyCards: [],
        }),
        getQuotaResetCardEligibility: async () => ({
          kind: 'ok',
          usable: false,
          reason: 'not_paid_member',
          isLegacyPlan: false,
          resetCode5h: true,
          resetCode7d: false,
        }),
      },
    });

    const disabledWrap = document.querySelector('.qr-disabled-btn-wrap');
    expect(disabledWrap).not.toBeNull();
    expect(disabledWrap?.querySelector('button')?.disabled).toBe(true);
  });

  it('confirms card use, disables cancel while processing, refreshes quota, and toasts success (Q6, Q7, Q8)', async () => {
    let resolveUse!: (res: QuotaResetCardUseResult) => void;
    const usePromise = new Promise<QuotaResetCardUseResult>((resolve) => {
      resolveUse = resolve;
    });

    const listQuotaResetCards = vi
      .fn<() => Promise<QuotaResetCardsResult>>()
      .mockResolvedValueOnce({
        kind: 'ok',
        availableCards: [CARD_25, CARD_50],
        historyCards: [],
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        availableCards: [CARD_50],
        historyCards: [
          {
            ...CARD_25,
            status: 'used',
            usedAt: new Date(2026, 11, 21, 16, 0, 0).toISOString(),
          },
        ],
      });

    const useQuotaResetCard = vi.fn(() => usePromise);

    const { onFetchUsage } = await mountAccountSettings({
      apiOverrides: {
        listQuotaResetCards,
        useQuotaResetCard,
      },
    });

    const initialUsageCalls = onFetchUsage.mock.calls.length;

    const useBtn = [...document.querySelectorAll<HTMLButtonElement>('.qr-sec button')].find(
      (btn) => btn.textContent?.trim() === '使用',
    )!;
    useBtn.click();
    await flush();

    expect(document.body.textContent).toContain('使用额度重置卡 · 25%');
    expect(document.body.textContent).toContain('恢复相当于套餐月额度 25% 的可用额度，最多恢复至满额');
    expect(document.body.textContent).toContain('Code 的 5 小时用量清零；旧版套餐的每周用量同时清零');
    expect(document.body.textContent).toContain('各项额度的原自动恢复时间不变');

    const confirmBtn = document.querySelector<HTMLButtonElement>('.qr-confirm-submit')!;
    const cancelBtn = document.querySelector<HTMLButtonElement>('.qr-confirm-cancel')!;
    confirmBtn.click();
    await flush();

    expect(cancelBtn.disabled).toBe(true);
    expect(confirmBtn.classList.contains('is-loading')).toBe(true);
    expect(useQuotaResetCard).toHaveBeenCalledWith('card-25-a', { language: 'zh-CN' });

    resolveUse({
      kind: 'ok',
      card: {
        ...CARD_25,
        status: 'used',
        usedAt: new Date(2026, 11, 21, 16, 0, 0).toISOString(),
      },
      quotaRefreshed: false,
    });
    await flush();

    expect(document.querySelector('.qr-confirm-submit')).toBeNull();
    expect(document.body.textContent).toContain('重置成功，额度已恢复');
    expect(document.body.textContent).toContain('可用 1 张');
    expect(onFetchUsage.mock.calls.length).toBeGreaterThan(initialUsageCalls);
  });

  it('keeps confirm dialog open and shows failure toast when use fails (Q9)', async () => {
    await mountAccountSettings({
      apiOverrides: {
        listQuotaResetCards: async () => ({
          kind: 'ok',
          availableCards: [CARD_25],
          historyCards: [],
        }),
        useQuotaResetCard: async () => ({
          kind: 'error',
          status: 503,
          message: 'Service temporarily unavailable',
        }),
      },
    });

    const useBtn = [...document.querySelectorAll<HTMLButtonElement>('.qr-sec button')].find(
      (btn) => btn.textContent?.trim() === '使用',
    )!;
    useBtn.click();
    await flush();

    document.querySelector<HTMLButtonElement>('.qr-confirm-submit')!.click();
    await flush();

    expect(document.querySelector('.qr-confirm-submit')).not.toBeNull();
    expect(document.querySelector<HTMLButtonElement>('.qr-confirm-cancel')!.disabled).toBe(false);
    expect(document.body.textContent).toContain('重置失败，请稍后重试');
  });

  it('shows no-quota-used info dialog when all usage windows are zero (Q10)', async () => {
    const getQuotaResetCardEligibility = vi.fn<() => Promise<QuotaResetCardEligibilityResult>>(
      async () => ({
        kind: 'ok',
        usable: false,
        reason: 'no_quota_used',
        isLegacyPlan: false,
        resetCode5h: true,
        resetCode7d: false,
      }),
    );

    await mountAccountSettings({
      apiOverrides: {
        listQuotaResetCards: async () => ({
          kind: 'ok',
          availableCards: [CARD_25],
          historyCards: [],
        }),
        getQuotaResetCardEligibility,
      },
    });

    const useBtn = [...document.querySelectorAll<HTMLButtonElement>('.qr-sec button')].find(
      (btn) => btn.textContent?.trim() === '使用',
    )!;
    useBtn.click();
    await flush();

    expect(document.body.textContent).toContain('使用额度重置卡 · 25%');
    expect(document.body.textContent).toContain('当前额度未消耗，无需使用重置卡');
    document.querySelector<HTMLButtonElement>('.qr-no-quota-ack')!.click();
    await flush();
    expect(document.querySelector('.qr-no-quota-ack')).toBeNull();
  });

  it('shows unavailable toast without opening a dialog when card is temporarily unusable (Q11)', async () => {
    const getQuotaResetCardEligibility = vi
      .fn<() => Promise<QuotaResetCardEligibilityResult>>()
      .mockResolvedValueOnce({
        kind: 'ok',
        usable: true,
        reason: 'none',
        isLegacyPlan: false,
        resetCode5h: true,
        resetCode7d: false,
      })
      .mockResolvedValueOnce({
        kind: 'ok',
        usable: false,
        reason: 'processing',
        isLegacyPlan: false,
        resetCode5h: true,
        resetCode7d: false,
      });

    await mountAccountSettings({
      apiOverrides: {
        listQuotaResetCards: async () => ({
          kind: 'ok',
          availableCards: [CARD_25],
          historyCards: [],
        }),
        getQuotaResetCardEligibility,
      },
    });

    const useBtn = [...document.querySelectorAll<HTMLButtonElement>('.qr-sec button')].find(
      (btn) => btn.textContent?.trim() === '使用',
    )!;
    useBtn.click();
    await flush();

    expect(document.querySelector('.qr-confirm-submit')).toBeNull();
    expect(document.querySelector('.qr-no-quota-ack')).toBeNull();
    expect(document.body.textContent).toContain('当前暂时无法使用');
  });
});

describe('Plan usage meters in Settings › Account', () => {
  const layoutStyles = document.createElement('style');

  beforeAll(() => {
    layoutStyles.textContent = [usageMeterSource, planUsageCardSource]
      .flatMap((source) =>
        Array.from(source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g), (match) => match[1]),
      )
      .join('\n');
    document.head.append(layoutStyles);
  });

  afterAll(() => {
    layoutStyles.remove();
  });

  it('right-aligns every plan usage and booster meter value in a fixed 120px column', async () => {
    await mountAccountSettings({
      onFetchUsage: async () => ({
        kind: 'ok',
        quota: {
          usages: {
            limit5h: { usedRatio: 0.42 },
            monthTotal: { usedRatio: 0.3 },
            monthCode: { usedRatio: 0.1 },
          },
          extraUsage: {
            balanceCents: 5000,
            totalCents: 10000,
            monthlyChargeLimitEnabled: true,
            monthlyChargeLimitCents: 10000,
            monthlyUsedCents: 1200,
            currency: 'CNY',
          },
        },
      }),
    });

    const meterValues = [...document.querySelectorAll<HTMLElement>('[role="progressbar"]')].map(
      (bar) => bar.nextElementSibling as HTMLElement,
    );
    expect(meterValues.map((el) => el.textContent)).toEqual(['已使用 42%', '已使用 30%', '¥12.00 / ¥100.00']);

    const boosterValues = [...document.querySelectorAll<HTMLElement>('.pu-value')];
    expect(boosterValues.map((el) => el.textContent?.trim())).toEqual(['¥100.00', '¥50.00']);

    for (const value of meterValues) {
      const style = getComputedStyle(value);
      expect(style.width).toBe('120px');
      expect(style.textAlign).toBe('right');
    }
  });

  it('keeps a single usage bar on the accent color at 90% usage', async () => {
    await mountAccountSettings({
      onFetchUsage: async () => ({
        kind: 'ok',
        quota: { usages: { limit5h: { usedRatio: 0.9 } }, extraUsage: null },
      }),
    });

    const bar = document.querySelector<HTMLElement>('[role="progressbar"][aria-label="5 小时限额"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('90');
    const segments = [...bar.querySelectorAll<HTMLElement>('span[style]')];
    expect(segments).toHaveLength(1);
    expect(segments[0]!.style.width).toBe('90%');

    const backgrounds = Array.from(document.styleSheets)
      .flatMap((sheet) => Array.from(sheet.cssRules))
      .filter(
        (rule): rule is CSSStyleRule =>
          rule instanceof CSSStyleRule && segments[0]!.matches(rule.selectorText),
      )
      .map((rule) => rule.style.getPropertyValue('background') || rule.style.getPropertyValue('background-color'))
      .filter((value) => value !== '');
    expect(backgrounds.at(-1)).toBe('var(--color-accent)');
  });
});
