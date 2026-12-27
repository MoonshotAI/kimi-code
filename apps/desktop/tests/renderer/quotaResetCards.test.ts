// @vitest-environment jsdom
import { effectScope, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onToast } from '../../src/renderer/client/client';
import {
  useQuotaResetCards,
  type QuotaResetCardsApi,
  type QuotaResetCardsController,
} from '../../src/renderer/composables/useQuotaResetCards';
import type { QuotaResetCard, QuotaResetCardEligibilityResult, QuotaResetCardsResult } from '../../src/renderer/core/api';
import { createKimiI18n } from '../../src/renderer/i18n';

const i18n = createKimiI18n({ locale: 'en' });
const CARD_A: QuotaResetCard = { id: 'card-a', cardName: 'Reset 25%', status: 'available', expiredAt: '2027-01-20T00:00:00Z' };
const CARD_B: QuotaResetCard = { id: 'card-b', cardName: 'Reset 50%', status: 'available', expiredAt: '2027-02-20T00:00:00Z' };
const EXPIRED: QuotaResetCard = { id: 'card-old', cardName: 'Reset 25%', status: 'expired', expiredAt: '2026-12-01T00:00:00Z' };
const LATER: QuotaResetCard = { id: 'card-older', cardName: 'Reset 25%', status: 'expired', expiredAt: '2026-11-01T00:00:00Z' };

function listed(availableCards: QuotaResetCard[], historyCards: QuotaResetCard[] = [], nextPageToken?: string): QuotaResetCardsResult {
  return { kind: 'ok', availableCards, historyCards, ...(nextPageToken === undefined ? {} : { nextPageToken }) };
}

function eligibility(reason: 'none' | 'not_paid_member' | 'no_quota_used' | 'card_expired' | 'card_used'): QuotaResetCardEligibilityResult {
  return { kind: 'ok', usable: reason === 'none', reason, isLegacyPlan: false, resetCode5h: true, resetCode7d: false };
}

function refused(errorCode: string | undefined, message: string) {
  return { kind: 'error' as const, message, ...(errorCode === undefined ? {} : { errorCode }) };
}

const list = vi.fn<NonNullable<QuotaResetCardsApi['listQuotaResetCards']>>();
const check = vi.fn<NonNullable<QuotaResetCardsApi['getQuotaResetCardEligibility']>>();
const spend = vi.fn<NonNullable<QuotaResetCardsApi['useQuotaResetCard']>>();
const signedIn = ref(true);
const active = ref(true);
const locale = ref('en');
const accountKey = ref('u_1');
let toasts: Array<string | undefined>;
let scope = effectScope();
let offToast = () => {};

async function open(): Promise<QuotaResetCardsController> {
  const cards = scope.run(() => useQuotaResetCards({
    api: { listQuotaResetCards: list, getQuotaResetCardEligibility: check, useQuotaResetCard: spend },
    signedIn,
    active,
    locale,
    accountKey: accountKey as never,
    t: (key, params) => i18n.global.t(key, params ?? {}),
  }))!;
  await vi.waitFor(() => expect(cards.loading.value).toBe(false));
  return cards;
}

beforeEach(() => {
  scope = effectScope();
  toasts = [];
  offToast = onToast((event) => toasts.push(event.options?.title));
  signedIn.value = true;
  active.value = true;
  locale.value = 'en';
  accountKey.value = 'u_1';
  list.mockReset().mockResolvedValue(listed([CARD_A, CARD_B], [EXPIRED]));
  check.mockReset().mockResolvedValue(eligibility('none'));
  spend.mockReset();
});

afterEach(() => {
  scope.stop();
  offToast();
});

