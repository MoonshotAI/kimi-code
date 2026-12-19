import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import lockfile from 'proper-lockfile';

import {
  BusinessMembershipRevokedError,
  isBusinessMembershipRevokedCode,
} from './business-membership';
import {
  DeviceCodeTimeoutError,
  OAuthAccessDeniedError,
  OAuthError,
  OAuthUnauthorizedError,
  OAuthWorkspaceSwitchError,
} from './errors';
import type { WorkspaceTarget } from './managed-workspaces';
import {
  pollDeviceToken,
  refreshAccessToken,
  requestDeviceAuthorization,
  switchWorkspaceToken,
} from './oauth';
import type { DevicePollResult, RefreshOptions } from './oauth';
import type { TokenStorage } from './storage';
import { classifyToken, revokedTombstone, type TokenState } from './token-state';
import type { DeviceAuthorization, OAuthFlowConfig, OAuthRequestHeaders, TokenInfo } from './types';

const MIN_REFRESH_THRESHOLD_SECONDS = 300;
const REFRESH_THRESHOLD_RATIO = 0.5;
const DEFAULT_DEVICE_CODE_TIMEOUT_MS = 15 * 60 * 1000;
const OAUTH_REFRESH_LOCK_STALE_MS = 30_000;

export function defaultRefreshThreshold(expiresIn: number): number {
  if (expiresIn > 0) {
    return Math.max(MIN_REFRESH_THRESHOLD_SECONDS, expiresIn * REFRESH_THRESHOLD_RATIO);
  }
  return MIN_REFRESH_THRESHOLD_SECONDS;
}

type Sleep = (ms: number) => Promise<void>;
const defaultSleep: Sleep = (ms) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
type ManagerRefreshOptions = Omit<RefreshOptions, 'deviceHeaders'>;

interface RefreshLockHandle {
  readonly release: () => Promise<void>;
  readonly signal: AbortSignal;
}

function withLockSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => {});
    return Promise.reject(lockAbortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(lockAbortReason(signal));
    };
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        cleanup();
        if (signal.aborted) reject(lockAbortReason(signal));
        else resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error instanceof Error ? error : new OAuthError(String(error)));
      },
    );
  });
}

function lockAbortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new OAuthError('OAuth refresh lock was aborted.');
}

export type OAuthRefreshOutcome =
  | { readonly success: true }
  | { readonly success: false; readonly reason: 'unauthorized' | 'network_or_other' };

export interface OAuthManagerOptions {
  readonly config: OAuthFlowConfig;
  readonly storage: TokenStorage;
  readonly refreshThreshold?: ((expiresIn: number) => number) | undefined;
  readonly deviceCodeTimeoutMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly sleep?: Sleep | undefined;
  readonly onRefresh?: ((outcome: OAuthRefreshOutcome) => void) | undefined;
  readonly refreshTokenImpl?:
    | ((
        config: OAuthFlowConfig,
        refreshToken: string,
        options?: ManagerRefreshOptions,
      ) => Promise<TokenInfo>)
    | undefined;
  readonly switchWorkspaceImpl?:
    | ((
        config: OAuthFlowConfig,
        refreshToken: string,
        target: WorkspaceTarget,
        options?: ManagerRefreshOptions,
      ) => Promise<TokenInfo>)
    | undefined;
  readonly requestDeviceImpl?:
    | ((config: OAuthFlowConfig) => Promise<DeviceAuthorization>)
    | undefined;
  readonly pollDeviceImpl?:
    | ((config: OAuthFlowConfig, deviceCode: string) => Promise<DevicePollResult>)
    | undefined;
  readonly deviceHeaders?: (() => OAuthRequestHeaders | undefined) | undefined;
  readonly configDir?: string | undefined;
}

