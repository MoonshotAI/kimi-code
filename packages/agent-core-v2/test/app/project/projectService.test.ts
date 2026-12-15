import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    ScopeActivation
} from '#/_base/di/scope';
import { createScopedTestHost, stubPair, type ScopedTestServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { encodeWorkDirKey, workspaceRootKey } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { ClientKind } from '#/app/clientKind/clientKind';
import { IEventService } from '#/app/event/event';
import type { Event2 } from '#/app/event/event2';
import { FileProjectPersistence } from '#/app/project/fileProjectPersistence';
import { IProjectService } from '#/app/project/project';
import {
    IProjectPersistence,
    type PersistedProjectEntry,
    type PersistedProjectsFile,
} from '#/app/project/projectPersistence';
import { ProjectService } from '#/app/project/projectService';
import { IProjectLocalConfigService } from '#/app/projectLocalConfig/projectLocalConfig';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes } from '#/errors';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { AppendLogStore } from '#/persistence/backends/node-fs/appendLogStore';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { FileProjectLocalConfigService } from '#/persistence/backends/node-fs/projectLocalConfigService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import {
    IFileSystemStorageService,
    isStorageError,
    StorageError,
    StorageErrors,
    toStorageLockError,
} from '#/persistence/interface/storage';
import { IProjectTrustStore, ProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { promises as fsp, mkdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { normalize } from 'pathe';
import lockfile from 'proper-lockfile';
import { stubHostEnvironment } from '../../stubs';
import { stubBootstrap } from '../bootstrap/stubs';
import { stubConfigService } from '../config/stubs';
import {
    createLayoutLab,
    forgedPointer,
    linkedWorktree,
    mainCheckout,
    type LayoutLab,
} from '../git/checkoutLayouts';
const scopedTestServices: ScopedTestServices = {
  app: (add) => {
    add(IProjectPersistence, FileProjectPersistence, ScopeActivation.OnDemand, 'workspace');
    add(IProjectService, ProjectService, ScopeActivation.OnDemand, 'workspace');
  },
};

interface SessionIndexLine {
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly workDir: string;
  readonly projectRoot?: string;
  readonly clientKind?: ClientKind;
  readonly visibility?: readonly ClientKind[];
}

class WriteFailingStorage extends FileStorageService {
  failingKey: string | undefined;

  override async write(
    scope: string,
    key: string,
    data: Uint8Array,
    options?: { readonly atomic?: boolean; readonly signal?: AbortSignal },
  ): Promise<void> {
    if (key === this.failingKey) throw new Error('injected write failure');
    return super.write(scope, key, data, options);
  }
}

describe('WorkspaceService (file-backed)', () => {
  let homeDir: string;
  let osHome: string;
  let currentHost: ReturnType<typeof createScopedTestHost> | undefined;
  let published: Array<{ type: string; payload: unknown }>;
  let tracked: Array<{ event: string; properties: unknown }>;
  let warnings: Array<{ message: string; fields: unknown }>;
  let appendLogs: AppendLogStore;

  beforeEach(async () => {
    homeDir = await fsp.mkdtemp(join(os.tmpdir(), 'ws-registry-'));
    osHome = await fsp.mkdtemp(join(os.tmpdir(), 'ws-registry-os-home-'));
    published = [];
    tracked = [];
    warnings = [];
  });

  afterEach(async () => {
    currentHost?.dispose();
    currentHost = undefined;
    await fsp.rm(homeDir, { recursive: true, force: true });
    await fsp.rm(osHome, { recursive: true, force: true });
  });

  const noopLog = {
    error: () => {},
    warn: (message: string, fields?: unknown) => {
      warnings.push({ message, fields });
    },
    info: () => {},
    debug: () => {},
  } as unknown as ILogService;

  const recordingTelemetry = {
    ...noopTelemetryService,
    track2: (event: string, properties?: unknown) => {
      tracked.push({ event, properties });
    },
  } as unknown as ITelemetryService;

  function build(
    hostFs: IHostFileSystem = new HostFileSystem(),
    storage?: IFileSystemStorageService,
    hostHome: string = osHome,
    surface?: ClientKind,
  ): IProjectService {
    const fileStorage = storage ?? new FileStorageService(homeDir);
    appendLogs = new AppendLogStore(fileStorage, noopLog);
    const host = createScopedTestHost([
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IAppendLogStore, appendLogs),
      stubPair(ILogService, noopLog),
      stubPair(IBootstrapService, stubBootstrap(homeDir, {}, surface === undefined ? {} : { clientKind: surface })),
      stubPair(IHostFileSystem, hostFs),
      stubPair(
        IProjectLocalConfigService,
        new FileProjectLocalConfigService(stubBootstrap(homeDir), hostFs),
      ),
      stubPair(IEventService, {
        publish: (event: Event2<any>) => {
          published.push({
            type: event.type,
            payload: (event as { readonly payload?: unknown }).payload,
          });
        },
        subscribe: () => ({ dispose: () => {} }),
      } as unknown as IEventService),
      stubPair(IHostEnvironment, stubHostEnvironment(hostHome)),
      stubPair(ITelemetryService, recordingTelemetry),
      stubPair(IProjectTrustStore, trustStoreFor(fileStorage)),
    ], scopedTestServices);
    currentHost = host;
    return host.app.accessor.get(IProjectService);
  }

  function trustStoreFor(storage: IFileSystemStorageService): ProjectTrustStore {
    return new ProjectTrustStore(
      new JsonAtomicDocumentStore(storage),
      noopTelemetryService,
      stubBootstrap(homeDir),
      stubConfigService(),
    );
  }

  function restart(hostFs?: IHostFileSystem, storage?: IFileSystemStorageService): IProjectService {
    currentHost?.dispose();
    currentHost = undefined;
    return build(hostFs, storage);
  }

  function allDirsHostFs(): IHostFileSystem {
    return {
      stat: () => Promise.resolve({ isFile: false, isDirectory: true, size: 0 }),
    } as unknown as IHostFileSystem;
  }

  function legacyLine(sessionId: string, workDir: string): SessionIndexLine {
    return { sessionId, sessionDir: `sessions/${encodeWorkDirKey(workDir)}/${sessionId}`, workDir };
  }

  async function seedSessionIndex(entries: SessionIndexLine[]): Promise<void> {
    const text = `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;
    await fsp.writeFile(join(homeDir, 'session_index.jsonl'), text, 'utf8');
  }

  async function writeWorkspacesJson(
    workspaces: Record<string, PersistedProjectEntry>,
    extra?: { readonly deleted_workspace_ids?: unknown },
  ): Promise<void> {
    await fsp.writeFile(
      join(homeDir, 'workspaces.json'),
      JSON.stringify({ version: 1, workspaces, ...extra }),
      'utf8',
    );
  }

  async function writeProjectsJson(
    projects: Record<string, PersistedProjectEntry>,
    deletedIds: readonly string[] = [],
  ): Promise<void> {
    await fsp.writeFile(
      join(homeDir, 'projects.json'),
      JSON.stringify({ schema_version: 2, projects, deleted_project_ids: deletedIds }),
      'utf8',
    );
  }

  async function readRegistry(): Promise<{
    workspaces: Record<string, PersistedProjectEntry>;
    deleted_workspace_ids?: unknown;
  }> {
    const file = JSON.parse(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')) as {
      projects: Record<string, PersistedProjectEntry>;
      deleted_project_ids?: unknown;
    };
    return { workspaces: file.projects, deleted_workspace_ids: file.deleted_project_ids };
  }

  it('persists the catalog across registry instances', async () => {
    const registry = build();
    const created = await registry.resolveImplicit(homeDir);
    await registry.update(created.id, { name: 'proj' });

    const list = await restart().list();
    expect(list.map((w) => w.id)).toContain(created.id);
    expect(list.find((w) => w.id === created.id)?.name).toBe('proj');
  });

  it('publishes lifecycle events on create, touch, rename, and delete', async () => {
    const service = build();
    const created = await service.resolveImplicit(homeDir);
    await service.resolveImplicit(homeDir);
    await service.update(created.id, { name: 'renamed' });
    await service.delete(created.id);

    expect(published.map((event) => event.type)).toEqual([
      'event.workspace.created',
      'event.workspace.updated',
      'event.workspace.updated',
      'event.workspace.deleted',
    ]);
    expect(published[0]?.payload).toMatchObject({ workspace: { id: created.id, name: created.name } });
    expect(published[2]?.payload).toMatchObject({ workspace: { id: created.id, name: 'renamed' } });
    expect(published[3]?.payload).toEqual({
      workspaceId: created.id,
      root: slashPathOf(homeDir),
      workspace: { ...created, name: 'renamed', lastOpenedAt: expect.any(Number) },
    });
  });

  it('publishes no event when deleting an unknown workspace', async () => {
    await build().delete('wd_missing_000000000000');
    expect(published).toEqual([]);
  });

  it('rebuilds from session_index.jsonl when workspaces.json is absent', async () => {
    const workA = join(homeDir, 'proj-a');
    const workB = join(homeDir, 'proj-b');
    await seedSessionIndex([
      {
        sessionId: 's1',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(workA), 's1'),
        workDir: workA,
      },
      {
        sessionId: 's2',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(workB), 's2'),
        workDir: workB,
      },
      {
        sessionId: 's3',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(workA), 's3'),
        workDir: workA,
      },
    ]);

    const list = await build().list();
    expect(list.map((w) => w.id).toSorted()).toEqual(
      [encodeWorkDirKey(workA), encodeWorkDirKey(workB)].toSorted(),
    );
    const a = list.find((w) => w.id === encodeWorkDirKey(workA));
    expect(a?.root).toBe(slashPathOf(workA));
    expect(a?.name).toBe('proj-a');

    expect((await restart().list()).map((w) => w.id).toSorted()).toEqual(
      list.map((w) => w.id).toSorted(),
    );
  });

  it('rebuilds empty when neither file exists', async () => {
    expect(await build().list()).toEqual([]);
  });

  it('merges session-index workDirs into an existing catalog on load', async () => {
    const work = join(homeDir, 'existing');
    const fromIndex = join(homeDir, 'from-index');
    await writeWorkspacesJson({
      [encodeWorkDirKey(work)]: {
        root: work,
        name: 'existing',
        created_at: '2024-01-01T00:00:00.000Z',
        last_opened_at: '2024-01-02T00:00:00.000Z',
      },
    });
    await seedSessionIndex([
      {
        sessionId: 's9',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(fromIndex), 's9'),
        workDir: fromIndex,
      },
    ]);

    const list = await build().list();
    expect(list.map((w) => w.id).toSorted()).toEqual(
      [encodeWorkDirKey(work), encodeWorkDirKey(fromIndex)].toSorted(),
    );
    const existing = list.find((w) => w.id === encodeWorkDirKey(work));
    expect(existing?.name).toBe('existing');
    expect(existing?.lastOpenedAt).toBe(Date.parse('2024-01-02T00:00:00.000Z'));
    expect(list.find((w) => w.id === encodeWorkDirKey(fromIndex))?.name).toBe('from-index');

    expect((await restart().list()).map((w) => w.id).toSorted()).toEqual(
      list.map((w) => w.id).toSorted(),
    );
  });

  it('merge skips tombstoned ids and tolerates a dirty deleted_workspace_ids field', async () => {
    const work = join(homeDir, 'existing');
    const deleted = join(homeDir, 'deleted');
    const fresh = join(homeDir, 'fresh');
    await writeWorkspacesJson(
      {
        [encodeWorkDirKey(work)]: {
          root: work,
          name: 'existing',
          created_at: '2024-01-01T00:00:00.000Z',
          last_opened_at: '2024-01-02T00:00:00.000Z',
        },
      },
      { deleted_workspace_ids: [encodeWorkDirKey(deleted), 42, null] },
    );
    await seedSessionIndex([
      {
        sessionId: 's1',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(deleted), 's1'),
        workDir: deleted,
      },
      {
        sessionId: 's2',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(fresh), 's2'),
        workDir: fresh,
      },
    ]);

    const list = await build().list();
    expect(list.map((w) => w.id).toSorted()).toEqual(
      [encodeWorkDirKey(work), encodeWorkDirKey(fresh)].toSorted(),
    );
  });

  it('delete tombstones the id and the merge never resurrects it', async () => {
    const dirA = join(homeDir, 'dir-a');
    const dirB = join(homeDir, 'dir-b');
    await fsp.mkdir(dirA);
    await fsp.mkdir(dirB);
    const registry = build();
    const a = await registry.resolveImplicit(dirA);
    await registry.resolveImplicit(dirB);

    await registry.delete(a.id);
    expect((await registry.list()).map((w) => w.id)).toEqual([encodeWorkDirKey(dirB)]);

    const onDisk = await readRegistry();
    expect(onDisk.deleted_workspace_ids).toEqual([a.id]);
    expect(onDisk.workspaces[a.id]).toBeUndefined();

    await seedSessionIndex([
      {
        sessionId: 's1',
        sessionDir: join(homeDir, 'sessions', a.id, 's1'),
        workDir: dirA,
      },
    ]);
    expect((await restart().list()).map((w) => w.id)).toEqual([encodeWorkDirKey(dirB)]);
  });

  it('resolveImplicit clears the deletion tombstone', async () => {
    const dirA = join(homeDir, 'dir-a');
    await fsp.mkdir(dirA);
    const registry = build();
    const a = await registry.resolveImplicit(dirA);
    await registry.delete(a.id);

    await registry.resolveImplicit(dirA);
    expect((await registry.list()).map((w) => w.id)).toEqual([a.id]);
    expect(await readRegistry().then((f) => f.deleted_workspace_ids)).toEqual([]);

    expect((await restart().list()).map((w) => w.id)).toEqual([a.id]);
  });

  it('resolveImplicit preserves external additions and tombstones written after load', async () => {
    const dirA = join(homeDir, 'dir-a');
    const dirB = join(homeDir, 'dir-b');
    const dirC = join(homeDir, 'dir-c');
    await fsp.mkdir(dirA);
    await fsp.mkdir(dirC);
    const registry = build();
    await registry.resolveImplicit(dirA);

    const onDisk = await readRegistry();
    onDisk.workspaces[encodeWorkDirKey(dirB)] = {
      root: dirB,
      name: 'dir-b',
      kind: 'implicit',
      created_at: '2024-01-01T00:00:00.000Z',
      last_opened_at: '2024-01-01T00:00:00.000Z',
    };
    await writeProjectsJson(onDisk.workspaces, ['wd_external_tombstone']);

    await registry.resolveImplicit(dirC);

    const after = await readRegistry();
    expect(Object.keys(after.workspaces).toSorted()).toEqual(
      [encodeWorkDirKey(dirA), encodeWorkDirKey(dirB), encodeWorkDirKey(dirC)].toSorted(),
    );
    expect(after.deleted_workspace_ids).toEqual(['wd_external_tombstone']);
    expect((await registry.list()).map((w) => w.id)).toContain(encodeWorkDirKey(dirB));
  });

  it('delete adds its tombstone on top of the current file state', async () => {
    const dirA = join(homeDir, 'dir-a');
    await fsp.mkdir(dirA);
    const registry = build();
    const a = await registry.resolveImplicit(dirA);

    const onDisk = await readRegistry();
    await writeProjectsJson(onDisk.workspaces, ['wd_external_tombstone']);

    await registry.delete(a.id);

    const after = await readRegistry();
    expect(after.workspaces[a.id]).toBeUndefined();
    expect((after.deleted_workspace_ids as string[]).toSorted()).toEqual(
      ['wd_external_tombstone', a.id].toSorted(),
    );
  });

  it('update renames the current file entry and misses externally removed ids', async () => {
    const dirA = join(homeDir, 'dir-a');
    await fsp.mkdir(dirA);
    const registry = build();
    const a = await registry.resolveImplicit(dirA);

    const onDisk = await readRegistry();
    const entry = onDisk.workspaces[a.id];
    if (entry === undefined) throw new Error('seed entry missing');
    onDisk.workspaces[a.id] = { ...entry, name: 'external-name' };
    await writeProjectsJson(onDisk.workspaces);

    const renamed = await registry.update(a.id, { name: 'local-name' });
    expect(renamed?.name).toBe('local-name');
    expect(renamed?.lastOpenedAt).toBe(Date.parse(entry.last_opened_at));

    await writeProjectsJson({});
    expect(await registry.update(a.id, { name: 'whatever' })).toBeUndefined();
  });

  it('touch returns undefined and emits no update when a concurrent commit deletes the project during a retry', async () => {
    const hostFs = new HostFileSystem();
    let gateArmed = false;
    let statEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      statEntered = resolve;
    });
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const gated = Object.create(hostFs) as IHostFileSystem;
    gated.stat = async (path: string) => {
      if (gateArmed && normalize(path) === normalize(homeDir)) {
        gateArmed = false;
        statEntered();
        await gate;
      }
      return hostFs.stat(path);
    };
    const registry = build(gated);
    const created = await registry.resolveImplicit(homeDir);
    published = [];
    gateArmed = true;

    const touching = registry.touch(created.id);
    await entered;
    await writeProjectsJson({});
    releaseGate();

    await expect(touching).resolves.toBeUndefined();
    expect(published).toEqual([]);
  });

  it('update returns undefined and emits no update when a concurrent commit deletes the project during a retry', async () => {
    const extra = join(homeDir, 'extra-dir');
    await fsp.mkdir(extra, { recursive: true });
    const registry = build();
    const created = await registry.resolveImplicit(homeDir);
    const localConfig = currentHost!.app.accessor.get(IProjectLocalConfigService);
    const resolveDirs = localConfig.resolveAdditionalDirs.bind(localConfig);
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let resolveEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      resolveEntered = resolve;
    });
    let gateArmed = true;
    vi.spyOn(localConfig, 'resolveAdditionalDirs').mockImplementation(async (root, dirs) => {
      if (gateArmed) {
        gateArmed = false;
        resolveEntered();
        await gate;
      }
      return resolveDirs(root, dirs);
    });
    published = [];

    const updating = registry.update(created.id, { name: 'renamed', additionalDirs: [extra] });
    await entered;
    await writeProjectsJson({});
    releaseGate();

    await expect(updating).resolves.toBeUndefined();
    expect(published).toEqual([]);
  });

  it('reviveImplicit emits no duplicate create event when a concurrent commit recreates the project during a retry', async () => {
    const storage = new FileStorageService(homeDir);
    const read = storage.read.bind(storage);
    let gateArmed = false;
    let readEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      readEntered = resolve;
    });
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    vi.spyOn(storage, 'read').mockImplementation(async (scope, key) => {
      if (gateArmed && key === 'session_index.jsonl') {
        gateArmed = false;
        readEntered();
        await gate;
      }
      return read(scope, key);
    });
    const registry = build(new HostFileSystem(), storage);
    await registry.list();
    const id = encodeWorkDirKey(homeDir);
    published = [];
    gateArmed = true;

    const reviving = registry.reviveImplicit(id, homeDir);
    await entered;
    await writeProjectsJson({
      [id]: {
        root: homeDir,
        name: 'recreated-externally',
        kind: 'implicit',
        created_at: '2026-01-01T00:00:00.000Z',
        last_opened_at: '2026-01-01T00:00:00.000Z',
      },
    });
    releaseGate();

    await expect(reviving).resolves.toMatchObject({ id, name: 'recreated-externally' });
    expect(published).toEqual([]);
  });

  it('writes through on update and delete', async () => {
    const created = await build().resolveImplicit(homeDir);
    await build().update(created.id, { name: 'renamed' });

    expect((await restart().get(created.id))?.name).toBe('renamed');

    await build().delete(created.id);
    expect(await restart().get(created.id)).toBeUndefined();
  });

  it('registers a missing directory best-effort on resolveImplicit', async () => {
    const missing = join(homeDir, 'never-created');
    const ws = await build().resolveImplicit(missing);
    expect(ws.root).toBe(slashPathOf(missing));
    expect((await build().list()).map((w) => w.id)).toEqual([ws.id]);
  });

  it('rejects resolveImplicit when the directory is a file', async () => {
    const file = join(homeDir, 'a-file.txt');
    await fsp.writeFile(file, 'hi', 'utf8');
    await expect(build().resolveImplicit(file)).rejects.toMatchObject({
      code: ErrorCodes.FS_PATH_NOT_FOUND,
    });
    expect(await build().list()).toEqual([]);
  });

  it('keeps the symlinked spelling of a plain directory on resolveImplicit', async () => {
    const real = join(homeDir, 'real-root');
    await fsp.mkdir(real, { recursive: true });
    const link = join(homeDir, 'link-root');
    await fsp.symlink(real, link, 'dir');
    const ws = await build().resolveImplicit(link);
    expect(ws.root).toBe(slashPathOf(link));
    expect(ws.id).toBe(encodeWorkDirKey(link));
  });

  it('registers resolveImplicit best-effort when a parent of the directory is not a directory', async () => {
    const file = join(homeDir, 'a-file.txt');
    await fsp.writeFile(file, 'hi', 'utf8');
    const child = join(file, 'child');
    const ws = await build().resolveImplicit(child);
    expect(ws.root).toBe(slashPathOf(child));
  });

  it('collapses duplicate registered entries for the same root, preferring the canonical id', async () => {
    const root = join(homeDir, 'dup');
    const canonicalId = encodeWorkDirKey(root);
    const legacyId = 'wd_duplegacy_deadbeef0000';
    const entry: PersistedProjectEntry = {
      root,
      name: 'dup',
      created_at: '2026-01-01T00:00:00.000Z',
      last_opened_at: '2026-01-01T00:00:00.000Z',
    };
    await writeWorkspacesJson({
      [legacyId]: entry,
      [canonicalId]: entry,
    });

    const list = await build().list();
    const matches = list.filter((w) => w.root === slashPathOf(root));
    expect(matches).toHaveLength(1);
    expect(matches[0]?.id).toBe(canonicalId);
  });

  it('folds Windows casing/slash variants onto the first-registered entry', async () => {
    const registry = build(allDirsHostFs());

    const first = await registry.resolveImplicit('C:\\Users\\Foo\\Proj');
    const cased = await registry.resolveImplicit('c:\\Users\\Foo\\Proj');
    const slashed = await registry.resolveImplicit('C:/Users/Foo/Proj/');

    expect(cased.id).toBe(first.id);
    expect(slashed.id).toBe(first.id);
    expect(cased.root).toBe('C:/Users/Foo/Proj');
    expect(cased.name).toBe(first.name);
    expect(cased.lastOpenedAt).toBeGreaterThanOrEqual(first.lastOpenedAt);
    expect(await registry.list()).toHaveLength(1);

    const reloaded = await restart().list();
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0]?.root).toBe('C:/Users/Foo/Proj');
  });

  it('merges legacy entries whose roots differ only by casing, preferring the canonical id', async () => {
    const lowerRoot = 'c:\\users\\foo\\proj';
    const typedRoot = 'C:\\Users\\Foo\\Proj';
    const legacyId = 'wd_proj_deadbeef0002';
    const canonicalId = encodeWorkDirKey(lowerRoot);
    const entry = (root: string): PersistedProjectEntry => ({
      root,
      name: 'proj',
      created_at: '2026-01-01T00:00:00.000Z',
      last_opened_at: '2026-01-01T00:00:00.000Z',
    });
    await writeWorkspacesJson({
      [legacyId]: entry(typedRoot),
      [canonicalId]: entry(lowerRoot),
    });

    const list = await build().list();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(canonicalId);
    expect(list[0]?.root).toBe('c:/users/foo/proj');
  });

  it('rebuild folds session-index workDir variants into one workspace', async () => {
    const firstSeen = '//Host/Share/Proj';
    await seedSessionIndex([
      legacyLine('s1', firstSeen),
      legacyLine('s2', '//host/share/Proj/'),
      legacyLine('s3', '//HOST/SHARE/PROJ'),
    ]);

    const list = await build().list();
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe(encodeWorkDirKey(firstSeen));
    expect(list[0]?.root).toBe(firstSeen);
  });

  it('keeps POSIX roots case-sensitive', async () => {
    const registry = build(allDirsHostFs());

    const upper = await registry.resolveImplicit('/tmp/Foo');
    const lower = await registry.resolveImplicit('/tmp/foo');

    expect(lower.id).not.toBe(upper.id);
    expect((await registry.list()).map((w) => w.root).toSorted()).toEqual(['/tmp/Foo', '/tmp/foo']);
  });

  it('create mints a wm_ id with additional_dirs and coexists with the hash entry of the same root', async () => {
    const registry = build();
    const extra = join(homeDir, 'extra');
    await fsp.mkdir(extra, { recursive: true });
    const implicit = await registry.resolveImplicit(homeDir);

    const created = await registry.create({ root: homeDir, additionalDirs: [extra], name: 'proj' });

    expect(created.id).toMatch(/^wm_[0-9a-f-]{36}$/);
    expect(created.additionalDirs).toEqual([slashPathOf(extra)]);
    const list = await registry.list();
    expect(list.map((w) => w.id).toSorted()).toEqual([implicit.id, created.id].toSorted());

    const saved = await readRegistry();
    const record = saved.workspaces[created.id] as unknown as Record<string, unknown>;
    expect(record['additional_dirs']).toEqual([slashPathOf(extra)]);
    expect((await restart().list()).map((w) => w.id).toSorted()).toEqual(
      [implicit.id, created.id].toSorted(),
    );
  });

  it('create stores the root in normalized form whatever the request spelling', async () => {
    const registry = build();

    const created = await registry.create({ root: `${homeDir}/`, name: 'proj' });

    expect(created.root).toBe(slashPathOf(homeDir));
    expect((await restart().list()).find((w) => w.id === created.id)?.root).toBe(slashPathOf(homeDir));
  });

  it('create dedupes retries by idempotency key across restarts', async () => {
    const registry = build();
    const first = await registry.create({ root: homeDir, idempotencyKey: 'key-1' });
    const second = await registry.create({ root: homeDir, idempotencyKey: 'key-1' });
    expect(second.id).toBe(first.id);

    const other = await registry.create({ root: homeDir, idempotencyKey: 'key-2' });
    expect(other.id).not.toBe(first.id);

    const afterRestart = await restart().create({ root: homeDir, idempotencyKey: 'key-1' });
    expect(afterRestart.id).toBe(first.id);
  });

  it('create rejects additional dirs that are missing or duplicate the root', async () => {
    const registry = build();
    await expect(
      registry.create({ root: homeDir, additionalDirs: [join(homeDir, 'missing')] }),
    ).rejects.toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
    await expect(
      registry.create({ root: homeDir, additionalDirs: [homeDir] }),
    ).rejects.toMatchObject({ code: ErrorCodes.CONFIG_INVALID });
    await expect(registry.create({ root: join(homeDir, 'missing-root') })).rejects.toMatchObject({
      code: ErrorCodes.FS_PATH_NOT_FOUND,
    });
  });

  it('resolveImplicit mints a separate hash entry when only a wm_ entry holds the root', async () => {
    const registry = build();
    const project = await registry.create({ root: homeDir, name: 'proj' });

    const touched = await registry.resolveImplicit(homeDir);

    expect(touched.id).toBe(encodeWorkDirKey(homeDir));
    expect(touched.id).not.toBe(project.id);
    expect((await registry.list()).map((w) => w.id).toSorted()).toEqual(
      [project.id, touched.id].toSorted(),
    );
  });

  it('update replaces additional_dirs wholesale and clears the field on empty', async () => {
    const registry = build();
    const extraA = join(homeDir, 'extra-a');
    const extraB = join(homeDir, 'extra-b');
    await fsp.mkdir(extraA, { recursive: true });
    await fsp.mkdir(extraB, { recursive: true });
    const created = await registry.create({ root: homeDir, additionalDirs: [extraA] });

    const replaced = await registry.update(created.id, { additionalDirs: [extraB] });
    expect(replaced?.additionalDirs).toEqual([slashPathOf(extraB)]);
    let saved = await readRegistry();
    expect((saved.workspaces[created.id] as unknown as Record<string, unknown>)['additional_dirs']).toEqual([slashPathOf(extraB)]);

    const cleared = await registry.update(created.id, { additionalDirs: [] });
    expect(cleared?.additionalDirs).toEqual([]);
    saved = await readRegistry();
    expect((saved.workspaces[created.id] as unknown as Record<string, unknown>)['additional_dirs']).toBeUndefined();

    const renamed = await registry.update(created.id, { name: 'renamed' });
    expect(renamed?.name).toBe('renamed');
    expect(renamed?.additionalDirs).toEqual([]);
  });

  it('delete of a wm_ entry tombstones only itself and keeps the same-root hash entry', async () => {
    const registry = build();
    const implicit = await registry.resolveImplicit(homeDir);
    const project = await registry.create({ root: homeDir, name: 'proj' });

    await registry.delete(project.id);

    expect((await registry.list()).map((w) => w.id)).toEqual([implicit.id]);
    const saved = await readRegistry();
    expect(saved.deleted_workspace_ids).toEqual([project.id]);
    expect(Object.keys(saved.workspaces)).toEqual([implicit.id]);
  });

  it('delete of a hash entry leaves the same-root wm_ entry registered', async () => {
    const registry = build();
    const implicit = await registry.resolveImplicit(homeDir);
    const project = await registry.create({ root: homeDir, name: 'proj' });

    await registry.delete(implicit.id);

    expect((await registry.list()).map((w) => w.id)).toEqual([project.id]);
    const saved = await readRegistry();
    expect(Object.keys(saved.workspaces)).toEqual([project.id]);
    expect(saved.deleted_workspace_ids).toEqual([implicit.id]);
  });

  it('create ignores local.toml additional_dir and leaves the file untouched', async () => {
    const extraA = join(homeDir, 'extra-a');
    const extraB = join(homeDir, 'extra-b');
    await fsp.mkdir(extraA, { recursive: true });
    await fsp.mkdir(extraB, { recursive: true });
    await fsp.mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await fsp.writeFile(
      join(homeDir, '.kimi-code', 'local.toml'),
      `[workspace]\nadditional_dir = ["${extraA.replaceAll('\\', '\\\\')}", "${extraB.replaceAll('\\', '\\\\')}"]\nother_key = "keep"\n`,
      'utf8',
    );

    const registry = build();
    const created = await registry.create({ root: homeDir, additionalDirs: [extraA] });
    expect(created.additionalDirs).toEqual([slashPathOf(extraA)]);

    const text = await fsp.readFile(join(homeDir, '.kimi-code', 'local.toml'), 'utf8');
    expect(text).toContain('other_key');
    expect(text).toContain('extra-a');
    expect(text).toContain('extra-b');
  });

  it('persists kind per channel', async () => {
    const registry = build();
    const managed = await registry.create({ root: homeDir, name: 'proj' });
    expect(managed.kind).toBe('managed');
    const implicit = await registry.resolveImplicit(homeDir);
    expect(implicit.kind).toBe('implicit');

    const saved = await readRegistry();
    expect(saved.workspaces[managed.id]?.kind).toBe('managed');
    expect(saved.workspaces[implicit.id]?.kind).toBe('implicit');
  });

  it('readProjectConfigDirs returns resolved local.toml dirs without mutating anything', async () => {
    const extra = join(homeDir, 'extra');
    await fsp.mkdir(extra, { recursive: true });
    await fsp.mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await fsp.writeFile(
      join(homeDir, '.kimi-code', 'local.toml'),
      `[workspace]\nadditional_dir = ["${extra.replaceAll('\\', '\\\\')}"]\n`,
      'utf8',
    );

    const registry = build();
    expect(await registry.readProjectConfigDirs(homeDir)).toEqual([slashPathOf(extra)]);

    const text = await fsp.readFile(join(homeDir, '.kimi-code', 'local.toml'), 'utf8');
    expect(text).toContain('extra');
  });

  it('readProjectConfigDirs drops the root itself and duplicate entries', async () => {
    const extra = join(homeDir, 'extra');
    await fsp.mkdir(extra, { recursive: true });
    await fsp.mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await fsp.writeFile(
      join(homeDir, '.kimi-code', 'local.toml'),
      `[workspace]\nadditional_dir = ["${homeDir.replaceAll('\\', '\\\\')}", "${extra.replaceAll('\\', '\\\\')}", "${extra.replaceAll('\\', '\\\\')}"]\n`,
      'utf8',
    );

    const registry = build();
    expect(await registry.readProjectConfigDirs(homeDir)).toEqual([slashPathOf(extra)]);
  });

  it('readProjectConfigDirs returns empty when local.toml is missing and rejects invalid config', async () => {
    const registry = build();
    expect(await registry.readProjectConfigDirs(homeDir)).toEqual([]);

    await fsp.mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await fsp.writeFile(join(homeDir, '.kimi-code', 'local.toml'), 'not toml at all = [', 'utf8');
    await expect(registry.readProjectConfigDirs(homeDir)).rejects.toThrow();
  });

  it('readProjectConfigDirs rejects a configured directory that no longer exists', async () => {
    const missing = join(homeDir, 'missing');
    await fsp.mkdir(join(homeDir, '.kimi-code'), { recursive: true });
    await fsp.writeFile(
      join(homeDir, '.kimi-code', 'local.toml'),
      `[workspace]\nadditional_dir = ["${missing.replaceAll('\\', '\\\\')}"]\n`,
      'utf8',
    );

    await expect(build().readProjectConfigDirs(homeDir)).rejects.toThrow();
  });

  it('setPrimary swaps root with an additional dir atomically and keeps id and bucket', async () => {
    const registry = build();
    const extraA = join(homeDir, 'extra-a');
    const extraB = join(homeDir, 'extra-b');
    await fsp.mkdir(extraA, { recursive: true });
    await fsp.mkdir(extraB, { recursive: true });
    const created = await registry.create({
      root: homeDir,
      additionalDirs: [extraA, extraB],
      name: 'proj',
    });

    const promoted = await registry.setPrimary(created.id, extraA);
    expect(promoted?.id).toBe(created.id);
    expect(promoted?.root).toBe(slashPathOf(extraA));
    expect(promoted?.additionalDirs).toEqual([slashPathOf(homeDir), slashPathOf(extraB)]);

    const saved = await readRegistry();
    expect(saved.workspaces[created.id]?.root).toBe(slashPathOf(extraA));
    expect((await restart().get(created.id))?.additionalDirs).toEqual([slashPathOf(homeDir), slashPathOf(extraB)]);

    const noop = await registry.setPrimary(created.id, extraA);
    expect(noop?.root).toBe(slashPathOf(extraA));
    expect(noop?.additionalDirs).toEqual([slashPathOf(homeDir), slashPathOf(extraB)]);
  });

  it('setPrimary carries the trust record of a managed project to its new primary', async () => {
    const extra = join(homeDir, 'extra');
    const untrustedExtra = join(homeDir, 'untrusted-extra');
    await fsp.mkdir(extra, { recursive: true });
    await fsp.mkdir(untrustedExtra, { recursive: true });
    const registry = build();
    const trusted = await registry.create({ root: homeDir, additionalDirs: [extra] });
    const untrusted = await registry.create({ root: untrustedExtra, additionalDirs: [extra] });
    const store = trustStoreFor(new FileStorageService(homeDir));
    await store.forRoot(homeDir).trust();

    await registry.setPrimary(trusted.id, extra);
    expect(await trustStoreFor(new FileStorageService(homeDir)).forProject({ root: extra, additionalDirs: [] }).get()).toBe(true);
    expect(await trustStoreFor(new FileStorageService(homeDir)).forRoot(homeDir).get()).toBe(true);

    await trustStoreFor(new FileStorageService(homeDir)).forRoot(extra).untrust();
    await registry.setPrimary(untrusted.id, extra);
    expect(await trustStoreFor(new FileStorageService(homeDir)).forProject({ root: extra, additionalDirs: [] }).get()).toBe(false);
  });

  it('untrusting a project after a primary swap keeps it untrusted when the primary swaps back', async () => {
    const original = join(homeDir, 'original');
    const promoted = join(homeDir, 'promoted');
    await fsp.mkdir(original, { recursive: true });
    await fsp.mkdir(promoted, { recursive: true });
    const registry = build();
    const project = await registry.create({ root: original, additionalDirs: [promoted] });
    await trustStoreFor(new FileStorageService(homeDir)).forProject(project).trust();

    const swapped = await registry.setPrimary(project.id, promoted);
    await trustStoreFor(new FileStorageService(homeDir)).forProject(swapped!).untrust();
    const restored = await registry.setPrimary(project.id, original);

    expect(restored?.root).toBe(slashPathOf(original));
    expect(await trustStoreFor(new FileStorageService(homeDir)).forProject(restored!).get()).toBe(false);
    const implicit = await registry.resolveImplicit(original);
    expect(implicit.root).toBe(slashPathOf(original));
    expect(await trustStoreFor(new FileStorageService(homeDir)).forProject(implicit).get()).toBe(false);
  });

  it('setPrimary carries no trust record to the new primary when the catalog write fails', async () => {
    const original = join(homeDir, 'original');
    const promoted = join(homeDir, 'promoted');
    await fsp.mkdir(original, { recursive: true });
    await fsp.mkdir(promoted, { recursive: true });
    const storage = new WriteFailingStorage(homeDir);
    const registry = build(new HostFileSystem(), storage);
    const project = await registry.create({ root: original, additionalDirs: [promoted] });
    await trustStoreFor(new FileStorageService(homeDir)).forRoot(original).trust();

    storage.failingKey = 'projects.json';
    await expect(registry.setPrimary(project.id, promoted)).rejects.toThrow('injected write failure');

    expect((await readRegistry()).workspaces[project.id]?.root).toBe(slashPathOf(original));
    expect(await trustStoreFor(new FileStorageService(homeDir)).forRoot(promoted).get()).toBe(false);
  });

  it('setPrimary reports a trust carry that fails after the swap and leaves the moved project untrusted', async () => {
    const original = join(homeDir, 'original');
    const promoted = join(homeDir, 'promoted');
    await fsp.mkdir(original, { recursive: true });
    await fsp.mkdir(promoted, { recursive: true });
    const registry = build();
    const project = await registry.create({ root: original, additionalDirs: [promoted] });
    await trustStoreFor(new FileStorageService(homeDir)).forRoot(original).trust();
    vi.spyOn(currentHost!.app.accessor.get(IProjectTrustStore), 'carry').mockRejectedValueOnce(
      new Error('injected carry failure'),
    );

    await expect(registry.setPrimary(project.id, promoted)).rejects.toThrow('injected carry failure');

    const moved = { root: slashPathOf(promoted), additionalDirs: [slashPathOf(original)] };
    expect((await readRegistry()).workspaces[project.id]).toMatchObject({ root: slashPathOf(promoted), additional_dirs: [slashPathOf(original)] });
    expect(await trustStoreFor(new FileStorageService(homeDir)).forProject(moved).get()).toBe(false);
    expect(published.at(-1)).toMatchObject({ type: 'event.workspace.updated', payload: { workspace: moved } });
  });

  it('setPrimary refuses to move the primary directory of an implicit project', async () => {
    const extra = join(homeDir, 'extra');
    await fsp.mkdir(extra, { recursive: true });
    const registry = build();
    const implicit = await registry.resolveImplicit(homeDir);
    await registry.update(implicit.id, { additionalDirs: [extra] });
    const before = await fsp.readFile(join(homeDir, 'projects.json'), 'utf8');

    await expect(registry.setPrimary(implicit.id, extra)).rejects.toMatchObject({
      code: ErrorCodes.WORKSPACE_PRIMARY_IMMUTABLE,
    });
    expect(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')).toBe(before);
    expect(await registry.update(implicit.id, { name: 'renamed' })).toMatchObject({ name: 'renamed', root: slashPathOf(homeDir) });
  });

  it('setPrimary rejects a path outside the dir set, a missing path, or an unknown id', async () => {
    const registry = build();
    const outside = join(homeDir, 'outside');
    await fsp.mkdir(outside, { recursive: true });
    const created = await registry.create({ root: homeDir });

    await expect(registry.setPrimary(created.id, outside)).rejects.toMatchObject({
      code: ErrorCodes.CONFIG_INVALID,
    });
    await expect(registry.setPrimary(created.id, join(homeDir, 'missing'))).rejects.toMatchObject({
      code: ErrorCodes.CONFIG_INVALID,
    });
    expect(await registry.setPrimary('wd_missing_000000000000', homeDir)).toBeUndefined();
  });

  it('merge and rebuild skip session-index lines written into wm_ buckets', async () => {
    const workA = join(homeDir, 'proj-a');
    const workB = join(homeDir, 'proj-b');
    await seedSessionIndex([
      {
        sessionId: 's1',
        sessionDir: join(homeDir, 'sessions', 'wm_7f3a9c1e-1111-2222-3333-444455556666', 's1'),
        workDir: workA,
      },
      {
        sessionId: 's2',
        sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(workB), 's2'),
        workDir: workB,
      },
    ]);

    const list = await build().list();
    expect(list.map((w) => w.id)).toEqual([encodeWorkDirKey(workB)]);
  });

  it('migration and patch preserve unknown entry and top-level fields', async () => {
    const id = encodeWorkDirKey(homeDir);
    await writeWorkspacesJson(
      {
        [id]: {
          root: homeDir,
          name: 'proj',
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
          icon: 'rocket-2',
        } as PersistedProjectEntry,
      } as Record<string, PersistedProjectEntry>,
    );
    await fsp.writeFile(
      join(homeDir, 'workspaces.json'),
      JSON.stringify({
        ...JSON.parse(await fsp.readFile(join(homeDir, 'workspaces.json'), 'utf8')) as object,
        future_top_level: { nested: true },
      }),
      'utf8',
    );

    const registry = build();
    await registry.touch(id);

    const saved = JSON.parse(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')) as {
      schema_version: number;
      projects: Record<string, Record<string, unknown>>;
      future_top_level?: unknown;
    };
    expect(saved.schema_version).toBe(2);
    expect(saved.projects[id]?.['icon']).toBe('rocket-2');
    expect(saved.future_top_level).toEqual({ nested: true });
  });

  it('resolveImplicit resurrects a tombstoned hash entry through the implicit channel', async () => {
    const registry = build();
    const implicit = await registry.resolveImplicit(homeDir);
    await registry.delete(implicit.id);
    expect(await registry.list()).toEqual([]);

    const revived = await registry.resolveImplicit(homeDir);
    expect(revived.id).toBe(implicit.id);
    expect((await registry.list()).map((w) => w.id)).toEqual([implicit.id]);
  });

  it('delete tombstones every folded alias so a legacy split cannot resurface', async () => {
    const typedRoot = 'C:\\Users\\Foo\\Proj';
    const typedId = encodeWorkDirKey(typedRoot);
    const aliasRoot = 'c:\\Users\\Foo\\Proj';
    const aliasId = encodeWorkDirKey(aliasRoot);
    const indexOnlyRoot = 'C:/users/foo/proj';
    const indexOnlyId = encodeWorkDirKey(indexOnlyRoot);
    await writeWorkspacesJson({
      [typedId]: {
        root: typedRoot,
        name: 'proj',
        created_at: '2026-01-01T00:00:00.000Z',
        last_opened_at: '2026-01-01T00:00:00.000Z',
      },
      [aliasId]: {
        root: aliasRoot,
        name: 'proj',
        created_at: '2026-01-01T00:00:00.000Z',
        last_opened_at: '2026-01-01T00:00:00.000Z',
      },
    });
    await seedSessionIndex([
      legacyLine('s1', typedRoot),
      legacyLine('s2', indexOnlyRoot),
      legacyLine('s3', join(homeDir, 'unrelated')),
    ]);

    const registry = build();
    await registry.delete(typedId);

    const stillListed = (await registry.list()).filter(
      (w) => workspaceRootKey(w.root) === workspaceRootKey(typedRoot),
    );
    expect(stillListed).toEqual([]);
    const unrelatedId = encodeWorkDirKey(join(homeDir, 'unrelated'));
    const saved = await readRegistry();
    expect(Object.keys(saved.workspaces)).toEqual([unrelatedId]);
    expect([...(saved.deleted_workspace_ids as string[])].toSorted()).toEqual(
      [typedId, aliasId, indexOnlyId].toSorted(),
    );

    const reopened = restart();
    const relisted = (await reopened.list()).filter(
      (w) => workspaceRootKey(w.root) === workspaceRootKey(typedRoot),
    );
    expect(relisted).toEqual([]);
    const afterMerge = await readRegistry();
    expect(Object.keys(afterMerge.workspaces)).toEqual([unrelatedId]);
  });

  function staleEntry(i: number): SessionIndexLine {
    return {
      sessionId: `s_stale_${i}`,
      sessionDir: join(homeDir, 'sessions', encodeWorkDirKey(join(homeDir, `stale-${i}`)), `s_stale_${i}`),
      workDir: join(homeDir, `stale-${i}`),
    };
  }

  async function writeSessionIndexLines(lines: readonly unknown[]): Promise<void> {
    const text = `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`;
    await fsp.writeFile(join(homeDir, 'session_index.jsonl'), text, 'utf8');
  }

  async function readSessionIndexIds(): Promise<{
    ids: Set<string>;
    tombstoned: Set<string>;
    lines: string[];
  }> {
    const raw = await fsp.readFile(join(homeDir, 'session_index.jsonl'), 'utf8');
    const lines = raw.trim().split('\n');
    const ids = new Set<string>();
    const tombstoned = new Set<string>();
    for (const line of lines) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (parsed['deleted'] === true) {
        tombstoned.add(parsed['sessionId'] as string);
      } else {
        ids.add(parsed['sessionId'] as string);
      }
    }
    return { ids, tombstoned, lines };
  }

  it('drops session-index entries whose session dir is gone, keeping live entries and tombstones', async () => {
    const fresh: SessionIndexLine[] = [];
    const lines: unknown[] = [];
    for (let i = 0; i < 20; i++) lines.push(staleEntry(i));
    for (let i = 0; i < 8; i++) {
      const sessionDir = join(homeDir, 'sessions', encodeWorkDirKey(join(homeDir, `fresh-${i}`)), `s_fresh_${i}`);
      await fsp.mkdir(sessionDir, { recursive: true });
      const entry: SessionIndexLine = {
        sessionId: `s_fresh_${i}`,
        sessionDir,
        workDir: join(homeDir, `fresh-${i}`),
      };
      fresh.push(entry);
      lines.push(entry);
    }
    lines.push({ sessionId: 's_gone_0', deleted: true });
    lines.push({ sessionId: 's_gone_1', deleted: true });
    lines.push('not-json');
    await writeSessionIndexLines(lines);

    const list = await build().list();
    expect(list).toHaveLength(28);

    const { ids, tombstoned, lines: compacted } = await readSessionIndexIds();
    expect(compacted).toHaveLength(10);
    expect([...ids].toSorted()).toEqual(fresh.map((entry) => entry.sessionId).toSorted());
    expect([...tombstoned].toSorted()).toEqual(['s_gone_0', 's_gone_1']);

    const afterRestart = await restart().list();
    expect(afterRestart).toHaveLength(28);
  });

  it('leaves a mostly-fresh session index byte-identical', async () => {
    await seedSessionIndex([staleEntry(0), staleEntry(1), staleEntry(2), staleEntry(3)]);
    const before = await fsp.readFile(join(homeDir, 'session_index.jsonl'), 'utf8');

    await build().list();

    expect(await fsp.readFile(join(homeDir, 'session_index.jsonl'), 'utf8')).toBe(before);
  });

  it('keeps entries appended while the compaction scans session dirs', async () => {
    const lines: unknown[] = [];
    for (let i = 0; i < 20; i++) lines.push(staleEntry(i));
    const gateDir = join(homeDir, 'sessions', encodeWorkDirKey(join(homeDir, 'gate')), 's_gate');
    await fsp.mkdir(gateDir, { recursive: true });
    lines.push({ sessionId: 's_gate', sessionDir: gateDir, workDir: join(homeDir, 'gate') });
    await writeSessionIndexLines(lines);

    let statEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      statEntered = resolve;
    });
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const hostFs = new HostFileSystem();
    const gated = Object.create(hostFs) as IHostFileSystem;
    let first = true;
    gated.stat = async (path: string) => {
      if (path === gateDir && first) {
        first = false;
        statEntered();
        await gate;
      }
      return hostFs.stat(path);
    };

    const listPromise = build(gated).list();
    await entered;
    const appendedDir = join(homeDir, 'sessions', encodeWorkDirKey(join(homeDir, 'new')), 's_new');
    await fsp.mkdir(appendedDir, { recursive: true });
    appendLogs.append('', 'session_index.jsonl', {
      sessionId: 's_new',
      sessionDir: appendedDir,
      workDir: join(homeDir, 'new'),
    });
    await appendLogs.flush();
    releaseGate();
    await listPromise;

    const { ids, lines: compacted } = await readSessionIndexIds();
    expect(ids.has('s_new')).toBe(true);
    expect(ids.has('s_gate')).toBe(true);
    expect(compacted).toHaveLength(2);
  });

  it('keeps the original file when the compaction rewrite fails and compacts on the next startup', async () => {
    const lines: unknown[] = [];
    for (let i = 0; i < 20; i++) lines.push(staleEntry(i));
    const liveDir = join(homeDir, 'sessions', encodeWorkDirKey(join(homeDir, 'live')), 's_live');
    await fsp.mkdir(liveDir, { recursive: true });
    lines.push({ sessionId: 's_live', sessionDir: liveDir, workDir: join(homeDir, 'live') });
    await writeSessionIndexLines(lines);
    const before = await fsp.readFile(join(homeDir, 'session_index.jsonl'), 'utf8');

    const flaky = new WriteFailingStorage(homeDir);
    flaky.failingKey = 'session_index.jsonl';

    const list = await build(new HostFileSystem(), flaky).list();
    expect(list).toHaveLength(21);
    expect(await fsp.readFile(join(homeDir, 'session_index.jsonl'), 'utf8')).toBe(before);

    flaky.failingKey = undefined;
    await restart(new HostFileSystem(), flaky).list();

    const { ids, lines: compacted } = await readSessionIndexIds();
    expect([...ids]).toEqual(['s_live']);
    expect(compacted).toHaveLength(1);
  });

describe('implicit project resolution', () => {
  let lab: LayoutLab;
  const isolated: Array<ReturnType<typeof createScopedTestHost>> = [];

  beforeEach(() => {
    lab = createLayoutLab('ws-resolve-');
  });

  afterEach(() => {
    for (const host of isolated.splice(0)) host.dispose();
    lab.dispose();
  });

  function real(path: string): string {
    return normalize(realpathSync(path));
  }

  function repository(): { readonly main: string; readonly worktree: string } {
    const main = mainCheckout(lab.dir('app'));
    const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'));
    return { main, worktree };
  }

  async function seedSession(bucket: string, sessionId: string, meta: Record<string, unknown> = {}): Promise<void> {
    const dir = join(homeDir, 'sessions', bucket, sessionId);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      join(dir, 'state.json'),
      JSON.stringify({ version: 2, createdAt: 1, updatedAt: 1, ...meta }),
      'utf8',
    );
  }

  function implicitEntry(root: string): PersistedProjectEntry {
    return {
      root,
      name: root.split(/[\\/]/).pop() ?? root,
      kind: 'implicit',
      created_at: '2026-01-01T00:00:00.000Z',
      last_opened_at: '2026-01-01T00:00:00.000Z',
    };
  }

  function buildIsolated(): IProjectService {
    const fileStorage = new FileStorageService(homeDir);
    const hostFs = new HostFileSystem();
    const host = createScopedTestHost([
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IAppendLogStore, new AppendLogStore(fileStorage, noopLog)),
      stubPair(ILogService, noopLog),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IHostFileSystem, hostFs),
      stubPair(IProjectLocalConfigService, new FileProjectLocalConfigService(stubBootstrap(homeDir), hostFs)),
      stubPair(IEventService, { publish: () => {}, subscribe: () => ({ dispose: () => {} }) } as unknown as IEventService),
      stubPair(IHostEnvironment, stubHostEnvironment(osHome)),
      stubPair(ITelemetryService, recordingTelemetry),
      stubPair(IProjectTrustStore, trustStoreFor(fileStorage)),
    ], scopedTestServices);
    isolated.push(host);
    return host.app.accessor.get(IProjectService);
  }

  it('registers the main checkout, not the worktree, when a fresh worktree resolves first', async () => {
    const { main, worktree } = repository();

    const resolved = await build().resolveImplicit(worktree);

    expect(resolved).toMatchObject({ id: encodeWorkDirKey(real(main)), root: real(main), kind: 'implicit' });
    expect(Object.keys((await readRegistry()).workspaces)).toEqual([encodeWorkDirKey(real(main))]);
    expect(published.map((event) => event.type)).toEqual(['event.workspace.created']);
  });

  it('groups a subdirectory of the main checkout into the project registered at the checkout', async () => {
    const { main } = repository();
    const registry = build();
    const project = await registry.resolveImplicit(main);

    const nested = await registry.resolveImplicit(lab.dir('app', 'src'));

    expect(nested).toEqual({ ...project, lastOpenedAt: nested.lastOpenedAt });
    expect(project.id).toBe(encodeWorkDirKey(main));
  });

  it('groups a worktree reached through a symlinked path into the existing main checkout project', async () => {
    const { main, worktree } = repository();
    const registry = build();
    const project = await registry.resolveImplicit(main);
    const link = `${lab.base}/app-fix-link`;
    await fsp.symlink(worktree, link, 'dir');

    expect((await registry.resolveImplicit(link)).id).toBe(project.id);
    expect((await registry.resolveImplicit(worktree)).id).toBe(project.id);
    expect(await registry.list()).toHaveLength(1);
  });

  it('never looks at the directories of other implicit projects while it resolves a repository', async () => {
    const { main, worktree } = repository();
    const share = '/unreachable-share/project';
    await writeProjectsJson({ [encodeWorkDirKey(share)]: implicitEntry(share) });
    const hostFs = new HostFileSystem();
    const calls = [vi.spyOn(hostFs, 'realpath'), vi.spyOn(hostFs, 'stat'), vi.spyOn(hostFs, 'lstat')];
    const registry = build(hostFs);

    expect(await registry.peekImplicit(worktree)).toMatchObject({ root: real(main) });
    expect((await registry.resolveImplicit(worktree)).root).toBe(real(main));

    expect(calls.flatMap((call) => call.mock.calls.map(([path]) => path))).not.toContain(share);
  });

  it('moves a worktree whose own project holds no sessions over to the main checkout project', async () => {
    const { main, worktree } = repository();
    await writeProjectsJson({
      [encodeWorkDirKey(main)]: implicitEntry(main),
      [encodeWorkDirKey(worktree)]: implicitEntry(worktree),
    });

    const resolved = await build().resolveImplicit(worktree);

    expect(resolved.id).toBe(encodeWorkDirKey(main));
  });

  it('keeps an existing worktree project that holds sessions, archived ones included', async () => {
    const { main, worktree } = repository();
    await writeProjectsJson({
      [encodeWorkDirKey(main)]: implicitEntry(main),
      [encodeWorkDirKey(worktree)]: implicitEntry(worktree),
    });
    await seedSession(encodeWorkDirKey(worktree), 's-archived', { cwd: worktree, archived: true });
    const before = await fsp.readFile(join(homeDir, 'projects.json'), 'utf8');

    const registry = build();
    expect((await registry.list()).map((ws) => ws.id).toSorted()).toEqual(
      [encodeWorkDirKey(main), encodeWorkDirKey(worktree)].toSorted(),
    );
    expect(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')).toBe(before);

    const resolved = await registry.resolveImplicit(worktree);
    expect(resolved).toMatchObject({ id: encodeWorkDirKey(worktree), root: slashPathOf(worktree) });
  });

  it('counts a session in a Windows casing alias bucket as the own project holding sessions', async () => {
    const typedRoot = 'C:\\Users\\Me\\app-fix';
    const aliasRoot = 'c:\\users\\me\\app-fix';
    await writeProjectsJson({
      [encodeWorkDirKey(typedRoot)]: implicitEntry(typedRoot),
      [encodeWorkDirKey(aliasRoot)]: implicitEntry(aliasRoot),
    });
    await seedSession(encodeWorkDirKey(aliasRoot), 's-alias', { cwd: aliasRoot });

    const resolved = await build(allDirsHostFs()).resolveImplicit('C:/Users/Me/app-fix');

    expect(resolved.id).toBe(encodeWorkDirKey(typedRoot));
  });

  it('resolves the original directory of an implicit project whose primary moved to that project', async () => {
    const original = lab.dir('app');
    const moved = lab.dir('app-moved');
    const id = encodeWorkDirKey(original);
    await writeProjectsJson({ [id]: implicitEntry(moved) });
    await seedSession(id, 's-old', { cwd: original });

    const resolved = await build().resolveImplicit(original);

    expect(resolved).toMatchObject({ id, root: slashPathOf(moved) });
  });

  it('keeps worktrees and subdirectories out of a project whose primary an older version moved out of their repository', async () => {
    const { main, worktree } = repository();
    const subdir = lab.dir('app', 'src');
    const id = encodeWorkDirKey(main);
    const moved = { id, root: mainCheckout(lab.dir('other')) };
    await writeProjectsJson({ [id]: { ...implicitEntry(main), root: moved.root } });
    const registry = build();

    for (const dir of [worktree, subdir]) {
      expect(await registry.resolveImplicit(dir)).toMatchObject({ id: encodeWorkDirKey(dir), root: slashPathOf(dir) });
    }
    expect(await registry.resolveImplicit(main)).toMatchObject({ ...moved, root: slashPathOf(moved.root) });
    expect(await registry.resolveImplicit(lab.dir('other', 'src'))).toMatchObject({ ...moved, root: slashPathOf(moved.root) });
  });

  it('sends a deleted worktree project to the main checkout and revives it for its old sessions', async () => {
    const { main, worktree } = repository();
    const worktreeId = encodeWorkDirKey(worktree);
    await writeProjectsJson({
      [encodeWorkDirKey(main)]: implicitEntry(main),
      [worktreeId]: implicitEntry(worktree),
    });
    await seedSession(worktreeId, 's-old', { cwd: worktree });
    const registry = build();
    await registry.delete(worktreeId);

    expect((await registry.resolveImplicit(worktree)).id).toBe(encodeWorkDirKey(main));

    const revived = await registry.reviveImplicit(worktreeId, worktree);
    expect(revived).toMatchObject({ id: worktreeId, root: slashPathOf(worktree), kind: 'implicit' });
    expect((await readRegistry()).deleted_workspace_ids).toEqual([]);
  });

  it('revives a grouped bucket from the project root its worktree session recorded and refuses a bucket no recorded directory hashes to', async () => {
    const { main, worktree } = repository();
    const mainId = encodeWorkDirKey(real(main));
    const movedId = encodeWorkDirKey('/moved');
    await seedSessionIndex([
      { sessionId: 's-wt', sessionDir: join(homeDir, 'sessions', mainId, 's-wt'), workDir: `${worktree}/src`, projectRoot: real(main) },
      { sessionId: 's-moved', sessionDir: join(homeDir, 'sessions', movedId, 's-moved'), workDir: `${worktree}/src`, projectRoot: '/elsewhere' },
    ]);
    const registry = build();

    expect(await registry.reviveImplicit(mainId, `${worktree}/src`)).toMatchObject({ id: mainId, root: real(main) });
    await expect(registry.reviveImplicit(movedId, worktree)).rejects.toMatchObject({
      code: ErrorCodes.WORKSPACE_NOT_FOUND,
    });
    await expect(registry.reviveImplicit(encodeWorkDirKey('/nowhere'), worktree)).rejects.toMatchObject({
      code: ErrorCodes.WORKSPACE_NOT_FOUND,
    });
    await expect(registry.reviveImplicit('wm_00000000-0000-0000-0000-000000000000', worktree)).rejects.toMatchObject({
      code: ErrorCodes.WORKSPACE_NOT_FOUND,
    });
  });

  it('revives a removed repository project from the root a subdirectory session recorded after all of it is gone', async () => {
    const { main } = repository();
    const subdir = lab.dir('app', 'src', 'lib');
    const registry = build();
    const { id } = await registry.resolveImplicit(subdir);
    const windowsId = encodeWorkDirKey('C:/code/app');
    await seedSessionIndex([
      { sessionId: 's-sub', sessionDir: join(homeDir, 'sessions', id, 's-sub'), workDir: subdir, projectRoot: main },
      { sessionId: 's-win', sessionDir: join(homeDir, 'sessions', windowsId, 's-win'), workDir: 'C:\\code\\app\\src', projectRoot: 'C:\\code\\app' },
    ]);
    await registry.delete(id);
    await fsp.rm(main, { recursive: true });

    expect(await registry.reviveImplicit(id, subdir)).toMatchObject({ id, root: slashPathOf(main), kind: 'implicit' });
    expect((await readRegistry()).deleted_workspace_ids).toEqual([]);
    expect(await registry.reviveImplicit(windowsId, 'C:\\code\\app\\src')).toMatchObject({ id: windowsId, root: 'C:/code/app' });
  });

  it('never registers a worktree project from grouped session-index lines on restart', async () => {
    const { main, worktree } = repository();
    const mainId = encodeWorkDirKey(main);
    await writeProjectsJson({ [mainId]: implicitEntry(main) });
    await seedSessionIndex([
      { sessionId: 's-grouped', sessionDir: join(homeDir, 'sessions', mainId, 's-grouped'), workDir: worktree },
    ]);

    expect((await build().list()).map((ws) => ws.id)).toEqual([mainId]);
    expect(Object.keys((await readRegistry()).workspaces)).toEqual([mainId]);
  });

  it('rebuilds the main checkout project, and no worktree project, from a cleared catalog', async () => {
    const { main, worktree } = repository();
    const other = repository2();
    const mainId = encodeWorkDirKey(real(main));
    const literalId = encodeWorkDirKey(other.main);
    const legacyWorktreeId = encodeWorkDirKey(other.worktree);
    await seedSessionIndex([
      { sessionId: 's-1', sessionDir: join(homeDir, 'sessions', mainId, 's-1'), workDir: worktree, projectRoot: real(main) },
      { sessionId: 's-2', sessionDir: join(homeDir, 'sessions', literalId, 's-2'), workDir: `${other.main}/src`, projectRoot: other.main },
      { sessionId: 's-3', sessionDir: join(homeDir, 'sessions', legacyWorktreeId, 's-3'), workDir: other.worktree },
      { sessionId: 's-4', sessionDir: join(homeDir, 'sessions', encodeWorkDirKey('/gone'), 's-4'), workDir: `${worktree}/missing`, projectRoot: '/elsewhere' },
      { sessionId: 's-5', sessionDir: join(homeDir, 'sessions', encodeWorkDirKey('/gone/app'), 's-5'), workDir: '/gone/app/src', projectRoot: '/gone/app' },
    ]);

    const rebuilt = await build().list();

    expect(rebuilt.map((ws) => [ws.id, ws.root]).toSorted()).toEqual(
      [
        [mainId, real(main)],
        [literalId, slashPathOf(other.main)],
        [legacyWorktreeId, slashPathOf(other.worktree)],
        [encodeWorkDirKey('/gone/app'), '/gone/app'],
      ].toSorted(),
    );
  });

  function repository2(): { readonly main: string; readonly worktree: string } {
    const main = mainCheckout(lab.dir('lib'));
    mkdirSync(`${main}/src`, { recursive: true });
    const worktree = linkedWorktree(`${main}/.git`, lab.dir('lib-fix'));
    return { main, worktree };
  }

  it('converges two processes resolving two fresh worktrees on one main checkout project', async () => {
    const main = mainCheckout(lab.dir('app'));
    const first = linkedWorktree(`${main}/.git`, lab.dir('app-one'));
    const second = linkedWorktree(`${main}/.git`, lab.dir('app-two'));

    const [a, b] = await Promise.all([
      buildIsolated().resolveImplicit(first),
      buildIsolated().resolveImplicit(second),
    ]);

    expect(a.id).toBe(b.id);
    expect(Object.keys((await readRegistry()).workspaces)).toEqual([a.id]);
  });

  it('keeps a directory below a home repository on its own project', async () => {
    const home = mainCheckout(lab.dir('home'));
    const notes = lab.dir('home', 'notes');

    const resolved = await build(new HostFileSystem(), undefined, home).resolveImplicit(notes);

    expect(resolved).toMatchObject({ id: encodeWorkDirKey(notes), root: slashPathOf(notes) });
  });

  it('keeps a directory under an empty .git directory on its own project', async () => {
    lab.dir('emptygit', '.git');
    const subdir = lab.dir('emptygit', 'sub');

    const resolved = await build().resolveImplicit(subdir);

    expect(resolved).toMatchObject({ id: encodeWorkDirKey(subdir), root: slashPathOf(subdir) });
    expect(tracked).toEqual([{ event: 'project_locate_degraded', properties: { reason: 'unreadable-dotgit' } }]);
  });

  it('keeps a forged worktree pointer on its own project and reports it once however often it is asked', async () => {
    const { main } = repository();
    const evil = forgedPointer(lab.dir('evil'), `${main}/.git/worktrees/app-fix`);
    const registry = build();

    expect((await registry.resolveImplicit(evil)).root).toBe(slashPathOf(evil));
    expect((await registry.peekImplicit(evil)).root).toBe(slashPathOf(evil));
    expect((await registry.resolveImplicit(evil)).root).toBe(slashPathOf(evil));

    expect(tracked).toEqual([{ event: 'project_locate_degraded', properties: { reason: 'backpointer-mismatch' } }]);
    expect(warnings).toEqual([
      expect.objectContaining({ fields: expect.objectContaining({ reason: 'backpointer-mismatch', dir: slashPathOf(evil) }) }),
    ]);
  });

  it('peeks the same decision without writing the catalog', async () => {
    const { main, worktree } = repository();
    const registry = build();
    await registry.list();
    const before = await fsp.readFile(join(homeDir, 'projects.json'), 'utf8');

    const decision = await registry.peekImplicit(worktree);

    expect(decision).toEqual({ id: encodeWorkDirKey(real(main)), root: real(main) });
    expect(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')).toBe(before);
    expect(published).toEqual([]);
  });

  it('accepts the checkouts of the project repository as working directories and nothing a project only registers', async () => {
    const { main, worktree } = repository();
    const registered = lab.dir('lib');
    const registry = build();
    const project = await registry.create({ root: main, additionalDirs: [registered] });

    expect(await registry.acceptsWorkDir(project, main)).toBe(true);
    expect(await registry.acceptsWorkDir(project, lab.dir('app', 'src'))).toBe(true);
    expect(await registry.acceptsWorkDir(project, lab.dir('app-fix', 'src'))).toBe(true);
    expect(await registry.acceptsWorkDir({ root: worktree }, main)).toBe(true);
    expect(await registry.projectDirAt(project, lab.dir('app-fix', 'src'))).toBe(real(worktree));
    expect(await registry.acceptsWorkDir(project, registered)).toBe(false);
    expect(await registry.acceptsWorkDir(project, mainCheckout(lab.dir('other')))).toBe(false);
  });

  it('accepts a working directory where the resolver would group it and nowhere a home repository would', async () => {
    const home = mainCheckout(lab.dir('home'));
    const notes = lab.dir('home', 'notes');
    const { main, worktree } = repository();
    const registry = build(new HostFileSystem(), undefined, home);

    expect((await registry.resolveImplicit(notes)).root).toBe(slashPathOf(notes));
    expect(await registry.acceptsWorkDir({ root: home }, notes)).toBe(false);
    expect((await registry.resolveImplicit(worktree)).root).toBe(real(main));
    expect(await registry.acceptsWorkDir({ root: real(main) }, worktree)).toBe(true);
  });

  it('writes and persists clientKind and visibility for newly created projects by client kind', async () => {
    const cliDir = join(homeDir, 'cli-proj');
    const cliImplicitDir = join(homeDir, 'cli-implicit');
    const desktopDir = join(homeDir, 'desktop-proj');
    const unknownDir = join(homeDir, 'unknown-proj');
    for (const dir of [cliDir, cliImplicitDir, desktopDir, unknownDir]) mkdirSync(dir);

    const cli = build(new HostFileSystem(), undefined, osHome, 'cli');
    const managed = await cli.create({ root: cliDir });
    const implicit = await cli.resolveImplicit(cliImplicitDir);
    expect(managed).toMatchObject({ kind: 'managed', clientKind: 'cli', visibility: ['cli'] });
    expect(implicit).toMatchObject({ kind: 'implicit', clientKind: 'cli', visibility: ['cli'] });

    currentHost?.dispose();
    const desktopService = build(new HostFileSystem(), undefined, osHome, 'desktop');
    const desktopProject = await desktopService.create({ root: desktopDir });
    expect(desktopProject.clientKind).toBe('desktop');
    expect(desktopProject.visibility).toEqual(['desktop', 'cli']);

    currentHost?.dispose();
    const unknownService = build();
    const unknownProject = await unknownService.create({ root: unknownDir });
    expect(unknownProject.clientKind).toBeUndefined();
    expect(unknownProject.visibility).toBeUndefined();

    const onDisk = JSON.parse(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')) as PersistedProjectsFile;
    expect(onDisk.schema_version).toBe(2);
    expect(onDisk.projects[managed.id]).toMatchObject({ client_kind: 'cli', visibility: ['cli'] });
    expect(onDisk.projects[implicit.id]).toMatchObject({ client_kind: 'cli', visibility: ['cli'] });
    expect(onDisk.projects[desktopProject.id]).toMatchObject({
      client_kind: 'desktop',
      visibility: ['desktop', 'cli'],
    });
    expect(onDisk.projects[unknownProject.id]).not.toHaveProperty('client_kind');
    expect(onDisk.projects[unknownProject.id]).not.toHaveProperty('visibility');
  });

  it('does not overwrite or narrow clientKind and visibility when resolveImplicit reuses an existing project', async () => {
    const legacyDir = join(homeDir, 'legacy');
    const cliDir = join(homeDir, 'cli-reuse');
    mkdirSync(legacyDir);
    mkdirSync(cliDir);

    const legacyService = build();
    const legacy = await legacyService.resolveImplicit(legacyDir);

    currentHost?.dispose();
    const cliService = build(new HostFileSystem(), undefined, osHome, 'cli');
    const reusedLegacy = await cliService.resolveImplicit(legacyDir);
    expect(reusedLegacy.clientKind).toBeUndefined();
    expect(reusedLegacy.visibility).toBeUndefined();
    const cliProject = await cliService.resolveImplicit(cliDir);

    currentHost?.dispose();
    const desktopService = build(new HostFileSystem(), undefined, osHome, 'desktop');
    const reusedCli = await desktopService.resolveImplicit(cliDir);
    expect(reusedCli).toMatchObject({ clientKind: 'cli', visibility: ['cli'] });
    expect(legacy.id).toBe(reusedLegacy.id);
    expect(cliProject.id).toBe(reusedCli.id);
  });

  it('preserves clientKind and visibility from session_index.jsonl when rebuilding, merging, and reviving implicit projects', async () => {
    const taggedDir = join(homeDir, 'tagged');
    const legacyDir = join(homeDir, 'legacy-index');
    const taggedId = encodeWorkDirKey(taggedDir);
    const legacyId = encodeWorkDirKey(legacyDir);
    await seedSessionIndex([
      {
        sessionId: 's1',
        sessionDir: join(homeDir, 'sessions', taggedId, 's1'),
        workDir: taggedDir,
        clientKind: 'vscode',
        visibility: ['cli', 'vscode', 'acp'],
      },
      {
        sessionId: 's2',
        sessionDir: join(homeDir, 'sessions', legacyId, 's2'),
        workDir: legacyDir,
      },
    ]);

    const service = build();
    const list = await service.list();
    expect(list.find((ws) => ws.id === taggedId)).toMatchObject({
      clientKind: 'vscode',
      visibility: ['cli', 'vscode', 'acp'],
    });
    const legacy = list.find((ws) => ws.id === legacyId);
    expect(legacy?.clientKind).toBeUndefined();
    expect(legacy?.visibility).toBeUndefined();

    await service.delete(taggedId);
    const revived = await service.reviveImplicit(taggedId, taggedDir);
    expect(revived).toMatchObject({ clientKind: 'vscode', visibility: ['cli', 'vscode', 'acp'] });
  });

  it('unions visibility across session index entries of the same implicit bucket when rebuilding', async () => {
    const widenedDir = join(homeDir, 'widened-bucket');
    const desktopDir = join(homeDir, 'desktop-bucket');
    const widenedId = encodeWorkDirKey(widenedDir);
    const desktopId = encodeWorkDirKey(desktopDir);
    await seedSessionIndex([
      {
        sessionId: 's1',
        sessionDir: join(homeDir, 'sessions', widenedId, 's1'),
        workDir: widenedDir,
        clientKind: 'cli',
        visibility: ['cli', 'vscode', 'acp'],
      },
      {
        sessionId: 's2',
        sessionDir: join(homeDir, 'sessions', widenedId, 's2'),
        workDir: widenedDir,
        clientKind: 'cli',
        visibility: ['cli', 'vscode', 'acp', 'desktop'],
      },
      {
        sessionId: 's3',
        sessionDir: join(homeDir, 'sessions', desktopId, 's3'),
        workDir: desktopDir,
        clientKind: 'cli',
        visibility: ['cli', 'vscode', 'acp'],
      },
      {
        sessionId: 's4',
        sessionDir: join(homeDir, 'sessions', desktopId, 's4'),
        workDir: desktopDir,
        clientKind: 'desktop',
      },
    ]);

    const service = build();
    const list = await service.list();
    expect(list.find((ws) => ws.id === widenedId)).toMatchObject({
      clientKind: 'cli',
      visibility: ['cli', 'vscode', 'acp', 'desktop'],
    });
    const desktopBucket = list.find((ws) => ws.id === desktopId);
    expect(desktopBucket?.clientKind).toBe('cli');
    expect(desktopBucket?.visibility).toBeUndefined();

    await service.delete(widenedId);
    const revived = await service.reviveImplicit(widenedId, widenedDir);
    expect(revived).toMatchObject({ clientKind: 'cli', visibility: ['cli', 'vscode', 'acp', 'desktop'] });
  });

  it('addVisibleClients only adds client kinds and leaves unrestricted projects untouched', async () => {
    const cliDir = join(homeDir, 'cli-widen');
    const openDir = join(homeDir, 'open-widen');
    mkdirSync(cliDir);
    mkdirSync(openDir);

    const initial = build();
    const openProject = await initial.resolveImplicit(openDir);
    currentHost?.dispose();

    const cli = build(new HostFileSystem(), undefined, osHome, 'cli');
    const cliProject = await cli.resolveImplicit(cliDir);

    const updated = await cli.addVisibleClients(cliProject.id, ['desktop']);
    expect(updated?.visibility).toEqual(['cli', 'desktop']);

    published = [];
    await cli.addVisibleClients(cliProject.id, ['desktop', 'cli']);
    expect(published).toEqual([]);

    currentHost?.dispose();
    const unrestricted = build();
    await unrestricted.addVisibleClients(openProject.id, ['desktop']);
    expect((await unrestricted.get(openProject.id))?.visibility).toBeUndefined();
    expect(published).toEqual([]);

    const persisted = await restart().get(cliProject.id);
    expect(persisted?.visibility).toEqual(['cli', 'desktop']);
  });

  it('unions visibility across all session_index.jsonl entries in a bucket and keeps unrestricted entries dominant', async () => {
    const unionDir = join(homeDir, 'union-bucket');
    const mixedDir = join(homeDir, 'mixed-bucket');
    const unionId = encodeWorkDirKey(unionDir);
    const mixedId = encodeWorkDirKey(mixedDir);
    const unionLines = [
      {
        sessionId: 's-cli',
        sessionDir: join(homeDir, 'sessions', unionId, 's-cli'),
        workDir: unionDir,
        clientKind: 'cli' as const,
        visibility: ['cli' as const],
      },
      {
        sessionId: 's-desk',
        sessionDir: join(homeDir, 'sessions', unionId, 's-desk'),
        workDir: unionDir,
        clientKind: 'desktop' as const,
        visibility: ['desktop' as const, 'cli' as const],
      },
    ];
    await seedSessionIndex([
      ...unionLines,
      {
        sessionId: 's-legacy',
        sessionDir: join(homeDir, 'sessions', mixedId, 's-legacy'),
        workDir: mixedDir,
      },
      {
        sessionId: 's-cli-mixed',
        sessionDir: join(homeDir, 'sessions', mixedId, 's-cli-mixed'),
        workDir: mixedDir,
        clientKind: 'cli',
        visibility: ['cli'],
      },
    ]);

    const service = build();
    const list = await service.list();
    expect(list.find((ws) => ws.id === unionId)).toMatchObject({
      clientKind: 'cli',
      visibility: ['cli', 'desktop'],
    });
    expect(list.find((ws) => ws.id === mixedId)?.visibility).toBeUndefined();

    await service.delete(unionId);
    expect((await service.reviveImplicit(unionId, unionDir)).visibility).toEqual(['cli', 'desktop']);
    await service.delete(mixedId);
    expect((await service.reviveImplicit(mixedId, mixedDir)).visibility).toBeUndefined();

    currentHost?.dispose();
    await seedSessionIndex(unionLines.toReversed());
    await fsp.rm(join(homeDir, 'projects.json'), { force: true });
    const reversed = (await restart().list()).find((ws) => ws.id === unionId);
    expect(new Set(reversed?.visibility)).toEqual(new Set(['cli', 'desktop']));
  });

  it('widens an existing implicit project from session_index.jsonl during startup merge', async () => {
    const dir = join(homeDir, 'heal-existing');
    mkdirSync(dir);
    const cli = build(new HostFileSystem(), undefined, osHome, 'cli');
    const project = await cli.resolveImplicit(dir);
    expect(project.visibility).toEqual(['cli']);
    currentHost?.dispose();

    await seedSessionIndex([
      {
        sessionId: 's-widened',
        sessionDir: join(homeDir, 'sessions', project.id, 's-widened'),
        workDir: dir,
        clientKind: 'cli',
        visibility: ['cli', 'desktop'],
      },
    ]);
    const healed = await restart().get(project.id);
    expect(healed?.visibility).toEqual(['cli', 'desktop']);
  });

  it('widens a restricted project to unrestricted when an unrestricted session joins it', async () => {
    const dir = join(homeDir, 'sdk-unrestricted');
    mkdirSync(dir);
    const cli = build(new HostFileSystem(), undefined, osHome, 'cli');
    const project = await cli.resolveImplicit(dir);
    expect(project.visibility).toEqual(['cli']);

    published = [];
    const updated = await cli.addVisibleClients(project.id, undefined);
    expect(updated?.clientKind).toBe('cli');
    expect(updated?.visibility).toBeUndefined();
    expect(published).toHaveLength(1);

    const onDisk = JSON.parse(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')) as PersistedProjectsFile;
    expect(onDisk.projects[project.id]).toMatchObject({ client_kind: 'cli' });
    expect(onDisk.projects[project.id]).not.toHaveProperty('visibility');
  });

  it('uses an explicit request clientKind over the host clientKind when creating projects', async () => {
    const webDir = join(homeDir, 'cli-web-implicit');
    const rcDir = join(homeDir, 'desktop-rc-managed');
    mkdirSync(webDir);
    mkdirSync(rcDir);

    const cliHost = build(new HostFileSystem(), undefined, osHome, 'cli');
    const implicit = await cliHost.resolveImplicit(webDir, 'cli/web');
    expect(implicit).toMatchObject({ clientKind: 'cli/web', visibility: ['desktop', 'cli'] });

    currentHost?.dispose();
    const desktopHost = build(new HostFileSystem(), undefined, osHome, 'desktop');
    const managed = await desktopHost.create({ root: rcDir, clientKind: 'desktop/rc' });
    expect(managed).toMatchObject({ clientKind: 'desktop/rc', visibility: ['desktop', 'cli'] });
  });
});

describe('projects.json migration and patch', () => {
  function createPersistence(storage = new FileStorageService(homeDir)): FileProjectPersistence {
    return new FileProjectPersistence(
      new JsonAtomicDocumentStore(storage),
      storage,
      stubBootstrap(homeDir),
    );
  }

  async function readProjects(): Promise<PersistedProjectsFile & Record<string, unknown>> {
    return JSON.parse(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')) as PersistedProjectsFile & Record<string, unknown>;
  }

  async function writeProjects(value: unknown): Promise<void> {
    await fsp.writeFile(join(homeDir, 'projects.json'), JSON.stringify(value), 'utf8');
  }

  async function backupFiles(): Promise<string[]> {
    return (await fsp.readdir(homeDir)).filter((name) =>
      name.startsWith('workspaces.json.pre-projects-migration-'),
    );
  }

  it('shares a parsed catalog across repeated reads until the file changes', async () => {
    await writeProjects({ schema_version: 2, projects: {}, deleted_project_ids: [] });
    const storage = new FileStorageService(homeDir);
    const docs = new JsonAtomicDocumentStore(storage);
    const get = vi.spyOn(docs, 'get');
    const persistence = new FileProjectPersistence(docs, storage, stubBootstrap(homeDir));
    try {
      const first = await persistence.load();
      for (let index = 0; index < 64; index += 1) {
        expect(await persistence.load()).toEqual(first);
      }
      expect(get.mock.calls.filter(([, key]) => key === 'projects.json')).toHaveLength(1);
      await persistence.update((catalog) => ({ ...catalog, deletedIds: ['wd_removed'] }));
      expect((await persistence.load())?.deletedIds).toEqual(['wd_removed']);
    } finally {
      persistence.dispose();
    }
  });

  it('observes same-sized atomic replacement even when the modification time is preserved', async () => {
    const original = { schema_version: 2, projects: {}, deleted_project_ids: ['old'] };
    await writeProjects(original);
    const persistence = createPersistence();
    try {
      expect((await persistence.load())?.deletedIds).toEqual(['old']);
      const target = join(homeDir, 'projects.json');
      const metadata = await fsp.stat(target);
      const replacement = join(homeDir, 'replacement.json');
      await fsp.writeFile(replacement, JSON.stringify({ ...original, deleted_project_ids: ['new'] }));
      await fsp.utimes(replacement, metadata.atime, metadata.mtime);
      await fsp.rename(replacement, target);
      expect((await persistence.load())?.deletedIds).toEqual(['new']);
      await fsp.writeFile(target, '{invalid');
      await expect(persistence.load()).rejects.toThrow();
      await writeProjects(original);
      expect((await persistence.load())?.deletedIds).toEqual(['old']);
    } finally {
      persistence.dispose();
    }
  });

  it('does not cache a snapshot when the file is atomically replaced during its read', async () => {
    const original = { schema_version: 2, projects: {}, deleted_project_ids: ['old'] };
    await writeProjects(original);
    const storage = new FileStorageService(homeDir);
    const docs = new JsonAtomicDocumentStore(storage);
    const get = docs.get.bind(docs);
    vi.spyOn(docs, 'get').mockImplementationOnce(async (scope, key) => {
      const value = await get(scope, key);
      await docs.set(scope, key, { ...original, deleted_project_ids: ['new'] });
      return value;
    });
    const persistence = new FileProjectPersistence(docs, storage, stubBootstrap(homeDir));
    try {
      expect((await persistence.load())?.deletedIds).toEqual(['old']);
      expect((await persistence.load())?.deletedIds).toEqual(['new']);
    } finally {
      persistence.dispose();
    }
  });

  it('migrates once, preserves source bytes, and ignores later legacy writes', async () => {
    const id = 'wm_legacy';
    const legacy = {
      version: 1,
      workspaces: {
        [id]: {
          root: homeDir,
          name: 'legacy',
          kind: 'managed',
          additional_dirs: ['/tmp/extra'],
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-02T00:00:00.000Z',
        },
      },
      deleted_workspace_ids: ['wd_deleted'],
      idempotency_keys: { retry: id },
      future_top_level: { nested: true },
    };
    await fsp.writeFile(join(homeDir, 'workspaces.json'), JSON.stringify(legacy), 'utf8');
    const before = await fsp.readFile(join(homeDir, 'workspaces.json'), 'utf8');

    const registry = build();
    expect((await registry.list()).map((workspace) => workspace.id)).toEqual([id]);
    const migrated = await readProjects();
    expect(migrated.schema_version).toBe(2);
    expect(migrated.projects[id]?.additional_dirs).toEqual(['/tmp/extra']);
    expect(migrated.migration).toMatchObject({
      source_file: 'workspaces.json',
      source_version: 1,
      source_sha256: createHash('sha256').update(before).digest('hex'),
    });
    expect(migrated['future_top_level']).toEqual({ nested: true });
    expect(await fsp.readFile(join(homeDir, 'workspaces.json'), 'utf8')).toBe(before);
    const backups = await backupFiles();
    expect(backups).toHaveLength(1);
    expect(await fsp.readFile(join(homeDir, backups[0]!), 'utf8')).toBe(before);

    await fsp.writeFile(
      join(homeDir, 'workspaces.json'),
      JSON.stringify({ version: 1, workspaces: {}, deleted_workspace_ids: [] }),
      'utf8',
    );
    expect((await restart().list()).map((workspace) => workspace.id)).toEqual([id]);
    expect((await restart().get(id))?.additionalDirs).toEqual(['/tmp/extra']);
    expect(await backupFiles()).toHaveLength(1);
    expect((await readProjects())['future_top_level']).toEqual({ nested: true });
  });

  it.each([
    { scenario: 'missing workspaces', legacy: {} },
    { scenario: 'non-object workspaces', legacy: { version: 1, workspaces: null } },
    {
      scenario: 'non-array deletion tombstones',
      legacy: { version: 1, workspaces: {}, deleted_workspace_ids: 'invalid' },
    },
  ])('rebuilds from the session index with $scenario', async ({ legacy }) => {
    const workDir = join(homeDir, 'recovered');
    const id = encodeWorkDirKey(workDir);
    await fsp.writeFile(join(homeDir, 'workspaces.json'), JSON.stringify(legacy), 'utf8');
    await seedSessionIndex([
      {
        sessionId: 's_recovered',
        sessionDir: join(homeDir, 'sessions', id, 's_recovered'),
        workDir,
      },
    ]);

    expect((await build().list()).map((workspace) => workspace.id)).toEqual([id]);
    const migrated = await readProjects();
    expect(migrated.projects[id]?.root).toBe(slashPathOf(workDir));
    expect(migrated.deleted_project_ids).toEqual([]);
  });

  it('initializes a fresh projects file without migration metadata', async () => {
    expect(await build().list()).toEqual([]);
    const file = await readProjects();
    expect(file).toMatchObject({
      schema_version: 2,
      projects: {},
      deleted_project_ids: [],
      idempotency_keys: {},
    });
    expect(file.migration).toBeUndefined();
  });

  it('rejects a newer schema without rebuilding from legacy data', async () => {
    await writeWorkspacesJson({});
    const invalid = { schema_version: 3, projects: {}, deleted_project_ids: [] };
    await writeProjects(invalid);
    await expect(build().list()).rejects.toThrow(/newer than supported/);
    expect(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')).toBe(JSON.stringify(invalid));
  });

  it('rejects malformed projects without rebuilding from legacy data', async () => {
    await writeWorkspacesJson({});
    await writeProjects({ schema_version: 2, projects: null, deleted_project_ids: [] });
    await expect(build().list()).rejects.toThrow(/invalid projects.json projects/);
  });

  it.each([
    { scenario: 'a single string', dirs: '/tmp/extra' },
    { scenario: 'a non-string array item', dirs: ['/tmp/extra', 42] },
  ])('rejects additional_dirs as $scenario in the new projects format', async ({ dirs }) => {
    await writeProjects({
      schema_version: 2,
      projects: {
        wm_bad: {
          root: homeDir,
          name: 'bad',
          kind: 'managed',
          additional_dirs: dirs,
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
      deleted_project_ids: [],
    });

    await expect(build().list()).rejects.toThrow(/invalid additional_dirs/);
  });

  it.each([
    { scenario: 'unknown', kind: 'manged' },
    { scenario: 'missing', kind: undefined },
  ])('rejects $scenario kind in schema-v2 projects', async ({ kind }) => {
    await writeProjects({
      schema_version: 2,
      projects: {
        wm_bad: {
          root: homeDir,
          name: 'bad',
          kind,
          additional_dirs: [],
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
      deleted_project_ids: [],
    });

    await expect(build().list()).rejects.toThrow(/invalid kind/);
  });

  it.each([undefined, 'manged'])('defaults kind %s to implicit during legacy migration', async (kind) => {
    await fsp.writeFile(join(homeDir, 'workspaces.json'), JSON.stringify({
      version: 1,
      workspaces: {
        wd_legacy: {
          root: homeDir,
          name: 'legacy',
          kind,
          additional_dirs: [],
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
    }), 'utf8');

    const list = await build().list();
    expect(list).toHaveLength(1);
    expect(list[0]?.kind).toBe('implicit');
  });

  it('keeps tolerant additional_dirs sanitation during legacy migration', async () => {
    await fsp.writeFile(join(homeDir, 'workspaces.json'), JSON.stringify({
      version: 1,
      workspaces: {
        wd_legacy: {
          root: homeDir,
          name: 'legacy',
          additional_dirs: '/tmp/legacy',
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
    }), 'utf8');

    const list = await build().list();
    expect(list).toHaveLength(1);
    expect(list[0]?.additionalDirs).toEqual([]);
  });

  it('coalesces concurrent first-load migration', async () => {
    const id = encodeWorkDirKey(homeDir);
    await writeWorkspacesJson({
      [id]: {
        root: homeDir,
        name: 'legacy',
        created_at: '2026-01-01T00:00:00.000Z',
        last_opened_at: '2026-01-02T00:00:00.000Z',
      },
    });
    const first = createPersistence();
    const second = createPersistence();
    try {
      const [a, b] = await Promise.all([first.load(), second.load()]);
      expect(a?.workspaces.map((workspace) => workspace.id)).toEqual([id]);
      expect(b?.workspaces.map((workspace) => workspace.id)).toEqual([id]);
      expect(await backupFiles()).toHaveLength(1);
      expect((await readProjects()).projects[id]?.name).toBe('legacy');
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it('reads an existing catalog without acquiring the write lock while another holder owns it', async () => {
    const id = encodeWorkDirKey(homeDir);
    await writeProjects({
      schema_version: 2,
      projects: {
        [id]: {
          root: homeDir,
          name: 'existing',
          kind: 'implicit',
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
      deleted_project_ids: [],
    });
    const lockTarget = join(homeDir, '.projects-write-lock');
    await fsp.writeFile(lockTarget, '', 'utf8');
    const release = await lockfile.lock(lockTarget, { stale: 60_000, realpath: false });
    const persistence = createPersistence();
    try {
      expect((await persistence.load())?.workspaces.map((workspace) => workspace.id)).toEqual([id]);
    } finally {
      persistence.dispose();
      await release();
    }
  }, 2_000);

  it('runs slow async mutators outside the cross-process lock and rebases on concurrent commits', async () => {
    const idA = 'wd_slow';
    const idB = 'wd_other';
    await writeProjects({
      schema_version: 2,
      projects: {
        [idA]: {
          root: '/slow',
          name: 'slow',
          kind: 'implicit',
          additional_dirs: [],
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
      deleted_project_ids: [],
    });
    const first = createPersistence();
    const lockTarget = join(homeDir, '.projects-write-lock');
    await fsp.writeFile(lockTarget, '', 'utf8');
    let releaseGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let mutatorRuns = 0;
    const lockModule = JSON.stringify(createRequire(import.meta.url).resolve('proper-lockfile'));
    const childScript = `
      const fs = require('node:fs/promises');
      const path = require('node:path');
      const lockfile = require(${lockModule});
      (async () => {
        const home = process.argv[1];
        const release = await lockfile.lock(path.join(home, '.projects-write-lock'), {
          retries: { retries: 40, factor: 1, minTimeout: 50, maxTimeout: 50 },
          stale: 5000,
          realpath: false,
        });
        try {
          const file = path.join(home, 'projects.json');
          const data = JSON.parse(await fs.readFile(file, 'utf8'));
          data.projects['wd_other'] = {
            root: '/other', name: 'other', kind: 'implicit', additional_dirs: [],
            created_at: '2026-01-01T00:00:00.000Z', last_opened_at: '2026-01-01T00:00:00.000Z',
          };
          const tmp = path.join(home, 'projects.child.tmp');
          await fs.writeFile(tmp, JSON.stringify(data), 'utf8');
          await fs.rename(tmp, file);
        } finally {
          await release();
        }
      })().catch((error) => { console.error(error); process.exit(1); });
    `;
    const runChild = (): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', childScript, homeDir], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`child failed (${code}): ${stderr}`))));
      });

    try {
      await first.load();
      const slowUpdate = first.update(async (catalog) => {
        mutatorRuns += 1;
        if (mutatorRuns === 1) await gate;
        return {
          ...catalog,
          workspaces: catalog.workspaces.map((workspace) =>
            workspace.id === idA ? { ...workspace, name: 'slow-renamed' } : workspace,
          ),
        };
      });
      await vi.waitFor(() => {
        expect(mutatorRuns).toBe(1);
      });
      expect(await fsp.stat(`${lockTarget}.lock`).then(() => true, () => false)).toBe(false);

      await runChild();
      releaseGate();
      await slowUpdate;

      expect(mutatorRuns).toBe(2);
      const saved = await readProjects();
      expect(saved.projects[idA]?.name).toBe('slow-renamed');
      expect(saved.projects[idB]?.name).toBe('other');
    } finally {
      releaseGate();
      first.dispose();
    }
  }, 15_000);

  it('returns a structured storage.locked error on lock timeout and recovers after release', async () => {
    await writeProjects({ schema_version: 2, projects: {}, deleted_project_ids: [] });
    const lockTarget = join(homeDir, '.projects-write-lock');
    await fsp.writeFile(lockTarget, '', 'utf8');
    const release = await lockfile.lock(lockTarget, { stale: 5_000, update: 1_000, realpath: false });
    const persistence = createPersistence();
    try {
      await persistence.load();
      const error = await persistence
        .update((catalog) => ({ ...catalog, deletedIds: ['wd_locked'] }))
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );

      expect(error).toBeDefined();
      expect(isStorageError(error, StorageErrors.codes.STORAGE_LOCKED)).toBe(true);
      if (!(error instanceof StorageError)) throw error;
      expect(error.code).toBe(StorageErrors.codes.STORAGE_LOCKED);
      expect(error.details).toMatchObject({
        op: 'update',
        path: normalize(lockTarget),
        waitedMs: expect.any(Number),
        retries: 120,
        errno: 'ELOCKED',
      });
      expect((error.cause as NodeJS.ErrnoException | undefined)?.code).toBe('ELOCKED');
      expect((await readProjects()).deleted_project_ids).toEqual([]);

      await release();
      await persistence.update((catalog) => ({ ...catalog, deletedIds: ['wd_recovered'] }));
      expect((await readProjects()).deleted_project_ids).toEqual(['wd_recovered']);
    } finally {
      persistence.dispose();
      await release().catch(() => undefined);
    }
  }, 15_000);

  it('serializes same-process lock acquisition across instances without lock contention', async () => {
    await writeProjects({ schema_version: 2, projects: {}, deleted_project_ids: [] });
    const storage = new FileStorageService(homeDir);
    let activeAppends = 0;
    let maxActiveAppends = 0;
    const append = storage.append.bind(storage);
    vi.spyOn(storage, 'append').mockImplementation(async (scope, key, data, options) => {
      if (key === '.projects-write-lock') {
        activeAppends += 1;
        maxActiveAppends = Math.max(maxActiveAppends, activeAppends);
      }
      try {
        await append(scope, key, data, options);
      } finally {
        if (key === '.projects-write-lock') activeAppends -= 1;
      }
    });
    const clients = [createPersistence(storage), createPersistence(storage), createPersistence(storage)];
    try {
      await Promise.all(clients.map((client) => client.load()));
      await Promise.all(
        Array.from({ length: 18 }, (_, index) =>
          clients[index % clients.length]!.update((catalog) => ({
            ...catalog,
            deletedIds: [...new Set([...catalog.deletedIds, `wd_${index}`])],
          })),
        ),
      );
      expect(maxActiveAppends).toBe(1);
      expect((await readProjects()).deleted_project_ids).toHaveLength(18);
    } finally {
      for (const client of clients) client.dispose();
    }
  });

  it('maps ELOCKED to a structured StorageError and keeps non-lock errors as I/O errors', () => {
    const elocked = Object.assign(new Error('Lock file is already being held'), { code: 'ELOCKED' });
    const mapped = toStorageLockError(elocked, {
      op: 'update',
      path: '/tmp/example/.projects-write-lock',
      waitedMs: 6_000,
      retries: 120,
    });
    expect(mapped.code).toBe(StorageErrors.codes.STORAGE_LOCKED);
    expect(mapped.cause).toBe(elocked);
    expect(mapped.details).toEqual({
      op: 'update',
      path: '/tmp/example/.projects-write-lock',
      waitedMs: 6_000,
      retries: 120,
      errno: 'ELOCKED',
    });

    const denied = toStorageLockError(Object.assign(new Error('denied'), { code: 'EACCES' }), {
      op: 'update',
      path: '/tmp/example/.projects-write-lock',
      waitedMs: 0,
      retries: 120,
    });
    expect(denied.code).toBe(StorageErrors.codes.STORAGE_PERMISSION_DENIED);
  });

  it('retries migration after transient snapshot conflicts', async () => {
    const storage = new FileStorageService(homeDir);
    const read = storage.read.bind(storage);
    let attempts = 0;
    vi.spyOn(storage, 'read').mockImplementation(async (scope, key) => {
      if (key === 'workspaces.json' && attempts < 6) {
        attempts += 1;
        return new TextEncoder().encode(JSON.stringify({ version: 1, workspaces: {}, attempt: attempts }));
      }
      return read(scope, key);
    });
    const persistence = createPersistence(storage);

    try {
      await expect(persistence.load()).rejects.toThrow(/changed repeatedly/);
      expect((await persistence.load())?.workspaces).toEqual([]);
    } finally {
      persistence.dispose();
    }
  });

  it('watches consecutive atomic projects replacements', async () => {
    const persistence = createPersistence();
    const id = 'wm_watch';
    const entry: PersistedProjectEntry = {
      root: homeDir,
      name: 'initial',
      kind: 'managed',
      additional_dirs: [],
      created_at: '2026-01-01T00:00:00.000Z',
      last_opened_at: '2026-01-01T00:00:00.000Z',
    };
    const replace = async (name: string): Promise<void> => {
      const temporary = join(homeDir, `projects-${name}.tmp`);
      await fsp.writeFile(
        temporary,
        JSON.stringify({
          schema_version: 2,
          projects: { [id]: { ...entry, name } },
          deleted_project_ids: [],
          idempotency_keys: {},
        }),
        'utf8',
      );
      await fsp.rename(temporary, join(homeDir, 'projects.json'));
    };

    try {
      await persistence.load();
      let events = 0;
      persistence.onDidChange(() => {
        events += 1;
      });
      await replace('first');
      await vi.waitFor(() => {
        expect(events).toBeGreaterThan(0);
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const firstEvents = events;

      await replace('second');
      await vi.waitFor(() => {
        expect(events).toBeGreaterThan(firstEvents);
      });
    } finally {
      persistence.dispose();
    }
  });

  it('merges concurrent patches and preserves unrelated records and extensions', async () => {
    const idA = 'wd_a';
    const idB = 'wd_b';
    const entry = (root: string, name: string): PersistedProjectEntry => ({
      root,
      name,
      kind: 'implicit',
      additional_dirs: [],
      created_at: '2026-01-01T00:00:00.000Z',
      last_opened_at: '2026-01-01T00:00:00.000Z',
    });
    await writeProjects({
      schema_version: 2,
      projects: {
        [idA]: entry('/a', 'a'),
        [idB]: { ...entry('/b', 'b'), icon: 'rocket-2' },
      },
      deleted_project_ids: [],
      idempotency_keys: { keep: idA },
      future_top_level: { nested: true },
    });
    const first = createPersistence();
    const second = createPersistence();
    try {
      await Promise.all([first.load(), second.load()]);
      await Promise.all([
        first.update((catalog) => ({
          ...catalog,
          workspaces: catalog.workspaces.map((workspace) =>
            workspace.id === idA ? { ...workspace, name: 'renamed-a' } : workspace,
          ),
        })),
        second.update((catalog) => ({
          ...catalog,
          workspaces: catalog.workspaces.map((workspace) =>
            workspace.id === idB ? { ...workspace, name: 'renamed-b' } : workspace,
          ),
        })),
      ]);
      const saved = await readProjects();
      expect(saved.projects[idA]?.name).toBe('renamed-a');
      expect(saved.projects[idB]?.name).toBe('renamed-b');
      expect((saved.projects[idB] as unknown as Record<string, unknown>)['icon']).toBe('rocket-2');
      expect(saved.idempotency_keys).toEqual({ keep: idA });
      expect(saved['future_top_level']).toEqual({ nested: true });

      const before = await fsp.readFile(join(homeDir, 'projects.json'), 'utf8');
      await first.update((catalog) => catalog);
      expect(await fsp.readFile(join(homeDir, 'projects.json'), 'utf8')).toBe(before);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it('applies every update when several clients update the catalog at once', async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `wd_${String(index)}`);
    await writeProjects({
      schema_version: 2,
      projects: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            root: `/${id}`,
            name: id,
            kind: 'implicit',
            additional_dirs: [],
            created_at: '2026-01-01T00:00:00.000Z',
            last_opened_at: '2026-01-01T00:00:00.000Z',
          },
        ]),
      ),
      deleted_project_ids: [],
    });
    const clients = [createPersistence(), createPersistence(), createPersistence()];
    try {
      await Promise.all(clients.map((client) => client.load()));
      await Promise.all(
        ids.map((id, index) =>
          clients[index % clients.length]!.update((catalog) => ({
            ...catalog,
            workspaces: catalog.workspaces.map((workspace) =>
              workspace.id === id ? { ...workspace, name: `renamed-${id}` } : workspace,
            ),
          })),
        ),
      );
      const saved = await readProjects();
      expect(Object.fromEntries(ids.map((id) => [id, saved.projects[id]?.name]))).toEqual(
        Object.fromEntries(ids.map((id) => [id, `renamed-${id}`])),
      );
    } finally {
      for (const client of clients) client.dispose();
    }
  });

  it('reads schema_version 1 and upgrades on the next patch', async () => {
    const id = encodeWorkDirKey(homeDir);
    await writeProjects({
      schema_version: 1,
      projects: {
        [id]: {
          root: homeDir,
          name: 'legacy',
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
      deleted_project_ids: [],
    });
    const persistence = createPersistence();
    try {
      expect((await persistence.load())?.workspaces.map((workspace) => workspace.id)).toEqual([id]);
      await persistence.update((catalog) => ({
        ...catalog,
        workspaces: catalog.workspaces.map((workspace) => ({
          ...workspace,
          lastOpenedAt: workspace.lastOpenedAt + 1,
        })),
      }));
      expect((await readProjects()).schema_version).toBe(2);
    } finally {
      persistence.dispose();
    }
  });

  it('reads Windows roots and directories written with backslashes in forward-slash form and saves them that way', async () => {
    const id = encodeWorkDirKey('C:\\Users\\me\\notes');
    await writeProjects({
      schema_version: 2,
      projects: {
        [id]: {
          root: 'C:\\Users\\me\\notes',
          name: 'notes',
          kind: 'implicit',
          additional_dirs: ['D:\\shared\\docs'],
          created_at: '2026-01-01T00:00:00.000Z',
          last_opened_at: '2026-01-01T00:00:00.000Z',
        },
      },
      deleted_project_ids: [],
    });
    const persistence = createPersistence();
    try {
      expect((await persistence.load())?.workspaces.map(({ id: projectId, root, additionalDirs }) => ({ id: projectId, root, additionalDirs }))).toEqual([
        { id, root: 'C:/Users/me/notes', additionalDirs: ['D:/shared/docs'] },
      ]);
      await persistence.update((catalog) => ({
        ...catalog,
        workspaces: catalog.workspaces.map((workspace) => ({ ...workspace, lastOpenedAt: workspace.lastOpenedAt + 1 })),
      }));
      expect((await readProjects()).projects[id]).toMatchObject({ root: 'C:/Users/me/notes', additional_dirs: ['D:/shared/docs'] });
    } finally {
      persistence.dispose();
    }
  });
});
});

describe('workspaceRootKey', () => {
  it('folds drive-letter casing and slash direction', () => {
    expect(workspaceRootKey('C:\\Users\\Foo\\Proj')).toBe('c:/users/foo/proj');
    expect(workspaceRootKey('c:/Users/Foo/Proj/')).toBe('c:/users/foo/proj');
    expect(workspaceRootKey('C:\\Users\\Foo\\Proj')).toBe(workspaceRootKey('c:/users/foo/proj'));
  });

  it('folds drive roots before separator stripping can mask the shape', () => {
    expect(workspaceRootKey('C:\\')).toBe('c:');
    expect(workspaceRootKey('C:\\')).toBe(workspaceRootKey('c:\\'));
    expect(workspaceRootKey('C:\\')).toBe(workspaceRootKey('c:/'));
  });

  it('folds UNC hosts and shares', () => {
    expect(workspaceRootKey('\\\\HOST\\Share\\Dir')).toBe('//host/share/dir');
    expect(workspaceRootKey('//HOST/Share/Dir/')).toBe('//host/share/dir');
  });

  it('strips trailing separators but never case-folds POSIX paths', () => {
    expect(workspaceRootKey('/tmp/Foo/')).toBe('/tmp/Foo');
    expect(workspaceRootKey('/tmp/Foo')).not.toBe(workspaceRootKey('/tmp/foo'));
  });
});
