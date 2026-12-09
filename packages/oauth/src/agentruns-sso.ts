import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
  DeviceCodeTimeoutError,
  OAuthAccessDeniedError,
  OAuthConnectionError,
  OAuthError,
  OAuthUnauthorizedError,
} from './errors';
import { defaultRefreshThreshold } from './oauth-manager';
import type { TokenStorage } from './storage';
import type { DeviceAuthorization, TokenInfo } from './types';
import { isRecord } from './utils';

export const AGENTRUNS_SSO_STORAGE_KEY = 'agentruns-sso';
export const DEFAULT_AGENTRUNS_OAUTH_HOST =
  typeof (globalThis as { __AGENTRUNS_DEFAULT_OAUTH_HOST__?: unknown }).__AGENTRUNS_DEFAULT_OAUTH_HOST__ === 'string' &&
  ((globalThis as { __AGENTRUNS_DEFAULT_OAUTH_HOST__?: string }).__AGENTRUNS_DEFAULT_OAUTH_HOST__ ?? '').trim().length > 0
    ? ((globalThis as { __AGENTRUNS_DEFAULT_OAUTH_HOST__?: string }).__AGENTRUNS_DEFAULT_OAUTH_HOST__ ?? '').trim()
    : 'http://127.0.0.1:5173';
export const DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID = 'kimi-code-desktop';
export const DEFAULT_AGENTRUNS_SSO_SCOPE = 'openid profile email';

const DEVICE_CODE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
const DEFAULT_DEVICE_TIMEOUT_MS = 10 * 60 * 1000;
const TERMINAL_RETENTION_MS = 5 * 60 * 1000;
const MAX_CONSECUTIVE_POLL_NETWORK_ERRORS = 3;

export interface AgentRunsSsoConfig {
  readonly oauthHost: string;
  readonly clientId: string;
  readonly scope: string;
}

export interface AgentRunsSsoEnv {
  readonly AGENTRUNS_OAUTH_HOST?: string;
  readonly AGENTRUNS_OAUTH_CLIENT_ID?: string;
}

export function resolveAgentRunsSsoConfig(
  env: AgentRunsSsoEnv = process.env as AgentRunsSsoEnv,
): AgentRunsSsoConfig {
  const host = (env.AGENTRUNS_OAUTH_HOST ?? DEFAULT_AGENTRUNS_OAUTH_HOST).trim().replace(/\/+$/, '');
  const clientId = (env.AGENTRUNS_OAUTH_CLIENT_ID ?? DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID).trim();
  return {
    oauthHost: host.length > 0 ? host : DEFAULT_AGENTRUNS_OAUTH_HOST,
    clientId: clientId.length > 0 ? clientId : DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID,
    scope: DEFAULT_AGENTRUNS_SSO_SCOPE,
  };
}

export const agentRunsUserInfoSchema = z.object({
  sub: z.string().min(1),
  preferredUsername: z.string().min(1),
  username: z.string().min(1),
  name: z.string().min(1),
  displayName: z.string().min(1),
  email: z.string().optional(),
  isPlatformAdmin: z.boolean(),
  tenantId: z.string(),
  tenantCode: z.string(),
  tenantName: z.string(),
  roles: z.array(z.string()),
});

export type AgentRunsUserInfo = z.infer<typeof agentRunsUserInfoSchema>;

