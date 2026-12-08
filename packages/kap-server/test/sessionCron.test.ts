import { mkdtempSync, rmSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AGENT_WIRE_RECORD_KEY,
  AgentLifecycleService,
  IAgentConversationUndoService,
  IAgentCronService,
  IAgentLifecycleService,
  IAppendLogStore,
  IEventDispatcher,
  IFileSystemStorageService,
  ISessionIndex,
  ISessionLockService,
  ISessionManager,
  ISessionRunGate,
  ITelemetryService,
  IWireService,
  MAIN_AGENT_ID,
  StorageError,
  StorageErrors,
  type IAgentScopeHandle,
  type IDisposable,
  type ITelemetryAppender,
  type TelemetryProperties,
  getLiveSessionById,
  resumeSessionById,
  sessionOccupiedError,
} from '@moonshot-ai/agent-core-v2';
import { ContextAppendMessage } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { TurnEnded, TurnPrompt } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import type { CronJobList } from '../src/protocol/rest-cron';
import { type RunningServer, startServer } from '../src/start';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

let home: string;
let server: RunningServer | undefined;
const disposables: IDisposable[] = [];

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'kimi-server-v2-session-cron-'));
  server = await startServer({
    hostIdentity: TEST_HOST_IDENTITY,
    host: '127.0.0.1',
    port: 0,
    homeDir: home,
    logLevel: 'silent',
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  while (disposables.length > 0) disposables.pop()?.dispose();
});

afterAll(async () => {
  try {
    await server?.close();
  } catch {
  }
  server = undefined;
  rmSync(home, { recursive: true, force: true });
});

interface Envelope<T = unknown> {
  code: number;
  msg: string;
  data: T | null;
}

function inject(req: { method: string; url: string; payload?: unknown }) {
  const r = server as RunningServer;
  const app = r.app as unknown as { inject(input: unknown): Promise<{ statusCode: number; json(): unknown }> };
  return app.inject({
    ...req,
    headers: {
      ...(req.payload === undefined ? {} : { 'content-type': 'application/json' }),
      authorization: `Bearer ${r.authTokenService.getToken()}`,
    },
  });
}

