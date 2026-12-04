import type { TokenInfo } from './types';

/**
 * OAuth error classes.
 *
 * All errors derive from {@link OAuthError}. Distinguishing subclasses let
 * callers react appropriately:
 *  - `OAuthUnauthorizedError`: 401/403 from token endpoint → refresh_token
 *    or credentials are bad; drive user through `/login` again.
 *  - `OAuthAccessDeniedError`: user denied the authorization request on the
 *    consent page (`access_denied`); surface as a user-initiated cancel.
 *  - `OAuthConnectionError`: transport-level OAuth request failure; callers
 *    may retry the operation.
 *  - `DeviceCodeExpiredError`: device_code TTL ran out before user approved;
 *    restart the device flow. Retained for API compatibility only — the
 *    current device-flow loop silently reissues a fresh device code on
 *    expiry instead of throwing (see oauth-manager.ts).
 *  - `DeviceCodeTimeoutError`: local 15 min wall-clock budget exhausted
 *    before the user completed approval.
 *  - `RetryableRefreshError`: 429 / 5xx from token endpoint; the refresh
 *    helper retries with exponential backoff before surfacing this.
 */

export class OAuthError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OAuthError';
  }
}

export class OAuthUnauthorizedError extends OAuthError {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthUnauthorizedError';
  }
}

export class OAuthAccessDeniedError extends OAuthError {
  constructor(message = 'Authorization denied.') {
    super(message);
    this.name = 'OAuthAccessDeniedError';
  }
}

export class OAuthConnectionError extends OAuthError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OAuthConnectionError';
  }
}

export class DeviceCodeExpiredError extends OAuthError {
  constructor(message = 'Device code expired.') {
    super(message);
    this.name = 'DeviceCodeExpiredError';
  }
}

export class DeviceCodeTimeoutError extends OAuthError {
  constructor(message = 'Device authorization timed out locally.') {
    super(message);
    this.name = 'DeviceCodeTimeoutError';
  }
}

export class RetryableRefreshError extends OAuthError {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableRefreshError';
  }
}

export interface OAuthWorkspaceSwitchErrorOptions extends ErrorOptions {
  readonly status?: number;
  readonly oauthError?: string;
  readonly committed?: boolean;
  readonly token?: TokenInfo;
  readonly revokedScope?: 'target';
}

export class OAuthWorkspaceSwitchError extends OAuthError {
  readonly status?: number;
  readonly oauthError?: string;
  readonly committed: boolean;
  readonly token?: TokenInfo;
  readonly revokedScope?: 'target';

  constructor(message: string, options: OAuthWorkspaceSwitchErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'OAuthWorkspaceSwitchError';
    if (options.status !== undefined) this.status = options.status;
    if (options.oauthError !== undefined) this.oauthError = options.oauthError;
    this.committed = options.committed === true;
    if (options.token !== undefined) this.token = options.token;
    if (options.revokedScope !== undefined) this.revokedScope = options.revokedScope;
  }
}
