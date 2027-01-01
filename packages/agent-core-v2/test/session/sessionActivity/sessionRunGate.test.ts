import { mkdtempSync, rmSync, appendFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { isError2 } from '#/_base/errors/errors';
import { Emitter } from '#/_base/event';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import type { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import {
  type ISessionActivityView,
  type SessionActivityChangedEvent,
  type SessionActivityState,
} from '#/session/sessionActivity/sessionActivity';
import type { ISessionContext } from '#/session/sessionContext/sessionContext';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import { SessionAdmissionService } from '#/app/sessionAdmission/sessionAdmissionService';
import { SessionRunGateService } from '#/session/sessionActivity/sessionRunGateService';
import { resetUnexpectedErrorHandler, setUnexpectedErrorHandler } from '#/_base/errors/unexpectedError';
import { registerAppendLogStore } from '../../persistence/appendLog';
import { noopLogger } from '../../wire/stubs';

const SID = 'session-1';
const SCOPE = 'sessions/ws1/session-1/agents/main';
const KEY = 'wire.jsonl';

const sessionContextStub = {
  sessionId: SID,
  scope: (subKey?: string) => `sessions/ws1/${SID}/${subKey}`,
} as ISessionContext;

function bootstrapStub(homeDir: string, platform = 'test_client'): IBootstrapService {
  return {
    homeDir,
    clientIdentity: { productName: 'test', version: '0.0.0', platform },
    getEnv: (_name: string): string | undefined => undefined,
  } as IBootstrapService;
}

function activityStub(disposables: DisposableStore) {
  const emitter = disposables.add(new Emitter<SessionActivityChangedEvent>());
  let state: SessionActivityState = {
    busy: true,
    mainTurnActive: true,
    pendingInteraction: 'none',
  };
  return {
    view: {
      _serviceBrand: undefined,
      state: () => state,
      onDidChange: emitter.event,
    } as ISessionActivityView,
    setBusy(busy: boolean): void {
      state = { ...state, busy, mainTurnActive: busy };
      emitter.fire({ state, cause: busy ? 'turn_started' : 'turn_ended' });
    },
  };
}

describe('SessionRunGateService', () => {
  let homeDir: string;
  let disposables: DisposableStore;
  let storage: FileStorageService;
  let log: IAppendLogStore;
  let serviceA: SessionLockService;
  let serviceB: SessionLockService;
  let activity: ReturnType<typeof activityStub>;
  let admission: SessionAdmissionService;

  beforeEach(() => {
    homeDir = mkdtempSync(join(tmpdir(), 'session-run-gate-'));
    disposables = new DisposableStore();
    const ix = disposables.add(new TestInstantiationService());
    storage = new FileStorageService(homeDir);
    ix.stub(IFileSystemStorageService, storage);
    registerAppendLogStore(ix);
    log = ix.get(IAppendLogStore);
    serviceA = new SessionLockService(bootstrapStub(homeDir, 'client_a'), noopLogger);
    serviceB = new SessionLockService(bootstrapStub(homeDir, 'client_b'), noopLogger);
    activity = activityStub(disposables);
    admission = new SessionAdmissionService();
  });

  afterEach(() => {
    serviceA.dispose();
    serviceB.dispose();
    disposables.dispose();
    rmSync(homeDir, { recursive: true, force: true });
  });

  function agentsOf(...agentIds: string[]): IAgentLifecycleService {
    return {
      list: () => agentIds.map((agentId) => ({ agentId })),
      handleOf: (agentId: string) => ({
        accessor: {
          get: () => ({
            readOnly: false,
            flush: async () => {},
            externallyModified: () =>
              log.externallyModified(sessionContextStub.scope(`agents/${agentId}`), KEY),
          }),
        },
      }),
    } as unknown as IAgentLifecycleService;
  }

  function readOnlyAgents(): { agents: IAgentLifecycleService; wire: { readOnly: boolean } } {
    const wire = {
      readOnly: true,
      markWritable: () => {
        if (serviceA.held(SID)) wire.readOnly = false;
      },
      flush: async () => {},
      externallyModified: () => false,
    };
    const agents = {
      list: () => [{ agentId: 'main' }],
      handleOf: () => ({ accessor: { get: () => wire } }),
    } as unknown as IAgentLifecycleService;
    return { agents, wire };
  }

  function gate(agents: IAgentLifecycleService = agentsOf('main')): SessionRunGateService {
    return disposables.add(
      new SessionRunGateService(sessionContextStub, serviceA, log, agents, activity.view, admission),
    );
  }

  async function readAll(): Promise<void> {
    for await (const _ of log.read(SCOPE, KEY)) {
      void _;
    }
  }

  function writeExternally(text: string, scope = SCOPE): void {
    const filePath = join(homeDir, scope, KEY);
    mkdirSync(join(homeDir, scope), { recursive: true });
    appendFileSync(filePath, text);
  }

  it('acquires the lock on a fresh session', async () => {
    await readAll();
    expect(() => {
      gate().begin();
    }).not.toThrow();
    expect(serviceA.held(SID)).toBe(true);
    serviceA.release(SID);
  });

  it('refuses new work while the session is suspended, until the suspension ends', async () => {
    await readAll();
    const runGate = gate();
    const suspension = admission.suspend([SID, SID], 'worktree is being removed');
    let caught: unknown;
    try {
      runGate.begin();
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught) && caught.code === 'session.busy' && caught.message).toBe('worktree is being removed');
    expect(serviceA.held(SID)).toBe(false);
    runGate.acquire().release();
    suspension.dispose();
    expect(() => {
      runGate.begin();
    }).not.toThrow();
    serviceA.release(SID);
  });

  it('throws session.stale and releases when the wire changed on disk', async () => {
    await readAll();
    writeExternally(`${JSON.stringify({ type: 'metadata', protocol_version: 1 })}\n`);
    let caught: unknown;
    try {
      gate().begin();
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('session.stale');
    expect(serviceA.held(SID)).toBe(false);
  });

  it('throws session.stale and releases when a loaded subagent wire changed on disk', async () => {
    const subScope = 'sessions/ws1/session-1/agents/coder-1';
    const withSubagent = agentsOf('main', 'coder-1');
    await readAll();
    for await (const _ of log.read(subScope, KEY)) {
      void _;
    }
    writeExternally(`${JSON.stringify({ type: 'metadata', protocol_version: 1 })}\n`, subScope);
    let caught: unknown;
    try {
      gate(withSubagent).begin();
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('session.stale');
    expect(serviceA.held(SID)).toBe(false);
  });

  it('checks staleness even when the lock was already acquired by another path', async () => {
    await readAll();
    serviceA.hold(SID);
    writeExternally(`${JSON.stringify({ type: 'metadata', protocol_version: 1 })}\n`);
    let caught: unknown;
    try {
      gate().begin();
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('session.stale');
    expect(serviceA.held(SID)).toBe(false);
  });

  it('throws session.stale while a re-read of externally written bytes is still in progress', async () => {
    writeExternally(`${JSON.stringify({ type: 'metadata', protocol_version: 1 })}\n`);
    await readAll();
    writeExternally(`${JSON.stringify({ type: 'turn.prompt' })}\n`);

    const originalReadStream = storage.readStream.bind(storage);
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let markReading!: () => void;
    const reading = new Promise<void>((resolve) => {
      markReading = resolve;
    });
    storage.readStream = async function* (scope, key, range) {
      markReading();
      await readGate;
      yield* originalReadStream(scope, key, range);
    };

    try {
      const rereading = readAll();
      await reading;
      let caught: unknown;
      try {
        gate().begin();
      } catch (error) {
        caught = error;
      }
      expect(isError2(caught)).toBe(true);
      expect((caught as { code: string }).code).toBe('session.stale');

      releaseRead();
      await rereading;
      expect(() => {
        gate().begin();
      }).not.toThrow();
      serviceA.release(SID);
    } finally {
      storage.readStream = originalReadStream;
      releaseRead();
    }
  });

  it('passes after own appends are flushed', async () => {
    await readAll();
    gate().begin();
    log.append(SCOPE, KEY, { type: 'metadata', protocol_version: 1 });
    await log.flush();
    expect(() => {
      gate().begin();
    }).not.toThrow();
    serviceA.release(SID);
  });

  it('throws session.occupied when another client runs the session', async () => {
    await readAll();
    serviceB.hold(SID);
    let caught: unknown;
    try {
      gate().begin();
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('session.occupied');
    serviceB.release(SID);
  });

  it('does not claim an occupied lock from tryAcquire, and leases a writable session once free', async () => {
    await readAll();
    serviceB.hold(SID);
    const runGate = gate();
    expect(runGate.tryAcquire()).toBeUndefined();
    expect(serviceA.held(SID)).toBe(false);
    serviceB.release(SID);
    const freeLease = runGate.tryAcquire();
    expect(freeLease).toBeDefined();
    expect(serviceA.held(SID)).toBe(true);
    freeLease?.release();
    serviceA.release(SID);
    expect(serviceA.held(SID)).toBe(false);

    expect(() => runGate.begin()).not.toThrow();
    expect(serviceA.held(SID)).toBe(true);
    const lease = runGate.tryAcquire();
    expect(lease).toBeDefined();
    lease?.release();
    serviceA.release(SID);
    expect(serviceA.held(SID)).toBe(false);
  });

  it('does not latch read-only after an occupied attempt and becomes writable once the lock frees', async () => {
    await readAll();
    serviceB.hold(SID);
    const { agents, wire } = readOnlyAgents();
    const runGate = gate(agents);

    expect(runGate.tryAcquire()).toBeUndefined();
    expect(serviceA.held(SID)).toBe(false);
    expect(() => runGate.begin()).toThrow(expect.objectContaining({ code: 'session.occupied' }));

    serviceB.release(SID);
    expect(runGate.tryAcquire()).toBeUndefined();
    expect(() => runGate.begin()).not.toThrow();
    expect(serviceA.held(SID)).toBe(true);
    expect(wire.readOnly).toBe(false);
    serviceA.release(SID);
  });

  it('throws session.occupied with holder details when another client holds the lock over a read-only wire', async () => {
    await readAll();
    serviceB.hold(SID);
    const { agents, wire } = readOnlyAgents();
    let caught: unknown;
    try {
      gate(agents).begin();
    } catch (error) {
      caught = error;
    }
    expect(isError2(caught)).toBe(true);
    expect((caught as { code: string }).code).toBe('session.occupied');
    expect((caught as { details?: { holder?: { clientIdentity: string } } }).details?.holder?.clientIdentity).toBe('client_b');
    expect(wire.readOnly).toBe(true);
    serviceB.release(SID);
  });

  it('releases a direct hold when idle but retains an operation lease until released', async () => {
    vi.useFakeTimers();
    try {
      const runGate = gate();
      serviceA.hold(SID);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(serviceA.held(SID)).toBe(true);
      activity.setBusy(false);
      await vi.advanceTimersByTimeAsync(2_999);
      expect(serviceA.held(SID)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(serviceA.held(SID)).toBe(false);

      const lease = runGate.acquire();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(serviceA.held(SID)).toBe(true);
      expect(() => serviceB.hold(SID)).toThrow();
      lease.release();
      expect(serviceA.held(SID)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks lock leases and turns with session.occupied during a lock-lease suspension without latching read-only', async () => {
    await readAll();
    const runGate = gate();
    const suspension = admission.suspend([SID], 'session-takeover', { blockLockLease: true });

    expect(admission.isLockLeaseSuspended(SID)).toBe(true);
    expect(() => runGate.acquire()).toThrow(expect.objectContaining({ code: 'session.occupied' }));
    expect(() => runGate.begin()).toThrow(expect.objectContaining({ code: 'session.occupied' }));
    expect(runGate.tryAcquire()).toBeUndefined();
    expect(serviceA.held(SID)).toBe(false);

    suspension.dispose();
    expect(admission.isLockLeaseSuspended(SID)).toBe(false);
    const resumed = runGate.tryAcquire();
    expect(resumed).toBeDefined();
    resumed?.release();
    const lease = runGate.acquire();
    expect(lease).toBeDefined();
    lease.release();
    serviceA.release(SID);
  });

  it('keeps ordinary suspensions from blocking lock leases', async () => {
    await readAll();
    const runGate = gate();
    const suspension = admission.suspend([SID], 'worktree is being removed');
    expect(admission.isLockLeaseSuspended(SID)).toBe(false);
    expect(() => admission.assertLockLeaseAdmitted(SID)).not.toThrow();
    expect(() => runGate.acquire()).not.toThrow();
    suspension.dispose();
    serviceA.release(SID);
  });

  it('counts in-flight acquire leases until each is released once', async () => {
    await readAll();
    const runGate = gate();
    expect(runGate.inFlightCount()).toBe(0);
    serviceA.hold(SID);
    const a = runGate.acquire();
    const b = runGate.tryAcquire();
    expect(b).toBeDefined();
    expect(runGate.inFlightCount()).toBe(2);
    a.release();
    a.release();
    expect(runGate.inFlightCount()).toBe(1);
    b?.release();
    expect(runGate.inFlightCount()).toBe(0);
    serviceA.release(SID);
  });

  it('keeps the lock and reports when idle wire or append-log flush fails, then releases once healthy', async () => {
    vi.useFakeTimers();
    const unexpected: unknown[] = [];
    const flush = vi.fn<() => Promise<void>>(async () => {});
    const wire = { readOnly: false, flush, externallyModified: () => false };
    const agents = {
      list: () => [{ agentId: 'main' }],
      handleOf: () => ({ accessor: { get: () => wire } }),
    } as unknown as IAgentLifecycleService;
    gate(agents);
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      serviceA.hold(SID);
      activity.setBusy(true);
      flush.mockRejectedValueOnce(new Error('disk full'));
      activity.setBusy(false);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(flush).toHaveBeenCalled();
      expect(serviceA.held(SID)).toBe(true);
      expect(unexpected).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(3_000);
      expect(serviceA.held(SID)).toBe(false);
      expect(unexpected).toHaveLength(1);
    } finally {
      resetUnexpectedErrorHandler();
      serviceA.release(SID);
      vi.useRealTimers();
    }
  });
});
