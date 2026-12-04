/**
 * OAuthManager — per-provider token lifecycle (load / refresh / login / logout).
 *
 *  - Lazy refresh on `ensureFresh()` — no background loop
 *  - Single-process concurrency: in-memory mutex serialises refreshes
 *  - Multi-process coordination: before + after storage re-read, so a
 *    concurrent refresh from another CLI process is detected (best-effort)
 *  - `login()`: device code flow with a 15 min local timeout
 *  - `logout()`: delete stored token
 *
 * All network / clock / storage operations are injectable for tests.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, open, stat, unlink, utimes, writeFile } from 'node:fs/promises';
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
/** Defensive upper bound on a single refresh attempt (lock acquisition +
 *  network round-trip + storage write). Prevents piggyback callers from
 *  waiting indefinitely on a hung refresh. */
const REFRESH_TIMEOUT_MS = 180_000;
/** Shortest / longest wait between two Windows lock acquisition attempts. */
const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 1_000;
/** How often a Windows lock holder re-touches its lock file while it holds it. */
const RENEW_INTERVAL_MS = 1_000;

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
  /** Observer invoked synchronously when a refresh attempt resolves. */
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
  /**
   * Root directory for per-provider lock files; resolves to
   * `{configDir}/oauth/{providerName}.lock`.
   *
   * **Production callers MUST pass this explicitly** (`KimiOAuthToolkit.managerFor`
   * wires it through as the resolved `homeDir`). A
   * missing `configDir` disables the cross-process lock entirely, so
   * silently falling back to an env var in production would mask a
   * genuine mis-wiring.
   *
   * When omitted AND `process.env.NODE_ENV === 'test'`, the manager
   * falls back to `process.env.KIMI_CODE_HOME` so multi-process test
   * harnesses don't need to thread the dir through every fixture. In
   * production the fallback is inert.
   * `process.env.KIMI_DISABLE_OAUTH_LOCK === '1'` always skips; the
   * "re-read storage" fail-safe remains as a best-effort coordinator.
   */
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
  private readonly refreshImpl: NonNullable<OAuthManagerOptions['refreshTokenImpl']>;
  private readonly switchImpl: NonNullable<OAuthManagerOptions['switchWorkspaceImpl']>;
  private readonly requestImpl: NonNullable<OAuthManagerOptions['requestDeviceImpl']>;
  private readonly pollImpl: NonNullable<OAuthManagerOptions['pollDeviceImpl']>;
  private readonly deviceHeaders: (() => OAuthRequestHeaders | undefined) | undefined;
  private readonly configDir: string | undefined;
  private readonly onRefresh: ((outcome: OAuthRefreshOutcome) => void) | undefined;

  /**
   * In-flight refresh coalescer: one refresh per ensureFresh race.
   *
   * Tracks the `force` flag of the in-flight call so a later `force=true`
   * caller cannot piggyback a non-force result that may short-circuit on
   * a still-cached token. A non-force caller is happy with any settled
   * outcome and may piggyback either kind.
   */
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
    this.refreshImpl =
      options.refreshTokenImpl ??
      ((config, refreshToken, refreshOptions) =>
        refreshAccessToken(config, refreshToken, {
          ...refreshOptions,
          deviceHeaders: this.resolveDeviceHeaders(),
        }));
    this.switchImpl =
      options.switchWorkspaceImpl ??
      ((config, refreshToken, target, refreshOptions) =>
        switchWorkspaceToken(config, refreshToken, target, {
          ...refreshOptions,
          deviceHeaders: this.resolveDeviceHeaders(),
        }));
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
    // The `KIMI_CODE_HOME` fallback MUST stay test-only so production
    // entry points can't silently run without a lock just because the
    // env happens to be unset. `bun test` sets `NODE_ENV='test'` and the
    // multi-process workers inherit it, so they pick up the test home path.
    const envConfigDir =
      process.env['NODE_ENV'] === 'test' ? process.env['KIMI_CODE_HOME'] : undefined;
    this.configDir = options.configDir ?? envConfigDir;
  }

  private resolveDeviceHeaders(): OAuthRequestHeaders | undefined {
    return this.deviceHeaders?.();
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
    } catch {
      // Observer must not affect OAuth flow.
    }
  }

  /**
   * Resolve the lock target path. On POSIX, `proper-lockfile` creates a
   * `${target}.lock` directory as the lock indicator. On Windows, a
   * `${target}.winlock` file is used with `O_EXCL` semantics. Returns
   * `undefined` when locking is opted out (no configDir, env kill switch).
   */
  private resolveLockTarget(): string | undefined {
    if (process.env['KIMI_DISABLE_OAUTH_LOCK'] === '1') return undefined;
    if (this.configDir === undefined) return undefined;
    return `${this.configDir}/oauth/${this.config.name}`;
  }

  /**
   * Acquire the cross-process lock around the refresh critical section.
   * Returns a `release` closure; when locking is disabled returns a no-op.
   * If locking is configured but cannot be acquired, fail closed rather than
   * refreshing with no lock and racing refresh_token rotation.
   *
   * On POSIX, uses `proper-lockfile` (directory-based atomic lock).
   * On Windows, uses a file-based lock with `O_EXCL` creation flag and
   * stale detection via mtime — `proper-lockfile` has historical issues
   * on Windows, so we use a native `fs.open('wx')` approach instead.
   */
  private async acquireRefreshLock(): Promise<() => Promise<void>> {
    const target = this.resolveLockTarget();
    if (target === undefined) return async () => {};

    // Prepare the lock directory.
    try {
      await mkdir(dirname(target), { recursive: true });
    } catch (error) {
      throw new OAuthError(
        `Unable to prepare OAuth refresh lock directory for "${this.config.name}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (process.platform === 'win32') {
      return this.acquireWindowsLock(target);
    }

    return this.acquirePosixLock(target);
  }

  /** POSIX lock via `proper-lockfile` — creates `${target}.lock` directory. */
  private async acquirePosixLock(target: string): Promise<() => Promise<void>> {
    // proper-lockfile requires the target path to exist. We create
    // an empty sentinel file; the real lock indicator is the sibling
    // `${target}.lock` directory proper-lockfile creates and cleans
    // up on release.
    try {
      await writeFile(target, '', { flag: 'a' });
    } catch (error) {
      throw new OAuthError(
        `Unable to prepare OAuth refresh lock for "${this.config.name}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    try {
      const release = await lockfile.lock(target, {
        retries: { retries: 120, factor: 1, minTimeout: 500, maxTimeout: 1_000 },
        stale: 5_000,
        realpath: false,
      });
      return async () => {
        try {
          await release();
        } catch {
          /* ignore release-after-stale */
        }
      };
    } catch (error) {
      throw new OAuthError(
        `Unable to acquire OAuth refresh lock for "${this.config.name}": ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** Windows lock via `fs.open('wx')` — creates `${target}.winlock` file.
   *
   * The `wx` flag atomically creates the file only if it doesn't exist
   * (maps to `O_CREAT | O_EXCL`). If the file exists, we check staleness
   * via mtime and retry with a back-off.
   *
   * The stale threshold matches the longest a single refresh can hold the
   * lock (`REFRESH_TIMEOUT_MS`), and the holder re-touches the file while it
   * holds it — `proper-lockfile` does the same on POSIX (`update: stale/2`),
   * so a slow-but-alive refresh is never robbed on either platform.
   *
   * **Known TOCTOU limitation**: between the stale `stat` check and the
   * `unlink`, another process could have removed the stale lock and
   * created a fresh one — our `unlink` would then delete the new lock.
   * The probability is low (the stale window means the holder is
   * likely dead), and the re-read-storage fail-safe in `doEnsureFresh`
   * prevents a double-refresh even if the race fires. A fully
   * race-free solution would require `LockFileEx` (native module). */
  private async acquireWindowsLock(target: string): Promise<() => Promise<void>> {
    const lockFile = `${target}.winlock`;
    const staleMs = REFRESH_TIMEOUT_MS;
    // Each attempt backs off for at least `MIN_BACKOFF_MS`, so this many
    // attempts always outlast the stale window: a lock left behind by a
    // crashed holder is still reclaimable.
    const maxRetries = Math.ceil(staleMs / MIN_BACKOFF_MS) + 60;
    const renewMs = Math.min(staleMs / 2, RENEW_INTERVAL_MS);

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const handle = await open(lockFile, 'wx');
        try {
          await handle.writeFile(String(process.pid));
        } catch (error) {
          // We own the file we just created: release the handle and drop the
          // half-written lock so a peer is not blocked until it goes stale.
          await handle.close().catch(() => {});
          await unlink(lockFile).catch(() => {});
          throw error;
        }
        await handle.close();
        const renew = setInterval(() => {
          const now = new Date();
          void utimes(lockFile, now, now).catch(() => {
            /* the lock was released or reclaimed; nothing to renew */
          });
        }, renewMs);
        renew.unref?.();
        return async () => {
          clearInterval(renew);
          try {
            await unlink(lockFile);
          } catch {
            /* ignore cleanup errors — stale lock will be reclaimed */
          }
        };
      } catch (error: unknown) {
        const code = (error as { code?: string }).code;
        if (code === 'EEXIST') {
          // Check if the lock is stale.
          try {
            const info = await stat(lockFile);
            if (Date.now() - info.mtimeMs > staleMs) {
              // Stale lock — remove and retry immediately.
              await unlink(lockFile).catch(() => {});
              continue;
            }
          } catch {
            // File was removed by the holder between our open and stat —
            // retry immediately.
            continue;
          }
          // Lock is held and fresh — wait and retry.
          await this.sleep(Math.min(MIN_BACKOFF_MS + attempt * 10, MAX_BACKOFF_MS));
          continue;
        }
        throw new OAuthError(
          `Unable to acquire OAuth refresh lock for "${this.config.name}": ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    throw new OAuthError(
      `OAuth refresh lock for "${this.config.name}" timed out after ${maxRetries} attempts`,
    );
  }

  async hasToken(): Promise<boolean> {
    return (await this.loadState()).kind === 'valid';
  }

  async getCachedAccessToken(): Promise<string | undefined> {
    const state = await this.loadState();
    return state.kind === 'valid' ? state.token.accessToken : undefined;
  }

  logout(): Promise<void> {
    return this.runExclusive(() => this.doLogout());
  }

  private async doLogout(): Promise<void> {
    // Take the refresh lock so an in-flight refresh cannot write the token back
    // after the removal. Best effort: a logout must not be blocked by another
    // process holding the lock — the lock only orders the two writes.
    const release = await this.acquireRefreshLock().catch(() => null);
    try {
      this.volatileToken = undefined;
      await this.storage.remove(this.config.name);
    } finally {
      await release?.();
    }
  }

  /**
   * Return a valid access_token, refreshing if within the dynamic threshold.
   * Throws if no token is persisted (caller should invoke `/login`).
   */
  ensureFresh(options: { force?: boolean } = {}): Promise<string> {
    if (this.inFlightExclusive !== undefined) {
      return this.inFlightExclusive.catch(() => null).then(() => this.ensureFresh(options));
    }
    const force = options.force === true;
    const current = this.inFlightRefresh;
    if (current !== undefined) {
      // A non-force caller is happy with whatever the in-flight call
      // settles to. A force caller can also piggyback another force
      // call. Only force-on-top-of-non-force needs its own refresh,
      // because the non-force call may return a still-cached token
      // that doesn't satisfy the caller-requested forced rotation.
      if (!force || current.force) {
        return current.promise;
      }
      // Wait for the non-force call to settle (success or failure),
      // then start our own forced refresh. Swallowing rejection here
      // is safe: the non-force caller already owns surfacing that error.
      return current.promise.catch(() => {}).then(() => this.ensureFresh(options));
    }

    // Defensive timeout: a hung refresh (network stall, lock contention)
    // must not hold piggyback callers indefinitely. The raw operation
    // continues in the background; its late rejection is swallowed.
    const rawPromise = this.doEnsureFresh(force);
    rawPromise.catch(() => {}); // prevent unhandled rejection if timeout wins

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new OAuthError(
              `Token refresh for "${this.config.name}" timed out after ${REFRESH_TIMEOUT_MS / 1000}s`,
            ),
          ),
        REFRESH_TIMEOUT_MS,
      );
      // Don't keep the Node process alive just for this timer.
      timer.unref?.();
    });

    const promise = Promise.race([rawPromise, timeoutPromise]).finally(() => {
      // Clear the timer so it doesn't linger after the race settles.
      if (timer !== undefined) clearTimeout(timer);
      // Only clear our own slot. A later, replacement in-flight (e.g. a
      // queued force after this non-force resolves) must not be evicted
      // by our cleanup.
      if (this.inFlightRefresh?.promise === promise) {
        this.inFlightRefresh = undefined;
      }
    });
    this.inFlightRefresh = { promise, force };
    return promise;
  }

  switchWorkspace(target: WorkspaceTarget): Promise<TokenInfo> {
    return this.runExclusive(() => this.doSwitchWorkspace(target));
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const prior = this.inFlightExclusive ?? this.inFlightRefresh?.promise;
    const run = (prior === undefined ? fn() : prior.catch(() => null).then(fn)).finally(() => {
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
    const release = await this.acquireRefreshLock();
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
      const switched = await this.switchImpl(this.config, state.token.refreshToken, target);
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
        // A prior 401 (possibly from another process) tombstoned this token.
        // Surface as unauthorized so callers route into the re-login flow
        // instead of treating it as a transient error.
        throw this.revokedStateError(initial.reasonCode);
      case 'valid':
        break;
    }
    const token = initial.token;

    const needRefresh = this.shouldRefreshToken(token, force);
    if (!needRefresh) {
      return token.accessToken;
    }

    // Acquire the cross-process lock before entering the refresh critical
    // section. Concurrent CLI processes serialise on
    // `{configDir}/oauth/{providerName}.lock` via `proper-lockfile`.
    // Post-acquire we re-read storage: if a peer already rotated the
    // token, short-circuit and return theirs instead of burning an
    // extra refresh.
    const release = await this.acquireRefreshLock();
    try {
      // Post-lock re-read. The semantics:
      //
      //   • force=false: the normal threshold short-circuit still
      //     applies.
      //   • force=true: still refresh unless storage changed while we
      //     waited for the lock. That preserves caller-requested forced
      //     refreshes for unchanged tokens while coalescing real peer
      //     refreshes across processes.
      const afterLock = await this.loadState();
      let activeToken: TokenInfo;
      switch (afterLock.kind) {
        case 'revoked':
          // Peer process tombstoned the file while we waited for the lock.
          throw this.revokedStateError(afterLock.reasonCode);
        case 'missing':
          // File disappeared (e.g. a logout from another process) while we
          // waited for the lock. Resurrecting the pre-lock snapshot would undo
          // that logout: the refresh would succeed and save the credential
          // right back, leaving `hasToken()` true for a user who signed out.
          throw new OAuthUnauthorizedError(
            `Stored token for "${this.config.name}" was removed while refreshing; re-login required.`,
          );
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
        const refreshed = await this.refreshImpl(this.config, activeToken.refreshToken);
        await this.storage.save(this.config.name, refreshed);
        this.volatileToken = undefined;
        this.notifyRefresh({ success: true });
        return refreshed.accessToken;
      } catch (error) {
        if (error instanceof OAuthUnauthorizedError) {
          // 401/403 might mean (a) refresh_token genuinely revoked or
          // (b) another process rotated the refresh_token while we were
          // mid-flight. Check (b) first: re-read storage, and if a peer
          // wrote a different valid refresh_token, treat the 401 as a
          // stale-token race and use the rotated value.
          await this.sleep(100);
          const recovery = await this.loadState();
          if (
            recovery.kind === 'valid' &&
            recovery.token.refreshToken !== activeToken.refreshToken
          ) {
            this.notifyRefresh({ success: true });
            return recovery.token.accessToken;
          }
          // No peer rotated — record the rejection on disk as a tombstone so
          // a fresh process (with no in-memory state) won't re-attempt the
          // same dead refresh_token. The file stays present so peers see
          // "previously logged in, now rejected" instead of "never logged in".
          const revokedReason =
            error instanceof BusinessMembershipRevokedError ? error.reasonCode : undefined;
          await this.storage.save(
            this.config.name,
            revokedTombstone(activeToken, revokedReason),
          );
          this.notifyRefresh({ success: false, reason: 'unauthorized' });
        } else {
          this.notifyRefresh({ success: false, reason: 'network_or_other' });
        }
        throw error;
      }
    } finally {
      await release();
    }
  }

  /**
   * Drive the device code flow end-to-end. `onDeviceCode` is called once
   * the user code is available so the caller can display it.
   *
   * Local 15-min wall-clock budget guards against forever-pending flows.
   */
  async login(options: LoginOptions = {}): Promise<TokenInfo> {
    const startedAt = this.now();
    const deadlineAt = startedAt + Math.ceil(this.deviceCodeTimeoutMs / 1000);

    while (true) {
      const auth = await this.withAbort(this.requestImpl(this.config), options.signal);
      await options.onDeviceCode?.(auth);

      // RFC 8628 §3.5: clients must add at least 5s on `slow_down` and
      // continue polling at the increased interval thereafter.
      let currentInterval = Math.max(auth.interval, 1);
      // Poll until success, denial, local timeout, or expired_token (retry outer).
      let deviceExpired = false;
      while (true) {
        this.throwIfAborted(options.signal);
        if (this.now() >= deadlineAt) {
          throw new DeviceCodeTimeoutError(
            `Device authorization timed out after ${Math.ceil(this.deviceCodeTimeoutMs / 1000)}s`,
          );
        }

        const result = await this.withAbort(
          this.pollImpl(this.config, auth.deviceCode),
          options.signal,
        );
        if (result.kind === 'success') {
          return this.runExclusive(async () => {
            const release = await this.acquireRefreshLock();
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
        // pending: bump interval permanently when server requests slow_down.
        if (result.errorCode === 'slow_down') {
          currentInterval += 5;
        }
        await this.withAbort(this.sleep(currentInterval * 1000), options.signal);
      }
      if (!deviceExpired) break;
      // Otherwise loop outer to request a new device code.
      // Guard: if we're already past the deadline, bail.
      if (this.now() >= deadlineAt) {
        throw new DeviceCodeTimeoutError('Device authorization timed out');
      }
    }

    // Unreachable — inner loop always returns or throws.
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

  /**
   * Await `work`, settling as soon as `signal` aborts instead of at the next
   * poll boundary. A cancel that only took effect between polls left the
   * caller waiting out the whole poll interval (5 s by default, +5 s per
   * `slow_down`) and out a hung device-authorization or token request.
   *
   * The abort listener is removed in `finally` so a caller that reuses one
   * signal across flows does not accumulate listeners, and the rejection is
   * the same `OAuthError` `throwIfAborted` throws. Racing always attaches a
   * handler to `work`, so an abandoned request that rejects later cannot
   * surface as an unhandled rejection.
   */
  private async withAbort<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (signal === undefined) return work;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new OAuthError('Login aborted by caller'));
        return;
      }
      onAbort = (): void => {
        reject(new OAuthError('Login aborted by caller'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([work, aborted]);
    } finally {
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Generate a synthetic OAuth client instance id. Used by `/login` to
 * correlate device flows with the CLI instance without depending on
 * runtime state. Not required by the protocol — purely for diagnostics.
 */
export function newInstanceId(): string {
  return randomUUID();
}
