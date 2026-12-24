import {
  fetchManagedJson,
  type ManagedEndpointError,
  type ManagedEndpointFetchOptions,
} from './request';
import { kimiCodeBaseUrl, normalizeBaseUrl } from './endpoints';
import { isRecord } from './utils';

export type QuotaResetCardStatus = 'available' | 'used' | 'expired';

export interface QuotaResetCard {
  readonly id: string;
  readonly cardName: string;
  readonly status: QuotaResetCardStatus;
  readonly expiredAt: string;
  readonly usedAt?: string;
}

export interface QuotaResetCardsPage {
  readonly availableCards: readonly QuotaResetCard[];
  readonly historyCards: readonly QuotaResetCard[];
  readonly nextPageToken?: string;
}

export type QuotaResetIneligibleReason =
  | 'none'
  | 'not_paid_member'
  | 'no_quota_used'
  | 'card_expired'
  | 'card_used'
  | 'processing'
  | 'unspecified';

export interface QuotaResetCardEligibility {
  readonly usable: boolean;
  readonly reason: QuotaResetIneligibleReason;
  readonly isLegacyPlan: boolean;
  readonly resetCode5h: boolean;
  readonly resetCode7d: boolean;
}

export interface QuotaResetCardUseOutcome {
  readonly card: QuotaResetCard;
  readonly quotaRefreshed: boolean;
}

export interface QuotaResetCardsQuery {
  readonly pageSize?: number;
  readonly pageToken?: string;
}

export interface QuotaResetCardsFetchOptions extends ManagedEndpointFetchOptions {
  readonly language?: string;
}

export type ManagedQuotaResetCardsError = ManagedEndpointError;

export type ManagedQuotaResetCardsResult =
  | {
      readonly kind: 'ok';
      readonly page: QuotaResetCardsPage;
    }
  | ManagedQuotaResetCardsError;

export type ManagedQuotaResetCardEligibilityResult =
  | {
      readonly kind: 'ok';
      readonly eligibility: QuotaResetCardEligibility;
    }
  | ManagedQuotaResetCardsError;

export type ManagedQuotaResetCardUseResult =
  | {
      readonly kind: 'ok';
      readonly result: QuotaResetCardUseOutcome;
    }
  | ManagedQuotaResetCardsError;

export function resolveQuotaResetCardsBaseUrl(baseUrl?: string): string {
  return normalizeBaseUrl((baseUrl ?? kimiCodeBaseUrl()).trim());
}

export function kimiCodeQuotaResetCardsUrl(
  baseUrl?: string,
  query?: QuotaResetCardsQuery,
): string {
  const root = `${resolveQuotaResetCardsBaseUrl(baseUrl)}/quota-reset-cards`;
  if (query === undefined) return root;
  const params = new URLSearchParams();
  if (query.pageSize !== undefined) {
    params.set('page_size', String(query.pageSize));
  }
  if (query.pageToken !== undefined && query.pageToken.length > 0) {
    params.set('page_token', query.pageToken);
  }
  const qs = params.toString();
  return qs.length > 0 ? `${root}?${qs}` : root;
}

export function kimiCodeQuotaResetCardEligibilityUrl(
  cardId: string,
  baseUrl?: string,
): string {
  return `${resolveQuotaResetCardsBaseUrl(baseUrl)}/quota-reset-cards/${encodeURIComponent(cardId)}/eligibility`;
}

export function kimiCodeQuotaResetCardUseUrl(cardId: string, baseUrl?: string): string {
  return `${resolveQuotaResetCardsBaseUrl(baseUrl)}/quota-reset-cards/${encodeURIComponent(cardId)}/use`;
}

const VALID_CARD_STATUSES: ReadonlySet<string> = new Set(['available', 'used', 'expired']);

const VALID_INELIGIBLE_REASONS: ReadonlySet<string> = new Set([
  'none',
  'not_paid_member',
  'no_quota_used',
  'card_expired',
  'card_used',
  'processing',
  'unspecified',
]);

export function parseQuotaResetCard(raw: unknown): QuotaResetCard | undefined {
  if (!isRecord(raw)) return undefined;
  const id = nonEmptyString(raw['id']);
  const cardName = nonEmptyString(raw['card_name']);
  const status = raw['status'];
  const expiredAt = nonEmptyString(raw['expired_at']);
  if (
    id === undefined ||
    cardName === undefined ||
    typeof status !== 'string' ||
    !VALID_CARD_STATUSES.has(status) ||
    expiredAt === undefined
  ) {
    return undefined;
  }
  const usedAt = nonEmptyString(raw['used_at']);
  return {
    id,
    cardName,
    status: status as QuotaResetCardStatus,
    expiredAt,
    ...(usedAt !== undefined ? { usedAt } : {}),
  };
}

