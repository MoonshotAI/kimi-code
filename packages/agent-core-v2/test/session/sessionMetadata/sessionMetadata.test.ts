import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createTestHome, deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { ServiceCollection } from '#/_base/di/serviceCollection';
import { TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { ErrorCodes } from '#/errors';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventService } from '#/app/event/event';
import type { Event2 } from '#/app/event/event2';
import { ISessionIndexMirror } from '#/app/sessionIndex/sessionIndex';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites, SessionMetadata } from '#/session/sessionMetadata/sessionMetadataService';
import { recordPromptVisibility } from '#/session/sessionMetadata/promptMetadata';
import { SessionMetaUpdated } from '#/session/sessionMetadata/sessionMetaEvents';
import { ISessionStateService } from '#/session/state/sessionState';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { SessionStateService } from '#/session/state/sessionStateService';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { ISessionAdmission } from '#/app/sessionAdmission/sessionAdmission';
import { SessionAdmissionService } from '#/app/sessionAdmission/sessionAdmissionService';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IProjectService, type Project } from '#/app/project/project';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { readSessionIndexEntries } from '#/app/project/projectAlias';

import { stubSessionIndexMirror } from '../../app/sessionIndex/stubs';
import { stubBootstrap } from '../../app/bootstrap/stubs';
import { stubLog } from '../../_base/log/stubs';

const META_SCOPE = 'sessions/wd_test/s1/session-meta';

function createFreshMetadata(ix: TestInstantiationService): SessionMetadata {
  return ix
    .createChild(new ServiceCollection([ISessionStateService, new SessionStateService()]))
    .createInstance(SessionMetadata);
}

function makeContext(): ISessionContext {
  return makeSessionContext({
    sessionId: 's1',
    workspaceId: 'wd_test',
    sessionDir: '/tmp/sessions/wd_test/s1',
    sessionScope: 'sessions/wd_test/s1',
    metaScope: META_SCOPE,
    cwd: '/tmp/sessions/wd_test/s1',
  });
}

function recordSessionMetaUpdates(): {
  readonly eventService: IEventService;
  readonly published: SessionMetaUpdated[];
} {
  const published: SessionMetaUpdated[] = [];
  const emitter = new Emitter<Event2>();
  return {
    published,
    eventService: {
      _serviceBrand: undefined,
      onDidPublish: emitter.event,
      publish: (event) => {
        published.push(event as SessionMetaUpdated);
      },
      subscribe: (handler) => emitter.event(handler),
    },
  };
}