export function parseAgentRunsUserInfo(payload: unknown): AgentRunsUserInfo | null {
  if (!isRecord(payload)) return null;
  const sub = readString(payload, 'sub');
  const preferredUsername = readString(payload, 'preferred_username') ?? readString(payload, 'username');
  if (!sub || !preferredUsername) return null;
  const displayName =
    readString(payload, 'display_name') ?? readString(payload, 'name') ?? preferredUsername;
  const rolesRaw = payload['roles'];
  const roles = Array.isArray(rolesRaw)
    ? rolesRaw.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
  const email = readString(payload, 'email');
  return {
    sub,
    preferredUsername,
    username: readString(payload, 'username') ?? preferredUsername,
    name: readString(payload, 'name') ?? displayName,
    displayName,
    ...(email !== undefined ? { email } : {}),
    isPlatformAdmin: payload['is_platform_admin'] === true,
    tenantId: readString(payload, 'tenant_id') ?? '',
    tenantCode: readString(payload, 'tenant_code') ?? '',
    tenantName: readString(payload, 'tenant_name') ?? '',
    roles,
  };
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export interface AgentRunsFetchOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

async function postOAuthForm(
  url: string,
  params: Record<string, string>,
  options: AgentRunsFetchOptions = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
  if (options.signal !== undefined) signals.push(options.signal);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.any(signals),
    });
  } catch (error) {
    throw new OAuthConnectionError(
      `AgentRuns OAuth request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (isRecord(parsed)) data = parsed;
  } catch {}
  return { status: response.status, data };
}

function parseTokenPayload(payload: Record<string, unknown>, nowSec: number): TokenInfo {
  const accessToken = readString(payload, 'access_token');
  const refreshToken = readString(payload, 'refresh_token');
  const expiresIn = Number(payload['expires_in']);
  if (!accessToken) throw new OAuthError('AgentRuns OAuth response missing access_token');
  if (!refreshToken) throw new OAuthError('AgentRuns OAuth response missing refresh_token');
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new OAuthError('AgentRuns OAuth response missing valid expires_in');
  }
  return {
    accessToken,
    refreshToken,
    expiresAt: nowSec + expiresIn,
    expiresIn,
    scope: readString(payload, 'scope') ?? '',
    tokenType: readString(payload, 'token_type') ?? 'Bearer',
  };
}

export async function requestAgentRunsDeviceAuthorization(
  config: AgentRunsSsoConfig,
  options: AgentRunsFetchOptions = {},
): Promise<DeviceAuthorization> {
  const url = `${config.oauthHost}/api/oauth/device_authorization`;
  const { status, data } = await postOAuthForm(
    url,
    { client_id: config.clientId, scope: config.scope },
    options,
  );
  if (status !== 200) {
    const detail = readString(data, 'error_description') ?? readString(data, 'error') ?? `HTTP ${status}`;
    throw new OAuthError(`AgentRuns device authorization failed: ${detail}`);
  }
  const deviceCode = readString(data, 'device_code');
  const userCode = readString(data, 'user_code');
  const verificationUriComplete = readString(data, 'verification_uri_complete');
  if (!deviceCode || !userCode || !verificationUriComplete) {
    throw new OAuthError('AgentRuns device authorization response missing required fields');
  }
  return {
    deviceCode,
    userCode,
    verificationUri: readString(data, 'verification_uri') ?? '',
    verificationUriComplete,
    expiresIn: data['expires_in'] !== undefined ? Number(data['expires_in']) : null,
    interval: Number(data['interval'] ?? 5),
  };
}

export type AgentRunsPollResult =
  | { readonly kind: 'success'; readonly token: TokenInfo }
  | { readonly kind: 'pending'; readonly errorCode: 'authorization_pending' | 'slow_down' }
  | { readonly kind: 'expired' }
  | { readonly kind: 'denied'; readonly description: string };

export async function pollAgentRunsDeviceToken(
  config: AgentRunsSsoConfig,
  deviceCode: string,
  options: AgentRunsFetchOptions & { readonly nowSec?: number } = {},
): Promise<AgentRunsPollResult> {
  const url = `${config.oauthHost}/api/oauth/token`;
  const { status, data } = await postOAuthForm(
    url,
    {
      client_id: config.clientId,
      device_code: deviceCode,
      grant_type: DEVICE_CODE_GRANT_TYPE,
    },
    options,
  );
  if (status === 200 && typeof data['access_token'] === 'string') {
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    return { kind: 'success', token: parseTokenPayload(data, nowSec) };
  }
  const errorCode = readString(data, 'error') ?? 'unknown_error';
  const description = readString(data, 'error_description') ?? '';
  switch (errorCode) {
    case 'authorization_pending':
    case 'slow_down':
      return { kind: 'pending', errorCode };
    case 'expired_token':
      return { kind: 'expired' };
    case 'access_denied':
      return { kind: 'denied', description };
    default:
      throw new OAuthError(`AgentRuns device token polling failed (${errorCode}): ${description || status}`);
  }
}

export async function refreshAgentRunsToken(
  config: AgentRunsSsoConfig,
  refreshToken: string,
  options: AgentRunsFetchOptions & { readonly nowSec?: number } = {},
): Promise<TokenInfo> {
  const url = `${config.oauthHost}/api/oauth/token`;
  const { status, data } = await postOAuthForm(
    url,
    {
      client_id: config.clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    },
    options,
  );
  if (status === 200 && typeof data['access_token'] === 'string') {
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    return parseTokenPayload(data, nowSec);
  }
  const errorCode = readString(data, 'error') ?? 'unknown_error';
  const description = readString(data, 'error_description') ?? `HTTP ${status}`;
  if (status === 401 || status === 403 || errorCode === 'invalid_grant' || errorCode === 'invalid_client') {
    throw new OAuthUnauthorizedError(description);
  }
  throw new OAuthError(`AgentRuns token refresh failed (${errorCode}): ${description}`);
}

export async function fetchAgentRunsUserInfo(
  config: AgentRunsSsoConfig,
  accessToken: string,
  options: AgentRunsFetchOptions = {},
): Promise<AgentRunsUserInfo> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const url = `${config.oauthHost}/api/oauth/userinfo`;
  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
  if (options.signal !== undefined) signals.push(options.signal);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.any(signals),
    });
  } catch (error) {
    throw new OAuthConnectionError(
      `AgentRuns userinfo request failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new OAuthUnauthorizedError(`AgentRuns userinfo rejected token (HTTP ${response.status})`);
  }
  if (!response.ok) {
    throw new OAuthError(`AgentRuns userinfo failed (HTTP ${response.status})`);
  }
  const parsed: unknown = await response.json();
  const userInfo = parseAgentRunsUserInfo(parsed);
  if (!userInfo) {
    throw new OAuthError('AgentRuns userinfo returned malformed payload');
  }
  return userInfo;
}

