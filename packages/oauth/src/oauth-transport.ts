import { OAuthConnectionError, OAuthError } from './errors';
import type { OAuthRequestHeaders, TokenInfo } from './types';
import { isRecord } from './utils';

export function tokenFromResponse(
  payload: Record<string, unknown>,
  options: {
    nowSec?: number;
    responseName?: string;
    defaultEmptyTokenType?: boolean;
  } = {},
): TokenInfo {
  const responseName = options.responseName ?? 'OAuth response';
  const accessToken = payload['access_token'];
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new OAuthError(`${responseName} missing access_token`);
  }
  const refreshToken = payload['refresh_token'];
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) {
    throw new OAuthError(`${responseName} missing refresh_token`);
  }
  const expiresInRaw = payload['expires_in'];
  const expiresIn = Number(expiresInRaw);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new OAuthError(`${responseName} missing or invalid expires_in`);
  }
  const tokenType = payload['token_type'];
  return {
    accessToken,
    refreshToken,
    expiresAt: (options.nowSec ?? Math.floor(Date.now() / 1000)) + expiresIn,
    scope: typeof payload['scope'] === 'string' ? payload['scope'] : '',
    tokenType:
      typeof tokenType === 'string' && (!options.defaultEmptyTokenType || tokenType.length > 0)
        ? tokenType
        : 'Bearer',
    expiresIn,
  };
}

const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

export async function postOAuthForm(
  url: string,
  params: Record<string, string>,
  deviceHeaders?: OAuthRequestHeaders,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    requestName?: string;
  },
): Promise<{ status: number; data: Record<string, unknown> }> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const body = new URLSearchParams(params).toString();
  const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
  if (options?.signal !== undefined) signals.push(options.signal);
  const signal = AbortSignal.any(signals);
  let response: Response;
  try {
    response = await (options?.fetchImpl ?? fetch)(url, {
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
      `${options?.requestName ?? 'OAuth'} request to ${url} failed: ${describeFetchFailure(error)}`,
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
