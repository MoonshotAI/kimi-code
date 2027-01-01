import { fetchManagedJson } from '@moonshot-ai/kimi-code-account';

import type {
  ClientConfigClient,
  ClientConfigFetchOptions,
  ClientConfigLookup,
} from '#/client-configs/node/client-configs';

import {
  NPS_STATUS_CHECK_THROTTLE_MS,
  NPS_SUBMISSION_STATUS_PATH,
  NPS_SURVEY_CONFIG_NAME,
  npsSubmissionStatusSchema,
  npsSurveyConfigSchema,
  type NpsSubmissionStatus,
  type NpsSurveyConfig,
} from '../common/nps';

export type NpsConfigClient = Pick<ClientConfigClient, 'get' | 'peek' | 'lookup' | 'region' | 'reset'>;

export async function getNpsSurveyConfig(
  client: NpsConfigClient,
  options: ClientConfigFetchOptions = {},
): Promise<NpsSurveyConfig | undefined> {
  return client.get(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, options);
}

export function peekNpsSurveyConfig(
  client: NpsConfigClient,
  now?: number,
): NpsSurveyConfig | undefined {
  return client.peek(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, now);
}

export async function lookupNpsSurveyConfig(
  client: NpsConfigClient,
  options: ClientConfigFetchOptions = {},
): Promise<ClientConfigLookup<NpsSurveyConfig>> {
  return client.lookup(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, options);
}

const CONFIG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface CloudNpsConfigSourceOptions
  extends Omit<ClientConfigFetchOptions, 'accessToken' | 'now'> {
  readonly now?: () => number;
}

export class CloudNpsConfigSource {
  private refreshed: { readonly fetchedAt: number; readonly config: NpsSurveyConfig } | undefined;

  constructor(
    private readonly client: NpsConfigClient,
    private readonly options: CloudNpsConfigSourceOptions = {},
  ) {}

  async get(accessToken: string): Promise<NpsSurveyConfig | undefined> {
    const now = this.now();
    if (this.refreshed !== undefined && now - this.refreshed.fetchedAt < CONFIG_CACHE_TTL_MS) {
      return this.refreshed.config;
    }
    const memHit = this.client.peek(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, now);
    if (memHit !== undefined) {
      return memHit;
    }
    const { now: _nowFn, ...fetchOptions } = this.options;
    return this.client.get(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, {
      ...fetchOptions,
      accessToken,
      now,
    });
  }

  peek(now = this.now()): NpsSurveyConfig | undefined {
    if (this.refreshed !== undefined && now - this.refreshed.fetchedAt < CONFIG_CACHE_TTL_MS) {
      return this.refreshed.config;
    }
    return this.client.peek(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, now);
  }

  async refresh(accessToken: string): Promise<NpsSurveyConfig | undefined> {
    const now = this.now();
    const { now: _nowFn, ...fetchOptions } = this.options;
    const lookup = await this.client.lookup(NPS_SURVEY_CONFIG_NAME, npsSurveyConfigSchema, {
      ...fetchOptions,
      accessToken,
      now,
    });
    if (lookup.status === 'missing') {
      this.client.reset(NPS_SURVEY_CONFIG_NAME);
      this.refreshed = { fetchedAt: now, config: { enable: false } };
      return this.refreshed.config;
    }
    if (lookup.status === 'found') {
      this.client.reset(NPS_SURVEY_CONFIG_NAME);
      this.refreshed = { fetchedAt: now, config: lookup.config };
      return lookup.config;
    }
    return this.peek(now);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

export interface NpsSubmissionStatusClientDeps {
  readonly baseUrl: () => string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly throttleMs?: number;
  readonly now?: () => number;
}

export interface CheckNpsSubmissionOptions {
  readonly throttle?: boolean;
}

interface RecentCheckEntry {
  readonly checkedAt: number;
  readonly result: NpsSubmissionStatus;
}

export class NpsSubmissionStatusClient {
  private readonly inFlight = new Map<string, Promise<NpsSubmissionStatus | undefined>>();
  private readonly recent = new Map<string, RecentCheckEntry>();

  constructor(private readonly deps: NpsSubmissionStatusClientDeps) {}

  async check(
    activityId: string,
    accessToken: string | undefined,
    options: CheckNpsSubmissionOptions = {},
  ): Promise<NpsSubmissionStatus | undefined> {
    const trimmedActivity = activityId.trim();
    const token = accessToken?.trim();
    if (trimmedActivity.length === 0 || token === undefined || token.length === 0) {
      return undefined;
    }

    const existing = this.inFlight.get(trimmedActivity);
    if (existing !== undefined) return existing;

    const throttleMs = this.deps.throttleMs ?? NPS_STATUS_CHECK_THROTTLE_MS;
    const now = this.now();
    if (options.throttle === true) {
      const cached = this.recent.get(trimmedActivity);
      if (cached !== undefined && now - cached.checkedAt < throttleMs) {
        return cached.result;
      }
    }

    const request = this.fetchStatus(trimmedActivity, token).then((result) => {
      if (result !== undefined) {
        this.recent.set(trimmedActivity, { checkedAt: this.now(), result });
      }
      return result;
    });
    this.inFlight.set(trimmedActivity, request);
    try {
      return await request;
    } finally {
      if (this.inFlight.get(trimmedActivity) === request) {
        this.inFlight.delete(trimmedActivity);
      }
    }
  }

  clear(): void {
    this.inFlight.clear();
    this.recent.clear();
  }

  private async fetchStatus(
    activityId: string,
    accessToken: string,
  ): Promise<NpsSubmissionStatus | undefined> {
    const base = this.deps.baseUrl().trim().replace(/\/+$/, '');
    if (base.length === 0) return undefined;
    const url = `${base}${NPS_SUBMISSION_STATUS_PATH}?activity_id=${encodeURIComponent(activityId)}`;
    const response = await fetchManagedJson(url, accessToken, 'NPS submission status', {
      method: 'GET',
      timeoutMs: this.deps.timeoutMs ?? 5000,
      ...(this.deps.fetchImpl === undefined ? {} : { fetchImpl: this.deps.fetchImpl }),
    });
    if (response.kind !== 'ok') return undefined;
    const parsed = npsSubmissionStatusSchema.safeParse(response.payload);
    if (!parsed.success) return undefined;
    if (parsed.data.activity_id !== undefined && parsed.data.activity_id !== activityId) {
      return undefined;
    }
    return parsed.data;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
