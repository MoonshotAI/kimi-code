/**
 * OAuth type definitions for managed providers.
 *
 * Only Device Code Flow (RFC 8628) is supported, against
 * `https://auth.kimi.com`.
 *
 * Wire format (on disk / server) uses snake_case to match the server
 * contract; in-process types use camelCase per TS convention.
 */

/**
 * The part of `fetch` this package calls. Narrower than `typeof fetch` on
 * purpose: under Bun that type also carries `preconnect`, so a test double or
 * a caller's own transport would have to fake a method nothing here uses.
 */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type OAuthStorageBackend = 'file';

/** A persisted OAuth token bundle. */
export interface TokenInfo {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Unix seconds when access_token expires. */
  readonly expiresAt: number;
  readonly scope: string;
  readonly tokenType: string;
  /** Original expires_in from server response (seconds). */
  readonly expiresIn: number;
  readonly revokedReasonCode?: string;
}

/** RFC 8628 §3.2 device authorization response. */
export interface DeviceAuthorization {
  readonly userCode: string;
  readonly deviceCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  /** Seconds until device_code expires (server-reported). May be null. */
  readonly expiresIn: number | null;
  /** Polling interval in seconds. */
  readonly interval: number;
}

/** OAuth flow endpoint + client configuration. */
export interface OAuthFlowConfig {
  /** Logical provider name for storage (e.g. "kimi-code"). */
  readonly name: string;
  /** Base URL of the OAuth server, no trailing slash. */
  readonly oauthHost: string;
  /** Client ID registered with the OAuth provider. */
  readonly clientId: string;
}

/** Device identification for `X-Msh-*` headers. */
export type DeviceHeaders = {
  readonly 'X-Msh-Platform': string;
  readonly 'X-Msh-Version': string;
  readonly 'X-Msh-Device-Name': string;
  readonly 'X-Msh-Device-Model': string;
  readonly 'X-Msh-Os-Version': string;
  readonly 'X-Msh-Device-Id': string;
};

/** Headers sent with OAuth HTTP requests: the `X-Msh-*` device set, plus a
    product User-Agent when the caller carries a host identity — the OAuth
    host needs both to tell client families (platform) and runtime surfaces
    (UA suffix) apart. */
export type OAuthRequestHeaders = Record<string, string>;

/** JSON wire format for token persistence (snake_case, Python-compatible). */
export interface TokenInfoWire {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_at: number;
  readonly scope: string;
  readonly token_type: string;
  readonly expires_in: number;
  readonly revoked_reason_code?: string;
}

export function tokenToWire(token: TokenInfo): TokenInfoWire {
  return {
    access_token: token.accessToken,
    refresh_token: token.refreshToken,
    expires_at: token.expiresAt,
    scope: token.scope,
    token_type: token.tokenType,
    expires_in: token.expiresIn,
    ...(token.revokedReasonCode !== undefined
      ? { revoked_reason_code: token.revokedReasonCode }
      : {}),
  };
}

export function tokenFromWire(wire: Partial<TokenInfoWire>): TokenInfo {
  return {
    accessToken: wire.access_token ?? '',
    refreshToken: wire.refresh_token ?? '',
    expiresAt: typeof wire.expires_at === 'number' ? wire.expires_at : 0,
    scope: wire.scope ?? '',
    tokenType: wire.token_type ?? '',
    expiresIn: typeof wire.expires_in === 'number' ? wire.expires_in : 0,
    ...(typeof wire.revoked_reason_code === 'string' && wire.revoked_reason_code.length > 0
      ? { revokedReasonCode: wire.revoked_reason_code }
      : {}),
  };
}
