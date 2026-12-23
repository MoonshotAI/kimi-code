import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  fetchManagedQuotaResetCardEligibility,
  fetchManagedQuotaResetCards,
  fetchManagedQuotaResetCardUse,
  kimiCodeQuotaResetCardEligibilityUrl,
  kimiCodeQuotaResetCardsUrl,
  kimiCodeQuotaResetCardUseUrl,
  parseQuotaResetCardEligibilityPayload,
  parseQuotaResetCardsPayload,
  parseQuotaResetCardUsePayload,
  resolveQuotaResetCardsBaseUrl,
} from '../src/managed-quota-reset-cards';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('quota reset card URL helpers', () => {
  it('normalizes trailing slashes on base URLs', () => {
    expect(resolveQuotaResetCardsBaseUrl('https://api.kimi.com/coding/v1/')).toBe(
      'https://api.kimi.com/coding/v1',
    );
    expect(resolveQuotaResetCardsBaseUrl('https://api.kimi.ai/coding/v1')).toBe(
      'https://api.kimi.ai/coding/v1',
    );
  });

  it('respects KIMI_CODE_BASE_URL override and encodes query/path params', () => {
    vi.stubEnv('KIMI_CODE_BASE_URL', 'https://custom-gateway.example.com/v1/');
    expect(
      kimiCodeQuotaResetCardsUrl(undefined, {
        pageSize: 20,
        pageToken: 'tok_abc==',
      }),
    ).toBe('https://custom-gateway.example.com/v1/quota-reset-cards?page_size=20&page_token=tok_abc%3D%3D');
    expect(kimiCodeQuotaResetCardEligibilityUrl('card/1')).toBe(
      'https://custom-gateway.example.com/v1/quota-reset-cards/card%2F1/eligibility',
    );
    expect(kimiCodeQuotaResetCardUseUrl('1a250950-2e02-8d79-8000-0000f59eb4ef')).toBe(
      'https://custom-gateway.example.com/v1/quota-reset-cards/1a250950-2e02-8d79-8000-0000f59eb4ef/use',
    );
  });
});

describe('quota reset card payload parsers', () => {
  it('parses available and history cards with pagination token', () => {
    const page = parseQuotaResetCardsPayload({
      available_cards: [
        {
          id: '1a250950-2e02-8d79-8000-0000f59eb4ef',
          card_name: '额度重置卡 · 25%',
          status: 'available',
          expired_at: '2026-12-27T12:57:52Z',
        },
        { id: '', card_name: 'bad', status: 'available', expired_at: '2026-12-27T12:57:52Z' },
      ],
      history_cards: [
        {
          id: '1a250950-2e02-8d79-8000-00009e0b88e9',
          card_name: '额度重置卡 · 25%',
          status: 'used',
          expired_at: '2026-12-27T12:57:52Z',
          used_at: '2026-12-17T06:21:58Z',
        },
        {
          id: '1a2361ff-d932-86d5-8000-0000a6988275',
          card_name: '额度重置卡 · 50%',
          status: 'expired',
          expired_at: '2026-12-01T15:59:00Z',
        },
      ],
      next_page_token: 'cursor_1',
    });

    expect(page).toEqual({
      availableCards: [
        {
          id: '1a250950-2e02-8d79-8000-0000f59eb4ef',
          cardName: '额度重置卡 · 25%',
          status: 'available',
          expiredAt: '2026-12-27T12:57:52Z',
        },
      ],
      historyCards: [
        {
          id: '1a250950-2e02-8d79-8000-00009e0b88e9',
          cardName: '额度重置卡 · 25%',
          status: 'used',
          expiredAt: '2026-12-27T12:57:52Z',
          usedAt: '2026-12-17T06:21:58Z',
        },
        {
          id: '1a2361ff-d932-86d5-8000-0000a6988275',
          cardName: '额度重置卡 · 50%',
          status: 'expired',
          expiredAt: '2026-12-01T15:59:00Z',
        },
      ],
      nextPageToken: 'cursor_1',
    });
  });

  it('parses eligibility and falls back unknown reasons to unspecified', () => {
    expect(
      parseQuotaResetCardEligibilityPayload({
        usable: true,
        reason: 'none',
        is_legacy_plan: true,
        reset_code_5h: true,
        reset_code_7d: true,
      }),
    ).toEqual({
      usable: true,
      reason: 'none',
      isLegacyPlan: true,
      resetCode5h: true,
      resetCode7d: true,
    });

    expect(
      parseQuotaResetCardEligibilityPayload({
        usable: false,
        reason: 'future_reason',
        is_legacy_plan: false,
        reset_code_5h: true,
        reset_code_7d: false,
      }),
    ).toEqual({
      usable: false,
      reason: 'unspecified',
      isLegacyPlan: false,
      resetCode5h: true,
      resetCode7d: false,
    });
  });

  it('parses use responses including natural quota_refreshed outcomes', () => {
    expect(
      parseQuotaResetCardUsePayload({
        card: {
          id: 'card_1',
          card_name: '额度重置卡 · 25%',
          status: 'available',
          expired_at: '2026-12-27T12:57:52Z',
        },
        quota_refreshed: true,
      }),
    ).toEqual({
      card: {
        id: 'card_1',
        cardName: '额度重置卡 · 25%',
        status: 'available',
        expiredAt: '2026-12-27T12:57:52Z',
      },
      quotaRefreshed: true,
    });
  });
});