export async function revokeAgentRunsToken(
  config: AgentRunsSsoConfig,
  refreshToken: string,
  options: AgentRunsFetchOptions = {},
): Promise<void> {
  const url = `${config.oauthHost}/api/oauth/revoke`;
  await postOAuthForm(
    url,
    {
      client_id: config.clientId,
      token: refreshToken,
      token_type_hint: 'refresh_token',
    },
    options,
  );
}

export type AgentRunsSsoFlowStatus = 'pending' | 'authenticated' | 'denied' | 'expired' | 'cancelled' | 'error';

export interface AgentRunsSsoFlowSnapshot {
  readonly flowId: string;
  readonly status: AgentRunsSsoFlowStatus;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly userCode: string;
  readonly expiresIn: number;
  readonly interval: number;
  readonly expiresAt: string;
  readonly resolvedAt?: string;
  readonly errorMessage?: string;
}

export interface AgentRunsSsoStatus {
  readonly signedIn: boolean;
  readonly oauthHost: string;
  readonly clientId: string;
  readonly userInfo: AgentRunsUserInfo | null;
}

export type AgentRunsSsoUserInfoResult =
  | { readonly kind: 'ok'; readonly userInfo: AgentRunsUserInfo }
  | { readonly kind: 'unauthenticated'; readonly reason?: string }
  | { readonly kind: 'error'; readonly message: string };

interface ActiveFlowState {
  readonly flowId: string;
  readonly controller: AbortController;
  readonly device: DeviceAuthorization;
  readonly expiresAtMs: number;
  status: AgentRunsSsoFlowStatus;
  resolvedAt?: string;
  errorMessage?: string;
  gcTimer?: ReturnType<typeof setTimeout>;
}

