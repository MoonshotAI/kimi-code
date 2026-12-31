import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { fromFunctionRecipe } from '#/_base/di/functionService';
import { InstantiationService } from '#/_base/di/instantiationService';
import { ServiceCollection } from '#/_base/di/serviceCollection';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventService } from '#/app/event/event';
import { ISessionAdmission } from '#/app/sessionAdmission/sessionAdmission';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { SessionAdmissionService } from '#/app/sessionAdmission/sessionAdmissionService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { ISessionTakeoverService } from '#/features/sessionTakeover/sessionTakeover';
import { sessionTakeoverService } from '#/features/sessionTakeover/sessionTakeoverService';
import { IAgentTaskService } from '#/features/task/agent/task';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { SessionAccessChanged } from '#/project/sessionLifecycle/sessionLifecycleEvents';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { IWireService } from '#/wire/wire';

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, execFileSync: vi.fn(original.execFileSync) };
});

const { execFileSync: originalExecFileSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');

const SID = 'session-takeover-test';

function bootstrapStub(homeDir: string, platform: string): IBootstrapService {
  return {
    homeDir,
    clientIdentity: { productName: 'test', version: '0.0.0', platform },
    getEnv: (_name: string): string | undefined => undefined,
  } as IBootstrapService;
}

function logStub(): ILogService {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  } as unknown as ILogService;
}

interface FakeTask {
  taskId: string;
  kind: 'process' | 'agent' | 'question';
  description: string;
  status: string;
  startedAt: number;
  detached?: boolean;
  pid?: number;
  agentId?: string;
}

interface FakeAgentSpec {
  readonly agentId: string;
  readonly loopStatus?: 'idle' | 'running' | 'interrupted';
  readonly tasks?: FakeTask[];
  readonly compacting?: boolean;
}

interface FakeSessionSpec {
  readonly loopStatus?: 'idle' | 'running' | 'interrupted';
  readonly tasks?: FakeTask[];
  readonly extraAgents?: readonly FakeAgentSpec[];
  readonly stopSetsTerminal?: boolean;
  readonly compacting?: boolean;
  readonly pendingInteraction?: 'none' | 'approval' | 'question';
  readonly wireReadOnly?: boolean;
  readonly wireExternallyModified?: boolean;
  readonly wireFlush?: () => Promise<void>;
  readonly runGateInFlight?: number;
  readonly onOrder?: (op: string, lockExists: boolean) => void;
}

function makeTaskService(tasks: FakeTask[], spec: FakeSessionSpec, lockFilePath: string): IAgentTaskService {
  for (const task of tasks) task.detached ??= true;
  return {
    _serviceBrand: undefined,
    list: (activeOnly?: boolean) => tasks.filter((t) => (activeOnly ? t.status === 'running' : true)),
    getTask: (taskId: string) => tasks.find((t) => t.taskId === taskId),
    stop: async (taskId: string) => {
      spec.onOrder?.('stop', existsSync(lockFilePath));
      const task = tasks.find((t) => t.taskId === taskId);
      if (task !== undefined && spec.stopSetsTerminal !== false) task.status = 'killed';
      return task;
    },
    wait: async (taskId: string) => {
      spec.onOrder?.('wait', existsSync(lockFilePath));
      return tasks.find((t) => t.taskId === taskId);
    },
  } as unknown as IAgentTaskService;
}

function makeAgentHandle(
  loopStatus: 'idle' | 'running' | 'interrupted',
  compacting: boolean,
  tasks: FakeTask[],
  spec: FakeSessionSpec,
  lockFilePath: string,
  includeWire: boolean,
): { accessor: { get: (key: unknown) => unknown } } {
  const loop = {
    loop: { state: { status: loopStatus } },
    cancel: () => {
      spec.onOrder?.('loop.cancel', existsSync(lockFilePath));
      return loopStatus === 'running';
    },
    acquireGate: () => {
      spec.onOrder?.('gate', existsSync(lockFilePath));
      return { dispose: () => spec.onOrder?.('ungate', existsSync(lockFilePath)) };
    },
  } as unknown as IAgentLoopService;
  const compaction = {
    compacting: compacting ? {} : null,
    pendingManual: null,
    cancel: () => {
      spec.onOrder?.('compaction.cancel', existsSync(lockFilePath));
      return compacting;
    },
  } as unknown as IAgentFullCompactionService;
  const wire = {
    readOnly: spec.wireReadOnly ?? false,
    externallyModified: () => spec.wireExternallyModified ?? false,
    flush: spec.wireFlush ?? (async () => {}),
  } as unknown as IWireService;
  const taskService = makeTaskService(tasks, spec, lockFilePath);

  return {
    accessor: {
      get: (key: unknown) => {
        if (key === IAgentLoopService) return loop;
        if (key === IAgentFullCompactionService) return compaction;
        if (key === IWireService && includeWire) return wire;
        if (key === IAgentTaskService) return taskService;
        throw new Error('unexpected service request');
      },
    },
  };
}

