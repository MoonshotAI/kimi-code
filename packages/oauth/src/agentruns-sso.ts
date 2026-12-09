import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import {
  DeviceCodeTimeoutError,
  OAuthAccessDeniedError,
  OAuthConnectionError,
  OAuthError,
  OAuthUnauthorizedError,
} from './errors';
import { defaultRefreshThreshold } from './oauth-manager';
import { postOAuthForm, tokenFromResponse } from './oauth-transport';
import { OAuthTokenTransaction } from './oauth-token-transaction';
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
  const host = (env.AGENTRUNS_OAUTH_HOST ?? DEFAULT_AGENTRUNS_OAUTH_HOST).trim();
  const clientId = (env.AGENTRUNS_OAUTH_CLIENT_ID ?? DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID).trim();
  const oauthHost = (host.length > 0 ? host : DEFAULT_AGENTRUNS_OAUTH_HOST).replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(oauthHost);
  } catch {
    throw new OAuthError('AGENTRUNS_OAUTH_HOST must be an HTTP or HTTPS URL without credentials');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username !== '' || url.password !== '') {
    throw new OAuthError('AGENTRUNS_OAUTH_HOST must be an HTTP or HTTPS URL without credentials');
  }
  return {
    oauthHost: url.toString().replace(/\/+$/, ''),
    clientId: clientId.length > 0 ? clientId : DEFAULT_AGENTRUNS_OAUTH_CLIENT_ID,
    scope: DEFAULT_AGENTRUNS_SSO_SCOPE,
  };
}

