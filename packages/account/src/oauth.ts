import { extractApiErrorCode, extractApiErrorMessage } from './api-error';
import {
  BusinessMembershipRevokedError,
  isBusinessMembershipRevokedCode,
} from './business-membership';
import {
  OAuthConnectionError,
  OAuthError,
  OAuthUnauthorizedError,
  OAuthWorkspaceSwitchError,
  RetryableRefreshError,
} from './errors';
import type { WorkspaceTarget } from './managed-workspaces';
import type { DeviceAuthorization, DeviceHeaders, OAuthFlowConfig, OAuthRequestHeaders, TokenInfo } from './types';
import { isRecord } from './utils';

export const WORKSPACE_SWITCH_GRANT_TYPE = 'urn:kimi:params:oauth:grant-type:workspace_switch';

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

function pickErrorDetail(data: Record<string, unknown>): string {
  return extractApiErrorMessage(data) ?? 'unknown';
}

function tokenFromResponse(payload: Record<string, unknown>): TokenInfo {
  const accessToken = payload['access_token'];
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new OAuthError('OAuth response missing access_token');
  }
  const refreshToken = payload['refresh_token'];
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    throw new OAuthError('OAuth response missing refresh_token');
  }
  const expiresInRaw = payload['expires_in'];
  const expiresIn = Number(expiresInRaw);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new OAuthError('OAuth response missing or invalid expires_in');
  }
  return {
    accessToken,
    refreshToken,
    expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
    scope: typeof payload['scope'] === 'string' ? payload['scope'] : '',
    tokenType: typeof payload['token_type'] === 'string' ? payload['token_type'] : 'Bearer',
    expiresIn,
  };
}

const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

async function postForm(
  url: string,
  params: Record<string, string>,
  deviceHeaders?: OAuthRequestHeaders,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<{ status: number; data: Record<string, unknown> }> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const body = new URLSearchParams(params).toString();
  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
  if (options?.signal !== undefined) signals.push(options.signal);
  const signal = AbortSignal.any(signals);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        ...deviceHeaders,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      signal,
    });
  } catch (error) {
    throw new OAuthConnectionError(
      `OAuth request to ${url} failed: ${describeFetchFailure(error)}`,
      { cause: error },
    );
  }
  const status = response.status;
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (isRecord(parsed)) data = parsed;
  } catch {}
  return { status, data };
}

function describeFetchFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const messages = new Set<string>();
  let current: Error | undefined = error;
  while (current !== undefined) {
    messages.add(current.message);
    current = current.cause instanceof Error ? current.cause : undefined;
  }
  return [...messages].join(': ');
}

export async function requestDeviceAuthorization(
  config: OAuthFlowConfig,
  options: { readonly deviceHeaders?: OAuthRequestHeaders | undefined },
): Promise<DeviceAuthorization> {
  const url = `${config.oauthHost.replace(/\/$/, '')}/api/oauth/device_authorization`;
  const { status, data } = await postForm(
    url,
    { client_id: config.clientId },
    options.deviceHeaders,
  );

  if (status !== 200) {
    throw new OAuthError(
      `Device authorization failed (HTTP ${status}): ${pickErrorDetail(data)}`,
    );
  }

  const userCode = data['user_code'];
  const deviceCode = data['device_code'];
  const verificationUriComplete = data['verification_uri_complete'];
  if (typeof userCode !== 'string' || userCode.length === 0) {
    throw new OAuthError('Device authorization response missing user_code');
  }
  if (typeof deviceCode !== 'string' || deviceCode.length === 0) {
    throw new OAuthError('Device authorization response missing device_code');
  }
  if (typeof verificationUriComplete !== 'string' || verificationUriComplete.length === 0) {
    throw new OAuthError('Device authorization response missing verification_uri_complete');
  }

  return {
    userCode,
    deviceCode,
    verificationUri: typeof data['verification_uri'] === 'string' ? data['verification_uri'] : '',
    verificationUriComplete,
    expiresIn: data['expires_in'] !== undefined ? Number(data['expires_in']) : null,
    interval: Number(data['interval'] ?? 5),
  };
}

export type DevicePollResult =
  | { readonly kind: 'success'; readonly token: TokenInfo }
  | { readonly kind: 'pending'; readonly errorCode: string; readonly description: string }
  | { readonly kind: 'expired' }
  | { readonly kind: 'denied'; readonly description: string };

export async function pollDeviceToken(
  config: OAuthFlowConfig,
  deviceCode: string,
  options: { readonly deviceHeaders?: OAuthRequestHeaders | undefined },
): Promise<DevicePollResult> {
  const url = `${config.oauthHost.replace(/\/$/, '')}/api/oauth/token`;
  const { status, data } = await postForm(
    url,
    {
      client_id: config.clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    },
    options.deviceHeaders,
  );

  if (status === 200 && typeof data['access_token'] === 'string') {
    return { kind: 'success', token: tokenFromResponse(data) };
  }

  if (status >= 500) {
    throw new OAuthError(
      `Device token polling server error (HTTP ${status}): ${pickErrorDetail(data)}`,
    );
  }

  const errorCode = typeof data['error'] === 'string' ? data['error'] : 'unknown_error';
  const detail = extractApiErrorMessage(data);
  const description =
    typeof data['error_description'] === 'string' ? data['error_description'] : (detail ?? '');
  switch (errorCode) {
    case 'authorization_pending':
    case 'slow_down':
      return { kind: 'pending', errorCode, description };
    case 'expired_token':
      return { kind: 'expired' };
    case 'access_denied':
      return { kind: 'denied', description };
    default:
      throw new OAuthError(
        `Device token polling failed (HTTP ${status}): ${detail ?? `${errorCode} ${description}`}`,
      );
  }
}