describe('quota reset cards', () => {
  it('shows why the cards could not be loaded and loads them on retry', async () => {
    list.mockResolvedValueOnce(refused(undefined, 'Service is busy'));
    const cards = await open();
    expect(cards.loadError.value).toBe('Service is busy');
    expect(cards.loaded.value).toBe(false);
    expect(cards.availableCards.value).toEqual([]);

    list.mockResolvedValueOnce(refused(undefined, ''));
    await cards.reload();
    expect(cards.loadError.value).toBe('Failed to load');

    await cards.reload();
    expect(cards.loadError.value).toBeNull();
    expect(cards.availableCards.value).toEqual([CARD_A, CARD_B]);
    expect(cards.historyCards.value).toEqual([EXPIRED]);
    expect(toasts).toEqual([]);
  });

  it('follows the language and the account, and forgets everything on sign-out', async () => {
    const cards = await open();
    expect(list.mock.calls).toEqual([[{ pageSize: 20, language: 'en-US' }]]);

    list.mockResolvedValueOnce(refused(undefined, 'offline'));
    locale.value = 'zh-CN';
    await vi.waitFor(() => expect(list).toHaveBeenLastCalledWith({ pageSize: 20, language: 'zh-CN' }));
    await list.mock.results.at(-1)!.value;
    expect(cards.loadError.value).toBeNull();
    expect(cards.availableCards.value).toEqual([CARD_A, CARD_B]);

    list.mockResolvedValueOnce(listed([CARD_B]));
    accountKey.value = 'u_2';
    await vi.waitFor(() => expect(cards.availableCards.value).toEqual([CARD_B]));
    expect(cards.historyCards.value).toEqual([]);

    active.value = false;
    accountKey.value = 'u_3';
    await vi.waitFor(() => expect(cards.loaded.value).toBe(false));
    expect(list).toHaveBeenCalledTimes(3);

    signedIn.value = false;
    await vi.waitFor(() => expect(cards.availableCards.value).toEqual([]));
    accountKey.value = 'u_4';
    locale.value = 'en';
    await cards.reload();
    await cards.requestUseCard(CARD_A);
    expect(list).toHaveBeenCalledTimes(3);
    expect(cards.confirmCard.value).toBeNull();
  });

  it.each([
    { answer: refused('REASON_QUOTA_RESET_NOT_PAID_MEMBER', 'members only'), unsupported: true },
    { answer: refused('REASON_QUOTA_RESET_CARD_USED', 'used'), unsupported: false },
    { answer: eligibility('not_paid_member'), unsupported: true },
    { answer: eligibility('no_quota_used'), unsupported: false },
  ])('turns the cards off up front only when the plan has none ($unsupported)', async ({ answer, unsupported }) => {
    check.mockResolvedValue(answer);
    const cards = await open();
    await check.mock.results[0]!.value;
    await Promise.resolve();
    expect(check).toHaveBeenCalledExactlyOnceWith('card-a', { language: 'en-US' });
    expect(cards.eligibilityUnsupported.value).toBe(unsupported);
    expect(toasts).toEqual([]);
  });

  it('adds older history once per card and keeps the list when a page fails', async () => {
    list.mockResolvedValueOnce(listed([CARD_A], [EXPIRED], 'page-2'));
    const cards = await open();

    list.mockResolvedValueOnce(refused('REASON_QUOTA_RESET_LIMIT', 'Slow down'));
    await cards.loadMoreHistory();
    list.mockResolvedValueOnce(refused('upstream_timeout', 'gateway 504'));
    await cards.loadMoreHistory();
    expect(toasts).toEqual(['Slow down', 'Failed to load']);
    expect(cards.historyCards.value).toEqual([EXPIRED]);
    expect(cards.loadingMoreHistory.value).toBe(false);

    list.mockResolvedValueOnce(listed([CARD_A], [EXPIRED, LATER]));
    await Promise.all([cards.loadMoreHistory(), cards.loadMoreHistory()]);
    expect(list).toHaveBeenCalledTimes(4);
    expect(list).toHaveBeenLastCalledWith({ pageSize: 20, pageToken: 'page-2', language: 'en-US' });
    expect(cards.historyCards.value).toEqual([EXPIRED, LATER]);

    await cards.loadMoreHistory();
    expect(list).toHaveBeenCalledTimes(4);
  });

  it.each([
    { answer: refused('REASON_QUOTA_RESET_CARD_EXPIRED', 'This card expired'), toast: 'This card expired', reloads: true },
    { answer: refused('REASON_QUOTA_RESET_CARD_USED', 'Already used'), toast: 'Already used', reloads: true },
    { answer: refused('REASON_QUOTA_RESET_CARD_NOT_FOUND', ''), toast: 'Temporarily unavailable', reloads: true },
    { answer: refused('upstream_timeout', 'gateway 504'), toast: 'Temporarily unavailable', reloads: false },
    { answer: eligibility('card_expired'), toast: 'Temporarily unavailable', reloads: true },
    { answer: eligibility('card_used'), toast: 'Temporarily unavailable', reloads: true },
  ])('explains why a card cannot be used: $toast, list refreshed $reloads', async ({ answer, toast, reloads }) => {
    const cards = await open();
    list.mockResolvedValue(listed([CARD_A]));
    check.mockResolvedValueOnce(answer);
    await cards.requestUseCard(CARD_B);
    expect(check).toHaveBeenNthCalledWith(2, 'card-b', { language: 'en-US' });
    await vi.waitFor(() => expect(cards.availableCards.value).toEqual(reloads ? [CARD_A] : [CARD_A, CARD_B]));
    expect(list).toHaveBeenCalledTimes(reloads ? 2 : 1);
    expect(toasts).toEqual([toast]);
    expect(cards.confirmCard.value).toBeNull();
    expect(cards.checkingCardId.value).toBeNull();
    expect(cards.eligibilityUnsupported.value).toBe(false);
  });

  it.each([
    refused('REASON_QUOTA_RESET_NOT_PAID_MEMBER', 'members only'),
    eligibility('not_paid_member'),
  ])('switches the cards off without a message once the plan turns out not to have them ($kind)', async (answer) => {
    const cards = await open();
    check.mockResolvedValueOnce(answer);
    await cards.requestUseCard(CARD_A);
    expect(cards.eligibilityUnsupported.value).toBe(true);
    expect(cards.confirmCard.value).toBeNull();
    expect(toasts).toEqual([]);
  });

  it('asks before spending a card, keeps the question open while it runs, and offers another try after a failure', async () => {
    const cards = await open();
    await cards.confirmUseCard();
    expect(spend).not.toHaveBeenCalled();

    await cards.requestUseCard(CARD_A);
    expect(cards.confirmCard.value).toEqual(CARD_A);
    cards.dismissConfirm();
    expect(cards.confirmCard.value).toBeNull();

    await cards.requestUseCard(CARD_A);
    let fail!: (error: Error) => void;
    spend.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const first = cards.confirmUseCard();
    cards.dismissConfirm();
    await cards.confirmUseCard();
    await cards.requestUseCard(CARD_B);
    expect(cards.confirmCard.value).toEqual(CARD_A);
    fail(new Error('socket closed'));
    await first;
    expect(spend).toHaveBeenCalledExactlyOnceWith('card-a', { language: 'en-US' });
    expect(cards.confirmCard.value).toEqual(CARD_A);
    expect(cards.submittingUse.value).toBe(false);
    expect(toasts).toEqual(['Reset failed, please try again later']);

    const used: QuotaResetCard = { ...CARD_A, status: 'used', usedAt: '2026-12-20T00:00:00Z' };
    spend.mockResolvedValueOnce({ kind: 'ok', card: used, quotaRefreshed: false });
    list.mockResolvedValueOnce(refused(undefined, 'offline'));
    await cards.confirmUseCard();
    expect(cards.confirmCard.value).toBeNull();
    expect(cards.availableCards.value).toEqual([CARD_B]);
    expect(cards.historyCards.value).toEqual([used, EXPIRED]);
    expect(toasts.at(-1)).toBe('Reset complete, quota restored');
  });

  it('drops the outcome of a card that was spent before signing out', async () => {
    const cards = await open();
    await cards.requestUseCard(CARD_A);
    let fail!: (error: Error) => void;
    spend.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
    const pending = cards.confirmUseCard();
    signedIn.value = false;
    await vi.waitFor(() => expect(cards.confirmCard.value).toBeNull());
    fail(new Error('socket closed'));
    await pending;
    expect(toasts).toEqual([]);
  });
});