export function resolveAgentRunsSsoStorageKey(
  config: AgentRunsSsoConfig,
  namespace = AGENTRUNS_SSO_STORAGE_KEY,
): string {
  const normalized = resolveAgentRunsSsoConfig({
    AGENTRUNS_OAUTH_HOST: config.oauthHost,
    AGENTRUNS_OAUTH_CLIENT_ID: config.clientId,
  });
  const digest = createHash('sha256')
    .update(JSON.stringify([normalized.oauthHost, normalized.clientId]))
    .digest('hex');
  return `${namespace}-${digest}`;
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

export async function requestAgentRunsDeviceAuthorization(
  config: AgentRunsSsoConfig,
  options: AgentRunsFetchOptions = {},
): Promise<DeviceAuthorization> {
  const url = `${config.oauthHost}/api/oauth/device_authorization`;
  const { status, data } = await postOAuthForm(
    url,
    { client_id: config.clientId, scope: config.scope },
    undefined,
    { ...options, requestName: 'AgentRuns OAuth' },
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
    undefined,
    { ...options, requestName: 'AgentRuns OAuth' },
  );
  if (status === 200 && typeof data['access_token'] === 'string') {
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    return {
      kind: 'success',
      token: tokenFromResponse(data, {
        nowSec,
        responseName: 'AgentRuns OAuth response',
        defaultEmptyTokenType: true,
      }),
    };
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
    undefined,
    { ...options, requestName: 'AgentRuns OAuth' },
  );
  if (status === 200 && typeof data['access_token'] === 'string') {
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    return tokenFromResponse(data, {
      nowSec,
      responseName: 'AgentRuns OAuth response',
      defaultEmptyTokenType: true,
    });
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
    undefined,
    { ...options, requestName: 'AgentRuns OAuth' },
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

interface AgentRunsSsoSession {
  readonly config: AgentRunsSsoConfig;
  readonly key: string;
  readonly tokens: OAuthTokenTransaction<TokenInfo>;
}

interface LoginOperation {
  readonly controller: AbortController;
  readonly session: AgentRunsSsoSession;
  flow?: ActiveFlowState;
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
  private loginOperation: LoginOperation | undefined;
  private session: AgentRunsSsoSession | undefined;
  private cachedUserInfo: { readonly token: TokenInfo; readonly info: AgentRunsUserInfo } | undefined;
  private inFlightRefresh: {
    readonly session: AgentRunsSsoSession;
    readonly generation: number;
    readonly token: TokenInfo;
    readonly promise: Promise<TokenInfo | undefined>;
  } | undefined;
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
    if (this.configOverride === undefined) return resolveAgentRunsSsoConfig();
    return {
      ...resolveAgentRunsSsoConfig({
        AGENTRUNS_OAUTH_HOST: this.configOverride.oauthHost,
        AGENTRUNS_OAUTH_CLIENT_ID: this.configOverride.clientId,
      }),
      scope: this.configOverride.scope,
    };
  }

  private getSession(): AgentRunsSsoSession {
    const config = this.getConfig();
    const key = resolveAgentRunsSsoStorageKey(config, this.storageKey);
    if (this.session?.key !== key) {
      this.cancelCurrentFlow();
      this.sessionGeneration += 1;
      this.cachedUserInfo = undefined;
      this.session = {
        config,
        key,
        tokens: new OAuthTokenTransaction<TokenInfo>({
          key,
          read: () => this.storage.load(key),
          write: (token) => this.storage.save(key, token),
          remove: () => this.storage.remove(key),
          parse: () => undefined,
        }),
      };
    }
    return this.session;
  }

  private isCurrentSession(session: AgentRunsSsoSession, generation: number): boolean {
    return this.isConfiguredSession(session) && this.sessionGeneration === generation;
  }

  private isCurrentLogin(operation: LoginOperation): boolean {
    return this.isConfiguredSession(operation.session) && this.loginOperation === operation &&
      !operation.controller.signal.aborted;
  }

  private isConfiguredSession(session: AgentRunsSsoSession): boolean {
    try {
      return this.getSession() === session;
    } catch {
      this.cancelCurrentFlow();
      return false;
    }
  }

  async startLogin(): Promise<AgentRunsSsoFlowSnapshot> {
    const session = this.getSession();
    this.cancelCurrentFlow();
    if (this.activeFlow?.gcTimer !== undefined) clearTimeout(this.activeFlow.gcTimer);
    this.activeFlow = undefined;
    const operation: LoginOperation = { session, controller: new AbortController() };
    this.loginOperation = operation;
    try {
      const device = await requestAgentRunsDeviceAuthorization(session.config, {
        fetchImpl: this.fetchImpl,
        signal: operation.controller.signal,
      });
      if (!this.isCurrentLogin(operation)) throw new OAuthError('AgentRuns login was cancelled');
      const expiresIn = device.expiresIn ?? Math.ceil(this.deviceCodeTimeoutMs / 1000);
      const flow: ActiveFlowState = {
        flowId: `agentruns_${randomUUID()}`,
        controller: operation.controller,
        device,
        expiresAtMs: this.nowSec() * 1000 + expiresIn * 1000,
        status: 'pending',
      };
      operation.flow = flow;
      this.activeFlow = flow;
      void this.pollLoop(operation, flow);
      return this.toSnapshot(flow);
    } catch (error) {
      if (this.loginOperation === operation) this.loginOperation = undefined;
      throw error;
    }
  }

  getFlow(): AgentRunsSsoFlowSnapshot | null {
    this.getSession();
    return this.activeFlow ? this.toSnapshot(this.activeFlow) : null;
  }

  cancelLogin(): { readonly cancelled: boolean; readonly status: AgentRunsSsoFlowStatus } {
    if (this.loginOperation === undefined) {
      return { cancelled: false, status: this.activeFlow?.status ?? 'cancelled' };
    }
    this.cancelCurrentFlow();
    return { cancelled: true, status: 'cancelled' };
  }

  async getStatus(): Promise<AgentRunsSsoStatus> {
    const session = this.getSession();
    const token = await session.tokens.read();
    return {
      signedIn: token !== undefined && token.accessToken.length > 0,
      oauthHost: session.config.oauthHost,
      clientId: session.config.clientId,
      userInfo: isDeepStrictEqual(this.cachedUserInfo?.token, token)
        ? this.cachedUserInfo?.info ?? null : null,
    };
  }

  async getUserInfo(options: { readonly forceRefresh?: boolean } = {}): Promise<AgentRunsSsoUserInfoResult> {
    const session = this.getSession();
    const generation = this.sessionGeneration;
    let token = await session.tokens.read();
    if (!this.isCurrentSession(session, generation)) return this.sessionChangedResult();
    if (!token?.accessToken) return { kind: 'unauthenticated' };
    try {
      const remaining = token.expiresAt - this.nowSec();
      if (options.forceRefresh === true || remaining < defaultRefreshThreshold(token.expiresIn)) {
        token = await this.performRefresh(session, generation, token);
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!token || !this.isCurrentSession(session, generation)) return await this.sessionChangedResult();
        const requestedToken = token;
        try {
          const info = await fetchAgentRunsUserInfo(session.config, requestedToken.accessToken, {
            fetchImpl: this.fetchImpl,
          });
          const current = await session.tokens.read();
          if (!this.isCurrentSession(session, generation)) return await this.sessionChangedResult();
          if (!isDeepStrictEqual(current, requestedToken)) {
            token = current;
            continue;
          }
          this.cachedUserInfo = { token: requestedToken, info };
          return { kind: 'ok', userInfo: info };
        } catch (error) {
          if (!(error instanceof OAuthUnauthorizedError)) throw error;
          if (attempt === 0) {
            token = await this.performRefresh(session, generation, requestedToken);
          } else {
            await session.tokens.compareAndSet(requestedToken, undefined, {
              isCurrent: () => this.isCurrentSession(session, generation),
            });
            return await this.sessionChangedResult();
          }
        }
      }
      return { kind: 'error', message: 'AgentRuns credentials changed during account lookup; retry' };
    } catch (error) {
      if (!this.isCurrentSession(session, generation)) return this.sessionChangedResult();
      return { kind: 'error', message: error instanceof Error ? error.message : String(error) };
    }
  }

  private async sessionChangedResult(): Promise<AgentRunsSsoUserInfoResult> {
    const status = await this.getStatus();
    return status.signedIn
      ? { kind: 'error', message: 'AgentRuns session changed during account lookup; retry' }
      : { kind: 'unauthenticated' };
  }

  async logout(): Promise<{ readonly loggedOut: true }> {
    const session = this.getSession();
    this.cancelCurrentFlow();
    const generation = ++this.sessionGeneration;
    let stored: TokenInfo | undefined;
    while (this.isCurrentSession(session, generation)) {
      stored = await session.tokens.read();
      if (!this.isCurrentSession(session, generation)) return { loggedOut: true };
      const cleared = await session.tokens.compareAndSet(stored, undefined, {
        isCurrent: () => this.isCurrentSession(session, generation),
        onCommit: () => { this.cachedUserInfo = undefined; },
      });
      if (cleared) break;
    }
    if (stored?.refreshToken) {
      try {
        await revokeAgentRunsToken(session.config, stored.refreshToken, { fetchImpl: this.fetchImpl });
      } catch {}
    }
    return { loggedOut: true };
  }

  private performRefresh(
    session: AgentRunsSsoSession,
    generation: number,
    token: TokenInfo,
  ): Promise<TokenInfo | undefined> {
    const active = this.inFlightRefresh;
    if (active?.session === session && active.generation === generation && isDeepStrictEqual(active.token, token)) {
      return active.promise;
    }
    const promise = session.tokens.serializeRefresh(token.refreshToken, () => this.refreshCurrentToken(session, generation, token)).finally(() => {
      if (this.inFlightRefresh?.promise === promise) this.inFlightRefresh = undefined;
    });
    this.inFlightRefresh = { session, generation, token, promise };
    return promise;
  }

  private async refreshCurrentToken(
    session: AgentRunsSsoSession,
    generation: number,
    token: TokenInfo,
  ): Promise<TokenInfo | undefined> {
    const current = await session.tokens.read();
    if (!this.isCurrentSession(session, generation)) return undefined;
    if (!isDeepStrictEqual(current, token)) return current;
    if (!token.refreshToken) {
      if (token.expiresAt > this.nowSec()) return token;
      await session.tokens.compareAndSet(token, undefined, {
        isCurrent: () => this.isCurrentSession(session, generation),
      });
      return undefined;
    }
    let next: TokenInfo;
    try {
      next = await refreshAgentRunsToken(session.config, token.refreshToken, {
        fetchImpl: this.fetchImpl,
        nowSec: this.nowSec(),
      });
    } catch (error) {
      if (!this.isCurrentSession(session, generation)) return undefined;
      if (!(error instanceof OAuthUnauthorizedError)) throw error;
      await session.tokens.compareAndSet(token, undefined, {
        isCurrent: () => this.isCurrentSession(session, generation),
      });
      return session.tokens.read();
    }
    await session.tokens.compareAndSet(token, next, {
      isCurrent: () => this.isCurrentSession(session, generation),
    });
    return this.isCurrentSession(session, generation) ? session.tokens.read() : undefined;
  }

  private cancelCurrentFlow(): void {
    const operation = this.loginOperation;
    if (operation === undefined) return;
    this.loginOperation = undefined;
    operation.controller.abort();
    if (operation.flow !== undefined) this.finishFlow(operation.flow, 'cancelled');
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

  private async pollLoop(operation: LoginOperation, flow: ActiveFlowState): Promise<void> {
    const { session } = operation;
    let intervalSec = Math.max(1, flow.device.interval || 5);
    let consecutiveNetworkErrors = 0;
    try {
      while (this.isCurrentLogin(operation)) {
        if (this.nowSec() * 1000 >= flow.expiresAtMs) {
          throw new DeviceCodeTimeoutError('AgentRuns device authorization timed out');
        }
        let result: AgentRunsPollResult;
        try {
          result = await pollAgentRunsDeviceToken(session.config, flow.device.deviceCode, {
            fetchImpl: this.fetchImpl,
            signal: flow.controller.signal,
            nowSec: this.nowSec(),
          });
          consecutiveNetworkErrors = 0;
        } catch (error) {
          if (!this.isCurrentLogin(operation)) return;
          if (error instanceof OAuthConnectionError) {
            consecutiveNetworkErrors += 1;
            if (consecutiveNetworkErrors < MAX_CONSECUTIVE_POLL_NETWORK_ERRORS) {
              await this.sleep(intervalSec * 1000, flow.controller.signal);
              continue;
            }
          }
          throw error;
        }
        if (!this.isCurrentLogin(operation)) return;
        if (result.kind === 'success') {
          let info: AgentRunsUserInfo | undefined;
          try {
            info = await fetchAgentRunsUserInfo(session.config, result.token.accessToken, {
              fetchImpl: this.fetchImpl,
              signal: flow.controller.signal,
            });
          } catch {}
          while (this.isCurrentLogin(operation)) {
            const previous = await session.tokens.read();
            const committed = await session.tokens.compareAndSet(previous, result.token, {
              isCurrent: () => this.isCurrentLogin(operation),
              onCommit: () => {
                this.sessionGeneration += 1;
                this.cachedUserInfo = info === undefined ? undefined : { token: result.token, info };
                this.loginOperation = undefined;
                this.finishFlow(flow, 'authenticated');
              },
            });
            if (committed) return;
          }
          return;
        }
        if (result.kind === 'denied') {
          throw new OAuthAccessDeniedError(result.description || 'Authorization denied');
        }
        if (result.kind === 'expired') {
          throw new DeviceCodeTimeoutError('Device code expired');
        }
        if (result.errorCode === 'slow_down') intervalSec += 5;
        await this.sleep(intervalSec * 1000, flow.controller.signal);
      }
    } catch (error) {
      if (!this.isCurrentLogin(operation)) return;
      this.loginOperation = undefined;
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