function makeLiveSession(sessionId: string, spec: FakeSessionSpec, lockFilePath = ''): ISessionScopeHandle {
  const mainEntry = {
    agentId: 'main',
    handle: makeAgentHandle(spec.loopStatus ?? 'idle', spec.compacting ?? false, spec.tasks ?? [], spec, lockFilePath, true),
  };
  const extraEntries = (spec.extraAgents ?? []).map((extra) => ({
    agentId: extra.agentId,
    handle: makeAgentHandle(extra.loopStatus ?? 'idle', extra.compacting ?? false, extra.tasks ?? [], spec, lockFilePath, false),
  }));
  const entries = [mainEntry, ...extraEntries];
  const handles: Record<string, { accessor: { get: (key: unknown) => unknown } }> = {};
  for (const entry of entries) handles[entry.agentId] = entry.handle;

  return {
    id: sessionId,
    accessor: {
      get: (key: unknown) => {
        if (key === ISessionContext) return { sessionId, workspaceId: 'ws-1' };
        if (key === ISessionActivityView) {
          return {
            state: () => ({
              busy: spec.loopStatus === 'running',
              mainTurnActive: spec.loopStatus === 'running',
              pendingInteraction: spec.pendingInteraction ?? 'none',
            }),
          };
        }
        if (key === IAgentLifecycleService) {
          return {
            list: () => entries.map((entry) => ({ agentId: entry.agentId })),
            handleOf: (agentId: string) => handles[agentId],
          };
        }
        if (key === ISessionRunGate) {
          return { inFlightCount: () => spec.runGateInFlight ?? 0 };
        }
        throw new Error('unexpected session service request');
      },
    },
  } as unknown as ISessionScopeHandle;
}

interface InstanceRig {
  readonly locks: SessionLockService;
  readonly admission: SessionAdmissionService;
  readonly sessions: Map<string, ISessionScopeHandle>;
  readonly closed: string[];
  readonly published: SessionAccessChanged[];
  readonly service: ISessionTakeoverService;
  readonly sessionManager: ISessionManager;
  readonly container: InstantiationService;
}

