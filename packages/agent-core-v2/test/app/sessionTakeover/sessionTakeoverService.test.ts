import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IEventService } from '#/app/event/event';
import { SessionAdmissionService } from '#/app/sessionAdmission/sessionAdmissionService';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import { SessionTakeoverService } from '#/app/sessionTakeover/sessionTakeoverService';
import type { SessionTakeoverDeclineReason } from '#/app/sessionTakeover/sessionTakeover';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentTaskService } from '#/features/task/agent/task';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { ISessionRunGate } from '#/session/sessionActivity/sessionRunGate';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { SessionAccessChanged } from '#/project/sessionLifecycle/sessionLifecycleEvents';
import { IWireService } from '#/wire/wire';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import type { ILogService } from '#/_base/log/log';
import type { ISessionScopeHandle } from '#/_base/di/scope';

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
    acquireGate: () => {
      spec.onOrder?.('gate', existsSync(lockFilePath));
      return { dispose: () => spec.onOrder?.('ungate', existsSync(lockFilePath)) };
    },
  } as unknown as IAgentLoopService;
  const compaction = {
    compacting: compacting ? {} : null,
    pendingManual: null,
    busy: compacting,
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
  readonly service: SessionTakeoverService;
  readonly sessionManager: ISessionManager;
}