describe('quota reset card HTTP fetchers', () => {
  it('sends Authorization and X-Language on GET and POST requests', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            available_cards: [],
            history_cards: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            usable: false,
            reason: 'no_quota_used',
            is_legacy_plan: false,
            reset_code_5h: true,
            reset_code_7d: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            card: {
              id: 'c1',
              card_name: '额度重置卡 · 25%',
              status: 'used',
              expired_at: '2026-12-27T12:57:52Z',
              used_at: '2026-12-21T09:00:00Z',
            },
            quota_refreshed: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const listRes = await fetchManagedQuotaResetCards(
      'https://api.example.com/v1/quota-reset-cards',
      'tok',
      { fetchImpl: fetchMock, language: 'zh-CN' },
    );
    expect(listRes).toEqual({
      kind: 'ok',
      page: { availableCards: [], historyCards: [] },
    });

    const eligRes = await fetchManagedQuotaResetCardEligibility(
      'https://api.example.com/v1/quota-reset-cards/c1/eligibility',
      'tok',
      { fetchImpl: fetchMock, language: 'zh-CN' },
    );
    expect(eligRes).toEqual({
      kind: 'ok',
      eligibility: {
        usable: false,
        reason: 'no_quota_used',
        isLegacyPlan: false,
        resetCode5h: true,
        resetCode7d: false,
      },
    });

    const useRes = await fetchManagedQuotaResetCardUse(
      'https://api.example.com/v1/quota-reset-cards/c1/use',
      'tok',
      { fetchImpl: fetchMock, language: 'zh-CN' },
    );
    expect(useRes).toEqual({
      kind: 'ok',
      result: {
        card: {
          id: 'c1',
          cardName: '额度重置卡 · 25%',
          status: 'used',
          expiredAt: '2026-12-27T12:57:52Z',
          usedAt: '2026-12-21T09:00:00Z',
        },
        quotaRefreshed: false,
      },
    });

    const [listCall, , useCall] = fetchMock.mock.calls as [string, RequestInit][];
    const listHeaders = new Headers(listCall?.[1]?.headers as Record<string, string>);
    expect(listHeaders.get('authorization')).toBe('Bearer tok');
    expect(listHeaders.get('x-language')).toBe('zh-CN');
    expect(useCall?.[1]?.method).toBe('POST');
  });

  it('surfaces KFC business error code and localized message on failure', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'REASON_QUOTA_RESET_CARD_USED',
            message: '重置卡已使用',
            type: 'invalid_request_error',
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await fetchManagedQuotaResetCardUse(
      'https://api.example.com/v1/quota-reset-cards/c1/use',
      'tok',
      { fetchImpl: fetchMock, language: 'zh-CN' },
    );

    expect(res).toEqual({
      kind: 'error',
      status: 400,
      errorCode: 'REASON_QUOTA_RESET_CARD_USED',
      message: '重置卡已使用',
    });
  });
});