describe('SessionTakeoverService', () => {
  const disposables: { dispose(): void }[] = [];
  const homeDirs: string[] = [];

  function createInstance(
    homeDir: string,
    platform: string,
    sessions: Map<string, ISessionScopeHandle>,
    onClose?: (id: string) => void,
    options?: { readonly onResume?: (id: string) => void; readonly failResume?: boolean },
  ): InstanceRig {
    const bootstrap = bootstrapStub(homeDir, platform);
    const locks = new SessionLockService(bootstrap, logStub());
    const admission = new SessionAdmissionService();
    const published: SessionAccessChanged[] = [];
    const closed: string[] = [];
    const appendLogStore = {
      flush: async () => {
        return undefined;
      },
    } as unknown as IAppendLogStore;
    const eventService = {
      publish: (event: unknown) => {
        if (event instanceof SessionAccessChanged) published.push(event);
      },
    } as unknown as IEventService;
    const resume = async (id: string): Promise<ISessionScopeHandle> => {
      options?.onResume?.(id);
      if (options?.failResume === true) throw new Error('resume failed');
      const existing = sessions.get(id);
      if (existing !== undefined) return existing;
      const created = makeLiveWithLockRef(id, { wireReadOnly: false }, homeDir);
      sessions.set(id, created);
      return created;
    };
    const sessionManager = {
      status: async (id: string) => ({ id }) as never,
      get: (id: string) => sessions.get(id),
      resume,
      withLifecycleSerialization: async (
        id: string,
        work: (unguarded: { closeForHandoff(): Promise<void>; resume(): Promise<ISessionScopeHandle> }) => Promise<unknown>,
      ) =>
        work({
          resume: () => resume(id),
          closeForHandoff: async () => {
            closed.push(id);
            sessions.delete(id);
            onClose?.(id);
          },
        }),
    } as unknown as ISessionManager;
    const sessionIndex = {
      get: async (id: string) => ({ id, projectId: 'ws-1', createdAt: 0, updatedAt: 0, archived: false }),
    } as unknown as ISessionIndex;
    const container = new InstantiationService(new ServiceCollection());
    container.provide(IBootstrapService, bootstrap);
    container.provide(ISessionLockService, locks);
    container.provide(ISessionAdmission, admission);
    container.provide(ISessionManager, sessionManager);
    container.provide(IAppendLogStore, appendLogStore);
    container.provide(IEventService, eventService);
    container.provide(ISessionIndex, sessionIndex);
    container.provide(ILogService, logStub());
    container.provide(
      ISessionTakeoverService,
      new SyncDescriptor(
        fromFunctionRecipe(sessionTakeoverService) as new (...args: any[]) => ISessionTakeoverService,
      ),
    );
    const service = container.invokeFunction((accessor) => accessor.get(ISessionTakeoverService));
    disposables.push(locks, container);
    return { locks, admission, sessions, closed, published, service, sessionManager, container };
  }

  function lockFilePath(homeDir: string, sessionId = SID): string {
    return join(homeDir, 'locks', 'sessions', `${sessionId}.lock`);
  }

  function handoffFilePath(homeDir: string, sessionId = SID): string {
    return `${lockFilePath(homeDir, sessionId)}.handoff`;
  }

  function mailboxFiles(homeDir: string): string[] {
    const dir = join(homeDir, 'locks', 'sessions');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((name) => name.includes('.takeover.'));
  }

  function makeLiveWithLockRef(sessionId: string, spec: FakeSessionSpec, homeDir: string): ISessionScopeHandle {
    return makeLiveSession(sessionId, spec, lockFilePath(homeDir, sessionId));
  }

  afterEach(() => {
    for (const item of disposables.splice(0).toReversed()) item.dispose();
    for (const dir of homeDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  function tempHome(): string {
    const dir = mkdtempSync(join(os.tmpdir(), 'session-takeover-svc-'));
    homeDirs.push(dir);
    return dir;
  }

  it('grants accepted directly when the lock is free without writing mailbox files or closing sessions', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    const bSessions = new Map<string, ISessionScopeHandle>();
    const b = createInstance(home, 'kimi_code_cli', bSessions);

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(b.locks.held(SID)).toBe(true);
    expect(existsSync(lockFilePath(home))).toBe(true);
    expect(mailboxFiles(home)).toEqual([]);
    expect(a.closed).toEqual([]);
    expect(b.closed).toEqual([]);
  });

  it('returns already_writable when local session is writable and lock is already held locally', async () => {
    const home = tempHome();
    const bSessions = new Map<string, ISessionScopeHandle>([
      [SID, makeLiveWithLockRef(SID, { wireReadOnly: false }, home)],
    ]);
    const b = createInstance(home, 'kimi_code_cli', bSessions);
    b.locks.hold(SID);

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'already_writable', sessionId: SID });
    expect(mailboxFiles(home)).toEqual([]);
    expect(b.closed).toEqual([]);
  });

  it.each([
    { reason: 'busy' as const, spec: { loopStatus: 'running' as const } },
    { reason: 'compacting' as const, spec: { compacting: true } },
    { reason: 'awaiting_interaction' as const, spec: { pendingInteraction: 'approval' as const } },
  ])('accepts graceful during $reason, closes the holder session, and transfers the lock', async ({ spec }) => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'graceful' });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
    expect(sessionsA.has(SID)).toBe(false);
    expect(a.closed).toEqual([SID]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('accepts graceful with background_tasks without a second confirmation and stops the running tasks', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      tasks: [{ taskId: 'task-1', kind: 'process', description: 'pnpm test', status: 'running', startedAt: Date.now() - 5000 }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
    expect(spec.tasks?.[0]?.status).toBe('killed');
    expect(a.closed).toEqual([SID]);
  });

  it('inspect returns holder activity and background tasks without interrupting work or releasing the lock', async () => {
    const home = tempHome();
    const ops: string[] = [];
    const spec: FakeSessionSpec = {
      pendingInteraction: 'approval',
      tasks: [{ taskId: 'task-1', kind: 'process', description: 'pnpm dev', status: 'running', startedAt: 1234 }],
      onOrder: (op) => ops.push(op),
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'inspect' });
    expect(result).toEqual({
      status: 'inspected',
      sessionId: SID,
      available: true,
      activity: 'awaiting_interaction',
      backgroundTasks: [{ taskId: 'task-1', toolName: 'Bash', description: 'pnpm dev', startedAt: 1234 }],
    });
    expect(ops).toEqual([]);
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);
    expect(b.locks.held(SID)).toBe(false);
    expect(a.closed).toEqual([]);
    expect(a.published).toEqual([]);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it.each([
    { spec: { loopStatus: 'running' as const }, expected: 'busy' as const },
    { spec: { compacting: true }, expected: 'compacting' as const },
  ])('inspect classifies $expected without cancelling active work', async ({ spec, expected }) => {
    const home = tempHome();
    const ops: string[] = [];
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, { ...spec, onOrder: (op) => ops.push(op) }, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'inspect' });
    expect(result).toMatchObject({ status: 'inspected', available: true, activity: expected, backgroundTasks: [] });
    expect(ops).toEqual([]);
    expect(a.locks.held(SID)).toBe(true);
  });

  it('inspect returns available: false when the holder does not answer', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    a.locks.hold(SID);
    a.container.dispose();
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'inspect' });
    expect(result).toEqual({ status: 'inspected', sessionId: SID, available: false, activity: 'idle', backgroundTasks: [] });
    expect(a.locks.held(SID)).toBe(true);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it.each(['graceful', 'kill_background'] as const)('$mode takes over during active foreground work and stops background tasks', async (mode) => {
    const home = tempHome();
    const fullSpec: FakeSessionSpec = {
      loopStatus: 'running',
      pendingInteraction: 'approval',
      tasks: [{ taskId: 'task-bg', kind: 'process', description: 'bg job', status: 'running', startedAt: Date.now() }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, fullSpec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(fullSpec.tasks?.[0]?.status).toBe('killed');
    expect(a.locks.held(SID)).toBe(false);
    expect(a.closed).toEqual([SID]);
  });

  it.each(['graceful', 'kill_background'] as const)('$mode flushes, stops tasks, closes local live scope before releasing lock and notifies', async (mode) => {
    const home = tempHome();
    const order: { op: string; lockExists: boolean }[] = [];
    const spec: FakeSessionSpec = {
      tasks: [{ taskId: 'task-bg', kind: 'process', description: 'vitest --watch', status: 'running', startedAt: Date.now() - 10_000 }],
      wireFlush: async () => {
        order.push({ op: 'wire.flush', lockExists: existsSync(lockFilePath(home)) });
      },
      onOrder: (op, lockExists) => order.push({ op, lockExists }),
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA, () => {
      order.push({ op: 'close', lockExists: existsSync(lockFilePath(home)) });
    });
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });

    expect(order.map((entry) => entry.op)).toEqual(['compaction.cancel', 'loop.cancel', 'wire.flush', 'gate', 'stop', 'close', 'ungate']);
    for (const entry of order.slice(0, 6)) expect(entry.lockExists).toBe(true);
    expect(spec.tasks?.[0]?.status).toBe('killed');

    expect(a.locks.held(SID)).toBe(false);
    expect(a.closed).toEqual([SID]);
    expect(sessionsA.has(SID)).toBe(false);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);

    expect(b.locks.held(SID)).toBe(true);
    expect(existsSync(lockFilePath(home))).toBe(true);
    const lockOnDisk = JSON.parse(readFileSync(lockFilePath(home), 'utf8')) as { clientIdentity: string };
    expect(lockOnDisk.clientIdentity).toBe('kimi_code_cli');
    expect(existsSync(handoffFilePath(home))).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);

    expect(a.published).toHaveLength(1);
    expect(a.published[0]?.type).toBe('event.session.access_changed');
    expect(a.published[0]?.payload.writable).toBe(false);
    expect(a.published[0]?.payload.reason).toBe('takeover');
    expect(a.published[0]?.payload.holder?.clientIdentity).toBe('kimi_code_cli');
    expect(a.published[0]?.payload.holder).not.toHaveProperty('token');

    expect(a.locks.tryHold(SID)).toBe(false);
  });

  it('keeps the session for the client that asked for it until that client takes the lock', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map([[SID, makeLiveWithLockRef(SID, {}, home)]]));
    a.locks.hold(SID);
    const targets: number[] = [];
    const releaseForHandoff = a.locks.releaseForHandoff.bind(a.locks);
    vi.spyOn(a.locks, 'releaseForHandoff').mockImplementation((id) => {
      targets.push((JSON.parse(readFileSync(handoffFilePath(home), 'utf8')) as { targetPid: number }).targetPid);
      return releaseForHandoff(id);
    });
    const b = createInstance(home, 'kimi_code_cli', new Map());

    expect(await b.service.takeover(SID)).toEqual({ status: 'accepted', sessionId: SID });
    expect(targets).toEqual([process.pid]);
    expect(existsSync(handoffFilePath(home))).toBe(false);
  });

  it('refuses a free lock that is kept for another running process', () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    a.locks.hold(SID);
    a.locks.release(SID);
    const kept = { targetPid: process.ppid, requestId: 'request-1', hostname: os.hostname(), expiresAt: Date.now() + 10_000 };
    writeFileSync(handoffFilePath(home), JSON.stringify(kept));
    expect(a.locks.tryHold(SID)).toBe(false);

    writeFileSync(handoffFilePath(home), JSON.stringify({ ...kept, expiresAt: Date.now() - 1 }));
    expect(a.locks.tryHold(SID)).toBe(true);
  });

  it('lets the client that handed a session over take it back', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map([[SID, makeLiveWithLockRef(SID, {}, home)]]));
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());
    await b.service.takeover(SID);
    b.locks.release(SID);

    expect(await a.service.takeover(SID)).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.locks.held(SID)).toBe(true);
  });

  it('gets the session as soon as the holder releases the lock without answering', async () => {
    const home = tempHome();
    const holderLocks = new SessionLockService(bootstrapStub(home, 'kimi_code_desktop'), logStub());
    disposables.push(holderLocks);
    holderLocks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const pending = b.service.takeover(SID);
    await vi.waitFor(() => expect(mailboxFiles(home)).toHaveLength(1));
    holderLocks.release(SID);
    expect(await pending).toEqual({ status: 'accepted', sessionId: SID });
    expect(b.locks.held(SID)).toBe(true);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('knows it can write a session it holds without looking up the lock holder', () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    a.locks.hold(SID);
    const peek = vi.spyOn(a.locks, 'peekHolder');
    expect(a.service.sessionAccess(SID)).toEqual({ writable: true });
    expect(peek).not.toHaveBeenCalled();
  });

  it('materializes a writable live scope before returning accepted and emits a single takeover then released', async () => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, {}, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const staleReadOnly = makeLiveWithLockRef(SID, { wireReadOnly: true }, home);
    const sessionsB = new Map<string, ISessionScopeHandle>([[SID, staleReadOnly]]);
    const resumed: string[] = [];
    const b = createInstance(home, 'kimi_code_cli', sessionsB, undefined, { onResume: (id) => resumed.push(id) });

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    const live = b.sessions.get(SID);
    expect(live).toBeDefined();
    expect(live).not.toBe(staleReadOnly);
    expect(b.closed).toEqual([SID]);
    expect(resumed).toEqual([SID]);
    const main = live!.accessor.get(IAgentLifecycleService).handleOf('main')!;
    expect(main.accessor.get(IWireService).readOnly).toBe(false);
    expect(b.locks.held(SID)).toBe(true);

    expect(b.published).toHaveLength(1);
    expect(b.published[0]?.payload).toMatchObject({ sessionId: SID, workspaceId: 'ws-1', writable: true, reason: 'acquired' });
    expect(a.published).toHaveLength(1);
    expect(a.published[0]?.payload).toMatchObject({ sessionId: SID, writable: false, reason: 'takeover' });

    b.locks.release(SID);
    await vi.waitFor(() => expect(a.published).toHaveLength(2));
    expect(a.published.map((entry) => (entry.payload as { reason: string }).reason)).toEqual(['takeover', 'released']);
    expect(a.published[1]?.payload).toMatchObject({ sessionId: SID, workspaceId: 'ws-1', writable: true, reason: 'released' });
  });

  it('releases the claimed lock when materializing the taken-over session fails', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    const b = createInstance(home, 'kimi_code_cli', new Map(), undefined, { failResume: true });

    await expect(b.service.takeover(SID)).rejects.toThrow('resume failed');
    expect(b.locks.held(SID)).toBe(false);
    expect(a.locks.tryHold(SID)).toBe(true);
    a.locks.release(SID);
  });

  it('publishes acquired and released when another instance normally holds and frees the lock', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    const b = createInstance(home, 'kimi_code_cli', new Map());

    a.locks.hold(SID);
    await vi.waitFor(() => expect(b.published).toHaveLength(1));
    expect(b.published[0]?.payload).toMatchObject({
      sessionId: SID,
      workspaceId: 'ws-1',
      writable: false,
      reason: 'acquired',
      holder: { clientIdentity: 'kimi_code_desktop' },
    });
    expect(JSON.stringify(b.published[0]?.payload.holder)).not.toContain('token');

    a.locks.release(SID);
    await vi.waitFor(() => expect(b.published).toHaveLength(2));
    expect(b.published[1]?.payload).toMatchObject({ sessionId: SID, workspaceId: 'ws-1', writable: true, reason: 'released' });
  });

  it('materializes a live scope when already holding the lock locally without a live session', async () => {
    const home = tempHome();
    const sessionsB = new Map<string, ISessionScopeHandle>();
    const b = createInstance(home, 'kimi_code_cli', sessionsB);
    b.locks.hold(SID);

    await expect(b.service.takeover(SID)).resolves.toEqual({ status: 'already_writable', sessionId: SID });
    expect(b.sessions.get(SID)).toBeDefined();
    expect(b.locks.held(SID)).toBe(true);
    expect(b.published.at(-1)?.payload).toMatchObject({ writable: true, reason: 'acquired' });
  });

  it('accepts and transfers the lock even when flush rejects, without leaving suspension behind', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      wireFlush: async () => {
        throw new Error('disk full');
      },
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.locks.held(SID)).toBe(false);
    expect(sessionsA.has(SID)).toBe(false);
    expect(a.closed).toEqual([SID]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(a.published).toHaveLength(1);
    expect(b.locks.held(SID)).toBe(true);
  });

  it('accepts even when wire guard rejects writes despite flush resolving', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = { wireExternallyModified: true };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
  });

  it('accepts and releases the holder lock even when local handoff close rejects or hangs', async () => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, {}, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    vi.spyOn(a.sessionManager, 'withLifecycleSerialization').mockRejectedValue(new Error('close failed'));
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
  });

  it('retries leasing after accepted reply when holder lock release takes a short delay', async () => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, {}, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const originalRelease = a.locks.releaseForHandoff.bind(a.locks);
    let releaseHolder!: () => void;
    const holderReleaseGate = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    vi.spyOn(a.locks, 'releaseForHandoff').mockImplementation((async (sessionId: string) => {
      await holderReleaseGate;
      return originalRelease(sessionId);
    }) as never);
    const b = createInstance(home, 'kimi_code_cli', new Map());
    const originalLease = b.locks.lease.bind(b.locks);
    vi.spyOn(b.locks, 'lease').mockImplementation(((sessionId: string) => {
      try {
        return originalLease(sessionId);
      } catch (error) {
        releaseHolder();
        throw error;
      }
    }) as never);

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(b.locks.held(SID)).toBe(true);
    expect(a.closed).toEqual([SID]);
  });

  it('reports session_access writable:false with sanitized holder when another instance holds the lock', async () => {
    const home = tempHome();
    const a = createInstance(home, 'kimi_code_desktop', new Map());
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const access = b.service.sessionAccess(SID);
    expect(access.writable).toBe(false);
    expect(access.holder?.clientIdentity).toBe('kimi_code_desktop');
    expect(access.holder).not.toHaveProperty('token');
    expect(access.holder).not.toHaveProperty('liveness');

    a.locks.release(SID);
    expect(b.service.sessionAccess(SID).writable).toBe(true);
  });

  it('hands over the lock when local handoff close hangs past the 4s close budget', async () => {
    vi.useFakeTimers();
    const home = tempHome();
    const neverCloses = deferred();
    const owner = createInstance(home, 'kimi_code_cli', new Map([[SID, makeLiveWithLockRef(SID, {}, home)]]));
    vi.spyOn(owner.sessionManager, 'withLifecycleSerialization').mockImplementation(() => neverCloses.promise);
    owner.locks.hold(SID);
    const requester = createInstance(home, 'kimi_code_desktop', new Map());

    const pending = requester.service.takeover(SID);
    await vi.advanceTimersByTimeAsync(6_500);
    await expect(pending).resolves.toEqual({ status: 'accepted', sessionId: SID });
    expect(requester.locks.held(SID)).toBe(true);
    expect(owner.locks.held(SID)).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it.each([
    ['available', 'accepted'],
    ['expired', 'accepted'],
    ['occupied', 'accepted'],
    ['late', 'accepted'],
    ['replaced', 'accepted'],
    ['cancelled', 'cancelled'],
  ] as const)('claims the lock between the final poll and the deadline when the handoff is %s', async (condition, status) => {
    vi.useFakeTimers();
    const home = tempHome();
    const finishFlush = deferred();
    const finishClose = deferred();
    const abort = new AbortController();
    const spec: FakeSessionSpec = {
      wireFlush: () => finishFlush.promise,
    };
    const owner = createInstance(home, 'kimi_code_cli', new Map([[SID, makeLiveWithLockRef(SID, spec, home)]]));
    const requester = createInstance(home, 'kimi_code_desktop', new Map());
    const placeholderLocks = new SessionLockService(bootstrapStub(home, 'kimi_code_desktop'), logStub());
    disposables.push(placeholderLocks);
    placeholderLocks.hold(SID);
    const close = owner.sessionManager.withLifecycleSerialization.bind(owner.sessionManager);
    vi.spyOn(owner.sessionManager, 'withLifecycleSerialization').mockImplementation(async (id, work) => {
      await finishClose.promise;
      return close(id, work);
    });
    vi.mocked(execFileSync).mockImplementation(((program: string, args: string[], options: object) =>
      program === 'ps' ? 'S 01:00' : originalExecFileSync(program, args, options)) as typeof execFileSync);
    try {
      const pending = requester.service.takeover(SID, { signal: abort.signal });
      await vi.advanceTimersByTimeAsync(8_000);
      placeholderLocks.release(SID);
      owner.locks.hold(SID);
      await vi.advanceTimersByTimeAsync(1_050);
      finishFlush.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(11_940 - 9_050);
      expect(owner.locks.held(SID)).toBe(true);
      if (condition === 'expired') {
        const handoff = JSON.parse(readFileSync(handoffFilePath(home), 'utf8')) as Record<string, unknown>;
        writeFileSync(handoffFilePath(home), JSON.stringify({ ...handoff, expiresAt: Date.now() + 5 }));
      }
      if (condition === 'late') vi.setSystemTime(Date.now() + 110);
      await vi.advanceTimersByTimeAsync(10);
      finishClose.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(owner.closed).toEqual([SID]);
      expect(owner.locks.held(SID)).toBe(false);
      expect(mailboxFiles(home).some((file) => file.includes('.reply.'))).toBe(true);

      if (condition === 'occupied') owner.locks.hold(SID);
      if (condition === 'replaced') {
        const handoff = JSON.parse(readFileSync(handoffFilePath(home), 'utf8')) as Record<string, unknown>;
        writeFileSync(handoffFilePath(home), JSON.stringify({ ...handoff, requestId: 'different-request' }));
      }
      if (condition === 'cancelled') {
        vi.setSystemTime(Date.now() + 50);
        abort.abort();
      }
      await vi.advanceTimersByTimeAsync(50);
      await expect(pending).resolves.toEqual({ status, sessionId: SID });
      expect(mailboxFiles(home)).toEqual([]);
      const accepted = status === 'accepted';
      expect(requester.locks.held(SID)).toBe(accepted);
      expect(owner.locks.peekHolder(SID)?.clientIdentity).toBe(accepted ? 'kimi_code_desktop' : undefined);
      expect(existsSync(handoffFilePath(home))).toBe(condition === 'replaced' || condition === 'cancelled');
      expect(accepted ? owner.locks.tryHold(SID) : owner.locks.held(SID)).toBe(false);
    } finally {
      vi.mocked(execFileSync).mockImplementation(originalExecFileSync);
    }
  });

  it('forces a same-host lock claim after 12s without a reply and cleans own request files', async () => {
    vi.useFakeTimers();
    const home = tempHome();
    const holderLocks = new SessionLockService(bootstrapStub(home, 'kimi_code_desktop'), logStub());
    disposables.push(holderLocks);
    holderLocks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const pending = b.service.takeover(SID);
    await vi.advanceTimersByTimeAsync(100);
    expect(mailboxFiles(home).length).toBe(1);
    await vi.advanceTimersByTimeAsync(12_500);
    const result = await pending;
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(mailboxFiles(home)).toEqual([]);
    expect(b.locks.held(SID)).toBe(true);
    expect(holderLocks.held(SID)).toBe(false);
    expect(holderLocks.tryHold(SID)).toBe(false);
    vi.useRealTimers();
  });

  it('cancel aborts own pending takeover and returns cancelled without affecting lock', async () => {
    vi.useFakeTimers();
    const home = tempHome();
    const holderLocks = new SessionLockService(bootstrapStub(home, 'kimi_code_desktop'), logStub());
    disposables.push(holderLocks);
    holderLocks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const pending = b.service.takeover(SID);
    await vi.advanceTimersByTimeAsync(100);
    const cancelResult = await b.service.takeover(SID, { mode: 'cancel' });
    expect(cancelResult).toEqual({ status: 'cancelled', sessionId: SID });
    const result = await pending;
    expect(result).toEqual({ status: 'cancelled', sessionId: SID });
    expect(mailboxFiles(home)).toEqual([]);
    expect(holderLocks.held(SID)).toBe(true);
    vi.useRealTimers();
  });

  it('two concurrent takeover requests from different instances serialize handoffs and end with a single holder', async () => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, {}, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());
    const c = createInstance(home, 'kimi_code_cli', new Map());

    const [r1, r2] = await Promise.allSettled([
      b.service.takeover(SID),
      c.service.takeover(SID),
    ]);
    const statuses = [r1, r2].map((outcome) => {
      if (outcome.status === 'rejected') throw outcome.reason;
      return outcome.value.status;
    });
    expect(statuses).toEqual(['accepted', 'accepted']);

    const bHeld = b.locks.held(SID);
    const cHeld = c.locks.held(SID);
    expect(Number(bHeld) + Number(cHeld)).toBe(1);
    expect(existsSync(lockFilePath(home))).toBe(true);
    expect(a.closed).toEqual([SID]);
    expect(mailboxFiles(home)).toEqual([]);
  }, 20_000);

  it('background SubAgent running its Loop is stopped directly by graceful takeover without confirmation', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      loopStatus: 'idle',
      tasks: [
        {
          taskId: 'agent-task-1',
          kind: 'agent',
          description: 'explore codebase',
          status: 'running',
          startedAt: Date.now() - 3_000,
          agentId: 'agent-sub-1',
        },
      ],
      extraAgents: [{ agentId: 'agent-sub-1', loopStatus: 'running' }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const graceful = await b.service.takeover(SID, { mode: 'graceful' });
    expect(graceful).toEqual({ status: 'accepted', sessionId: SID });
    expect(spec.tasks?.[0]?.status).toBe('killed');
    expect(a.closed).toEqual([SID]);
    expect(b.locks.held(SID)).toBe(true);
  });

  it.each(['graceful', 'kill_background'] as const)('foreground synchronous SubAgent with running main Loop is closed by %s takeover', async (mode) => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      loopStatus: 'running',
      tasks: [
        {
          taskId: 'agent-fg',
          kind: 'agent',
          description: 'sync subagent',
          status: 'running',
          startedAt: Date.now(),
          agentId: 'agent-fg-scope',
        },
      ],
      extraAgents: [{ agentId: 'agent-fg-scope', loopStatus: 'running' }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.closed).toEqual([SID]);
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
  });

  it('orphan running subagent Loop without a background task record is closed on takeover', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      loopStatus: 'idle',
      tasks: [{ taskId: 'task-bg-other', kind: 'process', description: 'bg', status: 'running', startedAt: Date.now() }],
      extraAgents: [{ agentId: 'agent-orphan', loopStatus: 'running' }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(spec.tasks?.[0]?.status).toBe('killed');
    expect(a.closed).toEqual([SID]);
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
  });

  it.each(['graceful', 'kill_background'] as const)('background question task is closed with the session scope by %s takeover', async (mode) => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      loopStatus: 'idle',
      pendingInteraction: 'question',
      tasks: [{ taskId: 'q-bg', kind: 'question', description: 'Pick approach', status: 'running', startedAt: Date.now() }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.closed).toEqual([SID]);
    expect(a.locks.held(SID)).toBe(false);
    expect(b.locks.held(SID)).toBe(true);
  });

  it('flushes BEFORE stopping tasks and still completes the takeover when flush fails', async () => {
    const home = tempHome();
    const ops: string[] = [];
    const spec: FakeSessionSpec = {
      tasks: [{ taskId: 'task-untouched', kind: 'process', description: 'long job', status: 'running', startedAt: Date.now() }],
      wireFlush: async () => {
        ops.push('wire.flush');
        throw new Error('disk full');
      },
      onOrder: (op) => ops.push(op),
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(ops).toEqual(['compaction.cancel', 'loop.cancel', 'wire.flush', 'gate', 'stop', 'ungate']);
    expect(spec.tasks?.[0]?.status).toBe('killed');
    expect(a.locks.held(SID)).toBe(false);
    expect(a.closed).toEqual([SID]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(a.published).toHaveLength(1);
    expect(existsSync(handoffFilePath(home))).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('still takes over when a pending interaction appears after admission suspension', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      loopStatus: 'idle',
      tasks: [{ taskId: 'task-toctou', kind: 'process', description: 'bg job', status: 'running', startedAt: Date.now() }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const originalSuspend = a.admission.suspend.bind(a.admission);
    vi.spyOn(a.admission, 'suspend').mockImplementation(((...args: Parameters<typeof a.admission.suspend>) => {
      const handle = originalSuspend(...args);
      (spec as { pendingInteraction?: string }).pendingInteraction = 'approval';
      return handle;
    }) as typeof a.admission.suspend);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(spec.tasks?.[0]?.status).toBe('killed');
    expect(a.locks.held(SID)).toBe(false);
    expect(a.closed).toEqual([SID]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('holder aborts silently without stopping background tasks when requester removes req during flush', async () => {
    const home = tempHome();
    const b = createInstance(home, 'kimi_code_cli', new Map());
    const dynamicSpec: FakeSessionSpec = {
      tasks: [{ taskId: 'task-still-waiting', kind: 'process', description: 'bg job', status: 'running', startedAt: Date.now() }],
      wireFlush: async () => {
        const dir = join(home, 'locks', 'sessions');
        for (const name of readdirSync(dir)) {
          if (name.includes('.takeover.req.')) rmSync(join(dir, name), { force: true });
        }
        await b.service.takeover(SID, { mode: 'cancel' });
      },
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, dynamicSpec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    let activeSuspensions = 0;
    let suspendCalls = 0;
    const originalSuspend = a.admission.suspend.bind(a.admission);
    vi.spyOn(a.admission, 'suspend').mockImplementation(((...args: Parameters<typeof a.admission.suspend>) => {
      suspendCalls += 1;
      activeSuspensions += 1;
      const handle = originalSuspend(...args);
      let disposed = false;
      return {
        dispose: () => {
          if (disposed) return;
          disposed = true;
          activeSuspensions -= 1;
          handle.dispose();
        },
      };
    }) as typeof a.admission.suspend);

    const result = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(result).toEqual({ status: 'cancelled', sessionId: SID });
    await vi.waitFor(() => {
      expect(suspendCalls).toBe(1);
      expect(activeSuspensions).toBe(0);
    });

    expect(dynamicSpec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);
    expect(a.closed).toEqual([]);
    expect(a.published).toHaveLength(0);
    expect(existsSync(handoffFilePath(home))).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('process task whose OS process group has already exited is not treated as an active background blocker', async () => {
    const home = tempHome();
    const probe = spawnSync(process.execPath, ['-e', '']);
    const deadPid = probe.pid;
    expect(typeof deadPid).toBe('number');
    const spec: FakeSessionSpec = {
      tasks: [
        { taskId: 'ghost-process', kind: 'process', description: 'already exited', status: 'running', startedAt: Date.now(), pid: deadPid },
      ],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'graceful' });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
  });

  it('escalates to SIGKILL against a real SIGTERM-ignoring process group before handing over the lock', async () => {
    const home = tempHome();
    const child = spawn(
      process.execPath,
      ['-e', 'process.on("SIGTERM", () => {}); process.stdout.write("ready"); setInterval(() => {}, 1000);'],
      { detached: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const pid = child.pid;
    if (pid === undefined) throw new Error('child pid unavailable');
    const target = process.platform === 'win32' ? pid : -pid;
    const signalChild = (signal: NodeJS.Signals): void => {
      try {
        process.kill(target, signal);
      } catch {
        return;
      }
    };
    try {
      await new Promise<void>((resolve) => {
        child.stdout?.on('data', (chunk: unknown) => {
          if (String(chunk).includes('ready')) resolve();
        });
      });
      const spec: FakeSessionSpec = {
        stopSetsTerminal: false,
        tasks: [
          { taskId: 'real-stubborn-proc', kind: 'process', description: 'stubborn', status: 'running', startedAt: Date.now(), pid },
        ],
        onOrder: (op) => {
          if (op === 'stop' && process.platform !== 'win32') signalChild('SIGTERM');
        },
      };
      const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
      const a = createInstance(home, 'kimi_code_desktop', sessionsA);
      a.locks.hold(SID);
      const b = createInstance(home, 'kimi_code_cli', new Map());

      const result = await b.service.takeover(SID, { mode: 'kill_background' });
      expect(result).toEqual({ status: 'accepted', sessionId: SID });
      expect(() => process.kill(target, 0)).toThrow('ESRCH');
      expect(b.locks.held(SID)).toBe(true);
    } finally {
      signalChild('SIGKILL');
    }
  }, 15_000);

  it('stops a leftover command on Windows with the taskkill of the system', async () => {
    const home = tempHome();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
    const pid = child.pid!;
    const exited = new Promise((resolve) => { child.once('exit', resolve); });
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    const started: unknown[][] = [];
    vi.mocked(execFileSync).mockImplementation(((program: string, args: string[], options: object) => {
      if (!program.includes('taskkill')) return originalExecFileSync(program, args, options);
      started.push([program, args]);
      child.kill('SIGKILL');
      return '';
    }) as typeof execFileSync);
    try {
      const spec: FakeSessionSpec = {
        stopSetsTerminal: false,
        tasks: [{ taskId: 'leftover', kind: 'process', description: 'leftover', status: 'running', startedAt: Date.now(), pid }],
      };
      const a = createInstance(home, 'kimi_code_desktop', new Map([[SID, makeLiveWithLockRef(SID, spec, home)]]));
      a.locks.hold(SID);
      const b = createInstance(home, 'kimi_code_cli', new Map());

      await expect(b.service.takeover(SID, { mode: 'kill_background' })).resolves.toEqual({ status: 'accepted', sessionId: SID });
      expect(started).toEqual([
        ['C:\\Windows\\System32\\taskkill.exe', ['/T', '/F', '/PID', String(pid)]],
      ]);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      vi.unstubAllEnvs();
      vi.mocked(execFileSync).mockImplementation(originalExecFileSync);
      child.kill('SIGKILL');
      await exited;
    }
  }, 15_000);

  it('does not refuse the takeover over background tasks it already stopped when the process of one is slow to exit', async () => {
    const home = tempHome();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
    const pid = child.pid!;
    const exited = new Promise((resolve) => { child.once('exit', resolve); });
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    vi.mocked(execFileSync).mockImplementation(((program: string, args: string[], options: object) => {
      if (!program.includes('taskkill')) return originalExecFileSync(program, args, options);
      throw new Error(`spawnSync ${program} ETIMEDOUT`);
    }) as typeof execFileSync);
    try {
      const spec: FakeSessionSpec = {
        tasks: [{ taskId: 'slow-to-exit', kind: 'process', description: 'watch the kiln', status: 'running', startedAt: Date.now(), pid }],
      };
      const a = createInstance(home, 'kimi_code_cli', new Map([[SID, makeLiveWithLockRef(SID, spec, home)]]));
      a.locks.hold(SID);
      const b = createInstance(home, 'kimi_code_desktop', new Map());

      const confirmed = await b.service.takeover(SID, { mode: 'kill_background' });
      expect(spec.tasks?.[0]?.status).toBe('killed');
      expect(confirmed).toEqual({ status: 'accepted', sessionId: SID });
      expect(a.closed).toEqual([SID]);
      expect(b.locks.held(SID)).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      vi.unstubAllEnvs();
      vi.mocked(execFileSync).mockImplementation(originalExecFileSync);
      child.kill('SIGKILL');
      await exited;
    }
  }, 15_000);
});