export function parseQuotaResetCardsPayload(payload: unknown): QuotaResetCardsPage {
  if (!isRecord(payload)) {
    return { availableCards: [], historyCards: [] };
  }
  const availableCards = Array.isArray(payload['available_cards'])
    ? payload['available_cards']
        .map((item) => parseQuotaResetCard(item))
        .filter((item): item is QuotaResetCard => item !== undefined)
    : [];
  const historyCards = Array.isArray(payload['history_cards'])
    ? payload['history_cards']
        .map((item) => parseQuotaResetCard(item))
        .filter((item): item is QuotaResetCard => item !== undefined)
    : [];
  const nextPageToken = nonEmptyString(payload['next_page_token']);
  return {
    availableCards,
    historyCards,
    ...(nextPageToken !== undefined ? { nextPageToken } : {}),
  };
}

export function parseQuotaResetCardEligibilityPayload(
  payload: unknown,
): QuotaResetCardEligibility | undefined {
  if (!isRecord(payload) || typeof payload['usable'] !== 'boolean') {
    return undefined;
  }
  const usable = payload['usable'];
  const rawReason = payload['reason'];
  const reason: QuotaResetIneligibleReason =
    typeof rawReason === 'string' && VALID_INELIGIBLE_REASONS.has(rawReason)
      ? (rawReason as QuotaResetIneligibleReason)
      : usable
        ? 'none'
        : 'unspecified';
  return {
    usable,
    reason,
    isLegacyPlan: payload['is_legacy_plan'] === true,
    resetCode5h: payload['reset_code_5h'] === true,
    resetCode7d: payload['reset_code_7d'] === true,
  };
}

export function parseQuotaResetCardUsePayload(
  payload: unknown,
): QuotaResetCardUseOutcome | undefined {
  if (!isRecord(payload)) return undefined;
  const card = parseQuotaResetCard(payload['card']);
  if (card === undefined) return undefined;
  return {
    card,
    quotaRefreshed: payload['quota_refreshed'] === true,
  };
}

function withLanguageHeader(opts: QuotaResetCardsFetchOptions): ManagedEndpointFetchOptions {
  const language = nonEmptyString(opts.language);
  const headers =
    language === undefined
      ? opts.headers
      : {
          'X-Language': language,
          ...opts.headers,
        };
  return {
    ...(opts.method !== undefined ? { method: opts.method } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
    ...(headers !== undefined ? { headers } : {}),
  };
}

export async function fetchManagedQuotaResetCards(
  url: string,
  accessToken: string,
  opts: QuotaResetCardsFetchOptions = {},
): Promise<ManagedQuotaResetCardsResult> {
  const response = await fetchManagedJson(
    url,
    accessToken,
    'quota reset cards',
    withLanguageHeader(opts),
  );
  if (response.kind === 'error') return response;
  return { kind: 'ok', page: parseQuotaResetCardsPayload(response.payload) };
}

export async function fetchManagedQuotaResetCardEligibility(
  url: string,
  accessToken: string,
  opts: QuotaResetCardsFetchOptions = {},
): Promise<ManagedQuotaResetCardEligibilityResult> {
  const response = await fetchManagedJson(
    url,
    accessToken,
    'quota reset card eligibility',
    withLanguageHeader(opts),
  );
  if (response.kind === 'error') return response;
  const eligibility = parseQuotaResetCardEligibilityPayload(response.payload);
  if (eligibility === undefined) {
    return { kind: 'error', message: 'Unexpected quota reset card eligibility payload.' };
  }
  return { kind: 'ok', eligibility };
}

export async function fetchManagedQuotaResetCardUse(
  url: string,
  accessToken: string,
  opts: QuotaResetCardsFetchOptions = {},
): Promise<ManagedQuotaResetCardUseResult> {
  const response = await fetchManagedJson(
    url,
    accessToken,
    'quota reset card use',
    withLanguageHeader({ ...opts, method: 'POST' }),
  );
  if (response.kind === 'error') return response;
  const result = parseQuotaResetCardUsePayload(response.payload);
  if (result === undefined) {
    return { kind: 'error', message: 'Unexpected quota reset card use payload.' };
  }
  return { kind: 'ok', result };
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
