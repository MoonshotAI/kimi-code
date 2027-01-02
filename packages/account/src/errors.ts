import type { TokenInfo } from './types';

export class OAuthError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OAuthError';
  }
}

export type OAuthUnauthorizedReason = 'missing' | 'revoked' | 'no_refresh_token' | 'rejected';

export class OAuthUnauthorizedError extends OAuthError {
  readonly httpStatus: number | undefined;
  readonly oauthErrorCode: string | undefined;
  readonly reason: OAuthUnauthorizedReason | undefined;

  constructor(
    message: string,
    options?: {
      readonly httpStatus?: number;
      readonly oauthErrorCode?: string;
      readonly reason?: OAuthUnauthorizedReason;
    },
  ) {
    super(message);
    this.name = 'OAuthUnauthorizedError';
    this.httpStatus = options?.httpStatus;
    this.oauthErrorCode = options?.oauthErrorCode;
    this.reason = options?.reason;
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
