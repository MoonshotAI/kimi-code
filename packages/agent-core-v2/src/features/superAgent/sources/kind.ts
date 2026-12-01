import type { FetchLike } from '#/_base/utils/fetchLike';

import type { Trigger } from '../core/model';

export type SourceCursor = Readonly<Record<string, unknown>>;

export interface SourceContext {
  readonly instanceId: string;
  readonly config: Readonly<Record<string, unknown>>;
  readonly cursor?: SourceCursor;
  readonly threads?: readonly string[];
  readonly now: number;
  readonly fetch: FetchLike;
}

export interface SourceIssue {
  readonly key: string;
  readonly detail: string;
}

export interface SourcePullRequestOutcome {
  readonly threadKey: string;
  readonly state: 'merged' | 'closed';
  readonly reason?: string;
}

export interface SourcePollResult {
  readonly triggers: readonly Trigger[];
  readonly cursor: SourceCursor;
  readonly issues: readonly SourceIssue[];
  readonly backoffUntil?: number;
  readonly polledAt: number;
  readonly pullRequests?: readonly SourcePullRequestOutcome[];
  readonly ack?: () => Promise<void>;
}

export interface SourceMessage {
  readonly threadKey: string;
  readonly body: string;
  readonly idempotencyKey: string;
}

export interface SourceSendResult {
  readonly externalId: string;
  readonly duplicate: boolean;
  readonly at: number;
}

export interface SourceKind {
  readonly type: string;
  readonly title: string;
  readonly parseConfig: (raw: unknown) => Readonly<Record<string, unknown>>;
  readonly poll: (context: SourceContext) => Promise<SourcePollResult>;
  readonly send?: (context: SourceContext, message: SourceMessage) => Promise<SourceSendResult>;
}

export class SourceConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SourceConfigError';
  }
}

export class SourceSendError extends Error {
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    options: { readonly retryable: boolean; readonly retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'SourceSendError';
    this.retryable = options.retryable;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export const SOURCE_SEEN_LIMIT = 500;

export function triggerId(instanceId: string, externalId: string): string {
  return `${instanceId}:${externalId}`;
}

export function sourceConfigRecord(
  raw: unknown,
  sourceType: string,
): Readonly<Record<string, unknown>> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SourceConfigError(`${sourceType} source config must be an object`);
  }
  return raw as Readonly<Record<string, unknown>>;
}

export function optionalConfigString(
  config: Readonly<Record<string, unknown>>,
  key: string,
  sourceType: string,
): string | undefined {
  const value = config[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new SourceConfigError(`${sourceType} config "${key}" must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function optionalConfigBoolean(
  config: Readonly<Record<string, unknown>>,
  key: string,
  sourceType: string,
): boolean | undefined {
  const value = config[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new SourceConfigError(`${sourceType} config "${key}" must be a boolean`);
  }
  return value;
}

export function configStringArray(
  config: Readonly<Record<string, unknown>>,
  key: string,
  sourceType: string,
): readonly string[] {
  const value = config[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new SourceConfigError(`${sourceType} config "${key}" must be an array of strings`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new SourceConfigError(
        `${sourceType} config "${key}[${String(index)}]" must be a non-empty string`,
      );
    }
    return entry.trim();
  });
}

export function cursorSeen(cursor: SourceCursor | undefined): readonly string[] {
  const value = cursor?.['seen'];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export function nextSeen(
  previous: readonly string[],
  appended: readonly string[],
  limit: number = SOURCE_SEEN_LIMIT,
): readonly string[] {
  const merged = [...previous];
  const known = new Set(merged);
  for (const id of appended) {
    if (known.has(id)) continue;
    known.add(id);
    merged.push(id);
  }
  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

export function parseIsoTime(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

export function isoWithOverlap(iso: string, overlapMs: number): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed - overlapMs).toISOString();
}