async function listJobs(sessionId: string): Promise<CronJobList> {
  const res = await inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` });
  const envelope = res.json() as Envelope<CronJobList>;
  expect(envelope.code).toBe(0);
  return envelope.data!;
}

async function createSessionWithLiveTasks() {
  const r = server as RunningServer;
  const created = await inject({ method: 'POST', url: '/api/v1/sessions', payload: { metadata: { cwd: home } } });
  const sessionId = (created.json() as Envelope<{ id: string }>).data!.id;
  const session = getLiveSessionById(r.core.accessor, sessionId)!;
  await session.accessor.get(IAgentLifecycleService).create({ agentId: MAIN_AGENT_ID });
  const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
  const cron = main.accessor.get(IAgentCronService);
  const recurring = cron.addTask({ cron: '0 9 * * 1-5', prompt: 'Summarize yesterday commits', recurring: true });
  const oneShot = cron.addTask({ cron: '30 18 * * *', prompt: 'Check CI once', recurring: false });
  await main.accessor.get(IWireService).flush();
  return { sessionId, recurring, oneShot };
}

async function appendUndoableTurn(main: IAgentScopeHandle): Promise<void> {
  const dispatcher = main.accessor.get(IEventDispatcher);
  await dispatcher.dispatch(new TurnPrompt({
    agentId: MAIN_AGENT_ID,
    input: [{ type: 'text', text: 'first prompt' }],
    origin: { kind: 'user' },
    turnId: 0,
  }));
  await dispatcher.dispatch(new ContextAppendMessage({
    agentId: MAIN_AGENT_ID,
    message: { role: 'user', content: [{ type: 'text', text: 'first prompt' }], origin: { kind: 'user' } },
  }));
  await dispatcher.dispatch(new ContextAppendMessage({
    agentId: MAIN_AGENT_ID,
    message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], toolCalls: [] },
  }));
  await dispatcher.dispatch(new TurnEnded({ agentId: MAIN_AGENT_ID, turnId: 0, reason: 'completed' }));
  await main.accessor.get(IWireService).flush();
}

function captureCronDeletedTelemetry(): TelemetryProperties[] {
  const captured: TelemetryProperties[] = [];
  const appender: ITelemetryAppender = {
    track(record) {
      if (record.event === 'cron_deleted') captured.push({ ...record.properties });
    },
  };
  const r = server as RunningServer;
  disposables.push(r.core.accessor.get(ITelemetryService).addAppender(appender));
  return captured;
}

describe('session cron routes', () => {
  it('reuses the in-memory cron service for live sessions and deletes through the dispatcher', async () => {
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const telemetry = captureCronDeletedTelemetry();
    const listed = await listJobs(sessionId);
    expect(listed.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);
    expect(listed.jobs[0]).toMatchObject({
      cron: '0 9 * * 1-5',
      prompt: 'Summarize yesterday commits',
      recurring: true,
      last_fired_at: null,
      stale: false,
    });
    expect(typeof listed.jobs[0]!.next_fire_at).toBe('string');
    expect(listed.jobs[1]!.recurring).toBe(false);

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(telemetry).toEqual([{ sessionId, task_id: oneShot.id }]);
    expect((await listJobs(sessionId)).jobs.map((job) => job.id)).toEqual([recurring.id]);
  });

  it('waits for an in-flight main agent restore before listing or deleting cron jobs', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const agents = session.accessor.get(IAgentLifecycleService);
    await agents.removeById?.(MAIN_AGENT_ID);
    expect(agents.handleOf(MAIN_AGENT_ID)).toBeUndefined();

    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>((done) => { releaseRestore = done; });
    let enteredRestore!: () => void;
    const restoreEntered = new Promise<void>((done) => { enteredRestore = done; });
    const offScope = agents.onDidCreateScope(({ handle }) => {
      const dispatcher = handle.accessor.get(IEventDispatcher);
      const originalRestore = dispatcher.restore.bind(dispatcher);
      vi.spyOn(dispatcher, 'restore').mockImplementation(async () => {
        enteredRestore();
        await restoreGate;
        await originalRestore();
      });
    });
    const manager = r.core.accessor.get(ISessionManager);
    let enteredDelete!: () => void;
    const deleteEntered = new Promise<void>((done) => { enteredDelete = done; });
    const originalSerialize = manager.withLifecycleSerialization.bind(manager);
    vi.spyOn(manager, 'withLifecycleSerialization').mockImplementation((sid, work) =>
      originalSerialize(sid, async (unguarded) => {
        enteredDelete();
        return work(unguarded);
      }),
    );

    try {
      const creating = agents.create({ agentId: MAIN_AGENT_ID });
      await restoreEntered;
      const adoptedMain = agents.handleOf(MAIN_AGENT_ID)!;
      expect(adoptedMain.accessor.get(IAgentCronService).list()).toEqual([]);

      let listedSettled = false;
      let deletedSettled = false;
      const listing = listJobs(sessionId).finally(() => { listedSettled = true; });
      const deleting = inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` })
        .finally(() => { deletedSettled = true; });

      await deleteEntered;
      expect(listedSettled).toBe(false);
      expect(deletedSettled).toBe(false);

      releaseRestore();
      await creating;
      const listed = await listing;
      expect(listed.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);
      expect(((await deleting).json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });

      const liveCron = agents.handleOf(MAIN_AGENT_ID)!.accessor.get(IAgentCronService);
      expect(liveCron.list().map((task) => task.id)).toEqual([recurring.id]);
    } finally {
      releaseRestore();
      offScope.dispose();
    }
  });

  it('waits for live conversation undo replay before listing or deleting cron jobs', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    await appendUndoableTurn(main);

    const dispatcher = main.accessor.get(IEventDispatcher);
    const cron = main.accessor.get(IAgentCronService);
    const wire = main.accessor.get(IWireService);
    let releaseFlush!: () => void;
    const flushGate = new Promise<void>((done) => { releaseFlush = done; });
    let enteredFlush!: () => void;
    const flushEntered = new Promise<void>((done) => { enteredFlush = done; });
    const originalFlush = wire.flush.bind(wire);
    let holdFlush = true;
    vi.spyOn(wire, 'flush').mockImplementation(async () => {
      if (!holdFlush || dispatcher.restorePhase !== 'restoring') return originalFlush();
      holdFlush = false;
      enteredFlush();
      await flushGate;
      return originalFlush();
    });

    const agents = session.accessor.get(IAgentLifecycleService);
    let mainSerializations = 0;
    let queuedDelete!: () => void;
    const deleteQueuedOnMain = new Promise<void>((done) => { queuedDelete = done; });
    const originalAgentSerialize = agents.withLifecycleSerialization!.bind(agents);
    vi.spyOn(agents, 'withLifecycleSerialization').mockImplementation((agentId, work) => {
      if (agentId === MAIN_AGENT_ID) {
        mainSerializations += 1;
        if (mainSerializations === 2) queuedDelete();
      }
      return originalAgentSerialize(agentId, work);
    });

    try {
      let undoSettled = false;
      const undoing = main.accessor.get(IAgentConversationUndoService).undo(1)
        .finally(() => { undoSettled = true; });
      await flushEntered;
      expect(dispatcher.restorePhase).toBe('restoring');

      let listedSettled = false;
      let deletedSettled = false;
      const listing = inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` })
        .then((res) => {
          expect(dispatcher.restorePhase).toBe('ready');
          expect(undoSettled).toBe(true);
          return res;
        })
        .finally(() => { listedSettled = true; });
      const deleting = inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` })
        .then((res) => {
          expect(dispatcher.restorePhase).toBe('ready');
          expect(undoSettled).toBe(true);
          return res;
        })
        .finally(() => { deletedSettled = true; });

      await deleteQueuedOnMain;
      expect(dispatcher.restorePhase).toBe('restoring');
      expect(listedSettled).toBe(false);
      expect(deletedSettled).toBe(false);

      releaseFlush();
      await undoing;
      const listed = (await listing).json() as Envelope<CronJobList>;
      expect(listed.code).toBe(0);
      expect(listed.data!.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);
      expect(((await deleting).json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
      expect(cron.list().map((task) => task.id)).toEqual([recurring.id]);
    } finally {
      releaseFlush();
    }
  });

  it('returns 40901 instead of reporting a missing cron job when live undo restore fails', async () => {
    const r = server as RunningServer;
    const { sessionId, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    await appendUndoableTurn(main);

    const dispatcher = main.accessor.get(IEventDispatcher);
    const wire = main.accessor.get(IWireService);
    vi.spyOn(wire, 'readRestoreChains').mockImplementation(() => {
      throw new Error('simulated replay read failure');
    });
    await expect(main.accessor.get(IAgentConversationUndoService).undo(1)).rejects.toThrow('simulated replay read failure');
    expect(dispatcher.restorePhase).toBe('failed');
    expect(main.accessor.get(IAgentCronService).list()).toEqual([]);

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: ErrorCode.SESSION_BUSY });
    const listed = await inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` });
    expect((listed.json() as Envelope)).toMatchObject({ code: ErrorCode.SESSION_BUSY });
  });

  it('rejects live cron deletion with 40931 on transient lock conflict without disabling later writes', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    const cron = main.accessor.get(IAgentCronService);
    const dispatcher = main.accessor.get(IEventDispatcher);
    const wirePath = main.accessor.get(IWireService).journalPath()!;
    const before = await readFile(wirePath, 'utf8');

    const locks = r.core.accessor.get(ISessionLockService);
    locks.release(sessionId);
    expect(locks.held(sessionId)).toBe(false);

    const originalHold = locks.hold.bind(locks);
    let occupiedByPeer = true;
    vi.spyOn(locks, 'hold').mockImplementation((sid, options) => {
      if (occupiedByPeer && sid === sessionId) throw sessionOccupiedError(sessionId);
      originalHold(sid, options);
    });

    const occupied = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((occupied.json() as Envelope)).toMatchObject({ code: ErrorCode.SESSION_OCCUPIED });
    expect(cron.getTask(oneShot.id)).toBeDefined();
    expect(await readFile(wirePath, 'utf8')).toBe(before);

    occupiedByPeer = false;
    const originalFlush = dispatcher.flush.bind(dispatcher);
    let heldDuringFlush = false;
    vi.spyOn(dispatcher, 'flush').mockImplementation(async () => {
      await originalFlush();
      locks.release(sessionId);
      heldDuringFlush = locks.held(sessionId);
    });

    const retried = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((retried.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(heldDuringFlush).toBe(true);
    expect(locks.held(sessionId)).toBe(false);
    expect(cron.list().map((task) => task.id)).toEqual([recurring.id]);
    expect(() => session.accessor.get(ISessionRunGate).begin()).not.toThrow();
    locks.release(sessionId);
  });

  it('rejects live cron deletion with 40932 when the live session wire is externally modified', async () => {
    const r = server as RunningServer;
    const { sessionId, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    const cron = main.accessor.get(IAgentCronService);
    const wire = main.accessor.get(IWireService);
    const wirePath = wire.journalPath()!;
    const before = await readFile(wirePath, 'utf8');

    vi.spyOn(wire, 'externallyModified').mockReturnValue(true);
    const stale = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((stale.json() as Envelope)).toMatchObject({ code: ErrorCode.SESSION_STALE });
    expect(cron.getTask(oneShot.id)).toBeDefined();
    expect(await readFile(wirePath, 'utf8')).toBe(before);
  });

  it('flushes pending live deletions before reporting a missing job on retry', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    const wirePath = main.accessor.get(IWireService).journalPath()!;
    const before = await readFile(wirePath, 'utf8');
    const telemetry = captureCronDeletedTelemetry();

    const storage = r.core.accessor.get(IFileSystemStorageService);
    const originalAppend = storage.append.bind(storage);
    let failWrites = true;
    vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
      if (failWrites && key === AGENT_WIRE_RECORD_KEY) {
        throw new StorageError(StorageErrors.codes.STORAGE_IO_FAILED, 'simulated disk full');
      }
      await originalAppend(scope, key, data, options);
    });

    const first = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((first.json() as Envelope).code).toBe(ErrorCode.PERSISTENCE_FAILURE);
    expect(telemetry).toEqual([]);
    expect(await readFile(wirePath, 'utf8')).toBe(before);

    const retry = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((retry.json() as Envelope).code).toBe(ErrorCode.PERSISTENCE_FAILURE);
    expect(telemetry).toEqual([]);

    failWrites = false;
    const recovered = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((recovered.json() as Envelope).code).toBe(ErrorCode.CRON_JOB_NOT_FOUND);

    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);
    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('serializes a cold journal delete that starts before main-agent creation on a live session', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const agents = session.accessor.get(IAgentLifecycleService);
    await agents.removeById?.(MAIN_AGENT_ID);
    expect(agents.handleOf(MAIN_AGENT_ID)).toBeUndefined();

    const appendLog = r.core.accessor.get(IAppendLogStore);
    let releaseFlush!: () => void;
    const flushGate = new Promise<void>((done) => { releaseFlush = done; });
    let enteredFlush!: () => void;
    const flushEntered = new Promise<void>((done) => { enteredFlush = done; });
    const originalFlushLog = appendLog.flushLog.bind(appendLog);
    vi.spyOn(appendLog, 'flushLog').mockImplementation(async (scope, key) => {
      if (key === AGENT_WIRE_RECORD_KEY) {
        enteredFlush();
        await flushGate;
      }
      await originalFlushLog(scope, key);
    });

    try {
      const deleting = inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
      await flushEntered;

      let createSettled = false;
      const creating = agents.create({ agentId: MAIN_AGENT_ID }).finally(() => { createSettled = true; });
      await Promise.resolve();
      await Promise.resolve();
      expect(createSettled).toBe(false);
      expect(agents.handleOf(MAIN_AGENT_ID)).toBeUndefined();

      releaseFlush();
      expect(((await deleting).json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
      await creating;

      const liveCron = agents.handleOf(MAIN_AGENT_ID)!.accessor.get(IAgentCronService);
      expect(liveCron.list().map((task) => task.id)).toEqual([recurring.id]);
    } finally {
      releaseFlush();
    }
  });

  it('keeps session cancel waiting on a main-agent creation queued behind a cold cron delete', async () => {
    const r = server as RunningServer;
    const { sessionId, oneShot } = await createSessionWithLiveTasks();
    const session = getLiveSessionById(r.core.accessor, sessionId)!;
    const agents = session.accessor.get(IAgentLifecycleService);
    await agents.removeById?.(MAIN_AGENT_ID);

    const appendLog = r.core.accessor.get(IAppendLogStore);
    let releaseFlush!: () => void;
    const flushGate = new Promise<void>((done) => { releaseFlush = done; });
    let enteredFlush!: () => void;
    const flushEntered = new Promise<void>((done) => { enteredFlush = done; });
    const originalFlushLog = appendLog.flushLog.bind(appendLog);
    vi.spyOn(appendLog, 'flushLog').mockImplementation(async (scope, key) => {
      if (key === AGENT_WIRE_RECORD_KEY) {
        enteredFlush();
        await flushGate;
      }
      await originalFlushLog(scope, key);
    });

    try {
      const deleting = inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
      await flushEntered;

      let createSettled = false;
      const creating = agents.create({ agentId: MAIN_AGENT_ID }).finally(() => { createSettled = true; });
      let cancelSettled = false;
      const cancelling = inject({
        method: 'POST',
        url: `/api/v1/sessions/${sessionId}:cancel`,
        payload: {},
      }).finally(() => { cancelSettled = true; });

      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(createSettled).toBe(false);
      expect(cancelSettled).toBe(false);

      releaseFlush();
      await deleting;
      await creating;
      expect(((await cancelling).json() as Envelope)).toMatchObject({ code: 0, data: { cancelled: false } });
      expect(createSettled).toBe(true);
    } finally {
      releaseFlush();
    }
  });

  it('reads and deletes cold-session cron jobs from wire.jsonl without resuming the session or creating agents', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const liveSnapshot = await listJobs(sessionId);

    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();

    const resumeSpy = vi.spyOn(manager, 'resume');
    const createAgentSpy = vi.spyOn(AgentLifecycleService.prototype, 'create');
    const telemetry = captureCronDeletedTelemetry();

    const coldSnapshot = await listJobs(sessionId);
    expect(coldSnapshot).toEqual(liveSnapshot);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(createAgentSpy).not.toHaveBeenCalled();

    const missing = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/01J00000000000000000000000` });
    expect((missing.json() as Envelope).code).toBe(ErrorCode.CRON_JOB_NOT_FOUND);

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(telemetry).toEqual([{ sessionId, task_id: oneShot.id }]);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(createAgentSpy).not.toHaveBeenCalled();

    const afterColdDelete = await listJobs(sessionId);
    expect(afterColdDelete.jobs.map((job) => job.id)).toEqual([recurring.id]);
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('repairs a torn cold wire tail before appending CronDelete so the deletion survives resume', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const resumeSpy = vi.spyOn(manager, 'resume');
    const createAgentSpy = vi.spyOn(AgentLifecycleService.prototype, 'create');
    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    await appendFile(wirePath, '{"type":"cron.add","task":', 'utf8');

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(createAgentSpy).not.toHaveBeenCalled();
    await expect(readFile(`${wirePath}.bak`, 'utf8')).resolves.toContain('{"type":"cron.add","task":');

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('rewrites a cold journal whose final complete record lacks a trailing newline before deleting', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    const original = await readFile(wirePath, 'utf8');
    expect(original.endsWith('\n')).toBe(true);
    await writeFile(wirePath, original.slice(0, -1), 'utf8');

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();

    const rewritten = await readFile(wirePath, 'utf8');
    expect(rewritten.endsWith('\n')).toBe(true);
    const records = rewritten.trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records.at(-1)).toMatchObject({ type: 'cron.delete', ids: [oneShot.id] });

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it.each([
    {
      label: 'missing trailing newline',
      mutate: async (wirePath: string): Promise<void> => {
        const original = await readFile(wirePath, 'utf8');
        await writeFile(wirePath, original.slice(0, -1), 'utf8');
      },
    },
    {
      label: 'torn trailing record',
      mutate: async (wirePath: string): Promise<void> => {
        await appendFile(wirePath, '{"type":"cron.add","task":', 'utf8');
      },
    },
  ])('keeps cold cron reads and retries working after a failed rewrite ($label)', async ({ mutate }) => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    await mutate(wirePath);
    const before = await readFile(wirePath, 'utf8');
    const telemetry = captureCronDeletedTelemetry();

    const storage = r.core.accessor.get(IFileSystemStorageService);
    const originalWrite = storage.write.bind(storage);
    let failWireRewrite = true;
    vi.spyOn(storage, 'write').mockImplementation(async (scope, key, data, options) => {
      if (failWireRewrite && key === AGENT_WIRE_RECORD_KEY) {
        throw new StorageError(StorageErrors.codes.STORAGE_IO_FAILED, 'simulated rewrite io failure');
      }
      await originalWrite(scope, key, data, options);
    });

    const failed = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((failed.json() as Envelope).code).toBe(ErrorCode.PERSISTENCE_FAILURE);
    expect(telemetry).toEqual([]);
    expect(await readFile(wirePath, 'utf8')).toBe(before);

    failWireRewrite = false;
    const stillListed = await listJobs(sessionId);
    expect(stillListed.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);

    const retried = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((retried.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(telemetry).toEqual([{ sessionId, task_id: oneShot.id }]);
    expect((await listJobs(sessionId)).jobs.map((job) => job.id)).toEqual([recurring.id]);

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('does not leave a failed cold append queued to flush after the session lock is released', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    const before = await readFile(wirePath, 'utf8');
    const telemetry = captureCronDeletedTelemetry();

    const storage = r.core.accessor.get(IFileSystemStorageService);
    const locks = r.core.accessor.get(ISessionLockService);
    const appendLog = r.core.accessor.get(IAppendLogStore);
    const originalAppend = storage.append.bind(storage);
    let failWireAppend = true;
    const appendSpy = vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
      if (failWireAppend && key === AGENT_WIRE_RECORD_KEY) {
        throw new StorageError(StorageErrors.codes.STORAGE_IO_FAILED, 'simulated cold append io failure');
      }
      await originalAppend(scope, key, data, options);
    });

    const failed = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((failed.json() as Envelope).code).toBe(ErrorCode.PERSISTENCE_FAILURE);
    expect(telemetry).toEqual([]);
    expect(locks.held(sessionId)).toBe(false);
    expect(await readFile(wirePath, 'utf8')).toBe(before);

    failWireAppend = false;
    appendSpy.mockClear();

    const originalLease = locks.lease.bind(locks);
    let occupiedByPeer = true;
    vi.spyOn(locks, 'lease').mockImplementation((sid) => {
      if (occupiedByPeer && sid === sessionId) throw sessionOccupiedError(sessionId);
      return originalLease(sid);
    });

    const stillListed = await listJobs(sessionId);
    expect(stillListed.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);
    await appendLog.flush();
    expect(appendSpy).not.toHaveBeenCalled();
    expect(await readFile(wirePath, 'utf8')).toBe(before);

    const occupied = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((occupied.json() as Envelope).code).toBe(ErrorCode.SESSION_OCCUPIED);
    expect(appendSpy).not.toHaveBeenCalled();
    expect(await readFile(wirePath, 'utf8')).toBe(before);

    occupiedByPeer = false;
    const retried = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((retried.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(telemetry).toEqual([{ sessionId, task_id: oneShot.id }]);
    expect((await listJobs(sessionId)).jobs.map((job) => job.id)).toEqual([recurring.id]);

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);

    const liveDelete = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${recurring.id}` });
    expect((liveDelete.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(resumedMain.accessor.get(IAgentCronService).list()).toEqual([]);
  });

  it('migrates headerless pre-1.5 wire records when prepending metadata on cold delete', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const resumeSpy = vi.spyOn(manager, 'resume');
    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    const lines = (await readFile(wirePath, 'utf8')).trimEnd().split('\n');
    expect((JSON.parse(lines[0]!) as { type: string }).type).toBe('metadata');
    const legacyGoal = JSON.stringify({ type: 'goal.create', goalId: 'g-legacy', objective: 'legacy', completionCriterion: 'done', time: 1234 });
    await writeFile(wirePath, `${[legacyGoal, ...lines.slice(1)].join('\n')}\n`, 'utf8');

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(resumeSpy).not.toHaveBeenCalled();

    const rewritten = (await readFile(wirePath, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rewritten[0]).toMatchObject({ type: 'metadata', protocol_version: '1.5' });
    expect(rewritten[1]).toMatchObject({ type: 'goal.create', goalId: 'g-legacy', wallClockResumedAt: 1234 });

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('stamps repaired legacy journals with the migrated wire version so resume does not migrate twice', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const resumeSpy = vi.spyOn(manager, 'resume');
    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    const lines = (await readFile(wirePath, 'utf8')).trimEnd().split('\n');
    const legacyHeader = JSON.stringify({ type: 'metadata', protocol_version: '1.0', created_at: 1 });
    const legacyMessage = JSON.stringify({
      type: 'context.append_message',
      message: {
        role: 'assistant',
        content: [],
        toolCalls: [
          { type: 'function', id: 'call_legacy_bash', function: { name: 'Bash', arguments: '{"command":"pwd"}' } },
        ],
      },
    });
    await writeFile(wirePath, `${[legacyHeader, legacyMessage, ...lines.slice(1)].join('\n')}\n{"type":"cron.add","task":`, 'utf8');

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();

    const rewritten = (await readFile(wirePath, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rewritten[0]).toMatchObject({ type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5' });
    expect(rewritten[1]).toMatchObject({
      type: 'context.append_message',
      message: { toolCalls: [{ type: 'function', id: 'call_legacy_bash', name: 'Bash', arguments: '{"command":"pwd"}' }] },
    });

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('rejects incompatible or malformed cold wire metadata before folding or reporting a missing job', async () => {
    const r = server as RunningServer;
    const { sessionId } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const resumeSpy = vi.spyOn(manager, 'resume');
    const createAgentSpy = vi.spyOn(AgentLifecycleService.prototype, 'create');
    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    const sourceWire = await readFile(wirePath, 'utf8');
    expect(sourceWire).toContain('"min_protocol_version":"1.5"');

    await writeFile(
      wirePath,
      sourceWire
        .replace('"protocol_version":"1.5"', '"protocol_version":"9.9"')
        .replace('"min_protocol_version":"1.5"', '"min_protocol_version":"9.9"'),
      'utf8',
    );
    const incompatibleGet = await inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` });
    expect((incompatibleGet.json() as Envelope).code).toBe(ErrorCode.WIRE_VERSION_TOO_LOW);
    const incompatibleMissingDelete = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/01J00000000000000000000000` });
    expect((incompatibleMissingDelete.json() as Envelope).code).toBe(ErrorCode.WIRE_VERSION_TOO_LOW);

    const lines = sourceWire.trimEnd().split('\n');
    lines[0] = JSON.stringify({ type: 'metadata', protocol_version: 42 });
    await writeFile(wirePath, `${lines.join('\n')}\n`, 'utf8');
    const malformedGet = await inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` });
    expect((malformedGet.json() as Envelope).code).toBe(ErrorCode.INTERNAL_ERROR);
    expect((malformedGet.json() as Envelope).msg).toContain('Agent wire metadata is malformed');
    const malformedDelete = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/01J00000000000000000000000` });
    expect((malformedDelete.json() as Envelope).code).toBe(ErrorCode.INTERNAL_ERROR);

    expect(getLiveSessionById(r.core.accessor, sessionId)).toBeUndefined();
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(createAgentSpy).not.toHaveBeenCalled();
  });

  it('skips non-wire JSON lines before selecting cold wire metadata for version checks', async () => {
    const r = server as RunningServer;
    const { sessionId, recurring, oneShot } = await createSessionWithLiveTasks();
    const summary = await r.core.accessor.get(ISessionIndex).get(sessionId);
    const manager = r.core.accessor.get(ISessionManager);
    await manager.close(sessionId);

    const wirePath = join(home, 'sessions', summary!.workspaceId, sessionId, 'agents', MAIN_AGENT_ID, 'wire.jsonl');
    const sourceWire = await readFile(wirePath, 'utf8');
    const futureWire = `{}\n${sourceWire
      .replace('"protocol_version":"1.5"', '"protocol_version":"9.9"')
      .replace('"min_protocol_version":"1.5"', '"min_protocol_version":"9.9"')}`;
    await writeFile(wirePath, futureWire, 'utf8');

    const incompatibleGet = await inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/cron` });
    expect((incompatibleGet.json() as Envelope).code).toBe(ErrorCode.WIRE_VERSION_TOO_LOW);
    const incompatibleDelete = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((incompatibleDelete.json() as Envelope).code).toBe(ErrorCode.WIRE_VERSION_TOO_LOW);
    await expect(readFile(wirePath, 'utf8')).resolves.toBe(futureWire);

    await writeFile(wirePath, `{}\n${sourceWire}`, 'utf8');
    const listed = await listJobs(sessionId);
    expect(listed.jobs.map((job) => job.id)).toEqual([recurring.id, oneShot.id]);

    const deleted = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/${oneShot.id}` });
    expect((deleted.json() as Envelope)).toMatchObject({ code: 0, data: { deleted: true } });
    expect((await listJobs(sessionId)).jobs.map((job) => job.id)).toEqual([recurring.id]);

    const resumed = await resumeSessionById(r.core.accessor, sessionId);
    const resumedMain = resumed!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!;
    expect(resumedMain.accessor.get(IAgentCronService).list().map((task) => task.id)).toEqual([recurring.id]);
  });

  it('returns 40401 for missing sessions, 40001 for malformed job ids, and no longer exposes write/trigger routes', async () => {
    const { sessionId, recurring } = await createSessionWithLiveTasks();

    const missingSession = await inject({ method: 'GET', url: '/api/v1/sessions/missing/cron' });
    expect((missingSession.json() as Envelope).code).toBe(40401);

    const missingDelete = await inject({ method: 'DELETE', url: '/api/v1/sessions/missing/cron/01J00000000000000000000000' });
    expect((missingDelete.json() as Envelope).code).toBe(40401);

    const badId = await inject({ method: 'DELETE', url: `/api/v1/sessions/${sessionId}/cron/not-a-job` });
    expect((badId.json() as Envelope).code).toBe(40001);

    const createRes = await inject({ method: 'POST', url: `/api/v1/sessions/${sessionId}/cron`, payload: { cron: '0 9 * * *', prompt: 'x' } });
    expect((createRes.json() as Envelope).code).not.toBe(0);

    const triggerRes = await inject({ method: 'POST', url: `/api/v1/sessions/${sessionId}/cron/${recurring.id}/trigger` });
    expect((triggerRes.json() as Envelope).code).not.toBe(0);
  });
});