export interface AgentRunsSsoManagerOptions {
  readonly storage: TokenStorage;
  readonly config?: AgentRunsSsoConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly storageKey?: string;
  readonly deviceCodeTimeoutMs?: number;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class AgentRunsSsoManager {
  private readonly storage: TokenStorage;
  private readonly configOverride: AgentRunsSsoConfig | undefined;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly nowSec: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly storageKey: string;
  private readonly deviceCodeTimeoutMs: number;

  private activeFlow: ActiveFlowState | undefined;
  private cachedUserInfo: AgentRunsUserInfo | null = null;
  private inFlightRefresh: Promise<TokenInfo> | undefined;
  private sessionGeneration = 0;

  constructor(options: AgentRunsSsoManagerOptions) {
    this.storage = options.storage;
    this.configOverride = options.config;
    this.fetchImpl = options.fetchImpl;
    this.nowSec = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.sleep = options.sleep ?? defaultSleep;
    this.storageKey = options.storageKey ?? AGENTRUNS_SSO_STORAGE_KEY;
    this.deviceCodeTimeoutMs = options.deviceCodeTimeoutMs ?? DEFAULT_DEVICE_TIMEOUT_MS;
  }

  getConfig(): AgentRunsSsoConfig {
    return this.configOverride ?? resolveAgentRunsSsoConfig();
  }

  async startLogin(): Promise<AgentRunsSsoFlowSnapshot> {
    this.cancelCurrentFlow();
    const config = this.getConfig();
    const device = await requestAgentRunsDeviceAuthorization(config, {
      fetchImpl: this.fetchImpl,
    });
    const expiresIn = device.expiresIn ?? Math.ceil(this.deviceCodeTimeoutMs / 1000);
    const expiresAtMs = this.nowSec() * 1000 + expiresIn * 1000;
    const flow: ActiveFlowState = {
      flowId: `agentruns_${randomUUID()}`,
      controller: new AbortController(),
      device,
      expiresAtMs,
      status: 'pending',
    };
    this.activeFlow = flow;
    void this.pollLoop(flow, config);
    return this.toSnapshot(flow);
  }

  getFlow(): AgentRunsSsoFlowSnapshot | null {
    return this.activeFlow ? this.toSnapshot(this.activeFlow) : null;
  }

  cancelLogin(): { readonly cancelled: boolean; readonly status: AgentRunsSsoFlowStatus } {
    if (!this.activeFlow || this.activeFlow.status !== 'pending') {
      return { cancelled: false, status: this.activeFlow?.status ?? 'cancelled' };
    }
    this.cancelCurrentFlow();
    return { cancelled: true, status: 'cancelled' };
  }

  async getStatus(): Promise<AgentRunsSsoStatus> {
    const config = this.getConfig();
    const token = await this.storage.load(this.storageKey);
    const signedIn = token !== undefined && token.accessToken.length > 0;
    if (!signedIn) {
      this.cachedUserInfo = null;
    }
    return {
      signedIn,
      oauthHost: config.oauthHost,
      clientId: config.clientId,
      userInfo: signedIn ? this.cachedUserInfo : null,
    };
  }

  async getUserInfo(options: { readonly forceRefresh?: boolean } = {}): Promise<AgentRunsSsoUserInfoResult> {
    const config = this.getConfig();
    const stored = await this.storage.load(this.storageKey);
    if (!stored || !stored.accessToken) {
      this.cachedUserInfo = null;
      return { kind: 'unauthenticated' };
    }

    let token = stored;
    try {
      token = await this.ensureFreshToken(config, stored, options.forceRefresh === true);
    } catch (error) {
      if (error instanceof OAuthUnauthorizedError) {
        await this.clearLocalSession();
        return { kind: 'unauthenticated', reason: error.message };
      }
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
    }

    try {
      const info = await fetchAgentRunsUserInfo(config, token.accessToken, {
        fetchImpl: this.fetchImpl,
      });
      this.cachedUserInfo = info;
      return { kind: 'ok', userInfo: info };
    } catch (error) {
      if (error instanceof OAuthUnauthorizedError) {
        if (token.refreshToken) {
          try {
            const refreshed = await this.performRefresh(config, token.refreshToken);
            const info = await fetchAgentRunsUserInfo(config, refreshed.accessToken, {
              fetchImpl: this.fetchImpl,
            });
            this.cachedUserInfo = info;
            return { kind: 'ok', userInfo: info };
          } catch (retryError) {
            if (retryError instanceof OAuthUnauthorizedError) {
              await this.clearLocalSession();
              return { kind: 'unauthenticated', reason: retryError.message };
            }
            return {
              kind: 'error',
              message: retryError instanceof Error ? retryError.message : String(retryError),
            };
          }
        }
        await this.clearLocalSession();
        return { kind: 'unauthenticated', reason: error.message };
      }
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
    }
  }

  async logout(): Promise<{ readonly loggedOut: true }> {
    this.cancelCurrentFlow();
    const config = this.getConfig();
    const stored = await this.storage.load(this.storageKey);
    this.sessionGeneration += 1;
    if (stored?.refreshToken) {
      try {
        await revokeAgentRunsToken(config, stored.refreshToken, { fetchImpl: this.fetchImpl });
      } catch {
      }
    }
    await this.clearLocalSession();
    return { loggedOut: true };
  }

  private async clearLocalSession(): Promise<void> {
    this.sessionGeneration += 1;
    this.cachedUserInfo = null;
    await this.storage.remove(this.storageKey);
  }

  private async ensureFreshToken(
    config: AgentRunsSsoConfig,
    token: TokenInfo,
    force: boolean,
  ): Promise<TokenInfo> {
    const remaining = token.expiresAt - this.nowSec();
    const threshold = defaultRefreshThreshold(token.expiresIn);
    if (!force && token.expiresAt > 0 && remaining >= threshold) {
      return token;
    }
    if (!token.refreshToken) {
      if (remaining > 0) return token;
      throw new OAuthUnauthorizedError('AgentRuns session expired without refresh_token');
    }
    return this.performRefresh(config, token.refreshToken);
  }

  private async performRefresh(config: AgentRunsSsoConfig, refreshToken: string): Promise<TokenInfo> {
    if (this.inFlightRefresh !== undefined) {
      return this.inFlightRefresh;
    }
    const generation = this.sessionGeneration;
    const task = (async () => {
      const next = await refreshAgentRunsToken(config, refreshToken, {
        fetchImpl: this.fetchImpl,
        nowSec: this.nowSec(),
      });
      if (this.sessionGeneration !== generation) {
        throw new OAuthUnauthorizedError('AgentRuns session changed during token refresh');
      }
      await this.storage.save(this.storageKey, next);
      return next;
    })().finally(() => {
      this.inFlightRefresh = undefined;
    });
    this.inFlightRefresh = task;
    return task;
  }

  private cancelCurrentFlow(): void {
    if (this.activeFlow && this.activeFlow.status === 'pending') {
      this.activeFlow.controller.abort();
      this.finishFlow(this.activeFlow, 'cancelled');
    }
  }

  private finishFlow(
    flow: ActiveFlowState,
    status: Exclude<AgentRunsSsoFlowStatus, 'pending'>,
    errorMessage?: string,
  ): void {
    if (flow.status !== 'pending') return;
    flow.status = status;
    flow.resolvedAt = new Date(this.nowSec() * 1000).toISOString();
    flow.errorMessage = errorMessage;
    const timer = setTimeout(() => {
      if (this.activeFlow === flow) {
        this.activeFlow = undefined;
      }
    }, TERMINAL_RETENTION_MS);
    timer.unref?.();
    flow.gcTimer = timer;
  }

  private async pollLoop(flow: ActiveFlowState, config: AgentRunsSsoConfig): Promise<void> {
    let intervalSec = Math.max(1, flow.device.interval || 5);
    let consecutiveNetworkErrors = 0;
    try {
      while (!flow.controller.signal.aborted) {
        if (this.nowSec() * 1000 >= flow.expiresAtMs) {
          throw new DeviceCodeTimeoutError('AgentRuns device authorization timed out');
        }
        let result: AgentRunsPollResult;
        try {
          result = await pollAgentRunsDeviceToken(config, flow.device.deviceCode, {
            fetchImpl: this.fetchImpl,
            signal: flow.controller.signal,
            nowSec: this.nowSec(),
          });
          consecutiveNetworkErrors = 0;
        } catch (error) {
          if (flow.controller.signal.aborted) return;
          if (error instanceof OAuthConnectionError) {
            consecutiveNetworkErrors += 1;
            if (consecutiveNetworkErrors < MAX_CONSECUTIVE_POLL_NETWORK_ERRORS) {
              await this.sleep(intervalSec * 1000, flow.controller.signal);
              continue;
            }
          }
          throw error;
        }
        if (flow.controller.signal.aborted) return;
        if (result.kind === 'success') {
          this.sessionGeneration += 1;
          await this.storage.save(this.storageKey, result.token);
          try {
            this.cachedUserInfo = await fetchAgentRunsUserInfo(config, result.token.accessToken, {
              fetchImpl: this.fetchImpl,
            });
          } catch {
          }
          this.finishFlow(flow, 'authenticated');
          return;
        }
        if (result.kind === 'denied') {
          throw new OAuthAccessDeniedError(result.description || 'Authorization denied');
        }
        if (result.kind === 'expired') {
          throw new DeviceCodeTimeoutError('Device code expired');
        }
        if (result.errorCode === 'slow_down') {
          intervalSec += 5;
        }
        await this.sleep(intervalSec * 1000, flow.controller.signal);
      }
    } catch (error) {
      if (flow.controller.signal.aborted) return;
      if (error instanceof DeviceCodeTimeoutError) {
        this.finishFlow(flow, 'expired', error.message);
      } else if (error instanceof OAuthAccessDeniedError) {
        this.finishFlow(flow, 'denied', error.message);
      } else {
        this.finishFlow(flow, 'error', error instanceof Error ? error.message : String(error));
      }
    }
  }

  private toSnapshot(flow: ActiveFlowState): AgentRunsSsoFlowSnapshot {
    const expiresIn = Math.max(0, Math.ceil((flow.expiresAtMs - this.nowSec() * 1000) / 1000));
    return {
      flowId: flow.flowId,
      status: flow.status,
      verificationUri: flow.device.verificationUri,
      verificationUriComplete: flow.device.verificationUriComplete,
      userCode: flow.device.userCode,
      expiresIn,
      interval: flow.device.interval,
      expiresAt: new Date(flow.expiresAtMs).toISOString(),
      ...(flow.resolvedAt !== undefined ? { resolvedAt: flow.resolvedAt } : {}),
      ...(flow.errorMessage !== undefined ? { errorMessage: flow.errorMessage } : {}),
    };
  }
}
