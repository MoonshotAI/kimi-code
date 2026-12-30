import { promises as fsp } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Emitter } from '#/_base/event';
import { ScopeActivation } from '#/_base/di/scope';
import { createScopedTestHost, stubPair, type ScopedTestServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { encodeWorkDirKey } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { isVisibleToClient } from '#/app/clientKind/clientKind';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { IProjectService, type Project } from '#/app/project/project';
import { IProjectPersistence } from '#/app/project/projectPersistence';
import {
  ISessionIndex,
  ISessionIndexMirror,
  type SessionListQuery,
  type SessionSummary,
} from '#/app/sessionIndex/sessionIndex';
import {
  SESSION_COLLECTION,
  SESSION_INDEX_MANIFEST,
  SESSION_INDEX_SCHEMA_VERSION,
} from '#/app/sessionIndex/sessionIndexModel';
import { markSessionDirty } from '#/app/sessionIndex/sessionIndexDirtyJournal';
import { FileSessionIndex } from '#/app/sessionIndex/sessionIndexService';
import {
  readSessionSummary,
  SESSION_INDEX_SCAN_CACHE_DIR,
  summaryEquals,
} from '#/app/sessionIndex/sessionIndexSource';
import {
  drainSessionIndexMirror,
  SessionIndexMirror,
} from '#/app/sessionIndex/sessionIndexMirrorService';
import {
  drainQueryStoreDisposals,
  SESSION_INDEX_STORE_FILE,
  SqliteQueryStore,
} from '#/persistence/backends/sqlite/sqliteQueryStore';
import { SessionLockService } from '#/persistence/backends/node-fs/sessionLockService';
import { ISessionLockService, sessionOccupiedError } from '#/persistence/interface/sessionLock';
import { DATABASE_SECTION } from '#/persistence/configSection';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import {
  InvalidGroupCursorError,
  IQueryStore,
  QueryStoreVersionMismatchError,
  type Checkpoint,
  type ColumnPageQuery,
  type IQuery,
  type Page,
  type WriteOp,
} from '#/persistence/interface/queryStore';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { stubSessionIndexMirror } from './stubs';
import { stubBootstrap } from '../bootstrap/stubs';
import { stubConfigService } from '../config/stubs';
import { stubLog } from '../../_base/log/stubs';
import { stubQueryStore } from '../../persistence/interface/stubs';

const WORK_DIR = '/home/user/repo';

function canonicalIds(summaries: readonly SessionSummary[]): string[] {
  return [...summaries]
    .toSorted((a, b) => (a.updatedAt !== b.updatedAt ? b.updatedAt - a.updatedAt : a.id < b.id ? 1 : -1))
    .map((s) => s.id);
}

describe('FileSessionIndex (legacy)', () => {
  let homeDir: string;
  let sessionsDir: string;
  let projectId: string;
  let disposeHost: (() => void) | undefined;

  beforeEach(async () => {
    homeDir = await fsp.mkdtemp(join(os.tmpdir(), 'ws-sessions-'));
    sessionsDir = join(homeDir, 'sessions');
    projectId = encodeWorkDirKey(WORK_DIR);
  });

  afterEach(async () => {
    disposeHost?.();
    disposeHost = undefined;
    await fsp.rm(homeDir, { recursive: true, force: true });
  });

  function build(
    fileStorage: FileStorageService = new FileStorageService(homeDir),
  ): ISessionIndex {
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(IQueryStore, stubQueryStore()),
      stubPair(ISessionIndexMirror, stubSessionIndexMirror()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: false } })),
      stubPair(ITelemetryService, noopTelemetryService),
      stubPair(ILogService, stubLog()),
    ], { app: (add) => add(ISessionIndex, FileSessionIndex, ScopeActivation.OnDemand, 'sessionIndex') });
    disposeHost = () => {
      host.dispose();
    };
    return host.app.accessor.get(ISessionIndex);
  }

  async function seedSession(
    sessionId: string,
    meta: Record<string, unknown>,
    wsId: string = projectId,
  ): Promise<void> {
    const dir = join(sessionsDir, wsId, sessionId, 'session-meta');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(join(dir, 'state.json'), JSON.stringify(meta));
  }

  async function seedEmpty(sessionId: string, wsId: string = projectId): Promise<void> {
    await fsp.mkdir(join(sessionsDir, wsId, sessionId), { recursive: true });
  }

  it('listRecent returns non-archived sessions by default', async () => {
    await seedSession('active', { createdAt: 1, updatedAt: 2 });
    await seedSession('archived', { archived: true });
    await seedEmpty('no-state');

    const store = build();
    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['active']);
    expect(page.items[0]?.projectId).toBe(projectId);
    expect(page.items[0]?.archived).toBe(false);
  });

  it('listRecent includes archived when requested', async () => {
    await seedSession('active', {});
    await seedSession('archived', { archived: true });

    const store = build();
    const page = await store.listRecent({ projectIds: [projectId], includeArchived: true });
    expect(page.items.map((s) => s.id).toSorted()).toEqual(['active', 'archived']);
  });

  it('get fetches a session by id across workspaces', async () => {
    await seedSession('active', { title: 'hello' });

    const store = build();
    const summary = await store.get('active');
    expect(summary?.id).toBe('active');
    expect(summary?.title).toBe('hello');
    expect(await store.get('missing')).toBeUndefined();
  });

  it('recovers cwd from the metadata document (v2 cwd, v1 workDir, custom.cwd)', async () => {
    await seedSession('v2', { cwd: '/repo/v2' });
    await seedSession('v1', { workDir: '/repo/v1' });
    await seedSession('old', { custom: { cwd: '/repo/old' } });
    await seedSession('none', { title: 'no cwd' });

    const store = build();
    expect((await store.get('v2'))?.cwd).toBe('/repo/v2');
    expect((await store.get('v1'))?.cwd).toBe('/repo/v1');
    expect((await store.get('old'))?.cwd).toBe('/repo/old');
    expect((await store.get('none'))?.cwd).toBeUndefined();
  });

  it('projects the current primary without changing explicit environment cwd or historical metadata', async () => {
    await seedSession('default', { cwd: '/old' });
    await seedSession('explicit', { cwd: '/old', environmentCwd: '/explicit' });
    await seedSession('remote', { cwd: '/host', environmentId: 'ssh', environmentCwd: '/remote' });
    const docs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
    const sessionsScope = stubBootstrap(homeDir).scope('sessions');

    expect((await readSessionSummary(docs, sessionsScope, projectId, 'default', '/new'))?.cwd).toBe('/new');
    expect((await readSessionSummary(docs, sessionsScope, projectId, 'explicit', '/new'))?.cwd).toBe('/explicit');
    expect((await readSessionSummary(docs, sessionsScope, projectId, 'remote', '/new'))?.cwd).toBe('/host');
    expect((await readSessionSummary(docs, sessionsScope, projectId, 'default'))?.cwd).toBe('/old');
    expect(JSON.parse(await fsp.readFile(join(sessionsDir, projectId, 'default', 'session-meta', 'state.json'), 'utf8')).cwd).toBe('/old');
  });

  it('derives the summary cwd of a pinned or remote session when its project is not registered', async () => {
    await seedSession('pinned', { cwd: '/created-in', environmentCwd: '/pinned' });
    await seedSession('remote-without-host-cwd', { environmentId: 'ssh', environmentCwd: '/remote' });
    const docs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
    const sessionsScope = stubBootstrap(homeDir).scope('sessions');

    expect((await readSessionSummary(docs, sessionsScope, projectId, 'pinned'))?.cwd).toBe('/pinned');
    expect((await readSessionSummary(docs, sessionsScope, projectId, 'remote-without-host-cwd', '/new'))?.cwd).toBe('/new');
    expect((await readSessionSummary(docs, sessionsScope, projectId, 'remote-without-host-cwd'))?.cwd).toBeUndefined();
  });

  it('reads the directories of a local session written with Windows backslashes in forward-slash form and leaves a remote session as written', async () => {
    await seedSession('pinned-windows', { cwd: 'C:\\repo\\app', environmentCwd: 'C:\\repo\\app-fix' });
    await seedSession('remote-windows', { cwd: 'C:\\repo\\app', environmentId: 'ssh', environmentCwd: 'D:\\remote\\app' });
    const docs = new JsonAtomicDocumentStore(new FileStorageService(homeDir));
    const sessionsScope = stubBootstrap(homeDir).scope('sessions');

    expect(await readSessionSummary(docs, sessionsScope, projectId, 'pinned-windows')).toMatchObject({
      cwd: 'C:/repo/app-fix',
      environmentCwd: 'C:/repo/app-fix',
    });
    expect(await readSessionSummary(docs, sessionsScope, projectId, 'remote-windows')).toMatchObject({
      cwd: 'C:\\repo\\app',
      environmentCwd: 'D:\\remote\\app',
    });
  });

  it('recovers the session environment binding from metadata', async () => {
    await seedSession('remote', {
      cwd: '/local/workspace',
      environmentId: 'dev-box',
      environmentCwd: '/remote/project',
    });

    const store = build();
    expect((await store.get('remote'))?.environmentId).toBe('dev-box');
    expect((await store.get('remote'))?.environmentCwd).toBe('/remote/project');
  });

  it('listRecent filters by sessionId without enumerating all sessions', async () => {
    await seedSession('active', { title: 'hello' });
    await seedSession('archived', { archived: true });

    const store = build();
    const active = await store.listRecent({ sessionId: 'active' });
    expect(active.items.map((s) => s.id)).toEqual(['active']);

    const archived = await store.listRecent({ sessionId: 'archived' });
    expect(archived.items).toEqual([]);

    const archivedIncluded = await store.listRecent({
      sessionId: 'archived',
      includeArchived: true,
    });
    expect(archivedIncluded.items.map((s) => s.id)).toEqual(['archived']);
  });

  it('listRecent filters by childOf using the parent_session_id + child_session_kind markers', async () => {
    await seedSession('parent', { createdAt: 1, updatedAt: 10 });
    await seedSession('child-a', {
      createdAt: 2,
      updatedAt: 9,
      custom: { parent_session_id: 'parent', child_session_kind: 'child' },
    });
    await seedSession('child-b', {
      createdAt: 3,
      updatedAt: 8,
      custom: { parent_session_id: 'parent', child_session_kind: 'child' },
    });
    await seedSession('fork', {
      createdAt: 4,
      updatedAt: 7,
      custom: { parent_session_id: 'parent' },
    });
    await seedSession('grandchild', {
      createdAt: 5,
      updatedAt: 6,
      custom: { parent_session_id: 'child-a', child_session_kind: 'child' },
    });

    const store = build();
    const page = await store.listRecent({ childOf: 'parent' });
    expect(page.items.map((s) => s.id).toSorted()).toEqual(['child-a', 'child-b']);
  });

  it('count counts non-archived sessions by default and everything with includeArchived', async () => {
    await seedSession('a', {});
    await seedSession('b', {});
    await seedSession('archived', { archived: true });
    await seedEmpty('no-state');

    const store = build();
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
    expect(await store.count({ projectIds: [projectId], includeArchived: true })).toBe(3);
    expect(await store.count({ projectIds: ['wd_unknown'] })).toBe(0);
  });

  it('listRecent applies limit after the cross-bucket streaming merge', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    const expected: string[] = [];
    for (let i = 0; i < 600; i++) {
      const id = `s${String(i).padStart(3, '0')}`;
      const ws = i % 2 === 0 ? projectId : otherId;
      await seedSession(id, { createdAt: i, updatedAt: 1000 + (i % 50) }, ws);
      expected.push(id);
    }
    expected.sort((a, b) => {
      const ua = 1000 + (Number(a.slice(1)) % 50);
      const ub = 1000 + (Number(b.slice(1)) % 50);
      return ua !== ub ? ub - ua : a < b ? 1 : -1;
    });

    const store = build();
    const page = await store.listRecent({ projectIds: [projectId, otherId], limit: 2 });
    expect(page.items.map((s) => s.id)).toEqual(expected.slice(0, 2));
    expect(page.nextCursor).toBe(expected[1]);

    const walked: string[] = [];
    let cursor: string | undefined;
    do {
      const next = await store.listRecent({ projectIds: [projectId, otherId], limit: 37, before: cursor });
      walked.push(...next.items.map((s) => s.id));
      cursor = next.nextCursor;
    } while (cursor !== undefined);
    expect(walked).toEqual(expected);
    expect(await store.count({ projectIds: [projectId, otherId] })).toBe(600);
  });

  it('listRecent filters archived across every bucket of the id set', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    await seedSession('active', {});
    await seedSession('archived', { archived: true }, otherId);

    const store = build();
    const visible = await store.listRecent({ projectIds: [projectId, otherId] });
    expect(visible.items.map((s) => s.id)).toEqual(['active']);

    const all = await store.listRecent({ projectIds: [projectId, otherId], includeArchived: true });
    expect(all.items.map((s) => s.id).toSorted()).toEqual(['active', 'archived']);
  });

  it('count sums over the workspace-id set', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    await seedSession('a', {});
    await seedSession('b', {}, otherId);
    await seedSession('archived', { archived: true }, otherId);

    const store = build();
    expect(await store.count({ projectIds: [projectId, otherId] })).toBe(2);
    expect(await store.count({ projectIds: [otherId] })).toBe(1);
  });

  it('pages with the before/after keyset cursors', async () => {
    for (let i = 0; i < 5; i++) {
      await seedSession(`s${i}`, { createdAt: i, updatedAt: i });
    }
    const store = build();

    const page1 = await store.listRecent({ projectIds: [projectId], limit: 2 });
    expect(page1.items.map((s) => s.id)).toEqual(['s4', 's3']);
    expect(page1.nextCursor).toBe('s3');

    const page2 = await store.listRecent({
      projectIds: [projectId],
      limit: 2,
      before: page1.nextCursor,
    });
    expect(page2.items.map((s) => s.id)).toEqual(['s2', 's1']);
    expect(page2.nextCursor).toBe('s1');

    const page3 = await store.listRecent({
      projectIds: [projectId],
      limit: 2,
      before: page2.nextCursor,
    });
    expect(page3.items.map((s) => s.id)).toEqual(['s0']);
    expect(page3.nextCursor).toBeUndefined();

    const newer = await store.listRecent({ projectIds: [projectId], after: 's2' });
    expect(newer.items.map((s) => s.id)).toEqual(['s4', 's3']);

    const unknown = await store.listRecent({ projectIds: [projectId], before: 'missing' });
    expect(unknown.items).toEqual([]);
    expect(unknown.nextCursor).toBeUndefined();
  });

  it('filters legacy pagination and count by client visibility', async () => {
    await seedSession('cli-only', { createdAt: 3, updatedAt: 30, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('gui', { createdAt: 2, updatedAt: 20, clientKind: 'desktop', visibility: ['desktop', 'cli'] });
    await seedSession('legacy', { createdAt: 1, updatedAt: 10 });
    const store = build();

    const page = await store.listRecent({ projectIds: [projectId], visibility: 'desktop', limit: 1 });
    expect(page.items.map((s) => s.id)).toEqual(['gui']);
    const rest = await store.listRecent({
      projectIds: [projectId],
      visibility: 'desktop',
      limit: 2,
      before: page.nextCursor,
    });
    expect(rest.items.map((s) => s.id)).toEqual(['legacy']);
    expect(rest.nextCursor).toBeUndefined();
    expect(await store.count({ projectIds: [projectId], visibility: 'desktop' })).toBe(2);
    expect(await store.count({ projectIds: [projectId], visibility: 'cli' })).toBe(3);
  });

  it('leaves Tower Project chats out of legacy pagination and count on request', async () => {
    await seedSession('chat', { createdAt: 3, updatedAt: 30, clientKind: 'desktop', visibility: ['acp'], kimiProjectId: 'atlas' });
    await seedSession('marked', { createdAt: 2, updatedAt: 20, clientKind: 'desktop', visibility: ['acp'] });
    await seedSession('gui', { createdAt: 1, updatedAt: 10, clientKind: 'desktop', visibility: ['desktop', 'cli'] });
    const store = build();

    const all = await store.listRecent({ projectIds: [projectId], visibility: 'desktop' });
    expect(all.items.map((s) => s.id)).toEqual(['chat', 'marked', 'gui']);
    const page = await store.listRecent({ projectIds: [projectId], visibility: 'desktop', excludeProjectChats: true, limit: 1 });
    expect(page.items.map((s) => s.id)).toEqual(['gui']);
    expect(page.nextCursor).toBeUndefined();
    expect((await store.listRecent({ projectIds: [projectId], excludeProjectChats: true })).items.map((s) => s.id)).toEqual(['gui']);
  });

  it('hides Tower Project chats from every non-desktop visibility in legacy list, sessionId lookup and count', async () => {
    await seedSession('chat', { createdAt: 3, updatedAt: 30, clientKind: 'desktop', visibility: ['acp'], kimiProjectId: 'atlas' });
    await seedSession('marked', { createdAt: 2, updatedAt: 20, clientKind: 'desktop', visibility: ['acp'] });
    await seedSession('gui', { createdAt: 1, updatedAt: 10, clientKind: 'desktop', visibility: ['desktop', 'cli'] });
    await seedSession('acp-ordinary', { createdAt: 0, updatedAt: 5, clientKind: 'acp', visibility: ['acp'] });
    const store = build();

    for (const visibility of ['cli', 'vscode', 'acp'] as const) {
      const expected = visibility === 'cli' ? ['gui'] : visibility === 'acp' ? ['acp-ordinary'] : [];
      const page = await store.listRecent({ projectIds: [projectId], visibility });
      expect(page.items.map((s) => s.id)).toEqual(expected);
      expect(await store.count({ projectIds: [projectId], visibility })).toBe(expected.length);
      for (const id of ['chat', 'marked']) {
        const single = await store.listRecent({ sessionId: id, visibility });
        expect(single.items).toEqual([]);
      }
    }
    const desktopIds = (await store.listRecent({ projectIds: [projectId], visibility: 'desktop' })).items.map((s) => s.id);
    expect(desktopIds).toEqual(['chat', 'marked', 'gui']);
    expect((await store.get('chat'))?.visibility).toEqual(['acp']);
    expect((await store.get('marked'))?.visibility).toEqual(['acp']);
    for (const id of ['chat', 'marked']) {
      const stored = (await store.get(id))!;
      expect(isVisibleToClient(stored.visibility, 'desktop')).toBe(false);
    }
  });

  it('listByDirectory filters legacy candidates to un-widened top-level CLI sessions with a prompt', async () => {
    await seedSession('cli-active', { cwd: '/repo/cli', createdAt: 5, updatedAt: 50, lastPrompt: 'p', clientKind: 'cli', visibility: ['cli'] });
    await seedSession('cli-archived', { cwd: '/repo/cli', createdAt: 4, updatedAt: 40, lastPrompt: 'p', archived: true, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('cli-child', {
      cwd: '/repo/cli',
      createdAt: 3,
      updatedAt: 45,
      lastPrompt: 'p',
      clientKind: 'cli',
      visibility: ['cli'],
      custom: { parent_session_id: 'cli-active', child_session_kind: 'child' },
    });
    await seedSession('cli-widened', { cwd: '/repo/cli', createdAt: 2, updatedAt: 35, lastPrompt: 'p', clientKind: 'cli', visibility: ['cli', 'desktop'] });
    await seedSession('cli-no-prompt', { cwd: '/repo/cli', createdAt: 2, updatedAt: 48, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('cli-empty-prompt', { cwd: '/repo/cli', createdAt: 2, updatedAt: 47, lastPrompt: '', clientKind: 'cli', visibility: ['cli'] });
    await seedSession('vscode', { cwd: '/repo/vsc', createdAt: 1, updatedAt: 30, lastPrompt: 'p', clientKind: 'vscode', visibility: ['vscode'] });
    await seedSession('legacy', { cwd: '/repo/legacy', createdAt: 1, updatedAt: 20, lastPrompt: 'p' });
    const store = build();
    const query = { includeArchived: true, clientKinds: ['cli'], target: 'desktop', limit: 10 } as const;

    const all = await store.listByDirectory(query);
    expect(all.total).toBe(2);
    expect(all.groups.flatMap((g) => g.items.map((s) => s.id))).toEqual(['cli-active', 'cli-archived']);
    const unarchived = await store.listByDirectory({ ...query, includeArchived: false });
    expect(unarchived.total).toBe(1);
    expect(unarchived.groups.flatMap((g) => g.items.map((s) => s.id))).toEqual(['cli-active']);
  });

  it('pages through sessions updated at the same moment without losing or repeating one', async () => {
    for (const id of ['a', 'b', 'c']) await seedSession(id, { createdAt: 1, updatedAt: 1 });
    const store = build();
    const seen: string[] = [];
    let before: string | undefined;
    do {
      const page = await store.listRecent({ projectIds: [projectId], limit: 1, before });
      seen.push(...page.items.map((s) => s.id));
      before = page.nextCursor;
    } while (before !== undefined && seen.length < 4);
    expect(seen).toEqual(['c', 'b', 'a']);

    const newer = await store.listRecent({ projectIds: [projectId], after: 'a' });
    expect(newer.items.map((s) => s.id)).toEqual(['c', 'b']);
  });

  it('listByDirectory puts the directory used most recently first when its newest session is read last', async () => {
    const cli = { lastPrompt: 'p', clientKind: 'cli', visibility: ['cli'] };
    await seedSession('a1', { ...cli, cwd: '/repo/alpha', updatedAt: 10 }, 'project-1');
    await seedSession('b1', { ...cli, cwd: '/repo/beta', updatedAt: 20 }, 'project-2');
    await seedSession('a2', { ...cli, cwd: '/repo/alpha', updatedAt: 30 }, 'project-3');
    class SortedStorage extends FileStorageService {
      override async list(scope: string, prefix?: string): Promise<readonly string[]> {
        return (await super.list(scope, prefix)).toSorted();
      }
    }
    const store = build(new SortedStorage(homeDir));
    const page = await store.listByDirectory({ includeArchived: true, clientKinds: ['cli'], target: 'desktop', limit: 10 });
    expect(page.groups.map((g) => [g.key, g.items.map((s) => s.id)])).toEqual([
      ['/repo/alpha', ['a2', 'a1']],
      ['/repo/beta', ['b1']],
    ]);
  });

  it('listByDirectory groups, searches, and paginates without the read model', async () => {
    await seedSession('a1', { cwd: '/repo/alpha', title: 'alpha one', lastPrompt: 'p', updatedAt: 10, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('a2', { cwd: '/repo/alpha', title: 'alpha two', lastPrompt: 'p', updatedAt: 30, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('b1', { cwd: '/repo/beta', title: 'beta one', lastPrompt: 'p', updatedAt: 20, clientKind: 'cli', visibility: ['cli'] });
    const store = build();
    const query = { includeArchived: true, clientKinds: ['cli'], target: 'desktop', limit: 2 } as const;

    const p1 = await store.listByDirectory(query);
    expect(p1.groups.map((g) => [g.key, g.total, g.items.map((s) => s.id)])).toEqual([
      ['/repo/alpha', 2, ['a2', 'a1']],
    ]);
    expect(p1.total).toBe(3);
    expect(p1.nextCursor).toBeDefined();

    const p2 = await store.listByDirectory({ ...query, cursor: p1.nextCursor });
    expect(p2.groups.map((g) => [g.key, g.total, g.items.map((s) => s.id)])).toEqual([
      ['/repo/beta', 1, ['b1']],
    ]);
    expect(p2.nextCursor).toBeUndefined();

    const searched = await store.listByDirectory({ ...query, text: 'BETA' });
    expect(searched.groups.flatMap((g) => g.items.map((s) => s.id))).toEqual(['b1']);
  });

  class CountingStorage extends FileStorageService {
    listCalls = 0;
    override async list(scope: string, prefix?: string): Promise<readonly string[]> {
      this.listCalls += 1;
      return super.list(scope, prefix);
    }
  }

  it('get resolves through the session_index mapping without enumerating session directories', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    await seedSession('decoy', { title: 'decoy' });
    await seedSession('target', { title: 'mapped' }, otherId);
    const fileStorage = new CountingStorage(homeDir);
    await fileStorage.write(
      '',
      'session_index.jsonl',
      new TextEncoder().encode(
        `${JSON.stringify({ sessionId: 'target', sessionDir: join(homeDir, 'sessions', otherId, 'target'), workDir: '/home/user/other' })}\n`,
      ),
    );

    const store = build(fileStorage);
    const summary = await store.get('target');
    expect(summary?.title).toBe('mapped');
    expect(fileStorage.listCalls).toBe(0);
  });

  it('get falls back to probing workspace directories when the mapping is missing or stale', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    await seedSession('moved', { title: 'real' }, otherId);
    const fileStorage = new CountingStorage(homeDir);
    const store = build(fileStorage);
    expect((await store.get('moved'))?.title).toBe('real');

    await fileStorage.write(
      '',
      'session_index.jsonl',
      new TextEncoder().encode(
        `${JSON.stringify({ sessionId: 'moved', sessionDir: join(homeDir, 'sessions', 'wd_gone_1234567890ab', 'moved'), workDir: '/gone' })}\n`,
      ),
    );
    expect((await store.get('moved'))?.title).toBe('real');
    expect(await store.get('missing')).toBeUndefined();
  });
});

describe('FileSessionIndex (read model)', () => {
  let homeDir: string;
  let sessionsDir: string;
  let projectId: string;
  let disposeHost: (() => void | Promise<void>) | undefined;
  let queryStore: IQueryStore;
      let queryStoreCtor: new (...args: any[]) => IQueryStore;
  let mirror: ISessionIndexMirror;
  let activatePrimary: () => void = () => {};

  beforeEach(async () => {
      queryStoreCtor = SqliteQueryStore;
    homeDir = await fsp.mkdtemp(join(os.tmpdir(), 'ws-sessions-rm-'));
    sessionsDir = join(homeDir, 'sessions');
    projectId = encodeWorkDirKey(WORK_DIR);
  });

  afterEach(async () => {
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await fsp.rm(homeDir, { recursive: true, force: true });
  });

  function readModelServices(): ScopedTestServices {
    return {
      app: (add) => {
        add(ISessionIndex, FileSessionIndex, ScopeActivation.OnDemand, 'sessionIndex');
        add(ISessionIndexMirror, SessionIndexMirror, ScopeActivation.OnDemand, 'sessionIndex');
        add(IQueryStore, queryStoreCtor, ScopeActivation.OnDemand, 'storage');
      },
    };
  }

  function build(
    fileStorage: FileStorageService = new FileStorageService(homeDir),
    primary?: {
      service: IProjectService;
      persistence: IProjectPersistence;
      deferActivation?: boolean;
    },
    readModelEnabled = true,
  ): FileSessionIndex {
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: readModelEnabled } })),
      stubPair(ITelemetryService, noopTelemetryService),
      ...(primary === undefined || primary.deferActivation === true ? [] : [
        stubPair(IProjectService, primary.service),
        stubPair(IProjectPersistence, primary.persistence),
      ]),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
      return host.app.instantiation.disposeAsync();
    };
    activatePrimary = primary?.deferActivation === true
      ? () => {
          host.app.instantiation.provide(IProjectService, primary.service);
          host.app.instantiation.provide(IProjectPersistence, primary.persistence);
        }
      : () => {};
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    return host.app.accessor.get(ISessionIndex) as FileSessionIndex;
  }

  async function seedSession(
    sessionId: string,
    meta: Record<string, unknown>,
    wsId: string = projectId,
  ): Promise<void> {
    const dir = join(sessionsDir, wsId, sessionId, 'session-meta');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(join(dir, 'state.json'), JSON.stringify(meta));
  }

  function summary(id: string, overrides: Partial<SessionSummary> = {}) {
    return {
      id,
      projectId,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      ...overrides,
    };
  }

  async function walkPages(
    store: FileSessionIndex,
    query: Omit<SessionListQuery, 'limit' | 'before'>,
    pageSize: number,
  ): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await store.listRecent({ ...query, limit: pageSize, before: cursor });
      ids.push(...page.items.map((s) => s.id));
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return ids;
  }

  it('reprojects closed sessions on primary changes and detects stale primaries after restart', async () => {
    const changes = new Emitter<void>();
    const workspace: Project = {
      id: projectId,
      root: '/old',
      name: 'project',
      kind: 'managed',
      additionalDirs: [],
      createdAt: 0,
      lastOpenedAt: 0,
    };
    let primary = workspace.root;
    const service = { list: async () => [{ ...workspace, root: primary }] } as unknown as IProjectService;
    const persistence = { onDidChange: changes.event } as IProjectPersistence;
    const storage = new FileStorageService(homeDir);
    await seedSession('closed', { cwd: '/old', createdAt: 1, updatedAt: 2 });
    const store = build(storage, { service, persistence });
    await store.prepare();
    expect((await store.get('closed'))?.cwd).toBe('/old');

    primary = '/new';
    changes.fire();
    await vi.waitFor(
      async () => {
        expect((await store.get('closed'))?.cwd).toBe('/new');
      },
      { timeout: 5_000 },
    );
    expect((await store.get('closed'))?.updatedAt).toBe(2);

    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    primary = '/after-restart';
    const restarted = build(storage, { service, persistence });
    await restarted.prepare();
    expect((await restarted.get('closed'))?.cwd).toBe('/after-restart');
    expect((await restarted.get('closed'))?.updatedAt).toBe(2);
    const persisted = await fsp.readFile(join(sessionsDir, projectId, 'closed', 'session-meta', 'state.json'), 'utf8');
    expect(JSON.parse(persisted).cwd).toBe('/old');
  });

  it('publishes the primary snapshot used to build reconciliation summaries', async () => {
    const changes = new Emitter<void>();
    const workspace: Project = {
      id: projectId,
      root: '/old',
      name: 'project',
      kind: 'managed',
      additionalDirs: [],
      createdAt: 0,
      lastOpenedAt: 0,
    };
    const list = vi.fn(async () => [{ ...workspace, root: '/old' }]);
    const service = { list } as unknown as IProjectService;
    const persistence = { onDidChange: changes.event } as IProjectPersistence;
    await seedSession('closed', { cwd: '/old', createdAt: 1, updatedAt: 2 });
    const store = build(new FileStorageService(homeDir), { service, persistence });
    await store.prepare();
    store.stopReconcileLoop();

    let reads = 0;
    list.mockImplementation(async () => [{ ...workspace, root: reads++ === 0 ? '/old' : '/new' }]);
    await store.reconcileNow();

    const manifest = await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    expect(manifest?.projectPrimaries).toEqual({ [projectId]: '/old' });
    expect((await store.get('closed'))?.cwd).toBe('/old');
  });

  it('subscribes when workspace persistence activates after the index', async () => {
    const changes = new Emitter<void>();
    const workspace: Project = {
      id: projectId,
      root: '/old',
      name: 'project',
      kind: 'managed',
      additionalDirs: [],
      createdAt: 0,
      lastOpenedAt: 0,
    };
    let primary = workspace.root;
    const service = { list: async () => [{ ...workspace, root: primary }] } as unknown as IProjectService;
    const onDidChange = vi.fn(changes.event);
    const persistence = { onDidChange } as unknown as IProjectPersistence;
    await seedSession('closed', { cwd: '/old', createdAt: 1, updatedAt: 2 });
    const store = build(new FileStorageService(homeDir), {
      service,
      persistence,
      deferActivation: true,
    });
    await store.prepare();
    expect((await store.get('closed'))?.cwd).toBe('/old');

    activatePrimary();
    expect(onDidChange).toHaveBeenCalledTimes(1);
    primary = '/new';
    changes.fire();
    await vi.waitFor(
      async () => {
        expect((await store.get('closed'))?.cwd).toBe('/new');
      },
      { timeout: 5_000 },
    );
  });

  class CountingStorage extends FileStorageService {
    listCalls = 0;
    override async list(scope: string, prefix?: string): Promise<readonly string[]> {
      this.listCalls += 1;
      return super.list(scope, prefix);
    }
  }

  interface OpCounts {
    calls: number;
    rows: number;
  }

  class CountingQueryStore extends SqliteQueryStore {
    private readonly counts = new Map<string, OpCounts>();

    resetCounts(): void {
      this.counts.clear();
    }

    snapshotCounts(): Record<string, OpCounts> {
      return Object.fromEntries([...this.counts.entries()].toSorted(([a], [b]) => (a < b ? -1 : 1)));
    }

    private record(method: string, collection: string, rows: number): void {
      const key = `${method}:${collection}`;
      const entry = this.counts.get(key) ?? { calls: 0, rows: 0 };
      entry.calls += 1;
      entry.rows += rows;
      this.counts.set(key, entry);
    }

    override async get<T>(collection: string, key: string): Promise<T | undefined> {
      const value = await super.get<T>(collection, key);
      this.record('get', collection, value === undefined ? 0 : 1);
      return value;
    }

    override async getMany<T>(
      collection: string,
      keys: readonly string[],
    ): Promise<Map<string, T>> {
      const values = await super.getMany<T>(collection, keys);
      this.record('getMany', collection, values.size);
      return values;
    }

    override async pageByColumn<T>(
      collection: string,
      query: ColumnPageQuery,
    ): Promise<Page<T>> {
      const page = await super.pageByColumn<T>(collection, query);
      this.record('pageByColumn', collection, page.items.length);
      return page;
    }

    override async count(collection: string, filter?: Record<string, unknown>): Promise<number> {
      const total = await super.count(collection, filter);
      this.record('count', collection, 0);
      return total;
    }

    override query<T>(collection: string): IQuery<T> {
      const inner = super.query<T>(collection);
      const wrapper: IQuery<T> = {
        where: (filter) => {
          inner.where(filter);
          return wrapper;
        },
        whereColumn: (column, bounds) => {
          inner.whereColumn(column, bounds);
          return wrapper;
        },
        orderBy: (field, dir) => {
          inner.orderBy(field, dir);
          return wrapper;
        },
        limit: (n) => {
          inner.limit(n);
          return wrapper;
        },
        cursor: (cursor) => {
          inner.cursor(cursor);
          return wrapper;
        },
        execute: async () => {
          const page = await inner.execute();
          this.record('query', collection, page.items.length);
          return page;
        },
      };
      return wrapper;
    }

    override async listKeys(collection: string): Promise<readonly string[]> {
      const keys = await super.listKeys(collection);
      this.record('listKeys', collection, keys.length);
      return keys;
    }
  }

  it('prepare projects the persisted sessions and publishes a generation', async () => {
    await seedSession('active', { title: 'hello', createdAt: 1, updatedAt: 2 });
    await seedSession('archived', { archived: true });

    const store = build();
    expect(store.status()).toEqual({ state: 'uninitialized', degradedCount: 0 });

    const status = await store.prepare();
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });

    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['active']);
    expect(page.items[0]?.title).toBe('hello');
    expect(await store.get('active')).toMatchObject({ id: 'active', title: 'hello' });
    expect(await store.count({ projectIds: [projectId] })).toBe(1);
    expect(await store.count({ projectIds: [projectId], includeArchived: true })).toBe(2);
  });

  it.each([
    ['startup projection', true, (index: FileSessionIndex) => index.prepare()],
    ['legacy session list', false, (index: FileSessionIndex) => index.listRecent({})],
    ['legacy session count', false, (index: FileSessionIndex) => index.count({})],
  ] as const)(
    'finishes an in-flight scan cache write before index disposal resolves (%s)',
    async (_source, readModelEnabled, startScan) => {
      await seedSession('active', { createdAt: 1, updatedAt: 2 });
      const storage = new FileStorageService(homeDir);
      const store = build(storage, undefined, readModelEnabled);
      const writing = deferred();
      const releaseWrite = deferred();
      const events: string[] = [];
      const write = storage.write.bind(storage);
      vi.spyOn(storage, 'write').mockImplementation(async (scope, key, data, options) => {
        if (scope !== `sessions/${SESSION_INDEX_SCAN_CACHE_DIR}` || key !== 'scan.json') {
          return write(scope, key, data, options);
        }
        writing.resolve();
        await releaseWrite.promise;
        await write(scope, key, data, options);
        events.push('scan cache written');
      });

      const scanning = startScan(store);
      await writing.promise;
      const closing = Promise.resolve(store.dispose()).then(() => {
        events.push('index disposed');
      });
      releaseWrite.resolve();
      await Promise.all([scanning, closing]);

      expect(events).toEqual(['scan cache written', 'index disposed']);
      await expect(store.listRecent({})).rejects.toThrow('session index is closed');
      await expect(store.count({})).rejects.toThrow('session index is closed');
    },
  );

  it('stops retrying an occupied projection lock when the engine is disposed', async () => {
    const store = build();
    const occupied = deferred();
    const hold = vi.spyOn(SessionLockService.prototype, 'hold').mockImplementationOnce((id) => {
      occupied.resolve();
      throw sessionOccupiedError(id);
    });

    const projecting = store.reprojectNow();
    try {
      await occupied.promise;
      await disposeHost?.();
      await projecting;
      expect(hold).toHaveBeenCalledTimes(1);
    } finally {
      hold.mockRestore();
    }
  });

  it.each(['before', 'after'] as const)(
    'counts a queued session once when its mirror flush lands %s the stored count',
    async (flushLands) => {
      await seedSession('existing', { createdAt: 1, updatedAt: 2 });
      const store = build();
      await store.prepare();
      mirror.record(summary('fresh', { createdAt: 3, updatedAt: 10 }));
      const storedCount = queryStore.count.bind(queryStore);
      queryStore.count = async (collection: string, filter?: Record<string, unknown>) => {
        if (flushLands === 'before') await mirror.drain();
        const total = await storedCount(collection, filter);
        if (flushLands === 'after') await mirror.drain();
        return total;
      };

      expect(await store.count({ projectIds: [projectId] })).toBe(2);
    },
  );

  it('pages before a queued session whose mirror flush lands while the cursor is read', async () => {
    await seedSession('older', { createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    mirror.record(summary('fresh', { createdAt: 3, updatedAt: 10 }));
    const storedGet = queryStore.get.bind(queryStore);
    let flushLanded = false;
    queryStore.get = async <T,>(collection: string, key: string) => {
      const value = await storedGet<T>(collection, key);
      if (key === 'fresh' && !flushLanded) {
        flushLanded = true;
        await mirror.drain();
      }
      return value;
    };

    const page = await store.listRecent({ projectIds: [projectId], before: 'fresh' });

    expect(page.items.map((s) => s.id)).toEqual(['older']);
  });

  it.each([
    { waitingOn: 'no generation is published yet', staleSchemaVersion: undefined },
    { waitingOn: 'the published generation has an older schema', staleSchemaVersion: SESSION_INDEX_SCHEMA_VERSION - 1 },
  ])('writes summaries queued while $waitingOn once prepare publishes a generation', async ({ staleSchemaVersion }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      await seedSession('a', { title: 'on disk', createdAt: 1, updatedAt: 2 });
      const store = build();
      if (staleSchemaVersion !== undefined) {
        await queryStore.setCheckpoint(SESSION_INDEX_MANIFEST, { seq: 4, schemaVersion: staleSchemaVersion });
      }
      mirror.record(summary('a', { title: 'queued', updatedAt: 10 }));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(mirror.pending().map((s) => s.id)).toEqual(['a']);

      expect((await store.prepare()).state).toBe('ready');
      await vi.advanceTimersByTimeAsync(100);
      expect(mirror.pending()).toEqual([]);
      expect(await queryStore.get(SESSION_COLLECTION, 'a')).toMatchObject({ title: 'queued', updatedAt: 10 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a session created during a re-projection listed from the moment the generation is published', async () => {
    await seedSession('older', { createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    store.stopReconcileLoop();
    const query = { projectIds: [projectId] };
    const listKeys = queryStore.listKeys.bind(queryStore);
    vi.spyOn(queryStore, 'listKeys').mockImplementationOnce(async (collection) => {
      await seedSession('fresh', { createdAt: 3, updatedAt: 10 });
      mirror.record(summary('fresh', { createdAt: 3, updatedAt: 10 }));
      await mirror.drain();
      return listKeys(collection);
    });
    const setCheckpoint = queryStore.setCheckpoint.bind(queryStore);
    let atPublish: { ids: string[]; count: number } | undefined;
    vi.spyOn(queryStore, 'setCheckpoint').mockImplementationOnce(async (source, checkpoint, epoch) => {
      await setCheckpoint(source, checkpoint, epoch);
      atPublish = {
        ids: (await store.listRecent(query)).items.map((s) => s.id),
        count: await store.count(query),
      };
    });

    await store.reprojectNow();

    expect(atPublish).toEqual({ ids: ['fresh', 'older'], count: 2 });
    expect((await store.listRecent(query)).items.map((s) => s.id)).toEqual(['fresh', 'older']);
    await expect(store.count(query)).resolves.toBe(2);
  });

  it('drops a session whose state file is no longer readable when re-projecting', async () => {
    await seedSession('kept', { createdAt: 1, updatedAt: 2 });
    await seedSession('broken', { createdAt: 3, updatedAt: 4 });
    const store = build();
    await store.prepare();
    store.stopReconcileLoop();
    const query = { projectIds: [projectId] };
    expect((await store.listRecent(query)).items.map((s) => s.id)).toEqual(['broken', 'kept']);

    await fsp.writeFile(join(sessionsDir, projectId, 'broken', 'session-meta', 'state.json'), '{"title":');
    await store.reprojectNow();

    expect((await store.listRecent(query)).items.map((s) => s.id)).toEqual(['kept']);
    await expect(store.count(query)).resolves.toBe(1);
  });

  it('prepare skips stray files and state-less directories instead of failing the projection', async () => {
    await seedSession('active', { title: 'hello', createdAt: 1, updatedAt: 2 });
    await fsp.writeFile(join(sessionsDir, 'workspace.json'), '{}');
    await fsp.writeFile(join(sessionsDir, projectId, 'workspace.json'), '{}');
    await fsp.writeFile(join(sessionsDir, projectId, '.DS_Store'), 'junk');
    await fsp.mkdir(join(sessionsDir, projectId, 'no-state'), { recursive: true });

    const store = build();
    const status = await store.prepare();
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });

    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['active']);
    expect(await store.count({ projectIds: [projectId] })).toBe(1);
  });

  it('serves warm reads without touching the session directories', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    const fileStorage = new CountingStorage(homeDir);
    const store = build(fileStorage);
    await store.prepare();

    fileStorage.listCalls = 0;
    const page = await store.listRecent({ projectIds: [projectId], limit: 20 });
    expect(page.items).toHaveLength(2);
    expect(await store.get('a')).toMatchObject({ id: 'a' });
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
    expect(fileStorage.listCalls).toBe(0);
  });

  it('paginates exactly through same-millisecond ties', async () => {
    const specs: [string, number][] = [
      ['a', 100],
      ['b', 100],
      ['c', 100],
      ['d', 100],
      ['e', 90],
      ['f', 90],
      ['g', 90],
      ['h', 80],
      ['i', 80],
      ['j', 70],
    ];
    const summaries = specs.map(([id, updatedAt]) => summary(id, { updatedAt }));
    for (const [id, updatedAt] of specs) {
      await seedSession(id, { createdAt: updatedAt - 1, updatedAt });
    }
    const store = build();
    await store.prepare();

    const walked = await walkPages(store, { projectIds: [projectId] }, 3);
    expect(walked).toEqual(canonicalIds(summaries));
    expect(new Set(walked).size).toBe(specs.length);
  });

  it('listRecent treats a cache entry missing required fields as a cold miss', async () => {
    await seedSession('s1', { title: 'on-disk', createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    const db = await (queryStore as unknown as { dbPromise: Promise<DatabaseSync> }).dbPromise;
    db.prepare("UPDATE session_summary SET project_id = NULL, title = 'stale' WHERE id = 's1'").run();

    const page = await store.listRecent({ sessionId: 's1' });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.title).toBe('on-disk');
    expect(page.items[0]?.archived).toBe(false);

    await (mirror as SessionIndexMirror).drain();
    const cached = await queryStore.get<SessionSummary>(SESSION_COLLECTION, 's1');
    expect(cached?.archived).toBe(false);
  });

  it('get falls back to disk when the cached entry fails the shape check', async () => {
    await seedSession('s1', { title: 'on-disk', createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    const db = await (queryStore as unknown as { dbPromise: Promise<DatabaseSync> }).dbPromise;
    db.prepare('UPDATE session_summary SET project_id = NULL WHERE id = ?').run('s1');

    const got = await store.get('s1');
    expect(got?.title).toBe('on-disk');
    expect(got?.archived).toBe(false);
  });

  it('walks all pages of a large listing without duplicates', async () => {
    const specs: SessionSummary[] = [];
    for (let i = 0; i < 25; i++) {
      specs.push(summary(`s${String(i).padStart(2, '0')}`, { createdAt: i, updatedAt: i }));
      await seedSession(`s${String(i).padStart(2, '0')}`, { createdAt: i, updatedAt: i });
    }
    const store = build();
    await store.prepare();

    const walked = await walkPages(store, { projectIds: [projectId] }, 10);
    expect(walked).toEqual(canonicalIds(specs));

    const newer = await store.listRecent({ projectIds: [projectId], after: 's20' });
    expect(newer.items.map((s) => s.id)).toEqual(['s24', 's23', 's22', 's21']);
  });

  it('listRecent filters by childOf from the read model', async () => {
    await seedSession('child-a', {
      createdAt: 2,
      updatedAt: 9,
      custom: { parent_session_id: 'parent', child_session_kind: 'child' },
    });
    await seedSession('child-b', {
      createdAt: 3,
      updatedAt: 8,
      custom: { parent_session_id: 'parent', child_session_kind: 'child' },
    });
    await seedSession('fork', {
      createdAt: 4,
      updatedAt: 7,
      custom: { parent_session_id: 'parent' },
    });
    await seedSession('grandchild', {
      createdAt: 5,
      updatedAt: 6,
      custom: { parent_session_id: 'child-a', child_session_kind: 'child' },
    });

    const store = build();
    await store.prepare();
    const page = await store.listRecent({ childOf: 'parent' });
    expect(page.items.map((s) => s.id)).toEqual(['child-a', 'child-b']);
  });

  it('pushes visibility pagination and count to the read model while keeping default queries unfiltered', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    await seedSession('cli-new', { createdAt: 5, updatedAt: 50, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('gui-web', { createdAt: 4, updatedAt: 40, clientKind: 'cli/web', visibility: ['cli', 'desktop'] });
    await seedSession('vscode-only', { createdAt: 3, updatedAt: 30, clientKind: 'vscode', visibility: ['vscode'] });
    await seedSession('archived-gui', { createdAt: 2, updatedAt: 25, archived: true, clientKind: 'desktop', visibility: ['desktop', 'cli'] });
    await seedSession('legacy', { createdAt: 1, updatedAt: 20 });
    await seedSession('other-gui', { createdAt: 1, updatedAt: 45, clientKind: 'desktop/rc', visibility: ['desktop', 'cli'] }, otherId);

    const store = build();
    await store.prepare();

    expect(
      summaryEquals(
        summary('gui-web', { visibility: ['desktop', 'cli'] }),
        summary('gui-web', { visibility: ['cli', 'desktop'] }),
      ),
    ).toBe(true);
    expect((await store.listRecent({ projectIds: [projectId] })).items.map((s) => s.id)).toEqual([
      'cli-new',
      'gui-web',
      'vscode-only',
      'legacy',
    ]);
    expect(await walkPages(store, { projectIds: [projectId], visibility: 'desktop' }, 1)).toEqual([
      'gui-web',
      'legacy',
    ]);
    expect(await store.count({ projectIds: [projectId], visibility: 'desktop' })).toBe(2);
    expect(await store.count({ projectIds: [projectId], visibility: 'vscode' })).toBe(2);
    expect(await store.count({ visibility: 'desktop', includeArchived: true })).toBe(4);

    mirror.record(
      summary('cli-new', {
        createdAt: 5,
        updatedAt: 50,
        clientKind: 'cli',
        visibility: ['desktop', 'cli'],
      }),
    );
    expect(await walkPages(store, { projectIds: [projectId], visibility: 'desktop' }, 2)).toEqual([
      'cli-new',
      'gui-web',
      'legacy',
    ]);
    expect(await store.count({ projectIds: [projectId], visibility: 'desktop' })).toBe(3);
    expect(await store.count({ projectIds: [projectId], visibility: 'vscode' })).toBe(2);

    await mirror.drain();
    expect(await store.count({ projectIds: [projectId], visibility: 'desktop' })).toBe(3);
  });

  it('leaves Tower Project chats out of read model pagination, count and the mirror queue on request', async () => {
    await seedSession('chat', { createdAt: 4, updatedAt: 40, clientKind: 'desktop', visibility: ['acp'], kimiProjectId: 'atlas' });
    await seedSession('marked', { createdAt: 3, updatedAt: 30, clientKind: 'desktop', visibility: ['acp'] });
    await seedSession('gui', { createdAt: 2, updatedAt: 20, clientKind: 'desktop', visibility: ['desktop', 'cli'] });
    await seedSession('legacy', { createdAt: 1, updatedAt: 10 });

    const store = build();
    await store.prepare();

    const excluded = { projectIds: [projectId], visibility: 'desktop', excludeProjectChats: true } as const;
    expect(await walkPages(store, { projectIds: [projectId], visibility: 'desktop' }, 1)).toEqual(['chat', 'marked', 'gui', 'legacy']);
    expect(await walkPages(store, excluded, 1)).toEqual(['gui', 'legacy']);
    expect(await walkPages(store, { projectIds: [projectId], excludeProjectChats: true }, 1)).toEqual(['gui', 'legacy']);
    expect(await store.count({ projectIds: [projectId], visibility: 'desktop' })).toBe(4);

    mirror.record(summary('queued', { createdAt: 5, updatedAt: 50, clientKind: 'desktop', visibility: ['acp'], kimiProjectId: 'atlas' }));
    expect(await walkPages(store, excluded, 2)).toEqual(['gui', 'legacy']);
    expect(await walkPages(store, { projectIds: [projectId], visibility: 'desktop' }, 2)).toEqual(['queued', 'chat', 'marked', 'gui', 'legacy']);
  });

  it('hides Tower Project chats from every non-desktop visibility in read model list, sessionId lookup and count', async () => {
    await seedSession('chat', { createdAt: 4, updatedAt: 40, clientKind: 'desktop', visibility: ['acp'], kimiProjectId: 'atlas' });
    await seedSession('marked', { createdAt: 3, updatedAt: 30, clientKind: 'desktop', visibility: ['acp'] });
    await seedSession('gui', { createdAt: 2, updatedAt: 20, clientKind: 'desktop', visibility: ['desktop', 'cli'] });
    await seedSession('cli-only', { createdAt: 1, updatedAt: 10, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('acp-ordinary', { createdAt: 0, updatedAt: 5, clientKind: 'acp', visibility: ['acp'] });

    const store = build();
    await store.prepare();

    for (const visibility of ['cli', 'vscode', 'acp'] as const) {
      const expected = visibility === 'cli' ? ['gui', 'cli-only'] : visibility === 'acp' ? ['acp-ordinary'] : [];
      const page = await store.listRecent({ projectIds: [projectId], visibility });
      expect(page.items.map((s) => s.id)).toEqual(expected);
      expect(await store.count({ projectIds: [projectId], visibility })).toBe(expected.length);
      for (const id of ['chat', 'marked']) {
        expect((await store.listRecent({ sessionId: id, visibility })).items).toEqual([]);
      }
    }
    expect((await store.listRecent({ projectIds: [projectId], visibility: 'desktop' })).items.map((s) => s.id)).toEqual([
      'chat', 'marked', 'gui',
    ]);
    expect((await store.get('chat'))?.visibility).toEqual(['acp']);
    expect((await store.get('marked'))?.visibility).toEqual(['acp']);
    for (const id of ['chat', 'marked']) {
      const stored = (await store.get(id))!;
      expect(isVisibleToClient(stored.visibility, 'desktop')).toBe(false);
    }
  });

  it('listByDirectory pushes candidate filters, including the prompt requirement, to SQLite and drops pending mirror widening immediately', async () => {
    await seedSession('cli-active', { cwd: '/repo/cli', createdAt: 6, updatedAt: 60, lastPrompt: 'p', clientKind: 'cli', visibility: ['cli'] });
    await seedSession('cli-archived', { cwd: '/repo/cli', createdAt: 5, updatedAt: 50, lastPrompt: 'p', archived: true, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('cli-child', {
      cwd: '/repo/cli',
      createdAt: 4,
      updatedAt: 55,
      lastPrompt: 'p',
      clientKind: 'cli',
      visibility: ['cli'],
      custom: { parent_session_id: 'cli-active', child_session_kind: 'child' },
    });
    await seedSession('cli-no-prompt', { cwd: '/repo/cli', createdAt: 4, updatedAt: 58, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('cli-empty-prompt', { cwd: '/repo/cli', createdAt: 4, updatedAt: 57, lastPrompt: '', clientKind: 'cli', visibility: ['cli'] });
    await seedSession('vscode', { cwd: '/repo/vsc', createdAt: 3, updatedAt: 40, lastPrompt: 'p', clientKind: 'vscode', visibility: ['vscode'] });
    await seedSession('legacy', { cwd: '/repo/legacy', createdAt: 2, updatedAt: 30, lastPrompt: 'p' });
    const store = build();
    await store.prepare();
    const query = { includeArchived: true, clientKinds: ['cli'], target: 'desktop', limit: 1 } as const;
    const candidateIds = async (): Promise<string[]> => {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.listByDirectory(cursor === undefined ? query : { ...query, cursor });
        ids.push(...page.groups.flatMap((g) => g.items.map((s) => s.id)));
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return ids;
    };

    expect(await candidateIds()).toEqual(['cli-active', 'cli-archived']);
    expect((await store.listByDirectory({ ...query, limit: 10 })).total).toBe(2);

    mirror.record(
      summary('cli-active', {
        cwd: '/repo/cli',
        createdAt: 6,
        updatedAt: 60,
        lastPrompt: 'p',
        clientKind: 'cli',
        visibility: ['cli', 'desktop'],
      }),
    );
    mirror.record(
      summary('cli-pending-no-prompt', {
        cwd: '/repo/cli',
        createdAt: 7,
        updatedAt: 70,
        clientKind: 'cli',
        visibility: ['cli'],
      }),
    );
    expect(await candidateIds()).toEqual(['cli-archived']);
    expect((await store.listByDirectory({ ...query, limit: 10 })).total).toBe(1);

    await mirror.drain();
    expect(await candidateIds()).toEqual(['cli-archived']);
    expect((await store.listByDirectory({ ...query, limit: 10 })).total).toBe(1);
  });

  it('listByDirectory rejects an invalid cursor without degrading the read model', async () => {
    await seedSession('a1', { cwd: '/repo/alpha', updatedAt: 10, lastPrompt: 'p', clientKind: 'cli', visibility: ['cli'] });
    const store = build();
    await store.prepare();
    const query = { includeArchived: true, clientKinds: ['cli'], target: 'desktop', limit: 1 } as const;
    expect(store.status().state).toBe('ready');

    await expect(store.listByDirectory({ ...query, cursor: '%%%invalid' })).rejects.toBeInstanceOf(
      InvalidGroupCursorError,
    );
    expect(store.status().state).toBe('ready');

    mirror.record(summary('desk', { cwd: '/repo/desk', updatedAt: 20, clientKind: 'desktop', visibility: ['desktop', 'cli'] }));
    await expect(store.listByDirectory({ ...query, cursor: '%%%invalid' })).rejects.toBeInstanceOf(
      InvalidGroupCursorError,
    );
    expect(store.status().state).toBe('ready');
  });

  it('listByDirectory groups and paginates via SQLite and merges pending mirror entries without duplicates', async () => {
    await seedSession('a1', { cwd: '/repo/alpha', title: 'alpha one', lastPrompt: 'p', updatedAt: 10, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('a2', { cwd: '/repo/alpha', title: 'alpha two', lastPrompt: 'p', updatedAt: 30, clientKind: 'cli', visibility: ['cli'] });
    await seedSession('b1', { cwd: '/repo/beta', title: 'beta one', lastPrompt: 'p', updatedAt: 20, clientKind: 'cli', visibility: ['cli'] });
    const store = build();
    await store.prepare();
    const query = { includeArchived: true, clientKinds: ['cli'], target: 'desktop', limit: 2 } as const;

    const walkGroups = async (): Promise<{ ids: string[]; groupKeys: string[] }> => {
      const ids: string[] = [];
      const groupKeys: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.listByDirectory(
          cursor === undefined ? query : { ...query, cursor },
        );
        for (const group of page.groups) {
          if (groupKeys.at(-1) !== group.key) groupKeys.push(group.key);
          ids.push(...group.items.map((s) => s.id));
        }
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return { ids, groupKeys };
    };

    expect(await walkGroups()).toEqual({
      ids: ['a2', 'a1', 'b1'],
      groupKeys: ['/repo/alpha', '/repo/beta'],
    });

    mirror.record(
      summary('a0-new', {
        cwd: '/repo/alpha',
        title: 'fresh pending',
        lastPrompt: 'p',
        updatedAt: 40,
        clientKind: 'cli',
        visibility: ['cli'],
      }),
    );
    expect(await walkGroups()).toEqual({
      ids: ['a0-new', 'a2', 'a1', 'b1'],
      groupKeys: ['/repo/alpha', '/repo/beta'],
    });
    expect((await store.listByDirectory(query)).total).toBe(4);

    const searched = await store.listByDirectory({ ...query, text: 'pending' });
    expect(searched.groups.flatMap((g) => g.items.map((s) => s.id))).toEqual(['a0-new']);

    await mirror.drain();
    expect(await walkGroups()).toEqual({
      ids: ['a0-new', 'a2', 'a1', 'b1'],
      groupKeys: ['/repo/alpha', '/repo/beta'],
    });
  });

  it('listRecent merges a workspace-id set into one recency-ordered page', async () => {
    const otherId = encodeWorkDirKey('/home/user/other');
    await seedSession('a1', { createdAt: 1, updatedAt: 1 });
    await seedSession('a3', { createdAt: 3, updatedAt: 3 });
    await seedSession('b2', { createdAt: 2, updatedAt: 2 }, otherId);
    await seedSession('b4', { createdAt: 4, updatedAt: 4 }, otherId);

    const store = build();
    await store.prepare();
    const page = await store.listRecent({ projectIds: [projectId, otherId] });
    expect(page.items.map((s) => s.id)).toEqual(['b4', 'a3', 'b2', 'a1']);
    expect(await store.count({ projectIds: [projectId, otherId] })).toBe(4);
    expect(await store.count({ projectIds: [otherId] })).toBe(2);
  });

  it('get falls back to the authoritative document for an un-mirrored session', async () => {
    await seedSession('old', { title: 'projected', createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();

    await seedSession('fresh', { title: 'from disk', createdAt: 3, updatedAt: 4 });
    const found = await store.get('fresh');
    expect(found?.title).toBe('from disk');
    expect(mirror.pending().map((s) => s.id)).toContain('fresh');
  });

  it('cursor-less pages merge the mirror queue for read-your-writes', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();

    mirror.record(summary('pending-one', { title: 'pending', createdAt: 3, updatedAt: 10 }));
    const page = await store.listRecent({ projectIds: [projectId], limit: 20 });
    expect(page.items.map((s) => s.id)).toEqual(['pending-one', 'a']);

    await mirror.drain();
    expect(mirror.pending()).toEqual([]);
    const after = await store.listRecent({ projectIds: [projectId], limit: 20 });
    expect(after.items.map((s) => s.id)).toEqual(['pending-one', 'a']);
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
  });

  it('get returns a session as last changed while the change is still queued', async () => {
    await seedSession('a', { title: 'before', createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    expect((await store.get('a'))?.title).toBe('before');

    mirror.record(summary('a', { title: 'after', updatedAt: 10 }));
    expect(await store.get('a')).toMatchObject({ title: 'after', updatedAt: 10 });
  });

  it('resolves a keyset cursor that is still queued in the mirror', async () => {
    await seedSession('a', { createdAt: 1, updatedAt: 2 });
    await seedSession('b', { createdAt: 2, updatedAt: 3 });
    const store = build();
    await store.prepare();

    mirror.record(summary('cursor-new', { createdAt: 3, updatedAt: 10 }));
    const first = await store.listRecent({ projectIds: [projectId], limit: 1 });
    expect(first.items.map((s) => s.id)).toEqual(['cursor-new']);
    expect(first.nextCursor).toBe('cursor-new');

    const rest = await store.listRecent({
      projectIds: [projectId],
      limit: 5,
      before: first.nextCursor,
    });
    expect(rest.items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(rest.nextCursor).toBeUndefined();

    const unknown = await store.listRecent({ projectIds: [projectId], before: 'missing' });
    expect(unknown.items).toEqual([]);
  });

  it('remove evicts a queued mirror entry so a deleted session stays unlisted', async () => {
    await seedSession('a', { createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();

    mirror.record(summary('fresh', { createdAt: 3, updatedAt: 10 }));
    const before = await store.listRecent({ projectIds: [projectId] });
    expect(before.items.map((s) => s.id)).toEqual(['fresh', 'a']);

    await store.remove('fresh');
    expect(mirror.pending()).toEqual([]);
    const after = await store.listRecent({ projectIds: [projectId] });
    expect(after.items.map((s) => s.id)).toEqual(['a']);

    await mirror.drain();
    const settled = await store.listRecent({ projectIds: [projectId] });
    expect(settled.items.map((s) => s.id)).toEqual(['a']);
  });

  it.each(['startup', 'ready'] as const)(
    'keeps concurrently deleted sessions out of the list after projection from %s',
    async (state) => {
      const removedIds = ['removed-first', 'removed-second'] as const;
      await seedSession('kept', { createdAt: 1, updatedAt: 2 });
      await seedSession(removedIds[0], { createdAt: 2, updatedAt: 3 });
      await seedSession(removedIds[1], { createdAt: 3, updatedAt: 4 });
      const store = build();
      if (state === 'ready') await store.prepare();
      const publishing = deferred();
      const releasePublish = deferred();
      const setCheckpoint = queryStore.setCheckpoint.bind(queryStore);
      vi.spyOn(queryStore, 'setCheckpoint').mockImplementationOnce(async (...args) => {
        publishing.resolve();
        await releasePublish.promise;
        return setCheckpoint(...args);
      });

      const projecting = state === 'startup' ? store.prepare() : store.reprojectNow();
      const query = { projectIds: [projectId] };
      let removing: Promise<void[]> | undefined;
      try {
        await publishing.promise;
        expect((await store.listRecent(query)).items.map((session) => session.id)).toEqual([
          'removed-second',
          'removed-first',
          'kept',
        ]);
        await Promise.all(
          removedIds.map((id) => fsp.rm(join(sessionsDir, projectId, id), { recursive: true })),
        );
        removing = Promise.all(removedIds.map((id) => store.remove(id)));
        const duringDelete = (await store.listRecent(query)).items.map((session) => session.id);
        const expectedDuringDelete = { startup: ['kept'], ready: expect.arrayContaining(['kept']) };
        expect(duringDelete).toEqual(expectedDuringDelete[state]);
      } finally {
        releasePublish.resolve();
        await Promise.all([projecting, removing]);
      }

      expect(store.status().state).toBe('ready');
      expect((await store.listRecent(query)).items.map((session) => session.id)).toEqual(['kept']);
      await expect(Promise.all(removedIds.map((id) => store.get(id)))).resolves.toEqual([
        undefined,
        undefined,
      ]);
      await expect(store.count(query)).resolves.toBe(1);
    },
  );

  it('keeps a deleted session unlisted after a concurrent reconciliation', async () => {
    await seedSession('kept', { createdAt: 1, updatedAt: 2 });
    await seedSession('removed', { createdAt: 2, updatedAt: 3 });
    const storage = new FileStorageService(homeDir);
    const store = build(storage);
    await store.prepare();
    store.stopReconcileLoop();
    await seedSession('removed', { createdAt: 2, updatedAt: 4 });
    await markSessionDirty(storage, 'sessions', 'removed');

    const reconcilingBatch = deferred<readonly WriteOp[]>();
    const releaseBatch = deferred();
    const batch = queryStore.batch.bind(queryStore);
    vi.spyOn(queryStore, 'batch').mockImplementationOnce(async (ops) => {
      reconcilingBatch.resolve(ops);
      await releaseBatch.promise;
      return batch(ops);
    });

    const reconciling = store.reconcileNow();
    const query = { projectIds: [projectId] };
    let removing: Promise<void> | undefined;
    try {
      expect(await reconcilingBatch.promise).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'put', key: 'removed' })]),
      );
      await fsp.rm(join(sessionsDir, projectId, 'removed'), { recursive: true });
      removing = store.remove('removed');
      expect((await store.listRecent(query)).items.map((session) => session.id)).toContain('kept');
    } finally {
      releaseBatch.resolve();
      await Promise.all([reconciling, removing]);
    }

    expect((await store.listRecent(query)).items.map((session) => session.id)).toEqual(['kept']);
    await expect(store.get('removed')).resolves.toBeUndefined();
    await expect(store.count(query)).resolves.toBe(1);
  });

  it('remove waits out an in-flight mirror flush before deleting from the store', async () => {
    await seedSession('a', { createdAt: 1, updatedAt: 2 });

    let batchGate: Promise<void> | undefined;
    let releaseBatch: () => void = () => {};
    let notifyBatchEntered: (() => void) | undefined;
    class GatedQueryStore extends SqliteQueryStore {
      override async batch(ops: readonly WriteOp[]): Promise<void> {
        notifyBatchEntered?.();
        const gate = batchGate;
        batchGate = undefined;
        if (gate !== undefined) await gate;
        return super.batch(ops);
      }
    }
    queryStoreCtor = GatedQueryStore;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;
    await store.prepare();

    const entered = new Promise<void>((resolve) => {
      notifyBatchEntered = resolve;
    });
    batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve;
    });
    mirror.record(summary('fresh', { createdAt: 3, updatedAt: 10 }));
    const draining = mirror.drain();
    await entered;

    const removing = store.remove('fresh');
    releaseBatch();
    await Promise.all([removing, draining]);

    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['a']);
  });

  it('count folds the mirror queue in before the flush lands', async () => {
    await seedSession('a', { createdAt: 1, updatedAt: 2 });
    await seedSession('b', { createdAt: 2, updatedAt: 3 });
    const store = build();
    await store.prepare();
    expect(await store.count({ projectIds: [projectId] })).toBe(2);

    mirror.record(summary('new', { createdAt: 3, updatedAt: 4 }));
    mirror.record(summary('a', { archived: true, updatedAt: 5 }));
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
    expect(await store.count({ projectIds: [projectId], includeArchived: true })).toBe(3);

    await mirror.drain();
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
    expect(await store.count({ projectIds: [projectId], includeArchived: true })).toBe(3);
  });

  it('listRecent hides a session archived in the mirror queue before the flush lands', async () => {
    await seedSession('a', { createdAt: 1, updatedAt: 2 });
    await seedSession('b', { createdAt: 2, updatedAt: 3 });
    const store = build();
    await store.prepare();

    mirror.record(summary('a', { archived: true, updatedAt: 5 }));
    const active = await store.listRecent({ projectIds: [projectId] });
    expect(active.items.map((s) => s.id)).toEqual(['b']);
    const everything = await store.listRecent({
      projectIds: [projectId],
      includeArchived: true,
    });
    expect(everything.items.map((s) => [s.id, s.archived])).toEqual([
      ['a', true],
      ['b', false],
    ]);

    await mirror.drain();
    const settled = await store.listRecent({ projectIds: [projectId] });
    expect(settled.items.map((s) => s.id)).toEqual(['b']);
  });

  it('pages past stored rows whose queued summary no longer matches the query', async () => {
    for (let i = 1; i <= 4; i++) {
      await seedSession(`s${i}`, { createdAt: i, updatedAt: i });
    }
    const store = build();
    await store.prepare();

    mirror.record(summary('s4', { archived: true, createdAt: 4, updatedAt: 5 }));
    mirror.record(summary('s3', { archived: true, createdAt: 3, updatedAt: 6 }));
    expect(await walkPages(store, { projectIds: [projectId] }, 1)).toEqual(['s2', 's1']);
  });

  it('lists around a mirror queue that cannot flush without handing its ids to the store', async () => {
    const filters: unknown[] = [];
    let failWrites = false;
    class StalledQueryStore extends SqliteQueryStore {
      override async batch(ops: readonly WriteOp[]): Promise<void> {
        if (failWrites) throw new Error('disk full');
        return super.batch(ops);
      }

      override async pageByColumn<T>(collection: string, query: ColumnPageQuery): Promise<Page<T>> {
        filters.push(query.filter);
        return super.pageByColumn<T>(collection, query);
      }
    }
    queryStoreCtor = StalledQueryStore;
    const ids = Array.from({ length: 40 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`);
    for (const [i, id] of ids.entries()) {
      await seedSession(id, { createdAt: i + 1, updatedAt: i + 1 });
    }
    const store = build();
    await store.prepare();
    store.stopReconcileLoop();

    failWrites = true;
    for (const [i, id] of ids.slice(20).entries()) {
      mirror.record(summary(id, { archived: true, createdAt: 21 + i, updatedAt: 100 + i }));
    }
    await mirror.drain();
    expect(mirror.pending()).toHaveLength(20);

    const active = ids.slice(0, 20).toReversed();
    expect(await walkPages(store, { projectIds: [projectId] }, 3)).toEqual(active);
    const unbounded = await store.listRecent({ projectIds: [projectId] });
    expect(unbounded.items.map((s) => s.id)).toEqual(active);
    expect(filters.length).toBeGreaterThan(0);
    expect(filters.filter((filter) => JSON.stringify(filter).includes('$nin'))).toEqual([]);
  });

  it('drops a child session archived in the mirror queue from childOf listings', async () => {
    const custom = { parent_session_id: 'parent', child_session_kind: 'child' };
    await seedSession('child-a', { createdAt: 2, updatedAt: 9, custom });
    await seedSession('child-b', { createdAt: 3, updatedAt: 8, custom });
    const store = build();
    await store.prepare();

    mirror.record(summary('child-a', { archived: true, createdAt: 2, updatedAt: 10, custom }));
    const page = await store.listRecent({ childOf: 'parent' });
    expect(page.items.map((s) => s.id)).toEqual(['child-b']);
  });

  it('pages same-millisecond ties around stored rows the mirror queue superseded', async () => {
    const specs: [string, number][] = [
      ['a', 100],
      ['b', 100],
      ['c', 100],
      ['d', 100],
      ['e', 100],
      ['f', 90],
    ];
    for (const [id, updatedAt] of specs) {
      await seedSession(id, { createdAt: updatedAt - 1, updatedAt });
    }
    const store = build();
    await store.prepare();

    mirror.record(summary('b', { archived: true, createdAt: 99, updatedAt: 120 }));
    mirror.record(summary('d', { archived: true, createdAt: 99, updatedAt: 121 }));
    const visible = specs
      .filter(([id]) => id !== 'b' && id !== 'd')
      .map(([id, updatedAt]) => summary(id, { updatedAt }));
    expect(await walkPages(store, { projectIds: [projectId] }, 2)).toEqual(canonicalIds(visible));
  });

  it('widens a page fetch only when stale rows of queued sessions fall inside it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const limits: number[] = [];
      class LimitRecordingQueryStore extends SqliteQueryStore {
        override async pageByColumn<T>(collection: string, query: ColumnPageQuery): Promise<Page<T>> {
          limits.push(query.limit ?? Number.POSITIVE_INFINITY);
          return super.pageByColumn<T>(collection, query);
        }
      }
      queryStoreCtor = LimitRecordingQueryStore;
      for (let i = 1; i <= 10; i++) {
        await seedSession(`s${String(i).padStart(2, '0')}`, { createdAt: i, updatedAt: i });
      }
      const store = build();
      await store.prepare();

      mirror.record(summary('s01', { archived: true, createdAt: 1, updatedAt: 50 }));
      limits.length = 0;
      const untouched = await store.listRecent({ projectIds: [projectId], limit: 3 });
      expect(untouched.items.map((s) => s.id)).toEqual(['s10', 's09', 's08']);
      expect(limits[0]).toBe(4);
      expect(limits).not.toContain(4 + 1);

      mirror.record(summary('s09', { archived: true, createdAt: 9, updatedAt: 51 }));
      limits.length = 0;
      const widened = await store.listRecent({ projectIds: [projectId], limit: 3 });
      expect(widened.items.map((s) => s.id)).toEqual(['s10', 's08', 's07']);
      expect(limits.slice(0, 2)).toEqual([4, 4 + 2]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a crashed or rebuilt mid-flight projection falls back to disk and recovers on retry', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    class FlakyQueryStore extends SqliteQueryStore {
      failNextBatch = false;
      failure: Error = new Error('injected projection crash');
      override async batch(ops: readonly WriteOp[]): Promise<void> {
        if (this.failNextBatch) {
          this.failNextBatch = false;
          throw this.failure;
        }
        return super.batch(ops);
      }
    }
    queryStoreCtor = FlakyQueryStore;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    (queryStore as FlakyQueryStore).failNextBatch = true;
    const status = await store.prepare();
    expect(status.state).toBe('degraded');
    expect(status.degradedCount).toBe(1);
    expect(status.reason).toBe('projection failed');
    const fallback = await store.listRecent({ projectIds: [projectId] });
    expect(fallback.items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(store.status()).toEqual({
      state: 'degraded',
      reason: 'projection failed',
      degradedCount: 1,
    });

    const recovered = await store.prepare();
    expect(recovered).toEqual({ state: 'ready', generation: 1, degradedCount: 1 });
    const warm = await store.listRecent({ projectIds: [projectId] });
    expect(warm.items.map((s) => s.id)).toEqual(['b', 'a']);

    const internal = queryStore as unknown as { dbPromise: Promise<DatabaseSync> };
    const db = await internal.dbPromise;
    const prepare = db.prepare.bind(db);
    (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
      if (sql.includes('INSERT INTO session_summary')) {
        throw Object.assign(new Error('unconfirmed corrupt'), { code: 'ERR_SQLITE_ERROR', errcode: 11 });
      }
      return prepare(sql);
    };
    await store.reprojectNow();
    expect(store.status()).toEqual({ state: 'ready', generation: 1, degradedCount: 1 });
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({ seq: 1 });

    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await fsp.writeFile(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), 'corrupt header bytes');

    const restarted = build();
    expect((await restarted.prepare()).state).toBe('degraded');
    const rebuilt = await restarted.prepare();
    expect(rebuilt.state).toBe('ready');
    const after = await restarted.listRecent({ projectIds: [projectId] });
    expect(after.items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(await restarted.count({ projectIds: [projectId] })).toBe(2);
  });

  it('a crashed re-projection keeps readers on the previous generation', async () => {
    await seedSession('a', { createdAt: 1, updatedAt: 3 });
    await seedSession('b', { createdAt: 2, updatedAt: 2 });
    await seedSession('c', { createdAt: 3, updatedAt: 1 });

    class FlakyQueryStore extends SqliteQueryStore {
      failNextBatch = false;
      override async batch(ops: readonly WriteOp[]): Promise<void> {
        if (this.failNextBatch) {
          this.failNextBatch = false;
          throw new Error('injected projection crash');
        }
        return super.batch(ops);
      }
    }
    queryStoreCtor = FlakyQueryStore;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;
    await store.prepare();
    expect(store.status().state).toBe('ready');

    await fsp.rm(join(sessionsDir, projectId, 'b'), { recursive: true, force: true });
    (queryStore as FlakyQueryStore).failNextBatch = true;
    await store.reprojectNow();

    expect(store.status()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['a', 'b', 'c']);

    await store.reprojectNow();
    expect(store.status()).toEqual({ state: 'ready', generation: 2, degradedCount: 0 });
    const rebuilt = await store.listRecent({ projectIds: [projectId] });
    expect(rebuilt.items.map((s) => s.id)).toEqual(['a', 'c']);
  });

  it('reprojects automatically after the store is wiped, without per-request backfill', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 3 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 2 });

    const first = build();
    await first.prepare();
    expect(first.status().state).toBe('ready');

    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await fsp.rm(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { recursive: true, force: true });
    await fsp.rm(join(homeDir, 'database', `${SESSION_INDEX_STORE_FILE}-wal`), { force: true });
    await fsp.rm(join(homeDir, 'database', `${SESSION_INDEX_STORE_FILE}-shm`), { force: true });

    const second = build();
    const fallback = await second.listRecent({ projectIds: [projectId] });
    expect(fallback.items.map((s) => s.id)).toEqual(['a', 'b']);
    const status = await second.prepare();
    expect(status.state).toBe('ready');
    const warm = await second.listRecent({ projectIds: [projectId] });
    expect(warm.items.map((s) => s.id)).toEqual(['a', 'b']);
    expect(await second.count({ projectIds: [projectId] })).toBe(2);
  });

  it('reconciliation repairs external edits and deletions of state.json', async () => {
    await seedSession('keep', { title: 'before', createdAt: 1, updatedAt: 3 });
    await seedSession('archived', { createdAt: 2, updatedAt: 2 });
    await seedSession('gone', { createdAt: 3, updatedAt: 1 });

    const store = build();
    await store.prepare();
    expect(await store.count({ projectIds: [projectId] })).toBe(3);

    await seedSession('keep', { title: 'after', createdAt: 1, updatedAt: 4 });
    await markSessionDirty(new FileStorageService(homeDir), 'sessions', 'keep');
    await fsp.rm(join(sessionsDir, projectId, 'gone'), { recursive: true, force: true });
    await store.reconcileNow();

    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['keep', 'archived']);
    expect(page.items[0]?.title).toBe('after');
    expect(await store.get('gone')).toBeUndefined();
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
  });

  it('the first read kicks one initial projection and shares its authoritative scan', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 3 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 2 });
    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 1 });

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const fileStorage = new FileStorageService(homeDir);
    const docs = new CountingDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    const [page, status, sameFlight] = await Promise.all([
      store.listRecent({ projectIds: [projectId] }),
      store.prepare(),
      store.prepare(),
    ]);
    expect(page.items.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    expect(sameFlight).toEqual(status);
    expect(docs.gets).toBe(6);

    const warm = await store.listRecent({ projectIds: [projectId] });
    expect(warm.items.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(await store.count({ projectIds: [projectId] })).toBe(3);
    expect(docs.gets).toBe(6);
  });

  it('serves authoritative reads immediately while preparing', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    class GatedQueryStore extends SqliteQueryStore {
      private gate: Promise<void> | undefined;
      private openGate: (() => void) | undefined;
      hold(): void {
        this.gate = new Promise((resolve) => {
          this.openGate = resolve;
        });
      }
      release(): void {
        this.openGate?.();
        this.gate = undefined;
      }
      override async getCheckpoint(source: string): Promise<Checkpoint | undefined> {
        await this.gate;
        return super.getCheckpoint(source);
      }
    }
    queryStoreCtor = GatedQueryStore;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    (queryStore as GatedQueryStore).hold();
    const preparing = store.prepare();
    expect(store.status().state).toBe('preparing');
    expect(await store.prepare({ deadlineMs: 20 })).toMatchObject({ state: 'preparing' });

    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
    expect((await store.get('b'))?.title).toBe('b');
    expect(store.status().state).toBe('preparing');

    (queryStore as GatedQueryStore).release();
    const status = await preparing;
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    const warm = await store.listRecent({ projectIds: [projectId] });
    expect(warm.items.map((s) => s.id)).toEqual(['b', 'a']);
  });

  it('folds the mirror queue into reads that join an in-flight scan (read-your-writes)', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    class GatedDocs extends JsonAtomicDocumentStore {
      gets = 0;
      private gate: Promise<void> | undefined;
      private openGate: (() => void) | undefined;
      private markFirstGet: (() => void) | undefined;
      readonly firstGet = new Promise<void>((resolve) => {
        this.markFirstGet = resolve;
      });
      hold(): void {
        this.gate = new Promise((resolve) => {
          this.openGate = resolve;
        });
      }
      release(): void {
        this.openGate?.();
      }
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        this.markFirstGet?.();
        await this.gate;
        return super.get<T>(scope, key);
      }
    }
    const fileStorage = new FileStorageService(homeDir);
    const docs = new GatedDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    docs.hold();
    const first = store.listRecent({ projectIds: [projectId] });
    await docs.firstGet;

    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 4 });
    mirror.record(summary('c', { title: 'c', createdAt: 3, updatedAt: 4 }));
    mirror.record(summary('a', { archived: true, updatedAt: 5 }));

    const second = store.listRecent({ projectIds: [projectId] });
    docs.release();
    const [firstPage, secondPage] = await Promise.all([first, second]);
    for (const page of [firstPage, secondPage]) {
      expect(page.items.map((s) => s.id)).toEqual(['c', 'b']);
    }
    expect(docs.gets).toBeLessThanOrEqual(6);

    const status = await store.prepare();
    expect(status.state).toBe('ready');
    expect(docs.gets).toBeLessThanOrEqual(6);
    await mirror.drain();
    const warm = await store.listRecent({ projectIds: [projectId] });
    expect(warm.items.map((s) => s.id)).toEqual(['c', 'b']);
    const all = await store.listRecent({ projectIds: [projectId], includeArchived: true });
    expect(all.items.map((s) => s.id)).toEqual(['a', 'c', 'b']);
  });

  it('serves fresh authoritative files to fallback reads while reusing cached session entries', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    class GatedQueryStore extends SqliteQueryStore {
      private gate: Promise<void> | undefined;
      private openGate: (() => void) | undefined;
      hold(): void {
        this.gate = new Promise((resolve) => {
          this.openGate = resolve;
        });
      }
      release(): void {
        this.openGate?.();
        this.gate = undefined;
      }
      override async getCheckpoint(source: string): Promise<Checkpoint | undefined> {
        await this.gate;
        return super.getCheckpoint(source);
      }
    }
    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    class CountingStorage extends FileStorageService {
      stateFileStats = 0;
      override async mtime(scope: string, key: string): Promise<number | undefined> {
        if (key === 'state.json') this.stateFileStats += 1;
        return super.mtime(scope, key);
      }
      override async size(scope: string, key: string): Promise<number | undefined> {
        if (key === 'state.json') this.stateFileStats += 1;
        return super.size(scope, key);
      }
    }
    queryStoreCtor = GatedQueryStore;
    const fileStorage = new CountingStorage(homeDir);
    const docs = new CountingDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    (queryStore as GatedQueryStore).hold();
    const preparing = store.prepare();
    const first = await store.listRecent({ projectIds: [projectId] });
    expect(first.items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(docs.gets).toBe(4);
    const statsAfterFirstScan = fileStorage.stateFileStats;
    expect(statsAfterFirstScan).toBeGreaterThan(0);

    const repeat = await store.listRecent({ projectIds: [projectId], limit: 1 });
    expect(repeat.items.map((s) => s.id)).toEqual(['b']);
    expect(repeat.nextCursor).toBe('b');
    const nextPage = await store.listRecent({ projectIds: [projectId], limit: 1, before: repeat.nextCursor });
    expect(nextPage.items.map((s) => s.id)).toEqual(['a']);
    expect(await store.count({ projectIds: [projectId] })).toBe(2);
    expect(docs.gets).toBe(4);
    expect(fileStorage.stateFileStats).toBe(statsAfterFirstScan);

    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 4 });
    const second = await store.listRecent({ projectIds: [projectId] });
    expect(second.items.map((s) => s.id)).toEqual(['c', 'b', 'a']);
    expect(docs.gets).toBe(6);
    expect(fileStorage.stateFileStats).toBeGreaterThan(statsAfterFirstScan);

    (queryStore as GatedQueryStore).release();
    const status = await preparing;
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    expect(docs.gets).toBe(6);
  });

  it('status() walks the read-model lifecycle and stays diagnosable through degradation', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });

    class GatedFlakyQueryStore extends SqliteQueryStore {
      private gate: Promise<void> | undefined;
      private openGate: (() => void) | undefined;
      failNextBatch = false;
      hold(): void {
        this.gate = new Promise((resolve) => {
          this.openGate = resolve;
        });
      }
      release(): void {
        this.openGate?.();
        this.gate = undefined;
      }
      override async getCheckpoint(source: string): Promise<Checkpoint | undefined> {
        await this.gate;
        return super.getCheckpoint(source);
      }
      override async batch(ops: readonly WriteOp[]): Promise<void> {
        if (this.failNextBatch) {
          this.failNextBatch = false;
          throw new Error('injected projection crash');
        }
        return super.batch(ops);
      }
    }
    queryStoreCtor = GatedFlakyQueryStore;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;
    const gated = queryStore as GatedFlakyQueryStore;

    expect(store.status()).toEqual({ state: 'uninitialized', degradedCount: 0 });
    gated.hold();
    const preparing = store.prepare();
    expect(store.status()).toEqual({ state: 'preparing', degradedCount: 0 });
    gated.release();
    expect(await preparing).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });

    gated.failNextBatch = true;
    await store.reprojectNow();
    expect(store.status()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });

    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await fsp.rm(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { recursive: true, force: true });
    await fsp.rm(join(homeDir, 'database', `${SESSION_INDEX_STORE_FILE}-wal`), { force: true });
    await fsp.rm(join(homeDir, 'database', `${SESSION_INDEX_STORE_FILE}-shm`), { force: true });

    const second = build();
    (queryStore as GatedFlakyQueryStore).failNextBatch = true;
    const degraded = await second.prepare();
    expect(degraded.state).toBe('degraded');
    expect(degraded.reason).toBe('projection failed');
    expect(degraded.degradedCount).toBe(1);
    const fallback = await second.listRecent({ projectIds: [projectId] });
    expect(fallback.items.map((s) => s.id)).toEqual(['a']);
    expect(await second.prepare()).toEqual({ state: 'ready', generation: 1, degradedCount: 1 });
  });

  it('a restart loads the published generation instead of re-scanning', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 3 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 2 });
    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 1 });

    const first = build();
    await first.prepare();
    expect(first.status()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    const published = await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    expect(published).toMatchObject({ seq: 1, sourceSessionCount: 3 });
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const fileStorage = new FileStorageService(homeDir);
    const docs = new CountingDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const second = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    const status = await second.prepare();
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    expect(docs.gets).toBe(0);
    const warm = await second.listRecent({ projectIds: [projectId] });
    expect(warm.items.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(docs.gets).toBe(0);
  });

  it('re-projects summaries indexed before environment bindings were recorded', async () => {
    await seedSession('remote', {
      createdAt: 1,
      updatedAt: 2,
      environmentId: 'dev-box',
      environmentCwd: '/remote/project',
    });

    const first = build();
    await first.prepare();
    const manifest = await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    expect(manifest).toBeDefined();
    const legacy = { id: 'remote', projectId, createdAt: 1, updatedAt: 2, archived: false };
    await queryStore.batch([
      {
        kind: 'put',
        collection: SESSION_COLLECTION,
        key: 'remote',
        value: legacy,
      },
    ]);
    await queryStore.setCheckpoint(SESSION_INDEX_MANIFEST, { ...manifest!, schemaVersion: 2 });
    const scanCachePath = join(sessionsDir, '.index-cache', 'scan.json');
    const scanCache = JSON.parse(await fsp.readFile(scanCachePath, 'utf8')) as {
      sessions: Record<string, Record<string, unknown>>;
    };
    await fsp.writeFile(
      scanCachePath,
      JSON.stringify({ version: 1, sessions: { remote: { ...scanCache.sessions['remote'], summary: legacy } } }),
    );
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    const second = build();
    await second.prepare();
    const page = await second.listRecent({ projectIds: [projectId] });
    expect(page.items).toMatchObject([
      { id: 'remote', environmentId: 'dev-box', environmentCwd: '/remote/project' },
    ]);
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
    });
  });

  it('reports the directories of rows an older version indexed with Windows backslashes in forward-slash form', async () => {
    await seedSession('pinned', { createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    const legacy = {
      id: 'pinned',
      projectId,
      cwd: 'C:\\repo\\app-fix',
      environmentCwd: 'C:\\repo\\app-fix',
      createdAt: 1,
      updatedAt: 2,
      archived: false,
    };
    await queryStore.batch([
      {
        kind: 'put',
        collection: SESSION_COLLECTION,
        key: 'pinned',
        value: legacy,
      },
    ]);

    expect(await store.get('pinned')).toMatchObject({ cwd: 'C:/repo/app-fix', environmentCwd: 'C:/repo/app-fix' });
    expect((await store.listRecent({ projectIds: [projectId] })).items).toMatchObject([
      { id: 'pinned', cwd: 'C:/repo/app-fix', environmentCwd: 'C:/repo/app-fix' },
    ]);
  });

  it('reports the directories of sessions served from a scan cache written with Windows backslashes in forward-slash form', async () => {
    await seedSession('pinned', { createdAt: 1, updatedAt: 2 });
    const first = build();
    await first.prepare();
    const manifest = await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    await queryStore.setCheckpoint(SESSION_INDEX_MANIFEST, { ...manifest!, schemaVersion: 2 });
    const scanCachePath = join(sessionsDir, '.index-cache', 'scan.json');
    const scanCache = JSON.parse(await fsp.readFile(scanCachePath, 'utf8')) as {
      version: number;
      sessions: Record<string, { summary: Record<string, unknown> }>;
    };
    const cached = scanCache.sessions['pinned']!;
    await fsp.writeFile(
      scanCachePath,
      JSON.stringify({
        ...scanCache,
        sessions: { pinned: { ...cached, summary: { ...cached.summary, cwd: 'C:\\repo\\app-fix', environmentCwd: 'C:\\repo\\app-fix' } } },
      }),
    );
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    const second = build();
    await second.prepare();
    expect((await second.listRecent({ projectIds: [projectId] })).items).toMatchObject([
      { id: 'pinned', cwd: 'C:/repo/app-fix', environmentCwd: 'C:/repo/app-fix' },
    ]);
  });

  it('reconciles the current generation on the next startup when the session directories changed externally', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    const first = build();
    await first.prepare();
    expect(first.status()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 4 });

    const second = build();
    const status = await second.prepare();
    expect(status).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    const page = await second.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['c', 'b', 'a']);

    const disposeSecond = disposeHost ?? (() => undefined);
    disposeSecond();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    await seedSession('d', { title: 'd', createdAt: 4, updatedAt: 5 });
    const third = build();
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({ seq: 1 });
    const internal = queryStore as unknown as { dbPromise: Promise<DatabaseSync> };
    const db = await internal.dbPromise;
    const prepare = db.prepare.bind(db);
    (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
      if (sql.includes('INSERT INTO session_summary')) {
        throw Object.assign(new Error('disk full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 });
      }
      return prepare(sql);
    };
    const served = await third.prepare();
    expect(served).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    expect((await third.listRecent({ projectIds: [projectId] })).items.map((s) => s.id)).toEqual(['c', 'b', 'a']);
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({ seq: 1 });

    (db as unknown as { prepare: unknown }).prepare = prepare;
    await third.reconcileNow();
    const republished = await third.listRecent({ projectIds: [projectId] });
    expect(republished.items.map((s) => s.id)).toEqual(['d', 'c', 'b', 'a']);
  });

  it('serves a session journaled as dirty from its state file while startup reconciliation is still running', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });
    const first = build();
    await first.prepare();
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    await seedSession('a', { title: 'a written before the crash', createdAt: 1, updatedAt: 4 });
    await markSessionDirty(new FileStorageService(homeDir), 'sessions', 'a');

    const second = build();
    const projector = (second as unknown as {
      projector: { reconcile(generation: number, trigger: string): Promise<unknown> };
    }).projector;
    const reconcile = projector.reconcile.bind(projector);
    const entered = deferred();
    const release = deferred();
    projector.reconcile = async (generation, trigger) => {
      entered.resolve();
      await release.promise;
      return reconcile(generation, trigger);
    };
    const preparing = second.prepare();
    try {
      await entered.promise;
      expect(second.status()).toMatchObject({ state: 'ready', generation: 1 });
      expect((await second.get('a'))?.title).toBe('a written before the crash');
      expect((await second.get('b'))?.title).toBe('b');
    } finally {
      release.resolve();
    }
    await preparing;
    expect((await second.get('a'))?.title).toBe('a written before the crash');
    expect(await fsp.readdir(join(sessionsDir, '.index-dirty'))).toEqual([]);
  });

  let workspaceMtimeBump = 0;

  async function bumpWorkspaceMtime(): Promise<void> {
    workspaceMtimeBump += 10_000;
    const next = new Date(Date.now() + workspaceMtimeBump);
    await fsp.utimes(join(sessionsDir, projectId), next, next);
  }

  it('the periodic tick skips reconciliation while the session directories are unchanged', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    const store = build();
    await store.prepare();
    const internals = store as unknown as {
      projector: { reconcile(generation: number): Promise<unknown> };
      tick(): Promise<void>;
    };
    let reconciles = 0;
    const original = internals.projector.reconcile.bind(internals.projector);
    internals.projector.reconcile = async (generation: number) => {
      reconciles += 1;
      return original(generation);
    };

    await internals.tick();
    expect(reconciles).toBe(0);

    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });
    await bumpWorkspaceMtime();
    await internals.tick();
    expect(reconciles).toBe(1);

    await fsp.rm(join(sessionsDir, projectId, 'b'), { recursive: true, force: true });
    await bumpWorkspaceMtime();
    await internals.tick();
    expect(reconciles).toBe(2);
    const remaining = await store.listRecent({ projectIds: [projectId] });
    expect(remaining.items.map((s) => s.id)).toEqual(['a']);

    await internals.tick();
    expect(reconciles).toBe(2);

    await fsp.mkdir(join(sessionsDir, projectId, 'ghost'), { recursive: true });
    await bumpWorkspaceMtime();
    await internals.tick();
    expect(reconciles).toBe(3);
    const withoutGhost = await store.listRecent({ projectIds: [projectId] });
    expect(withoutGhost.items.map((s) => s.id)).toEqual(['a']);
    await internals.tick();
    expect(reconciles).toBe(3);

    await seedSession('a', { title: 'a-renamed', createdAt: 1, updatedAt: 4 });
    await internals.tick();
    expect(reconciles).toBe(3);
    expect((await store.get('a'))?.title).toBe('a');

    await markSessionDirty(new FileStorageService(homeDir), 'sessions', 'a');
    await internals.tick();
    expect(reconciles).toBe(4);
    expect((await store.get('a'))?.title).toBe('a-renamed');
    expect(await fsp.readdir(join(sessionsDir, '.index-dirty'))).toEqual([]);
    await internals.tick();
    expect(reconciles).toBe(4);
  });

  it('the periodic tick compares workspace directory mtimes instead of enumerating sessions', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    const fileStorage = new CountingStorage(homeDir);
    const store = build(fileStorage);
    await store.prepare();
    const internals = store as unknown as {
      projector: { reconcile(generation: number): Promise<unknown> };
      tick(): Promise<void>;
    };
    let reconciles = 0;
    const original = internals.projector.reconcile.bind(internals.projector);
    internals.projector.reconcile = async (generation: number) => {
      reconciles += 1;
      return original(generation);
    };

    fileStorage.listCalls = 0;
    await internals.tick();
    expect(reconciles).toBe(0);
    expect(fileStorage.listCalls).toBe(2);

    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });
    await bumpWorkspaceMtime();
    await internals.tick();
    expect(reconciles).toBe(1);
    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['b', 'a']);

    await fsp.rm(join(sessionsDir, projectId, 'b'), { recursive: true, force: true });
    await bumpWorkspaceMtime();
    await internals.tick();
    expect(reconciles).toBe(2);
    const remaining = await store.listRecent({ projectIds: [projectId] });
    expect(remaining.items.map((s) => s.id)).toEqual(['a']);

    fileStorage.listCalls = 0;
    await internals.tick();
    expect(reconciles).toBe(2);
    expect(fileStorage.listCalls).toBe(2);
  });

  it('serves files without re-projecting when the published schema version differs', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });

    const newerVersion = SESSION_INDEX_SCHEMA_VERSION + 1;
    const store = build();
    await queryStore.setCheckpoint(SESSION_INDEX_MANIFEST, {
      seq: 4,
      schemaVersion: newerVersion,
      sourceSessionCount: 2,
    });
    const projector = (
      store as unknown as { projector: { project: (generation: number) => Promise<unknown> } }
    ).projector;
    let projections = 0;
    const project = projector.project.bind(projector);
    projector.project = (generation: number) => {
      projections += 1;
      return project(generation);
    };

    const status = await store.prepare();
    expect(status).toEqual({
      state: 'degraded',
      reason: 'schema mismatch',
      degradedCount: 1,
    });
    expect(projections).toBe(0);
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({
      seq: 4,
      schemaVersion: newerVersion,
    });

    const first = await store.listRecent({ projectIds: [projectId] });
    expect(first.items.map((s) => s.id)).toEqual(['b', 'a']);
    const second = await store.listRecent({ projectIds: [projectId] });
    expect(second.items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(projections).toBe(0);
    expect(store.status()).toEqual(status);
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({
      seq: 4,
      schemaVersion: newerVersion,
    });

    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    const db = new DatabaseSync(join(homeDir, 'database', SESSION_INDEX_STORE_FILE));
    db
      .prepare("UPDATE query_documents SET value = ? WHERE collection = '__checkpoint__' AND key = 'sessionIndex'")
      .run(JSON.stringify({ seq: 4, schemaVersion: SESSION_INDEX_SCHEMA_VERSION - 1, sourceSessionCount: 2 }));
    db.close();

    const upgraded = build();
    expect(await upgraded.prepare()).toEqual({ state: 'ready', generation: 5, degradedCount: 0 });
    expect((await upgraded.listRecent({ projectIds: [projectId] })).items.map((s) => s.id)).toEqual(['b', 'a']);
    expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({
      seq: 5,
      schemaVersion: SESSION_INDEX_SCHEMA_VERSION,
    });
  });

  describe('when the published index changes under an open session list', () => {
    const CHECKPOINT = "collection = '__checkpoint__' AND key = 'sessionIndex'";
    const recent = async (store: FileSessionIndex) => (await store.listRecent({ projectIds: [projectId] })).items.map((s) => s.id);

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
      await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function openWithUnindexedSession(): Promise<FileSessionIndex> {
      const store = build();
      expect(await store.prepare()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
      await seedSession('late', { title: 'late', createdAt: 3, updatedAt: 4 });
      expect(await recent(store)).toEqual(['b', 'a']);
      return store;
    }

    function fromAnotherProcess(sql: string, ...params: string[]): void {
      const db = new DatabaseSync(join(homeDir, 'database', SESSION_INDEX_STORE_FILE));
      try {
        db.prepare(sql).run(...params);
      } finally {
        db.close();
      }
    }

    const published = (schemaVersion: number) => JSON.stringify({ seq: 7, schemaVersion, sourceSessionCount: 2 });
    const newer = { schemaVersion: SESSION_INDEX_SCHEMA_VERSION + 1, status: { state: 'degraded', reason: 'schema mismatch', generation: 1, degradedCount: 1 }, checkpoint: { seq: 7, schemaVersion: SESSION_INDEX_SCHEMA_VERSION + 1 } };
    const older = { schemaVersion: SESSION_INDEX_SCHEMA_VERSION - 1, status: { state: 'ready', generation: 8, degradedCount: 1 }, checkpoint: { seq: 8, schemaVersion: SESSION_INDEX_SCHEMA_VERSION } };
    const lost = { schemaVersion: undefined, status: { state: 'ready', generation: 1, degradedCount: 1 }, checkpoint: { seq: 1, schemaVersion: SESSION_INDEX_SCHEMA_VERSION } };

    it.each([
      { change: 'a newer version upgrades it', noticed: 'the next list', ...newer },
      { change: 'a newer version upgrades it', noticed: 'the periodic check', ...newer },
      { change: 'an older version replaces it', noticed: 'the next list', ...older },
      { change: 'an older version replaces it', noticed: 'the periodic check', ...older },
      { change: 'its checkpoint is lost', noticed: 'the next list', ...lost },
      { change: 'its checkpoint is lost', noticed: 'the periodic check', ...lost },
    ])('lists every session from its files after $change, noticed by $noticed', async ({ noticed, schemaVersion, status, checkpoint }) => {
      const store = await openWithUnindexedSession();
      if (schemaVersion === undefined) fromAnotherProcess(`DELETE FROM query_documents WHERE ${CHECKPOINT}`);
      else fromAnotherProcess(`UPDATE query_documents SET value = ? WHERE ${CHECKPOINT}`, published(schemaVersion));

      const settled = () => vi.waitFor(() => {
        expect(store.status()).toEqual(status);
      });
      if (noticed === 'the periodic check') {
        await vi.advanceTimersByTimeAsync(60_000);
        await settled();
      }
      expect(await recent(store)).toEqual(['late', 'b', 'a']);
      await settled();

      expect(await recent(store)).toEqual(['late', 'b', 'a']);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(store.status()).toEqual(status);
      expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject(checkpoint);
    });

    const unreadable = Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 10 });

    it.each([
      { read: 'its checkpoint', method: 'getCheckpoint', back: 'a list half a minute later', wait: 30_000 },
      { read: 'its rows', method: 'count', back: 'a list half a minute later', wait: 30_000 },
      { read: 'its rows', method: 'count', back: 'the periodic check', wait: 60_000 },
    ] as const)('counts sessions from their files while $read cannot be read and returns to the index with $back', async ({ method, wait }) => {
      const store = await openWithUnindexedSession();
      const read = vi.spyOn(queryStore, method).mockRejectedValue(unreadable);

      expect(await store.count({ projectIds: [projectId] })).toBe(3);
      expect(store.status()).toEqual({ state: 'degraded', reason: 'read model read failed', generation: 1, degradedCount: 1 });

      read.mockRestore();
      await vi.advanceTimersByTimeAsync(wait);
      if (wait === 30_000) await recent(store);
      await vi.waitFor(() => {
        expect(store.status()).toEqual({ state: 'ready', generation: 1, degradedCount: 1 });
      });
      await vi.waitFor(async () => {
        expect(await recent(store)).toEqual(['late', 'b', 'a']);
      });
    });

    it.each([
      { read: 'its checkpoint for a list', method: 'getCheckpoint', wait: 0 },
      { read: 'its rows for a list', method: 'count', wait: 0 },
      { read: 'its checkpoint for the periodic check', method: 'getCheckpoint', wait: 60_000 },
    ] as const)('stops using an index file whose format turns out to be newer while reading $read', async ({ method, wait }) => {
      const store = await openWithUnindexedSession();
      vi.spyOn(queryStore, method).mockRejectedValueOnce(new QueryStoreVersionMismatchError(99));

      await vi.advanceTimersByTimeAsync(wait);
      expect(await store.count({ projectIds: [projectId] })).toBe(3);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(store.status()).toEqual({ state: 'degraded', reason: 'schema mismatch', generation: 1, degradedCount: 1 });
      expect(await recent(store)).toEqual(['late', 'b', 'a']);
    });

    it('builds the index once when two processes open the list at the same time', async () => {
      const first = build();
      const closeFirst = disposeHost!;
      const second = build();
      try {
        const ready = { state: 'ready', generation: 1, degradedCount: 0 };
        expect(await Promise.all([first.prepare(), second.prepare()])).toEqual([ready, ready]);
        expect([await recent(first), await recent(second)]).toEqual([['b', 'a'], ['b', 'a']]);
        expect(await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST)).toMatchObject({ seq: 1, sourceSessionCount: 2 });
      } finally {
        await closeFirst();
      }
    });

    it('starts from the session files and leaves the index alone when its file format is newer', async () => {
      const first = build();
      await first.prepare();
      await disposeHost?.();
      disposeHost = undefined;
      await drainQueryStoreDisposals();
      fromAnotherProcess('PRAGMA user_version = 99');

      const store = build();
      expect(await store.prepare()).toEqual({ state: 'degraded', reason: 'schema mismatch', degradedCount: 1 });
      await seedSession('late', { title: 'late', createdAt: 3, updatedAt: 4 });
      expect(await recent(store)).toEqual(['late', 'b', 'a']);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(store.status()).toEqual({ state: 'degraded', reason: 'schema mismatch', degradedCount: 1 });
    });
  });

  it('reconciliation reads only the journaled sessions and refreshes the checkpoint', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });
    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 4 });

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const fileStorage = new FileStorageService(homeDir);
    const docs = new CountingDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    await store.prepare();
    expect(docs.gets).toBe(6);
    docs.gets = 0;

    await seedSession('a', { title: 'a2', createdAt: 1, updatedAt: 5 });
    await markSessionDirty(fileStorage, 'sessions', 'a');
    await store.reconcileNow();

    expect(docs.gets).toBe(2);
    expect((await store.get('a'))?.title).toBe('a2');
    expect(await store.listRecent({ projectIds: [projectId] })).toMatchObject({
      items: [{ id: 'a' }, { id: 'c' }, { id: 'b' }],
    });
    const refreshed = await queryStore.getCheckpoint(SESSION_INDEX_MANIFEST);
    expect(refreshed).toMatchObject({ seq: 1, sourceSessionCount: 3, schemaVersion: SESSION_INDEX_SCHEMA_VERSION });
    expect(await fsp.readdir(join(sessionsDir, '.index-dirty'))).toEqual([]);
  });

  it('re-projection only re-reads new or changed state.json files', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 3 });
    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 4 });

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const fileStorage = new FileStorageService(homeDir);
    const docs = new CountingDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    await store.prepare();
    expect(docs.gets).toBe(6);
    docs.gets = 0;

    await seedSession('b', { title: 'b2', createdAt: 2, updatedAt: 5 });
    await seedSession('d', { title: 'd', createdAt: 4, updatedAt: 6 });
    await fsp.rm(join(sessionsDir, projectId, 'c'), { recursive: true, force: true });
    await store.reprojectNow();

    expect(docs.gets).toBe(4);
    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['d', 'b', 'a']);
    expect(page.items[1]?.title).toBe('b2');
    expect(await store.count({ projectIds: [projectId] })).toBe(3);
  });

  it('a cold restart with a persisted scan cache re-projects without reading any state.json', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 3 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 2 });

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const buildWithDocs = (): { store: FileSessionIndex; docs: CountingDocs } => {
      const fileStorage = new FileStorageService(homeDir);
      const docs = new CountingDocs(fileStorage);
      const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
        stubPair(IFileSystemStorageService, fileStorage),
        stubPair(IAtomicDocumentStore, docs),
        stubPair(IBootstrapService, stubBootstrap(homeDir)),
        stubPair(ILogService, stubLog()),
        stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
        stubPair(ITelemetryService, noopTelemetryService),
      ], readModelServices());
      disposeHost = () => {
        host.dispose();
      };
      queryStore = host.app.accessor.get(IQueryStore);
      mirror = host.app.accessor.get(ISessionIndexMirror);
      return { store: host.app.accessor.get(ISessionIndex) as FileSessionIndex, docs };
    };

    const first = buildWithDocs();
    await first.store.prepare();
    expect(first.docs.gets).toBe(4);
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await fsp.rm(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { recursive: true, force: true });
    await fsp.rm(join(homeDir, 'database', `${SESSION_INDEX_STORE_FILE}-wal`), { force: true });
    await fsp.rm(join(homeDir, 'database', `${SESSION_INDEX_STORE_FILE}-shm`), { force: true });

    const second = buildWithDocs();
    const status = await second.store.prepare();
    expect(status.state).toBe('ready');
    expect(second.docs.gets).toBe(0);
    const page = await second.store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['a', 'b']);
    expect(await second.store.count({ projectIds: [projectId] })).toBe(2);
  });

  it('serves the published SQLite generation without scanning files while reprojection waits on a held lock', async () => {
    await seedSession('a', { title: 'alpha', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'beta', createdAt: 2, updatedAt: 3 });

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const changes = new Emitter<void>();
    let root = '/old';
    const project: Project = {
      id: projectId,
      root: '/old',
      name: 'project',
      kind: 'managed',
      additionalDirs: [],
      createdAt: 1,
      lastOpenedAt: 1,
    };
    const primary = {
      service: {
        _serviceBrand: undefined,
        list: async () => [{ ...project, root }],
      } as unknown as IProjectService,
      persistence: {
        _serviceBrand: undefined,
        onDidChange: changes.event,
      } as unknown as IProjectPersistence,
    };
    const buildWithDocs = () => {
      const fileStorage = new FileStorageService(homeDir);
      const docs = new CountingDocs(fileStorage);
      const host = createScopedTestHost([
        stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
        stubPair(IFileSystemStorageService, fileStorage),
        stubPair(IAtomicDocumentStore, docs),
        stubPair(IBootstrapService, stubBootstrap(homeDir)),
        stubPair(ILogService, stubLog()),
        stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
        stubPair(ITelemetryService, noopTelemetryService),
        stubPair(IProjectService, primary.service),
        stubPair(IProjectPersistence, primary.persistence),
      ], readModelServices());
      disposeHost = () => {
        host.dispose();
        return host.app.instantiation.disposeAsync();
      };
      queryStore = host.app.accessor.get(IQueryStore);
      mirror = host.app.accessor.get(ISessionIndexMirror);
      return { store: host.app.accessor.get(ISessionIndex) as FileSessionIndex, docs };
    };

    const first = buildWithDocs();
    await first.store.prepare();
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    const otherLocks = new SessionLockService(stubBootstrap(homeDir), stubLog());
    otherLocks.hold('session-index-projection', { required: true });
    root = '/new';
    const second = buildWithDocs();
    try {
      const startedAt = performance.now();
      const status = await second.store.prepare({ deadlineMs: 500 });
      expect(status.state).toBe('ready');
      expect(performance.now() - startedAt).toBeLessThan(500);
      const preparing = second.store.prepare();

      mirror.record(summary('live-new', { title: 'live', updatedAt: 10 }));
      const page = await second.store.listRecent({ projectIds: [projectId] });
      expect(page.items.map((s) => s.id)).toEqual(['live-new', 'b', 'a']);
      expect(await second.store.count({ projectIds: [projectId] })).toBe(3);
      expect(second.docs.gets).toBe(0);

      otherLocks.release('session-index-projection');
      expect(await preparing).toMatchObject({ state: 'ready', generation: 2 });
    } finally {
      otherLocks.release('session-index-projection');
    }
  });

  it('never serves partially written SQLite rows before the first checkpoint is published', async () => {
    await seedSession('a', { title: 'alpha', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'beta', createdAt: 2, updatedAt: 3 });
    await seedSession('c', { title: 'gamma', createdAt: 3, updatedAt: 4 });

    build();
    await queryStore.put(SESSION_COLLECTION, 'a', summary('a', { title: 'partial' }));
    await disposeHost?.();
    disposeHost = undefined;
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();

    const otherLocks = new SessionLockService(stubBootstrap(homeDir), stubLog());
    otherLocks.hold('session-index-projection', { required: true });
    const store = build();
    try {
      const preparing = store.prepare();
      expect(await store.prepare({ deadlineMs: 60 })).toMatchObject({ state: 'preparing' });

      const page = await store.listRecent({ projectIds: [projectId] });
      expect(page.items.map((s) => s.id)).toEqual(['c', 'b', 'a']);
      expect(await store.count({ projectIds: [projectId] })).toBe(3);

      otherLocks.release('session-index-projection');
      expect(await preparing).toMatchObject({ state: 'ready', generation: 1 });
    } finally {
      otherLocks.release('session-index-projection');
    }
  });

  it('reports prepare timeout and settle, deduplicates fallback reads per episode, and tracks reconciliation', async () => {
    await seedSession('a', { title: 'alpha', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'beta', createdAt: 2, updatedAt: 3 });

    const events: { event: string; properties: Record<string, unknown> }[] = [];
    const telemetry = {
      ...noopTelemetryService,
      track2: (event: string, properties?: Record<string, unknown>) => {
        events.push({ event, properties: properties ?? {} });
      },
    } as unknown as typeof noopTelemetryService;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, telemetry),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    const otherLocks = new SessionLockService(stubBootstrap(homeDir), stubLog());
    otherLocks.hold('session-index-projection', { required: true });
    try {
      const preparing = store.prepare();
      expect(await store.prepare({ deadlineMs: 40 })).toMatchObject({ state: 'preparing' });

      await store.listRecent({ projectIds: [projectId] });
      await store.count({ projectIds: [projectId] });
      await store.listRecent({ projectIds: [projectId] });

      otherLocks.release('session-index-projection');
      await preparing;
    } finally {
      otherLocks.release('session-index-projection');
    }

    await markSessionDirty(fileStorage, 'sessions', 'a');
    await store.reconcileNow();

    const prepareOutcomes = events
      .filter((entry) => entry.event === 'session_index_prepare_finished')
      .map((entry) => entry.properties['outcome']);
    expect(prepareOutcomes).toEqual(['timeout', 'ready_projected']);

    const fallbacks = events.filter((entry) => entry.event === 'session_index_read_fallback');
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]?.properties).toMatchObject({
      operation: 'list',
      fallback_reason: 'preparing',
    });

    const reconciled = events.filter((entry) => entry.event === 'session_index_reconciled');
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.properties).toMatchObject({
      trigger: 'manual',
      scanned_sessions: 2,
    });

    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(homeDir);
    expect(serialized).not.toContain(projectId);
  });

  it('classifies degraded telemetry with the specific SQLite error code when the store cannot open', async () => {
    await seedSession('a', { title: 'alpha', createdAt: 1, updatedAt: 2 });
    await fsp.mkdir(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { recursive: true });
    const events: { event: string; properties: Record<string, unknown> }[] = [];
    const telemetry = {
      ...noopTelemetryService,
      track2: (event: string, properties?: Record<string, unknown>) => {
        events.push({ event, properties: properties ?? {} });
      },
    } as unknown as typeof noopTelemetryService;
    const fileStorage = new FileStorageService(homeDir);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, telemetry),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    expect(await store.prepare()).toMatchObject({ state: 'degraded' });
    expect((await store.listRecent({ projectIds: [projectId] })).items.map((s) => s.id)).toEqual(['a']);
    const degraded = events.find((entry) => entry.event === 'session_index_degraded');
    expect(degraded?.properties['error_type']).toMatch(/^sqlite_(cantopen|ioerr)$/);
  });

  it('the resume-startup sequence pays one scan: point lookup, projection, then warm lists', async () => {
    await seedSession('a', { title: 'a', createdAt: 1, updatedAt: 3 });
    await seedSession('b', { title: 'b', createdAt: 2, updatedAt: 2 });
    await seedSession('c', { title: 'c', createdAt: 3, updatedAt: 1 });

    class CountingDocs extends JsonAtomicDocumentStore {
      gets = 0;
      override async get<T>(scope: string, key: string): Promise<T | undefined> {
        this.gets += 1;
        return super.get<T>(scope, key);
      }
    }
    const fileStorage = new FileStorageService(homeDir);
    const docs = new CountingDocs(fileStorage);
    const host = createScopedTestHost([
      stubPair(ISessionLockService, new SessionLockService(stubBootstrap(homeDir), stubLog())),
      stubPair(IFileSystemStorageService, fileStorage),
      stubPair(IAtomicDocumentStore, docs),
      stubPair(IBootstrapService, stubBootstrap(homeDir)),
      stubPair(ILogService, stubLog()),
      stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: true } })),
      stubPair(ITelemetryService, noopTelemetryService),
    ], readModelServices());
    disposeHost = () => {
      host.dispose();
    };
    queryStore = host.app.accessor.get(IQueryStore);
    mirror = host.app.accessor.get(ISessionIndexMirror);
    const store = host.app.accessor.get(ISessionIndex) as FileSessionIndex;

    expect((await store.get('b'))?.title).toBe('b');
    expect(await store.prepare()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    expect(docs.gets).toBe(8);

    const page = await store.listRecent({ projectIds: [projectId] });
    expect(page.items.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(docs.gets).toBe(8);
  });

  it('rebuilds the index under database/ with a schema-versioned filename and leaves older schema and legacy cache stores untouched', async () => {
    expect(SESSION_INDEX_STORE_FILE).toBe(`session-index-v${SESSION_INDEX_SCHEMA_VERSION}.sqlite`);
    await seedSession('a', { title: 'alpha', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'beta', createdAt: 2, updatedAt: 3 });
    const legacyFile = join(homeDir, 'cache', 'session-index-v1.sqlite');
    await fsp.mkdir(join(homeDir, 'cache'), { recursive: true });
    await fsp.writeFile(legacyFile, 'legacy-session-index-sentinel');
    await fsp.writeFile(`${legacyFile}-wal`, 'legacy-session-index-wal-sentinel');
    const previousSchemaFile = join(homeDir, 'database', 'session-index-v4.sqlite');
    await fsp.mkdir(join(homeDir, 'database'), { recursive: true });
    await fsp.writeFile(previousSchemaFile, 'previous-schema-index-sentinel');
    await fsp.writeFile(`${previousSchemaFile}-wal`, 'previous-schema-index-wal-sentinel');

    const store = build();
    expect(await store.prepare()).toEqual({ state: 'ready', generation: 1, degradedCount: 0 });
    const listed = await store.listRecent({ projectIds: [projectId] });
    expect(listed.items.map((s) => s.id)).toEqual(['b', 'a']);

    const db = new DatabaseSync(join(homeDir, 'database', SESSION_INDEX_STORE_FILE), { readOnly: true });
    try {
      expect(db.prepare('SELECT count(*) AS n FROM session_summary').get()).toMatchObject({ n: 2 });
      const columns = db.prepare('PRAGMA table_info(session_summary)').all() as { name: string }[];
      expect(columns.map((column) => column.name)).toContain('project_id');
      expect(columns.map((column) => column.name)).not.toContain('workspace_id');
    } finally {
      db.close();
    }
    expect(await fsp.readFile(legacyFile, 'utf8')).toBe('legacy-session-index-sentinel');
    expect(await fsp.readFile(`${legacyFile}-wal`, 'utf8')).toBe('legacy-session-index-wal-sentinel');
    await expect(fsp.access(`${legacyFile}-shm`)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fsp.readFile(previousSchemaFile, 'utf8')).toBe('previous-schema-index-sentinel');
    expect(await fsp.readFile(`${previousSchemaFile}-wal`, 'utf8')).toBe('previous-schema-index-wal-sentinel');
    await expect(fsp.access(`${previousSchemaFile}-shm`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('the session query-store carries no full-text index artifacts', async () => {
    await seedSession('a', { title: 'alpha', createdAt: 1, updatedAt: 2 });
    await seedSession('b', { title: 'beta', createdAt: 2, updatedAt: 3 });

    const store = build();
    await store.prepare();
    mirror.record(summary('c', { title: 'gamma', createdAt: 3, updatedAt: 4 }));
    await mirror.drain();
    expect(await store.count({ projectIds: [projectId] })).toBe(3);

    const storeFile = join(homeDir, 'database', SESSION_INDEX_STORE_FILE);
    expect((await fsp.stat(storeFile)).isFile()).toBe(true);
    await expect(fsp.access(join(homeDir, 'cache', 'query-store'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fsp.access(join(homeDir, 'cache', 'query-store.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' });
    const db = new DatabaseSync(storeFile, { readOnly: true });
    try {
      const artifacts = db
        .prepare("SELECT name FROM sqlite_master WHERE name LIKE '%fts%' OR name LIKE '%text%'")
        .all();
      expect(artifacts).toEqual([]);
    } finally {
      db.close();
    }
  });

  const baseline = { retry: 1, timeout: 120_000 };

  it('baseline: warm listRecent(limit=20) at 1k vs 10k vs 50k sessions', baseline, async () => {
    queryStoreCtor = CountingQueryStore;
    const fileStorage = new CountingStorage(homeDir);
    const store = build(fileStorage);
    const countingStore = queryStore as CountingQueryStore;
    await seedSession('seed', { createdAt: 0, updatedAt: 0 });
    await store.prepare();
    store.stopReconcileLoop();
    const collection = SESSION_COLLECTION;

    const seedRows = async (from: number, to: number): Promise<void> => {
      for (let start = from; start < to; start += 5_000) {
        const ops = [];
        for (let i = start; i < Math.min(start + 5_000, to); i++) {
          ops.push({
            kind: 'put' as const,
            collection,
            key: `s${i}`,
            value: summary(`s${i}`, { title: `session ${i}`, createdAt: i, updatedAt: i + 1 }),
          });
        }
        await queryStore.batch(ops);
      }
    };
    const median = async (run: () => Promise<unknown>, repeats = 5): Promise<number> => {
      const runs: number[] = [];
      for (let r = 0; r < repeats; r++) {
        const t0 = performance.now();
        await run();
        runs.push(performance.now() - t0);
      }
      runs.sort((a, b) => a - b);
      return runs[(runs.length / 2) | 0]!;
    };

    const LIST_LIMIT = 20;
    const listPage = async () => {
      const page = await store.listRecent({ projectIds: [projectId], limit: LIST_LIMIT });
      expect(page.items).toHaveLength(LIST_LIMIT);
    };
    const getOne = () => store.get('s0');
    const countAll = () => store.count({ projectIds: [projectId] });

    const measure = async () => {
      const countOp = async (op: () => Promise<unknown>) => {
        countingStore.resetCounts();
        const listed = fileStorage.listCalls;
        await op();
        return { counts: countingStore.snapshotCounts(), fsLists: fileStorage.listCalls - listed };
      };
      const ops = {
        list: await countOp(listPage),
        get: await countOp(getOne),
        count: await countOp(countAll),
      };
      const list = await median(listPage);
      const get = await median(getOne);
      const count = await median(countAll);
      return { ops, list, get, count };
    };

    await seedRows(0, 1_000);
    const at1k = await measure();
    await seedRows(1_000, 10_000);
    const at10k = await measure();
    await seedRows(10_000, 50_000);
    const at50k = await measure();
    console.log(
      `[baseline] sessionIndex read-model ${JSON.stringify({ sessions: [1000, 10000, 50000], list: [at1k.list, at10k.list, at50k.list], get: [at1k.get, at10k.get, at50k.get], count: [at1k.count, at10k.count, at50k.count] })}`,
    );

    const sessionOps = (counts: Record<string, OpCounts>): string[] =>
      Object.keys(counts).filter((key) => key.endsWith(`:${collection}`));
    const sessionRows = (counts: Record<string, OpCounts>): number =>
      sessionOps(counts).reduce((total, key) => total + counts[key]!.rows, 0);

    for (const measured of [at1k, at10k, at50k]) {
      for (const op of Object.values(measured.ops)) expect(op.fsLists).toBe(0);
      expect(sessionOps(measured.ops.list.counts)).toEqual([`pageByColumn:${collection}`]);
      expect(sessionRows(measured.ops.list.counts)).toBeLessThanOrEqual(2 * (LIST_LIMIT + 1));
      expect(measured.ops.get.counts[`get:${collection}`]).toEqual({ calls: 1, rows: 1 });
      expect(sessionOps(measured.ops.get.counts)).toEqual([`get:${collection}`]);
      expect(measured.ops.count.counts[`count:${collection}`]).toEqual({ calls: 6, rows: 0 });
      expect(sessionOps(measured.ops.count.counts)).toEqual([`count:${collection}`]);
    }
    expect(at10k.ops).toEqual(at1k.ops);
    expect(at50k.ops).toEqual(at1k.ops);
  });
});