export interface LoginOptions {
  readonly onDeviceCode?: ((auth: DeviceAuthorization) => Promise<void> | void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export class OAuthManager {
  private readonly config: OAuthFlowConfig;
  private readonly storage: TokenStorage;
  private readonly refreshThresholdFn: (expiresIn: number) => number;
  private readonly deviceCodeTimeoutMs: number;
  private readonly now: () => number;
  private readonly sleep: Sleep;
  private readonly customRefreshImpl: NonNullable<OAuthManagerOptions['refreshTokenImpl']> | undefined;
  private readonly customSwitchImpl: NonNullable<OAuthManagerOptions['switchWorkspaceImpl']> | undefined;
  private readonly requestImpl: NonNullable<OAuthManagerOptions['requestDeviceImpl']>;
  private readonly pollImpl: NonNullable<OAuthManagerOptions['pollDeviceImpl']>;
  private readonly deviceHeaders: (() => OAuthRequestHeaders | undefined) | undefined;
  private readonly configDir: string | undefined;
  private readonly onRefresh: ((outcome: OAuthRefreshOutcome) => void) | undefined;

  private inFlightRefresh: { promise: Promise<string>; force: boolean } | undefined;
  private inFlightExclusive: Promise<unknown> | undefined;
  private volatileToken: TokenInfo | undefined;

  constructor(options: OAuthManagerOptions) {
    this.config = options.config;
    this.storage = options.storage;
    this.refreshThresholdFn = options.refreshThreshold ?? defaultRefreshThreshold;
    this.deviceCodeTimeoutMs = options.deviceCodeTimeoutMs ?? DEFAULT_DEVICE_CODE_TIMEOUT_MS;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.sleep = options.sleep ?? defaultSleep;
    this.deviceHeaders = options.deviceHeaders;
    this.onRefresh = options.onRefresh;
    this.customRefreshImpl = options.refreshTokenImpl;
    this.customSwitchImpl = options.switchWorkspaceImpl;
    this.requestImpl =
      options.requestDeviceImpl ??
      ((config) =>
        requestDeviceAuthorization(config, {
          deviceHeaders: this.resolveDeviceHeaders(),
        }));
    this.pollImpl =
      options.pollDeviceImpl ??
      ((config, deviceCode) =>
        pollDeviceToken(config, deviceCode, {
          deviceHeaders: this.resolveDeviceHeaders(),
        }));
    const envConfigDir =
      process.env['NODE_ENV'] === 'test' ? process.env['KIMI_CODE_HOME'] : undefined;
    this.configDir = options.configDir ?? envConfigDir;
  }

  private resolveDeviceHeaders(): OAuthRequestHeaders | undefined {
    return this.deviceHeaders?.();
  }

  private invokeRefreshImpl(refreshToken: string, signal: AbortSignal): Promise<TokenInfo> {
    if (this.customRefreshImpl !== undefined) {
      return this.customRefreshImpl(this.config, refreshToken);
    }
    return refreshAccessToken(this.config, refreshToken, {
      deviceHeaders: this.resolveDeviceHeaders(),
      signal,
    });
  }

  private invokeSwitchImpl(
    refreshToken: string,
    target: WorkspaceTarget,
    signal: AbortSignal,
  ): Promise<TokenInfo> {
    if (this.customSwitchImpl !== undefined) {
      return this.customSwitchImpl(this.config, refreshToken, target);
    }
    return switchWorkspaceToken(this.config, refreshToken, target, {
      deviceHeaders: this.resolveDeviceHeaders(),
      signal,
    });
  }

  private async loadState(): Promise<TokenState> {
    if (this.volatileToken !== undefined) {
      return classifyToken(this.volatileToken);
    }
    return classifyToken(await this.storage.load(this.config.name));
  }

  private notifyRefresh(outcome: OAuthRefreshOutcome): void {
    if (this.onRefresh === undefined) return;
    try {
      this.onRefresh(outcome);
    } catch {}
  }

  private resolveLockTarget(): string | undefined {
    if (process.platform === 'win32') return undefined;
    if (process.env['KIMI_DISABLE_OAUTH_LOCK'] === '1') return undefined;
    if (this.configDir === undefined) return undefined;
    return `${this.configDir}/oauth/${this.config.name}`;
  }

  private async acquireRefreshLock(): Promise<RefreshLockHandle> {
    const target = this.resolveLockTarget();
    if (target === undefined) {
      return { release: async () => {}, signal: new AbortController().signal };
    }

    try {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, '', { flag: 'a' });
    } catch (error) {
      throw new OAuthError(
        `Unable to prepare OAuth refresh lock for "${this.config.name}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    const controller = new AbortController();
    try {
      const release = await lockfile.lock(target, {
        retries: { retries: 120, factor: 1, minTimeout: 500, maxTimeout: 1_000 },
        stale: OAUTH_REFRESH_LOCK_STALE_MS,
        realpath: false,
        onCompromised: (error: unknown) => {
          if (controller.signal.aborted) return;
          const detail = error instanceof Error ? error.message : String(error);
          controller.abort(
            new OAuthError(
              `OAuth refresh lock for "${this.config.name}" was compromised: ${detail}`,
              { cause: error },
            ),
          );
        },
      });
      return {
        signal: controller.signal,
        release: async () => {
          try {
            await release();
          } catch {}
        },
      };
    } catch (error) {
      throw new OAuthError(
        `Unable to acquire OAuth refresh lock for "${this.config.name}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async hasToken(): Promise<boolean> {
    return (await this.loadState()).kind === 'valid';
  }

  async getCachedAccessToken(): Promise<string | undefined> {
    const state = await this.loadState();
    return state.kind === 'valid' ? state.token.accessToken : undefined;
  }

  async logout(): Promise<void> {
    return this.runExclusive(() => this.doLogout());
  }

  private async doLogout(): Promise<void> {
    const { release } = await this.acquireRefreshLock();
    try {
      this.volatileToken = undefined;
      await this.storage.remove(this.config.name);
    } finally {
      await release();
    }
  }

  async ensureFresh(options: { force?: boolean } = {}): Promise<string> {
    if (this.inFlightExclusive !== undefined) {
      return this.inFlightExclusive.catch(() => undefined).then(() => this.ensureFresh(options));
    }
    const force = options.force === true;
    const current = this.inFlightRefresh;
    if (current !== undefined) {
      if (!force || current.force) {
        return current.promise;
      }
      return current.promise.catch(() => undefined).then(() => this.ensureFresh(options));
    }

    const promise = this.doEnsureFresh(force).finally(() => {
      if (this.inFlightRefresh?.promise === promise) {
        this.inFlightRefresh = undefined;
      }
    });
    this.inFlightRefresh = { promise, force };
    return promise;
  }

  async switchWorkspace(target: WorkspaceTarget): Promise<TokenInfo> {
    return this.runExclusive(() => this.doSwitchWorkspace(target));
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.inFlightExclusive ?? this.inFlightRefresh?.promise;
    const run = (prior === undefined ? fn() : prior.catch(() => undefined).then(fn)).finally(() => {
      if (this.inFlightExclusive === run) {
        this.inFlightExclusive = undefined;
      }
    });
    this.inFlightExclusive = run;
    return run;
  }

  private revokedStateError(reasonCode: string | undefined): OAuthUnauthorizedError {
    if (isBusinessMembershipRevokedCode(reasonCode)) {
      return new BusinessMembershipRevokedError(reasonCode);
    }
    return new OAuthUnauthorizedError(
      `Stored token for "${this.config.name}" was rejected; re-login required.`,
    );
  }

  private async doSwitchWorkspace(target: WorkspaceTarget): Promise<TokenInfo> {
    const lock = await this.acquireRefreshLock();
    const release = lock.release;
    try {
      const state = await this.loadState();
      switch (state.kind) {
        case 'missing':
          throw new OAuthUnauthorizedError(
            `No token for "${this.config.name}". Run /login to authenticate.`,
          );
        case 'revoked':
          throw this.revokedStateError(state.reasonCode);
        case 'valid':
          break;
      }
      if (state.token.refreshToken.length === 0) {
        throw new OAuthUnauthorizedError(
          `Token for "${this.config.name}" has no refresh_token; re-login required.`,
        );
      }
      const switched = await withLockSignal(
        this.invokeSwitchImpl(state.token.refreshToken, target, lock.signal),
        lock.signal,
      );
      try {
        await this.storage.save(this.config.name, switched);
        this.volatileToken = undefined;
      } catch (saveError) {
        this.volatileToken = switched;
        this.notifyRefresh({ success: true });
        throw new OAuthWorkspaceSwitchError(
          `Workspace switched, but failed to persist credentials: ${
            saveError instanceof Error ? saveError.message : String(saveError)
          }`,
          { committed: true, token: switched, cause: saveError },
        );
      }
      this.notifyRefresh({ success: true });
      return switched;
    } finally {
      await release();
    }
  }

  private async doEnsureFresh(force: boolean): Promise<string> {
    const initial = await this.loadState();
    switch (initial.kind) {
      case 'missing':
        throw new OAuthUnauthorizedError(
          `No token for "${this.config.name}". Run /login to authenticate.`,
        );
      case 'revoked':
        throw this.revokedStateError(initial.reasonCode);
      case 'valid':
        break;
    }
    const token = initial.token;

    const needRefresh = this.shouldRefreshToken(token, force);
    if (!needRefresh) {
      return token.accessToken;
    }

    const lock = await this.acquireRefreshLock();
    try {
      const afterLock = await this.loadState();
      let activeToken: TokenInfo;
      switch (afterLock.kind) {
        case 'revoked':
          throw this.revokedStateError(afterLock.reasonCode);
        case 'missing':
          activeToken = token;
          break;
        case 'valid': {
          const after = afterLock.token;
          if (!this.shouldRefreshToken(after, force)) {
            return after.accessToken;
          }
          if (force) {
            const changedWhileWaiting =
              after.refreshToken !== token.refreshToken ||
              after.accessToken !== token.accessToken ||
              after.expiresAt !== token.expiresAt ||
              after.expiresIn !== token.expiresIn;
            if (changedWhileWaiting) {
              return after.accessToken;
            }
          }
          activeToken = after;
          break;
        }
      }

      if (activeToken.refreshToken.length === 0) {
        throw new OAuthUnauthorizedError(
          `Token for "${this.config.name}" has no refresh_token; re-login required.`,
        );
      }

      try {
        const refreshed = await withLockSignal(
          this.invokeRefreshImpl(activeToken.refreshToken, lock.signal),
          lock.signal,
        );
        await this.storage.save(this.config.name, refreshed);
        this.volatileToken = undefined;
        this.notifyRefresh({ success: true });
        return refreshed.accessToken;
      } catch (error) {
        if (error instanceof OAuthUnauthorizedError) {
          await this.sleep(100);
          const recovery = await this.loadState();
          if (
            recovery.kind === 'valid' &&
            recovery.token.refreshToken !== activeToken.refreshToken
          ) {
            this.notifyRefresh({ success: true });
            return recovery.token.accessToken;
          }
          const revokedReason =
            error instanceof BusinessMembershipRevokedError ? error.reasonCode : undefined;
          await this.storage.save(this.config.name, revokedTombstone(activeToken, revokedReason));
          this.notifyRefresh({ success: false, reason: 'unauthorized' });
        } else {
          this.notifyRefresh({ success: false, reason: 'network_or_other' });
        }
        throw error;
      }
    } finally {
      await lock.release();
    }
  }

  async login(options: LoginOptions = {}): Promise<TokenInfo> {
    const startedAt = this.now();
    const deadlineAt = startedAt + Math.ceil(this.deviceCodeTimeoutMs / 1000);

    while (true) {
      const auth = await this.requestImpl(this.config);
      await options.onDeviceCode?.(auth);

      let currentInterval = Math.max(auth.interval, 1);
      let deviceExpired = false;
      while (true) {
        this.throwIfAborted(options.signal);
        if (this.now() >= deadlineAt) {
          throw new DeviceCodeTimeoutError(
            `Device authorization timed out after ${Math.ceil(this.deviceCodeTimeoutMs / 1000)}s`,
          );
        }

        const result = await this.pollImpl(this.config, auth.deviceCode);
        if (result.kind === 'success') {
          return this.runExclusive(async () => {
            const { release } = await this.acquireRefreshLock();
            try {
              await this.storage.save(this.config.name, result.token);
              this.volatileToken = undefined;
              return result.token;
            } finally {
              await release();
            }
          });
        }
        if (result.kind === 'denied') {
          throw new OAuthAccessDeniedError(
            `Authorization denied${result.description ? `: ${result.description}` : ''}`,
          );
        }
        if (result.kind === 'expired') {
          deviceExpired = true;
          break;
        }
        if (result.errorCode === 'slow_down') {
          currentInterval += 5;
        }
        await this.sleep(currentInterval * 1000);
      }
      if (!deviceExpired) break;
      if (this.now() >= deadlineAt) {
        throw new DeviceCodeTimeoutError('Device authorization timed out');
      }
    }

    throw new OAuthError('Device flow ended unexpectedly');
  }

  private shouldRefreshToken(token: TokenInfo, force: boolean): boolean {
    if (force) return true;
    if (token.expiresAt === 0) return false;
    const remaining = token.expiresAt - this.now();
    return remaining < this.refreshThresholdFn(token.expiresIn);
  }

  private throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted === true) {
      throw new OAuthError('Login aborted by caller');
    }
  }
}

export function newInstanceId(): string {
  return randomUUID();
}