export interface RefreshOptions {
  readonly deviceHeaders?: OAuthRequestHeaders | undefined;
  readonly maxRetries?: number | undefined;
  readonly backoffMs?: ((attempt: number) => number) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly signal?: AbortSignal | undefined;
}

async function postTokenGrantWithRetry(
  config: OAuthFlowConfig,
  params: Record<string, string>,
  options: RefreshOptions,
  classifyHttpError: (
    status: number,
    data: Record<string, unknown>,
  ) => { readonly error: Error; readonly retryable: boolean },
  exhaustedError: () => Error,
): Promise<TokenInfo> {
  const maxRetries = options.maxRetries ?? 3;
  const backoff = options.backoffMs ?? ((attempt) => 2 ** attempt * 1000);
  const sleep =
    options.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const url = `${config.oauthHost.replace(/\/$/, '')}/api/oauth/token`;

  let lastError: Error | undefined;
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    throwIfAborted(options.signal);
    let status: number;
    let data: Record<string, unknown>;
    try {
      ({ status, data } = await postForm(
        url,
        params,
        options.deviceHeaders,
        options.signal !== undefined ? { signal: options.signal } : undefined,
      ));
    } catch (error) {
      throwIfAborted(options.signal);
      lastError = error instanceof Error ? error : new OAuthError(String(error));
      if (attempt < maxRetries - 1) {
        await sleepWithSignal(sleep, backoff(attempt), options.signal);
        continue;
      }
      throw lastError;
    }

    if (status === 200 && typeof data['access_token'] === 'string') {
      return tokenFromResponse(data);
    }

    const classified = classifyHttpError(status, data);
    if (!classified.retryable) {
      throw classified.error;
    }
    lastError = classified.error;
    if (attempt < maxRetries - 1) {
      await sleepWithSignal(sleep, backoff(attempt), options.signal);
      continue;
    }
  }

  throw lastError ?? exhaustedError();
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new OAuthError('Token request aborted.');
  }
}

async function sleepWithSignal(
  sleep: (ms: number) => Promise<void>,
  ms: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (signal === undefined) {
    await sleep(ms);
    return;
  }
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      cleanup();
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new OAuthError('Token request aborted.'),
      );
    };
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    sleep(ms).then(
      () => {
        cleanup();
        resolve();
      },
      (error: unknown) => {
        cleanup();
        reject(error instanceof Error ? error : new OAuthError(String(error)));
      },
    );
  });
}

export async function refreshAccessToken(
  config: OAuthFlowConfig,
  refreshToken: string,
  options: RefreshOptions,
): Promise<TokenInfo> {
  return postTokenGrantWithRetry(
    config,
    {
      client_id: config.clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    },
    options,
    (status, data) => {
      const errorCode =
        extractApiErrorCode(data) ??
        (typeof data['error'] === 'string' && data['error'].length > 0 ? data['error'] : '');
      const detail = extractApiErrorMessage(data);
      if (status === 401 && isBusinessMembershipRevokedCode(errorCode)) {
        return {
          error: new BusinessMembershipRevokedError(errorCode),
          retryable: false,
        };
      }
      if (status === 401 || status === 403 || errorCode === 'invalid_grant') {
        return {
          error: new OAuthUnauthorizedError(detail ?? 'Token refresh unauthorized.'),
          retryable: false,
        };
      }
      const desc = detail ?? `Token refresh failed (HTTP ${status}).`;
      if (RETRYABLE_STATUSES.has(status)) {
        return { error: new RetryableRefreshError(desc), retryable: true };
      }
      return { error: new OAuthError(desc), retryable: false };
    },
    () => new OAuthError('Token refresh failed after retries.'),
  );
}

export async function switchWorkspaceToken(
  config: OAuthFlowConfig,
  refreshToken: string,
  target: WorkspaceTarget,
  options: RefreshOptions = {},
): Promise<TokenInfo> {
  if (target.kind === 'business' && target.businessId.trim().length === 0) {
    throw new OAuthWorkspaceSwitchError(
      'Business workspace target requires a non-empty businessId.',
      { committed: false },
    );
  }
  const businessId = target.kind === 'business' ? target.businessId : '';
  return postTokenGrantWithRetry(
    config,
    {
      client_id: config.clientId,
      grant_type: WORKSPACE_SWITCH_GRANT_TYPE,
      refresh_token: refreshToken,
      business_id: businessId,
    },
    options,
    (status, data) => {
      const errorCode =
        extractApiErrorCode(data) ??
        (typeof data['error'] === 'string' && data['error'].length > 0 ? data['error'] : undefined);
      const detail = extractApiErrorMessage(data);
      const desc = detail ?? `Workspace switch failed (HTTP ${status}).`;
      return {
        error: new OAuthWorkspaceSwitchError(desc, {
          status,
          ...(errorCode !== undefined ? { oauthError: errorCode } : {}),
          committed: false,
        }),
        retryable: RETRYABLE_STATUSES.has(status),
      };
    },
    () => new OAuthWorkspaceSwitchError('Workspace switch failed after retries.'),
  );
}

export type { DeviceHeaders, OAuthRequestHeaders };
