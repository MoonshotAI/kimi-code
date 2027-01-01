import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

import { join } from 'pathe';
import { toDisposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { parseBooleanEnv } from '#/_base/utils/env';
import { currentProcessLiveness, processStampAlive } from '#/_base/utils/processLiveness';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  SESSION_LOCK_HANDOFF_SUFFIX,
  SessionLockHolds,
  sessionOccupiedError,
  type SessionLockHandoff,
  type SessionLockHolder,
} from '#/persistence/interface/sessionLock';

const LOCK_FILE_VERSION = 1;
const LOCK_SUFFIX = '.lock';
const LOCK_WATCH_DEBOUNCE_MS = 75;
const LOCK_SWEEP_INTERVAL_MS = 2_000;
const MAX_TRACKED_IDLE_SESSIONS = 500;

export const SESSION_LOCK_ENV = 'KIMI_CODE_SESSION_LOCK';

const UNREADABLE_HOLDER: SessionLockHolder = {
  version: 0,
  token: '',
  pid: 0,
  hostname: '',
  startedAt: 0,
  clientIdentity: 'unknown',
};

type ClaimOutcome =
  | { readonly claimed: true }
  | { readonly claimed: false; readonly holder: SessionLockHolder | undefined };

const CLIENT_DISPLAY_NAMES: Record<string, string> = {
  kimi_code_cli: 'Kimi Code CLI',
  kimi_code_desktop: 'Kimi Code Desktop',
  kimi_code_vscode: 'Kimi Code for VS Code',
};

