import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

import { join } from 'pathe';

import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { ILogService } from '#/_base/log/log';
import { currentProcessLiveness, processStampAlive } from '#/_base/utils/processLiveness';
import type { LoopGate } from '@moonshot-ai/core/loop/contract/hold';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { windowsSystemProgram } from '#/environment/programPath';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import {
  collectDetachedTaskRefs,
  requestDetachedTaskStop,
  type DetachedTaskRef,
} from '#/features/task/agent/detachedTasks';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventService } from '#/app/event/event';
import { ISessionAdmission } from '#/app/sessionAdmission/sessionAdmission';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import {
  ISessionLockService,
  SESSION_LOCK_HANDOFF_SUFFIX,
  sessionOccupiedError,
  toPublicSessionLockHolder,
  type PublicSessionLockHolder,
  type SessionLockHandoff,
} from '#/persistence/interface/sessionLock';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { SessionAccessChanged } from '#/project/sessionLifecycle/sessionLifecycleEvents';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { IWireService } from '#/wire/wire';

import {
  ISessionTakeoverService,
  type SessionAccessState,
  type SessionTakeoverActivity,
  type SessionTakeoverBackgroundTask,
  type SessionTakeoverDeclineReason,
  type SessionTakeoverOptions,
  type SessionTakeoverResult,
} from './sessionTakeover';

const REQUEST_TTL_MS = 15_000;
const REPLY_TIMEOUT_MS = 12_000;
const REPLY_POLL_INTERVAL_MS = 200;
const HANDOFF_TTL_MS = 10_000;
const HANDOFF_RETRY_INTERVAL_MS = 75;
const FALLBACK_CLAIM_TIMEOUT_MS = 1_000;
const QUIESCE_TIMEOUT_MS = 1_500;
const QUIESCE_POLL_INTERVAL_MS = 50;
const FLUSH_TIMEOUT_MS = 1_500;
const HANDOFF_CLOSE_TIMEOUT_MS = 4_000;
const BACKGROUND_STOP_BUDGET_MS = 3_500;
const PROCESS_SIGTERM_GRACE_MS = 1_200;
const POST_SIGKILL_REAP_GRACE_MS = 200;
const SIGKILL_RETRY_INTERVAL_MS = 400;
const PROC_POLL_INTERVAL_MS = 50;
const SWEEP_INTERVAL_MS = 1_000;
const DEDUP_TTL_MS = 60_000;
const INSPECT_TIMEOUT_MS = 2_000;
const INSPECT_POLL_INTERVAL_MS = 100;

const DECLINE_REASONS = new Set<string>([
  'busy',
  'background_tasks',
  'compacting',
  'awaiting_interaction',
  'flush_failed',
  'quiescence_timeout',
]);

const CLIENT_DISPLAY_NAMES: Record<string, string> = {
  kimi_code_cli: 'Kimi Code CLI',
  kimi_code_desktop: 'Kimi Code Desktop',
  kimi_code_vscode: 'Kimi Code for VS Code',
};

interface TakeoverRequestFile {
  readonly requestId: string;
  readonly instanceId: string;
  readonly holderToken: string;
  readonly pid: number;
  readonly startedAt: number;
  readonly liveness?: string;
  readonly hostname: string;
  readonly owner: string;
  readonly clientDisplayName?: string;
  readonly mode: 'graceful' | 'kill_background' | 'inspect';
  readonly requestedAt: number;
}

interface TakeoverReplyFile {
  readonly requestId: string;
  readonly holderPid: number;
  readonly status: 'accepted' | 'declined' | 'inspected';
  readonly reason?: SessionTakeoverDeclineReason;
  readonly activity?: SessionTakeoverActivity;
  readonly backgroundTasks?: readonly SessionTakeoverBackgroundTask[];
  readonly repliedAt: number;
}

interface AgentEntry {
  readonly agentId: string;
  readonly handle: IAgentScopeHandle;
}

function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function processGroupAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') return pidAlive(pid);
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function signalProcessGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL', timeoutMs = 2_000): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (process.platform === 'win32') {
    try {
      execFileSync(windowsSystemProgram('taskkill.exe'), ['/T', '/F', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: Math.min(2_000, Math.max(100, timeoutMs)),
        windowsHide: true,
      });
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  try {
    process.kill(-pid, signal);
    return undefined;
  } catch (error) {
    const groupCode = (error as NodeJS.ErrnoException).code ?? String(error);
    if (groupCode === 'ESRCH') return undefined;
    try {
      process.kill(pid, signal);
      return `group signal failed with ${groupCode}; signaled single pid ${String(pid)} only`;
    } catch (singleError) {
      return `group signal failed with ${groupCode}; single pid signal failed with ${String((singleError as NodeJS.ErrnoException).code ?? singleError)}`;
    }
  }
}

function raceFalseOnTimeout(work: Promise<boolean>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        onUnexpectedError(error);
        resolve(false);
      },
    );
  });
}

interface OwnPendingRequest {
  readonly sessionId: string;
  readonly controller: AbortController;
}

function delay(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function unlinkIfExists(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    return;
  }
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  const tmp = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } finally {
    unlinkIfExists(tmp);
  }
}

function readJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function tryGet<T>(handle: IAgentScopeHandle, id: ServiceIdentifier<T>): T | undefined {
  try {
    return handle.accessor.get(id);
  } catch {
    return undefined;
  }
}

function parseRequestFile(value: unknown): TakeoverRequestFile | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Partial<TakeoverRequestFile>;
  if (
    typeof raw.requestId !== 'string' ||
    raw.requestId.length === 0 ||
    typeof raw.instanceId !== 'string' ||
    raw.instanceId.length === 0 ||
    typeof raw.holderToken !== 'string' ||
    typeof raw.pid !== 'number' ||
    typeof raw.startedAt !== 'number' ||
    typeof raw.hostname !== 'string' ||
    typeof raw.owner !== 'string' ||
    (raw.mode !== 'graceful' && raw.mode !== 'kill_background' && raw.mode !== 'inspect') ||
    typeof raw.requestedAt !== 'number'
  ) {
    return undefined;
  }
  return {
    requestId: raw.requestId,
    instanceId: raw.instanceId,
    holderToken: raw.holderToken,
    pid: raw.pid,
    startedAt: raw.startedAt,
    ...(typeof raw.liveness === 'string' ? { liveness: raw.liveness } : {}),
    hostname: raw.hostname,
    owner: raw.owner,
    ...(typeof raw.clientDisplayName === 'string' ? { clientDisplayName: raw.clientDisplayName } : {}),
    mode: raw.mode,
    requestedAt: raw.requestedAt,
  };
}

function taskToolName(kind: string): string {
  if (kind === 'process') return 'Bash';
  if (kind === 'agent') return 'Agent';
  return kind;
}

function parseActivity(value: unknown): SessionTakeoverActivity {
  return value === 'busy' || value === 'awaiting_interaction' || value === 'compacting' ? value : 'idle';
}

function parseDeclineReason(value: unknown): SessionTakeoverDeclineReason {
  if (typeof value === 'string' && DECLINE_REASONS.has(value)) return value as SessionTakeoverDeclineReason;
  return 'busy';
}

export class SessionTakeoverService extends Disposable implements ISessionTakeoverService {
  declare readonly _serviceBrand: undefined;

