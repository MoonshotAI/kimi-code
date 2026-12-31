import { EnvironmentRegistry } from '#/environment/environmentRegistry';
import { IEnvironmentService } from '#/app/environment/environment';

import { describe, expect, it, vi } from 'vitest';

import type { ServiceIdentifier, ServicesAccessor } from '#/_base/di/instantiation';
import type { ISessionScopeHandle } from '#/_base/di/scope';
import { Emitter, Event } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IProjectService } from '#/app/project/project';
import type { IConfigService } from '#/app/config/config';
import { IEventService } from '#/app/event/event';
import { ISessionManager, type UnguardedSessionLifecycle } from '#/app/sessionManager/sessionManager';
import { SessionManager } from '#/app/sessionManager/sessionManagerService';
import { noopTelemetryService } from '#/app/telemetry/telemetry';
import { EnvironmentDeclarationService } from '#/app/environmentDeclaration/environmentDeclarationService';
import {
  ISessionIndex,
  ISessionIndexMirror,
  type SessionSummary,
} from '#/app/sessionIndex/sessionIndex';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import type { SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import {
  setSessionArchived,
  setSessionArchivedBatch,
} from '#/project/sessionLifecycle/coldSessionArchive';
import { patchSessionMetadata } from '#/project/sessionLifecycle/sessionMetadataPatch';
import type { SessionCreatedEvent } from '#/project/sessionLifecycle/sessionLifecycle';
import type { SessionLifecycleService } from '#/project/sessionLifecycle/sessionLifecycleService';
import type { ProjectInstance } from '#/project/projectInstance/projectInstance';
import type { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';

function accessor(
  entries: ReadonlyArray<readonly [ServiceIdentifier<unknown>, unknown]>,
): ServicesAccessor {
  return {
    get<T>(id: ServiceIdentifier<T>): T {
      for (const [key, value] of entries) {
        if (key === id) return value as T;
      }
      throw new Error(`Unexpected service request: ${String(id)}`);
    },
  };
}

const summary: SessionSummary = {
  id: 's1',
  projectId: 'wd',
  cwd: '/workspace',
  createdAt: 1,
  updatedAt: 1,
  archived: false,
};

interface ColdPathOptions {
  readonly storeGet: (scope: string, key: string) => Promise<SessionMeta | undefined>;
  readonly indexSummary?: SessionSummary;
  readonly onMirrorRecord?: (recorded: SessionSummary) => void;
  readonly onStoreSet?: (scope: string, key: string, value: unknown) => void;
  readonly onStoreDelete?: (scope: string, key: string) => void;
  readonly resumeError?: Error;
  readonly onDrainSession?: (sessionId: string) => void;
  readonly manager?: ISessionManager;
}

function coldPathAccessor(options: ColdPathOptions): ServicesAccessor {
  return accessor([
    [
      ISessionManager,
      options.manager ?? {
        withLifecycleSerialization: <T>(
          _id: string,
          work: (unguarded: UnguardedSessionLifecycle) => Promise<T>,
        ): Promise<T> => work({ archive: async () => {}, restore: async () => undefined, closeForHandoff: async () => {}, resume: async () => undefined }),
        whenResumeSettled: async () => {
          if (options.resumeError !== undefined) throw options.resumeError;
        },
        get: () => undefined,
      },
    ],
    [ISessionIndex, { get: async () => options.indexSummary ?? summary }],
    [IBootstrapService, { scope: () => 'sessions' }],
    [
      IAtomicDocumentStore,
      {
        get: (scope: string, key: string) => options.storeGet(scope, key),
        set: async (scope: string, key: string, value: unknown) => {
          options.onStoreSet?.(scope, key, value);
        },
        delete: async (scope: string, key: string) => {
          options.onStoreDelete?.(scope, key);
        },
      },
    ],
    [
      ISessionIndexMirror,
      { record: (recorded: SessionSummary) => options.onMirrorRecord?.(recorded) },
    ],
    [IEventService, { publish: () => {} }],
    [ISessionLockService, new InMemorySessionLockService()],
    [IProjectService, { get: async () => ({ root: '/workspace' }) }],
    [IEnvironmentService, { drainSession: async (id: string) => options.onDrainSession?.(id) }],
  ]);
}

describe('setSessionArchivedBatch', () => {
  it('maps a metadata read failure to a per-item internal error, not not_found', async () => {
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({
        storeGet: async () => {
          throw new Error('disk on fire');
        },
      }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([{ id: 's1', ok: false, reason: 'error', message: 'disk on fire' }]);
  });

  it('maps a missing metadata document to not_found', async () => {
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({ storeGet: async () => undefined }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([
      { id: 's1', ok: false, reason: 'not_found', message: 'session s1 does not exist' },
    ]);
  });

  it.each([
    { archived: true, drained: ['s1'] },
    { archived: false, drained: [] },
  ])('ends what a reclaimed session left running only when archiving (archived: $archived)', async ({ archived, drained }) => {
    const seen: string[] = [];
    await setSessionArchivedBatch(
      coldPathAccessor({
        storeGet: async () => ({ id: 's1', createdAt: 1, updatedAt: 1, archived: !archived }),
        onDrainSession: (id) => { seen.push(id); },
      }),
      ['s1'],
      archived,
    );
    expect(seen).toEqual(drained);
  });

  it('mirrors the persisted metadata, not a stale index summary', async () => {
    const recorded: SessionSummary[] = [];
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({
        indexSummary: { ...summary, title: 'stale', lastPrompt: 'stale-p', updatedAt: 1 },
        storeGet: async () => ({
          id: 's1',
          title: 'fresh',
          lastPrompt: 'fresh-p',
          createdAt: 1,
          updatedAt: 9,
          archived: false,
        }),
        onMirrorRecord: (r) => recorded.push(r),
      }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([{ id: 's1', ok: true }]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      projectId: 'wd',
      title: 'fresh',
      lastPrompt: 'fresh-p',
      updatedAt: 9,
      archived: true,
    });
    expect(typeof recorded[0]?.archivedAt).toBe('number');
  });

  it('preserves clientKind and visibility when archiving a cold session', async () => {
    const recorded: SessionSummary[] = [];
    const written: SessionMeta[] = [];
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({
        storeGet: async () => ({
          id: 's1',
          createdAt: 1,
          updatedAt: 9,
          archived: false,
          clientKind: 'cli',
          visibility: ['cli', 'vscode', 'acp'],
        }),
        onMirrorRecord: (r) => recorded.push(r),
        onStoreSet: (_scope, _key, value) => written.push(value as SessionMeta),
      }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([{ id: 's1', ok: true }]);
    expect(recorded[0]).toMatchObject({
      archived: true,
      clientKind: 'cli',
      visibility: ['cli', 'vscode', 'acp'],
    });
    expect(written[0]).toMatchObject({
      archived: true,
      clientKind: 'cli',
      visibility: ['cli', 'vscode', 'acp'],
    });
  });

  it('indexes the directory the session works in, not the repository it was created from', async () => {
    const recorded: SessionSummary[] = [];
    await setSessionArchivedBatch(
      coldPathAccessor({
        indexSummary: { ...summary, cwd: '/wt/a' },
        storeGet: async () => ({
          id: 's1',
          cwd: '/workspace',
          environmentCwd: '/wt/a',
          createdAt: 1,
          updatedAt: 1,
          archived: false,
        }),
        onMirrorRecord: (r) => recorded.push(r),
      }),
      ['s1'],
      true,
    );

    expect(recorded).toMatchObject([{ cwd: '/wt/a', archived: true }]);
  });

  it('normalizes legacy v1 metadata before persisting and mirroring', async () => {
    const recorded: SessionSummary[] = [];
    const written: unknown[] = [];
    const legacy = {
      workDir: '/workspace',
      customTitle: 'legacy title',
      createdAt: '2026-07-21T19:40:00.000Z',
      updatedAt: '2026-07-22T02:00:00.000Z',
      archived: false,
    } as unknown as SessionMeta;
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({
        storeGet: async () => legacy,
        onMirrorRecord: (r) => recorded.push(r),
        onStoreSet: (_scope, _key, value) => written.push(value),
      }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([{ id: 's1', ok: true }]);

    const rec = recorded[0];
    expect(rec?.title).toBe('legacy title');
    expect(rec?.updatedAt).toBe(Date.parse('2026-07-22T02:00:00.000Z'));

    const persisted = written[0] as Record<string, unknown>;
    expect(persisted['version']).toBe(2);
    expect(typeof persisted['updatedAt']).toBe('number');
    expect(persisted['customTitle']).toBeUndefined();
    expect(persisted['isCustomTitle']).toBe(true);
  });

  it('cold-classifies the item when a concurrent resume failed', async () => {
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({
        storeGet: async () => ({ id: 's1', createdAt: 1, updatedAt: 2, archived: false }),
        resumeError: new Error('resume boom'),
      }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([{ id: 's1', ok: true }]);
  });

  it('reads and migrates the legacy session-meta location before answering not_found', async () => {
    const written: Array<{ scope: string; value: unknown }> = [];
    const deleted: string[] = [];
    const meta: SessionMeta = { id: 's1', createdAt: 1, updatedAt: 2, archived: false };
    const outcomes = await setSessionArchivedBatch(
      coldPathAccessor({
        storeGet: async (scope) => (scope.endsWith('/session-meta') ? meta : undefined),
        onStoreSet: (scope, _key, value) => written.push({ scope, value }),
        onStoreDelete: (scope) => deleted.push(scope),
      }),
      ['s1'],
      true,
    );
    expect(outcomes).toEqual([{ id: 's1', ok: true }]);
    expect(written).toHaveLength(1);
    expect(written[0]?.scope.endsWith('/session-meta')).toBe(false);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.endsWith('/session-meta')).toBe(true);
  });
});

function sessionManagerResuming(sessionId: string): SessionManager {
  const handle = { id: sessionId } as unknown as ISessionScopeHandle;
  const didCreate = new Emitter<SessionCreatedEvent>();
  const controller = {
    onWillCreateSession: Event.None,
    onDidCreateSession: didCreate.event,
    onWillCloseSession: Event.None,
    onDidCloseSession: Event.None,
    onDidArchiveSession: Event.None,
    onDidForkSession: Event.None,
    resume: async () => {
      didCreate.fire({ sessionId, handle, source: 'startup' });
      return handle;
    },
    dispose: () => {},
  } as unknown as SessionLifecycleService;
  const workspace = {
    id: summary.projectId,
    program: { sessionControllerGeneration: 'generation-1', createSessionController: () => controller },
  } as unknown as ProjectInstance;
  const environments = new EnvironmentRegistry() as unknown as IEnvironmentService;
  return new SessionManager(
    {
      acquire: async () => ({ instance: workspace, dispose: () => {} }),
      get: () => workspace,
    } as unknown as IProjectInstanceManager,
    { get: async () => summary } as unknown as ISessionIndex,
    new EnvironmentDeclarationService(
      { _serviceBrand: undefined, ready: Promise.resolve(), assertValid: () => {}, get: () => undefined } as unknown as IConfigService,
      { _serviceBrand: undefined, warn: () => {}, info: () => {}, error: () => {} } as unknown as ILogService,
    ),
    environments,
    {
      _serviceBrand: undefined,
      stat: async () => ({ isFile: false, isDirectory: true, size: 0 }),
      realpath: async (path: string) => path,
    } as unknown as IHostFileSystem,
    new InMemorySessionLockService(),
    noopTelemetryService,
  );
}

async function drainMicrotasks(ticks = 50): Promise<void> {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

describe('setSessionArchived', () => {
  it('finishes when a resume is queued behind it on the session lifecycle chain', async () => {
    const manager = sessionManagerResuming('s1');
    let releaseEarlierTransition!: () => void;
    const earlierTransition = manager.withLifecycleSerialization(
      's1',
      () => new Promise<void>((resolve) => {
        releaseEarlierTransition = resolve;
      }),
    );
    let archiveOutcome: string | undefined;
    void setSessionArchived(
      coldPathAccessor({
        manager,
        storeGet: async () => ({ id: 's1', createdAt: 1, updatedAt: 2, archived: false }),
      }),
      's1',
      true,
    ).then((outcome) => {
      archiveOutcome = outcome;
    });
    await drainMicrotasks();
    const resumed = manager.resume('s1');

    releaseEarlierTransition();
    await earlierTransition;

    await vi.waitFor(() => {
      expect(archiveOutcome).toBe('updated');
    });
    await expect(resumed).resolves.toMatchObject({ id: 's1' });
    manager.dispose();
  });
});

describe('patchSessionMetadata', () => {
  it('stores the local directories a patch moves a cold session to in forward-slash form', async () => {
    const written: unknown[] = [];
    const recorded: SessionSummary[] = [];
    const patched = await patchSessionMetadata(
      coldPathAccessor({
        storeGet: async () => ({ id: 's1', cwd: 'C:/repo', createdAt: 1, updatedAt: 1, archived: false }),
        onStoreSet: (_scope, _key, value) => written.push(value),
        onMirrorRecord: (r) => recorded.push(r),
      }),
      's1',
      () => ({ environmentCwd: 'C:\\repo\\.worktrees\\fix\\' }),
    );

    expect(patched).toMatchObject({ cwd: 'C:/repo', environmentCwd: 'C:/repo/.worktrees/fix' });
    expect(written).toEqual([expect.objectContaining({ environmentCwd: 'C:/repo/.worktrees/fix' })]);
    expect(recorded.at(-1)).toMatchObject({ cwd: 'C:/repo/.worktrees/fix', environmentCwd: 'C:/repo/.worktrees/fix' });
  });
});