export class SessionLockService extends SessionLockHolds {
  private readonly lockDir: string;
  private readonly hostname: string;
  private readonly clientIdentity: string;
  private readonly clientDisplayName: string | undefined;
  private readonly disabled: boolean;
  private readonly published = new Set<string>();
  private readonly leftOnDisk = new Set<string>();
  private lockDirReady = false;
  private exitListener: (() => void) | undefined;
  private watcher: fs.FSWatcher | undefined;
  private watchFailed = false;
  private readonly dirtySessions = new Set<string>();
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private readonly lastBroadcast = new Map<string, { readonly writable: boolean; readonly token?: string }>();
  private readonly recentHandoffs = new Map<string, { readonly targetPid: number; readonly expiresAt: number }>();

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.lockDir = join(bootstrap.homeDir, 'locks', 'sessions');
    this.hostname = os.hostname();
    this.clientIdentity = bootstrap.clientIdentity.platform || bootstrap.clientIdentity.productName;
    this.clientDisplayName =
      this.clientIdentity === 'kimi_code_cli' && bootstrap.clientIdentity.userAgentSuffix === 'web'
        ? 'Kimi Code Web'
        : CLIENT_DISPLAY_NAMES[this.clientIdentity];
    this.disabled = parseBooleanEnv(bootstrap.getEnv(SESSION_LOCK_ENV)) === false;
    this._register(toDisposable(() => this.stopWatching()));
    if (!this.disabled) {
      try {
        this.ensureLockDir();
      } catch {
        this.ensureSweep();
      }
    }
  }

  protected publish(sessionId: string, required = false): string {
    const token = `${process.pid}:${randomUUID()}`;
    if (this.disabled && !required) return token;
    let outcome: ClaimOutcome;
    try {
      outcome = this.claim(this.lockPath(sessionId), token);
    } catch (error) {
      if (required) throw error;
      this.log.warn('session lock unavailable; continuing without lock', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return token;
    }
    if (!outcome.claimed) throw sessionOccupiedError(sessionId, outcome.holder);
    this.published.add(token);
    this.watchExit();
    return token;
  }

  protected override isCurrent(sessionId: string, token: string): boolean {
    return !this.published.has(token) || this.isTokenOnDisk(sessionId, token);
  }

  protected unpublish(sessionId: string, token: string): void {
    this.published.delete(token);
    try {
      const lockPath = this.lockPath(sessionId);
      if (this.readHolder(lockPath)?.token === token) this.unlinkSilent(lockPath);
    } catch {
      this.leftOnDisk.add(token);
    } finally {
      if (!this.holding) this.unwatchExit();
    }
  }

  override peekHolder(sessionId: string): SessionLockHolder | undefined {
    if (this.disabled) return undefined;
    try {
      this.ensureLockDir();
    } catch {
      this.ensureSweep();
    }
    try {
      const holder = this.readHolder(this.lockPath(sessionId));
      if (holder === undefined || !this.alive(holder)) return undefined;
      if (holder.hostname !== '' && holder.hostname !== this.hostname) return undefined;
      return holder;
    } catch {
      return undefined;
    }
  }

  protected override markHandoffPublished(sessionId: string, targetPid: number): void {
    if (this.disabled) return;
    const handoff = this.effectiveHandoff(this.lockPath(sessionId));
    this.recentHandoffs.set(sessionId, {
      targetPid,
      expiresAt: handoff?.expiresAt ?? Date.now() + 10_000,
    });
    this.lastBroadcast.set(sessionId, { writable: false });
    this.ensureSweep();
  }

  protected override notifyLockChanged(sessionId: string): void {
    if (this.disabled) return;
    try {
      this.ensureLockDir();
    } catch {
      this.ensureSweep();
    }
    const local = this.held(sessionId);
    const holder = local ? undefined : this.peekHolder(sessionId);
    if (!local && holder === undefined && this.effectiveHandoff(this.lockPath(sessionId)) !== undefined) {
      this.ensureSweep();
      return;
    }
    const writable = local || holder === undefined;
    const token = local ? undefined : holder?.token;
    const previous = this.lastBroadcast.get(sessionId);
    if (previous !== undefined && previous.writable === writable && previous.token === token) {
      this.syncSweep();
      return;
    }
    if (previous === undefined && writable) {
      this.lastBroadcast.set(sessionId, { writable: true });
      this.syncSweep();
      return;
    }
    const handoff = this.recentHandoffs.get(sessionId);
    if (handoff !== undefined && handoff.expiresAt <= Date.now()) this.recentHandoffs.delete(sessionId);
    if (!local && holder !== undefined && handoff !== undefined) {
      this.recentHandoffs.delete(sessionId);
      if (handoff.targetPid === holder.pid && handoff.expiresAt > Date.now()) {
        this.lastBroadcast.set(sessionId, { writable: false, ...(token === undefined ? {} : { token }) });
        this.syncSweep();
        return;
      }
    }
    this.lastBroadcast.set(sessionId, { writable, ...(token === undefined ? {} : { token }) });
    this.syncSweep();
    this.changeEmitter.fire({
      sessionId,
      writable,
      local,
      ...(holder === undefined ? {} : { holder }),
    });
  }

  private startWatcher(): void {
    if (this.disabled || !this.lockDirReady || this.watcher !== undefined || this.watchFailed) return;
    try {
      const watcher = fs.watch(this.lockDir, { persistent: false }, (_eventType, filename) => {
        if (filename === null || filename === undefined) {
          for (const sessionId of this.lastBroadcast.keys()) this.dirtySessions.add(sessionId);
        } else {
          const name = filename;
          if (name.endsWith(LOCK_SUFFIX)) {
            this.dirtySessions.add(name.slice(0, -LOCK_SUFFIX.length));
          } else if (name.endsWith(`${LOCK_SUFFIX}${SESSION_LOCK_HANDOFF_SUFFIX}`)) {
            this.dirtySessions.add(name.slice(0, -(LOCK_SUFFIX.length + SESSION_LOCK_HANDOFF_SUFFIX.length)));
          }
        }
        this.scheduleWatchFlush();
      });
      watcher.on('error', () => {
        watcher.close();
        if (this.watcher === watcher) this.watcher = undefined;
        this.watchFailed = true;
        this.ensureSweep();
      });
      watcher.unref();
      this.watcher = watcher;
    } catch {
      this.watchFailed = true;
      this.ensureSweep();
    }
  }

  private scheduleWatchFlush(): void {
    if (this.debounceTimer !== undefined) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      const pending = [...this.dirtySessions];
      this.dirtySessions.clear();
      for (const sessionId of pending) this.notifyLockChanged(sessionId);
    }, LOCK_WATCH_DEBOUNCE_MS);
    this.debounceTimer.unref?.();
  }

  private syncSweep(): void {
    let occupied = false;
    for (const entry of this.lastBroadcast.values()) {
      if (!entry.writable) {
        occupied = true;
        break;
      }
    }
    if (occupied || this.watcher === undefined) this.ensureSweep();
    else this.stopSweep();
  }

  private ensureSweep(): void {
    if (this.disabled || this.sweepTimer !== undefined) return;
    this.sweepTimer = setInterval(() => {
      if (this.watchFailed) {
        this.watchFailed = false;
        this.startWatcher();
      }
      for (const sessionId of this.lastBroadcast.keys()) this.notifyLockChanged(sessionId);
      if (this.lastBroadcast.size > MAX_TRACKED_IDLE_SESSIONS) {
        for (const [sessionId, entry] of this.lastBroadcast) {
          if (this.lastBroadcast.size <= MAX_TRACKED_IDLE_SESSIONS) break;
          if (entry.writable && !this.held(sessionId)) this.lastBroadcast.delete(sessionId);
        }
      }
      this.syncSweep();
    }, LOCK_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  private stopSweep(): void {
    if (this.sweepTimer === undefined) return;
    clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
  }

  private stopWatching(): void {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    this.dirtySessions.clear();
    this.stopSweep();
  }

  protected override isTokenOnDisk(sessionId: string, token: string): boolean {
    try {
      return this.readHolder(this.lockPath(sessionId))?.token === token;
    } catch {
      return true;
    }
  }

  override forceClaimLocal(sessionId: string): boolean {
    if (this.disabled) return super.forceClaimLocal(sessionId);
    const lockPath = this.lockPath(sessionId);
    try {
      const current = this.readHolder(lockPath);
      if (current !== undefined && current.hostname !== '' && current.hostname !== this.hostname) {
        return false;
      }
      if (current !== undefined) {
        this.leftOnDisk.add(current.token);
        this.unlinkIfToken(lockPath, current.token);
      }
    } catch {
      // Fall through to the atomic claim below.
    }
    try {
      const handoffPath = `${lockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`;
      const raw = JSON.parse(fs.readFileSync(handoffPath, 'utf8')) as Partial<SessionLockHandoff>;
      if (typeof raw.requestId === 'string' && raw.targetPid !== process.pid) {
        this.unlinkHandoffIfSame(handoffPath, raw.requestId);
      }
    } catch {
      // Missing or unreadable handoff files do not block a forced claim.
    }
    return super.forceClaimLocal(sessionId);
  }

  private claim(lockPath: string, token: string): ClaimOutcome {
    this.ensureLockDir();
    for (let attempt = 0; attempt < 2; attempt++) {
      const handoff = this.effectiveHandoff(lockPath);
      if (handoff !== undefined && handoff.targetPid !== process.pid) {
        return { claimed: false, holder: this.readHolder(lockPath) };
      }
      if (this.tryPublish(lockPath, this.payload(token))) {
        const after = this.effectiveHandoff(lockPath);
        if (after !== undefined && after.targetPid !== process.pid) {
          this.unlinkIfToken(lockPath, token);
          return { claimed: false, holder: this.readHolder(lockPath) };
        }
        return { claimed: true };
      }
      const current = this.readHolder(lockPath);
      if (
        current !== undefined &&
        this.alive(current) &&
        (current.hostname === '' || current.hostname === this.hostname)
      ) {
        return { claimed: false, holder: current };
      }
      this.reclaim(lockPath, token);
    }
    return { claimed: false, holder: this.readHolder(lockPath) };
  }

  private effectiveHandoff(lockPath: string): SessionLockHandoff | undefined {
    const filePath = `${lockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`;
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      return undefined;
    }
    let parsed: Partial<SessionLockHandoff>;
    try {
      parsed = JSON.parse(raw) as Partial<SessionLockHandoff>;
    } catch {
      return undefined;
    }
    if (
      typeof parsed.targetPid !== 'number' ||
      typeof parsed.requestId !== 'string' ||
      typeof parsed.expiresAt !== 'number'
    ) {
      return undefined;
    }
    const handoff: SessionLockHandoff = {
      targetPid: parsed.targetPid,
      requestId: parsed.requestId,
      expiresAt: parsed.expiresAt,
      ...(typeof parsed.targetStartedAt === 'number' ? { targetStartedAt: parsed.targetStartedAt } : {}),
      ...(typeof parsed.targetLiveness === 'string' ? { targetLiveness: parsed.targetLiveness } : {}),
      ...(typeof parsed.hostname === 'string' ? { hostname: parsed.hostname } : {}),
    };
    if (Date.now() >= handoff.expiresAt || !this.handoffTargetAlive(handoff)) {
      this.unlinkHandoffIfSame(filePath, handoff.requestId);
      return undefined;
    }
    return handoff;
  }

  private handoffTargetAlive(handoff: SessionLockHandoff): boolean {
    return processStampAlive(
      {
        pid: handoff.targetPid,
        startedAt: handoff.targetStartedAt ?? Date.now(),
        ...(handoff.targetLiveness === undefined ? {} : { liveness: handoff.targetLiveness }),
        ...(handoff.hostname === undefined ? {} : { hostname: handoff.hostname }),
      },
      this.hostname,
    );
  }

  private unlinkHandoffIfSame(filePath: string, requestId: string): void {
    try {
      const current = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { requestId?: unknown };
      if (current.requestId !== requestId) return;
    } catch {
      return;
    }
    this.unlinkSilent(filePath);
  }

  private unlinkIfToken(lockPath: string, token: string): void {
    try {
      if (this.readHolder(lockPath)?.token === token) this.unlinkSilent(lockPath);
    } catch {
      return;
    }
  }

  private watchExit(): void {
    if (this.exitListener !== undefined) return;
    this.exitListener = () => this.releaseAll();
    process.on('exit', this.exitListener);
  }

  private unwatchExit(): void {
    if (this.exitListener === undefined) return;
    process.off('exit', this.exitListener);
    this.exitListener = undefined;
  }

  private reclaim(lockPath: string, token: string): void {
    const reclaimPath = `${lockPath}.reclaim`;
    if (!this.tryPublish(reclaimPath, this.payload(token))) {
      const current = this.readHolder(reclaimPath);
      if (current === undefined || !this.alive(current)) this.unlinkSilent(reclaimPath);
      return;
    }
    try {
      const current = this.readHolder(lockPath);
      if (
        current === undefined ||
        !this.alive(current) ||
        (current.hostname !== '' && current.hostname !== this.hostname)
      ) {
        this.unlinkSilent(lockPath);
      }
    } finally {
      this.unlinkSilent(reclaimPath);
    }
  }

  private tryPublish(lockPath: string, body: string): boolean {
    const tmp = `${lockPath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      fs.writeFileSync(tmp, body, { mode: 0o600 });
      fs.linkSync(tmp, lockPath);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw error;
    } finally {
      this.unlinkSilent(tmp);
    }
  }

  private readHolder(lockPath: string): SessionLockHolder | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(lockPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    let parsed: Partial<SessionLockHolder>;
    try {
      parsed = JSON.parse(raw) as Partial<SessionLockHolder>;
    } catch {
      return UNREADABLE_HOLDER;
    }
    const liveness =
      typeof parsed.liveness === 'string' && parsed.liveness.length > 0
        ? parsed.liveness
        : undefined;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : UNREADABLE_HOLDER.version,
      token: typeof parsed.token === 'string' ? parsed.token : UNREADABLE_HOLDER.token,
      pid: typeof parsed.pid === 'number' ? parsed.pid : UNREADABLE_HOLDER.pid,
      hostname: typeof parsed.hostname === 'string' ? parsed.hostname : UNREADABLE_HOLDER.hostname,
      startedAt:
        typeof parsed.startedAt === 'number' ? parsed.startedAt : UNREADABLE_HOLDER.startedAt,
      clientIdentity:
        typeof parsed.clientIdentity === 'string'
          ? parsed.clientIdentity
          : UNREADABLE_HOLDER.clientIdentity,
      clientDisplayName:
        typeof parsed.clientDisplayName === 'string' ? parsed.clientDisplayName : undefined,
      ...(liveness === undefined ? {} : { liveness }),
    };
  }

  private alive(holder: SessionLockHolder): boolean {
    return !this.leftOnDisk.has(holder.token) && processStampAlive(holder, this.hostname);
  }

  private payload(token: string): string {
    const liveness = currentProcessLiveness();
    return JSON.stringify({
      version: LOCK_FILE_VERSION,
      token,
      pid: process.pid,
      hostname: this.hostname,
      startedAt: Date.now(),
      clientIdentity: this.clientIdentity,
      clientDisplayName: this.clientDisplayName,
      ...(liveness === undefined ? {} : { liveness }),
    } satisfies SessionLockHolder);
  }

  private unlinkSilent(path: string): void {
    try {
      fs.unlinkSync(path);
    } catch {
      return;
    }
  }

  private ensureLockDir(): void {
    if (!this.lockDirReady) {
      fs.mkdirSync(this.lockDir, { recursive: true, mode: 0o700 });
      this.lockDirReady = true;
    }
    this.startWatcher();
  }

  private lockPath(sessionId: string): string {
    return join(this.lockDir, `${sessionId}.lock`);
  }
}
