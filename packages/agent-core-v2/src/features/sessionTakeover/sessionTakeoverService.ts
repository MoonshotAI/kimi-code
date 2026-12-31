import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

import { join } from 'pathe';

import type { Fiber, ServiceFunctionRecipe } from '#/_base/di/fiber';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { DisposableStore } from '#/_base/di/lifecycle';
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
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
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

interface OwnPendingRequest {
  readonly sessionId: string;
  readonly controller: AbortController;
}

function lockPath(lockDir: string, sessionId: string): string {
  return join(lockDir, `${sessionId}.lock`);
}

function requestFilePath(lockDir: string, sessionId: string, requestId: string): string {
  return join(lockDir, `${sessionId}.takeover.req.${requestId}.json`);
}

function replyFilePath(lockDir: string, sessionId: string, requestId: string): string {
  return join(lockDir, `${sessionId}.takeover.reply.${requestId}.json`);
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

function readReply(replyPath: string, requestId: string): TakeoverReplyFile | undefined {
  const raw = readJsonFile(replyPath) as Partial<TakeoverReplyFile> | undefined;
  if (raw === undefined || raw.requestId !== requestId) return undefined;
  if (raw.status !== 'accepted' && raw.status !== 'declined' && raw.status !== 'inspected') return undefined;
  return raw as TakeoverReplyFile;
}

function removeHandoffIfRequestId(sessionLockPath: string, requestId: string): void {
  const filePath = `${sessionLockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`;
  const raw = readJsonFile(filePath) as { requestId?: unknown } | undefined;
  if (raw?.requestId !== requestId) return;
  unlinkIfExists(filePath);
}

function unlinkFileIfRequestId(filePath: string, requestId: string, instanceId: string): void {
  const current = parseRequestFile(readJsonFile(filePath));
  if (current === undefined || current.requestId !== requestId || current.instanceId !== instanceId) return;
  unlinkIfExists(filePath);
}

function isOccupiedError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === ErrorCodes.SESSION_OCCUPIED;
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

function agentEntriesOf(session: ISessionScopeHandle): AgentEntry[] {
  const agents = session.accessor.get(IAgentLifecycleService);
  const entries: AgentEntry[] = [];
  for (const entry of agents.list()) {
    const handle = agents.handleOf(entry.agentId);
    if (handle !== undefined) entries.push({ agentId: entry.agentId, handle });
  }
  return entries;
}

function isBackgroundTaskActive(entries: readonly AgentEntry[], ref: DetachedTaskRef): boolean {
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

function collectActiveBackgroundRefs(entries: readonly AgentEntry[]): DetachedTaskRef[] {
  const handles = entries.map((entry) => entry.handle);
  const candidates = collectDetachedTaskRefs(handles, { excludeKinds: ['question'] });
  return candidates.filter((ref) => isBackgroundTaskActive(entries, ref));
}

function hasActiveQuestionTask(entries: readonly AgentEntry[]): boolean {
  const handles = entries.map((entry) => entry.handle);
  return collectDetachedTaskRefs(handles)
    .filter((ref) => ref.task.kind === 'question')
    .some((ref) => isBackgroundTaskActive(entries, ref));
}

function inspectActiveWork(
  session: ISessionScopeHandle | undefined,
  entries: readonly AgentEntry[],
): {
  readonly activity: SessionTakeoverActivity;
  readonly backgroundTasks: readonly SessionTakeoverBackgroundTask[];
} {
  const activeRefs = collectActiveBackgroundRefs(entries);
  const backgroundTasks = activeRefs.map((ref) => ({
    taskId: ref.task.taskId,
    toolName: taskToolName(ref.task.kind),
    ...(ref.task.description === undefined ? {} : { description: ref.task.description }),
    ...(ref.task.startedAt === undefined ? {} : { startedAt: ref.task.startedAt }),
  }));
  const pending = session === undefined ? 'none' : session.accessor.get(ISessionActivityView).state().pendingInteraction;
  if (pending !== 'none' || hasActiveQuestionTask(entries)) {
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

function interruptActiveWork(entries: readonly AgentEntry[]): void {
  for (const { handle } of entries) {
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

function activeProcessSnapshot(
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

async function stopBackgroundTasksUntilGone(log: ILogService, refs: readonly DetachedTaskRef[]): Promise<void> {
  const processRefs = refs.filter((ref) => ref.task.kind === 'process');
  requestDetachedTaskStop(refs, 'session takeover', (error) => onUnexpectedError(error));
  if (processRefs.length === 0) return;
  const startedAt = Date.now();
  const deadline = startedAt + BACKGROUND_STOP_BUDGET_MS;
  const firstKillAt = new Map<number, number>();
  const lastKillAt = new Map<number, number>();
  const signalIssues: string[] = [];
  log.debug('session takeover stopping background process tasks', {
    processTaskCount: processRefs.length,
  });
  while (Date.now() < deadline) {
    const now = Date.now();
    const { pids, fallbackActive } = activeProcessSnapshot(processRefs, firstKillAt, now);
    if (pids.size === 0 && !fallbackActive) {
      log.debug('session takeover background process tasks exited', { elapsedMs: Date.now() - startedAt });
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
          log.warn('session takeover SIGKILL issue', { pid, issue });
        }
      }
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await delay(Math.min(PROC_POLL_INTERVAL_MS, remainingMs));
  }
  const remaining = activeProcessSnapshot(processRefs, firstKillAt, Date.now());
  if (remaining.pids.size > 0 || remaining.fallbackActive) {
    log.warn('session takeover background process stop budget exhausted', {
      alivePids: [...remaining.pids],
      fallbackActive: remaining.fallbackActive,
      signalIssues,
    });
  }
}

async function flushSessionWrites(appendLogStore: IAppendLogStore, handles: readonly IAgentScopeHandle[]): Promise<boolean> {
  try {
    const wires = handles
      .map((handle) => tryGet(handle, IWireService))
      .filter((wire): wire is IWireService => wire !== undefined);
    await Promise.all([...wires.map((wire) => wire.flush()), appendLogStore.flush(), drainSessionMetadataWrites()]);
    for (const wire of wires) {
      if (wire.readOnly === true || wire.externallyModified()) return false;
    }
    return true;
  } catch (error) {
    onUnexpectedError(error);
    return false;
  }
}

function sessionWorkspaceId(session: ISessionScopeHandle | undefined): string {
  if (session === undefined) return '';
  try {
    return session.accessor.get(ISessionContext).workspaceId;
  } catch {
    return '';
  }
}

function publishAccessChanged(
  eventService: IEventService,
  sessionId: string,
  workspaceId: string,
  state: {
    readonly writable: boolean;
    readonly reason: 'takeover' | 'released' | 'acquired';
    readonly holder?: PublicSessionLockHolder;
  },
): void {
  try {
    eventService.publish(
      new SessionAccessChanged({
        payload: {
          sessionId,
          workspaceId,
          writable: state.writable,
          reason: state.reason,
          ...(state.holder === undefined ? {} : { holder: toPublicSessionLockHolder(state.holder) }),
        },
      }),
    );
  } catch (error) {
    onUnexpectedError(error);
  }
}

function clientDisplayNameOf(bootstrap: IBootstrapService, clientIdentity: string): string | undefined {
  if (clientIdentity === 'kimi_code_cli' && bootstrap.clientIdentity.userAgentSuffix === 'web') {
    return 'Kimi Code Web';
  }
  return CLIENT_DISPLAY_NAMES[clientIdentity];
}

export const sessionTakeoverService = Object.assign(
  (fiber: Fiber): ISessionTakeoverService => {
    const bootstrap = fiber.get(IBootstrapService);
    const locks = fiber.get(ISessionLockService);
    const admission = fiber.get(ISessionAdmission);
    const sessionManager = fiber.get(ISessionManager);
    const appendLogStore = fiber.get(IAppendLogStore);
    const eventService = fiber.get(IEventService);
    const sessionIndex = fiber.get(ISessionIndex);
    const log = fiber.get(ILogService);

    const disposables = new DisposableStore();
    const instanceId = randomUUID();
    const lockDir = join(bootstrap.homeDir, 'locks', 'sessions');
    const hostname = os.hostname();
    const clientIdentity = bootstrap.clientIdentity.platform || bootstrap.clientIdentity.productName;
    const clientDisplayName = clientDisplayNameOf(bootstrap, clientIdentity);
    const watchedSessions = new Set<string>();
    const handledRequests = new Map<string, number>();
    const inFlightHolderSessions = new Set<string>();
    const ownRequests = new Map<string, OwnPendingRequest>();
    const accessEventSeq = new Map<string, number>();
    const takeoverInFlight = new Map<string, number>();
    const handedOffSessions = new Set<string>();
    let timer: ReturnType<typeof setInterval> | undefined;
    let sweeping = false;

    disposables.add(locks.onDidHold((event) => watchSession(event.sessionId)));
    disposables.add(
      locks.onDidChange((event) => {
        const seq = (accessEventSeq.get(event.sessionId) ?? 0) + 1;
        accessEventSeq.set(event.sessionId, seq);
        void resolveWorkspaceId(event.sessionId).then((workspaceId) => {
          if (accessEventSeq.get(event.sessionId) !== seq || takeoverInFlight.has(event.sessionId)) return;
          const current = sessionAccess(event.sessionId);
          if (current.writable !== event.writable) return;
          const reason = !current.writable ? 'acquired' : locks.held(event.sessionId) ? 'acquired' : 'released';
          publishAccessChanged(eventService, event.sessionId, workspaceId, {
            writable: current.writable,
            reason,
            ...(current.holder === undefined ? {} : { holder: current.holder }),
          });
        });
      }),
    );
    fiber.effect(() => () => {
      stopTimer();
      for (const pending of ownRequests.values()) pending.controller.abort();
      ownRequests.clear();
      disposables.dispose();
    });

    function ensureLockDir(): void {
      fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    }

    function liveContext(sessionId: string): {
      session: ISessionScopeHandle | undefined;
      entries: readonly AgentEntry[];
      handles: readonly IAgentScopeHandle[];
    } {
      const session = sessionManager.get(sessionId);
      if (session === undefined) return { session: undefined, entries: [], handles: [] };
      const entries = agentEntriesOf(session);
      return { session, entries, handles: entries.map((entry) => entry.handle) };
    }

    async function resolveWorkspaceId(sessionId: string): Promise<string> {
      const live = sessionManager.get(sessionId);
      if (live !== undefined) return sessionWorkspaceId(live);
      try {
        return (await sessionIndex.get(sessionId))?.projectId ?? '';
      } catch {
        return '';
      }
    }

    function isLocalSessionStale(sessionId: string): boolean {
      const session = sessionManager.get(sessionId);
      if (session === undefined) return false;
      return agentEntriesOf(session).some((entry) => {
        const wire = tryGet(entry.handle, IWireService);
        return wire !== undefined && (wire.readOnly === true || wire.externallyModified());
      });
    }

    function isLocallyWritable(sessionId: string): boolean {
      if (!locks.held(sessionId)) return false;
      return !isLocalSessionStale(sessionId);
    }

    async function closeStaleLocalSession(sessionId: string): Promise<void> {
      if (!isLocalSessionStale(sessionId)) return;
      await sessionManager
        .withLifecycleSerialization(sessionId, async (unguarded) => {
          if (isLocalSessionStale(sessionId)) await unguarded.closeForHandoff();
        })
        .catch((error: unknown) => {
          log.warn('failed to close stale local session before takeover', {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }

    async function materializeWritableSession(sessionId: string): Promise<ISessionScopeHandle> {
      return sessionManager.withLifecycleSerialization(sessionId, async (unguarded) => {
        if (isLocalSessionStale(sessionId)) await unguarded.closeForHandoff();
        const handle = await unguarded.resume();
        if (handle === undefined) {
          throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
        }
        locks.hold(sessionId);
        handedOffSessions.delete(sessionId);
        return handle;
      });
    }

    function tryDirectLease(sessionId: string): boolean {
      try {
        const probe = locks.lease(sessionId);
        locks.hold(sessionId);
        probe.release();
        return locks.held(sessionId);
      } catch (error) {
        if (isOccupiedError(error)) return false;
        throw error;
      }
    }

    function sessionAccess(sessionId: string): SessionAccessState {
      if (locks.held(sessionId)) return { writable: true };
      const holder = toPublicSessionLockHolder(locks.peekHolder(sessionId));
      if (holder !== undefined) return { writable: false, holder };
      return { writable: true };
    }

    async function takeover(sessionId: string, options?: SessionTakeoverOptions): Promise<SessionTakeoverResult> {
      const mode = options?.mode ?? 'graceful';
      if (mode === 'cancel') {
        cancelOwnRequests(sessionId, options?.requestId);
        return { status: 'cancelled', sessionId };
      }

      const summary = await sessionManager.status(sessionId);
      if (summary === undefined) {
        throw new Error2(ErrorCodes.SESSION_NOT_FOUND, `session ${sessionId} does not exist`);
      }

      if (mode === 'inspect') {
        return inspectHolderWork(sessionId, options);
      }

      if (isLocallyWritable(sessionId) && sessionManager.get(sessionId) !== undefined) {
        return { status: 'already_writable', sessionId };
      }

      takeoverInFlight.set(sessionId, (takeoverInFlight.get(sessionId) ?? 0) + 1);
      try {
        let result: SessionTakeoverResult;
        if (isLocallyWritable(sessionId)) {
          result = { status: 'already_writable', sessionId };
        } else {
          await closeStaleLocalSession(sessionId);
          if (tryDirectLease(sessionId)) {
            result = { status: 'accepted', sessionId };
          } else {
            result = await negotiate(sessionId, mode, locks.peekHolder(sessionId)?.token ?? '', options);
          }
        }
        if (result.status !== 'accepted' && result.status !== 'already_writable') return result;

        const handle = await materializeWritableSession(sessionId);
        accessEventSeq.set(sessionId, (accessEventSeq.get(sessionId) ?? 0) + 1);
        publishAccessChanged(eventService, sessionId, sessionWorkspaceId(handle), {
          writable: true,
          reason: 'acquired',
        });
        return result;
      } catch (error) {
        locks.release(sessionId);
        throw error;
      } finally {
        const remaining = (takeoverInFlight.get(sessionId) ?? 1) - 1;
        if (remaining <= 0) takeoverInFlight.delete(sessionId);
        else takeoverInFlight.set(sessionId, remaining);
      }
    }

    async function inspectHolderWork(sessionId: string, options?: SessionTakeoverOptions): Promise<SessionTakeoverResult> {
      const empty = (available: boolean): SessionTakeoverResult => ({
        status: 'inspected',
        sessionId,
        available,
        activity: 'idle',
        backgroundTasks: [],
      });
      if (isLocallyWritable(sessionId)) return empty(true);
      const holder = locks.peekHolder(sessionId);
      if (holder === undefined) return empty(true);

      const requestId = options?.requestId ?? randomUUID();
      const reqPath = requestFilePath(lockDir, sessionId, requestId);
      const replyPath = replyFilePath(lockDir, sessionId, requestId);
      const liveness = currentProcessLiveness();
      const request: TakeoverRequestFile = {
        requestId,
        instanceId,
        holderToken: holder.token,
        pid: process.pid,
        startedAt: Date.now(),
        ...(liveness === undefined ? {} : { liveness }),
        hostname,
        owner: clientIdentity,
        ...(clientDisplayName === undefined ? {} : { clientDisplayName }),
        mode: 'inspect',
        requestedAt: Date.now(),
      };

      try {
        ensureLockDir();
        writeJsonAtomic(reqPath, request);
        const deadline = Date.now() + INSPECT_TIMEOUT_MS;
        while (Date.now() < deadline && !options?.signal?.aborted) {
          const reply = readReply(replyPath, requestId);
          if (reply?.status === 'inspected') {
            return {
              status: 'inspected',
              sessionId,
              available: true,
              activity: parseActivity(reply.activity),
              backgroundTasks: reply.backgroundTasks ?? [],
            };
          }
          if (locks.peekHolder(sessionId) === undefined) return empty(true);
          await delay(Math.min(INSPECT_POLL_INTERVAL_MS, Math.max(1, deadline - Date.now())), options?.signal);
        }
        return empty(false);
      } catch (error) {
        if (isOccupiedError(error)) return empty(true);
        onUnexpectedError(error);
        return empty(false);
      } finally {
        unlinkIfExists(reqPath);
        unlinkIfExists(replyPath);
      }
    }

    async function negotiate(
      sessionId: string,
      mode: 'graceful' | 'kill_background',
      holderToken: string,
      options?: SessionTakeoverOptions,
    ): Promise<SessionTakeoverResult> {
      const requestId = options?.requestId ?? randomUUID();
      const externalSignal = options?.signal;
      const controller = new AbortController();
      const forwardAbort = () => controller.abort();
      if (externalSignal !== undefined) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener('abort', forwardAbort, { once: true });
      }

      ownRequests.set(requestId, { sessionId, controller });
      const reqPath = requestFilePath(lockDir, sessionId, requestId);
      const replyPath = replyFilePath(lockDir, sessionId, requestId);
      const startedAt = Date.now();
      const liveness = currentProcessLiveness();
      const request: TakeoverRequestFile = {
        requestId,
        instanceId,
        holderToken,
        pid: process.pid,
        startedAt,
        ...(liveness === undefined ? {} : { liveness }),
        hostname,
        owner: clientIdentity,
        ...(clientDisplayName === undefined ? {} : { clientDisplayName }),
        mode,
        requestedAt: Date.now(),
      };
      let requestHolderToken = holderToken;

      try {
        ensureLockDir();
        writeJsonAtomic(reqPath, request);
        const deadline = startedAt + REPLY_TIMEOUT_MS;

        while (Date.now() < deadline) {
          if (controller.signal.aborted) return { status: 'cancelled', sessionId };
          const currentLock = locks.peekHolder(sessionId);
          if (currentLock !== undefined && currentLock.token !== requestHolderToken) {
            if (locks.held(sessionId)) return { status: 'accepted', sessionId };
            requestHolderToken = currentLock.token;
            try {
              writeJsonAtomic(reqPath, { ...request, holderToken: requestHolderToken });
            } catch (error) {
              log.warn('failed to retarget takeover request to new lock holder', {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          const reply = readReply(replyPath, requestId);
          if (reply !== undefined) {
            if (reply.status === 'accepted') {
              return await claimAcceptedHandoff(sessionId, requestId, controller.signal);
            }
            if (await tryFallbackClaim(sessionId, controller.signal)) {
              removeHandoffIfRequestId(lockPath(lockDir, sessionId), requestId);
              return { status: 'accepted', sessionId };
            }
            return {
              status: 'declined',
              sessionId,
              reason: parseDeclineReason(reply.reason),
              ...(reply.backgroundTasks === undefined ? {} : { backgroundTasks: reply.backgroundTasks }),
            };
          }
          if (currentLock === undefined && tryDirectLease(sessionId)) {
            removeHandoffIfRequestId(lockPath(lockDir, sessionId), requestId);
            return { status: 'accepted', sessionId };
          }
          const remaining = deadline - Date.now();
          await delay(Math.min(REPLY_POLL_INTERVAL_MS, Math.max(1, remaining)), controller.signal);
        }
        if (controller.signal.aborted) return { status: 'cancelled', sessionId };
        if (claimOnTimeReply(sessionId, request, replyPath, deadline)) return { status: 'accepted', sessionId };
        if (await tryFallbackClaim(sessionId, controller.signal)) {
          removeHandoffIfRequestId(lockPath(lockDir, sessionId), requestId);
          return { status: 'accepted', sessionId };
        }
        return { status: 'timeout', sessionId };
      } finally {
        externalSignal?.removeEventListener('abort', forwardAbort);
        ownRequests.delete(requestId);
        unlinkIfExists(reqPath);
        unlinkIfExists(replyPath);
      }
    }

    function claimOnTimeReply(sessionId: string, request: TakeoverRequestFile, replyPath: string, deadline: number): boolean {
      const reply = readReply(replyPath, request.requestId);
      if (reply?.status !== 'accepted' || !Number.isSafeInteger(reply.repliedAt) || reply.repliedAt < request.requestedAt || reply.repliedAt > deadline) {
        return false;
      }
      const sessionLockPath = lockPath(lockDir, sessionId);
      const handoff = readJsonFile(`${sessionLockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`) as Partial<SessionLockHandoff> | undefined;
      if (
        handoff?.requestId !== request.requestId ||
        handoff.targetPid !== request.pid ||
        handoff.targetStartedAt !== request.startedAt ||
        handoff.hostname !== request.hostname ||
        typeof handoff.expiresAt !== 'number' ||
        handoff.expiresAt <= Date.now()
      ) return false;

      try {
        locks.hold(sessionId, { required: true });
      } catch (error) {
        if (!isOccupiedError(error)) log.warn('could not claim the handoff at the deadline', { sessionId, error: String(error) });
        return false;
      }
      removeHandoffIfRequestId(sessionLockPath, request.requestId);
      return true;
    }

    async function claimAcceptedHandoff(sessionId: string, requestId: string, signal: AbortSignal): Promise<SessionTakeoverResult> {
      const sessionLockPath = lockPath(lockDir, sessionId);
      let deadline = Date.now() + HANDOFF_TTL_MS;
      const handoffRaw = readJsonFile(`${sessionLockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`) as Partial<SessionLockHandoff> | undefined;
      if (handoffRaw !== undefined && typeof handoffRaw.expiresAt === 'number') {
        deadline = Math.min(deadline, handoffRaw.expiresAt);
      }

      while (Date.now() < deadline && !signal.aborted) {
        if (tryDirectLease(sessionId)) {
          removeHandoffIfRequestId(sessionLockPath, requestId);
          return { status: 'accepted', sessionId };
        }
        await delay(HANDOFF_RETRY_INTERVAL_MS, signal);
      }
      if (signal.aborted) return { status: 'cancelled', sessionId };
      if (await tryFallbackClaim(sessionId, signal)) {
        removeHandoffIfRequestId(sessionLockPath, requestId);
        return { status: 'accepted', sessionId };
      }
      throw sessionOccupiedError(sessionId, locks.peekHolder(sessionId));
    }

    async function tryFallbackClaim(sessionId: string, signal: AbortSignal): Promise<boolean> {
      const deadline = Date.now() + FALLBACK_CLAIM_TIMEOUT_MS;
      while (!signal.aborted) {
        if (isLocallyWritable(sessionId)) return true;
        await closeStaleLocalSession(sessionId);
        if (tryDirectLease(sessionId)) return true;
        const holder = locks.peekHolder(sessionId);
        if (holder === undefined) {
          if (tryDirectLease(sessionId)) return true;
          return false;
        }
        if (holder.hostname !== '' && holder.hostname !== hostname) return false;
        log.warn('session takeover falling back to forced local lock claim', {
          sessionId,
          holderPid: holder.pid,
        });
        if (locks.forceClaimLocal(sessionId)) return true;
        if (Date.now() >= deadline) return false;
        await delay(HANDOFF_RETRY_INTERVAL_MS, signal);
      }
      return false;
    }

    function handleInspectRequest(sessionId: string, req: TakeoverRequestFile): void {
      if (!locks.held(sessionId)) return;
      const { session, entries } = liveContext(sessionId);
      const { activity, backgroundTasks } = inspectActiveWork(session, entries);
      try {
        const reply: TakeoverReplyFile = {
          requestId: req.requestId,
          holderPid: process.pid,
          status: 'inspected',
          activity,
          backgroundTasks,
          repliedAt: Date.now(),
        };
        writeJsonAtomic(replyFilePath(lockDir, sessionId, req.requestId), reply);
      } catch (error) {
        onUnexpectedError(error);
      }
    }

    function cancelOwnRequests(sessionId: string, requestId?: string): void {
      for (const [id, pending] of ownRequests) {
        if (pending.sessionId !== sessionId) continue;
        if (requestId !== undefined && id !== requestId) continue;
        pending.controller.abort();
        unlinkIfExists(requestFilePath(lockDir, sessionId, id));
        unlinkIfExists(replyFilePath(lockDir, sessionId, id));
      }
    }

    function watchSession(sessionId: string): void {
      if (!locks.held(sessionId)) return;
      watchedSessions.add(sessionId);
      if (timer === undefined) {
        timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
        timer.unref();
      }
    }

    function stopTimer(): void {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
    }

    async function sweep(): Promise<void> {
      if (sweeping) return;
      sweeping = true;
      try {
        const now = Date.now();
        for (const [key, expiresAt] of handledRequests) {
          if (expiresAt <= now) handledRequests.delete(key);
        }
        for (const sessionId of watchedSessions) {
          if (!locks.held(sessionId)) {
            watchedSessions.delete(sessionId);
            continue;
          }
          await sweepSession(sessionId, now);
        }
        if (watchedSessions.size === 0) stopTimer();
      } catch (error) {
        onUnexpectedError(error);
      } finally {
        sweeping = false;
      }
    }

    async function sweepSession(sessionId: string, now: number): Promise<void> {
      if (!locks.held(sessionId) || inFlightHolderSessions.has(sessionId)) return;
      const prefix = `${sessionId}.takeover.req.`;
      let names: string[] = [];
      try {
        names = fs.readdirSync(lockDir);
      } catch {
        return;
      }
      for (const name of names) {
        if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
        const filePath = join(lockDir, name);
        const req = parseRequestFile(readJsonFile(filePath));
        if (req === undefined) continue;
        if (req.instanceId === instanceId) continue;
        const currentToken = locks.peekHolder(sessionId)?.token;
        if (req.holderToken !== '' && req.holderToken !== currentToken) {
          unlinkFileIfRequestId(filePath, req.requestId, req.instanceId);
          continue;
        }
        const dedupKey = `${sessionId}:${req.requestId}`;
        if (handledRequests.has(dedupKey)) continue;
        const expired = now - req.requestedAt > REQUEST_TTL_MS || now - req.requestedAt < -5_000;
        const alive = processStampAlive(
          {
            pid: req.pid,
            startedAt: req.startedAt,
            ...(req.liveness === undefined ? {} : { liveness: req.liveness }),
            hostname: req.hostname,
          },
          hostname,
        );
        if (expired || !alive) {
          handledRequests.set(dedupKey, now + DEDUP_TTL_MS);
          unlinkFileIfRequestId(filePath, req.requestId, req.instanceId);
          continue;
        }
        if (req.mode === 'inspect') {
          if (!inFlightHolderSessions.has(sessionId)) {
            handledRequests.set(dedupKey, now + DEDUP_TTL_MS);
            handleInspectRequest(sessionId, req);
          }
          continue;
        }
        if (inFlightHolderSessions.has(sessionId) || !locks.held(sessionId)) return;
        handledRequests.set(dedupKey, now + DEDUP_TTL_MS);
        await handleHolderRequest(sessionId, req);
      }
    }

    function requesterStillWaiting(sessionId: string, req: TakeoverRequestFile): boolean {
      if (Date.now() - req.requestedAt > REPLY_TIMEOUT_MS) return false;
      const current = parseRequestFile(readJsonFile(requestFilePath(lockDir, sessionId, req.requestId)));
      if (current === undefined) return false;
      return current.instanceId === req.instanceId && current.holderToken === req.holderToken;
    }

    async function waitForQuiescence(sessionId: string, timeoutMs: number): Promise<boolean> {
      const session = sessionManager.get(sessionId);
      if (session === undefined) return true;
      const gate = session.accessor.get(ISessionRunGate);
      const deadline = Date.now() + timeoutMs;
      while (gate.inFlightCount() > 0 && Date.now() < deadline) {
        await delay(QUIESCE_POLL_INTERVAL_MS);
      }
      return gate.inFlightCount() === 0;
    }

    async function flushRemainingLogWrites(): Promise<boolean> {
      try {
        await appendLogStore.flush();
        return true;
      } catch {
        return false;
      }
    }

    function writeAcceptedReply(sessionId: string, requestId: string): void {
      const reply: TakeoverReplyFile = {
        requestId,
        holderPid: process.pid,
        status: 'accepted',
        repliedAt: Date.now(),
      };
      writeJsonAtomic(replyFilePath(lockDir, sessionId, requestId), reply);
    }

    async function handleHolderRequest(sessionId: string, req: TakeoverRequestFile): Promise<void> {
      inFlightHolderSessions.add(sessionId);
      let disposeAdmission: (() => void) | undefined;
      let handoffLease: { release(): void } | undefined;
      const gates: LoopGate[] = [];
      const openGates = () => {
        for (const gate of gates.splice(0)) gate.dispose();
      };
      try {
        if (!locks.held(sessionId)) return;
        const initialContext = liveContext(sessionId);
        const workspaceId = sessionWorkspaceId(initialContext.session);

        const admissionHandle = admission.suspend([sessionId], 'session-takeover', { blockLockLease: true });
        disposeAdmission = () => admissionHandle.dispose();
        handoffLease = locks.lease(sessionId);

        const releaseUncommitted = () => {
          openGates();
          handoffLease?.release();
          handoffLease = undefined;
          disposeAdmission?.();
          disposeAdmission = undefined;
        };

        if (!requesterStillWaiting(sessionId, req)) {
          releaseUncommitted();
          return;
        }

        interruptActiveWork(liveContext(sessionId).entries);
        const quiesced = await waitForQuiescence(sessionId, QUIESCE_TIMEOUT_MS);
        if (!quiesced) {
          log.warn('session takeover proceeding before in-flight writes quiesced', { sessionId });
        }

        const preFlushContext = liveContext(sessionId);
        const flushed = await raceFalseOnTimeout(flushSessionWrites(appendLogStore, preFlushContext.handles), FLUSH_TIMEOUT_MS);
        if (!flushed) {
          log.warn('session takeover proceeding after flush failure or timeout', { sessionId });
        }
        if (!locks.held(sessionId)) {
          releaseUncommitted();
          return;
        }
        if (!requesterStillWaiting(sessionId, req)) {
          releaseUncommitted();
          return;
        }

        const stopContext = liveContext(sessionId);
        const stopRefs = collectActiveBackgroundRefs(stopContext.entries);
        if (stopRefs.length > 0) {
          for (const { handle } of stopContext.entries) {
            const gate = tryGet(handle, IAgentLoopService)?.acquireGate();
            if (gate !== undefined) gates.push(gate);
          }
          await stopBackgroundTasksUntilGone(log, stopRefs);
        }

        const handoff: SessionLockHandoff = {
          targetPid: req.pid,
          targetStartedAt: req.startedAt,
          ...(req.liveness === undefined ? {} : { targetLiveness: req.liveness }),
          hostname: req.hostname,
          requestId: req.requestId,
          expiresAt: Date.now() + HANDOFF_TTL_MS,
        };
        const sessionLockPath = lockPath(lockDir, sessionId);
        try {
          writeJsonAtomic(`${sessionLockPath}${SESSION_LOCK_HANDOFF_SUFFIX}`, handoff);
        } catch (error) {
          onUnexpectedError(error);
        }

        const closed = await raceFalseOnTimeout(
          sessionManager
            .withLifecycleSerialization(sessionId, (unguarded) => unguarded.closeForHandoff())
            .then(() => true),
          HANDOFF_CLOSE_TIMEOUT_MS,
        );
        if (!closed) {
          log.warn('session takeover proceeding after local handoff close failed or timed out', { sessionId });
        }

        await raceFalseOnTimeout(flushRemainingLogWrites(), 300);

        const newHolder: PublicSessionLockHolder = {
          pid: req.pid,
          hostname: req.hostname,
          startedAt: Date.now(),
          clientIdentity: req.owner,
          ...(req.clientDisplayName === undefined ? {} : { clientDisplayName: req.clientDisplayName }),
        };
        try {
          writeAcceptedReply(sessionId, req.requestId);
        } catch (error) {
          onUnexpectedError(error);
        }

        handoffLease.release();
        handoffLease = undefined;
        const detached = locks.releaseForHandoff(sessionId, req.pid);
        if (!detached) {
          log.warn('session lock token still present after releaseForHandoff', { sessionId });
        }
        disposeAdmission();
        disposeAdmission = undefined;

        handedOffSessions.add(sessionId);
        publishAccessChanged(eventService, sessionId, workspaceId, {
          writable: false,
          reason: 'takeover',
          holder: newHolder,
        });
      } catch (error) {
        onUnexpectedError(error);
      } finally {
        openGates();
        handoffLease?.release();
        disposeAdmission?.();
        inFlightHolderSessions.delete(sessionId);
      }
    }

    return {
      _serviceBrand: undefined,
      takeover,
      sessionAccess,
      wasTakenOverLocally: (sessionId: string): boolean => handedOffSessions.has(sessionId) && !locks.held(sessionId),
    };
  },
  {
    inject: [
      IBootstrapService,
      ISessionLockService,
      ISessionAdmission,
      ISessionManager,
      IAppendLogStore,
      IEventService,
      ISessionIndex,
      ILogService,
    ],
  },
) as ServiceFunctionRecipe;