describe('SessionTakeoverService', () => {
  const disposables: { dispose(): void }[] = [];
  const homeDirs: string[] = [];

  function createInstance(homeDir: string, platform: string, sessions: Map<string, ISessionScopeHandle>, onClose?: (id: string) => void): InstanceRig {
    const locks = new SessionLockService(bootstrapStub(homeDir, platform), logStub());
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
    const sessionManager = {
      status: async (id: string) => ({ id }) as never,
      get: (id: string) => sessions.get(id),
      withLifecycleSerialization: async (id: string, work: (unguarded: { closeForHandoff(): Promise<void> }) => Promise<unknown>) =>
        work({
          closeForHandoff: async () => {
            closed.push(id);
            sessions.delete(id);
            onClose?.(id);
          },
        }),
    } as unknown as ISessionManager;
    const service = new SessionTakeoverService(
      bootstrapStub(homeDir, platform),
      locks,
      admission,
      sessionManager,
      appendLogStore,
      eventService,
      logStub(),
    );
    disposables.push(locks, service);
    return { locks, admission, sessions, closed, published, service, sessionManager };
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
  ])('declines graceful with $reason and keeps the holder lock and session intact', async ({ reason, spec }) => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'graceful' });
    expect(result).toMatchObject({ status: 'declined', reason });
    expect(a.locks.held(SID)).toBe(true);
    expect(b.locks.held(SID)).toBe(false);
    expect(sessionsA.has(SID)).toBe(true);
    expect(a.closed).toEqual([]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('declines graceful with background_tasks and returns the running task list', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      tasks: [{ taskId: 'task-1', kind: 'process', description: 'pnpm test', status: 'running', startedAt: Date.now() - 5000 }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toMatchObject({
      status: 'declined',
      reason: 'background_tasks',
      backgroundTasks: [{ taskId: 'task-1', toolName: 'Bash' }],
    });
    expect(a.locks.held(SID)).toBe(true);
    expect(spec.tasks?.[0]?.status).toBe('running');
  });

  it.each([
    { reason: 'busy' as SessionTakeoverDeclineReason, spec: { loopStatus: 'running' as const } },
    { reason: 'compacting' as SessionTakeoverDeclineReason, spec: { compacting: true } },
    { reason: 'awaiting_interaction' as SessionTakeoverDeclineReason, spec: { pendingInteraction: 'question' as const } },
  ])('kill_background does NOT exempt $reason and does not stop background tasks', async ({ reason, spec }) => {
    const home = tempHome();
    const fullSpec: FakeSessionSpec = {
      ...spec,
      tasks: [{ taskId: 'task-keep', kind: 'process', description: 'keep me', status: 'running', startedAt: Date.now() }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, fullSpec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(result).toMatchObject({ status: 'declined', reason });
    expect(fullSpec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);
    expect(a.closed).toEqual([]);
  });

  it.each([
    {
      mode: 'graceful' as const,
      reason: 'awaiting_interaction' as const,
      spec: { loopStatus: 'running' as const, pendingInteraction: 'approval' as const },
    },
    {
      mode: 'kill_background' as const,
      reason: 'awaiting_interaction' as const,
      spec: { loopStatus: 'running' as const, pendingInteraction: 'approval' as const },
    },
    {
      mode: 'graceful' as const,
      reason: 'compacting' as const,
      spec: { loopStatus: 'running' as const, compacting: true },
    },
  ])('$mode reports specific reason $reason instead of busy when loop status is running during parked/compacting work', async ({ mode, reason, spec }) => {
    const home = tempHome();
    const fullSpec: FakeSessionSpec = {
      ...spec,
      tasks: [{ taskId: 'task-parked-bg', kind: 'process', description: 'bg while parked', status: 'running', startedAt: Date.now() }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, fullSpec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID, { mode });
    expect(result).toMatchObject({ status: 'declined', reason });
    expect(fullSpec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);
    expect(a.closed).toEqual([]);
  });

  it('kill_background flushes reversibly, stops tasks, closes local live scope before releasing lock and notifies', async () => {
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

    const result = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(result).toEqual({ status: 'accepted', sessionId: SID });

    expect(order.map((entry) => entry.op)).toEqual(['wire.flush', 'gate', 'stop', 'close', 'ungate']);
    for (const entry of order.slice(0, 4)) expect(entry.lockExists).toBe(true);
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

  it('tracks locally taken-over sessions until the lock is reacquired', async () => {
    const home = tempHome();
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, {}, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    expect(a.service.wasTakenOverLocally(SID)).toBe(false);
    const result = await b.service.takeover(SID);
    expect(result).toEqual({ status: 'accepted', sessionId: SID });
    expect(a.service.wasTakenOverLocally(SID)).toBe(true);
    expect(b.service.wasTakenOverLocally(SID)).toBe(false);
    expect(a.service.wasTakenOverLocally('other-session')).toBe(false);

    b.locks.release(SID);
    a.locks.hold(SID);
    expect(a.service.wasTakenOverLocally(SID)).toBe(false);
  });

  it('returns declined(flush_failed) on flush reject without releasing lock or leaving suspension behind, and can succeed after recovery', async () => {
    const home = tempHome();
    let failFlush = true;
    const spec: FakeSessionSpec = {
      wireFlush: async () => {
        if (failFlush) throw new Error('disk full');
      },
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const failed = await b.service.takeover(SID);
    expect(failed).toEqual({ status: 'declined', sessionId: SID, reason: 'flush_failed' });
    expect(a.locks.held(SID)).toBe(true);
    expect(sessionsA.has(SID)).toBe(true);
    expect(a.closed).toEqual([]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(a.published).toHaveLength(0);

    failFlush = false;
    const recovered = await b.service.takeover(SID);
    expect(recovered).toEqual({ status: 'accepted', sessionId: SID });
    expect(b.locks.held(SID)).toBe(true);
  });

  it('returns declined(flush_failed) when wire guard rejects writes despite flush resolving', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = { wireExternallyModified: true };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    const result = await b.service.takeover(SID);
    expect(result).toMatchObject({ status: 'declined', reason: 'flush_failed' });
    expect(a.locks.held(SID)).toBe(true);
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

  it.each([
    ['available', 'accepted'],
    ['expired', 'timeout'],
    ['occupied', 'timeout'],
    ['late', 'timeout'],
    ['replaced', 'timeout'],
    ['cancelled', 'cancelled'],
  ] as const)('checks an acceptance between the final poll and the deadline when the handoff is %s', async (condition, status) => {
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
    const close = owner.sessionManager.withLifecycleSerialization.bind(owner.sessionManager);
    vi.spyOn(owner.sessionManager, 'withLifecycleSerialization').mockImplementation(async (id, work) => {
      await finishClose.promise;
      return close(id, work);
    });
    owner.locks.hold(SID);
    vi.mocked(execFileSync).mockImplementation(((program: string, args: string[], options: object) =>
      program === 'ps' ? 'S 01:00' : originalExecFileSync(program, args, options)) as typeof execFileSync);
    try {
      const pending = requester.service.takeover(SID, { signal: abort.signal });
      const reserveAt = condition === 'expired' ? 1900 : 2400;
      await vi.advanceTimersByTimeAsync(reserveAt);
      finishFlush.resolve();
      await vi.advanceTimersByTimeAsync(11_950 - reserveAt);
      expect(owner.locks.held(SID)).toBe(true);
      if (condition === 'late') vi.setSystemTime(Date.now() + 100);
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
      const holder = accepted ? 'kimi_code_desktop' : condition === 'occupied' ? 'kimi_code_cli' : undefined;
      expect(requester.locks.held(SID)).toBe(accepted);
      expect(owner.locks.peekHolder(SID)?.clientIdentity).toBe(holder);
      expect(existsSync(handoffFilePath(home))).toBe(!accepted);
      const ownerHasLock = accepted ? owner.locks.tryHold(SID) : owner.locks.held(SID);
      expect(ownerHasLock).toBe(condition === 'occupied');
    } finally {
      vi.mocked(execFileSync).mockImplementation(originalExecFileSync);
    }
  });

  it('times out after 12s without forcing lock and cleans own request files', async () => {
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
    expect(result).toEqual({ status: 'timeout', sessionId: SID });
    expect(mailboxFiles(home)).toEqual([]);
    expect(holderLocks.held(SID)).toBe(true);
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

  it('two concurrent takeover requests from different instances never share lock and close holder once', async () => {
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
    const outcomes = [r1, r2];
    const acceptedCount = outcomes.filter((r) => r.status === 'fulfilled' && (r.value.status === 'accepted' || r.value.status === 'already_writable')).length;
    expect(acceptedCount).toBe(1);

    const bHeld = b.locks.held(SID);
    const cHeld = c.locks.held(SID);
    expect(Number(bHeld) + Number(cHeld)).toBe(1);
    expect(existsSync(lockFilePath(home))).toBe(true);
    expect(a.closed).toEqual([SID]);
    expect(mailboxFiles(home)).toEqual([]);
  }, 20_000);

  it('background SubAgent running its Loop declines graceful with background_tasks (Agent) and is stopped by kill_background', async () => {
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
    expect(graceful).toMatchObject({
      status: 'declined',
      reason: 'background_tasks',
      backgroundTasks: [{ taskId: 'agent-task-1', toolName: 'Agent' }],
    });
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);

    const killed = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(killed).toEqual({ status: 'accepted', sessionId: SID });
    expect(spec.tasks?.[0]?.status).toBe('killed');
    expect(a.closed).toEqual([SID]);
    expect(b.locks.held(SID)).toBe(true);
  });

  it('foreground synchronous SubAgent with running main Loop stays busy and kill_background does not stop it', async () => {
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

    for (const mode of ['graceful', 'kill_background'] as const) {
      const result = await b.service.takeover(SID, { mode });
      expect(result).toMatchObject({ status: 'declined', reason: 'busy' });
    }
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.closed).toEqual([]);
    expect(a.locks.held(SID)).toBe(true);
  });

  it('orphan running subagent Loop without a background task record counts as busy and is not exempted', async () => {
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

    const result = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(result).toMatchObject({ status: 'declined', reason: 'busy' });
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.closed).toEqual([]);
    expect(a.locks.held(SID)).toBe(true);
  });

  it('background question task is classified as awaiting_interaction and never stopped by kill_background', async () => {
    const home = tempHome();
    const spec: FakeSessionSpec = {
      loopStatus: 'idle',
      pendingInteraction: 'none',
      tasks: [{ taskId: 'q-bg', kind: 'question', description: 'Pick approach', status: 'running', startedAt: Date.now() }],
    };
    const sessionsA = new Map<string, ISessionScopeHandle>([[SID, makeLiveWithLockRef(SID, spec, home)]]);
    const a = createInstance(home, 'kimi_code_desktop', sessionsA);
    a.locks.hold(SID);
    const b = createInstance(home, 'kimi_code_cli', new Map());

    for (const mode of ['graceful', 'kill_background'] as const) {
      const result = await b.service.takeover(SID, { mode });
      expect(result).toEqual({ status: 'declined', sessionId: SID, reason: 'awaiting_interaction' });
    }
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.closed).toEqual([]);
    expect(a.locks.held(SID)).toBe(true);
  });

  it('kill_background flushes BEFORE stopping tasks so flush failure leaves background tasks completely untouched', async () => {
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

    const result = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(result).toEqual({ status: 'declined', sessionId: SID, reason: 'flush_failed' });
    expect(ops).toEqual(['wire.flush']);
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);
    expect(a.closed).toEqual([]);
    expect(a.admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(a.published).toHaveLength(0);
    expect(existsSync(handoffFilePath(home))).toBe(false);
    expect(mailboxFiles(home)).toEqual([]);
  });

  it('kill_background aborts reversibly when a non-background blocker appears after admission suspension', async () => {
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

    const result = await b.service.takeover(SID, { mode: 'kill_background' });
    expect(result).toEqual({ status: 'declined', sessionId: SID, reason: 'awaiting_interaction' });
    expect(spec.tasks?.[0]?.status).toBe('running');
    expect(a.locks.held(SID)).toBe(true);
    expect(a.closed).toEqual([]);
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