describe('SessionMetadata', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let mirror: ReturnType<typeof stubSessionIndexMirror>;
  let track2: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    mirror = stubSessionIndexMirror();
    track2 = vi.fn();
    ix.stub(ITelemetryService, { ...noopTelemetryService, track2 } as ITelemetryService);
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap());
    ix.stub(ISessionContext, makeContext());
    ix.stub(ISessionProjectInfo, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      primaryByWorkspace: {},
      additionalDirs: [],
      onDidChange: () => ({ dispose: () => {} }),
    });
    ix.stub(ISessionIndexMirror, mirror);
    const locks = new InMemorySessionLockService();
    ix.stub(ISessionLockService, locks);
    ix.stub(ISessionAdmission, new SessionAdmissionService());
    ix.set(ISessionStateService, new SyncDescriptor(SessionStateService));
    ix.set(IFileSystemStorageService, new SyncDescriptor(InMemoryStorageService));
    ix.set(IAtomicDocumentStore, new SyncDescriptor(JsonAtomicDocumentStore));
    stubProjects();
    ix.set(IAppendLogStore, new SyncDescriptor(AppendLogStore));
    ix.set(ISessionMetadata, new SyncDescriptor(SessionMetadata));
  });

  afterEach(() => {
    disposables.dispose();
    vi.restoreAllMocks();
  });

  it('creates an initial document on first read', async () => {
    const meta = ix.get(ISessionMetadata);
    expect(await meta.read()).toMatchObject({
      id: 's1',
      archived: false,
      agents: {},
      custom: {},
    });
    expect((await meta.read()).createdAt).toBeGreaterThan(0);
  });

  it('keeps a new session in memory until its deferred writes are committed, then writes once', async () => {
    ix.stub(ISessionContext, { ...makeContext(), deferCreationWrites: true });
    const docs = ix.get(IAtomicDocumentStore);
    const set = vi.spyOn(docs, 'set');
    const meta = ix.get(ISessionMetadata);

    await meta.update({ custom: { a: 1 } }, { touchUpdatedAt: false });
    await meta.registerAgent('main', { homedir: '/tmp/sessions/wd_test/s1/agents/main', type: 'main' });
    expect(set).not.toHaveBeenCalled();
    expect(await docs.get(META_SCOPE, 'state.json')).toBeUndefined();
    expect(await meta.read()).toMatchObject({ custom: { a: 1 }, agents: { main: { type: 'main' } } });
    const mirroredBeforeCommit = mirror.recorded.length;

    await meta.commitDeferredWrites();

    expect(set).toHaveBeenCalledTimes(1);
    expect(await docs.get<SessionMeta>(META_SCOPE, 'state.json')).toMatchObject({
      id: 's1',
      custom: { a: 1 },
      agents: { main: { type: 'main' } },
    });
    expect(mirror.recorded.length).toBe(mirroredBeforeCommit + 1);

    await meta.update({ custom: { a: 2 } }, { touchUpdatedAt: false });
    await meta.commitDeferredWrites();
    expect(set).toHaveBeenCalledTimes(2);
    expect((await docs.get<SessionMeta>(META_SCOPE, 'state.json'))?.custom).toEqual({ a: 2 });
  });

  it('writes straight through when a deferring context opens a session that already has a document', async () => {
    await ix.get(ISessionMetadata).read();
    ix.stub(ISessionContext, { ...makeContext(), deferCreationWrites: true });
    const docs = ix.get(IAtomicDocumentStore);
    const set = vi.spyOn(docs, 'set');
    const reopened = createFreshMetadata(ix);

    await reopened.update({ custom: { a: 1 } }, { touchUpdatedAt: false });

    expect(set).toHaveBeenCalledTimes(1);
    expect((await docs.get<SessionMeta>(META_SCOPE, 'state.json'))?.custom).toEqual({ a: 1 });
    await reopened.commitDeferredWrites();
    expect(set).toHaveBeenCalledTimes(1);
  });

  it.each([
    { scenario: 'creates for a new session', existing: undefined },
    {
      scenario: 'migrates for an older document',
      existing: { id: 's1', version: 2, createdAt: 1700000000000, updatedAt: 1700000000000 },
    },
  ])('drains the document that loading $scenario', async ({ existing }) => {
    const store = ix.get(IAtomicDocumentStore);
    if (existing !== undefined) await store.set(META_SCOPE, 'state.json', existing);
    const set = store.set.bind(store);
    const reached = deferred();
    const release = deferred();
    const order: string[] = [];
    vi.spyOn(store, 'set').mockImplementation(async (scope, key, value) => {
      reached.resolve();
      await release.promise;
      await set(scope, key, value);
      order.push('written');
    });
    ix.get(ISessionMetadata);
    await reached.promise;
    const drained = drainSessionMetadataWrites().then(() => order.push('drained'));
    release.resolve();
    await drained;

    expect(order).toEqual(['written', 'drained']);
  });

  it('writes clientKind and visibility on initial creation and mirrors them', async () => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'vscode' }));
    const meta = ix.get(ISessionMetadata);
    expect(await meta.read()).toMatchObject({
      clientKind: 'vscode',
      visibility: ['vscode'],
    });
    expect(mirror.recorded.at(-1)).toMatchObject({
      clientKind: 'vscode',
      visibility: ['vscode'],
    });
  });

  it('does not backfill clientKind or visibility when reading or updating a legacy document', async () => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'cli' }));
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      agents: {},
      custom: {},
    });
    const meta = ix.get(ISessionMetadata);
    await meta.update({ title: 'legacy' });
    const read = await meta.read();
    expect(read.clientKind).toBeUndefined();
    expect(read.visibility).toBeUndefined();
    expect(mirror.recorded.at(-1)?.clientKind).toBeUndefined();
    expect(mirror.recorded.at(-1)?.visibility).toBeUndefined();
  });

  function stubProjects(initialVisibility?: readonly ('cli' | 'vscode' | 'acp' | 'desktop')[]) {
    const calls: { id: string; clientKinds: readonly string[] }[] = [];
    let project: Project = {
      id: 'wd_test',
      root: '/tmp/project',
      name: 'project',
      kind: 'implicit',
      additionalDirs: [],
      createdAt: 1,
      lastOpenedAt: 1,
      clientKind: 'cli',
      visibility: initialVisibility,
    };
    ix.stub(IProjectService, {
      _serviceBrand: undefined,
      get: async (id: string) => (id === project.id ? project : undefined),
      addVisibleClients: async (id: string, clientKinds: readonly ('cli' | 'vscode' | 'acp' | 'desktop')[]) => {
        if (project.visibility !== undefined) {
          const merged = [...new Set([...project.visibility, ...clientKinds])];
          if (merged.length !== project.visibility.length) {
            calls.push({ id, clientKinds });
            project = { ...project, visibility: merged };
          }
        }
        return project;
      },
    });
    return { calls, current: () => project };
  }

  it('addVisibleClients widens state.json, mirror, session_index.jsonl, and parent project without touching updatedAt', async () => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'cli' }));
    const projects = stubProjects(['cli']);
    const meta = ix.get(ISessionMetadata);
    const before = await meta.read();
    expect(before.visibility).toEqual(['cli']);

    const widened = await meta.addVisibleClients(['desktop']);
    expect(widened).toEqual(['cli', 'desktop']);

    const after = await meta.read();
    expect(after.visibility).toEqual(['cli', 'desktop']);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(mirror.recorded.at(-1)?.visibility).toEqual(['cli', 'desktop']);

    const onDisk = await ix.get(IAtomicDocumentStore).get<SessionMeta>(META_SCOPE, 'state.json');
    expect(onDisk?.visibility).toEqual(['cli', 'desktop']);

    const entries = await readSessionIndexEntries(ix.get(IFileSystemStorageService));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      sessionId: 's1',
      workDir: makeContext().cwd,
      projectRoot: '/tmp/project',
      clientKind: 'cli',
      visibility: ['cli', 'desktop'],
    });
    expect(projects.calls).toEqual([{ id: 'wd_test', clientKinds: ['desktop'] }]);
    expect(projects.current().visibility).toEqual(['cli', 'desktop']);

    expect(await meta.addVisibleClients(['desktop', 'cli'])).toBeUndefined();
    expect(await readSessionIndexEntries(ix.get(IFileSystemStorageService))).toHaveLength(1);
    expect(projects.calls).toHaveLength(1);
  });

  it('addVisibleClients repairs the parent project even when the session already contains the target visibility', async () => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'cli' }));
    let failProjectWrite = true;
    let project: Project = {
      id: 'wd_test',
      root: '/tmp/project',
      name: 'project',
      kind: 'implicit',
      additionalDirs: [],
      createdAt: 1,
      lastOpenedAt: 1,
      clientKind: 'cli',
      visibility: ['cli'],
    };
    ix.stub(IProjectService, {
      _serviceBrand: undefined,
      get: async () => project,
      addVisibleClients: async (_id: string, clientKinds: readonly ('cli' | 'vscode' | 'acp' | 'desktop')[]) => {
        if (failProjectWrite) throw new Error('projects.json write failed');
        project = { ...project, visibility: [...new Set([...(project.visibility ?? []), ...clientKinds])] };
        return project;
      },
    });
    const meta = ix.get(ISessionMetadata);
    await meta.ready;

    await expect(meta.addVisibleClients(['desktop'])).rejects.toThrow('projects.json write failed');
    expect((await meta.read()).visibility).toEqual(['cli']);

    failProjectWrite = false;
    expect(await meta.addVisibleClients(['desktop'])).toEqual(['cli', 'desktop']);
    expect(project.visibility).toEqual(['cli', 'desktop']);

    project = { ...project, visibility: ['cli'] };
    expect(await meta.addVisibleClients(['desktop'])).toBeUndefined();
    expect(project.visibility).toEqual(['cli', 'desktop']);
    expect(await readSessionIndexEntries(ix.get(IFileSystemStorageService))).toHaveLength(1);
  });

  it('addVisibleClients leaves unrestricted legacy sessions and already-visible desktop sessions untouched', async () => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'desktop' }));
    const projects = stubProjects();
    const meta = ix.get(ISessionMetadata);
    await meta.ready;

    expect(await meta.addVisibleClients(['cli'])).toBeUndefined();
    expect((await meta.read()).visibility).toEqual(['desktop', 'cli']);
    expect(await readSessionIndexEntries(ix.get(IFileSystemStorageService))).toHaveLength(0);
    expect(projects.calls).toHaveLength(0);
  });

  it('recordPromptVisibility widens visibility for the prompting client', async () => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'cli' }));
    stubProjects(['cli']);
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    const { eventService, published } = recordSessionMetaUpdates();

    await recordPromptVisibility({ metadata: meta, eventService, sessionId: 's1', clientKind: 'desktop' });
    expect((await meta.read()).visibility).toEqual(['cli', 'desktop']);
    expect(published.map((event) => event.payload.patch)).toEqual([{ visibility: ['cli', 'desktop'] }]);

    await recordPromptVisibility({ metadata: meta, eventService, sessionId: 's1', clientKind: 'desktop' });
    expect(published).toHaveLength(1);
  });

  it('loads the local directories of a document written with Windows backslashes in forward-slash form', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      cwd: 'C:\\repo\\app',
      environmentCwd: 'C:\\repo\\app-fix',
    });
    const meta = ix.get(ISessionMetadata);
    await meta.ready;

    expect(await meta.read()).toMatchObject({ cwd: 'C:/repo/app', environmentCwd: 'C:/repo/app-fix' });
    expect(meta.effectiveCwd).toBe('C:/repo/app-fix');
  });

  it('stores local directories patched in with Windows backslashes in forward-slash form', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    await meta.update({ cwd: 'C:\\repo\\app', environmentCwd: 'C:\\repo\\app-fix\\' });

    expect(await meta.read()).toMatchObject({ cwd: 'C:/repo/app', environmentCwd: 'C:/repo/app-fix' });
    expect(await ix.get(IAtomicDocumentStore).get(META_SCOPE, 'state.json')).toMatchObject({
      cwd: 'C:/repo/app',
      environmentCwd: 'C:/repo/app-fix',
    });
    expect(mirror.recorded.at(-1)).toMatchObject({ cwd: 'C:/repo/app-fix', environmentCwd: 'C:/repo/app-fix' });
  });

  it('ignores snapshot fields passed through the public metadata update patch', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    await meta.updateSnapshot({ organizationInstructions: 'ORGANIZATION' });

    await (meta.update as (patch: Record<string, unknown>) => Promise<void>)({
      title: 'renamed',
      snapshot: { organizationInstructions: 'TAMPERED' },
    });

    expect((await meta.read()).title).toBe('renamed');
    expect((await meta.read()).snapshot).toEqual({ organizationInstructions: 'ORGANIZATION' });
    expect(await ix.get(IAtomicDocumentStore).get<SessionMeta>(META_SCOPE, 'state.json')).toMatchObject({
      title: 'renamed',
      snapshot: { organizationInstructions: 'ORGANIZATION' },
    });
  });

  it('keeps the directories of a remote session document as written', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      cwd: 'C:\\repo\\app',
      environmentId: 'remote',
      environmentCwd: 'D:\\remote\\app',
    });
    const meta = ix.get(ISessionMetadata);
    await meta.ready;

    expect(await meta.read()).toMatchObject({ cwd: 'C:\\repo\\app', environmentCwd: 'D:\\remote\\app' });
  });

  it('retains the host cwd in metadata and the read model for a remote session', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    await meta.update({ environmentId: 'remote', environmentCwd: '/remote/project' });
    expect((await meta.read()).cwd).toBe(makeContext().cwd);
    expect(mirror.recorded.at(-1)).toMatchObject({ cwd: makeContext().cwd });
  });

  it('exposes the live effective cwd while preserving explicit and remote bindings', async () => {
    const primaryByWorkspace: Record<string, string> = { wd_test: '/old' };
    ix.stub(ISessionProjectInfo, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      primaryByWorkspace,
      additionalDirs: [],
      onDidChange: () => ({ dispose: () => {} }),
    });
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    expect(meta.effectiveCwd).toBe('/old');

    primaryByWorkspace['wd_test'] = '/new';
    expect(meta.effectiveCwd).toBe('/new');

    await meta.update({ environmentCwd: '/explicit' });
    expect(meta.effectiveCwd).toBe('/explicit');

    await meta.update({ environmentId: 'remote', environmentCwd: '/remote/project' });
    expect(meta.effectiveCwd).toBe(makeContext().cwd);
  });

  it('update merges fields and bumps updatedAt', async () => {
    const meta = ix.get(ISessionMetadata);
    const before = (await meta.read()).updatedAt;
    await new Promise((r) => setTimeout(r, 2));
    await meta.update({ title: 'hello' });

    const next = await meta.read();
    expect(next.title).toBe('hello');
    expect(next.updatedAt).toBeGreaterThanOrEqual(before);
  });

  it('update with touchUpdatedAt:false keeps the previous updatedAt', async () => {
    const meta = ix.get(ISessionMetadata);
    const before = (await meta.read()).updatedAt;
    await meta.update({ title: 'quiet' }, { touchUpdatedAt: false });

    const next = await meta.read();
    expect(next.title).toBe('quiet');
    expect(next.updatedAt).toBe(before);
  });

  it('setTitle / setArchived write through', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.setTitle('t');
    await meta.setArchived(true);
    expect(await meta.read()).toMatchObject({ title: 't', titleKind: 'custom', archived: true });
  });

  it('tracks session_renamed only when setTitle changes to a different non-empty title', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.setGeneratedTitleIfUncustomized('generated');
    await meta.setTitle('');
    await meta.setTitle('   ');
    expect(track2).not.toHaveBeenCalled();

    await meta.setTitle('first custom');
    await meta.setTitle('first custom');
    await meta.setTitle('second custom');
    expect(track2.mock.calls.filter(([event]) => event === 'session_renamed')).toEqual([
      ['session_renamed'],
      ['session_renamed'],
    ]);
  });

  it('sets a generated title while the metadata remains uncustomized', async () => {
    const meta = ix.get(ISessionMetadata);

    await expect(meta.setGeneratedTitleIfUncustomized('generated title')).resolves.toBe(true);
    await expect(meta.read()).resolves.toMatchObject({
      title: 'generated title',
      titleKind: 'generated',
    });
  });

  it('setTitle keeps updatedAt (rename must not reorder listings)', async () => {
    const meta = ix.get(ISessionMetadata);
    const before = (await meta.read()).updatedAt;
    await new Promise((r) => setTimeout(r, 2));
    await meta.setTitle('renamed');

    const next = await meta.read();
    expect(next.title).toBe('renamed');
    expect(next.updatedAt).toBe(before);
  });

  it('setArchived records archivedAt without touching updatedAt; restore clears it', async () => {
    const meta = ix.get(ISessionMetadata);
    const before = (await meta.read()).updatedAt;
    await new Promise((r) => setTimeout(r, 2));

    await meta.setArchived(true);
    const archived = await meta.read();
    expect(archived.archived).toBe(true);
    expect(archived.archivedAt).toBeGreaterThan(before);
    expect(archived.updatedAt).toBe(before);

    await meta.setArchived(false);
    const restored = await meta.read();
    expect(restored.archived).toBe(false);
    expect(restored.archivedAt).toBeUndefined();
    expect(restored.updatedAt).toBe(before);
  });

  it('registerAgent never bumps updatedAt — the agents map is structural', async () => {
    const meta = ix.get(ISessionMetadata);
    const before = (await meta.read()).updatedAt;
    await new Promise((r) => setTimeout(r, 2));
    await meta.registerAgent('main', { homedir: '/tmp/h', type: 'main' });

    const next = await meta.read();
    expect(next.agents?.['main']?.homedir).toBe('/tmp/h');
    expect(next.updatedAt).toBe(before);
  });

  it('an explicit patch.updatedAt always wins (fork inherits the source recency)', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.update({ title: 'fork', updatedAt: 1234 });

    const next = await meta.read();
    expect(next.title).toBe('fork');
    expect(next.updatedAt).toBe(1234);
  });

  it('reads a loaded document without the archived field as not-archived', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);
    expect(await meta.read()).toMatchObject({ id: 's1', archived: false });
  });

  it('mirrors a boolean archived to the read model even when the loaded document lacks the field', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    expect(mirror.recorded).toEqual([]);

    await meta.update({ title: 'x' });

    expect(mirror.recorded).toHaveLength(1);
    expect(mirror.recorded[0]).toMatchObject({ id: 's1', archived: false });
  });

  it('persists the authoritative document before recording to the mirror', async () => {
    const store = ix.get(IAtomicDocumentStore);
    const persistedAtRecord: Promise<Record<string, unknown> | undefined>[] = [];
    const baseRecord = mirror.record;
    mirror.record = (summary) => {
      persistedAtRecord.push(store.get<Record<string, unknown>>(META_SCOPE, 'state.json'));
      baseRecord(summary);
    };

    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    await meta.update({ title: 'durable-first' });

    expect(persistedAtRecord).toHaveLength(2);
    const [atCreate, atUpdate] = await Promise.all(persistedAtRecord);
    expect(atCreate).toMatchObject({ id: 's1', archived: false });
    expect(atUpdate).toMatchObject({ title: 'durable-first' });
  });

  it('a mirror failure degrades the read model but never fails the metadata mutation', async () => {
    mirror.record = () => {
      throw new Error('mirror down');
    };

    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    await meta.update({ title: 'still fine' });
    expect(await meta.read()).toMatchObject({ title: 'still fine' });

    const fresh = createFreshMetadata(ix);
    expect(await fresh.read()).toMatchObject({ title: 'still fine' });
  });

  it('persists across instances', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.update({ title: 'persisted' });

    const fresh = createFreshMetadata(ix);
    expect(await fresh.read()).toMatchObject({ id: 's1', title: 'persisted' });
  });

  it('backfills and persists missing agents/custom maps on a pre-fix document', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
    });

    const meta = ix.get(ISessionMetadata);
    expect(await meta.read()).toMatchObject({ agents: {}, custom: {} });

    const fresh = createFreshMetadata(ix);
    const healed = await fresh.read();
    expect(healed.agents).toEqual({});
    expect(healed.custom).toEqual({});
    expect(healed.updatedAt).toBe(1700000000000);
  });

  it('normalizes the legacy customTitle field before callers read metadata', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      customTitle: 'legacy title',
    });

    const meta = ix.get(ISessionMetadata);
    await expect(meta.read()).resolves.toMatchObject({
      title: 'legacy title',
      titleKind: 'custom',
    });

    const fresh = createFreshMetadata(ix);
    await expect(fresh.read()).resolves.toMatchObject({
      title: 'legacy title',
      titleKind: 'custom',
    });
  });

  it('trusts modern custom title state over a stale legacy customTitle', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      title: 'renamed title',
      isCustomTitle: true,
      customTitle: 'legacy custom title',
    });

    const meta = ix.get(ISessionMetadata);
    await expect(meta.read()).resolves.toMatchObject({
      title: 'renamed title',
      titleKind: 'custom',
    });

    await meta.update({ archived: true });
    const fresh = createFreshMetadata(ix);
    await expect(fresh.read()).resolves.toMatchObject({
      title: 'renamed title',
      titleKind: 'custom',
      archived: true,
    });
    const persisted = await store.get<Record<string, unknown>>(META_SCOPE, 'state.json');
    expect(persisted).toMatchObject({ isCustomTitle: true });
    expect(persisted).not.toHaveProperty('customTitle');
  });

  it('migrates a legacy non-custom title to replaceable title state', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      title: 'prompt title',
      isCustomTitle: false,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);

    await expect(meta.read()).resolves.toMatchObject({
      title: 'prompt title',
      titleKind: 'replaceable',
    });
    const persisted = await store.get<Record<string, unknown>>(META_SCOPE, 'state.json');
    expect(persisted).toMatchObject({
      title: 'prompt title',
      titleKind: 'replaceable',
      isCustomTitle: false,
    });
  });

  it('honors a legacy writer custom marker over the stale titleKind it left behind', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      title: '用户手工标题',
      titleKind: 'replaceable',
      isCustomTitle: true,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);
    await expect(meta.read()).resolves.toMatchObject({
      title: '用户手工标题',
      titleKind: 'custom',
    });

    const persisted = await store.get<Record<string, unknown>>(META_SCOPE, 'state.json');
    expect(persisted).toMatchObject({ titleKind: 'custom', isCustomTitle: true });

    const fresh = createFreshMetadata(ix);
    await expect(fresh.read()).resolves.toMatchObject({
      title: '用户手工标题',
      titleKind: 'custom',
    });
    await expect(fresh.setGeneratedTitleIfUncustomized('generated title')).resolves.toBe(false);
  });

  it('double-writes the derived isCustomTitle marker for v1 readers', async () => {
    const store = ix.get(IAtomicDocumentStore);
    const meta = ix.get(ISessionMetadata);

    await meta.setGeneratedTitleIfUncustomized('generated title');
    await expect(store.get<Record<string, unknown>>(META_SCOPE, 'state.json')).resolves.toMatchObject(
      { titleKind: 'generated', isCustomTitle: false },
    );

    await meta.setTitle('user title');
    await expect(store.get<Record<string, unknown>>(META_SCOPE, 'state.json')).resolves.toMatchObject(
      { titleKind: 'custom', isCustomTitle: true },
    );
  });

  it('does not downgrade a modern titleKind on a legacy false marker', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      title: 'generated title',
      titleKind: 'generated',
      isCustomTitle: false,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);
    await expect(meta.read()).resolves.toMatchObject({
      title: 'generated title',
      titleKind: 'generated',
    });
  });

  it.each([
    [{ isCustomTitle: true, titleKind: 'generated' as const }, 'custom'],
    [{ isCustomTitle: true, titleKind: 'replaceable' as const }, 'custom'],
    [{ isCustomTitle: true }, 'custom'],
    [{ isCustomTitle: false, titleKind: 'custom' as const }, 'custom'],
    [{ isCustomTitle: false, titleKind: 'generated' as const }, 'generated'],
    [{ isCustomTitle: false }, 'replaceable'],
    [{ titleKind: 'generated' as const }, 'generated'],
    [{ customTitle: 'legacy title' }, 'custom'],
    [{}, 'replaceable'],
  ])('normalizes title state %j to titleKind %s', async (fields, expectedKind) => {
    const store = ix.get(IAtomicDocumentStore);
    const title = 'customTitle' in fields ? undefined : 'some title';
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      ...(title === undefined ? {} : { title }),
      ...fields,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);
    expect((await meta.read()).titleKind).toBe(expectedKind);
  });

  it('migrates the title state once, not on every load', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      title: '用户手工标题',
      titleKind: 'replaceable',
      isCustomTitle: true,
      agents: {},
      custom: {},
    });

    const first = ix.get(ISessionMetadata);
    await first.ready;
    const setSpy = vi.spyOn(store, 'set');
    const fresh = createFreshMetadata(ix);
    await fresh.ready;

    expect(setSpy).not.toHaveBeenCalled();
    expect((await fresh.read()).titleKind).toBe('custom');
  });

  it('keeps a queued custom title when a generated title is enqueued afterward', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    const store = ix.get(IAtomicDocumentStore);
    const set = store.set.bind(store);
    let releaseWrite: (() => void) | undefined;
    let markWriteStarted: (() => void) | undefined;
    const writeStarted = new Promise<void>((resolve) => {
      markWriteStarted = resolve;
    });
    const writeReleased = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let shouldBlock = true;
    vi.spyOn(store, 'set').mockImplementation(async (scope, key, value) => {
      if (shouldBlock) {
        shouldBlock = false;
        markWriteStarted?.();
        await writeReleased;
      }
      await set(scope, key, value);
    });

    const priorWrite = meta.update({ lastPrompt: 'hello' });
    await writeStarted;
    const rename = meta.setTitle('user title');
    const generated = meta.setGeneratedTitleIfUncustomized('generated title');
    releaseWrite?.();

    await priorWrite;
    await rename;
    await expect(generated).resolves.toBe(false);
    await expect(meta.read()).resolves.toMatchObject({
      title: 'user title',
      titleKind: 'custom',
    });
  });

  it('leaves existing agents/custom maps untouched', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      agents: { main: { homedir: '/tmp/sessions/wd_test/s1/agents/main', type: 'main' } },
      custom: { cwd: '/tmp/work' },
    });

    const meta = ix.get(ISessionMetadata);
    expect(await meta.read()).toMatchObject({
      agents: { main: { homedir: '/tmp/sessions/wd_test/s1/agents/main', type: 'main' } },
      custom: { cwd: '/tmp/work' },
    });
  });

  it('fires onDidChangeMetadata with the changed keys after update', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    let fired = 0;
    let captured: { readonly changed: readonly string[] } | undefined;
    const sub = meta.onDidChangeMetadata((e) => {
      fired++;
      captured = e;
    });
    await meta.update({ title: 'x' });
    expect(fired).toBe(1);
    expect(captured).toEqual({ changed: ['title'] });
    sub.dispose();
  });

  it('preserves every concurrently registered agent', async () => {
    const meta = ix.get(ISessionMetadata);

    await Promise.all([
      meta.registerAgent('agent-0', {
        labels: { swarmItem: 'src/a.ts' },
      }),
      meta.registerAgent('agent-1', {
        labels: { swarmItem: 'src/b.ts' },
      }),
    ]);

    expect(Object.keys((await meta.read()).agents ?? {}).toSorted()).toEqual([
      'agent-0',
      'agent-1',
    ]);
  });

  it('treats re-registering an unchanged agent as a no-op', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.registerAgent('main', {
      homedir: '/tmp/sessions/wd_test/s1/agents/main',
      type: 'main',
      parentAgentId: undefined,
      forkedFrom: undefined,
      labels: undefined,
    });

    const before = (await meta.read()).updatedAt;
    await new Promise((r) => setTimeout(r, 2));

    let fired = 0;
    const sub = meta.onDidChangeMetadata(() => {
      fired++;
    });
    await meta.registerAgent('main', {
      homedir: '/tmp/sessions/wd_test/s1/agents/main',
      type: 'main',
      parentAgentId: undefined,
      forkedFrom: undefined,
      labels: undefined,
    });

    expect(fired).toBe(0);
    expect((await meta.read()).updatedAt).toBe(before);
    sub.dispose();
  });

  it('stays a no-op when re-registering against a persisted document', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      agents: {
        main: {
          homedir: '/tmp/sessions/wd_test/s1/agents/main',
          type: 'main',
          parentAgentId: null,
        },
      },
    });

    const meta = ix.get(ISessionMetadata);
    await meta.registerAgent('main', {
      homedir: '/tmp/sessions/wd_test/s1/agents/main',
      type: 'main',
      parentAgentId: undefined,
      forkedFrom: undefined,
      labels: undefined,
    });

    expect((await meta.read()).updatedAt).toBe(1700000000000);
  });

  it('updates changed fields on re-registration without bumping updatedAt', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.registerAgent('main', {
      homedir: '/tmp/sessions/wd_test/s1/agents/main',
      type: 'main',
    });
    const before = (await meta.read()).updatedAt;
    await new Promise((r) => setTimeout(r, 2));

    await meta.registerAgent('main', {
      homedir: '/tmp/sessions/wd_test/s1/agents/main',
      type: 'main',
      labels: { swarmItem: 'src/a.ts' },
    });

    const next = await meta.read();
    expect(next.agents?.['main']?.labels).toEqual({ swarmItem: 'src/a.ts' });
    expect(next.updatedAt).toBe(before);
  });

  it('records the fresh summary into the session index mirror on update', async () => {
    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    expect(mirror.recorded).toHaveLength(1);

    await meta.update({ title: 'mirrored' });

    expect(mirror.recorded).toHaveLength(2);
    expect(mirror.recorded[1]).toMatchObject({
      id: 's1',
      projectId: 'wd_test',
      title: 'mirrored',
      archived: false,
    });
    expect(mirror.recorded[1]?.updatedAt).toBe((await meta.read()).updatedAt);
  });

  it('does not re-record when loading an existing document', async () => {
    const store = ix.get(IAtomicDocumentStore);
    await store.set(META_SCOPE, 'state.json', {
      id: 's1',
      version: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      archived: false,
      agents: {},
      custom: {},
    });

    const meta = ix.get(ISessionMetadata);
    await meta.ready;
    expect(mirror.recorded).toEqual([]);

    await meta.setArchived(true);
    expect(mirror.recorded).toHaveLength(1);
    expect(mirror.recorded[0]?.archived).toBe(true);
  });

  it('re-reads state.json when the lock was re-acquired after an external write', async () => {
    const meta = ix.get(ISessionMetadata);
    const locks = ix.get(ISessionLockService);
    const store = ix.get(IAtomicDocumentStore);
    await meta.setTitle('mine');

    locks.release('s1');
    const current = await store.get<SessionMeta>(META_SCOPE, 'state.json');
    await store.set(META_SCOPE, 'state.json', {
      ...current!,
      title: 'theirs',
      updatedAt: Date.now(),
    });

    await meta.update({ lastPrompt: 'hello' });

    const persisted = await store.get<SessionMeta>(META_SCOPE, 'state.json');
    expect(persisted?.title).toBe('theirs');
    expect(persisted?.lastPrompt).toBe('hello');
  });

  it('holds an explicit lease while writing state.json', async () => {
    const meta = ix.get(ISessionMetadata);
    const locks = ix.get(ISessionLockService);
    const store = ix.get(IAtomicDocumentStore);
    await meta.read();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const realSet = store.set.bind(store);
    vi.spyOn(store, 'set').mockImplementation(async (...args: Parameters<typeof store.set>) => {
      await gate;
      return realSet(...args);
    });

    const writing = meta.setTitle('held');
    await vi.waitFor(() => {
      expect(store.set).toHaveBeenCalled();
    });
    locks.release('s1');
    expect(locks.held('s1')).toBe(true);
    release();
    await writing;
    expect(locks.held('s1')).toBe(false);
    expect((await meta.read()).title).toBe('held');
  });

  function pauseMetadataStep(step: 'refresh' | 'project visibility' | 'save') {
    const started = deferred();
    const resume = deferred();
    const pause = () => {
      started.resolve();
      return resume.promise;
    };
    const store = ix.get(IAtomicDocumentStore);
    if (step === 'refresh') {
      const get = store.get.bind(store);
      vi.spyOn(store, 'get').mockImplementationOnce(async (scope, key) => {
        const snapshot = await get(scope, key);
        await pause();
        return snapshot;
      });
    } else if (step === 'save') {
      const set = store.set.bind(store);
      vi.spyOn(store, 'set').mockImplementationOnce(async (...args) => {
        await pause();
        await set(...args);
      });
    } else {
      vi.spyOn(ix.get(IProjectService), 'addVisibleClients').mockImplementationOnce(async () => {
        await pause();
        return undefined;
      });
    }
    return { started: started.promise, resume: () => resume.resolve() };
  }

  it.each(['refresh', 'project visibility'] as const)('keeps ownership through %s even if the session goes idle', async (step) => {
    ix.stub(IBootstrapService, stubBootstrap('/tmp/kimi-home', {}, { clientKind: 'cli' }));
    const meta = ix.get(ISessionMetadata);
    const locks = ix.get(ISessionLockService);
    await meta.ready;
    locks.release('s1');
    const paused = pauseMetadataStep(step);
    const visibility = meta.addVisibleClients(['desktop']);
    try {
      await paused.started;
      locks.release('s1');
      expect(locks.held('s1')).toBe(true);
    } finally {
      paused.resume();
      await visibility;
    }
    expect(locks.held('s1')).toBe(false);
    expect((await createFreshMetadata(ix).read()).visibility).toEqual(['cli', 'desktop']);
  });

  it.each([false, true])('rejects an old read after another client takes over and renames the session (lock reacquired: %s)', async (reacquire) => {
    const home = await createTestHome('session-title');
    const bootstrap = stubBootstrap(home.dataDir);
    const locks = new SessionLockService(bootstrap, stubLog());
    const other = new SessionLockService(bootstrap, stubLog());
    ix.stub(ISessionLockService, locks);
    try {
      const meta = ix.get(ISessionMetadata);
      await meta.ready;
      const remote = disposables.add(ix.createChild(new ServiceCollection(
        [ISessionStateService, new SessionStateService()],
        [ISessionLockService, other],
      )).createInstance(SessionMetadata));
      await remote.ready;
      locks.release('s1');
      const paused = pauseMetadataStep('refresh');
      const archive = meta.setArchived(true);
      try {
        await paused.started;
        unlinkSync(join(home.dataDir, 'locks', 'sessions', 's1.lock'));
        other.hold('s1');
        await remote.setTitle('Chosen on the other client');
        other.release('s1');
        if (reacquire) locks.hold('s1');
      } finally {
        paused.resume();
      }
      await expect(archive).rejects.toMatchObject({ code: ErrorCodes.SESSION_STALE });
      const expected = { title: 'Chosen on the other client', titleKind: 'custom', archived: false };
      expect(await createFreshMetadata(ix).read()).toMatchObject(expected);
      await meta.setArchived(true);
      expect(await createFreshMetadata(ix).read()).toMatchObject({ ...expected, archived: true });
    } finally {
      locks.dispose();
      other.dispose();
      await home.remove();
    }
  });

  it('refreshes again after a failed read before saving a prompt over a remote rename', async () => {
    const meta = ix.get(ISessionMetadata);
    const locks = ix.get(ISessionLockService);
    const store = ix.get(IAtomicDocumentStore);
    await meta.ready;
    locks.release('s1');
    await createFreshMetadata(ix).setTitle('Chosen elsewhere');
    locks.release('s1');

    vi.spyOn(store, 'get').mockRejectedValueOnce(new Error('read failed'));
    const visibility = meta.addVisibleClients(['cli']);
    meta.applyPromptMetadata('My question');
    await expect(visibility).rejects.toThrow('read failed');
    await drainSessionMetadataWrites();

    const expected = { title: 'Chosen elsewhere', titleKind: 'custom', lastPrompt: 'My question' };
    expect(await meta.read()).toMatchObject(expected);
    expect(await createFreshMetadata(ix).read()).toMatchObject(expected);
    locks.release('s1');
    expect(locks.held('s1')).toBe(false);
  });

  describe('applyPromptMetadata', () => {
    it.each(['Follow up', undefined])('keeps the first title when a refresh overlaps a lastPrompt update to %s', async (lastPrompt) => {
      const meta = ix.get(ISessionMetadata);
      await meta.ready;
      ix.get(ISessionLockService).release('s1');
      const paused = pauseMetadataStep('refresh');
      const first = 'Count these boxes. '.repeat(12);
      const title = first.slice(0, 200);
      const updatedAt = (await meta.read()).updatedAt + 100;
      const visibility = meta.addVisibleClients(['cli']);
      try {
        await paused.started;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(updatedAt - 1);
        meta.applyPromptMetadata(first);
        clock.mockReturnValue(updatedAt);
        meta.applyPromptMetadata(lastPrompt);
        expect(await meta.read()).toMatchObject({ title, lastPrompt, updatedAt });
      } finally {
        paused.resume();
        await visibility;
        await drainSessionMetadataWrites();
      }

      const saved = await createFreshMetadata(ix).read();
      for (const state of [await meta.read(), mirror.recorded.at(-1), saved]) {
        expect(state).toMatchObject({ title, updatedAt });
        expect(state?.lastPrompt).toBe(lastPrompt);
      }
      expect(saved.titleKind).toBe('replaceable');
    });

    it.each([
      ['custom', 'New Session'],
      ['generated', 'Generated elsewhere'],
      ['replaceable', 'Earlier question elsewhere'],
    ] as const)('respects a stored %s title over an unsaved first prompt', async (titleKind, title) => {
      const meta = ix.get(ISessionMetadata);
      const stored = await meta.read();
      ix.get(ISessionLockService).release('s1');
      const updatedAt = stored.updatedAt + 1_000;
      await ix.get(IAtomicDocumentStore).set(META_SCOPE, 'state.json', {
        ...stored, title, titleKind, updatedAt, isCustomTitle: titleKind === 'custom',
      });

      vi.spyOn(Date, 'now').mockReturnValue(stored.updatedAt + 1);
      meta.applyPromptMetadata('First local question');
      meta.applyPromptMetadata('Second local question');
      await drainSessionMetadataWrites();

      const expected = { title, titleKind, updatedAt, lastPrompt: 'Second local question' };
      expect(await meta.read()).toMatchObject(expected);
      expect(await createFreshMetadata(ix).read()).toMatchObject(expected);
    });

    it('retires a prompt saved by another metadata write before a different client continues', async () => {
      const meta = ix.get(ISessionMetadata);
      const locks = ix.get(ISessionLockService);
      await meta.ready;
      vi.spyOn(ix.get(IAtomicDocumentStore), 'set').mockRejectedValueOnce(new Error('write failed'));
      meta.applyPromptMetadata('First question');
      await drainSessionMetadataWrites();
      locks.release('s1');
      await meta.setArchived(true);
      const remote = createFreshMetadata(ix);
      expect((await remote.read()).lastPrompt).toBe('First question');

      locks.release('s1');
      remote.applyPromptMetadata('Later question');
      await drainSessionMetadataWrites();
      locks.release('s1');
      await meta.setArchived(false);
      expect(await createFreshMetadata(ix).read()).toMatchObject({
        title: 'First question', lastPrompt: 'Later question', archived: false,
      });
    });

    it('keeps a prompt consumed during an earlier write across idle lock release', async () => {
      const meta = ix.get(ISessionMetadata);
      await meta.ready;
      const paused = pauseMetadataStep('save');
      meta.applyPromptMetadata('First question');
      try {
        await paused.started;
        meta.applyPromptMetadata('Later question');
        ix.get(ISessionLockService).release('s1');
      } finally {
        paused.resume();
        await drainSessionMetadataWrites();
      }
      expect(await createFreshMetadata(ix).read()).toMatchObject({
        title: 'First question', lastPrompt: 'Later question',
      });
    });

    it('keeps the first prompt visible while project visibility is still being saved', async () => {
      const meta = ix.get(ISessionMetadata);
      await meta.ready;
      ix.get(ISessionLockService).release('s1');
      const started = deferred();
      const finish = deferred();
      vi.spyOn(ix.get(IProjectService), 'addVisibleClients').mockImplementationOnce(async () => {
        started.resolve();
        await finish.promise;
        return undefined;
      });

      const updatedAt = (await meta.read()).updatedAt + 100;
      const visibility = meta.addVisibleClients(['cli']);
      vi.spyOn(Date, 'now').mockReturnValueOnce(updatedAt);
      meta.applyPromptMetadata('Count the boxes');
      const expected = {
        title: 'Count the boxes',
        lastPrompt: 'Count the boxes',
        updatedAt,
      };
      try {
        await started.promise;
        expect(await meta.read()).toMatchObject(expected);
      } finally {
        finish.resolve();
        await visibility;
        await drainSessionMetadataWrites();
      }
      expect(await meta.read()).toMatchObject(expected);
    });

    it('does not replay a saved prompt over a later turn from another client', async () => {
      const meta = ix.get(ISessionMetadata);
      const store = ix.get(IAtomicDocumentStore);
      await meta.ready;
      meta.applyPromptMetadata('My prompt');
      await drainSessionMetadataWrites();
      ix.get(ISessionLockService).release('s1');
      const newer = { title: 'Renamed elsewhere', titleKind: 'custom', lastPrompt: 'Their prompt' };
      await store.set(META_SCOPE, 'state.json', { ...(await meta.read()), ...newer });

      await meta.addVisibleClients(['cli']);
      expect(await meta.read()).toMatchObject(newer);
    });

    it('derives a title and preserves a later custom title from another client', async () => {
      const meta = ix.get(ISessionMetadata);
      const locks = ix.get(ISessionLockService);
      const store = ix.get(IAtomicDocumentStore);
      await meta.ready;

      expect(meta.applyPromptMetadata('first prompt')).toEqual({
        lastPrompt: 'first prompt',
        title: 'first prompt',
        titleKind: 'replaceable',
      });
      await drainSessionMetadataWrites();
      expect(await store.get<SessionMeta>(META_SCOPE, 'state.json')).toMatchObject({
        title: 'first prompt',
        titleKind: 'replaceable',
        lastPrompt: 'first prompt',
      });

      expect(meta.applyPromptMetadata('second prompt')).toEqual({ lastPrompt: 'second prompt' });
      await drainSessionMetadataWrites();
      expect((await meta.read()).title).toBe('first prompt');

      locks.release('s1');
      const current = await store.get<SessionMeta>(META_SCOPE, 'state.json');
      await store.set(META_SCOPE, 'state.json', {
        ...current!,
        title: 'renamed elsewhere',
        titleKind: 'custom',
        isCustomTitle: true,
        updatedAt: Date.now(),
      });
      meta.applyPromptMetadata('third prompt');
      await drainSessionMetadataWrites();

      expect(await store.get<SessionMeta>(META_SCOPE, 'state.json')).toMatchObject({
        title: 'renamed elsewhere',
        titleKind: 'custom',
        lastPrompt: 'third prompt',
      });
      expect(await meta.read()).toMatchObject({ title: 'renamed elsewhere', lastPrompt: 'third prompt' });
    });

    it('updates the in-memory state and the read model before the document write settles', async () => {
      const meta = ix.get(ISessionMetadata);
      const store = ix.get(IAtomicDocumentStore);
      await meta.ready;
      const set = store.set.bind(store);
      const reached = deferred();
      const release = deferred();
      vi.spyOn(store, 'set').mockImplementation(async (...args: Parameters<typeof store.set>) => {
        reached.resolve();
        await release.promise;
        return set(...args);
      });
      const changed: string[][] = [];
      disposables.add(meta.onDidChangeMetadata((event) => changed.push([...event.changed])));

      meta.applyPromptMetadata('Quick question');

      expect(mirror.recorded.at(-1)).toMatchObject({ title: 'Quick question', lastPrompt: 'Quick question' });
      expect(await meta.read()).toMatchObject({ title: 'Quick question', lastPrompt: 'Quick question' });
      expect(changed).toEqual([['lastPrompt', 'title', 'titleKind']]);
      await reached.promise;
      expect((await store.get<SessionMeta>(META_SCOPE, 'state.json'))?.lastPrompt).toBeUndefined();
      release.resolve();
      await drainSessionMetadataWrites();
      expect(await store.get<SessionMeta>(META_SCOPE, 'state.json')).toMatchObject({
        title: 'Quick question',
        lastPrompt: 'Quick question',
      });
    });

    it('keeps the newest prompt when two updates land before the disk refresh settles', async () => {
      const meta = ix.get(ISessionMetadata);
      const locks = ix.get(ISessionLockService);
      const store = ix.get(IAtomicDocumentStore);
      await meta.ready;
      meta.applyPromptMetadata('initial prompt');
      await drainSessionMetadataWrites();

      locks.release('s1');
      const get = store.get.bind(store);
      const refreshStarted = deferred();
      const releaseRefresh = deferred();
      let holdNextRead = true;
      vi.spyOn(store, 'get').mockImplementation(async (...args: Parameters<typeof store.get>) => {
        if (holdNextRead && args[0] === META_SCOPE && args[1] === 'state.json') {
          holdNextRead = false;
          refreshStarted.resolve();
          await releaseRefresh.promise;
        }
        return get(...args);
      });

      meta.applyPromptMetadata('first prompt');
      await refreshStarted.promise;
      meta.applyPromptMetadata('second prompt');
      releaseRefresh.resolve();
      await drainSessionMetadataWrites();

      expect(await meta.read()).toMatchObject({ lastPrompt: 'second prompt' });
      expect(await store.get<SessionMeta>(META_SCOPE, 'state.json')).toMatchObject({
        lastPrompt: 'second prompt',
      });
    });
  });
});