  private readonly instanceId = randomUUID();
  private readonly lockDir: string;
  private readonly hostname = os.hostname();
  private readonly clientIdentity: string;
  private readonly clientDisplayName: string | undefined;
  private readonly watchedSessions = new Set<string>();
  private readonly handledRequests = new Map<string, number>();
  private readonly inFlightHolderSessions = new Set<string>();
  private readonly ownRequests = new Map<string, OwnPendingRequest>();
  private readonly takenOverHints = new Map<string, { holder: PublicSessionLockHolder; expiresAt: number }>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private sweeping = false;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @ISessionLockService private readonly locks: ISessionLockService,
    @ISessionAdmission private readonly admission: ISessionAdmission,
    @ISessionManager private readonly sessionManager: ISessionManager,
    @IAppendLogStore private readonly appendLogStore: IAppendLogStore,
    @IEventService private readonly eventService: IEventService,
    @ILogService private readonly log: ILogService,
  ) {
    super();
    this.lockDir = join(bootstrap.homeDir, 'locks', 'sessions');
    this.clientIdentity = bootstrap.clientIdentity.platform || bootstrap.clientIdentity.productName;
    this.clientDisplayName =
      this.clientIdentity === 'kimi_code_cli' && bootstrap.clientIdentity.userAgentSuffix === 'web'
        ? 'Kimi Code Web'
        : CLIENT_DISPLAY_NAMES[this.clientIdentity];
    this._register(this.locks.onDidHold((event) => this.watchSession(event.sessionId)));
  }

  override dispose(): void {
    this.stopTimer();
    for (const pending of this.ownRequests.values()) pending.controller.abort();
    this.ownRequests.clear();
    super.dispose();
  }

  sessionAccess(sessionId: string): SessionAccessState {
    if (this.locks.held(sessionId)) return { writable: true };
    const hint = this.takenOverHints.get(sessionId);
    const holder = toPublicSessionLockHolder(this.locks.peekHolder(sessionId));
    if (holder !== undefined) return { writable: false, holder };
    if (hint !== undefined && hint.expiresAt > Date.now()) return { writable: false, holder: hint.holder };
    return { writable: true };
  }

  wasTakenOverLocally(sessionId: string): boolean {
    return this.takenOverHints.has(sessionId) && !this.locks.held(sessionId);
  }

  async takeover(sessionId: string, options?: SessionTakeoverOptions): Promise<SessionTakeoverResult> {
    const mode = options?.mode ?? 'graceful';
    if (mode === 'cancel') {
      this.cancelOwnRequests(sessionId, options?.requestId);
      return { status: 'cancelled', sessionId };
    }

    const summary = await this.sessionManager.status(sessionId);
    if (summary === undefined) {
      throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
    }

    if (mode === 'inspect') {
      return this.inspectHolderWork(sessionId, options);
    }

    if (this.isLocallyWritable(sessionId)) {
      return { status: 'already_writable', sessionId };
    }

    await this.closeLocalReadOnlySession(sessionId);
    if (this.tryDirectLease(sessionId)) {
      return { status: 'accepted', sessionId };
    }

    return this.negotiate(sessionId, mode, this.locks.peekHolder(sessionId)?.token ?? '', options);
  }

  private async inspectHolderWork(sessionId: string, options?: SessionTakeoverOptions): Promise<SessionTakeoverResult> {
    const empty = (available: boolean): SessionTakeoverResult => ({
      status: 'inspected',
      sessionId,
      available,
      activity: 'idle',
      backgroundTasks: [],
    });
    if (this.isLocallyWritable(sessionId)) return empty(true);
    const holder = this.locks.peekHolder(sessionId);
    if (holder === undefined) return empty(true);

    const requestId = options?.requestId ?? randomUUID();
    const reqPath = this.requestFilePath(sessionId, requestId);
    const replyPath = this.replyFilePath(sessionId, requestId);
    const liveness = currentProcessLiveness();
    const request: TakeoverRequestFile = {
      requestId,
      instanceId: this.instanceId,
      holderToken: holder.token,
      pid: process.pid,
      startedAt: Date.now(),
      ...(liveness === undefined ? {} : { liveness }),
      hostname: this.hostname,
      owner: this.clientIdentity,
      ...(this.clientDisplayName === undefined ? {} : { clientDisplayName: this.clientDisplayName }),
      mode: 'inspect',
      requestedAt: Date.now(),
    };

    try {
      this.ensureLockDir();
      writeJsonAtomic(reqPath, request);
      const deadline = Date.now() + INSPECT_TIMEOUT_MS;
      while (Date.now() < deadline && !options?.signal?.aborted) {
        const reply = this.readReply(replyPath, requestId);
        if (reply?.status === 'inspected') {
          return {
            status: 'inspected',
            sessionId,
            available: true,
            activity: parseActivity(reply.activity),
            backgroundTasks: reply.backgroundTasks ?? [],
          };
        }
        if (this.locks.peekHolder(sessionId) === undefined) return empty(true);
        await delay(Math.min(INSPECT_POLL_INTERVAL_MS, Math.max(1, deadline - Date.now())), options?.signal);
      }
      return empty(false);
    } catch (error) {
      if (this.isOccupiedError(error)) return empty(true);
      onUnexpectedError(error);
      return empty(false);
    } finally {
      unlinkIfExists(reqPath);
      unlinkIfExists(replyPath);
    }
  }

  private isLocallyWritable(sessionId: string): boolean {
    if (!this.locks.held(sessionId)) return false;
    return !this.isLocalSessionReadOnly(sessionId);
  }

  private isLocalSessionReadOnly(sessionId: string): boolean {
    const session = this.sessionManager.get(sessionId);
    if (session === undefined) return false;
    const { handles } = this.agentHandlesOf(session);
    return handles.some((handle) => tryGet(handle, IWireService)?.readOnly === true);
  }

  private async closeLocalReadOnlySession(sessionId: string): Promise<void> {
    if (!this.isLocalSessionReadOnly(sessionId)) return;
    await this.sessionManager
      .withLifecycleSerialization(sessionId, (unguarded) => unguarded.closeForHandoff())
      .catch((error: unknown) => {
        this.log.warn('failed to close stale read-only session before takeover', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  private tryDirectLease(sessionId: string): boolean {
    try {
      const probe = this.locks.lease(sessionId);
      this.locks.hold(sessionId);
      probe.release();
      return this.locks.held(sessionId);
    } catch (error) {
      if (this.isOccupiedError(error)) return false;
      throw error;
    }
  }

  private isOccupiedError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === ErrorCodes.SESSION_OCCUPIED;
  }

  private async negotiate(sessionId: string, mode: 'graceful' | 'kill_background', holderToken: string, options?: SessionTakeoverOptions): Promise<SessionTakeoverResult> {
    const requestId = options?.requestId ?? randomUUID();
    const externalSignal = options?.signal;
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (externalSignal !== undefined) {
      if (externalSignal.aborted) controller.abort();
      else externalSignal.addEventListener('abort', forwardAbort, { once: true });
    }

    this.ownRequests.set(requestId, { sessionId, controller });
    const reqPath = this.requestFilePath(sessionId, requestId);
    const replyPath = this.replyFilePath(sessionId, requestId);
    const startedAt = Date.now();
    const liveness = currentProcessLiveness();
    const request: TakeoverRequestFile = {
      requestId,
      instanceId: this.instanceId,
      holderToken,
      pid: process.pid,
      startedAt,
      ...(liveness === undefined ? {} : { liveness }),
      hostname: this.hostname,
      owner: this.clientIdentity,
      ...(this.clientDisplayName === undefined ? {} : { clientDisplayName: this.clientDisplayName }),
      mode,
      requestedAt: Date.now(),
    };
    let requestHolderToken = holderToken;

    try {
      this.ensureLockDir();
      writeJsonAtomic(reqPath, request);
      const deadline = startedAt + REPLY_TIMEOUT_MS;

      while (Date.now() < deadline) {
        if (controller.signal.aborted) return { status: 'cancelled', sessionId };
        const currentLock = this.locks.peekHolder(sessionId);
        if (currentLock !== undefined && currentLock.token !== requestHolderToken) {
          if (this.locks.held(sessionId)) return { status: 'accepted', sessionId };
          requestHolderToken = currentLock.token;
          try {
            writeJsonAtomic(reqPath, { ...request, holderToken: requestHolderToken });
          } catch (error) {
            this.log.warn('failed to retarget takeover request to new lock holder', {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        const reply = this.readReply(replyPath, requestId);
        if (reply !== undefined) {
          if (reply.status === 'accepted') {
            return await this.claimAcceptedHandoff(sessionId, requestId, controller.signal);
          }
          if (await this.tryFallbackClaim(sessionId, controller.signal)) {
            this.removeHandoffIfRequestId(this.lockPath(sessionId), requestId);
            return { status: 'accepted', sessionId };
          }
          return {
            status: 'declined',
            sessionId,
            reason: parseDeclineReason(reply.reason),
            ...(reply.backgroundTasks === undefined ? {} : { backgroundTasks: reply.backgroundTasks }),
          };
        }
        if (currentLock === undefined && this.tryDirectLease(sessionId)) {
          this.removeHandoffIfRequestId(this.lockPath(sessionId), requestId);
          return { status: 'accepted', sessionId };
        }
        const remaining = deadline - Date.now();
        await delay(Math.min(REPLY_POLL_INTERVAL_MS, Math.max(1, remaining)), controller.signal);
      }
      if (controller.signal.aborted) return { status: 'cancelled', sessionId };
      if (this.claimOnTimeReply(sessionId, request, replyPath, deadline)) return { status: 'accepted', sessionId };
      if (await this.tryFallbackClaim(sessionId, controller.signal)) {
        this.removeHandoffIfRequestId(this.lockPath(sessionId), requestId);
        return { status: 'accepted', sessionId };
      }
      return { status: 'timeout', sessionId };
    } finally {
      externalSignal?.removeEventListener('abort', forwardAbort);
      this.ownRequests.delete(requestId);
      unlinkIfExists(reqPath);
      unlinkIfExists(replyPath);
    }
  }

  private claimOnTimeReply(sessionId: string, request: TakeoverRequestFile, replyPath: string, deadline: number): boolean {
    const reply = this.readReply(replyPath, request.requestId);
    if (reply?.status !== 'accepted' || !Number.isSafeInteger(reply.repliedAt) || reply.repliedAt < request.requestedAt || reply.repliedAt > deadline) {
      return false;
    }
    const lockPath = this.lockPath(sessionId);
    const handoff = readJsonFile(`${lockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`) as Partial<SessionLockHandoff> | undefined;
    if (
      handoff?.requestId !== request.requestId ||
      handoff.targetPid !== request.pid ||
      handoff.targetStartedAt !== request.startedAt ||
      handoff.hostname !== request.hostname ||
      typeof handoff.expiresAt !== 'number' ||
      handoff.expiresAt <= Date.now()
    ) return false;

    try {
      this.locks.hold(sessionId, { required: true });
    } catch (error) {
      if (!this.isOccupiedError(error)) this.log.warn('could not claim the handoff at the deadline', { sessionId, error: String(error) });
      return false;
    }
    this.removeHandoffIfRequestId(lockPath, request.requestId);
    return true;
  }

  private async claimAcceptedHandoff(sessionId: string, requestId: string, signal: AbortSignal): Promise<SessionTakeoverResult> {
    const lockPath = this.lockPath(sessionId);
    let deadline = Date.now() + HANDOFF_TTL_MS;
    const handoffRaw = readJsonFile(`${lockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`) as Partial<SessionLockHandoff> | undefined;
    if (handoffRaw !== undefined && typeof handoffRaw.expiresAt === 'number') {
      deadline = Math.min(deadline, handoffRaw.expiresAt);
    }

    while (Date.now() < deadline && !signal.aborted) {
      if (this.tryDirectLease(sessionId)) {
        this.removeHandoffIfRequestId(lockPath, requestId);
        return { status: 'accepted', sessionId };
      }
      await delay(HANDOFF_RETRY_INTERVAL_MS, signal);
    }
    if (signal.aborted) return { status: 'cancelled', sessionId };
    if (await this.tryFallbackClaim(sessionId, signal)) {
      this.removeHandoffIfRequestId(lockPath, requestId);
      return { status: 'accepted', sessionId };
    }
    throw sessionOccupiedError(sessionId, this.locks.peekHolder(sessionId));
  }

  private async tryFallbackClaim(sessionId: string, signal: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + FALLBACK_CLAIM_TIMEOUT_MS;
    while (!signal.aborted) {
      if (this.isLocallyWritable(sessionId)) return true;
      await this.closeLocalReadOnlySession(sessionId);
      if (this.tryDirectLease(sessionId)) return true;
      const holder = this.locks.peekHolder(sessionId);
      if (holder === undefined) {
        if (this.tryDirectLease(sessionId)) return true;
        return false;
      }
      if (holder.hostname !== '' && holder.hostname !== this.hostname) return false;
      this.log.warn('session takeover falling back to forced local lock claim', {
        sessionId,
        holderPid: holder.pid,
      });
      if (this.locks.forceClaimLocal(sessionId)) return true;
      if (Date.now() >= deadline) return false;
      await delay(HANDOFF_RETRY_INTERVAL_MS, signal);
    }
    return false;
  }

  private readReply(replyPath: string, requestId: string): TakeoverReplyFile | undefined {
    const raw = readJsonFile(replyPath) as Partial<TakeoverReplyFile> | undefined;
    if (raw === undefined || raw.requestId !== requestId) return undefined;
    if (raw.status !== 'accepted' && raw.status !== 'declined' && raw.status !== 'inspected') return undefined;
    return raw as TakeoverReplyFile;
  }

  private handleInspectRequest(sessionId: string, req: TakeoverRequestFile): void {
    if (!this.locks.held(sessionId)) return;
    const { activity, backgroundTasks } = this.inspectActiveWork(sessionId);
    try {
      const reply: TakeoverReplyFile = {
        requestId: req.requestId,
        holderPid: process.pid,
        status: 'inspected',
        activity,
        backgroundTasks,
        repliedAt: Date.now(),
      };
      writeJsonAtomic(this.replyFilePath(sessionId, req.requestId), reply);
    } catch (error) {
      onUnexpectedError(error);
    }
  }

  private cancelOwnRequests(sessionId: string, requestId?: string): void {
    for (const [id, pending] of this.ownRequests) {
      if (pending.sessionId !== sessionId) continue;
      if (requestId !== undefined && id !== requestId) continue;
      pending.controller.abort();
      unlinkIfExists(this.requestFilePath(sessionId, id));
      unlinkIfExists(this.replyFilePath(sessionId, id));
    }
  }

  private watchSession(sessionId: string): void {
    if (!this.locks.held(sessionId)) return;
    this.watchedSessions.add(sessionId);
    if (this.timer === undefined) {
      this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
      this.timer.unref();
    }
  }

  private stopTimer(): void {
    if (this.timer === undefined) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const now = Date.now();
      for (const [key, expiresAt] of this.handledRequests) {
        if (expiresAt <= now) this.handledRequests.delete(key);
      }
      for (const sessionId of this.watchedSessions) {
        if (!this.locks.held(sessionId)) {
          this.watchedSessions.delete(sessionId);
          continue;
        }
        await this.sweepSession(sessionId, now);
      }
      if (this.watchedSessions.size === 0) this.stopTimer();
    } catch (error) {
      onUnexpectedError(error);
    } finally {
      this.sweeping = false;
    }
  }

  private async sweepSession(sessionId: string, now: number): Promise<void> {
    if (!this.locks.held(sessionId) || this.inFlightHolderSessions.has(sessionId)) return;
    const prefix = `${sessionId}.takeover.req.`;
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.lockDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
      const filePath = join(this.lockDir, name);
      const req = parseRequestFile(readJsonFile(filePath));
      if (req === undefined) continue;
      if (req.instanceId === this.instanceId) continue;
      const currentToken = this.locks.peekHolder(sessionId)?.token;
      if (req.holderToken !== '' && req.holderToken !== currentToken) {
        this.unlinkFileIfRequestId(filePath, req.requestId, req.instanceId);
        continue;
      }
      const dedupKey = `${sessionId}:${req.requestId}`;
      if (this.handledRequests.has(dedupKey)) continue;
      const expired = now - req.requestedAt > REQUEST_TTL_MS || now - req.requestedAt < -5_000;
      const alive = processStampAlive(
        {
          pid: req.pid,
          startedAt: req.startedAt,
          ...(req.liveness === undefined ? {} : { liveness: req.liveness }),
          hostname: req.hostname,
        },
        this.hostname,
      );
      if (expired || !alive) {
        this.handledRequests.set(dedupKey, now + DEDUP_TTL_MS);
        this.unlinkFileIfRequestId(filePath, req.requestId, req.instanceId);
        continue;
      }
      if (req.mode === 'inspect') {
        if (!this.inFlightHolderSessions.has(sessionId)) {
          this.handledRequests.set(dedupKey, now + DEDUP_TTL_MS);
          this.handleInspectRequest(sessionId, req);
        }
        continue;
      }
      if (this.inFlightHolderSessions.has(sessionId) || !this.locks.held(sessionId)) return;
      this.handledRequests.set(dedupKey, now + DEDUP_TTL_MS);
      await this.handleHolderRequest(sessionId, req);
    }
  }

  private async handleHolderRequest(sessionId: string, req: TakeoverRequestFile): Promise<void> {
    this.inFlightHolderSessions.add(sessionId);
    let disposeAdmission: (() => void) | undefined;
    let handoffLease: { release(): void } | undefined;
    const gates: LoopGate[] = [];
    const openGates = () => {
      for (const gate of gates.splice(0)) gate.dispose();
    };
    try {
      if (!this.locks.held(sessionId)) return;
      const initialContext = this.liveContext(sessionId);
      const workspaceId = this.sessionWorkspaceId(initialContext.session);

      const admissionHandle = this.admission.suspend([sessionId], 'session-takeover', { blockLockLease: true });
      disposeAdmission = () => admissionHandle.dispose();
      handoffLease = this.locks.lease(sessionId);

      const releaseUncommitted = () => {
        openGates();
        handoffLease?.release();
        handoffLease = undefined;
        disposeAdmission?.();
        disposeAdmission = undefined;
      };

      if (!this.requesterStillWaiting(sessionId, req)) {
        releaseUncommitted();
        return;
      }

      this.interruptActiveWork(sessionId);
      const quiesced = await this.waitForQuiescence(sessionId, QUIESCE_TIMEOUT_MS);
      if (!quiesced) {
        this.log.warn('session takeover proceeding before in-flight writes quiesced', { sessionId });
      }

      const preFlushContext = this.liveContext(sessionId);
      const flushed = await raceFalseOnTimeout(this.flushSessionWrites(preFlushContext.handles), FLUSH_TIMEOUT_MS);
      if (!flushed) {
        this.log.warn('session takeover proceeding after flush failure or timeout', { sessionId });
      }
      if (!this.locks.held(sessionId)) {
        releaseUncommitted();
        return;
      }
      if (!this.requesterStillWaiting(sessionId, req)) {
        releaseUncommitted();
        return;
      }

      const stopContext = this.liveContext(sessionId);
      const stopRefs = this.collectActiveBackgroundRefs(stopContext.entries);
      if (stopRefs.length > 0) {
        for (const { handle } of stopContext.entries) {
          const gate = tryGet(handle, IAgentLoopService)?.acquireGate();
          if (gate !== undefined) gates.push(gate);
        }
        await this.stopBackgroundTasksUntilGone(stopRefs);
      }

      const handoff: SessionLockHandoff = {
        targetPid: req.pid,
        targetStartedAt: req.startedAt,
        ...(req.liveness === undefined ? {} : { targetLiveness: req.liveness }),
        hostname: req.hostname,
        requestId: req.requestId,
        expiresAt: Date.now() + HANDOFF_TTL_MS,
      };
      const lockPath = this.lockPath(sessionId);
      try {
        writeJsonAtomic(`${lockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`, handoff);
      } catch (error) {
        onUnexpectedError(error);
      }

      const closed = await raceFalseOnTimeout(
        this.sessionManager
          .withLifecycleSerialization(sessionId, (unguarded) => unguarded.closeForHandoff())
          .then(() => true),
        HANDOFF_CLOSE_TIMEOUT_MS,
      );
      if (!closed) {
        this.log.warn('session takeover proceeding after local handoff close failed or timed out', { sessionId });
      }

      await raceFalseOnTimeout(this.flushRemainingLogWrites(), 300);

      const newHolder: PublicSessionLockHolder = {
        pid: req.pid,
        hostname: req.hostname,
        startedAt: Date.now(),
        clientIdentity: req.owner,
        ...(req.clientDisplayName === undefined ? {} : { clientDisplayName: req.clientDisplayName }),
      };
      this.takenOverHints.set(sessionId, { holder: newHolder, expiresAt: Date.now() + DEDUP_TTL_MS });

      try {
        this.writeAcceptedReply(sessionId, req.requestId);
      } catch (error) {
        onUnexpectedError(error);
      }

      handoffLease.release();
      handoffLease = undefined;
      const detached = this.locks.releaseForHandoff(sessionId);
      if (!detached) {
        this.log.warn('session lock token still present after releaseForHandoff', { sessionId });
      }
      disposeAdmission();
      disposeAdmission = undefined;

      this.publishAccessChanged(sessionId, workspaceId, newHolder);
    } catch (error) {
      onUnexpectedError(error);
    } finally {
      openGates();
      handoffLease?.release();
      disposeAdmission?.();
      this.inFlightHolderSessions.delete(sessionId);
    }
  }

  private liveContext(sessionId: string): {
    session: ISessionScopeHandle | undefined;
    entries: readonly AgentEntry[];
    handles: readonly IAgentScopeHandle[];
  } {
    const session = this.sessionManager.get(sessionId);
    if (session === undefined) return { session: undefined, entries: [], handles: [] };
    const entries = this.agentEntriesOf(session);
    return { session, entries, handles: entries.map((entry) => entry.handle) };
  }

  private agentEntriesOf(session: ISessionScopeHandle): AgentEntry[] {
    const agents = session.accessor.get(IAgentLifecycleService);
    const entries: AgentEntry[] = [];
    for (const entry of agents.list()) {
      const handle = agents.handleOf(entry.agentId);
      if (handle !== undefined) entries.push({ agentId: entry.agentId, handle });
    }
    return entries;
  }

  private agentHandlesOf(session: ISessionScopeHandle): { session: ISessionScopeHandle; handles: IAgentScopeHandle[] } {
    const entries = this.agentEntriesOf(session);
    return { session, handles: entries.map((entry) => entry.handle) };
  }

  private interruptActiveWork(sessionId: string): void {
    for (const { handle } of this.liveContext(sessionId).entries) {
      try {
        tryGet(handle, IAgentFullCompactionService)?.cancel();
      } catch (error) {
        onUnexpectedError(error);
      }
      try {
        tryGet(handle, IAgentLoopService)?.cancel(undefined, undefined, { continue: false });
      } catch (error) {
        onUnexpectedError(error);
      }
    }
  }

  private inspectActiveWork(sessionId: string): {
    readonly activity: SessionTakeoverActivity;
    readonly backgroundTasks: readonly SessionTakeoverBackgroundTask[];
  } {
    const { session, entries } = this.liveContext(sessionId);
    const activeRefs = this.collectActiveBackgroundRefs(entries);
    const backgroundTasks = activeRefs.map((ref) => ({
      taskId: ref.task.taskId,
      toolName: taskToolName(ref.task.kind),
      ...(ref.task.description === undefined ? {} : { description: ref.task.description }),
      ...(ref.task.startedAt === undefined ? {} : { startedAt: ref.task.startedAt }),
    }));
    const pending = session === undefined ? 'none' : session.accessor.get(ISessionActivityView).state().pendingInteraction;
    if (pending !== 'none' || this.hasActiveQuestionTask(entries)) {
      return { activity: 'awaiting_interaction', backgroundTasks };
    }
    for (const entry of entries) {
      const compaction = tryGet(entry.handle, IAgentFullCompactionService);
      if (compaction !== undefined && (compaction.compacting !== null || (compaction.pendingManual ?? null) !== null)) {
        return { activity: 'compacting', backgroundTasks };
      }
    }
    const backgroundAgentIds = new Set<string>();
    for (const ref of activeRefs) {
      if (ref.task.kind === 'agent' && ref.task.agentId !== undefined) backgroundAgentIds.add(ref.task.agentId);
    }
    for (const entry of entries) {
      const loop = tryGet(entry.handle, IAgentLoopService);
      if (loop?.loop.state.status !== 'running') continue;
      if (entry.agentId === MAIN_AGENT_ID || !backgroundAgentIds.has(entry.agentId)) {
        return { activity: 'busy', backgroundTasks };
      }
    }
    return { activity: 'idle', backgroundTasks };
  }

  private hasActiveQuestionTask(entries: readonly AgentEntry[]): boolean {
    const handles = entries.map((entry) => entry.handle);
    return collectDetachedTaskRefs(handles)
      .filter((ref) => ref.task.kind === 'question')
      .some((ref) => this.isBackgroundTaskActive(entries, ref));
  }

  private collectActiveBackgroundRefs(entries: readonly AgentEntry[]): DetachedTaskRef[] {
    const handles = entries.map((entry) => entry.handle);
    const candidates = collectDetachedTaskRefs(handles, { excludeKinds: ['question'] });
    return candidates.filter((ref) => this.isBackgroundTaskActive(entries, ref));
  }

  private isBackgroundTaskActive(entries: readonly AgentEntry[], ref: DetachedTaskRef): boolean {
    if (ref.task.kind === 'process') {
      const pid = ref.task.pid;
      if (typeof pid === 'number' && pid > 0) return processGroupAlive(pid);
    }
    for (const entry of entries) {
      const handler = tryGet(entry.handle, IAgentToolExecutorService)?.handler(ref.task.taskId);
      if (handler === undefined) continue;
      const status = handler.snapshot().status;
      return status === 'running' || status === 'stopping';
    }
    return ref.task.status === 'running';
  }

  private requesterStillWaiting(sessionId: string, req: TakeoverRequestFile): boolean {
    if (Date.now() - req.requestedAt > REPLY_TIMEOUT_MS) return false;
    const current = parseRequestFile(readJsonFile(this.requestFilePath(sessionId, req.requestId)));
    if (current === undefined) return false;
    return current.instanceId === req.instanceId && current.holderToken === req.holderToken;
  }

  private async stopBackgroundTasksUntilGone(refs: readonly DetachedTaskRef[]): Promise<void> {
    const processRefs = refs.filter((ref) => ref.task.kind === 'process');
    requestDetachedTaskStop(refs, 'session takeover', (error) => onUnexpectedError(error));
    if (processRefs.length === 0) return;
    const startedAt = Date.now();
    const deadline = startedAt + BACKGROUND_STOP_BUDGET_MS;
    const firstKillAt = new Map<number, number>();
    const lastKillAt = new Map<number, number>();
    const signalIssues: string[] = [];
    this.log.debug('session takeover stopping background process tasks', {
      processTaskCount: processRefs.length,
    });
    while (Date.now() < deadline) {
      const now = Date.now();
      const { pids, fallbackActive } = this.activeProcessSnapshot(processRefs, firstKillAt, now);
      if (pids.size === 0 && !fallbackActive) {
        this.log.debug('session takeover background process tasks exited', { elapsedMs: Date.now() - startedAt });
        return;
      }
      if (now - startedAt >= PROCESS_SIGTERM_GRACE_MS) {
        const remainingMs = deadline - now;
        if (remainingMs <= 0) break;
        for (const pid of pids) {
          if (now - (lastKillAt.get(pid) ?? 0) < SIGKILL_RETRY_INTERVAL_MS) continue;
          lastKillAt.set(pid, now);
          const issue = signalProcessGroup(pid, 'SIGKILL', remainingMs);
          if (issue === undefined) {
            if (!firstKillAt.has(pid)) firstKillAt.set(pid, Date.now());
          } else {
            signalIssues.push(`pid=${String(pid)}: ${issue}`);
            this.log.warn('session takeover SIGKILL issue', { pid, issue });
          }
        }
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await delay(Math.min(PROC_POLL_INTERVAL_MS, remainingMs));
    }
    const remaining = this.activeProcessSnapshot(processRefs, firstKillAt, Date.now());
    if (remaining.pids.size > 0 || remaining.fallbackActive) {
      this.log.warn('session takeover background process stop budget exhausted', {
        alivePids: [...remaining.pids],
        fallbackActive: remaining.fallbackActive,
        signalIssues,
      });
    }
  }

  private activeProcessSnapshot(
    processRefs: readonly DetachedTaskRef[],
    firstKillAt: ReadonlyMap<number, number>,
    now: number,
  ): { pids: Set<number>; fallbackActive: boolean } {
    const pids = new Set<number>();
    let fallbackActive = false;
    for (const ref of processRefs) {
      const pid = ref.task.kind === 'process' ? ref.task.pid : undefined;
      if (typeof pid === 'number' && pid > 0) {
        if (!processGroupAlive(pid)) continue;
        if (process.platform !== 'win32') {
          const killedAt = firstKillAt.get(pid);
          if (killedAt !== undefined && now - killedAt >= POST_SIGKILL_REAP_GRACE_MS && !pidAlive(pid)) {
            continue;
          }
        }
        pids.add(pid);
        continue;
      }
      const current = ref.service.getTask(ref.task.taskId);
      if (current !== undefined && current.status === 'running') fallbackActive = true;
    }
    return { pids, fallbackActive };
  }

  private async waitForQuiescence(sessionId: string, timeoutMs: number): Promise<boolean> {
    const session = this.sessionManager.get(sessionId);
    if (session === undefined) return true;
    const gate = session.accessor.get(ISessionRunGate);
    const deadline = Date.now() + timeoutMs;
    while (gate.inFlightCount() > 0 && Date.now() < deadline) {
      await delay(QUIESCE_POLL_INTERVAL_MS);
    }
    return gate.inFlightCount() === 0;
  }

  private async flushSessionWrites(handles: readonly IAgentScopeHandle[]): Promise<boolean> {
    try {
      const wires = handles
        .map((handle) => tryGet(handle, IWireService))
        .filter((wire): wire is IWireService => wire !== undefined);
      await Promise.all([...wires.map((wire) => wire.flush()), this.appendLogStore.flush(), drainSessionMetadataWrites()]);
      for (const wire of wires) {
        if (wire.readOnly === true || wire.externallyModified()) return false;
      }
      return true;
    } catch (error) {
      onUnexpectedError(error);
      return false;
    }
  }

  private async flushRemainingLogWrites(): Promise<boolean> {
    try {
      await this.appendLogStore.flush();
      return true;
    } catch {
      return false;
    }
  }

  private writeAcceptedReply(sessionId: string, requestId: string): void {
    const reply: TakeoverReplyFile = {
      requestId,
      holderPid: process.pid,
      status: 'accepted',
      repliedAt: Date.now(),
    };
    writeJsonAtomic(this.replyFilePath(sessionId, requestId), reply);
  }

  private publishAccessChanged(sessionId: string, workspaceId: string, holder: PublicSessionLockHolder): void {
    try {
      this.eventService.publish(
        new SessionAccessChanged({
          payload: {
            sessionId,
            workspaceId,
            writable: false,
            reason: 'takeover',
            holder,
          },
        }),
      );
    } catch (error) {
      onUnexpectedError(error);
    }
  }

  private sessionWorkspaceId(session: ISessionScopeHandle | undefined): string {
    if (session === undefined) return '';
    try {
      return session.accessor.get(ISessionContext).workspaceId;
    } catch {
      return '';
    }
  }

  private unlinkFileIfRequestId(filePath: string, requestId: string, instanceId: string): void {
    const current = parseRequestFile(readJsonFile(filePath));
    if (current === undefined || current.requestId !== requestId || current.instanceId !== instanceId) return;
    unlinkIfExists(filePath);
  }

  private removeHandoffIfRequestId(lockPath: string, requestId: string): void {
    const filePath = `${lockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`;
    const raw = readJsonFile(filePath) as { requestId?: unknown } | undefined;
    if (raw?.requestId !== requestId) return;
    unlinkIfExists(filePath);
  }

  private ensureLockDir(): void {
    fs.mkdirSync(this.lockDir, { recursive: true, mode: 0o700 });
  }

  private lockPath(sessionId: string): string {
    return join(this.lockDir, `${sessionId}.lock`);
  }

  private requestFilePath(sessionId: string, requestId: string): string {
    return join(this.lockDir, `${sessionId}.takeover.req.${requestId}.json`);
  }

  private replyFilePath(sessionId: string, requestId: string): string {
    return join(this.lockDir, `${sessionId}.takeover.reply.${requestId}.json`);
  }
}
