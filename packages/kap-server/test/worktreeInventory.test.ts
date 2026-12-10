import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

import {
  IHostFileSystem,
  IProjectService,
  ISessionIndex,
  ISessionManager,
  IWorktreeService,
} from '@moonshot-ai/agent-core-v2';
import { HostProcessService } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostProcessService';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { gitOutput, slashPathOf } from '@moonshot-ai/testkit/fixtures';

import { ErrorCode } from '../src/protocol/error-codes';
import type { Session } from '../src/protocol/session';
import { WORKTREE_SIZE_CONCURRENCY, WorktreeInventory } from '../src/services/worktrees/worktreeInventory';
import { SessionWorktreeService } from '../src/services/worktrees/sessionWorktreeService';
import { authedFetch } from './helpers/auth';
import { eventually, useWorktreeServer, withResolvers, type Envelope } from './helpers/worktreeServer';

interface WorktreeWire {
  path: string;
  name: string;
  repo_root: string;
  workspace_id?: string;
  workspace_name?: string;
  branch?: string;
  origin: 'product' | 'external';
  size_bytes?: number;
  size_status?: 'pending' | 'measuring' | 'ready' | 'failed';
  sessions: { id: string; title: string; archived: boolean; busy: boolean }[];
}

interface Deletion {
  deleted: boolean;
  worktree?: { outcome: string; output?: string };
}

const fsStatHook = vi.hoisted(() => ({
  beforeStat: undefined as ((path: string) => void) | undefined,
}));

const fsRealpathHook = vi.hoisted(() => ({
  run: undefined as ((path: string, next: () => Promise<string>) => Promise<string>) | undefined,
}));

const fsWalkErrorHook = vi.hoisted(() => ({
  fail: undefined as ((op: 'readdir' | 'lstat', path: string) => NodeJS.ErrnoException | undefined) | undefined,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      fsStatHook.beforeStat?.(String(args[0]));
      return actual.stat(...args);
    },
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      const error = fsWalkErrorHook.fail?.('lstat', String(args[0]));
      if (error !== undefined) throw error;
      return actual.lstat(...args);
    }) as typeof actual.lstat,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      const error = fsWalkErrorHook.fail?.('readdir', String(args[0]));
      if (error !== undefined) throw error;
      return actual.readdir(...args);
    }) as typeof actual.readdir,
    realpath: (async (...args: Parameters<typeof actual.realpath>) => {
      const next = () => actual.realpath(...args) as Promise<string>;
      const hook = fsRealpathHook.run;
      return hook === undefined ? next() : hook(String(args[0]), next);
    }) as typeof actual.realpath,
  };
});

describe('server-v2 worktree inventory', () => {
  const fixture = useWorktreeServer('worktree-inventory');
  const { post, get, createRepo, addRemote, project, settledWorktree, forceRunning, stored, sessionEvents } =
    fixture;

  async function listWorktrees(query = '?size_status=1'): Promise<{ items: WorktreeWire[]; total_size_bytes?: number }> {
    const listed = await get<{ items: WorktreeWire[]; total_size_bytes?: number }>(`/worktrees${query}`);
    expect(listed.code).toBe(0);
    return listed.data;
  }

  async function listedAt(path: string): Promise<WorktreeWire | undefined> {
    return (await listWorktrees()).items.find((item) => item.path === slashPathOf(path));
  }

  const scopedServices: SessionWorktreeService[] = [];

  afterEach(async () => {
    for (const service of scopedServices.splice(0)) await service.close();
  });

  function scopedWorktrees(initialWorkspaceIds: readonly string[]) {
    const worktrees = new SessionWorktreeService(fixture.server.core);
    scopedServices.push(worktrees);
    const visibleWorkspaceIds = new Set(initialWorkspaceIds);
    const list = async (): Promise<{ items: WorktreeWire[] }> =>
      worktrees.inventory.list(false, { visibleWorkspaceIds }, true);
    const listed = async (path: string): Promise<WorktreeWire | undefined> =>
      (await list()).items.find((item) => item.path === slashPathOf(path));
    return { worktrees, visibleWorkspaceIds, listWorktrees: list, listedAt: listed };
  }

  function deleteSession(id: string, body?: { remove_worktree?: boolean; delete_branch?: boolean }) {
    return post<Deletion>(`/sessions/${id}:delete`, body);
  }

  function worktreeCount(root: string): number {
    return gitOutput(root, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length ?? 0;
  }

  it('lists product and external worktrees with their sessions and sizes', async () => {
    const { root, workspaceId } = await project('inventory');
    const session = await settledWorktree(workspaceId);
    const path = session.worktree!.path!;
    const external = join(fixture.scratch, 'inventory-external');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'manual', external);
    const fork = await post<Session>(`/sessions/${session.id}:fork`, { title: 'forked' });
    expect(fork.data.cwd).toBe(slashPathOf(path));
    expect(fork.data.worktree?.path).toBe(path);
    await post(`/sessions/${fork.data.id}:archive`);

    const listed = await listWorktrees('?refresh=sizes&size_status=1');
    const mine = listed.items.filter((item) => item.repo_root === slashPathOf(root));

    expect(mine.map((item) => [item.path, item.origin])).toEqual(
      [
        [slashPathOf(external), 'external'],
        [slashPathOf(path), 'product'],
      ].toSorted(([a], [b]) => a!.localeCompare(b!)),
    );
    expect(listed.items.some((item) => item.path === slashPathOf(root))).toBe(false);
    const product = mine.find((item) => item.path === slashPathOf(path))!;
    expect(product).toMatchObject({
      name: session.worktree!.branch!.slice('kimi/'.length),
      repo_root: slashPathOf(root),
      workspace_id: workspaceId,
      workspace_name: 'inventory',
      branch: session.worktree!.branch,
    });
    expect(['pending', 'measuring', 'ready']).toContain(product.size_status);
    expect(product.sessions.toSorted((a, b) => a.title.localeCompare(b.title))).toEqual([
      { id: session.id, title: '', archived: false, busy: false },
      { id: fork.data.id, title: 'forked', archived: true, busy: false },
    ]);
    expect(mine.find((item) => item.path === slashPathOf(external))).toMatchObject({
      name: 'inventory-external',
      branch: 'manual',
      workspace_id: workspaceId,
      sessions: [],
    });
    await eventually(async () => {
      const sized = await listWorktrees();
      expect(sized.items.every((item) => item.size_status === 'ready')).toBe(true);
      expect(sized.items.find((item) => item.path === path)?.size_bytes).toBeGreaterThan(0);
      expect(sized.total_size_bytes).toBe(
        sized.items.reduce((total, item) => total + (item.size_bytes ?? 0), 0),
      );
    });
    const cachedBytes = (await listedAt(path))?.size_bytes;
    expect(cachedBytes).toBeGreaterThan(0);
    expect((await listedAt(path))?.size_bytes).toBe(cachedBytes);

    gitOutput(path, 'branch', '-m', 'renamed-by-agent');
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 2_001);
    onTestFinished(() => {
      clock.mockRestore();
    });
    expect((await get<Session>(`/sessions/${session.id}`)).data.worktree?.branch).toBe('renamed-by-agent');
    await expect.poll(async () => (await stored(session.id))?.branch).toBe('renamed-by-agent');
    expect((await listedAt(path))?.branch).toBe('renamed-by-agent');
  });

  it('dedupes git scans per repository and reuses unchanged listings across polls', async () => {
    const { root } = await project('cache-repo');
    const first = join(fixture.scratch, 'cache-one');
    const second = join(fixture.scratch, 'cache-two');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'one', first);
    const secondWorkspace = await post<{ id: string }>('/workspaces', { root: first });
    expect(secondWorkspace.code).toBe(0);
    const plain = join(fixture.scratch, 'plain-folder');
    await mkdir(plain, { recursive: true });
    await post('/workspaces', { root: plain });

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 5_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    const listed = await listWorktrees();
    expect(listed.items.filter((item) => item.repo_root === root).map((item) => item.path)).toEqual([first]);
    expect(repoCalls()).toBe(1);

    await listWorktrees();
    expect(repoCalls()).toBe(1);

    offset = 10_000;
    await listWorktrees();
    expect(repoCalls()).toBe(1);

    offset = 15_000;
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'two', second);
    const afterAdd = await listWorktrees();
    expect(afterAdd.items.filter((item) => item.repo_root === root).map((item) => item.path)).toEqual(
      [first, second].toSorted(),
    );
    expect(repoCalls()).toBe(2);
  });

  it('refreshes a cached listing when an external worktree moves', async () => {
    const { root } = await project('move-repo');
    const before = join(fixture.scratch, 'move-before');
    const after = join(fixture.scratch, 'move-after!');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'move-me', before);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 20_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    expect((await mine()).map((item) => item.path)).toEqual([before]);
    expect(repoCalls()).toBe(1);

    offset = 25_000;
    gitOutput(root, 'worktree', 'move', before, after);

    expect((await mine()).map((item) => item.path)).toEqual([after]);
    expect(repoCalls()).toBe(2);
  });

  it('revalidates a repointed separate-git-dir checkout before serving the short inventory TTL cache', async () => {
    const sourceA = await createRepo('pointer-source-a');
    const sourceB = await createRepo('pointer-source-b');
    const worktreeA = join(fixture.scratch, 'pointer-wt-a');
    const worktreeB = join(fixture.scratch, 'pointer-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'pointer-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'pointer-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'pointer-git-a');
    const gitDirB = join(fixture.scratch, 'pointer-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    const workspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 27_200;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === sourceA).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === sourceA);

    expect((await mine()).map((item) => [item.path, item.branch, item.workspace_id])).toEqual([
      [worktreeA, 'pointer-a', workspace.data.id],
    ]);
    expect(repoCalls()).toBe(1);

    offset = 27_600;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);

    expect((await mine()).map((item) => [item.path, item.branch, item.workspace_id])).toEqual([
      [worktreeB, 'pointer-b', workspace.data.id],
    ]);
    expect(repoCalls()).toBe(2);
  });

  it('revalidates repository stamps before serving the short inventory TTL cache', async () => {
    const settledRepo = await project('ttl-settled-repo');
    const emptyRepo = await project('ttl-empty-repo');
    const existing = join(fixture.scratch, 'ttl-existing');
    const added = join(fixture.scratch, 'ttl-added');
    const addedToEmpty = join(fixture.scratch, 'ttl-added-empty');
    gitOutput(settledRepo.root, 'worktree', 'add', '-q', '-b', 'existing', existing);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 30_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items.filter((item) => item.repo_root === root);

    await listWorktrees();
    await eventually(async () => {
      expect((await listedAt(existing))?.size_status).toBe('ready');
    });
    const settledCalls = callsFor(settledRepo.root);
    const emptyCalls = callsFor(emptyRepo.root);

    offset = 30_500;
    const settled = await listWorktrees();
    expect(mine(settled, settledRepo.root).map((item) => [item.path, item.size_status])).toEqual([
      [existing, 'ready'],
    ]);
    expect(mine(settled, emptyRepo.root)).toEqual([]);
    expect(callsFor(settledRepo.root)).toBe(settledCalls);
    expect(callsFor(emptyRepo.root)).toBe(emptyCalls);

    gitOutput(settledRepo.root, 'worktree', 'add', '-q', '-b', 'added', added);
    gitOutput(emptyRepo.root, 'worktree', 'add', '-q', '-b', 'added-empty', addedToEmpty);
    offset = 31_000;
    const revalidated = await listWorktrees();
    expect(mine(revalidated, settledRepo.root).map((item) => item.path)).toEqual([existing, added].toSorted());
    expect(mine(revalidated, emptyRepo.root).map((item) => item.path)).toEqual([addedToEmpty]);
    expect(revalidated.items.find((item) => item.path === existing)?.size_status).toBe('ready');
    expect(['pending', 'measuring', 'ready']).toContain(
      revalidated.items.find((item) => item.path === added)?.size_status,
    );
    expect(['pending', 'measuring', 'ready']).toContain(
      revalidated.items.find((item) => item.path === addedToEmpty)?.size_status,
    );
    expect(callsFor(settledRepo.root)).toBe(settledCalls + 1);
    expect(callsFor(emptyRepo.root)).toBe(emptyCalls + 1);
  });

  it('revalidates the workspace registry before serving the short inventory TTL cache', async () => {
    const first = await project('registry-first');
    const second = await createRepo('registry-second');
    const firstWorktree = join(fixture.scratch, 'registry-first-wt');
    const secondWorktree = join(fixture.scratch, 'registry-second-wt');
    gitOutput(first.root, 'worktree', 'add', '-q', '-b', 'registry-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'registry-second', secondWorktree);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 35_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items.filter((item) => item.repo_root === root);

    await listWorktrees();
    await eventually(async () => {
      expect((await listedAt(firstWorktree))?.size_status).toBe('ready');
    });
    const firstCalls = callsFor(first.root);
    expect(callsFor(second)).toBe(0);

    offset = 35_500;
    const created = await post<{ id: string }>('/workspaces', { root: second, name: 'registry-second-name' });
    expect(created.code).toBe(0);
    const withSecond = await listWorktrees();
    expect(mine(withSecond, second).map((item) => [item.path, item.workspace_id, item.workspace_name])).toEqual([
      [secondWorktree, created.data.id, 'registry-second-name'],
    ]);
    expect(['pending', 'measuring', 'ready']).toContain(mine(withSecond, second)[0]!.size_status);
    expect(callsFor(first.root)).toBe(firstCalls);
    expect(callsFor(second)).toBe(1);

    offset = 36_000;
    const renamed = await fixture.request<{ name: string }>('PATCH', `/workspaces/${first.workspaceId}`, {
      name: 'registry-renamed',
    });
    expect(renamed.code).toBe(0);
    const afterRename = await listWorktrees();
    expect(mine(afterRename, first.root).map((item) => [item.path, item.workspace_name, item.size_status])).toEqual([
      [firstWorktree, 'registry-renamed', 'ready'],
    ]);
    expect(callsFor(first.root)).toBe(firstCalls);

    offset = 36_500;
    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${created.data.id}`);
    expect(deleted.code).toBe(0);
    expect(mine(await listWorktrees(), second)).toEqual([]);
    expect(callsFor(second)).toBe(1);
  });

  it('does not share or cache an in-flight scan captured before a workspace primary swap', async () => {
    const first = await createRepo('primary-flight-first');
    const second = await createRepo('primary-flight-second');
    const firstWorktree = join(fixture.scratch, 'primary-flight-first-wt');
    const secondWorktree = join(fixture.scratch, 'primary-flight-second-wt');
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'primary-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'primary-second', secondWorktree);
    const workspace = await post<{ id: string }>('/workspaces', {
      root: first,
      name: 'primary-flight',
      additional_dirs: [second],
    });
    expect(workspace.code).toBe(0);

    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 37_000);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items.filter((item) => item.repo_root === root).map((item) => item.path);

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      expect((await listedAt(firstWorktree))?.size_status).toBe('ready');
    });

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const firstCaptured = withResolvers();
    const releaseFirst = withResolvers();
    let holdFirst = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdFirst && cwd === first) {
        holdFirst = false;
        firstCaptured.resolve();
        await releaseFirst.promise;
      }
      return listing;
    });
    onTestFinished(() => {
      releaseFirst.resolve();
      listSpy.mockRestore();
    });

    gitOutput(first, 'branch', 'stamp-bump');
    const staleList = listWorktrees();
    staleList.catch(() => undefined);
    await firstCaptured.promise;

    const promoted = await post<{ root: string }>(`/workspaces/${workspace.data.id}/primary`, { path: second });
    expect(promoted.code).toBe(0);
    const afterSwap = await listWorktrees();
    expect(mine(afterSwap, second)).toEqual([secondWorktree]);
    expect(mine(afterSwap, first)).toEqual([]);

    releaseFirst.resolve();
    expect(mine(await staleList, first)).toEqual([firstWorktree]);
    const settled = await listWorktrees();
    expect(mine(settled, second)).toEqual([secondWorktree]);
    expect(mine(settled, first)).toEqual([]);
  });

  it('revalidates Git stamps before sharing an in-flight scan with a concurrent ordinary read', async () => {
    const firstRepo = await createRepo('git-flight-first-repo');
    const secondRepo = await createRepo('git-flight-second-repo');
    const firstWorktree = join(fixture.scratch, 'git-flight-first-wt');
    const addedWorktree = join(fixture.scratch, 'git-flight-added-wt');
    const secondWorktree = join(fixture.scratch, 'git-flight-second-wt');
    gitOutput(firstRepo, 'worktree', 'add', '-q', '-b', 'git-flight-first', firstWorktree);
    gitOutput(secondRepo, 'worktree', 'add', '-q', '-b', 'git-flight-second', secondWorktree);
    const firstWorkspace = await post<{ id: string }>('/workspaces', { root: firstRepo, name: 'git-flight-first' });
    const secondWorkspace = await post<{ id: string }>('/workspaces', { root: secondRepo, name: 'git-flight-second' });
    expect(firstWorkspace.code).toBe(0);
    expect(secondWorkspace.code).toBe(0);

    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 38_000);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items
        .filter((item) => item.repo_root === root)
        .map((item) => item.path)
        .toSorted();

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      expect((await listedAt(firstWorktree))?.size_status).toBe('ready');
      expect((await listedAt(secondWorktree))?.size_status).toBe('ready');
    });

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      projectRoots(filter?: unknown): Promise<ReadonlyMap<string, unknown>>;
    };
    const originalProjectRoots = inventoryProto.projectRoots;
    const firstMarkersStarted = withResolvers();
    const releaseFirstMarkers = withResolvers();
    const secondHeld = withResolvers();
    const releaseSecond = withResolvers();
    const concurrentFlightCheck = withResolvers();
    let holdFirstMarkers = true;
    let firstListed = false;
    let holdSecond = true;
    let concurrentRootsCalls = 0;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (cwd === firstRepo) firstListed = true;
      if (holdSecond && cwd === secondRepo) {
        holdSecond = false;
        secondHeld.resolve();
        await releaseSecond.promise;
      }
      return listing;
    });
    const firstDotGit = resolve(firstWorktree, '.git');
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (firstListed && holdFirstMarkers && resolve(path) === firstDotGit) {
        holdFirstMarkers = false;
        firstMarkersStarted.resolve();
        await releaseFirstMarkers.promise;
      }
      return originalLstat(path);
    });
    const rootsSpy = vi.spyOn(inventoryProto, 'projectRoots').mockImplementation(async function (
      this: WorktreeInventory,
      filter,
    ) {
      const roots = await originalProjectRoots.call(this, filter);
      if (concurrentRootsCalls > 0) {
        concurrentRootsCalls += 1;
        if (concurrentRootsCalls === 3) concurrentFlightCheck.resolve();
      }
      return roots;
    });
    onTestFinished(() => {
      releaseFirstMarkers.resolve();
      releaseSecond.resolve();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      rootsSpy.mockRestore();
    });

    gitOutput(firstRepo, 'branch', 'git-flight-stamp-bump');
    gitOutput(secondRepo, 'branch', 'git-flight-stamp-bump');
    const staleList = listWorktrees();
    staleList.catch(() => undefined);
    await secondHeld.promise;
    await firstMarkersStarted.promise;

    gitOutput(firstRepo, 'worktree', 'add', '-q', '-b', 'git-flight-added', addedWorktree);
    concurrentRootsCalls = 1;
    const afterAdd = listWorktrees();
    afterAdd.catch(() => undefined);
    await concurrentFlightCheck.promise;
    releaseFirstMarkers.resolve();
    releaseSecond.resolve();

    expect(mine(await staleList, firstRepo)).toEqual([firstWorktree, addedWorktree].toSorted());
    expect(mine(await afterAdd, firstRepo)).toEqual([firstWorktree, addedWorktree].toSorted());
    expect(mine(await listWorktrees(), firstRepo)).toEqual([firstWorktree, addedWorktree].toSorted());
  });

  it('shares an in-flight scan across concurrent ordinary reads when Git state is unchanged', async () => {
    const { root } = await project('git-flight-shared');
    const existing = join(fixture.scratch, 'git-flight-shared-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'git-flight-shared', existing);

    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 39_000);
    onTestFinished(() => {
      clock.mockRestore();
    });

    await listWorktrees('?refresh=sizes&size_status=1');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      projectRoots(filter?: unknown): Promise<ReadonlyMap<string, unknown>>;
    };
    const originalProjectRoots = inventoryProto.projectRoots;
    const captured = withResolvers();
    const release = withResolvers();
    const concurrentFlightCheck = withResolvers();
    let holdNext = true;
    let concurrentRootsCalls = 0;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdNext && cwd === root) {
        holdNext = false;
        captured.resolve();
        await release.promise;
      }
      return listing;
    });
    const rootsSpy = vi.spyOn(inventoryProto, 'projectRoots').mockImplementation(async function (
      this: WorktreeInventory,
      filter,
    ) {
      const roots = await originalProjectRoots.call(this, filter);
      if (concurrentRootsCalls > 0) {
        concurrentRootsCalls += 1;
        if (concurrentRootsCalls === 3) concurrentFlightCheck.resolve();
      }
      return roots;
    });
    onTestFinished(() => {
      release.resolve();
      listSpy.mockRestore();
      rootsSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }) =>
      page.items.filter((item) => item.repo_root === root).map((item) => item.path);

    gitOutput(root, 'branch', 'git-flight-shared-bump');
    const first = listWorktrees();
    await captured.promise;
    concurrentRootsCalls = 1;
    const second = listWorktrees();
    await concurrentFlightCheck.promise;
    release.resolve();

    expect(mine(await first)).toEqual([existing]);
    expect(mine(await second)).toEqual([existing]);
    expect(repoCalls()).toBe(1);
  });

  it('rechecks cache currency when invalidated during asynchronous TTL validation', async () => {
    const { root, workspaceId } = await project('ttl-invalidate');
    const external = join(fixture.scratch, 'ttl-invalidate-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-invalidate', external);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const realNow = Date.now.bind(Date);
    let offset = 40_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const listScoped = () =>
      worktrees.inventory.list(false, { visibleWorkspaceIds: new Set([workspaceId]) }, true);
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);

    await listScoped();
    await eventually(async () => {
      expect((await listScoped()).items.find((item) => item.path === external)?.size_status).toBe('ready');
    });
    const initialCalls = repoCalls();

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      snapshotDependenciesChanged(snapshot: unknown): Promise<boolean>;
    };
    const originalCheck = inventoryProto.snapshotDependenciesChanged;
    const validationStarted = withResolvers();
    const invalidated = withResolvers();
    const releaseValidation = withResolvers();
    const checkSpy = vi.spyOn(inventoryProto, 'snapshotDependenciesChanged').mockImplementation(async function (
      this: WorktreeInventory,
      snapshot,
    ) {
      const check = originalCheck.call(this, snapshot);
      await validationStarted.promise;
      this.invalidate();
      invalidated.resolve();
      return check;
    });
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalReaddir = hostFs.readdir.bind(hostFs);
    let holdNext = true;
    const worktreesControlDir = resolve(root, '.git', 'worktrees');
    const readdirSpy = vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      if (holdNext && resolve(path) === worktreesControlDir) {
        holdNext = false;
        validationStarted.resolve();
        await releaseValidation.promise;
      }
      return originalReaddir(path);
    });
    onTestFinished(async () => {
      releaseValidation.resolve();
      checkSpy.mockRestore();
      readdirSpy.mockRestore();
      await worktrees.close();
    });

    offset = 40_500;
    const pending = listScoped();
    pending.catch(() => undefined);
    await invalidated.promise;
    expect(checkSpy).toHaveBeenCalledOnce();
    releaseValidation.resolve();

    const listed = await pending;
    expect(mine(listed).map((item) => [item.path, item.size_status])).toEqual([[external, 'ready']]);
    expect(repoCalls()).toBe(initialCalls + 1);
  });

  it('invalidates cached session snapshots within the TTL when sessions change', async () => {
    const { root, workspaceId } = await project('session-ttl-invalidate');
    const session = await settledWorktree(workspaceId);
    const path = session.worktree!.path!;

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 45_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    await listWorktrees();
    await eventually(async () => {
      expect((await listedAt(path))?.size_status).toBe('ready');
    });
    const cachedBytes = (await listedAt(path))?.size_bytes;
    const initialCalls = repoCalls();
    expect((await listedAt(path))?.sessions.map((ref) => ref.id)).toEqual([session.id]);

    offset = 45_500;
    const forked = await post<Session>(`/sessions/${session.id}:fork`, { title: 'forked-in-ttl' });
    const afterFork = await listedAt(path);
    expect(afterFork?.sessions).toHaveLength(2);
    expect(afterFork?.sessions.find((ref) => ref.id === forked.data.id)).toMatchObject({
      title: 'forked-in-ttl',
      archived: false,
    });
    expect(afterFork?.sessions.some((ref) => ref.id === session.id)).toBe(true);
    expect(afterFork?.size_bytes).toBe(cachedBytes);
    expect(afterFork?.size_status).toBe('ready');
    expect(repoCalls()).toBe(initialCalls);

    offset = 45_800;
    await post(`/sessions/${forked.data.id}:archive`);
    expect((await listedAt(path))?.sessions.find((ref) => ref.id === forked.data.id)?.archived).toBe(true);
    expect(repoCalls()).toBe(initialCalls);

    offset = 46_100;
    const renamed = await post<{ session: Session }>(`/sessions/${session.id}/profile`, {
      title: 'renamed-in-ttl',
    });
    expect(renamed.code).toBe(0);
    expect((await listedAt(path))?.sessions.find((ref) => ref.id === session.id)?.title).toBe('renamed-in-ttl');
    expect(repoCalls()).toBe(initialCalls);

    offset = 46_400;
    const deleted = await deleteSession(forked.data.id);
    expect(deleted.data.deleted).toBe(true);
    expect((await listedAt(path))?.sessions.map((ref) => ref.id)).toEqual([session.id]);
    expect(repoCalls()).toBe(initialCalls);
  });

  it('revalidates a cached listing when a previously missing external worktree is restored', async () => {
    const { root } = await project('restore-repo');
    const external = join(fixture.scratch, 'restore-external');
    const parked = join(fixture.scratch, 'restore-parked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'restore-me', external);
    await rename(external, parked);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 80_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    const initial = await listWorktrees('?refresh=sizes&size_status=1');
    expect(initial.items.filter((item) => item.repo_root === root)).toEqual([]);
    expect(repoCalls()).toBe(1);

    offset = 85_000;
    expect(await mine()).toEqual([]);
    expect(repoCalls()).toBe(1);

    await mkdir(external);
    offset = 87_000;
    expect(await mine()).toEqual([]);
    expect(repoCalls()).toBe(1);
    await rm(external, { recursive: true, force: true });

    await rename(parked, external);
    offset = 90_000;
    expect((await mine()).map((item) => [item.path, item.branch])).toEqual([[external, 'restore-me']]);
    expect(repoCalls()).toBe(2);

    offset = 95_000;
    expect((await mine()).map((item) => item.path)).toEqual([external]);
    expect(repoCalls()).toBe(2);
  });

  it('retries caching when an external worktree is restored between listing and marker stamping', async () => {
    const { root } = await project('restore-race-repo');
    const external = join(fixture.scratch, 'restore-race-external');
    const parked = join(fixture.scratch, 'restore-race-parked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'restore-race-me', external);
    await rename(external, parked);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const listingCaptured = withResolvers();
    const releaseScan = withResolvers();
    let holdNext = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdNext && cwd === root) {
        holdNext = false;
        listingCaptured.resolve();
        await releaseScan.promise;
      }
      return listing;
    });
    const realNow = Date.now.bind(Date);
    let offset = 97_500;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      releaseScan.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    const firstList = listWorktrees();
    await listingCaptured.promise;
    await rename(parked, external);
    releaseScan.resolve();

    expect((await firstList).items.filter((item) => item.repo_root === root).map((item) => item.path)).toEqual([
      external,
    ]);
    expect(repoCalls()).toBe(2);

    offset = 98_000;
    const forced = await listWorktrees('?refresh=sizes&size_status=1');
    expect(
      forced.items.filter((item) => item.repo_root === root).map((item) => [item.path, item.branch]),
    ).toEqual([[external, 'restore-race-me']]);
    expect(repoCalls()).toBe(2);
  });

  it('revalidates a cached listing when a present external worktree loses its .git marker', async () => {
    const { root } = await project('prunable-repo');
    const external = join(fixture.scratch, 'prunable-external');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'prunable-me', external);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 100_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    expect((await mine()).map((item) => item.path)).toEqual([external]);
    expect(repoCalls()).toBe(1);

    offset = 105_000;
    expect((await mine()).map((item) => item.path)).toEqual([external]);
    expect(repoCalls()).toBe(1);

    await rm(join(external, '.git'));
    offset = 110_000;
    expect(await mine()).toEqual([]);
    expect(repoCalls()).toBe(2);

    offset = 115_000;
    expect(await mine()).toEqual([]);
    expect(repoCalls()).toBe(2);

    const forced = await listWorktrees('?refresh=sizes&size_status=1');
    expect(forced.items.filter((item) => item.repo_root === root)).toEqual([]);
    expect(repoCalls()).toBe(2);
  });

  it('rescans known worktrees for forced reads that meet an older in-flight scan', async () => {
    const { root } = await project('scan-race');
    const existing = join(fixture.scratch, 'scan-existing');
    const added = join(fixture.scratch, 'scan-added');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'existing', existing);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const listingCaptured = withResolvers();
    const releaseScan = withResolvers();
    let holdNext = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdNext && cwd === root) {
        holdNext = false;
        listingCaptured.resolve();
        await releaseScan.promise;
      }
      return listing;
    });
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      known(force?: boolean): Promise<readonly unknown[]>;
    };
    const originalKnown = inventoryProto.known;
    const forcedEntered = withResolvers();
    const knownSpy = vi.spyOn(inventoryProto, 'known').mockImplementation(function (
      this: WorktreeInventory,
      force = false,
    ) {
      if (force) forcedEntered.resolve();
      return originalKnown.call(this, force);
    });
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 120_000);
    onTestFinished(() => {
      releaseScan.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
      knownSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    const normalList = listWorktrees();
    await listingCaptured.promise;
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'added', added);
    const forcedList = listWorktrees('?refresh=sizes&size_status=1');
    await forcedEntered.promise;
    releaseScan.resolve();

    expect(
      (await normalList).items
        .filter((item) => item.repo_root === root)
        .map((item) => item.path)
        .toSorted(),
    ).toEqual([existing, added].toSorted());
    const forcedPaths = (await forcedList).items.filter((item) => item.repo_root === root).map((item) => item.path);
    expect(forcedPaths).toEqual([existing, added].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('does not reuse or cache an in-flight scan that was invalidated mid-flight', async () => {
    const { root, workspaceId } = await project('invalidate-race');
    const existing = join(fixture.scratch, 'invalidate-existing');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'existing', existing);

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      expect((await listedAt(existing))?.size_status).toBe('ready');
    });

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const listingCaptured = withResolvers();
    const releaseScan = withResolvers();
    let holdNext = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdNext && cwd === root) {
        holdNext = false;
        listingCaptured.resolve();
        await releaseScan.promise;
      }
      return listing;
    });
    const invalidated = withResolvers();
    const originalInvalidate = WorktreeInventory.prototype.invalidate;
    const invalidateSpy = vi.spyOn(WorktreeInventory.prototype, 'invalidate').mockImplementation(function (
      this: WorktreeInventory,
    ) {
      originalInvalidate.call(this);
      invalidated.resolve();
    });
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 150_000);
    onTestFinished(() => {
      releaseScan.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
      invalidateSpy.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }) =>
      page.items
        .filter((item) => item.repo_root === root)
        .map((item) => item.path)
        .toSorted();

    gitOutput(root, 'branch', 'stamp-bump');
    const staleList = listWorktrees();
    await listingCaptured.promise;
    const created = await settledWorktree(workspaceId);
    const added = created.worktree!.path!;
    await invalidated.promise;

    const duringList = await listWorktrees();
    expect(mine(duringList)).toEqual([existing, added].toSorted());

    releaseScan.resolve();
    const stale = await staleList;
    expect(mine(stale)).toEqual([existing, added].toSorted());
    expect(stale.items.find((item) => item.path === existing)?.size_status).toBe('ready');
    expect(mine(await listWorktrees())).toEqual([existing, added].toSorted());
  });

  it.skipIf(process.platform === 'win32')(
    'revalidates a cached listing when a managed worktree root becomes a symlink',
    async () => {
      const { root, workspaceId } = await project('symlink-root');
      const session = await settledWorktree(workspaceId);
      const managed = session.worktree!.path!;
      const parked = join(fixture.scratch, 'symlink-parked');

      const service = fixture.server.core.accessor.get(IWorktreeService);
      const listSpy = vi.spyOn(service, 'list');
      const realNow = Date.now.bind(Date);
      let offset = 180_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        clock.mockRestore();
        listSpy.mockRestore();
      });
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
      const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

      expect((await mine()).map((item) => item.path)).toEqual([managed]);
      expect(repoCalls()).toBe(1);

      offset = 185_000;
      expect((await mine()).map((item) => item.path)).toEqual([managed]);
      expect(repoCalls()).toBe(1);

      await rename(managed, parked);
      await symlink(parked, managed, 'dir');
      offset = 190_000;
      expect(await mine()).toEqual([]);
      expect(repoCalls()).toBe(2);

      offset = 195_000;
      const forced = await listWorktrees('?refresh=sizes&size_status=1');
      expect(forced.items.filter((item) => item.repo_root === root)).toEqual([]);
      expect(repoCalls()).toBe(2);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'revalidates a cached listing when an omitted symlinked managed worktree is restored',
    async () => {
      const { root, workspaceId } = await project('symlink-restore-root');
      const session = await settledWorktree(workspaceId);
      const managed = session.worktree!.path!;
      const parked = join(fixture.scratch, 'symlink-restore-parked');
      await rename(managed, parked);
      await symlink(parked, managed, 'dir');

      const service = fixture.server.core.accessor.get(IWorktreeService);
      const listSpy = vi.spyOn(service, 'list');
      const realNow = Date.now.bind(Date);
      let offset = 200_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        clock.mockRestore();
        listSpy.mockRestore();
      });
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
      const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

      expect(await mine()).toEqual([]);
      expect(repoCalls()).toBe(1);

      offset = 205_000;
      expect(await mine()).toEqual([]);
      expect(repoCalls()).toBe(1);

      await rm(managed);
      await rename(parked, managed);
      offset = 210_000;
      expect((await mine()).map((item) => item.path)).toEqual([managed]);
      expect(repoCalls()).toBe(2);

      offset = 215_000;
      expect((await mine()).map((item) => item.path)).toEqual([managed]);
      expect(repoCalls()).toBe(2);

      offset = 220_000;
      const forced = await listWorktrees('?refresh=sizes&size_status=1');
      expect(forced.items.filter((item) => item.repo_root === root).map((item) => item.path)).toEqual([managed]);
      expect(repoCalls()).toBe(2);
    },
  );

  it('revalidates unresolved project roots before serving the short inventory TTL cache', async () => {
    const plainRoot = join(fixture.scratch, 'unresolved-plain-root');
    const offlineRoot = join(fixture.scratch, 'unresolved-offline-root');
    const plainSeed = await createRepo('unresolved-plain-seed');
    const offlineSeed = await createRepo('unresolved-offline-seed');
    const plainWorktree = join(fixture.scratch, 'unresolved-plain-wt');
    const offlineWorktree = join(fixture.scratch, 'unresolved-offline-wt');
    await mkdir(plainRoot);
    await mkdir(offlineRoot);
    const plainWorkspace = await post<{ id: string }>('/workspaces', { root: plainRoot });
    const offlineWorkspace = await post<{ id: string }>('/workspaces', { root: offlineRoot });
    expect(plainWorkspace.code).toBe(0);
    expect(offlineWorkspace.code).toBe(0);
    await rm(offlineRoot, { recursive: true, force: true });

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 225_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }) =>
      page.items.filter((item) => item.repo_root === plainRoot || item.repo_root === offlineRoot);

    expect(mine(await listWorktrees())).toEqual([]);

    offset = 225_500;
    await writeFile(join(plainRoot, 'draft.txt'), 'still not a repo\n');
    expect(mine(await listWorktrees())).toEqual([]);
    expect(callsFor(plainRoot)).toBe(0);
    expect(callsFor(offlineRoot)).toBe(0);
    await rm(join(plainRoot, 'draft.txt'));

    gitOutput(fixture.scratch, 'clone', '-q', plainSeed, plainRoot);
    gitOutput(plainRoot, 'worktree', 'add', '-q', '-b', 'plain-wt', plainWorktree);
    gitOutput(fixture.scratch, 'clone', '-q', offlineSeed, offlineRoot);
    gitOutput(offlineRoot, 'worktree', 'add', '-q', '-b', 'offline-wt', offlineWorktree);

    offset = 226_000;
    const restored = mine(await listWorktrees());
    expect(restored.map((item) => [item.path, item.repo_root, item.workspace_id])).toEqual(
      [
        [offlineWorktree, offlineRoot, offlineWorkspace.data.id],
        [plainWorktree, plainRoot, plainWorkspace.data.id],
      ].toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    );
    expect(callsFor(plainRoot)).toBe(1);
    expect(callsFor(offlineRoot)).toBe(1);

    offset = 226_500;
    expect(mine(await listWorktrees())).toHaveLength(2);
    expect(callsFor(plainRoot)).toBe(1);
    expect(callsFor(offlineRoot)).toBe(1);
  });

  it('revalidates an unresolved linked checkout when its gitdir target returns within the TTL', async () => {
    const remoteMain = await createRepo('offline-gitdir-main');
    const remoteParked = join(fixture.scratch, 'offline-gitdir-main-parked');
    const linkedRoot = join(fixture.scratch, 'offline-gitdir-linked');
    const sibling = join(fixture.scratch, 'offline-gitdir-sibling');
    gitOutput(remoteMain, 'worktree', 'add', '-q', '-b', 'offline-linked', linkedRoot);
    gitOutput(remoteMain, 'worktree', 'add', '-q', '-b', 'offline-sibling', sibling);
    const workspace = await post<{ id: string }>('/workspaces', { root: linkedRoot });
    expect(workspace.code).toBe(0);
    await rename(remoteMain, remoteParked);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 230_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === linkedRoot).length;
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === remoteMain);

    expect(mine(await listWorktrees())).toEqual([]);

    offset = 230_500;
    expect(mine(await listWorktrees())).toEqual([]);
    expect(calls()).toBe(0);

    await rename(remoteParked, remoteMain);
    offset = 231_000;
    const restored = mine(await listWorktrees());
    expect(restored.map((item) => [item.path, item.branch])).toEqual(
      [
        [linkedRoot, 'offline-linked'],
        [sibling, 'offline-sibling'],
      ].toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    );
    expect(calls()).toBe(1);

    offset = 231_500;
    expect(mine(await listWorktrees())).toHaveLength(2);
    expect(calls()).toBe(1);
  });

  it('revalidates a subdirectory workspace that gains its own checkout within the TTL', async () => {
    const parent = await createRepo('nested-parent-repo');
    const parentWorktree = join(fixture.scratch, 'nested-parent-wt');
    gitOutput(parent, 'worktree', 'add', '-q', '-b', 'parent-wt', parentWorktree);
    const nested = join(parent, 'packages', 'nested');
    await mkdir(nested, { recursive: true });
    const workspace = await post<{ id: string }>('/workspaces', { root: nested });
    expect(workspace.code).toBe(0);

    const independent = await createRepo('nested-independent-repo');
    const sibling = join(fixture.scratch, 'nested-independent-sibling');
    gitOutput(independent, 'worktree', 'add', '-q', '-b', 'independent-sibling', sibling);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 260_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () =>
      (await listWorktrees()).items.filter(
        (item) =>
          item.workspace_id === workspace.data.id || item.repo_root === parent || item.repo_root === independent,
      );

    expect((await mine()).map((item) => [item.path, item.repo_root, item.workspace_id])).toEqual([
      [parentWorktree, parent, workspace.data.id],
    ]);
    await eventually(async () => {
      expect((await listedAt(parentWorktree))?.size_status).toBe('ready');
    });
    const parentCalls = callsFor(parent);

    offset = 260_500;
    expect((await mine()).map((item) => [item.path, item.size_status])).toEqual([[parentWorktree, 'ready']]);
    expect(callsFor(parent)).toBe(parentCalls);

    gitOutput(independent, 'worktree', 'add', '-q', '-b', 'nested-checkout', nested);

    offset = 261_000;
    const promoted = await mine();
    expect(promoted.map((item) => [item.path, item.repo_root, item.workspace_id])).toEqual(
      [
        [nested, independent, workspace.data.id],
        [sibling, independent, workspace.data.id],
      ].toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    );
    expect(callsFor(nested)).toBe(1);

    offset = 261_500;
    expect((await mine()).map((item) => item.path)).toEqual([nested, sibling].toSorted());
    expect(callsFor(nested)).toBe(1);
  });

  it('revalidates a resolved repository within the TTL after its listing scan transiently fails', async () => {
    const root = await createRepo('transient-list-root');
    const worktree = join(fixture.scratch, 'transient-list-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'transient-list-wt', worktree);
    const workspace = await post<{ id: string }>('/workspaces', { root });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let failList = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd === root && failList) throw new Error('transient mount outage');
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 240_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);

    expect(mine(await listWorktrees())).toEqual([]);
    expect(calls()).toBe(1);

    offset = 240_500;
    failList = false;
    const recovered = mine(await listWorktrees());
    expect(recovered.map((item) => [item.path, item.workspace_id])).toEqual([[worktree, workspace.data.id]]);
    expect(calls()).toBe(2);

    offset = 241_000;
    expect(mine(await listWorktrees())).toHaveLength(1);
    expect(calls()).toBe(2);
  });

  it('lists worktrees of an independent bare repository from its registered linked checkout', async () => {
    const source = await createRepo('bare-source');
    const bare = join(fixture.scratch, 'bare-source.git');
    gitOutput(fixture.scratch, 'clone', '-q', '--bare', source, bare);
    const linked = join(fixture.scratch, 'bare-linked');
    const sibling = join(fixture.scratch, 'bare-sibling');
    gitOutput(bare, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
    gitOutput(bare, 'worktree', 'add', '-q', '-b', 'sibling', sibling, 'HEAD');
    const workspace = await post<{ id: string }>('/workspaces', { root: linked });
    expect(workspace.code).toBe(0);

    const listed = await listWorktrees('?refresh=sizes&size_status=1');
    const mine = listed.items.filter((item) => item.repo_root === bare);
    expect(mine.map((item) => [item.path, item.origin, item.branch])).toEqual(
      [
        [linked, 'external', undefined],
        [sibling, 'external', 'sibling'],
      ].toSorted(([a], [b]) => String(a).localeCompare(String(b))),
    );
  });

  it('caps concurrent size measurements and refreshes without blocking on du', async () => {
    const { root } = await project('size-cap');
    const count = WORKTREE_SIZE_CONCURRENCY + 3;
    const expectedPaths = new Set<string>();
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-${i}`);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-${i}`, path);
    }
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000);
    const realSpawn = HostProcessService.prototype.spawn;
    const firstWaveStarted = withResolvers();
    const waiters: (() => void)[] = [];
    const duCwds: string[] = [];
    let holdOpen = true;
    let active = 0;
    let peak = 0;
    let duCalls = 0;
    const releaseAll = (): void => {
      holdOpen = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du') return realSpawn.call(this, command, args, options);
      duCalls += 1;
      if (options?.cwd !== undefined) duCwds.push(options.cwd);
      active += 1;
      peak = Math.max(peak, active);
      if (active === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      const child = await realSpawn.call(this, command, args, options);
      if (holdOpen) await new Promise<void>((resolve) => waiters.push(resolve));
      active -= 1;
      return child;
    });
    onTestFinished(() => {
      releaseAll();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    const listed = await listWorktrees();
    expect(mine(listed)).toHaveLength(count);
    expect(mine(listed).filter((item) => item.size_status === 'measuring')).toHaveLength(WORKTREE_SIZE_CONCURRENCY);
    expect(mine(listed).filter((item) => item.size_status === 'pending')).toHaveLength(
      count - WORKTREE_SIZE_CONCURRENCY,
    );
    expect(listed.total_size_bytes).toBeUndefined();

    await firstWaveStarted.promise;
    const refreshed = await listWorktrees('?refresh=sizes&size_status=1');
    expect(duCalls).toBe(WORKTREE_SIZE_CONCURRENCY);
    expect(
      mine(refreshed).every((item) => item.size_status === 'pending' || item.size_status === 'measuring'),
    ).toBe(true);

    releaseAll();
    await eventually(async () => {
      const done = await listWorktrees();
      expect(done.items.every((item) => item.size_status === 'ready' && (item.size_bytes ?? 0) > 0)).toBe(true);
      expect(done.total_size_bytes).toBe(done.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0));
    });
    expect(peak).toBe(WORKTREE_SIZE_CONCURRENCY);
    expect(duCwds.filter((cwd) => expectedPaths.has(cwd))).toHaveLength(count);
  });

  it('drops queued and in-flight size jobs when a worktree is removed before its path is reused', async () => {
    const { root } = await project('size-remove-race');
    const count = WORKTREE_SIZE_CONCURRENCY + 2;
    const expectedPaths = new Set<string>();
    const paths: string[] = [];
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-remove-${i}`);
      paths.push(path);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-remove-${i}`, path);
    }
    const realNow = Date.now.bind(Date);
    let offset = 250_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const firstWaveStarted = withResolvers();
    const waiters: (() => void)[] = [];
    const startedCwds: string[] = [];
    let holdOpen = true;
    let releasedDuCalls = 0;
    const releaseAll = (): void => {
      holdOpen = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !expectedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      if (!holdOpen) {
        releasedDuCalls += 1;
        return realSpawn.call(this, command, args, options);
      }
      startedCwds.push(options.cwd);
      if (startedCwds.length === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      await new Promise<void>((resolve) => waiters.push(resolve));
      return realSpawn.call(this, command, args, options);
    });
    onTestFinished(() => {
      releaseAll();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    await listWorktrees();
    await firstWaveStarted.promise;
    const inFlightPath = startedCwds[0]!;
    const queuedPath = paths.find((path) => !startedCwds.includes(path))!;
    expect((await listedAt(queuedPath))?.size_status).toBe('pending');

    for (const path of [inFlightPath, queuedPath]) {
      const removed = await post<{ removed: boolean; branch_deleted: boolean }>('/worktrees:remove', {
        path,
        delete_branch: true,
      });
      expect(removed.code).toBe(0);
      expect(removed.data).toEqual({ removed: true, branch_deleted: true });
      expect(await listedAt(path)).toBeUndefined();
    }

    releaseAll();
    offset = 253_000;
    await eventually(async () => {
      const settled = await listWorktrees();
      expect(settled.items.every((item) => item.size_status === 'ready')).toBe(true);
    });
    const settledCalls = releasedDuCalls;

    for (const [index, path] of [inFlightPath, queuedPath].entries()) {
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-remove-recreated-${index}`, path);
      await writeFile(join(path, 'payload.bin'), 'x'.repeat(8192));
    }
    offset = 256_000;
    await eventually(async () => {
      for (const path of [inFlightPath, queuedPath]) {
        const recreated = await listedAt(path);
        expect(recreated?.size_status).toBe('ready');
        expect(recreated?.size_bytes).toBeGreaterThanOrEqual(8192);
      }
    });
    expect(releasedDuCalls).toBe(settledCalls + 2);
  });

  it('keeps aborted size jobs visible to shutdown until their child processes settle', async () => {
    const { root } = await project('size-abort-close');
    const path = join(fixture.scratch, 'size-abort-close-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'size-abort-close', path);
    const service = new SessionWorktreeService(fixture.server.core);
    const duStarted = withResolvers();
    const killCalled = withResolvers();
    const streamsClosed = withResolvers();
    const releaseExit = withResolvers();
    const realSpawn = HostProcessService.prototype.spawn;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd !== path) return realSpawn.call(this, command, args, options);
      const proc = await realSpawn.call(
        this,
        process.execPath,
        ['-e', 'setTimeout(() => process.exit(0), 30_000)'],
        options,
      );
      const realWait = proc.wait.bind(proc);
      const realKill = proc.kill.bind(proc);
      proc.wait = async () => {
        await releaseExit.promise;
        return realWait();
      };
      proc.kill = (signal) => {
        killCalled.resolve();
        return realKill(signal);
      };
      void Promise.all([
        new Promise<void>((resolve) => proc.stdout.once('close', resolve)),
        new Promise<void>((resolve) => proc.stderr.once('close', resolve)),
      ]).then(() => streamsClosed.resolve());
      duStarted.resolve();
      return proc;
    });
    onTestFinished(() => {
      releaseExit.resolve();
      spawnSpy.mockRestore();
    });

    await service.inventory.list(false);
    await duStarted.promise;
    expect(await service.inventory.remove(path, false)).toEqual({ removed: true, branch_deleted: false });

    let closed = false;
    const closing = service.close().then(() => {
      closed = true;
    });
    await killCalled.promise;
    await streamsClosed.promise;
    expect(closed).toBe(false);

    releaseExit.resolve();
    await closing;
    expect(closed).toBe(true);
  });

  it('keeps failed size measurements settled until an explicit refresh', async () => {
    const { root } = await project('size-failed');
    const path = join(fixture.scratch, 'size-failed-one');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'failed-one', path);
    const realSpawn = HostProcessService.prototype.spawn;
    let failDu = true;
    let targetDuCalls = 0;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd !== path) return realSpawn.call(this, command, args, options);
      targetDuCalls += 1;
      if (!failDu) return realSpawn.call(this, command, args, options);
      return realSpawn.call(
        this,
        process.execPath,
        ['-e', 'process.stderr.write("du: permission denied"); process.exit(1)'],
        options,
      );
    });
    onTestFinished(() => {
      spawnSpy.mockRestore();
    });

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      expect((await listedAt(path))?.size_status).toBe('failed');
    });
    const settledCalls = targetDuCalls;
    expect(settledCalls).toBe(1);

    await listWorktrees();
    await listWorktrees();
    expect(targetDuCalls).toBe(settledCalls);
    expect(await listedAt(path)).toMatchObject({ size_status: 'failed' });
    expect(targetDuCalls).toBe(settledCalls);

    failDu = false;
    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      const item = await listedAt(path);
      expect(item?.size_status).toBe('ready');
      expect(item?.size_bytes).toBeGreaterThan(0);
    });
    expect(targetDuCalls).toBe(settledCalls + 1);
  });

  it.skipIf(process.platform === 'win32')('falls back to walking when du cannot be spawned', async () => {
    const { root } = await project('size-no-du');
    const path = join(fixture.scratch, 'size-no-du-one');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'no-du-one', path);
    await writeFile(join(path, 'payload.bin'), 'x'.repeat(4096));
    const realSpawn = HostProcessService.prototype.spawn;
    let targetDuCalls = 0;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du') return realSpawn.call(this, command, args, options);
      if (options?.cwd === path) targetDuCalls += 1;
      const error = new Error('spawn du ENOENT') as NodeJS.ErrnoException;
      error.code = 'ENOENT';
      throw error;
    });
    onTestFinished(() => {
      spawnSpy.mockRestore();
    });

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      const item = await listedAt(path);
      expect(item?.size_status).toBe('ready');
      expect(item?.size_bytes).toBeGreaterThanOrEqual(4096);
    });
    expect(targetDuCalls).toBe(1);
  });

  it('marks walked sizes failed on unreadable entries while tolerating entries removed mid-walk', async () => {
    const { root } = await project('size-walk-error');
    const path = join(fixture.scratch, 'size-walk-error-one');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'walk-error-one', path);
    const lockedDir = join(path, 'locked');
    const removedDir = join(path, 'removed-dir');
    const unreadableFile = join(path, 'unreadable-file');
    const removedFile = join(path, 'zz-removed-file');
    await mkdir(lockedDir);
    await mkdir(removedDir);
    await writeFile(join(lockedDir, 'secret.bin'), 'x'.repeat(4096));
    await writeFile(join(removedDir, 'gone.bin'), 'x'.repeat(4096));
    await writeFile(unreadableFile, 'x'.repeat(4096));
    await writeFile(removedFile, 'x'.repeat(4096));

    const realSpawn = HostProcessService.prototype.spawn;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd !== path) return realSpawn.call(this, command, args, options);
      const error = new Error('spawn du ENOENT') as NodeJS.ErrnoException;
      error.code = 'ENOENT';
      throw error;
    });
    const errnoError = (code: string): NodeJS.ErrnoException =>
      Object.assign(new Error(`${code}: walk failure`), { code });
    onTestFinished(() => {
      fsWalkErrorHook.fail = undefined;
      spawnSpy.mockRestore();
    });
    const expectFailed = async (): Promise<void> => {
      await listWorktrees('?refresh=sizes&size_status=1');
      await eventually(async () => {
        const listed = await listWorktrees();
        const item = listed.items.find((entry) => entry.path === slashPathOf(path));
        expect(item?.size_status).toBe('failed');
        expect(item?.size_bytes).toBeUndefined();
        expect(listed.total_size_bytes).toBeUndefined();
      });
      const legacy = await listWorktrees('?refresh=sizes');
      expect(legacy.items.find((entry) => entry.path === slashPathOf(path))?.size_bytes).toBeUndefined();
      expect(legacy.total_size_bytes).toBeUndefined();
    };

    fsWalkErrorHook.fail = (op, target) =>
      op === 'readdir' && resolve(target) === resolve(lockedDir) ? errnoError('EACCES') : undefined;
    await expectFailed();

    fsWalkErrorHook.fail = (op, target) =>
      op === 'lstat' && resolve(target) === resolve(unreadableFile) ? errnoError('EACCES') : undefined;
    await expectFailed();

    fsWalkErrorHook.fail = (op, target) => {
      if (op === 'readdir' && resolve(target) === resolve(removedDir)) return errnoError('ENOENT');
      if (op === 'lstat' && resolve(target) === resolve(removedFile)) return errnoError('ENOENT');
      return undefined;
    };
    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      const listed = await listWorktrees();
      const item = listed.items.find((entry) => entry.path === slashPathOf(path));
      expect(item?.size_status).toBe('ready');
      expect(item?.size_bytes).toBeGreaterThanOrEqual(4096);
      expect(listed.total_size_bytes).toBe(listed.items.reduce((sum, entry) => sum + (entry.size_bytes ?? 0), 0));
    });
  });

  it('omits total_size_bytes when another worktree size fails so pre-size_status clients never read a partial sum as exact', async () => {
    const { root } = await project('size-partial');
    const readyPath = join(fixture.scratch, 'size-partial-ready');
    const failedPath = join(fixture.scratch, 'size-partial-failed');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'partial-ready', readyPath);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'partial-failed', failedPath);
    const realSpawn = HostProcessService.prototype.spawn;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd !== failedPath) return realSpawn.call(this, command, args, options);
      return realSpawn.call(
        this,
        process.execPath,
        ['-e', 'process.stderr.write("du: permission denied"); process.exit(1)'],
        options,
      );
    });
    onTestFinished(() => {
      spawnSpy.mockRestore();
    });

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      const listed = await listWorktrees();
      const ready = listed.items.find((item) => item.path === readyPath);
      const failed = listed.items.find((item) => item.path === failedPath);
      expect(ready?.size_status).toBe('ready');
      expect(ready?.size_bytes).toBeGreaterThan(0);
      expect(failed?.size_status).toBe('failed');
      expect(failed?.size_bytes).toBeUndefined();
      expect(listed.items.every((item) => item.size_status === 'ready' || item.size_status === 'failed')).toBe(true);
      const readyTotal = listed.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0);
      expect(readyTotal).toBeGreaterThanOrEqual(ready!.size_bytes!);
      expect(listed.total_size_bytes).toBeUndefined();
    });
  });

  it('omits superseded size_bytes while an explicit refresh recomputes warmed sizes', async () => {
    const { root } = await project('size-refresh-omit');
    const count = WORKTREE_SIZE_CONCURRENCY + 1;
    const expectedPaths = new Set<string>();
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-refresh-omit-${i}`);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-refresh-omit-${i}`, path);
    }
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);

    await listWorktrees('?refresh=sizes&size_status=1');
    await eventually(async () => {
      const warmed = await listWorktrees();
      expect(mine(warmed)).toHaveLength(count);
      expect(mine(warmed).every((item) => item.size_status === 'ready' && (item.size_bytes ?? 0) > 0)).toBe(true);
    });

    const realSpawn = HostProcessService.prototype.spawn;
    const firstWaveStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let holdOpen = true;
    let active = 0;
    const releaseAll = (): void => {
      holdOpen = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !expectedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      active += 1;
      if (active === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      try {
        const child = await realSpawn.call(this, command, args, options);
        if (holdOpen) await new Promise<void>((resolve) => waiters.push(resolve));
        return child;
      } finally {
        active -= 1;
      }
    });
    onTestFinished(() => {
      releaseAll();
      spawnSpy.mockRestore();
    });

    const refreshing = await listWorktrees('?refresh=sizes&size_status=1');
    expect(
      mine(refreshing).every((item) => item.size_status === 'pending' || item.size_status === 'measuring'),
    ).toBe(true);
    expect(mine(refreshing).every((item) => item.size_bytes === undefined)).toBe(true);
    expect(refreshing.total_size_bytes).toBeUndefined();

    await firstWaveStarted.promise;
    const polled = await listWorktrees();
    expect(mine(polled).filter((item) => item.size_status === 'measuring')).toHaveLength(WORKTREE_SIZE_CONCURRENCY);
    expect(mine(polled).filter((item) => item.size_status === 'pending')).toHaveLength(
      count - WORKTREE_SIZE_CONCURRENCY,
    );
    expect(mine(polled).every((item) => item.size_bytes === undefined)).toBe(true);
    expect(polled.total_size_bytes).toBeUndefined();

    releaseAll();
    await eventually(async () => {
      const done = await listWorktrees();
      expect(done.items.every((item) => item.size_status === 'ready')).toBe(true);
      expect(mine(done).every((item) => (item.size_bytes ?? 0) > 0)).toBe(true);
      expect(done.total_size_bytes).toBe(done.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0));
    });
  });

  it('starts legacy size refreshes concurrently and waits for them to settle within the request budget', async () => {
    const { root } = await project('size-legacy-refresh');
    const count = WORKTREE_SIZE_CONCURRENCY + 2;
    const expectedPaths = new Set<string>();
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-legacy-${i}`);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-legacy-${i}`, path);
    }
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 300_000);
    const realSpawn = HostProcessService.prototype.spawn;
    const firstWaveStarted = withResolvers();
    const allStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let holdOpen = true;
    let active = 0;
    let peak = 0;
    let duCalls = 0;
    const releaseAll = (): void => {
      holdOpen = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !expectedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      duCalls += 1;
      active += 1;
      peak = Math.max(peak, active);
      if (active === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      if (active === count) allStarted.resolve();
      try {
        const child = await realSpawn.call(this, command, args, options);
        if (holdOpen) await new Promise<void>((resolve) => waiters.push(resolve));
        return child;
      } finally {
        active -= 1;
      }
    });
    onTestFinished(() => {
      releaseAll();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    const initial = await listWorktrees();
    expect(mine(initial).filter((item) => item.size_status === 'measuring')).toHaveLength(
      WORKTREE_SIZE_CONCURRENCY,
    );
    expect(mine(initial).filter((item) => item.size_status === 'pending')).toHaveLength(
      count - WORKTREE_SIZE_CONCURRENCY,
    );
    await firstWaveStarted.promise;

    let settled = false;
    const refreshing = listWorktrees('?refresh=sizes').then((page) => {
      settled = true;
      return page;
    });
    await allStarted.promise;
    expect(settled).toBe(false);
    expect(peak).toBe(count);
    expect(duCalls).toBe(count);

    releaseAll();
    const refreshed = await refreshing;
    expect(mine(refreshed)).toHaveLength(count);
    expect(mine(refreshed).every((item) => item.size_status === undefined && (item.size_bytes ?? 0) > 0)).toBe(
      true,
    );
    expect(refreshed.total_size_bytes).toBe(
      refreshed.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0),
    );

    const plain = await listWorktrees('');
    expect(plain.items.every((item) => item.size_status === undefined)).toBe(true);
    expect(mine(plain).every((item) => (item.size_bytes ?? 0) > 0)).toBe(true);
    const aware = await listWorktrees();
    expect(mine(aware).every((item) => item.size_status === 'ready' && (item.size_bytes ?? 0) > 0)).toBe(true);
    expect(duCalls).toBe(count);
  });

  it('measures missing sizes concurrently on ordinary lists without size_status', async () => {
    const { root } = await project('size-legacy-cold');
    const count = WORKTREE_SIZE_CONCURRENCY + 3;
    const expectedPaths = new Set<string>();
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-legacy-cold-${i}`);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-legacy-cold-${i}`, path);
    }
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);
    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 305_000);
    const realSpawn = HostProcessService.prototype.spawn;
    const allStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let holdOpen = true;
    let active = 0;
    let peak = 0;
    let duCalls = 0;
    const releaseAll = (): void => {
      holdOpen = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !expectedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      duCalls += 1;
      active += 1;
      peak = Math.max(peak, active);
      if (active === count) allStarted.resolve();
      try {
        const child = await realSpawn.call(this, command, args, options);
        if (holdOpen) await new Promise<void>((resolve) => waiters.push(resolve));
        return child;
      } finally {
        active -= 1;
      }
    });
    onTestFinished(() => {
      releaseAll();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    const listed = await listWorktrees('');
    expect(mine(listed)).toHaveLength(count);
    expect(mine(listed).every((item) => item.size_status === undefined && item.size_bytes === undefined)).toBe(
      true,
    );
    expect(listed.total_size_bytes).toBeUndefined();

    await allStarted.promise;
    expect(peak).toBe(count);
    const polled = await listWorktrees('');
    expect(duCalls).toBe(count);
    expect(mine(polled).every((item) => item.size_status === undefined)).toBe(true);

    releaseAll();
    await eventually(async () => {
      const done = await listWorktrees('');
      expect(mine(done).every((item) => item.size_status === undefined && (item.size_bytes ?? 0) > 0)).toBe(true);
      expect(done.total_size_bytes).toBe(done.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0));
    });
    expect(duCalls).toBe(count);
  });

  it('revalidates a cached snapshot when another visibility filter refreshes its repository within the TTL', async () => {
    const root = await createRepo('ttl-cross-visibility');
    const projects = fixture.server.core.accessor.get(IProjectService);
    await projects.create({ root, name: 'ttl-cli-hidden', clientKind: 'cli' });
    const linked = join(fixture.scratch, 'ttl-cross-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-cross-initial', linked);
    await projects.create({ root: linked, name: 'ttl-desktop-visible', clientKind: 'desktop' });
    const added = join(fixture.scratch, 'ttl-cross-added');

    const realNow = Date.now.bind(Date);
    let offset = 310_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
    });

    const base = `http://127.0.0.1:${fixture.server.port}`;
    const desktopHeaders = { 'x-kimi-caller-client-kind': 'desktop' };
    const desktopPaths = async (): Promise<string[]> => {
      const page = (await (
        await authedFetch(fixture.server, base, '/api/v1/worktrees?size_status=1', { headers: desktopHeaders })
      ).json()) as Envelope<{ items: WorktreeWire[] }>;
      expect(page.code).toBe(0);
      return page.data.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted();
    };

    expect(await desktopPaths()).toEqual([linked]);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-cross-added', added);
    offset = 310_200;
    const unfiltered = await listWorktrees();
    expect(unfiltered.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted()).toEqual(
      [added, linked].toSorted(),
    );

    offset = 310_400;
    expect(await desktopPaths()).toEqual([added, linked].toSorted());
  });

  it('rechecks repository generation after marker awaits when another visibility filter refreshes within the TTL', async () => {
    const root = await createRepo('ttl-cross-await');
    const projects = fixture.server.core.accessor.get(IProjectService);
    const cliProject = await projects.create({ root, name: 'ttl-await-cli-hidden', clientKind: 'cli' });
    const linked = join(fixture.scratch, 'ttl-await-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-await-initial', linked);
    const desktopProject = await projects.create({
      root: linked,
      name: 'ttl-await-desktop-visible',
      clientKind: 'desktop',
    });
    const added = join(fixture.scratch, 'ttl-await-added');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const realNow = Date.now.bind(Date);
    let offset = 312_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      await worktrees.close();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    const desktopPaths = async (): Promise<string[]> => {
      const page = await worktrees.inventory.list(
        false,
        { clientKind: 'desktop', visibleWorkspaceIds: new Set([desktopProject.id]) },
        true,
      );
      return page.items
        .filter((item) => item.repo_root === root)
        .map((item) => item.path)
        .toSorted();
    };

    expect(await desktopPaths()).toEqual([linked]);
    const initialCalls = repoCalls();

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerHeld = withResolvers();
    const releaseMarker = withResolvers();
    let holdMarker = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdMarker && resolve(path) === linked) {
        holdMarker = false;
        markerHeld.resolve();
        await releaseMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseMarker.resolve();
      lstatSpy.mockRestore();
    });

    offset = 312_200;
    const pendingDesktop = desktopPaths();
    pendingDesktop.catch(() => undefined);
    await markerHeld.promise;

    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-await-added', added);
    const unfiltered = await worktrees.inventory.list(
      false,
      { visibleWorkspaceIds: new Set([cliProject.id, desktopProject.id]) },
      true,
    );
    expect(unfiltered.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted()).toEqual(
      [added, linked].toSorted(),
    );
    expect(repoCalls()).toBe(initialCalls + 1);

    releaseMarker.resolve();
    expect(await pendingDesktop).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(initialCalls + 1);

    offset = 312_400;
    expect(await desktopPaths()).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(initialCalls + 1);
  });

  it('rechecks repository stamp after marker awaits before serving the short inventory TTL cache', async () => {
    const { root } = await project('ttl-stamp-await');
    const linked = join(fixture.scratch, 'ttl-stamp-await-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-stamp-await-initial', linked);
    const added = join(fixture.scratch, 'ttl-stamp-await-added');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 314_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    expect((await mine()).map((item) => item.path)).toEqual([linked]);
    expect(repoCalls()).toBe(1);
    await eventually(async () => {
      expect((await listedAt(linked))?.size_status).toBe('ready');
    });

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerHeld = withResolvers();
    const releaseMarker = withResolvers();
    let holdMarker = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdMarker && resolve(path) === linked) {
        holdMarker = false;
        markerHeld.resolve();
        await releaseMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseMarker.resolve();
      lstatSpy.mockRestore();
    });

    offset = 314_200;
    const pending = mine();
    pending.catch(() => undefined);
    await markerHeld.promise;

    gitOutput(root, 'worktree', 'add', '-q', '-b', 'ttl-stamp-await-added', added);
    releaseMarker.resolve();
    expect((await pending).map((item) => item.path).toSorted()).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(2);

    offset = 314_400;
    expect((await mine()).map((item) => item.path).toSorted()).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('matches sessions by directory boundary rather than string prefix', async () => {
    const { root, workspaceId } = await project('boundary');
    const app = join(fixture.scratch, 'app');
    const other = join(fixture.scratch, 'app-other');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'app', app);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'app-other', other);
    const created = await post<Session>('/sessions', { workspace_id: workspaceId, cwd: other, title: 'Other' });
    expect(created.code).toBe(0);

    const listed = await listWorktrees('?refresh=sizes&size_status=1');
    const mine = listed.items.filter((item) => item.repo_root === root);
    expect(mine.find((item) => item.path === app)?.sessions).toEqual([]);
    expect(mine.find((item) => item.path === other)?.sessions.map((ref) => ref.title)).toEqual(['Other']);
  });

  it('filters hidden projects and sessions from list and inspect by caller client kind', async () => {
    const { workspaceId } = await project('visibility');
    const visible = await settledWorktree(workspaceId);
    const path = visible.worktree!.path!;
    const hidden = await fixture.server.core.accessor.get(ISessionManager).create({
      workspaceId,
      workDir: path,
      clientKind: 'cli',
    });
    const cliRoot = await createRepo('visibility-cli-only');
    await fixture.server.core.accessor.get(IProjectService).create({ root: cliRoot, clientKind: 'cli' });
    gitOutput(cliRoot, 'worktree', 'add', '-q', '-b', 'cli-manual', join(fixture.scratch, 'visibility-cli-wt'));

    const base = `http://127.0.0.1:${fixture.server.port}`;
    const desktopHeaders = { 'x-kimi-caller-client-kind': 'desktop' };
    const listed = (await (
      await authedFetch(fixture.server, base, '/api/v1/worktrees', { headers: desktopHeaders })
    ).json()) as Envelope<{ items: WorktreeWire[] }>;
    expect(listed.code).toBe(0);
    expect(listed.data.items.some((item) => item.repo_root === slashPathOf(cliRoot))).toBe(false);
    expect(listed.data.items.find((item) => item.path === slashPathOf(path))?.sessions.map((s) => s.id)).toEqual([
      visible.id,
    ]);

    const inspected = (await (
      await authedFetch(fixture.server, base, '/api/v1/worktrees:inspect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...desktopHeaders },
        body: JSON.stringify({ paths: [path] }),
      })
    ).json()) as Envelope<{ items: { path: string; sessions: { id: string }[] }[] }>;
    expect(inspected.code).toBe(0);
    expect(inspected.data.items[0]?.sessions.map((s) => s.id)).toEqual([visible.id]);

    const all = await listWorktrees();
    expect(all.items.some((item) => item.repo_root === slashPathOf(cliRoot))).toBe(true);
    expect(all.items.find((item) => item.path === slashPathOf(path))?.sessions.map((s) => s.id).toSorted()).toEqual(
      [visible.id, hidden.id].toSorted(),
    );
  });

  it('skips filesystem and git scans for hidden workspaces and sessions before caching', async () => {
    const { workspaceId } = await project('visibility-prefilter');
    const cliRoot = await createRepo('visibility-prefilter-cli');
    const cliWorktree = join(fixture.scratch, 'visibility-prefilter-cli-wt');
    gitOutput(cliRoot, 'worktree', 'add', '-q', '-b', 'cli-hidden', cliWorktree);
    const cliProject = await fixture.server.core.accessor
      .get(IProjectService)
      .create({ root: cliRoot, name: 'visibility-prefilter-cli', clientKind: 'cli' });
    const hiddenSession = await fixture.server.core.accessor.get(ISessionManager).create({
      workspaceId: cliProject.id,
      workDir: cliWorktree,
      clientKind: 'cli',
    });
    const visible = await settledWorktree(workspaceId);
    const visiblePath = visible.worktree!.path!;

    await listWorktrees('?refresh=sizes&size_status=1');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const listSpy = vi.spyOn(service, 'list');
    const lstatSpy = vi.spyOn(hostFs, 'lstat');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      buildSessionSnapshot(filter?: {
        clientKind?: string;
        visibleWorkspaceIds?: ReadonlySet<string>;
      }): Promise<{ byDir: ReadonlyMap<string, readonly { id: string }[]> }>;
    };
    const originalBuild = inventoryProto.buildSessionSnapshot;
    const desktopSnapshotIds: string[] = [];
    const buildSpy = vi.spyOn(inventoryProto, 'buildSessionSnapshot').mockImplementation(async function (
      this: WorktreeInventory,
      filter,
    ) {
      const snapshot = await originalBuild.call(this, filter);
      if (filter?.clientKind === 'desktop') {
        desktopSnapshotIds.push(...[...snapshot.byDir.values()].flat().map((entry) => entry.id));
      }
      return snapshot;
    });
    onTestFinished(() => {
      buildSpy.mockRestore();
      lstatSpy.mockRestore();
      listSpy.mockRestore();
    });

    const base = `http://127.0.0.1:${fixture.server.port}`;
    const desktopHeaders = { 'x-kimi-caller-client-kind': 'desktop' };
    const touchesHidden = () =>
      listSpy.mock.calls.some(([cwd]) => cwd === cliRoot || cwd === cliWorktree) ||
      lstatSpy.mock.calls.some(
        ([target]) => target.startsWith(cliRoot) || target.startsWith(cliWorktree),
      );
    const listForDesktop = async () => {
      const response = (await (
        await authedFetch(fixture.server, base, '/api/v1/worktrees', { headers: desktopHeaders })
      ).json()) as Envelope<{ items: WorktreeWire[] }>;
      expect(response.code).toBe(0);
      return response.data.items;
    };

    const first = await listForDesktop();
    const second = await listForDesktop();
    for (const items of [first, second]) {
      expect(items.some((item) => item.repo_root === cliRoot)).toBe(false);
      expect(items.find((item) => item.path === visiblePath)?.sessions.map((s) => s.id)).toEqual([visible.id]);
    }
    expect(touchesHidden()).toBe(false);
    expect(desktopSnapshotIds).toContain(visible.id);
    expect(desktopSnapshotIds).not.toContain(hiddenSession.id);

    listSpy.mockClear();
    lstatSpy.mockClear();
    const inspected = (await (
      await authedFetch(fixture.server, base, '/api/v1/worktrees:inspect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...desktopHeaders },
        body: JSON.stringify({ paths: [cliWorktree, visiblePath] }),
      })
    ).json()) as Envelope<{ items: { path: string }[]; errors: Record<string, { code: number }> }>;
    expect(inspected.code).toBe(0);
    expect(inspected.data.items.map((item) => item.path)).toEqual([visiblePath]);
    expect(inspected.data.errors[cliWorktree]?.code).toBe(ErrorCode.WORKTREE_NOT_FOUND);
    expect(touchesHidden()).toBe(false);

    const all = await listWorktrees('?refresh=sizes&size_status=1');
    expect(all.items.find((item) => item.path === cliWorktree)?.sessions.map((s) => s.id)).toEqual([
      hiddenSession.id,
    ]);
  });

  it('remaps cached worktrees of a shared repository to a visible workspace', async () => {
    const root = await createRepo('remap-shared');
    const projects = fixture.server.core.accessor.get(IProjectService);
    const cliProject = await projects.create({ root, name: 'remap-cli-hidden', clientKind: 'cli' });
    const linked = join(fixture.scratch, 'remap-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'remap-branch', linked);
    const desktopProject = await projects.create({
      root: linked,
      name: 'remap-desktop-visible',
      clientKind: 'desktop',
    });

    const unfiltered = await listWorktrees();
    const cached = unfiltered.items.filter((item) => item.repo_root === root);
    expect(cached.map((item) => item.path)).toEqual([linked]);
    expect(cached[0]?.workspace_id).toBe(cliProject.id);
    expect(cached[0]?.workspace_name).toBe('remap-cli-hidden');

    const base = `http://127.0.0.1:${fixture.server.port}`;
    const listed = (await (
      await authedFetch(fixture.server, base, '/api/v1/worktrees', {
        headers: { 'x-kimi-caller-client-kind': 'desktop' },
      })
    ).json()) as Envelope<{ items: WorktreeWire[] }>;
    expect(listed.code).toBe(0);
    const visible = listed.data.items.filter((item) => item.repo_root === root);
    expect(visible.map((item) => item.path)).toEqual([linked]);
    expect(visible[0]?.workspace_id).toBe(desktopProject.id);
    expect(visible[0]?.workspace_name).toBe('remap-desktop-visible');
  });

  it('attributes worktrees to the project of their sessions and sessionless ones to the directory', async () => {
    const root = await createRepo('attribution');
    const projects = fixture.server.core.accessor.get(IProjectService);
    const managed = await projects.create({ root, name: 'Managed Project', clientKind: 'desktop' });
    const implicit = await projects.resolveImplicit(root, 'desktop');

    const managedSession = await settledWorktree(managed.id);
    const managedPath = managedSession.worktree!.path!;

    const implicitPath = join(fixture.scratch, 'attribution-implicit');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'implicit-wt', implicitPath);
    const implicitSession = await fixture.server.core.accessor.get(ISessionManager).create({
      workspaceId: implicit.id,
      workDir: implicitPath,
      clientKind: 'desktop',
    });

    const sharedPath = join(fixture.scratch, 'attribution-shared');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'shared-wt', sharedPath);
    await fixture.server.core.accessor.get(ISessionManager).create({
      workspaceId: implicit.id,
      workDir: sharedPath,
      clientKind: 'desktop',
    });
    const archivedManaged = await fixture.server.core.accessor.get(ISessionManager).create({
      workspaceId: managed.id,
      workDir: sharedPath,
      clientKind: 'desktop',
    });
    await post(`/sessions/${archivedManaged.id}:archive`);

    const externalPath = join(fixture.scratch, 'attribution-external');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'external-wt', externalPath);

    const managedOnlyRoot = await createRepo('attribution-managed-only');
    const managedOnly = await projects.create({ root: managedOnlyRoot, name: 'Only Managed', clientKind: 'desktop' });
    const managedOnlyExternal = join(fixture.scratch, 'attribution-managed-only-external');
    gitOutput(managedOnlyRoot, 'worktree', 'add', '-q', '-b', 'external-wt', managedOnlyExternal);

    const listed = await listWorktrees();
    const byPath = new Map(listed.items.map((item) => [item.path, item]));

    expect(byPath.get(slashPathOf(managedPath))).toMatchObject({
      workspace_id: managed.id,
      workspace_name: 'Managed Project',
    });
    expect(byPath.get(slashPathOf(implicitPath))).toMatchObject({
      workspace_id: implicit.id,
      workspace_name: implicit.name,
      sessions: [{ id: implicitSession.id, title: '', archived: false, busy: false }],
    });
    expect(byPath.get(slashPathOf(sharedPath))).toMatchObject({
      workspace_id: managed.id,
      workspace_name: 'Managed Project',
    });
    expect(byPath.get(slashPathOf(externalPath))).toMatchObject({
      workspace_id: implicit.id,
      workspace_name: implicit.name,
      sessions: [],
    });
    expect(byPath.get(slashPathOf(managedOnlyExternal))).toMatchObject({
      repo_root: slashPathOf(managedOnlyRoot),
      workspace_id: managedOnly.id,
      workspace_name: 'Only Managed',
      sessions: [],
    });
  });

  it('reports what removing a worktree would lose', async () => {
    const { root, workspaceId } = await project('inspect');
    addRemote(root);
    const session = await settledWorktree(workspaceId);
    const path = session.worktree!.path!;
    await writeFile(join(path, 'README.md'), 'changed\n');
    await mkdir(join(path, 'new-dir'));
    await writeFile(join(path, 'new-dir', 'a.txt'), 'a\n');
    await writeFile(join(path, 'new-dir', 'b.txt'), 'b\n');
    await writeFile(join(path, 'committed.txt'), 'c\n');
    gitOutput(path, 'add', 'committed.txt');
    gitOutput(path, 'commit', '-q', '-m', 'local only');
    const nowhere = join(fixture.scratch, 'nowhere');

    const inspected = await post<{
      items: { path: string; branch?: string; uncommitted_files: number; unpushed_commits: number; sessions: { id: string }[] }[];
      errors: Record<string, { code: number; msg: string }>;
    }>('/worktrees:inspect', { paths: [path, root, nowhere] });

    expect(inspected.code).toBe(0);
    expect(inspected.data.items).toEqual([
      {
        path,
        branch: session.worktree!.branch,
        uncommitted_files: 3,
        unpushed_commits: 1,
        sessions: [{ id: session.id, title: '', archived: false, busy: false }],
      },
    ]);
    expect(inspected.data.errors[root]?.code).toBe(ErrorCode.WORKTREE_NOT_FOUND);
    expect(inspected.data.errors[nowhere]?.code).toBe(ErrorCode.WORKTREE_NOT_FOUND);
  });

  it('removes a dirty worktree unless a session using it is busy', async () => {
    const { root, workspaceId } = await project('remove');
    const session = await settledWorktree(workspaceId);
    const { path, branch } = session.worktree as { path: string; branch: string };
    await writeFile(join(path, 'dirty.txt'), 'x\n');

    const notWorktree = await post('/worktrees:remove', { path: root });
    expect(notWorktree.code).toBe(ErrorCode.WORKTREE_NOT_FOUND);

    const other = await post<Session>(`/sessions/${session.id}:fork`, {});
    await forceRunning(other.data.id, session.worktree!.setup);
    const busy = await post('/worktrees:remove', { path });
    expect(busy.code).toBe(ErrorCode.WORKTREE_REMOVE_FAILED);
    expect(busy.details).toMatchObject({ reason: 'session_busy' });
    expect(existsSync(path)).toBe(true);
    expect((await listedAt(path))?.sessions).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: other.data.id, busy: true })]),
    );
    await post(`/sessions/${other.data.id}:delete`);

    const events = await sessionEvents();
    const removed = await post<{ removed: boolean; branch_deleted: boolean }>('/worktrees:remove', {
      path,
      delete_branch: true,
    });

    expect(removed.code).toBe(0);
    expect(removed.data).toEqual({ removed: true, branch_deleted: true });
    expect(existsSync(path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', branch)).toBe('');
    expect(worktreeCount(root)).toBe(1);
    expect(await listedAt(path)).toBeUndefined();
    const after = await get<Session>(`/sessions/${session.id}`);
    expect(after.data.worktree).toMatchObject({ path, missing: true, branch_missing: true });
    await expect
      .poll(() => events.find((event) => event.session.id === session.id)?.session.worktree?.missing)
      .toBe(true);
    const status = await post(`/sessions/${session.id}/fs:git_status`, {});
    expect(status.code).toBe(ErrorCode.FS_DIRECTORY_NOT_FOUND);
    const again = await post('/worktrees:remove', { path });
    expect(again.code).toBe(ErrorCode.WORKTREE_NOT_FOUND);
  });

  it('refuses a prompt to a session whose worktree is being removed', async () => {
    const { workspaceId } = await project('remove-race');
    const session = await settledWorktree(workspaceId);
    const { path } = session.worktree as { path: string };
    const worktrees = fixture.server.core.accessor.get(IWorktreeService);
    const remove = worktrees.remove.bind(worktrees);
    const started = withResolvers();
    const held = withResolvers();
    const spy = vi.spyOn(worktrees, 'remove').mockImplementation(async (input) => {
      started.resolve();
      await held.promise;
      return remove(input);
    });
    onTestFinished(() => {
      held.resolve();
      spy.mockRestore();
    });

    const removal = post('/worktrees:remove', { path });
    await started.promise;
    const prompt = await post(`/sessions/${session.id}/prompts`, { content: [{ type: 'text', text: 'hello' }] });
    held.resolve();

    expect(prompt.code).toBe(ErrorCode.SESSION_BUSY);
    expect(prompt.msg).toContain('is being removed');
    expect((await removal).code).toBe(0);
    expect(existsSync(path)).toBe(false);
  });

  it('prunes a worktree whose directory is already gone and keeps the branch by default', async () => {
    const { root, workspaceId } = await project('remove-gone');
    const session = await settledWorktree(workspaceId);
    const { path, branch } = session.worktree as { path: string; branch: string };
    await rm(path, { recursive: true, force: true });
    expect(await listedAt(path)).toBeUndefined();
    const missing = await get<Session>(`/sessions/${session.id}`);
    expect(missing.data.worktree).toMatchObject({ missing: true });
    expect(missing.data.worktree?.branch_missing).toBeUndefined();

    const removed = await post<{ removed: boolean; branch_deleted: boolean }>('/worktrees:remove', { path });

    expect(removed.data).toEqual({ removed: true, branch_deleted: false });
    expect(gitOutput(root, 'branch', '--list', branch)).toContain(branch);
    expect(worktreeCount(root)).toBe(1);
  });

  it('counts a session in a subfolder of the worktree as using it', async () => {
    const { workspaceId } = await project('delete-subfolder');
    const first = await settledWorktree(workspaceId);
    const path = first.worktree!.path!;
    await mkdir(join(path, 'packages', 'app'), { recursive: true });
    const nested = await post<Session>('/sessions', { workspace_id: workspaceId });
    await fixture.server.core.accessor
      .get(ISessionManager)
      .move({ sessionId: nested.data.id, workDir: join(path, 'packages', 'app') });
    await post(`/sessions/${nested.data.id}:archive`);

    expect((await listedAt(path))?.sessions.map((ref) => ref.id).toSorted()).toEqual(
      [first.id, nested.data.id].toSorted(),
    );
    const kept = await deleteSession(first.id, { remove_worktree: true });
    expect(kept.data).toEqual({ deleted: true, worktree: { outcome: 'kept_in_use', other_sessions: 1 } });
    expect(existsSync(path)).toBe(true);
  });

  it('removes the worktree with its last session and keeps it while others use it', async () => {
    const { root, workspaceId } = await project('delete-session');
    const first = await settledWorktree(workspaceId);
    const { path, branch } = first.worktree as { path: string; branch: string };
    const second = await post<Session>(`/sessions/${first.id}:fork`, {});
    await post(`/sessions/${second.data.id}:archive`);

    const kept = await deleteSession(first.id, {
      remove_worktree: true,
      delete_branch: true,
    });
    expect(kept.data).toEqual({ deleted: true, worktree: { outcome: 'kept_in_use', other_sessions: 1 } });
    expect(existsSync(path)).toBe(true);
    expect(gitOutput(root, 'branch', '--list', branch)).toContain(branch);

    const removed = await deleteSession(second.data.id, {
      remove_worktree: true,
      delete_branch: true,
    });
    expect(removed.data).toEqual({ deleted: true, worktree: { outcome: 'removed', branch_deleted: true } });
    expect(existsSync(path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', branch)).toBe('');

    const third = await settledWorktree(workspaceId);
    await rm(third.worktree!.path!, { recursive: true, force: true });
    const gone = await deleteSession(third.id, { remove_worktree: true });
    expect(gone.data).toEqual({ deleted: true, worktree: { outcome: 'missing', branch_deleted: false } });

    const fourth = await settledWorktree(workspaceId);
    const plainDelete = await deleteSession(fourth.id);
    expect(plainDelete.data).toEqual({ deleted: true });
    expect(existsSync(fourth.worktree!.path!)).toBe(true);
    const local = await post<Session>('/sessions', { workspace_id: workspaceId });
    const localDelete = await deleteSession(local.data.id, { remove_worktree: true });
    expect(localDelete.data).toEqual({ deleted: true });
    expect(existsSync(root)).toBe(true);
  });

  it('rescans sessions for forced reads that meet an older in-flight snapshot', async () => {
    const { root, workspaceId } = await project('delete-race');
    const first = await settledWorktree(workspaceId);
    const { path, branch } = first.worktree as { path: string; branch: string };
    const second = await post<Session>(`/sessions/${first.id}:fork`, {});

    const sessionIndex = fixture.server.core.accessor.get(ISessionIndex);
    const originalListRecent = sessionIndex.listRecent.bind(sessionIndex);
    const snapshotStarted = withResolvers();
    const releaseSnapshot = withResolvers();
    let holdNext = true;
    const listSpy = vi.spyOn(sessionIndex, 'listRecent').mockImplementation(async (query) => {
      const page = await originalListRecent(query);
      if (holdNext && query.includeArchived === true) {
        holdNext = false;
        snapshotStarted.resolve();
        await releaseSnapshot.promise;
      }
      return page;
    });
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sessionSnapshot(force?: boolean): Promise<unknown>;
    };
    const originalSnapshot = inventoryProto.sessionSnapshot;
    const secondForcedEntered = withResolvers();
    let seenFirstForced = false;
    const snapshotSpy = vi.spyOn(inventoryProto, 'sessionSnapshot').mockImplementation(function (
      this: WorktreeInventory,
      force = false,
    ) {
      if (force) {
        if (seenFirstForced) secondForcedEntered.resolve();
        seenFirstForced = true;
      }
      return originalSnapshot.call(this, force);
    });
    onTestFinished(() => {
      releaseSnapshot.resolve();
      listSpy.mockRestore();
      snapshotSpy.mockRestore();
    });

    const firstDelete = deleteSession(first.id, { remove_worktree: true, delete_branch: true });
    await snapshotStarted.promise;
    const secondDelete = deleteSession(second.data.id, { remove_worktree: true, delete_branch: true });
    await secondForcedEntered.promise;
    releaseSnapshot.resolve();

    const [firstResult, secondResult] = await Promise.all([firstDelete, secondDelete]);
    expect(firstResult.data).toEqual({ deleted: true, worktree: { outcome: 'kept_in_use', other_sessions: 1 } });
    expect(secondResult.data).toEqual({ deleted: true, worktree: { outcome: 'removed', branch_deleted: true } });
    expect(existsSync(path)).toBe(false);
    expect(gitOutput(root, 'branch', '--list', branch)).toBe('');
    expect(worktreeCount(root)).toBe(1);
  });

  it.skipIf(process.platform === 'win32')('keeps the session deletion when the worktree directory cannot be removed', async () => {
    const { workspaceId } = await project('delete-failure');
    const lockedWorktree = async (): Promise<Session> => {
      const session = await settledWorktree(workspaceId);
      const locked = join(session.worktree!.path!, 'locked');
      await mkdir(locked);
      await writeFile(join(locked, 'file.txt'), 'x\n');
      await chmod(locked, 0o500);
      onTestFinished(() => chmod(locked, 0o700).catch(() => undefined));
      return session;
    };

    const viaSession = await lockedWorktree();
    const deleted = await deleteSession(viaSession.id, { remove_worktree: true });
    expect(deleted.code).toBe(0);
    expect(deleted.data.deleted).toBe(true);
    expect(deleted.data.worktree).toMatchObject({ outcome: 'failed', reason: 'in_use' });
    expect(deleted.data.worktree?.output).toMatch(/locked|permission|EACCES/i);
    expect((await get<Session>(`/sessions/${viaSession.id}`)).code).toBe(ErrorCode.SESSION_NOT_FOUND);

    const direct = await lockedWorktree();
    const removed = await post('/worktrees:remove', { path: direct.worktree!.path! });
    expect(removed.code).toBe(ErrorCode.WORKTREE_REMOVE_FAILED);
    expect(removed.details).toMatchObject({ reason: 'in_use' });
  });

  it('recognises a linked worktree directory and the workspace it belongs to', async () => {
    interface Lookup {
      worktree: null | {
        repo_root: string;
        branch?: string;
        workspace?: { id: string; root: string };
        session_count: number;
      };
    }
    const { root, workspaceId } = await project('lookup');
    const session = await settledWorktree(workspaceId);
    const path = session.worktree!.path!;
    const unregistered = await createRepo('lookup-unregistered');
    const manual = join(fixture.scratch, 'lookup-manual');
    gitOutput(unregistered, 'worktree', 'add', '-q', '--detach', manual);

    const product = await post<Lookup>('/worktrees:lookup', { path });
    expect(product.data.worktree).toMatchObject({
      repo_root: root,
      branch: session.worktree!.branch,
      workspace: { id: workspaceId, root: slashPathOf(root) },
      session_count: 1,
    });
    const detached = await post<Lookup>('/worktrees:lookup', { path: manual });
    expect(detached.data.worktree).toEqual({ repo_root: unregistered, session_count: 0 });
    for (const other of [root, join(path, 'README.md'), join(fixture.scratch, 'nowhere'), fixture.scratch]) {
      const lookup = await post<Lookup>('/worktrees:lookup', { path: other });
      expect(lookup.data.worktree, other).toBeNull();
    }
  });

  it('names the repository a subfolder sits in and nothing for a repository top folder', async () => {
    const repo = await createRepo('lookup-enclosing');
    const nested = join(repo, 'packages', 'app');
    await mkdir(nested, { recursive: true });

    const lookupOf = async (path: string) =>
      (await post<{ enclosing_repo_root: string | null }>('/worktrees:lookup', { path })).data.enclosing_repo_root;

    expect(await lookupOf(nested)).toBe(repo);
    expect(await lookupOf(repo)).toBeNull();
    expect(await lookupOf(fixture.scratch)).toBeNull();
    expect(await lookupOf(join(fixture.scratch, 'nowhere'))).toBeNull();
  });

  it('preserves warmed sizes and bounded concurrency for ordinary list readers during a size_status refresh', async () => {
    const { root, workspaceId } = await project('size-legacy-warmed');
    const count = WORKTREE_SIZE_CONCURRENCY + 2;
    const expectedPaths = new Set<string>();
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-legacy-warmed-${i}`);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-legacy-warmed-${i}`, path);
    }
    const service = new SessionWorktreeService(fixture.server.core);
    const filter = { visibleWorkspaceIds: new Set([workspaceId]) };
    const listMine = (refreshSizes: boolean, sizeStatus = true) =>
      service.inventory.list(refreshSizes, filter, sizeStatus);

    await listMine(true);
    const warmedByPath = new Map<string, number>();
    await eventually(async () => {
      const warmed = (await listMine(false)).items;
      expect(warmed).toHaveLength(count);
      expect(warmed.every((item) => item.size_status === 'ready' && (item.size_bytes ?? 0) > 0)).toBe(true);
      for (const item of warmed) warmedByPath.set(item.path, item.size_bytes!);
    });

    const realNow = Date.now.bind(Date);
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 320_000);
    const realSpawn = HostProcessService.prototype.spawn;
    const firstWaveStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let holdOpen = true;
    let active = 0;
    let peak = 0;
    let duCalls = 0;
    const releaseAll = (): void => {
      holdOpen = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !expectedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      duCalls += 1;
      active += 1;
      peak = Math.max(peak, active);
      if (active === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      try {
        const child = await realSpawn.call(this, command, args, options);
        if (holdOpen) await new Promise<void>((resolve) => waiters.push(resolve));
        return child;
      } finally {
        active -= 1;
      }
    });
    onTestFinished(async () => {
      releaseAll();
      await service.close();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    const refreshing = await listMine(true);
    expect(refreshing.items.filter((item) => item.size_status === 'measuring')).toHaveLength(
      WORKTREE_SIZE_CONCURRENCY,
    );
    expect(refreshing.items.filter((item) => item.size_status === 'pending')).toHaveLength(
      count - WORKTREE_SIZE_CONCURRENCY,
    );
    expect(refreshing.items.every((item) => item.size_bytes === undefined)).toBe(true);
    expect(refreshing.total_size_bytes).toBeUndefined();
    await firstWaveStarted.promise;
    expect(duCalls).toBe(WORKTREE_SIZE_CONCURRENCY);

    const legacy = await listMine(false, false);
    expect(legacy.items).toHaveLength(count);
    expect(
      legacy.items.every(
        (item) => item.size_status === undefined && item.size_bytes === warmedByPath.get(item.path),
      ),
    ).toBe(true);
    expect(legacy.total_size_bytes).toBe([...warmedByPath.values()].reduce((sum, bytes) => sum + bytes, 0));
    expect(duCalls).toBe(WORKTREE_SIZE_CONCURRENCY);

    releaseAll();
    await eventually(async () => {
      const done = await listMine(false);
      expect(done.items).toHaveLength(count);
      expect(done.items.every((item) => item.size_status === 'ready' && (item.size_bytes ?? 0) > 0)).toBe(true);
      expect(done.total_size_bytes).toBe(done.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0));
    });
    expect(duCalls).toBe(count);
    expect(peak).toBe(WORKTREE_SIZE_CONCURRENCY);

    const settledLegacy = await listMine(false, false);
    expect(
      settledLegacy.items.every((item) => item.size_status === undefined && (item.size_bytes ?? 0) > 0),
    ).toBe(true);
    expect(settledLegacy.total_size_bytes).toBe(
      settledLegacy.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0),
    );
    expect(duCalls).toBe(count);
  });

  it('retries failed size records for ordinary list readers without size_status', async () => {
    const { root, workspaceId } = await project('size-legacy-retry');
    const blockerPaths: string[] = [];
    for (let i = 0; i < WORKTREE_SIZE_CONCURRENCY; i++) {
      const path = join(fixture.scratch, `size-legacy-retry-a-${i}`);
      blockerPaths.push(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-legacy-retry-a-${i}`, path);
    }
    const targetPath = join(fixture.scratch, 'size-legacy-retry-z-target');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'size-legacy-retry-z-target', targetPath);
    const expectedPaths = new Set([...blockerPaths, targetPath]);

    const service = new SessionWorktreeService(fixture.server.core);
    const filter = { visibleWorkspaceIds: new Set([workspaceId]) };
    const listMine = (refreshSizes: boolean, sizeStatus = true) =>
      service.inventory.list(refreshSizes, filter, sizeStatus);

    const realSpawn = HostProcessService.prototype.spawn;
    let failTarget = true;
    let holdBlockers = false;
    let targetDuCalls = 0;
    let blockerDuCalls = 0;
    let activeBlockers = 0;
    let blockersStarted = withResolvers();
    const waiters: (() => void)[] = [];
    const releaseBlockers = (): void => {
      holdBlockers = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !expectedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      if (options.cwd === targetPath) {
        targetDuCalls += 1;
        if (failTarget) {
          return realSpawn.call(
            this,
            process.execPath,
            ['-e', 'process.stderr.write("du: transient failure"); process.exit(1)'],
            options,
          );
        }
        return realSpawn.call(this, command, args, options);
      }
      blockerDuCalls += 1;
      activeBlockers += 1;
      if (activeBlockers === WORKTREE_SIZE_CONCURRENCY) blockersStarted.resolve();
      try {
        const child = await realSpawn.call(this, command, args, options);
        if (holdBlockers) await new Promise<void>((resolve) => waiters.push(resolve));
        return child;
      } finally {
        activeBlockers -= 1;
      }
    });
    onTestFinished(async () => {
      releaseBlockers();
      await service.close();
      spawnSpy.mockRestore();
    });

    await listMine(true);
    await eventually(async () => {
      const failed = (await listMine(false)).items.find((item) => item.path === targetPath);
      expect(failed?.size_status).toBe('failed');
      expect(failed?.size_bytes).toBeUndefined();
    });
    expect(targetDuCalls).toBe(1);

    failTarget = false;
    await listMine(false, false);
    await eventually(async () => {
      const recovered = await listMine(false, false);
      const target = recovered.items.find((item) => item.path === targetPath);
      expect(target?.size_status).toBeUndefined();
      expect(target?.size_bytes).toBeGreaterThan(0);
      expect(recovered.items.every((item) => (item.size_bytes ?? 0) > 0)).toBe(true);
      expect(recovered.total_size_bytes).toBe(
        recovered.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0),
      );
    });
    expect(targetDuCalls).toBe(2);

    failTarget = true;
    await listMine(true);
    await eventually(async () => {
      expect((await listMine(false)).items.find((item) => item.path === targetPath)?.size_status).toBe('failed');
    });
    expect(targetDuCalls).toBe(3);
    await eventually(async () => {
      expect(activeBlockers).toBe(0);
    });

    failTarget = false;
    holdBlockers = true;
    blockersStarted = withResolvers();
    blockerDuCalls = 0;
    await listMine(true);
    await blockersStarted.promise;
    expect(blockerDuCalls).toBe(WORKTREE_SIZE_CONCURRENCY);
    const queued = await listMine(false);
    expect(queued.items.find((item) => item.path === targetPath)).toMatchObject({
      size_status: 'pending',
    });

    await listMine(false, false);
    await eventually(async () => {
      const legacy = await listMine(false, false);
      const target = legacy.items.find((item) => item.path === targetPath);
      expect(target?.size_status).toBeUndefined();
      expect(target?.size_bytes).toBeGreaterThan(0);
    });
    expect(targetDuCalls).toBe(4);
    expect(blockerDuCalls).toBe(WORKTREE_SIZE_CONCURRENCY);
    expect(activeBlockers).toBe(WORKTREE_SIZE_CONCURRENCY);

    releaseBlockers();
    await eventually(async () => {
      const settled = await listMine(false);
      expect(settled.items.every((item) => item.size_status === 'ready')).toBe(true);
    });
  });

  it('revalidates a deduplicated main checkout repointed within the TTL after a linked workspace', async () => {
    const sourceA = await createRepo('dedupe-pointer-a');
    const sourceB = await createRepo('dedupe-pointer-b');
    const worktreeA = join(fixture.scratch, 'dedupe-pointer-wt-a');
    const worktreeB = join(fixture.scratch, 'dedupe-pointer-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'dedupe-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'dedupe-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'dedupe-git-a');
    const gitDirB = join(fixture.scratch, 'dedupe-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${join(gitDirA, 'worktrees', 'dedupe-pointer-wt-a')}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(worktreeB, '.git'), `gitdir: ${join(gitDirB, 'worktrees', 'dedupe-pointer-wt-b')}\n`);
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);

    const linkedWorkspace = await post<{ id: string }>('/workspaces', { root: worktreeA });
    expect(linkedWorkspace.code).toBe(0);
    const mainWorkspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(mainWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 325_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoACalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === worktreeA || cwd === sourceA);
    const mineA = async () => (await listWorktrees()).items.filter((item) => item.repo_root === sourceA);

    expect((await mineA()).map((item) => [item.path, item.branch])).toEqual([[worktreeA, 'dedupe-a']]);
    expect(repoACalls()).toEqual([[worktreeA]]);

    offset = 325_500;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);

    expect((await mineA()).map((item) => [item.path, item.branch])).toEqual([[worktreeB, 'dedupe-b']]);
    expect(repoACalls()).toEqual([[worktreeA], [sourceA]]);
  });

  it('rechecks repository generation after marker awaits in an expired scan when another filter refreshes', async () => {
    const root = await createRepo('expired-scan-await');
    const projects = fixture.server.core.accessor.get(IProjectService);
    await projects.create({ root, name: 'expired-await-cli-hidden', clientKind: 'cli' });
    const linked = join(fixture.scratch, 'expired-await-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'expired-await-initial', linked);
    await projects.create({ root: linked, name: 'expired-await-desktop-visible', clientKind: 'desktop' });
    const added = join(fixture.scratch, 'expired-await-added');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 330_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root || cwd === linked).length;

    const base = `http://127.0.0.1:${fixture.server.port}`;
    const desktopHeaders = { 'x-kimi-caller-client-kind': 'desktop' };
    const desktopPaths = async (): Promise<string[]> => {
      const page = (await (
        await authedFetch(fixture.server, base, '/api/v1/worktrees?size_status=1', { headers: desktopHeaders })
      ).json()) as Envelope<{ items: WorktreeWire[] }>;
      expect(page.code).toBe(0);
      return page.data.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted();
    };

    expect(await desktopPaths()).toEqual([linked]);

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerHeld = withResolvers();
    const releaseMarker = withResolvers();
    let holdMarker = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdMarker && resolve(path) === linked) {
        holdMarker = false;
        markerHeld.resolve();
        await releaseMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseMarker.resolve();
      lstatSpy.mockRestore();
    });

    offset = 332_500;
    const pendingDesktop = desktopPaths();
    pendingDesktop.catch(() => undefined);
    await markerHeld.promise;

    gitOutput(root, 'worktree', 'add', '-q', '-b', 'expired-await-added', added);
    await writeFile(join(root, '.git', 'gc.log'), 'auto maintenance\n');
    const unfiltered = await listWorktrees('?refresh=sizes&size_status=1');
    expect(unfiltered.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted()).toEqual(
      [added, linked].toSorted(),
    );

    releaseMarker.resolve();
    expect(await pendingDesktop).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(2);

    offset = 333_000;
    expect(await desktopPaths()).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('rechecks repository stamp after marker awaits in an expired scan when a worktree is added mid-scan', async () => {
    const root = await createRepo('expired-stamp-await');
    const projects = fixture.server.core.accessor.get(IProjectService);
    await projects.create({ root, name: 'expired-stamp-cli-hidden', clientKind: 'cli' });
    const linked = join(fixture.scratch, 'expired-stamp-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'expired-stamp-initial', linked);
    await projects.create({ root: linked, name: 'expired-stamp-desktop-visible', clientKind: 'desktop' });
    const added = join(fixture.scratch, 'expired-stamp-added');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 335_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root || cwd === linked).length;

    const base = `http://127.0.0.1:${fixture.server.port}`;
    const desktopHeaders = { 'x-kimi-caller-client-kind': 'desktop' };
    const desktopPaths = async (): Promise<string[]> => {
      const page = (await (
        await authedFetch(fixture.server, base, '/api/v1/worktrees?size_status=1', { headers: desktopHeaders })
      ).json()) as Envelope<{ items: WorktreeWire[] }>;
      expect(page.code).toBe(0);
      return page.data.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted();
    };

    expect(await desktopPaths()).toEqual([linked]);
    expect(repoCalls()).toBe(1);

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerHeld = withResolvers();
    const releaseMarker = withResolvers();
    let holdMarker = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdMarker && resolve(path) === linked) {
        holdMarker = false;
        markerHeld.resolve();
        await releaseMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseMarker.resolve();
      lstatSpy.mockRestore();
    });

    offset = 337_500;
    const pendingDesktop = desktopPaths();
    pendingDesktop.catch(() => undefined);
    await markerHeld.promise;

    gitOutput(root, 'worktree', 'add', '-q', '-b', 'expired-stamp-added', added);
    releaseMarker.resolve();
    expect(await pendingDesktop).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(2);

    offset = 338_000;
    expect(await desktopPaths()).toEqual([added, linked].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('does not cache a one-off project root probe error as an absent repository within the TTL', async () => {
    const root = await createRepo('transient-root-io');
    const worktree = join(fixture.scratch, 'transient-root-io-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'transient-root-io-wt', worktree);
    const workspace = await post<{ id: string }>('/workspaces', { root });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 340_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    expect((await mine()).map((item) => [item.path, item.workspace_id])).toEqual([[worktree, workspace.data.id]]);
    expect(calls()).toBe(1);
    await eventually(async () => {
      expect((await listedAt(worktree))?.size_status).toBe('ready');
    });

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    let failOnce = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (failOnce && resolve(path) === join(root, '.git')) {
        failOnce = false;
        throw Object.assign(new Error('transient root probe failure'), { code: 'EIO' });
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      lstatSpy.mockRestore();
    });

    offset = 342_500;
    expect(await mine()).toEqual([]);
    expect(failOnce).toBe(false);
    expect(calls()).toBe(1);

    offset = 342_800;
    expect((await mine()).map((item) => [item.path, item.workspace_id])).toEqual([[worktree, workspace.data.id]]);
    expect(calls()).toBe(1);

    offset = 343_200;
    expect((await mine()).map((item) => item.path)).toEqual([worktree]);
    expect(calls()).toBe(1);
  });

  it('keeps a warmed worktree visible on a one-off stat error without caching the incomplete snapshot', async () => {
    const root = await createRepo('transient-wt-stat');
    const worktree = join(fixture.scratch, 'transient-wt-stat-row');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'transient-wt-stat-row', worktree);
    const workspace = await post<{ id: string }>('/workspaces', { root });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 345_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    expect((await mine()).map((item) => [item.path, item.workspace_id])).toEqual([[worktree, workspace.data.id]]);
    expect(calls()).toBe(1);
    await eventually(async () => {
      expect((await listedAt(worktree))?.size_status).toBe('ready');
    });
    const warmedBytes = (await listedAt(worktree))!.size_bytes;
    expect(warmedBytes).toBeGreaterThan(0);

    let failOnce = true;
    fsStatHook.beforeStat = (path) => {
      if (failOnce && resolve(path) === worktree) {
        failOnce = false;
        throw Object.assign(new Error('transient worktree stat failure'), { code: 'EIO' });
      }
    };
    onTestFinished(() => {
      fsStatHook.beforeStat = undefined;
    });

    offset = 347_500;
    expect(await mine()).toEqual([
      expect.objectContaining({
        path: worktree,
        workspace_id: workspace.data.id,
        size_status: 'ready',
        size_bytes: warmedBytes,
      }),
    ]);
    expect(failOnce).toBe(false);
    expect(calls()).toBe(1);

    offset = 347_800;
    expect((await mine()).map((item) => [item.path, item.workspace_id])).toEqual([[worktree, workspace.data.id]]);
    expect(calls()).toBe(1);

    offset = 348_200;
    expect((await mine()).map((item) => item.path)).toEqual([worktree]);
    expect(calls()).toBe(1);
  });

  it('rechecks source pointer after marker awaits before serving the short inventory TTL cache', async () => {
    const sourceA = await createRepo('ttl-source-await-a');
    const sourceB = await createRepo('ttl-source-await-b');
    const worktreeA = join(fixture.scratch, 'ttl-source-await-wt-a');
    const worktreeB = join(fixture.scratch, 'ttl-source-await-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'ttl-source-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'ttl-source-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'ttl-source-await-git-a');
    const gitDirB = join(fixture.scratch, 'ttl-source-await-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${join(gitDirA, 'worktrees', 'ttl-source-await-wt-a')}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(worktreeB, '.git'), `gitdir: ${join(gitDirB, 'worktrees', 'ttl-source-await-wt-b')}\n`);
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);
    const workspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const realNow = Date.now.bind(Date);
    let offset = 350_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      await worktrees.close();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === sourceA).length;
    const listScoped = () => worktrees.inventory.list(false, { visibleWorkspaceIds: new Set([workspace.data.id]) }, true);
    const mine = async () => (await listScoped()).items.filter((item) => item.repo_root === sourceA);

    expect((await mine()).map((item) => [item.path, item.branch])).toEqual([[worktreeA, 'ttl-source-a']]);
    expect(repoCalls()).toBe(1);
    await eventually(async () => {
      expect((await listScoped()).items.find((item) => item.path === worktreeA)?.size_status).toBe('ready');
    });

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerHeld = withResolvers();
    const releaseMarker = withResolvers();
    let holdMarker = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdMarker && resolve(path) === worktreeA) {
        holdMarker = false;
        markerHeld.resolve();
        await releaseMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseMarker.resolve();
      lstatSpy.mockRestore();
    });

    offset = 350_500;
    const pending = mine();
    pending.catch(() => undefined);
    await markerHeld.promise;

    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);
    releaseMarker.resolve();
    expect((await pending).map((item) => [item.path, item.branch])).toEqual([[worktreeB, 'ttl-source-b']]);
    expect(repoCalls()).toBe(2);

    offset = 351_000;
    expect((await mine()).map((item) => [item.path, item.branch])).toEqual([[worktreeB, 'ttl-source-b']]);
    expect(repoCalls()).toBe(2);
  });

  it('rechecks source pointer after marker awaits in an expired scan', async () => {
    const sourceA = await createRepo('expired-source-await-a');
    const sourceB = await createRepo('expired-source-await-b');
    const worktreeA = join(fixture.scratch, 'expired-source-await-wt-a');
    const worktreeB = join(fixture.scratch, 'expired-source-await-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'expired-source-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'expired-source-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'expired-source-await-git-a');
    const gitDirB = join(fixture.scratch, 'expired-source-await-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(
      join(worktreeA, '.git'),
      `gitdir: ${join(gitDirA, 'worktrees', 'expired-source-await-wt-a')}\n`,
    );
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(
      join(worktreeB, '.git'),
      `gitdir: ${join(gitDirB, 'worktrees', 'expired-source-await-wt-b')}\n`,
    );
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);
    const workspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 355_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === sourceA).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === sourceA);

    expect((await mine()).map((item) => [item.path, item.branch])).toEqual([[worktreeA, 'expired-source-a']]);
    expect(repoCalls()).toBe(1);
    await eventually(async () => {
      expect((await listedAt(worktreeA))?.size_status).toBe('ready');
    });

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerHeld = withResolvers();
    const releaseMarker = withResolvers();
    let holdMarker = true;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdMarker && resolve(path) === worktreeA) {
        holdMarker = false;
        markerHeld.resolve();
        await releaseMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseMarker.resolve();
      lstatSpy.mockRestore();
    });

    offset = 357_500;
    const pending = mine();
    pending.catch(() => undefined);
    await markerHeld.promise;

    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);
    releaseMarker.resolve();
    expect((await pending).map((item) => [item.path, item.branch])).toEqual([[worktreeB, 'expired-source-b']]);
    expect(repoCalls()).toBe(3);

    offset = 358_000;
    expect((await mine()).map((item) => [item.path, item.branch])).toEqual([[worktreeB, 'expired-source-b']]);
    expect(repoCalls()).toBe(3);
  });

  it('keeps an externally listed worktree visible on a first-visit stat error until the probe recovers', async () => {
    const root = await createRepo('transient-first-stat');
    const worktree = join(fixture.scratch, 'transient-first-stat-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'transient-first-stat-wt', worktree);
    const workspace = await post<{ id: string }>('/workspaces', { root });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 360_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

    let failOnce = true;
    fsStatHook.beforeStat = (path) => {
      if (failOnce && resolve(path) === worktree) {
        failOnce = false;
        throw Object.assign(new Error('transient worktree stat failure'), { code: 'EIO' });
      }
    };
    onTestFinished(() => {
      fsStatHook.beforeStat = undefined;
    });

    const first = await mine();
    expect(first).toEqual([
      expect.objectContaining({
        path: worktree,
        workspace_id: workspace.data.id,
        origin: 'external',
      }),
    ]);
    expect(['pending', 'measuring', 'ready']).toContain(first[0]!.size_status);
    expect(failOnce).toBe(false);
    expect(calls()).toBe(1);

    offset = 362_500;
    await eventually(async () => {
      const recovered = await mine();
      expect(recovered).toEqual([
        expect.objectContaining({
          path: worktree,
          workspace_id: workspace.data.id,
          size_status: 'ready',
        }),
      ]);
      expect(recovered[0]!.size_bytes).toBeGreaterThan(0);
    });
    expect(calls()).toBe(1);
  });

  it('marks refreshed sizes failed instead of serving stale bytes when the post-du directory probe fails', async () => {
    const { root, workspaceId } = await project('size-post-du-probe');
    const worktree = join(fixture.scratch, 'size-post-du-probe-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'size-post-du-probe-wt', worktree);

    const service = new SessionWorktreeService(fixture.server.core);
    const filter = { visibleWorkspaceIds: new Set([workspaceId]) };
    const listMine = (refreshSizes: boolean, sizeStatus = true) =>
      service.inventory.list(refreshSizes, filter, sizeStatus);

    const realNow = Date.now.bind(Date);
    let offset = 365_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    let duCompleted = false;
    let failNextStat = false;
    let duCalls = 0;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd !== worktree) {
        return realSpawn.call(this, command, args, options);
      }
      const result = await realSpawn.call(this, command, args, options);
      duCalls += 1;
      duCompleted = true;
      return result;
    });
    fsStatHook.beforeStat = (path) => {
      if (duCompleted && failNextStat && resolve(path) === worktree) {
        failNextStat = false;
        throw Object.assign(new Error('transient post-du stat failure'), { code: 'EIO' });
      }
    };
    onTestFinished(async () => {
      fsStatHook.beforeStat = undefined;
      spawnSpy.mockRestore();
      clock.mockRestore();
      await service.close();
    });

    const warmed = await listMine(true, false);
    const warmedItem = warmed.items.find((item) => item.path === worktree);
    expect(warmedItem?.size_bytes).toBeGreaterThan(0);
    expect(warmed.total_size_bytes).toBeGreaterThan(0);
    const warmedBytes = warmedItem!.size_bytes!;

    await writeFile(join(worktree, 'payload.bin'), 'x'.repeat(65_536));

    offset = 367_500;
    duCompleted = false;
    failNextStat = true;
    await listMine(true);
    await eventually(async () => {
      const failed = await listMine(false);
      const item = failed.items.find((entry) => entry.path === worktree);
      expect(item?.size_status).toBe('failed');
      expect(item?.size_bytes).toBeUndefined();
      expect(failed.total_size_bytes).toBeUndefined();
    });
    expect(duCalls).toBe(2);
    expect(failNextStat).toBe(false);
    await listMine(false);
    expect(duCalls).toBe(2);

    offset = 370_000;
    duCompleted = false;
    await listMine(true);
    await eventually(async () => {
      const recovered = await listMine(false);
      const item = recovered.items.find((entry) => entry.path === worktree);
      expect(item?.size_status).toBe('ready');
      expect(item?.size_bytes).toBeGreaterThan(warmedBytes);
      expect(recovered.total_size_bytes).toBe(item?.size_bytes);
    });
    expect(duCalls).toBe(3);
    const refreshedBytes = (await listMine(false)).items.find((entry) => entry.path === worktree)!.size_bytes!;

    await writeFile(join(worktree, 'payload-2.bin'), 'y'.repeat(65_536));

    offset = 372_500;
    duCompleted = false;
    failNextStat = true;
    const legacyFailed = await listMine(true, false);
    const legacyItem = legacyFailed.items.find((entry) => entry.path === worktree);
    expect(legacyItem?.size_bytes).toBeUndefined();
    expect(legacyFailed.total_size_bytes).toBeUndefined();
    expect(duCalls).toBe(4);

    offset = 375_000;
    duCompleted = false;
    await listMine(false, false);
    await eventually(async () => {
      const legacyRecovered = await listMine(false, false);
      const item = legacyRecovered.items.find((entry) => entry.path === worktree);
      expect(item?.size_bytes).toBeGreaterThan(refreshedBytes);
      expect(legacyRecovered.total_size_bytes).toBe(item?.size_bytes);
    });
    expect(duCalls).toBe(5);
  });
  it('reprobes managed and locked worktrees marked missing after a transient listing lstat failure', async () => {
    const { root, workspaceId } = await project('missing-reprobe');
    const session = await settledWorktree(workspaceId);
    const managed = session.worktree!.path!;
    const locked = join(fixture.scratch, 'missing-reprobe-locked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'missing-reprobe-locked', locked);
    gitOutput(root, 'worktree', 'lock', locked);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let inList = false;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd !== root) return originalList(cwd);
      inList = true;
      try {
        return await originalList(cwd);
      } finally {
        inList = false;
      }
    });
    const realNow = Date.now.bind(Date);
    let offset = 380_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const failed = new Set<string>();
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const resolved = resolve(path);
      if (inList && (resolved === resolve(managed) || resolved === resolve(locked)) && !failed.has(resolved)) {
        failed.add(resolved);
        throw Object.assign(new Error('transient listing lstat failure'), { code: 'EIO' });
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      lstatSpy.mockRestore();
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === root)
        .map((item) => [item.path, item.origin]);

    const expected = [
      [locked, 'external'],
      [managed, 'product'],
    ].toSorted((a, b) => a[0]!.localeCompare(b[0]!));
    expect(await mine()).toEqual(expected);
    expect(failed.size).toBe(2);
    expect(repoCalls()).toBe(1);

    offset = 385_000;
    expect(await mine()).toEqual(expected);
    expect(repoCalls()).toBe(1);

    failed.clear();
    gitOutput(root, 'branch', 'reprobe-stamp-bump');
    offset = 390_000;
    expect(await mine()).toEqual(expected);
    expect(failed.size).toBe(2);
    expect(repoCalls()).toBe(2);
  });

  it('falls back to another registered checkout when a deduplicated listing scan fails', async () => {
    const root = await createRepo('failover-root');
    const first = join(fixture.scratch, 'failover-first');
    const second = join(fixture.scratch, 'failover-second');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'failover-first', first);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'failover-second', second);
    const firstWorkspace = await post<{ id: string }>('/workspaces', { root: first });
    expect(firstWorkspace.code).toBe(0);
    const secondWorkspace = await post<{ id: string }>('/workspaces', { root: second });
    expect(secondWorkspace.code).toBe(0);
    const rootWorkspace = await post<{ id: string }>('/workspaces', { root });
    expect(rootWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let vanishFirst = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd === first && vanishFirst) {
        await rm(first, { recursive: true, force: true });
        throw new Error('first checkout vanished after resolveRepo');
      }
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 395_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () =>
      listSpy.mock.calls.filter(([cwd]) => cwd === first || cwd === second || cwd === root).map(([cwd]) => cwd);
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === root)
        .map((item) => [item.path, item.workspace_id]);

    expect(await mine()).toEqual([[second, rootWorkspace.data.id]]);
    expect(repoCalls()).toEqual([first, second]);

    offset = 395_500;
    expect(await mine()).toEqual([[second, rootWorkspace.data.id]]);
    expect(repoCalls()).toEqual([first, second]);

    offset = 400_000;
    expect(await mine()).toEqual([[second, rootWorkspace.data.id]]);
    expect(repoCalls()).toEqual([first, second]);

    vanishFirst = false;
    gitOutput(root, 'worktree', 'prune');
    gitOutput(root, 'worktree', 'add', '-q', first, 'failover-first');
    expect((await mine()).map(([path]) => path)).toEqual([first, second].toSorted());
    expect(repoCalls()).toEqual([first, second, first]);

    vanishFirst = true;
    const third = join(fixture.scratch, 'failover-third');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'failover-third', third);
    offset = 405_000;
    expect(await mine()).toEqual(
      [
        [second, rootWorkspace.data.id],
        [third, rootWorkspace.data.id],
      ].toSorted(([a], [b]) => a!.localeCompare(b!)),
    );
    expect(repoCalls()).toEqual([first, second, first, first, second]);
  });

  it('revalidates a failed primary checkout repointed within the TTL after listing failover', async () => {
    const sourceA = await createRepo('failover-pointer-a');
    const sourceB = await createRepo('failover-pointer-b');
    const worktreeA = join(fixture.scratch, 'failover-pointer-wt-a');
    const worktreeB = join(fixture.scratch, 'failover-pointer-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'failover-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'failover-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'failover-git-a');
    const gitDirB = join(fixture.scratch, 'failover-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${join(gitDirA, 'worktrees', 'failover-pointer-wt-a')}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(worktreeB, '.git'), `gitdir: ${join(gitDirB, 'worktrees', 'failover-pointer-wt-b')}\n`);
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);

    const mainWorkspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(mainWorkspace.code).toBe(0);
    const linkedWorkspace = await post<{ id: string }>('/workspaces', { root: worktreeA });
    expect(linkedWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let failPrimary = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd === sourceA && failPrimary) throw new Error('primary checkout listing failed');
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 410_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () =>
      listSpy.mock.calls.filter(([cwd]) => cwd === sourceA || cwd === worktreeA).map(([cwd]) => cwd);
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === sourceA)
        .map((item) => [item.path, item.branch, item.workspace_id]);

    expect(await mine()).toEqual([[worktreeA, 'failover-a', mainWorkspace.data.id]]);
    expect(repoCalls()).toEqual([sourceA, worktreeA]);

    offset = 410_500;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);
    failPrimary = false;

    expect(await mine()).toEqual([[worktreeB, 'failover-b', mainWorkspace.data.id]]);
    expect(repoCalls()).toEqual([sourceA, worktreeA, sourceA]);

    offset = 411_000;
    expect(await mine()).toEqual([[worktreeB, 'failover-b', mainWorkspace.data.id]]);
    expect(repoCalls()).toEqual([sourceA, worktreeA, sourceA]);
  });

  it('rescans when a failed primary checkout is repointed during listing failover', async () => {
    const repoA = await createRepo('failover-midscan-a');
    const repoB = await createRepo('failover-midscan-b');
    const sourceA = join(fixture.scratch, 'failover-midscan-primary');
    const worktreeA = join(fixture.scratch, 'failover-midscan-wt-a');
    const worktreeB = join(fixture.scratch, 'failover-midscan-wt-b');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'midscan-primary', sourceA);
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'midscan-a', worktreeA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'midscan-b', worktreeB);

    const primaryWorkspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(primaryWorkspace.code).toBe(0);
    const linkedWorkspace = await post<{ id: string }>('/workspaces', { root: worktreeA });
    expect(linkedWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let failPrimary = true;
    let repointDuringFailover = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd === sourceA && failPrimary) throw new Error('primary checkout listing failed');
      if (cwd === worktreeA && repointDuringFailover) {
        repointDuringFailover = false;
        await writeFile(join(sourceA, '.git'), `gitdir: ${join(repoB, '.git')}\n`);
        failPrimary = false;
      }
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 415_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () =>
      listSpy.mock.calls.filter(([cwd]) => cwd === sourceA || cwd === worktreeA).map(([cwd]) => cwd);
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === repoA || item.repo_root === sourceA)
        .map((item) => [item.path, item.branch, item.repo_root]);
    const expected = [
      [sourceA, 'midscan-primary', repoA],
      [worktreeA, 'midscan-a', repoA],
      [worktreeB, 'midscan-b', sourceA],
    ];

    expect(await mine()).toEqual(expected);
    expect(repoCalls()).toEqual([sourceA, worktreeA, worktreeA, sourceA]);

    offset = 415_500;
    expect(await mine()).toEqual(expected);
    expect(repoCalls()).toEqual([sourceA, worktreeA, worktreeA, sourceA]);

    offset = 416_000;
    expect(await mine()).toEqual(expected);
    expect(repoCalls()).toEqual([sourceA, worktreeA, worktreeA, sourceA]);
  });

  it('rescans when a selected primary checkout lists another repository after a mid-scan repoint', async () => {
    const repoA = await createRepo('selected-midscan-a');
    const repoB = await createRepo('selected-midscan-b');
    const sourceA = join(fixture.scratch, 'selected-midscan-primary');
    const worktreeA = join(fixture.scratch, 'selected-midscan-wt-a');
    const worktreeB = join(fixture.scratch, 'selected-midscan-wt-b');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'selected-primary', sourceA);
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'selected-a', worktreeA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'selected-b', worktreeB);

    const primaryWorkspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(primaryWorkspace.code).toBe(0);
    const linkedWorkspace = await post<{ id: string }>('/workspaces', { root: worktreeA });
    expect(linkedWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let repointDuringListing = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd === sourceA && repointDuringListing) {
        repointDuringListing = false;
        await writeFile(join(sourceA, '.git'), `gitdir: ${join(repoB, '.git')}\n`);
      }
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 420_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (cwd: string) => listSpy.mock.calls.filter(([arg]) => arg === cwd).length;
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === repoA || item.repo_root === sourceA)
        .map((item) => [item.path, item.branch, item.repo_root]);
    const expected = [
      [sourceA, 'selected-primary', repoA],
      [worktreeA, 'selected-a', repoA],
      [worktreeB, 'selected-b', sourceA],
    ];

    expect(await mine()).toEqual(expected);
    expect(callsFor(sourceA)).toBe(2);
    expect(callsFor(worktreeA)).toBe(1);

    offset = 420_500;
    expect(await mine()).toEqual(expected);
    expect(callsFor(sourceA)).toBe(2);
    expect(callsFor(worktreeA)).toBe(1);

    offset = 421_000;
    expect(await mine()).toEqual(expected);
    expect(callsFor(sourceA)).toBe(2);
    expect(callsFor(worktreeA)).toBe(1);
  });

  it('rescans when a selected primary checkout is repointed after its listing is read', async () => {
    const repoA = await createRepo('selected-postlist-a');
    const repoB = await createRepo('selected-postlist-b');
    const sourceA = join(fixture.scratch, 'selected-postlist-primary');
    const worktreeA = join(fixture.scratch, 'selected-postlist-wt-a');
    const worktreeB = join(fixture.scratch, 'selected-postlist-wt-b');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'postlist-primary', sourceA);
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'postlist-a', worktreeA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'postlist-b', worktreeB);

    const primaryWorkspace = await post<{ id: string }>('/workspaces', { root: sourceA });
    expect(primaryWorkspace.code).toBe(0);
    const linkedWorkspace = await post<{ id: string }>('/workspaces', { root: worktreeA });
    expect(linkedWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let repointAfterListing = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (cwd === sourceA && repointAfterListing) {
        repointAfterListing = false;
        await writeFile(join(sourceA, '.git'), `gitdir: ${join(repoB, '.git')}\n`);
      }
      return listing;
    });
    const realNow = Date.now.bind(Date);
    let offset = 425_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (cwd: string) => listSpy.mock.calls.filter(([arg]) => arg === cwd).length;
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === repoA || item.repo_root === sourceA)
        .map((item) => [item.path, item.branch, item.repo_root]);
    const expected = [
      [sourceA, 'postlist-primary', repoA],
      [worktreeA, 'postlist-a', repoA],
      [worktreeB, 'postlist-b', sourceA],
    ];

    expect(await mine()).toEqual(expected);
    expect(callsFor(sourceA)).toBe(3);
    expect(callsFor(worktreeA)).toBe(1);

    offset = 425_500;
    expect(await mine()).toEqual(expected);
    expect(callsFor(sourceA)).toBe(3);
    expect(callsFor(worktreeA)).toBe(1);

    offset = 426_000;
    expect(await mine()).toEqual(expected);
    expect(callsFor(sourceA)).toBe(3);
    expect(callsFor(worktreeA)).toBe(1);
  });

  it('does not rescan an in-flight listing when only the main git directory mtime changes', async () => {
    const root = await createRepo('git-dir-mtime');
    const existing = join(fixture.scratch, 'git-dir-mtime-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'git-dir-mtime', existing);
    const workspace = await post<{ id: string }>('/workspaces', { root });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const listingCaptured = withResolvers();
    const releaseScan = withResolvers();
    let holdNext = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdNext && cwd === root) {
        holdNext = false;
        listingCaptured.resolve();
        await releaseScan.promise;
      }
      return listing;
    });
    const realNow = Date.now.bind(Date);
    let offset = 430_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      releaseScan.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === root)
        .map((item) => [item.path, item.workspace_id]);

    const pending = listWorktrees();
    pending.catch(() => undefined);
    await listingCaptured.promise;
    await writeFile(join(root, '.git', 'gc.log'), 'auto maintenance\n');
    releaseScan.resolve();

    const settled = await pending;
    expect(settled.items.filter((item) => item.repo_root === root).map((item) => item.path)).toEqual([existing]);
    expect(calls()).toBe(1);

    expect(await mine()).toEqual([[existing, workspace.data.id]]);
    expect(calls()).toBe(2);

    offset = 430_500;
    expect(await mine()).toEqual([[existing, workspace.data.id]]);
    expect(calls()).toBe(2);
  });

  it('rescans when a winning fallback checkout is repointed after its listing is read', async () => {
    const repoA = await createRepo('fallback-postlist-a');
    const repoB = await createRepo('fallback-postlist-b');
    const primaryA = join(fixture.scratch, 'fallback-postlist-primary');
    const worktreeA = join(fixture.scratch, 'fallback-postlist-wt-a');
    const worktreeB = join(fixture.scratch, 'fallback-postlist-wt-b');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'fallback-primary', primaryA);
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'fallback-a', worktreeA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'fallback-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'fallback-postlist-git-a');
    const gitDirB = join(fixture.scratch, 'fallback-postlist-git-b');
    await rename(join(repoA, '.git'), gitDirA);
    await writeFile(join(repoA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(primaryA, '.git'), `gitdir: ${join(gitDirA, 'worktrees', 'fallback-postlist-primary')}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${join(gitDirA, 'worktrees', 'fallback-postlist-wt-a')}\n`);
    gitOutput(repoA, 'config', 'core.worktree', repoA);
    await rename(join(repoB, '.git'), gitDirB);
    await writeFile(join(repoB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(worktreeB, '.git'), `gitdir: ${join(gitDirB, 'worktrees', 'fallback-postlist-wt-b')}\n`);
    gitOutput(repoB, 'config', 'core.worktree', repoB);

    const primaryWorkspace = await post<{ id: string }>('/workspaces', { root: primaryA });
    expect(primaryWorkspace.code).toBe(0);
    const fallbackWorkspace = await post<{ id: string }>('/workspaces', { root: repoA });
    expect(fallbackWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let repointAfterListing = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (cwd === primaryA) throw new Error('primary checkout listing failed');
      const listing = await originalList(cwd);
      if (cwd === repoA && repointAfterListing) {
        repointAfterListing = false;
        await writeFile(join(repoA, '.git'), `gitdir: ${gitDirB}\n`);
      }
      return listing;
    });
    const realNow = Date.now.bind(Date);
    let offset = 435_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () =>
      listSpy.mock.calls.filter(([cwd]) => cwd === primaryA || cwd === repoA).map(([cwd]) => cwd);
    const mine = async () =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === repoA)
        .map((item) => [item.path, item.branch, item.workspace_id]);

    expect(await mine()).toEqual([[worktreeB, 'fallback-b', fallbackWorkspace.data.id]]);
    expect(repoCalls()).toEqual([primaryA, repoA, repoA]);

    offset = 435_500;
    expect(await mine()).toEqual([[worktreeB, 'fallback-b', fallbackWorkspace.data.id]]);
    expect(repoCalls()).toEqual([primaryA, repoA, repoA]);
  });

  it('skips stale checkout probes when a workspace primary changes within the TTL', async () => {
    const first = await createRepo('ttl-primary-swap-first');
    const second = await createRepo('ttl-primary-swap-second');
    const firstWorktree = join(fixture.scratch, 'ttl-primary-swap-first-wt');
    const secondWorktree = join(fixture.scratch, 'ttl-primary-swap-second-wt');
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'ttl-swap-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'ttl-swap-second', secondWorktree);
    const workspace = await post<{ id: string }>('/workspaces', {
      root: first,
      name: 'ttl-primary-swap',
      additional_dirs: [second],
    });
    expect(workspace.code).toBe(0);

    const realNow = Date.now.bind(Date);
    let offset = 440_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items.filter((item) => item.repo_root === root).map((item) => item.path);

    await listWorktrees();
    await eventually(async () => {
      expect((await listedAt(firstWorktree))?.size_status).toBe('ready');
    });

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      snapshotDependenciesChanged(snapshot: unknown): Promise<boolean>;
    };
    const depsSpy = vi.spyOn(inventoryProto, 'snapshotDependenciesChanged');
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const originalReaddir = hostFs.readdir.bind(hostFs);
    const staleProbes: string[] = [];
    const isStale = (path: string) => {
      const resolvedPath = resolve(path);
      return resolvedPath === first || resolvedPath.startsWith(`${first}/`);
    };
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (isStale(path)) staleProbes.push(path);
      return originalLstat(path);
    });
    const readdirSpy = vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      if (isStale(path)) staleProbes.push(path);
      return originalReaddir(path);
    });
    onTestFinished(() => {
      depsSpy.mockRestore();
      lstatSpy.mockRestore();
      readdirSpy.mockRestore();
    });

    offset = 440_500;
    const promoted = await post<{ root: string }>(`/workspaces/${workspace.data.id}/primary`, { path: second });
    expect(promoted.code).toBe(0);
    const afterSwap = await listWorktrees();
    expect(mine(afterSwap, second)).toEqual([secondWorktree]);
    expect(mine(afterSwap, first)).toEqual([]);
    expect(depsSpy).not.toHaveBeenCalled();
    expect(staleProbes).toEqual([]);
  });

  it('evicts cached repository listings after primary swaps and workspace removal', async () => {
    const kept = await createRepo('churn-kept-repo');
    const first = await createRepo('churn-first-repo');
    const second = await createRepo('churn-second-repo');
    const keptWorktree = join(fixture.scratch, 'churn-kept-wt');
    const firstWorktree = join(fixture.scratch, 'churn-first-wt');
    const secondWorktree = join(fixture.scratch, 'churn-second-wt');
    gitOutput(kept, 'worktree', 'add', '-q', '-b', 'churn-kept', keptWorktree);
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'churn-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'churn-second', secondWorktree);
    const keptWorkspace = await post<{ id: string }>('/workspaces', { root: kept, name: 'churn-kept' });
    expect(keptWorkspace.code).toBe(0);
    const workspace = await post<{ id: string }>('/workspaces', {
      root: first,
      name: 'churn-swap',
      additional_dirs: [second],
    });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const { visibleWorkspaceIds, listWorktrees, listedAt } = scopedWorktrees([
      keptWorkspace.data.id,
      workspace.data.id,
    ]);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 445_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items.filter((item) => item.repo_root === root).map((item) => item.path);
    const swapPrimary = async (path: string) => {
      const promoted = await post<{ root: string }>(`/workspaces/${workspace.data.id}/primary`, { path });
      expect(promoted.code).toBe(0);
    };

    await listWorktrees();
    await eventually(async () => {
      expect((await listedAt(firstWorktree))?.size_status).toBe('ready');
      expect((await listedAt(keptWorktree))?.size_status).toBe('ready');
    });
    const keptCalls = callsFor(kept);
    expect(callsFor(first)).toBe(1);
    expect(callsFor(second)).toBe(0);

    offset = 445_500;
    await swapPrimary(second);
    expect(mine(await listWorktrees(), second)).toEqual([secondWorktree]);
    expect(callsFor(kept)).toBe(keptCalls);
    expect(callsFor(first)).toBe(1);
    expect(callsFor(second)).toBe(1);

    offset = 446_000;
    await swapPrimary(first);
    expect(mine(await listWorktrees(), first)).toEqual([firstWorktree]);
    expect(callsFor(kept)).toBe(keptCalls);
    expect(callsFor(first)).toBe(2);
    expect(callsFor(second)).toBe(1);

    offset = 446_500;
    await swapPrimary(second);
    expect(mine(await listWorktrees(), second)).toEqual([secondWorktree]);
    expect(callsFor(kept)).toBe(keptCalls);
    expect(callsFor(first)).toBe(2);
    expect(callsFor(second)).toBe(2);

    offset = 449_000;
    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${workspace.data.id}`);
    expect(deleted.code).toBe(0);
    visibleWorkspaceIds.delete(workspace.data.id);
    const keptOnly = await listWorktrees();
    expect(mine(keptOnly, kept)).toEqual([keptWorktree]);
    expect(mine(keptOnly, second)).toEqual([]);
    expect(callsFor(kept)).toBe(keptCalls);
    expect(callsFor(second)).toBe(2);

    offset = 449_500;
    const recreated = await post<{ id: string }>('/workspaces', { root: second, name: 'churn-recreated' });
    expect(recreated.code).toBe(0);
    visibleWorkspaceIds.add(recreated.data.id);
    expect(mine(await listWorktrees(), second)).toEqual([secondWorktree]);
    expect(callsFor(kept)).toBe(keptCalls);
    expect(callsFor(second)).toBe(3);
  });

  it('discards queued and in-flight size jobs when a workspace is unregistered', async () => {
    const stale = await createRepo('size-churn-stale');
    const live = await createRepo('size-churn-live');
    const count = WORKTREE_SIZE_CONCURRENCY + 2;
    const stalePaths: string[] = [];
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-churn-stale-${i}`);
      stalePaths.push(path);
      gitOutput(stale, 'worktree', 'add', '-q', '-b', `size-churn-stale-${i}`, path);
    }
    const livePath = join(fixture.scratch, 'size-churn-live-wt');
    gitOutput(live, 'worktree', 'add', '-q', '-b', 'size-churn-live', livePath);
    const staleWorkspace = await post<{ id: string }>('/workspaces', { root: stale, name: 'size-churn-stale' });
    expect(staleWorkspace.code).toBe(0);
    const { visibleWorkspaceIds, listWorktrees, listedAt } = scopedWorktrees([staleWorkspace.data.id]);

    const realNow = Date.now.bind(Date);
    let offset = 455_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const staleSet = new Set(stalePaths);
    const firstWaveStarted = withResolvers();
    const waiters: (() => void)[] = [];
    const startedStale: string[] = [];
    const staleDuCwds: string[] = [];
    let holdStale = true;
    const releaseStale = (): void => {
      holdStale = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !staleSet.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      staleDuCwds.push(options.cwd);
      if (!holdStale) return realSpawn.call(this, command, args, options);
      startedStale.push(options.cwd);
      if (startedStale.length === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      await new Promise<void>((resolve) => waiters.push(resolve));
      return realSpawn.call(this, command, args, options);
    });
    onTestFinished(() => {
      releaseStale();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }, root: string) =>
      page.items.filter((item) => item.repo_root === root);

    const initial = await listWorktrees();
    await firstWaveStarted.promise;
    expect(mine(initial, stale).filter((item) => item.size_status === 'measuring')).toHaveLength(
      WORKTREE_SIZE_CONCURRENCY,
    );
    expect(mine(initial, stale).filter((item) => item.size_status === 'pending')).toHaveLength(2);

    const liveWorkspace = await post<{ id: string }>('/workspaces', { root: live, name: 'size-churn-live' });
    expect(liveWorkspace.code).toBe(0);
    visibleWorkspaceIds.add(liveWorkspace.data.id);
    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${staleWorkspace.data.id}`);
    expect(deleted.code).toBe(0);
    visibleWorkspaceIds.delete(staleWorkspace.data.id);

    const afterDelete = await listWorktrees();
    expect(mine(afterDelete, stale)).toEqual([]);
    expect(mine(afterDelete, live).map((item) => item.path)).toEqual([livePath]);

    releaseStale();
    offset = 458_000;
    await eventually(async () => {
      expect((await listedAt(livePath))?.size_status).toBe('ready');
    });
    expect(staleDuCwds).toHaveLength(WORKTREE_SIZE_CONCURRENCY);
  });

  it('prioritizes requested sizes ahead of queued rows hidden from the caller', async () => {
    const first = await createRepo('size-priority-first');
    const second = await createRepo('size-priority-second');
    const count = WORKTREE_SIZE_CONCURRENCY + 2;
    const firstPaths: string[] = [];
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-priority-first-${i}`);
      firstPaths.push(path);
      gitOutput(first, 'worktree', 'add', '-q', '-b', `size-priority-first-${i}`, path);
    }
    const secondPath = join(fixture.scratch, 'size-priority-second-wt');
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'size-priority-second', secondPath);
    await fixture.server.core.accessor
      .get(IProjectService)
      .create({ root: first, name: 'size-priority-first', clientKind: 'cli' });
    const secondWorkspace = await post<{ id: string }>('/workspaces', { root: second, name: 'size-priority-second' });
    expect(secondWorkspace.code).toBe(0);

    const realNow = Date.now.bind(Date);
    let offset = 460_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const watchedPaths = new Set([...firstPaths, secondPath]);
    const firstWaveStarted = withResolvers();
    const waiters: (() => void)[] = [];
    const startedFirst: string[] = [];
    const duOrder: string[] = [];
    let holdFirst = true;
    const releaseFirst = (): void => {
      holdFirst = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !watchedPaths.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      duOrder.push(options.cwd);
      if (!holdFirst || options.cwd === secondPath) return realSpawn.call(this, command, args, options);
      startedFirst.push(options.cwd);
      if (startedFirst.length === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      await new Promise<void>((resolve) => waiters.push(resolve));
      return realSpawn.call(this, command, args, options);
    });
    onTestFinished(() => {
      releaseFirst();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });
    const base = `http://127.0.0.1:${fixture.server.port}`;
    const listFor = async (clientKind: 'cli' | 'desktop') => {
      const response = (await (
        await authedFetch(fixture.server, base, '/api/v1/worktrees?size_status=1', {
          headers: { 'x-kimi-caller-client-kind': clientKind },
        })
      ).json()) as Envelope<{ items: WorktreeWire[] }>;
      expect(response.code).toBe(0);
      return response.data.items;
    };

    await listFor('cli');
    await firstWaveStarted.promise;
    const desktopItems = await listFor('desktop');
    expect(desktopItems.some((item) => item.repo_root === first)).toBe(false);
    expect(desktopItems.find((item) => item.path === secondPath)?.size_status).toBe('pending');

    releaseFirst();
    offset = 463_000;
    await eventually(async () => {
      const items = await listFor('cli');
      for (const path of [...firstPaths, secondPath]) {
        expect(items.find((item) => item.path === path)?.size_status).toBe('ready');
      }
    });
    expect(duOrder).toHaveLength(count + 1);
    expect(duOrder[WORKTREE_SIZE_CONCURRENCY]).toBe(secondPath);
  });

  it('evicts unreferenced repository listings after incomplete scans while keeping scanned repos cached', async () => {
    const kept = await createRepo('churn-incomplete-kept');
    const churn = await createRepo('churn-incomplete-repo');
    const bad = join(fixture.scratch, 'churn-incomplete-bad');
    await mkdir(bad);
    const keptWorktree = join(fixture.scratch, 'churn-incomplete-kept-wt');
    const churnWorktree = join(fixture.scratch, 'churn-incomplete-wt');
    gitOutput(kept, 'worktree', 'add', '-q', '-b', 'churn-incomplete-kept', keptWorktree);
    gitOutput(churn, 'worktree', 'add', '-q', '-b', 'churn-incomplete', churnWorktree);
    const keptWorkspace = await post<{ id: string }>('/workspaces', { root: kept, name: 'churn-incomplete-kept' });
    expect(keptWorkspace.code).toBe(0);
    const badWorkspace = await post<{ id: string }>('/workspaces', { root: bad, name: 'churn-incomplete-bad' });
    expect(badWorkspace.code).toBe(0);
    const { visibleWorkspaceIds, listWorktrees, listedAt } = scopedWorktrees([
      keptWorkspace.data.id,
      badWorkspace.data.id,
    ]);

    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (resolve(path) === join(bad, '.git')) {
        throw Object.assign(new Error('offline workspace root'), { code: 'EIO' });
      }
      return originalLstat(path);
    });
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 465_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
    });
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    expect((await listedAt(keptWorktree))?.path).toBe(keptWorktree);
    expect(callsFor(kept)).toBe(1);

    offset = 466_000;
    const firstChurn = await post<{ id: string }>('/workspaces', { root: churn, name: 'churn-incomplete-1' });
    expect(firstChurn.code).toBe(0);
    visibleWorkspaceIds.add(firstChurn.data.id);
    expect((await listedAt(churnWorktree))?.path).toBe(churnWorktree);
    expect(callsFor(churn)).toBe(1);
    expect(callsFor(kept)).toBe(1);

    offset = 467_000;
    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${firstChurn.data.id}`);
    expect(deleted.code).toBe(0);
    visibleWorkspaceIds.delete(firstChurn.data.id);
    expect((await listWorktrees()).items.some((item) => item.repo_root === churn)).toBe(false);
    expect(callsFor(kept)).toBe(1);

    offset = 468_000;
    const secondChurn = await post<{ id: string }>('/workspaces', { root: churn, name: 'churn-incomplete-2' });
    expect(secondChurn.code).toBe(0);
    visibleWorkspaceIds.add(secondChurn.data.id);
    expect((await listedAt(churnWorktree))?.path).toBe(churnWorktree);
    expect(callsFor(churn)).toBe(2);
    expect(callsFor(kept)).toBe(1);
  });

  it('reconciles unregistered workspace size jobs during incomplete scans while keeping registered ones', async () => {
    const bad = await createRepo('size-incomplete-bad');
    const stale = await createRepo('size-incomplete-stale');
    const live = await createRepo('size-incomplete-live');
    const badPath = join(fixture.scratch, 'size-incomplete-bad-wt');
    const livePath = join(fixture.scratch, 'size-incomplete-live-wt');
    gitOutput(bad, 'worktree', 'add', '-q', '-b', 'size-incomplete-bad', badPath);
    gitOutput(live, 'worktree', 'add', '-q', '-b', 'size-incomplete-live', livePath);
    const stalePaths: string[] = [];
    for (let i = 0; i < WORKTREE_SIZE_CONCURRENCY; i++) {
      const path = join(fixture.scratch, `size-incomplete-stale-${i}`);
      stalePaths.push(path);
      gitOutput(stale, 'worktree', 'add', '-q', '-b', `size-incomplete-stale-${i}`, path);
    }
    const badWorkspace = await post<{ id: string }>('/workspaces', { root: bad, name: 'size-incomplete-bad' });
    const staleWorkspace = await post<{ id: string }>('/workspaces', { root: stale, name: 'size-incomplete-stale' });
    const liveWorkspace = await post<{ id: string }>('/workspaces', { root: live, name: 'size-incomplete-live' });
    expect(badWorkspace.code).toBe(0);
    expect(staleWorkspace.code).toBe(0);
    expect(liveWorkspace.code).toBe(0);
    const { visibleWorkspaceIds, listWorktrees, listedAt } = scopedWorktrees([
      badWorkspace.data.id,
      staleWorkspace.data.id,
      liveWorkspace.data.id,
    ]);

    const realNow = Date.now.bind(Date);
    let offset = 470_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const staleSet = new Set(stalePaths);
    const held = new Set([badPath, ...stalePaths]);
    const firstWaveStarted = withResolvers();
    const waiters = new Map<string, () => void>();
    const started: string[] = [];
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !held.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      const cwd = options.cwd;
      started.push(cwd);
      if (started.length === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      await new Promise<void>((resolve) => waiters.set(cwd, resolve));
      return realSpawn.call(this, command, args, options);
    });
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    let badOffline = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (badOffline && resolve(path) === join(bad, '.git')) {
        throw Object.assign(new Error('offline workspace root'), { code: 'EIO' });
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      for (const wake of waiters.values()) wake();
      waiters.clear();
      lstatSpy.mockRestore();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    await listWorktrees();
    await firstWaveStarted.promise;
    expect(started.toSorted()).toEqual([badPath, stalePaths[0]!, stalePaths[1]!].toSorted());

    badOffline = true;
    offset = 471_000;
    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${staleWorkspace.data.id}`);
    expect(deleted.code).toBe(0);
    visibleWorkspaceIds.delete(staleWorkspace.data.id);
    const incomplete = await listWorktrees();
    expect(incomplete.items.some((item) => item.repo_root === stale)).toBe(false);

    for (const cwd of [badPath, stalePaths[0]!, stalePaths[1]!]) waiters.get(cwd)?.();
    offset = 472_000;
    await eventually(async () => {
      expect((await listedAt(livePath))?.size_status).toBe('ready');
    });
    expect(started.filter((cwd) => staleSet.has(cwd))).toHaveLength(2);
    expect(started.filter((cwd) => cwd === badPath)).toHaveLength(1);

    badOffline = false;
    offset = 473_000;
    expect((await listedAt(badPath))?.size_status).toBe('ready');
    expect(started.filter((cwd) => cwd === badPath)).toHaveLength(1);
  });

  it('skips size jobs from superseded inventory flights after workspace deletion', async () => {
    const stale = await createRepo('size-superseded-stale');
    const live = await createRepo('size-superseded-live');
    const livePath = join(fixture.scratch, 'size-superseded-live-wt');
    gitOutput(live, 'worktree', 'add', '-q', '-b', 'size-superseded-live', livePath);
    const stalePaths: string[] = [];
    for (let i = 0; i < WORKTREE_SIZE_CONCURRENCY; i++) {
      const path = join(fixture.scratch, `size-superseded-stale-${i}`);
      stalePaths.push(path);
      gitOutput(stale, 'worktree', 'add', '-q', '-b', `size-superseded-stale-${i}`, path);
    }
    const staleWorkspace = await post<{ id: string }>('/workspaces', { root: stale, name: 'size-superseded-stale' });
    const liveWorkspace = await post<{ id: string }>('/workspaces', { root: live, name: 'size-superseded-live' });
    expect(staleWorkspace.code).toBe(0);
    expect(liveWorkspace.code).toBe(0);
    const { visibleWorkspaceIds, listWorktrees, listedAt } = scopedWorktrees([
      staleWorkspace.data.id,
      liveWorkspace.data.id,
    ]);

    const realNow = Date.now.bind(Date);
    let offset = 475_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const staleListStarted = withResolvers();
    const releaseStaleList = withResolvers();
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (resolve(cwd) === resolve(stale)) {
        staleListStarted.resolve();
        await releaseStaleList.promise;
      }
      return originalList(cwd);
    });
    const realSpawn = HostProcessService.prototype.spawn;
    const staleSet = new Set(stalePaths);
    const staleDuCwds: string[] = [];
    const staleDuWaiters: (() => void)[] = [];
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !staleSet.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      staleDuCwds.push(options.cwd);
      await new Promise<void>((resolve) => staleDuWaiters.push(resolve));
      return realSpawn.call(this, command, args, options);
    });
    onTestFinished(() => {
      releaseStaleList.resolve();
      for (const wake of staleDuWaiters.splice(0)) wake();
      spawnSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
    });

    const flightA = listWorktrees();
    await staleListStarted.promise;

    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${staleWorkspace.data.id}`);
    expect(deleted.code).toBe(0);
    visibleWorkspaceIds.delete(staleWorkspace.data.id);
    offset = 476_000;
    const flightB = await listWorktrees();
    expect(flightB.items.some((item) => item.repo_root === stale)).toBe(false);
    await eventually(async () => {
      expect((await listedAt(livePath))?.size_status).toBe('ready');
    });

    releaseStaleList.resolve();
    const staleResult = await flightA;
    expect(staleResult.items.filter((item) => item.repo_root === stale)).toHaveLength(WORKTREE_SIZE_CONCURRENCY);
    expect(staleDuCwds).toEqual([]);

    offset = 478_000;
    const liveSecondPath = join(fixture.scratch, 'size-superseded-live-second');
    gitOutput(live, 'worktree', 'add', '-q', '-b', 'size-superseded-live-second', liveSecondPath);
    await eventually(async () => {
      expect((await listedAt(liveSecondPath))?.size_status).toBe('ready');
    });
    expect(staleDuCwds).toEqual([]);
  });

  it('drops stale size jobs when an incomplete scan lists an empty replacement repository', async () => {
    const repoOld = await createRepo('size-empty-scan-old');
    const repoNew = await createRepo('size-empty-scan-new');
    const bad = await createRepo('size-empty-scan-bad');
    const live = await createRepo('size-empty-scan-live');
    const primary = join(fixture.scratch, 'size-empty-scan-primary');
    const badPath = join(fixture.scratch, 'size-empty-scan-bad-wt');
    const livePath = join(fixture.scratch, 'size-empty-scan-live-wt');
    gitOutput(repoOld, 'worktree', 'add', '-q', '-b', 'size-empty-scan-primary', primary);
    gitOutput(bad, 'worktree', 'add', '-q', '-b', 'size-empty-scan-bad', badPath);
    gitOutput(live, 'worktree', 'add', '-q', '-b', 'size-empty-scan-live', livePath);
    const stalePaths: string[] = [];
    for (let i = 0; i < WORKTREE_SIZE_CONCURRENCY; i++) {
      const path = join(fixture.scratch, `size-empty-scan-stale-${i}`);
      stalePaths.push(path);
      gitOutput(repoOld, 'worktree', 'add', '-q', '-b', `size-empty-scan-stale-${i}`, path);
    }
    const badWorkspace = await post<{ id: string }>('/workspaces', { root: bad });
    const primaryWorkspace = await post<{ id: string }>('/workspaces', { root: primary });
    const liveWorkspace = await post<{ id: string }>('/workspaces', { root: live });
    expect(badWorkspace.code).toBe(0);
    expect(primaryWorkspace.code).toBe(0);
    expect(liveWorkspace.code).toBe(0);
    const { listWorktrees, listedAt } = scopedWorktrees([
      badWorkspace.data.id,
      primaryWorkspace.data.id,
      liveWorkspace.data.id,
    ]);

    const realNow = Date.now.bind(Date);
    let offset = 480_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const staleSet = new Set(stalePaths);
    const held = new Set([badPath, ...stalePaths]);
    const firstWaveStarted = withResolvers();
    const waiters = new Map<string, () => void>();
    const started: string[] = [];
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || !held.has(options.cwd)) {
        return realSpawn.call(this, command, args, options);
      }
      const cwd = options.cwd;
      started.push(cwd);
      if (started.length === WORKTREE_SIZE_CONCURRENCY) firstWaveStarted.resolve();
      await new Promise<void>((resolve) => waiters.set(cwd, resolve));
      return realSpawn.call(this, command, args, options);
    });
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    let badOffline = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (badOffline && resolve(path) === join(bad, '.git')) {
        throw Object.assign(new Error('offline workspace root'), { code: 'EIO' });
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      for (const wake of waiters.values()) wake();
      waiters.clear();
      lstatSpy.mockRestore();
      spawnSpy.mockRestore();
      clock.mockRestore();
    });

    await listWorktrees();
    await firstWaveStarted.promise;
    expect(started.toSorted()).toEqual([badPath, stalePaths[0]!, stalePaths[1]!].toSorted());

    await writeFile(join(primary, '.git'), `gitdir: ${join(repoNew, '.git')}\n`);
    badOffline = true;
    offset = 481_000;
    const incomplete = await listWorktrees();
    expect(incomplete.items.some((item) => item.workspace_id === primaryWorkspace.data.id)).toBe(false);
    expect(incomplete.items.some((item) => item.path === badPath)).toBe(false);

    for (const cwd of stalePaths.slice(0, 2)) waiters.get(cwd)?.();
    offset = 482_000;
    await eventually(async () => {
      expect((await listedAt(livePath))?.size_status).toBe('ready');
    });
    expect(started.filter((cwd) => staleSet.has(cwd))).toHaveLength(2);
    expect(started.filter((cwd) => cwd === badPath)).toHaveLength(1);

    badOffline = false;
    offset = 483_000;
    waiters.get(badPath)?.();
    await eventually(async () => {
      expect((await listedAt(badPath))?.size_status).toBe('ready');
    });
    expect(started.filter((cwd) => cwd === badPath)).toHaveLength(1);
  });

  it('rescans a mixed snapshot when a watched root gains a checkout during repository revalidation', async () => {
    const plainRoot = join(fixture.scratch, 'ttl-watched-after-repos-root');
    const plainSeed = await createRepo('ttl-watched-after-repos-seed');
    const plainWorktree = join(fixture.scratch, 'ttl-watched-after-repos-wt');
    const cachedRepo = await createRepo('ttl-watched-after-repos-cached');
    const cachedWorktree = join(fixture.scratch, 'ttl-watched-after-repos-cached-wt');
    gitOutput(cachedRepo, 'worktree', 'add', '-q', '-b', 'ttl-watched-cached', cachedWorktree);
    await mkdir(plainRoot);
    const plainWorkspace = await post<{ id: string }>('/workspaces', { root: plainRoot });
    const cachedWorkspace = await post<{ id: string }>('/workspaces', { root: cachedRepo });
    expect(plainWorkspace.code).toBe(0);
    expect(cachedWorkspace.code).toBe(0);
    const { listWorktrees, listedAt } = scopedWorktrees([
      plainWorkspace.data.id,
      cachedWorkspace.data.id,
    ]);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 486_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const cachedMarkerHeld = withResolvers();
    const releaseCachedMarker = withResolvers();
    let holdCachedMarker = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdCachedMarker && resolve(path) === cachedWorktree) {
        holdCachedMarker = false;
        cachedMarkerHeld.resolve();
        await releaseCachedMarker.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseCachedMarker.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }) =>
      page.items
        .filter(
          (item) => item.workspace_id === plainWorkspace.data.id || item.workspace_id === cachedWorkspace.data.id,
        )
        .map((item) => item.path)
        .toSorted();

    expect(mine(await listWorktrees())).toEqual([cachedWorktree]);
    await eventually(async () => {
      expect((await listedAt(cachedWorktree))?.size_status).toBe('ready');
    });
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === cachedRepo)).toHaveLength(1);

    holdCachedMarker = true;
    offset = 486_500;
    const pending = listWorktrees();
    pending.catch(() => undefined);
    await cachedMarkerHeld.promise;

    gitOutput(fixture.scratch, 'clone', '-q', plainSeed, plainRoot);
    gitOutput(plainRoot, 'worktree', 'add', '-q', '-b', 'ttl-watched-plain', plainWorktree);
    releaseCachedMarker.resolve();

    expect(mine(await pending)).toEqual([cachedWorktree, plainWorktree].toSorted());
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === cachedRepo)).toHaveLength(1);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === plainRoot)).toHaveLength(1);

    offset = 487_000;
    expect(mine(await listWorktrees())).toEqual([cachedWorktree, plainWorktree].toSorted());
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === cachedRepo)).toHaveLength(1);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === plainRoot)).toHaveLength(1);
  });

  it('does not retain source roots for repositories that stay marker-unstable without a cached listing', async () => {
    const repo = await createRepo('unstable-source-roots-repo');
    const worktree = join(fixture.scratch, 'unstable-source-roots-wt');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'unstable-source-wt', worktree);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'unstable-source-roots' });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    let repoListCalls = 0;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (resolve(cwd) === resolve(repo)) {
        repoListCalls += 1;
        if (repoListCalls <= 3) {
          const dotGit = join(worktree, '.git');
          const pointer = await readFile(dotGit, 'utf8');
          await writeFile(dotGit, `${pointer}\n`);
        }
      }
      return listing;
    });
    interface InventoryInternals {
      repoListings: Map<string, unknown>;
      repoSourceRoots: Map<string, ReadonlySet<string>>;
      pruneRepoListings(
        current: readonly unknown[],
        registeredRoots?: ReadonlySet<string>,
        resolvedRepoKeys?: ReadonlyMap<string, string | undefined>,
      ): void;
    }
    const inventoryProto = WorktreeInventory.prototype as unknown as InventoryInternals;
    const originalPrune = inventoryProto.pruneRepoListings;
    let inventory: InventoryInternals | undefined;
    const pruneSpy = vi.spyOn(inventoryProto, 'pruneRepoListings').mockImplementation(function (
      this: WorktreeInventory,
      current,
      registeredRoots,
      resolvedRepoKeys,
    ) {
      inventory = this as unknown as InventoryInternals;
      originalPrune.call(this, current, registeredRoots, resolvedRepoKeys);
    });
    const realNow = Date.now.bind(Date);
    let offset = 492_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      pruneSpy.mockRestore();
      listSpy.mockRestore();
    });

    const listed = await listWorktrees();
    expect(listed.items.filter((item) => item.repo_root === repo).map((item) => item.path)).toEqual([worktree]);
    expect(repoListCalls).toBe(3);
    expect(inventory?.repoListings.has(repo)).toBe(false);
    expect(inventory?.repoSourceRoots.has(repo)).toBe(false);

    offset = 495_000;
    const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${workspace.data.id}`);
    expect(deleted.code).toBe(0);
    expect((await listWorktrees()).items.some((item) => item.repo_root === repo)).toBe(false);
    expect(inventory?.repoSourceRoots.has(repo)).toBe(false);
  });

  it('revalidates mixed snapshot repositories when a watched root probe blocks cache reuse', async () => {
    const plainRoot = join(fixture.scratch, 'ttl-mixed-watched-root');
    await mkdir(plainRoot);
    const cachedRepo = await createRepo('ttl-mixed-cached-repo');
    const cachedWorktree = join(fixture.scratch, 'ttl-mixed-cached-wt');
    const addedWorktree = join(fixture.scratch, 'ttl-mixed-added-wt');
    gitOutput(cachedRepo, 'worktree', 'add', '-q', '-b', 'ttl-mixed-cached', cachedWorktree);
    const plainWorkspace = await post<{ id: string }>('/workspaces', { root: plainRoot });
    const cachedWorkspace = await post<{ id: string }>('/workspaces', { root: cachedRepo });
    expect(plainWorkspace.code).toBe(0);
    expect(cachedWorkspace.code).toBe(0);
    const { worktrees, listWorktrees, listedAt } = scopedWorktrees([
      plainWorkspace.data.id,
      cachedWorkspace.data.id,
    ]);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 498_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const plainMarker = resolve(plainRoot, '.git');
    const watchedProbeHeld = withResolvers();
    const releaseWatchedProbe = withResolvers();
    let holdWatchedProbe = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdWatchedProbe && resolve(path) === plainMarker) {
        holdWatchedProbe = false;
        watchedProbeHeld.resolve();
        await releaseWatchedProbe.promise;
      }
      return originalLstat(path);
    });
    let reposCheckEntered = false;
    const reposChecked = withResolvers();
    const releaseReposChecked = withResolvers();
    onTestFinished(() => {
      releaseReposChecked.resolve();
      releaseWatchedProbe.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }) =>
      page.items
        .filter((item) => item.repo_root === cachedRepo)
        .map((item) => item.path)
        .toSorted();
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === cachedRepo).length;

    expect(mine(await listWorktrees())).toEqual([cachedWorktree]);
    await eventually(async () => {
      expect((await listedAt(cachedWorktree))?.size_status).toBe('ready');
    });
    expect(repoCalls()).toBe(1);

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const reposSpy = vi.spyOn(inventoryProto, 'sampleCachedRepoGeneration').mockImplementation(async function (
      this: WorktreeInventory,
      ref,
      cached,
    ) {
      if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
      reposCheckEntered = true;
      const result = await originalSample.call(this, ref, cached);
      reposChecked.resolve();
      await releaseReposChecked.promise;
      return result;
    });
    onTestFinished(() => reposSpy.mockRestore());
    holdWatchedProbe = true;
    offset = 498_500;
    const pending = listWorktrees();
    pending.catch(() => undefined);
    await watchedProbeHeld.promise;
    if (reposCheckEntered) await reposChecked.promise;

    gitOutput(cachedRepo, 'worktree', 'add', '-q', '-b', 'ttl-mixed-added', addedWorktree);
    releaseReposChecked.resolve();
    releaseWatchedProbe.resolve();

    expect(mine(await pending)).toEqual([cachedWorktree, addedWorktree].toSorted());
    expect(repoCalls()).toBe(2);

    offset = 499_000;
    expect(mine(await listWorktrees())).toEqual([cachedWorktree, addedWorktree].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('rescans when a watched root gains a checkout while another root is still resolving', async () => {
    const plainRoot = join(fixture.scratch, 'resolve-race-plain-root');
    const plainSeed = await createRepo('resolve-race-plain-seed');
    const plainWorktree = join(fixture.scratch, 'resolve-race-plain-wt');
    const slowRepo = await createRepo('resolve-race-slow-repo');
    const slowWorktree = join(fixture.scratch, 'resolve-race-slow-wt');
    gitOutput(slowRepo, 'worktree', 'add', '-q', '-b', 'resolve-race-slow', slowWorktree);
    await mkdir(plainRoot);
    const plainWorkspace = await post<{ id: string }>('/workspaces', { root: plainRoot });
    const slowWorkspace = await post<{ id: string }>('/workspaces', { root: slowRepo });
    expect(plainWorkspace.code).toBe(0);
    expect(slowWorkspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 502_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const plainMarker = resolve(plainRoot, '.git');
    const slowHead = resolve(slowRepo, '.git', 'HEAD');
    const plainProbed = withResolvers();
    const slowResolveHeld = withResolvers();
    const releaseSlowResolve = withResolvers();
    let plainSeen = false;
    let slowHeld = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const resolved = resolve(path);
      if (!plainSeen && resolved === plainMarker) {
        plainSeen = true;
        plainProbed.resolve();
      }
      if (!slowHeld && resolved === slowHead) {
        slowHeld = true;
        slowResolveHeld.resolve();
        await releaseSlowResolve.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(() => {
      releaseSlowResolve.resolve();
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
    });
    const mine = (page: { items: WorktreeWire[] }) =>
      page.items
        .filter(
          (item) => item.workspace_id === plainWorkspace.data.id || item.workspace_id === slowWorkspace.data.id,
        )
        .map((item) => item.path)
        .toSorted();
    const expected = [plainWorktree, slowWorktree].toSorted();

    const pending = listWorktrees();
    pending.catch(() => undefined);
    await slowResolveHeld.promise;
    await plainProbed.promise;

    gitOutput(fixture.scratch, 'clone', '-q', plainSeed, plainRoot);
    gitOutput(plainRoot, 'worktree', 'add', '-q', '-b', 'resolve-race-plain', plainWorktree);
    releaseSlowResolve.resolve();

    expect(mine(await pending)).toEqual(expected);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === slowRepo)).toHaveLength(1);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === plainRoot)).toHaveLength(1);

    offset = 502_500;
    expect(mine(await listWorktrees())).toEqual(expected);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === slowRepo)).toHaveLength(1);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === plainRoot)).toHaveLength(1);
  });

  it('rechecks repository generation after the final stamp await in an expired scan', async () => {
    const root = await createRepo('final-stamp-await');
    const projects = fixture.server.core.accessor.get(IProjectService);
    const cliProject = await projects.create({ root, name: 'final-stamp-cli', clientKind: 'cli' });
    const linked = join(fixture.scratch, 'final-stamp-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'final-stamp-initial', linked);
    const desktopProject = await projects.create({
      root: linked,
      name: 'final-stamp-desktop',
      clientKind: 'desktop',
    });
    const added = join(fixture.scratch, 'final-stamp-added');

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const realNow = Date.now.bind(Date);
    let offset = 504_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      await worktrees.close();
    });
    const linkedCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === linked).length;
    const desktopPaths = async (): Promise<string[]> => {
      const page = await worktrees.inventory.list(
        false,
        { clientKind: 'desktop', visibleWorkspaceIds: new Set([desktopProject.id]) },
        true,
      );
      return page.items
        .filter((item) => item.repo_root === root)
        .map((item) => item.path)
        .toSorted();
    };

    expect(await desktopPaths()).toEqual([linked]);
    expect(linkedCalls()).toBe(1);

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
      sourceMarkerStamp(checkoutRoot: string): Promise<string>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const originalSourceStamp = inventoryProto.sourceMarkerStamp;
    let insideSample = 0;
    let holdFinalStamps = false;
    const finalSourceStampHeld = withResolvers();
    const releaseFinalSourceStamp = withResolvers();

    const sampleSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        insideSample += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideSample -= 1;
        }
      });
    const sourceStampSpy = vi
      .spyOn(inventoryProto, 'sourceMarkerStamp')
      .mockImplementation(async function (this: WorktreeInventory, checkoutRoot: string) {
        const stamp = await originalSourceStamp.call(this, checkoutRoot);
        if (
          holdFinalStamps &&
          this === worktrees.inventory &&
          insideSample > 0 &&
          resolve(checkoutRoot) === linked
        ) {
          holdFinalStamps = false;
          finalSourceStampHeld.resolve();
          await releaseFinalSourceStamp.promise;
        }
        return stamp;
      });
    onTestFinished(() => {
      releaseFinalSourceStamp.resolve();
      sampleSpy.mockRestore();
      sourceStampSpy.mockRestore();
    });

    holdFinalStamps = true;
    offset = 506_500;
    const pendingDesktop = desktopPaths();
    pendingDesktop.catch(() => undefined);
    await finalSourceStampHeld.promise;

    gitOutput(root, 'worktree', 'add', '-q', '-b', 'final-stamp-added', added);
    const unfiltered = await worktrees.inventory.list(
      false,
      { visibleWorkspaceIds: new Set([cliProject.id, desktopProject.id]) },
      true,
    );
    expect(unfiltered.items.filter((item) => item.repo_root === root).map((item) => item.path).toSorted()).toEqual(
      [added, linked].toSorted(),
    );

    releaseFinalSourceStamp.resolve();
    expect(await pendingDesktop).toEqual([added, linked].toSorted());
    expect(linkedCalls()).toBe(2);

    offset = 507_000;
    expect(await desktopPaths()).toEqual([added, linked].toSorted());
    expect(linkedCalls()).toBe(2);
  });

  it('rescans a TTL snapshot when a workspace primary changes during dependency validation', async () => {
    const first = await createRepo('ttl-registry-first');
    const second = await createRepo('ttl-registry-second');
    const firstWorktree = join(fixture.scratch, 'ttl-registry-first-wt');
    const secondWorktree = join(fixture.scratch, 'ttl-registry-second-wt');
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'ttl-registry-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'ttl-registry-second', secondWorktree);
    const workspace = await post<{ id: string }>('/workspaces', {
      root: first,
      name: 'ttl-registry-swap',
      additional_dirs: [second],
    });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const realNow = Date.now.bind(Date);
    let offset = 508_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => item.path);

    expect(await paths()).toEqual([firstWorktree]);

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      snapshotDependenciesChanged(snapshot: unknown): Promise<boolean>;
    };
    const originalDepsChanged = inventoryProto.snapshotDependenciesChanged;
    const depsHeld = withResolvers();
    const releaseDeps = withResolvers();
    let holdDeps = true;
    const reposSpy = vi.spyOn(inventoryProto, 'snapshotDependenciesChanged').mockImplementation(async function (
      this: WorktreeInventory,
      snapshot,
    ) {
      if (holdDeps && this === worktrees.inventory) {
        holdDeps = false;
        depsHeld.resolve();
        await releaseDeps.promise;
      }
      return originalDepsChanged.call(this, snapshot);
    });
    onTestFinished(() => {
      releaseDeps.resolve();
      reposSpy.mockRestore();
    });

    offset = 508_500;
    const pending = paths();
    pending.catch(() => undefined);
    await depsHeld.promise;

    const promoted = await post<{ root: string }>(`/workspaces/${workspace.data.id}/primary`, { path: second });
    expect(promoted.code).toBe(0);
    releaseDeps.resolve();

    expect(await pending).toEqual([secondWorktree]);
    offset = 509_000;
    expect(await paths()).toEqual([secondWorktree]);
  });

  it('declines an in-flight snapshot when a workspace primary changes while waiting for the flight', async () => {
    const first = await createRepo('flight-registry-first');
    const second = await createRepo('flight-registry-second');
    const firstWorktree = join(fixture.scratch, 'flight-registry-first-wt');
    const secondWorktree = join(fixture.scratch, 'flight-registry-second-wt');
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'flight-registry-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'flight-registry-second', secondWorktree);
    const workspace = await post<{ id: string }>('/workspaces', {
      root: first,
      name: 'flight-registry-swap',
      additional_dirs: [second],
    });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const realNow = Date.now.bind(Date);
    let offset = 510_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => item.path);

    expect(await paths()).toEqual([firstWorktree]);

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      projectRoots(
        filter?: { visibleWorkspaceIds?: ReadonlySet<string> },
        projects?: readonly unknown[],
      ): Promise<ReadonlyMap<string, unknown>>;
    };
    const originalProjectRoots = inventoryProto.projectRoots;
    const joinerRootsSampled = withResolvers();
    const releaseJoinerRoots = withResolvers();
    let holdJoinerRoots = false;
    const rootsSpy = vi.spyOn(inventoryProto, 'projectRoots').mockImplementation(async function (
      this: WorktreeInventory,
      filterArg,
      projectsArg,
    ) {
      const roots = await originalProjectRoots.call(this, filterArg, projectsArg);
      if (holdJoinerRoots && this === worktrees.inventory && projectsArg === undefined) {
        holdJoinerRoots = false;
        joinerRootsSampled.resolve();
        await releaseJoinerRoots.promise;
      }
      return roots;
    });
    const firstListHeld = withResolvers();
    const releaseFirstList = withResolvers();
    let holdFirstList = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (holdFirstList && resolve(cwd) === first) {
        holdFirstList = false;
        firstListHeld.resolve();
        await releaseFirstList.promise;
      }
      return originalList(cwd);
    });
    onTestFinished(async () => {
      releaseJoinerRoots.resolve();
      releaseFirstList.resolve();
      rootsSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });

    worktrees.inventory.invalidate();
    offset = 512_500;
    const flight = paths();
    flight.catch(() => undefined);
    await firstListHeld.promise;

    holdJoinerRoots = true;
    const joiner = paths();
    joiner.catch(() => undefined);
    await joinerRootsSampled.promise;

    const promoted = await post<{ root: string }>(`/workspaces/${workspace.data.id}/primary`, { path: second });
    expect(promoted.code).toBe(0);
    releaseJoinerRoots.resolve();
    releaseFirstList.resolve();

    expect(await flight).toEqual([firstWorktree]);
    expect(await joiner).toEqual([secondWorktree]);

    offset = 513_000;
    expect(await paths()).toEqual([secondWorktree]);
  });

  it('rescans a warmed two-repository snapshot when the first repo gains a worktree while the second repo probe blocks', async () => {
    const repoA = await createRepo('same-kind-ttl-repo-a');
    const repoB = await createRepo('same-kind-ttl-repo-b');
    const firstA = join(fixture.scratch, 'same-kind-ttl-a-first');
    const addedA = join(fixture.scratch, 'same-kind-ttl-a-added');
    const firstB = join(fixture.scratch, 'same-kind-ttl-b-first');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'same-kind-a-first', firstA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'same-kind-b-first', firstB);
    const workspaceA = await post<{ id: string }>('/workspaces', { root: repoA, name: 'same-kind-ttl-a' });
    const workspaceB = await post<{ id: string }>('/workspaces', { root: repoB, name: 'same-kind-ttl-b' });
    expect(workspaceA.code).toBe(0);
    expect(workspaceB.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 520_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const filter = { visibleWorkspaceIds: new Set([workspaceA.data.id, workspaceB.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repoA || item.repo_root === repoB)
        .map((item) => item.path)
        .toSorted();
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    expect(await paths()).toEqual([firstA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(1);
    expect(callsFor(repoB)).toBe(1);

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const firstValidated = withResolvers();
    let added = false;
    const revalidateSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        const result = await originalSample.call(this, ref, cached);
        if (!added && this === worktrees.inventory && resolve(ref.key) === repoA) firstValidated.resolve();
        return result;
      });
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalReaddir = hostFs.readdir.bind(hostFs);
    const secondProbeHeld = withResolvers();
    const releaseSecondProbe = withResolvers();
    const bWorktreesDir = resolve(repoB, '.git', 'worktrees');
    let holdSecond = false;
    const readdirSpy = vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      if (holdSecond && resolve(path) === bWorktreesDir) {
        holdSecond = false;
        secondProbeHeld.resolve();
        await releaseSecondProbe.promise;
      }
      return originalReaddir(path);
    });
    onTestFinished(async () => {
      releaseSecondProbe.resolve();
      revalidateSpy.mockRestore();
      readdirSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });

    holdSecond = true;
    offset = 520_500;
    const pending = paths();
    pending.catch(() => undefined);
    await secondProbeHeld.promise;
    await firstValidated.promise;

    added = true;
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'same-kind-a-added', addedA);
    releaseSecondProbe.resolve();

    expect(await pending).toEqual([firstA, addedA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(2);
    expect(callsFor(repoB)).toBe(1);

    offset = 521_000;
    expect(await paths()).toEqual([firstA, addedA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(2);
    expect(callsFor(repoB)).toBe(1);
  });

  it('rescans a warmed two-watched-root snapshot when the first root gains a checkout while the second root probe blocks', async () => {
    const plainA = join(fixture.scratch, 'same-kind-watched-a');
    const plainB = join(fixture.scratch, 'same-kind-watched-b');
    const seedA = await createRepo('same-kind-watched-a-seed');
    const worktreeA = join(fixture.scratch, 'same-kind-watched-a-wt');
    await mkdir(plainA);
    await mkdir(plainB);
    const workspaceA = await post<{ id: string }>('/workspaces', { root: plainA, name: 'same-kind-watched-a' });
    const workspaceB = await post<{ id: string }>('/workspaces', { root: plainB, name: 'same-kind-watched-b' });
    expect(workspaceA.code).toBe(0);
    expect(workspaceB.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 530_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const filter = { visibleWorkspaceIds: new Set([workspaceA.data.id, workspaceB.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspaceA.data.id || item.workspace_id === workspaceB.data.id)
        .map((item) => item.path);

    expect(await paths()).toEqual([]);

    const inventoryProto = WorktreeInventory.prototype as unknown as {
      watchedRootStamp(root: string): Promise<string>;
      resolveRepo(root: string): Promise<unknown>;
    };
    const originalWatchedStamp = inventoryProto.watchedRootStamp;
    const originalResolveRepo = inventoryProto.resolveRepo;
    const firstValidated = withResolvers();
    let cloned = false;
    const notifyFirstChecked = (self: WorktreeInventory, root: string) => {
      if (!cloned && self === worktrees.inventory && resolve(root) === plainA) firstValidated.resolve();
    };
    const stampSpy = vi
      .spyOn(inventoryProto, 'watchedRootStamp')
      .mockImplementation(async function (this: WorktreeInventory, root: string) {
        const stamp = await originalWatchedStamp.call(this, root);
        notifyFirstChecked(this, root);
        return stamp;
      });
    const resolveSpy = vi
      .spyOn(inventoryProto, 'resolveRepo')
      .mockImplementation(async function (this: WorktreeInventory, root: string) {
        const resolution = await originalResolveRepo.call(this, root);
        notifyFirstChecked(this, root);
        return resolution;
      });
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const markerB = resolve(plainB, '.git');
    const secondHeld = withResolvers();
    const releaseSecond = withResolvers();
    let holdSecond = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      if (holdSecond && resolve(path) === markerB) {
        holdSecond = false;
        secondHeld.resolve();
        await releaseSecond.promise;
      }
      return originalLstat(path);
    });
    onTestFinished(async () => {
      releaseSecond.resolve();
      stampSpy.mockRestore();
      resolveSpy.mockRestore();
      lstatSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });

    holdSecond = true;
    offset = 530_500;
    const pending = paths();
    pending.catch(() => undefined);
    await secondHeld.promise;
    await firstValidated.promise;

    cloned = true;
    gitOutput(fixture.scratch, 'clone', '-q', seedA, plainA);
    gitOutput(plainA, 'worktree', 'add', '-q', '-b', 'same-kind-watched-a', worktreeA);
    releaseSecond.resolve();

    expect(await pending).toEqual([worktreeA]);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === plainA)).toHaveLength(1);

    offset = 531_000;
    expect(await paths()).toEqual([worktreeA]);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === plainA)).toHaveLength(1);
  });

  it('evicts superseded repository listings when a registered checkout is repointed during incomplete scans', async () => {
    const kept = await createRepo('repoint-incomplete-kept');
    const first = await createRepo('repoint-incomplete-first');
    const second = await createRepo('repoint-incomplete-second');
    const bad = join(fixture.scratch, 'repoint-incomplete-bad');
    const keptWorktree = join(fixture.scratch, 'repoint-incomplete-kept-wt');
    const checkout = join(fixture.scratch, 'repoint-incomplete-checkout');
    const secondCheckout = join(fixture.scratch, 'repoint-incomplete-second-checkout');
    await mkdir(bad);
    gitOutput(kept, 'worktree', 'add', '-q', '-b', 'repoint-kept', keptWorktree);
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'repoint-first', checkout);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'repoint-second', secondCheckout);

    const keptWorkspace = await post<{ id: string }>('/workspaces', { root: kept, name: 'repoint-incomplete-kept' });
    const badWorkspace = await post<{ id: string }>('/workspaces', { root: bad, name: 'repoint-incomplete-bad' });
    const churnWorkspace = await post<{ id: string }>('/workspaces', { root: checkout, name: 'repoint-incomplete-churn' });
    expect(keptWorkspace.code).toBe(0);
    expect(badWorkspace.code).toBe(0);
    expect(churnWorkspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const internals = worktrees.inventory as unknown as {
      repoListings: Map<string, unknown>;
      repoSourceRoots: Map<string, ReadonlySet<string>>;
    };
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    let failCheckout = false;
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const resolved = resolve(path);
      if (resolved === join(bad, '.git') || (failCheckout && resolved === join(checkout, '.git'))) {
        throw Object.assign(new Error('offline workspace root'), { code: 'EIO' });
      }
      return originalLstat(path);
    });
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 540_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      await worktrees.close();
    });
    const filter = {
      visibleWorkspaceIds: new Set([keptWorkspace.data.id, badWorkspace.data.id, churnWorkspace.data.id]),
    };
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    const initial = await worktrees.inventory.list(false, filter, true);
    expect(initial.items.some((item) => item.path === checkout && item.repo_root === first)).toBe(true);
    expect(callsFor(checkout)).toBe(1);
    expect(callsFor(kept)).toBe(1);
    expect(internals.repoListings.has(first)).toBe(true);

    offset = 541_000;
    const secondMetadata = join(second, '.git', 'worktrees', 'repoint-incomplete-second-checkout');
    await writeFile(join(secondMetadata, 'gitdir'), `${join(checkout, '.git')}\n`);
    await writeFile(join(checkout, '.git'), `gitdir: ${secondMetadata}\n`);
    const repointed = await worktrees.inventory.list(false, filter, true);
    expect(repointed.items.some((item) => item.path === checkout && item.repo_root === second)).toBe(true);
    expect(callsFor(checkout)).toBe(2);
    expect(callsFor(kept)).toBe(1);
    expect(internals.repoListings.has(second)).toBe(true);
    expect(internals.repoListings.has(first)).toBe(false);
    expect(internals.repoSourceRoots.has(first)).toBe(false);

    offset = 542_000;
    failCheckout = true;
    await worktrees.inventory.list(false, filter, true);
    expect(internals.repoListings.has(second)).toBe(true);

    offset = 543_000;
    failCheckout = false;
    const recovered = await worktrees.inventory.list(false, filter, true);
    expect(recovered.items.some((item) => item.path === checkout && item.repo_root === second)).toBe(true);
    expect(callsFor(checkout)).toBe(2);
    expect(callsFor(kept)).toBe(1);
    expect(internals.repoListings.has(first)).toBe(false);
  });

  it('fingerprints linked HEAD contents when branch switches preserve metadata stamps', async () => {
    const root = await createRepo('coarse-head-main');
    const linked = join(fixture.scratch, 'coarse-head-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'alpha', linked);
    gitOutput(root, 'branch', 'bravo');
    const workspace = await post<{ id: string }>('/workspaces', { root: linked });
    expect(workspace.code).toBe(0);
    const { listedAt } = scopedWorktrees([workspace.data.id]);

    const headPath = join(root, '.git', 'worktrees', 'coarse-head-linked', 'HEAD');
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return resolve(path) === headPath ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 550_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
    });
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === linked).length;
    const branchOf = async () => (await listedAt(linked))?.branch;

    expect(await branchOf()).toBe('alpha');
    expect(calls()).toBe(1);

    offset = 550_500;
    expect(await branchOf()).toBe('alpha');
    expect(calls()).toBe(1);

    await writeFile(headPath, 'ref: refs/heads/bravo\n');
    expect(await branchOf()).toBe('bravo');
    expect(calls()).toBe(2);

    offset = 552_000;
    await writeFile(headPath, 'ref: refs/heads/alpha\n');
    expect(await branchOf()).toBe('alpha');
    expect(calls()).toBe(3);

    offset = 554_000;
    expect(await branchOf()).toBe('alpha');
    expect(calls()).toBe(3);
  });

  it('fingerprints watched .git pointer contents when an unresolved root is repointed on a coarse filesystem', async () => {
    const first = await createRepo('coarse-pointer-aaaa');
    const second = await createRepo('coarse-pointer-bbbb');
    const checkout = join(fixture.scratch, 'coarse-pointer-wt-a');
    const other = join(fixture.scratch, 'coarse-pointer-wt-b');
    gitOutput(first, 'branch', 'shared');
    gitOutput(second, 'branch', 'shared');
    gitOutput(first, 'worktree', 'add', '-q', checkout, 'shared');
    gitOutput(second, 'worktree', 'add', '-q', other, 'shared');

    const firstMetadata = join(first, '.git', 'worktrees', 'coarse-pointer-wt-a');
    const secondMetadata = join(second, '.git', 'worktrees', 'coarse-pointer-wt-b');
    await writeFile(join(firstMetadata, 'gitdir'), `${join(other, '.git')}\n`);
    await writeFile(join(secondMetadata, 'gitdir'), `${join(checkout, '.git')}\n`);

    const workspace = await post<{ id: string }>('/workspaces', { root: checkout, name: 'coarse-pointer-churn' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const coarsePaths = new Set([
      join(checkout, '.git'),
      firstMetadata,
      secondMetadata,
      join(firstMetadata, 'HEAD'),
      join(secondMetadata, 'HEAD'),
    ]);
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return coarsePaths.has(resolve(path)) ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 560_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;

    const initial = await worktrees.inventory.list(false, filter, true);
    expect(initial.items.some((item) => item.path === checkout)).toBe(false);

    offset = 560_500;
    const dotGitPath = join(checkout, '.git');
    const firstPointer = await readFile(dotGitPath, 'utf8');
    const secondPointer = `gitdir: ${secondMetadata}\n`;
    expect(secondPointer.length).toBe(firstPointer.length);
    await writeFile(dotGitPath, secondPointer);

    const repointed = await worktrees.inventory.list(false, filter, true);
    expect(repointed.items.some((item) => item.path === checkout && item.repo_root === second)).toBe(true);
    expect(callsFor(checkout)).toBe(1);

    offset = 561_000;
    const cached = await worktrees.inventory.list(false, filter, true);
    expect(cached.items.some((item) => item.path === checkout && item.repo_root === second)).toBe(true);
    expect(callsFor(checkout)).toBe(1);
  });

  it('relists a fresh repository when an external worktree is added after the listing returns', async () => {
    const repo = await createRepo('post-list-stamp-repo');
    const first = join(fixture.scratch, 'post-list-stamp-first');
    const added = join(fixture.scratch, 'post-list-stamp-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'post-list-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'post-list-stamp' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const firstListed = withResolvers();
    const releaseFirst = withResolvers();
    let holdFirst = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (holdFirst && resolve(cwd) === repo) {
        holdFirst = false;
        firstListed.resolve();
        await releaseFirst.promise;
      }
      return listing;
    });
    const realNow = Date.now.bind(Date);
    let offset = 570_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseFirst.resolve();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === repo).length;

    const pending = paths();
    pending.catch(() => undefined);
    await firstListed.promise;

    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'post-list-added', added);
    releaseFirst.resolve();

    expect(await pending).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);

    offset = 570_500;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);
  });

  it('fingerprints linked gitdir and commondir contents when validation files change on a coarse filesystem', async () => {
    const root = await createRepo('coarse-validation-main');
    const linked = join(fixture.scratch, 'coarse-validation-linked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'coarse-validation', linked);
    const workspace = await post<{ id: string }>('/workspaces', { root: linked, name: 'coarse-validation' });
    expect(workspace.code).toBe(0);

    const metadataDir = join(root, '.git', 'worktrees', 'coarse-validation-linked');
    const gitdirPath = join(metadataDir, 'gitdir');
    const commondirPath = join(metadataDir, 'commondir');
    const validGitdir = await readFile(gitdirPath, 'utf8');
    const validCommondir = await readFile(commondirPath, 'utf8');
    const invalidCommondir = `../zz${validCommondir.slice(5)}`;
    expect(invalidCommondir.length).toBe(validCommondir.length);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const coarsePaths = new Set([
      join(linked, '.git'),
      metadataDir,
      join(metadataDir, 'HEAD'),
      gitdirPath,
      commondirPath,
    ]);
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return coarsePaths.has(resolve(path)) ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 580_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.path === linked)
        .map((item) => item.path);
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === linked).length;

    await writeFile(gitdirPath, 'x'.repeat(validGitdir.length));
    expect(await paths()).toEqual([]);
    expect(calls()).toBe(0);

    offset = 580_500;
    await writeFile(gitdirPath, validGitdir);
    expect(await paths()).toEqual([linked]);
    expect(calls()).toBe(1);

    offset = 581_000;
    expect(await paths()).toEqual([linked]);
    expect(calls()).toBe(1);

    offset = 581_500;
    await writeFile(commondirPath, invalidCommondir);
    expect(await paths()).toEqual([]);

    offset = 582_000;
    await writeFile(commondirPath, validCommondir);
    expect(await paths()).toEqual([linked]);
    expect(calls()).toBe(2);
  });

  it('relists when an external worktree registers while post-list marker probes are pending', async () => {
    const repo = await createRepo('during-marker-probe-repo');
    const first = join(fixture.scratch, 'during-marker-probe-first');
    const added = join(fixture.scratch, 'during-marker-probe-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'during-marker-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'during-marker-probe' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalList = service.list.bind(service);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const originalReaddir = hostFs.readdir.bind(hostFs);
    const worktreesDir = resolve(repo, '.git', 'worktrees');
    const firstGitMarker = resolve(first, '.git');
    let listed = false;
    let addedDuringProbe = false;
    let registryStarted = false;
    let registryLstatDone = false;
    let registryReaddirDone = false;
    const registrySnapshotted = withResolvers();
    const snapshotIfReady = () => {
      if (registryLstatDone && registryReaddirDone) registrySnapshotted.resolve();
    };
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (resolve(cwd) === repo) listed = true;
      return listing;
    });
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const target = resolve(path);
      if (listed && target === worktreesDir) {
        registryStarted = true;
        const info = await originalLstat(path);
        registryLstatDone = true;
        snapshotIfReady();
        return info;
      }
      if (listed && !addedDuringProbe && target === firstGitMarker) {
        await Promise.resolve();
        if (registryStarted) await registrySnapshotted.promise;
        addedDuringProbe = true;
        gitOutput(repo, 'worktree', 'add', '-q', '-b', 'during-marker-added', added);
      }
      return originalLstat(path);
    });
    const readdirSpy = vi.spyOn(hostFs, 'readdir').mockImplementation(async (path) => {
      if (listed && resolve(path) === worktreesDir) {
        registryStarted = true;
        const entries = await originalReaddir(path);
        registryReaddirDone = true;
        snapshotIfReady();
        return entries;
      }
      return originalReaddir(path);
    });
    const realNow = Date.now.bind(Date);
    let offset = 590_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      registrySnapshotted.resolve();
      clock.mockRestore();
      readdirSpy.mockRestore();
      lstatSpy.mockRestore();
      listSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === repo).length;

    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);

    offset = 590_500;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);
  });

  it('relists a fresh repository when an external worktree registers during final checkout validation', async () => {
    const repo = await createRepo('final-checkout-probe-repo');
    const first = join(fixture.scratch, 'final-checkout-probe-first');
    const added = join(fixture.scratch, 'final-checkout-probe-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'final-checkout-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'final-checkout-probe' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      checkoutRepointed(ref: { key: string; listDir: string; controlDir: string }): Promise<boolean>;
    };
    const originalCheckoutRepointed = inventoryProto.checkoutRepointed;
    const validationHeld = withResolvers();
    const releaseValidation = withResolvers();
    let holdValidation = true;
    const repointedSpy = vi.spyOn(inventoryProto, 'checkoutRepointed').mockImplementation(async function (
      this: WorktreeInventory,
      ref,
    ) {
      const repointed = await originalCheckoutRepointed.call(this, ref);
      if (holdValidation && this === worktrees.inventory && resolve(ref.listDir) === repo) {
        holdValidation = false;
        validationHeld.resolve();
        await releaseValidation.promise;
      }
      return repointed;
    });
    const realNow = Date.now.bind(Date);
    let offset = 600_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseValidation.resolve();
      repointedSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === repo).length;

    const pending = paths();
    pending.catch(() => undefined);
    await validationHeld.promise;

    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'final-checkout-added', added);
    releaseValidation.resolve();

    expect(await pending).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);

    offset = 600_500;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);
  });

  it('relists a cached repository when an external worktree registers during final checkout validation', async () => {
    const repo = await createRepo('cached-final-checkout-probe-repo');
    const first = join(fixture.scratch, 'cached-final-checkout-probe-first');
    const added = join(fixture.scratch, 'cached-final-checkout-probe-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'cached-final-checkout-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'cached-final-checkout-probe' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      checkoutRepointed(ref: { key: string; listDir: string; controlDir: string }): Promise<boolean>;
    };
    const originalCheckoutRepointed = inventoryProto.checkoutRepointed;
    let warm = true;
    let addedDuringProbe = false;
    const repointedSpy = vi.spyOn(inventoryProto, 'checkoutRepointed').mockImplementation(async function (
      this: WorktreeInventory,
      ref,
    ) {
      const repointed = await originalCheckoutRepointed.call(this, ref);
      if (!warm && !addedDuringProbe && this === worktrees.inventory && resolve(ref.listDir) === repo) {
        addedDuringProbe = true;
        gitOutput(repo, 'worktree', 'add', '-q', '-b', 'cached-final-checkout-added', added);
      }
      return repointed;
    });
    const realNow = Date.now.bind(Date);
    let offset = 603_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      repointedSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === repo).length;

    expect(await paths()).toEqual([first]);
    expect(calls()).toBe(1);

    warm = false;
    offset = 605_500;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(addedDuringProbe).toBe(true);
    expect(calls()).toBe(2);

    offset = 606_000;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);
  });

  it('revalidates a sole linked separate-git-dir root when main checkout inputs change within the TTL', async () => {
    const sourceA = await createRepo('linked-inputs-source-a');
    const sourceB = await createRepo('linked-inputs-source-b');
    const worktreeA = join(fixture.scratch, 'linked-inputs-wt-a');
    const worktreeB = join(fixture.scratch, 'linked-inputs-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'linked-inputs-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'linked-inputs-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'linked-inputs-git-a');
    const gitDirB = join(fixture.scratch, 'linked-inputs-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${join(gitDirA, 'worktrees', 'linked-inputs-wt-a')}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(worktreeB, '.git'), `gitdir: ${join(gitDirB, 'worktrees', 'linked-inputs-wt-b')}\n`);
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);

    const workspace = await post<{ id: string }>('/workspaces', { root: worktreeA, name: 'linked-inputs' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 610_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (): Promise<[string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === worktreeA).length;

    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(1);

    offset = 610_500;
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(1);

    offset = 611_000;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);
    expect(await entries()).toEqual([]);

    offset = 614_000;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(2);

    offset = 614_500;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirA}\n`);
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);
    expect(await entries()).toEqual([[worktreeA, sourceB]]);
    expect(calls()).toBe(3);

    offset = 615_000;
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(4);

    offset = 615_500;
    await writeFile(join(gitDirA, 'config.worktree'), `[core]\n\tworktree = ${sourceB}\n`);
    expect(await entries()).toEqual([]);
  });

  it('revalidates an unresolved linked root when main checkout or config inputs are repaired within the TTL', async () => {
    const sourceA = await createRepo('unresolved-input-src-a');
    const sourceB = await createRepo('unresolved-input-src-b');
    const worktreeA = join(fixture.scratch, 'unresolved-input-wt-a');
    const worktreeB = join(fixture.scratch, 'unresolved-input-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'unresolved-input-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'unresolved-input-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'unresolved-input-git-a');
    const gitDirB = join(fixture.scratch, 'unresolved-input-git-b');
    const metadataA = join(gitDirA, 'worktrees', 'unresolved-input-wt-a');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${metadataA}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    await writeFile(join(worktreeB, '.git'), `gitdir: ${join(gitDirB, 'worktrees', 'unresolved-input-wt-b')}\n`);
    gitOutput(sourceB, 'config', 'core.worktree', sourceB);
    const validMainPointer = await readFile(join(sourceA, '.git'), 'utf8');
    const brokenMainPointer = `gitdir: ${gitDirB}\n`;
    expect(brokenMainPointer.length).toBe(validMainPointer.length);
    await writeFile(join(sourceA, '.git'), brokenMainPointer);

    const workspace = await post<{ id: string }>('/workspaces', { root: worktreeA, name: 'unresolved-inputs' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const coarsePaths = new Set([
      join(sourceA, '.git'),
      join(gitDirA, 'config'),
      join(worktreeA, '.git'),
      metadataA,
      join(metadataA, 'HEAD'),
      join(metadataA, 'gitdir'),
      join(metadataA, 'commondir'),
    ]);
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return coarsePaths.has(resolve(path)) ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 620_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (): Promise<[string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === worktreeA).length;
    const writeWorktreeConfig = async (target: string) => {
      const configPath = join(gitDirA, 'config');
      const current = await readFile(configPath, 'utf8');
      await writeFile(configPath, current.replace(/worktree = .*$/m, `worktree = ${target}`));
    };

    expect(await entries()).toEqual([]);
    expect(calls()).toBe(0);

    offset = 620_500;
    await writeFile(join(sourceA, '.git'), validMainPointer);
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(1);

    offset = 621_000;
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(1);

    offset = 621_500;
    await writeWorktreeConfig(sourceB);
    expect(await entries()).toEqual([]);
    expect(calls()).toBe(1);

    offset = 622_000;
    await writeWorktreeConfig(sourceA);
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(2);

    offset = 622_500;
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(2);
  });

  it('fingerprints linked checkout config beyond 4 KiB when core.worktree changes on a coarse filesystem', async () => {
    const sourceA = await createRepo('large-config-source-aaaa');
    const sourceB = await createRepo('large-config-source-bbbb');
    const worktreeA = join(fixture.scratch, 'large-config-wt-a');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'large-config-a', worktreeA);
    const gitDirA = join(fixture.scratch, 'large-config-git-a');
    const metadataA = join(gitDirA, 'worktrees', 'large-config-wt-a');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await writeFile(join(worktreeA, '.git'), `gitdir: ${metadataA}\n`);
    gitOutput(sourceA, 'config', 'core.worktree', sourceA);
    await rm(join(sourceB, '.git'), { recursive: true, force: true });
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirA}\n`);

    const configPath = join(gitDirA, 'config');
    const paddedA = `# ${'x'.repeat(5000)}\n${await readFile(configPath, 'utf8')}`;
    const paddedB = paddedA.replace(`worktree = ${sourceA}`, `worktree = ${sourceB}`);
    expect(paddedA.indexOf('[core]')).toBeGreaterThan(4096);
    expect(paddedB.length).toBe(paddedA.length);
    expect(paddedB.slice(0, 4096)).toBe(paddedA.slice(0, 4096));
    await writeFile(configPath, paddedA);

    const workspace = await post<{ id: string }>('/workspaces', { root: worktreeA, name: 'large-config' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const coarsePaths = new Set([
      configPath,
      join(sourceA, '.git'),
      join(sourceB, '.git'),
      join(worktreeA, '.git'),
      metadataA,
      join(metadataA, 'HEAD'),
      join(metadataA, 'gitdir'),
      join(metadataA, 'commondir'),
    ]);
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return coarsePaths.has(resolve(path)) ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 640_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (): Promise<[string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === worktreeA).length;

    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(1);

    offset = 640_500;
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(1);

    offset = 641_000;
    await writeFile(configPath, paddedB);
    expect(await entries()).toEqual([[worktreeA, sourceB]]);
    expect(calls()).toBe(2);

    offset = 641_500;
    expect(await entries()).toEqual([[worktreeA, sourceB]]);
    expect(calls()).toBe(2);

    offset = 642_000;
    await writeFile(configPath, paddedA);
    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(calls()).toBe(3);
  });

  it('tracks an omitted locked worktree whose gitdir backpointer exceeds 4 KiB', async () => {
    const repo = await createRepo('long-backpointer-repo');
    const normal = join(fixture.scratch, 'long-backpointer-normal');
    const linked = join(fixture.scratch, 'long-backpointer-linked');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'long-backpointer-normal', normal);
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'long-backpointer-linked', linked);
    gitOutput(repo, 'worktree', 'lock', linked);

    const metadataDir = join(repo, '.git', 'worktrees', 'long-backpointer-linked');
    const gitdirPath = join(metadataDir, 'gitdir');
    const longGitdir = Buffer.from(`${'./'.repeat(2100)}${relative(metadataDir, join(linked, '.git'))}\n`);
    expect(longGitdir.length).toBeGreaterThan(4096);
    expect(longGitdir.length).toBeLessThanOrEqual(64 * 1024);

    const moved = join(fixture.scratch, 'long-backpointer-parked');
    const symlinkTarget = join(fixture.scratch, 'long-backpointer-target');
    await mkdir(symlinkTarget);
    await rename(linked, moved);
    await symlink(symlinkTarget, linked);

    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'long-backpointer' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalReadBytes = hostFs.readBytes.bind(hostFs);
    const readBytesSpy = vi.spyOn(hostFs, 'readBytes').mockImplementation(async (path, n, offset = 0) => {
      if (resolve(path) === gitdirPath) {
        const end = n === undefined ? longGitdir.length : Math.min(longGitdir.length, offset + n);
        return new Uint8Array(longGitdir.subarray(offset, end));
      }
      return originalReadBytes(path, n, offset);
    });
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 660_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      clock.mockRestore();
      readBytesSpy.mockRestore();
      listSpy.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === repo).length;

    expect(await paths()).toEqual([normal]);
    expect(calls()).toBe(1);

    await rm(linked);
    await rename(moved, linked);

    offset = 663_000;
    expect(await paths()).toEqual([normal, linked].toSorted());
    expect(calls()).toBe(2);
  });

  it.skipIf(process.platform === 'win32')(
    'revalidates a cached listing when an ancestor symlink of a locked worktree is retargeted on a coarse filesystem',
    async () => {
      const { root, workspaceId } = await project('ancestor-link-retarget');
      const { listWorktrees } = scopedWorktrees([workspaceId]);
      const targetA = join(fixture.scratch, 'ancestor-link-target-a');
      const targetB = join(fixture.scratch, 'ancestor-link-target-b');
      const alias = join(fixture.scratch, 'ancestor-link-alias');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'ancestor-link-wt', worktreeA);
      gitOutput(root, 'worktree', 'lock', worktreeA);
      await cp(worktreeA, worktreeB, { recursive: true });
      await symlink(targetA, alias, 'dir');

      const [entryName] = await readdir(join(root, '.git', 'worktrees'));
      const gitdirPath = join(root, '.git', 'worktrees', entryName!, 'gitdir');
      await writeFile(gitdirPath, `${join(alias, 'wt', '.git')}\n`);

      const service = fixture.server.core.accessor.get(IWorktreeService);
      const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
      const originalLstat = hostFs.lstat.bind(hostFs);
      const coarsePaths = new Set([join(alias, 'wt'), join(alias, 'wt', '.git')]);
      const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
        const info = await originalLstat(path);
        return coarsePaths.has(resolve(path)) ? { ...info, ino: 0, mtimeMs: 0 } : info;
      });
      const listSpy = vi.spyOn(service, 'list');
      const realNow = Date.now.bind(Date);
      let offset = 670_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        clock.mockRestore();
        lstatSpy.mockRestore();
        listSpy.mockRestore();
      });
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
      const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

      const before = await post<Session>('/sessions', { workspace_id: workspaceId, cwd: worktreeA, title: 'Before' });
      expect(before.code).toBe(0);

      expect((await mine()).map((item) => item.path)).toEqual([worktreeA]);
      expect(repoCalls()).toBe(1);

      offset = 673_000;
      expect((await mine()).map((item) => item.path)).toEqual([worktreeA]);
      expect(repoCalls()).toBe(1);

      await rm(alias);
      await symlink(targetB, alias, 'dir');
      const after = await post<Session>('/sessions', { workspace_id: workspaceId, cwd: worktreeB, title: 'After' });
      expect(after.code).toBe(0);

      offset = 676_000;
      const refreshed = await mine();
      expect(refreshed.map((item) => item.path)).toEqual([worktreeB]);
      expect(refreshed[0]?.sessions.map((ref) => ref.title)).toEqual(['After']);
      expect(repoCalls()).toBe(2);
    },
  );

  it('skips an obsolete in-flight scan for forced reads after a workspace primary changes', async () => {
    const first = await createRepo('forced-obsolete-first');
    const second = await createRepo('forced-obsolete-second');
    const firstWorktree = join(fixture.scratch, 'forced-obsolete-first-wt');
    const secondWorktree = join(fixture.scratch, 'forced-obsolete-second-wt');
    gitOutput(first, 'worktree', 'add', '-q', '-b', 'forced-obsolete-first', firstWorktree);
    gitOutput(second, 'worktree', 'add', '-q', '-b', 'forced-obsolete-second', secondWorktree);
    const workspace = await post<{ id: string }>('/workspaces', {
      root: first,
      name: 'forced-obsolete-swap',
      additional_dirs: [second],
    });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const firstListHeld = withResolvers();
    const releaseFirstList = withResolvers();
    let holdFirstList = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (holdFirstList && resolve(cwd) === first) {
        holdFirstList = false;
        firstListHeld.resolve();
        await releaseFirstList.promise;
      }
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 690_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseFirstList.resolve();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (force = false): Promise<string[]> =>
      (await worktrees.inventory.list(force, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => item.path)
        .toSorted();

    const ordinary = paths();
    ordinary.catch(() => undefined);
    await firstListHeld.promise;

    const promoted = await post<{ root: string }>(`/workspaces/${workspace.data.id}/primary`, { path: second });
    expect(promoted.code).toBe(0);

    offset = 690_500;
    const forced = paths(true);
    forced.catch(() => undefined);
    await eventually(async () => {
      expect(listSpy.mock.calls.some(([cwd]) => resolve(cwd) === second)).toBe(true);
    });
    expect(await forced).toEqual([secondWorktree]);

    releaseFirstList.resolve();
    expect(await ordinary).toEqual([firstWorktree]);

    offset = 691_000;
    expect(await paths()).toEqual([secondWorktree]);
  });

  it.skipIf(process.platform === 'win32')(
    'relists when an ancestor symlink of a locked worktree is retargeted during final checkout validation',
    async () => {
      const { root, workspaceId } = await project('final-probe-link-retarget');
      const { worktrees, listWorktrees } = scopedWorktrees([workspaceId]);
      const targetA = join(fixture.scratch, 'final-probe-link-target-a');
      const targetB = join(fixture.scratch, 'final-probe-link-target-b');
      const alias = join(fixture.scratch, 'final-probe-link-alias');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'final-probe-link-wt', worktreeA);
      gitOutput(root, 'worktree', 'lock', worktreeA);
      await cp(worktreeA, worktreeB, { recursive: true });
      await symlink(targetA, alias, 'dir');

      const [entryName] = await readdir(join(root, '.git', 'worktrees'));
      const gitdirPath = join(root, '.git', 'worktrees', entryName!, 'gitdir');
      await writeFile(gitdirPath, `${join(alias, 'wt', '.git')}\n`);

      const service = fixture.server.core.accessor.get(IWorktreeService);
      const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
      const originalLstat = hostFs.lstat.bind(hostFs);
      const coarsePaths = new Set([join(alias, 'wt'), join(alias, 'wt', '.git')]);
      const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
        const info = await originalLstat(path);
        return coarsePaths.has(resolve(path)) ? { ...info, ino: 0, mtimeMs: 0 } : info;
      });
      const listSpy = vi.spyOn(service, 'list');
      const inventoryProto = WorktreeInventory.prototype as unknown as {
        checkoutRepointed(ref: { key: string; listDir: string; controlDir: string }): Promise<boolean>;
      };
      const originalCheckoutRepointed = inventoryProto.checkoutRepointed;
      const validationHeld = withResolvers();
      const releaseValidation = withResolvers();
      let holdValidation = true;
      const repointedSpy = vi.spyOn(inventoryProto, 'checkoutRepointed').mockImplementation(async function (
        this: WorktreeInventory,
        ref,
      ) {
        const repointed = await originalCheckoutRepointed.call(this, ref);
        if (holdValidation && this === worktrees.inventory && resolve(ref.listDir) === root) {
          holdValidation = false;
          validationHeld.resolve();
          await releaseValidation.promise;
        }
        return repointed;
      });
      const realNow = Date.now.bind(Date);
      let offset = 700_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        releaseValidation.resolve();
        repointedSpy.mockRestore();
        lstatSpy.mockRestore();
        listSpy.mockRestore();
        clock.mockRestore();
      });
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
      const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);

      const pending = mine();
      pending.catch(() => undefined);
      await validationHeld.promise;

      await rm(alias);
      await symlink(targetB, alias, 'dir');
      const after = await post<Session>('/sessions', { workspace_id: workspaceId, cwd: worktreeB, title: 'After' });
      expect(after.code).toBe(0);
      releaseValidation.resolve();

      const refreshed = await pending;
      expect(refreshed.map((item) => item.path)).toEqual([worktreeB]);
      expect(repoCalls()).toBe(2);

      offset = 700_500;
      const settled = await mine();
      expect(settled.map((item) => item.path)).toEqual([worktreeB]);
      expect(settled[0]?.sessions.map((ref) => ref.title)).toEqual(['After']);
      expect(repoCalls()).toBe(2);
    },
  );

  it('relists when the main checkout switches branches during final checkout validation', async () => {
    const root = await createRepo('final-source-stamp-main');
    const linked = join(fixture.scratch, 'final-source-stamp-linked');
    gitOutput(root, 'checkout', '-q', '-b', 'final-source-before');
    gitOutput(root, 'branch', 'final-source-after');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'final-source-linked', linked);
    const workspace = await post<{ id: string }>('/workspaces', { root, name: 'final-source-stamp' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const internals = worktrees.inventory as unknown as {
      repoListings: Map<string, { listing: { repoBranch?: string } }>;
    };
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const listReturned = withResolvers();
    const releaseList = withResolvers();
    const listedBranches: (string | undefined)[] = [];
    let holdList = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      const listing = await originalList(cwd);
      if (resolve(cwd) === root) listedBranches.push(listing.repoBranch);
      if (holdList && resolve(cwd) === root) {
        holdList = false;
        listReturned.resolve();
        await releaseList.promise;
      }
      return listing;
    });
    const realNow = Date.now.bind(Date);
    let offset = 710_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseList.resolve();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === root)
        .map((item) => item.path);

    const pending = paths();
    pending.catch(() => undefined);
    await listReturned.promise;

    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/final-source-after\n');
    releaseList.resolve();

    expect(await pending).toEqual([linked]);
    expect(listedBranches).toEqual(['final-source-before', 'final-source-after']);
    expect(internals.repoListings.get(root)?.listing.repoBranch).toBe('final-source-after');

    offset = 710_500;
    expect(await paths()).toEqual([linked]);
    expect(listedBranches).toEqual(['final-source-before', 'final-source-after']);
    expect(internals.repoListings.get(root)?.listing.repoBranch).toBe('final-source-after');
  });

  it('relists when a selected checkout pointer is repointed during final marker probes', async () => {
    const sourceA = await createRepo('final-post-probe-src-a');
    const sourceB = await createRepo('final-post-probe-src-b');
    const worktreeA = join(fixture.scratch, 'final-post-probe-wt-a');
    const worktreeB = join(fixture.scratch, 'final-post-probe-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'final-post-probe-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'final-post-probe-b', worktreeB);
    const metadataB = join(sourceB, '.git', 'worktrees', 'final-post-probe-wt-b');
    const workspace = await post<{ id: string }>('/workspaces', { root: worktreeA, name: 'final-post-probe' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const dotGitA = join(worktreeA, '.git');
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return resolve(path) === dotGitA ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      worktreeMarkersSample(cached: unknown): Promise<readonly string[] | undefined>;
    };
    const originalMarkersSample = inventoryProto.worktreeMarkersSample;
    const markersProbed = withResolvers();
    const releaseMarkers = withResolvers();
    let holdMarkers = true;
    const markersSpy = vi.spyOn(inventoryProto, 'worktreeMarkersSample').mockImplementation(async function (
      this: WorktreeInventory,
      cached,
    ) {
      if (holdMarkers && this === worktrees.inventory) {
        holdMarkers = false;
        markersProbed.resolve();
        await releaseMarkers.promise;
      }
      return originalMarkersSample.call(this, cached);
    });
    const realNow = Date.now.bind(Date);
    let offset = 720_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseMarkers.resolve();
      markersSpy.mockRestore();
      lstatSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (): Promise<[string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);
    const callsA = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === worktreeA).length;

    const pending = entries();
    pending.catch(() => undefined);
    await markersProbed.promise;

    const pointerA = await readFile(dotGitA, 'utf8');
    const pointerB = `gitdir: ${metadataB}\n`;
    expect(pointerB.length).toBe(pointerA.length);
    await writeFile(dotGitA, pointerB);
    await writeFile(join(metadataB, 'gitdir'), `${dotGitA}\n`);
    releaseMarkers.resolve();

    expect(await pending).toEqual([[worktreeA, sourceB]]);
    expect(callsA()).toBe(2);

    offset = 720_500;
    expect(await entries()).toEqual([[worktreeA, sourceB]]);
    expect(callsA()).toBe(2);
  });

  it('relists a cached repository when an external worktree registers during final source validation', async () => {
    const repo = await createRepo('cached-final-source-probe-repo');
    const first = join(fixture.scratch, 'cached-final-source-probe-first');
    const added = join(fixture.scratch, 'cached-final-source-probe-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'cached-final-source-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'cached-final-source-probe' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sourceMarkerStamp(checkoutRoot: string, controlDir?: string, linkedMainDir?: string): Promise<string>;
      worktreeRegistrySample(controlDir: string, worktreesDir: string, checkReftable?: boolean): Promise<string>;
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSourceMarkerStamp = inventoryProto.sourceMarkerStamp;
    const originalWorktreeRegistrySample = inventoryProto.worktreeRegistrySample;
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const sourceSampled = withResolvers();
    const releaseSource = withResolvers();
    const registrySampled = withResolvers();
    const releaseRegistry = withResolvers();
    let warm = true;
    let insideCachedCheck = 0;
    let sampleCalls = 0;
    let registryStarted = false;
    const cachedSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        if (!warm) sampleCalls += 1;
        insideCachedCheck += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideCachedCheck -= 1;
        }
      });
    const registrySpy = vi.spyOn(inventoryProto, 'worktreeRegistrySample').mockImplementation(async function (
      this: WorktreeInventory,
      controlDir,
      worktreesDir,
      checkReftable,
    ) {
      const stamp = await originalWorktreeRegistrySample.call(this, controlDir, worktreesDir, checkReftable);
      if (
        !warm &&
        sampleCalls >= 2 &&
        this === worktrees.inventory &&
        insideCachedCheck > 0 &&
        resolve(controlDir) === join(repo, '.git')
      ) {
        registryStarted = true;
        registrySampled.resolve();
        await releaseRegistry.promise;
      }
      return stamp;
    });
    const sourceSpy = vi.spyOn(inventoryProto, 'sourceMarkerStamp').mockImplementation(async function (
      this: WorktreeInventory,
      checkoutRoot,
      controlDir,
      linkedMainDir,
    ) {
      const stamp = await originalSourceMarkerStamp.call(this, checkoutRoot, controlDir, linkedMainDir);
      if (
        !warm &&
        sampleCalls >= 2 &&
        this === worktrees.inventory &&
        insideCachedCheck > 0 &&
        resolve(checkoutRoot) === repo
      ) {
        sourceSampled.resolve();
        await releaseSource.promise;
      }
      return stamp;
    });
    const realNow = Date.now.bind(Date);
    let offset = 730_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseSource.resolve();
      releaseRegistry.resolve();
      sourceSpy.mockRestore();
      registrySpy.mockRestore();
      cachedSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => cwd === repo).length;

    expect(await paths()).toEqual([first]);
    expect(calls()).toBe(1);

    warm = false;
    offset = 732_500;
    const pending = paths();
    pending.catch(() => undefined);
    await sourceSampled.promise;
    if (registryStarted) await registrySampled.promise;
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'cached-final-source-added', added);
    releaseSource.resolve();
    releaseRegistry.resolve();

    expect(await pending).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);

    offset = 733_000;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);
  });

  it('rescans when an unresolved workspace root gains a repository during final cached-repo validation', async () => {
    const repo = await createRepo('watched-after-cached-repo');
    const first = join(fixture.scratch, 'watched-after-cached-first');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'watched-after-cached-first', first);
    const pendingRoot = join(fixture.scratch, 'watched-after-cached-pending');
    const added = join(fixture.scratch, 'watched-after-cached-added');
    await mkdir(pendingRoot);
    const workspaceA = await post<{ id: string }>('/workspaces', { root: repo, name: 'watched-after-cached-a' });
    const workspaceB = await post<{ id: string }>('/workspaces', { root: pendingRoot, name: 'watched-after-cached-b' });
    expect(workspaceA.code).toBe(0);
    expect(workspaceB.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const cachedProbeReached = withResolvers();
    const releaseCachedProbe = withResolvers();
    let warm = true;
    let sampleCalls = 0;
    const cachedSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (!warm && this === worktrees.inventory && resolve(ref.listDir) === repo) {
          sampleCalls += 1;
          if (sampleCalls === 2) {
            cachedProbeReached.resolve();
            await releaseCachedProbe.promise;
          }
        }
        return originalSample.call(this, ref, cached);
      });
    const realNow = Date.now.bind(Date);
    let offset = 740_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseCachedProbe.resolve();
      cachedSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspaceA.data.id, workspaceB.data.id]) };
    const entries = async (): Promise<[string, string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .map((item) => [item.path, item.repo_root, item.workspace_id ?? ''] as [string, string, string])
        .toSorted(([a], [b]) => a.localeCompare(b));
    const callsA = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === repo).length;
    const callsB = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === pendingRoot).length;
    const expectedBoth = (): [string, string, string][] => {
      const both: [string, string, string][] = [
        [first, repo, workspaceA.data.id],
        [added, pendingRoot, workspaceB.data.id],
      ];
      return both.toSorted(([a], [b]) => a.localeCompare(b));
    };

    expect(await entries()).toEqual([[first, repo, workspaceA.data.id]]);
    expect(callsA()).toBe(1);
    expect(callsB()).toBe(0);

    warm = false;
    offset = 742_500;
    const pending = entries();
    pending.catch(() => undefined);
    await cachedProbeReached.promise;
    gitOutput(pendingRoot, 'init', '-q', '-b', 'main');
    gitOutput(pendingRoot, 'config', 'user.name', 'Test');
    gitOutput(pendingRoot, 'config', 'user.email', 'test@example.com');
    await writeFile(join(pendingRoot, 'README.md'), 'ready\n');
    gitOutput(pendingRoot, 'add', 'README.md');
    gitOutput(pendingRoot, 'commit', '-q', '-m', 'init');
    gitOutput(pendingRoot, 'worktree', 'add', '-q', '-b', 'watched-after-cached-added', added);
    releaseCachedProbe.resolve();

    expect(await pending).toEqual(expectedBoth());
    expect(callsA()).toBe(1);
    expect(callsB()).toBe(1);

    offset = 743_000;
    expect(await entries()).toEqual(expectedBoth());
    expect(callsA()).toBe(1);
    expect(callsB()).toBe(1);
  });

  it('relists a TTL-cached repository when an external worktree registers after the final repo stamp probe', async () => {
    const repo = await createRepo('ttl-final-registry-repo');
    const first = join(fixture.scratch, 'ttl-final-registry-first');
    const added = join(fixture.scratch, 'ttl-final-registry-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'ttl-final-registry-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'ttl-final-registry' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
      sourceMarkerStamp(checkoutRoot: string, controlDir?: string, linkedMainDir?: string): Promise<string>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const originalSourceStamp = inventoryProto.sourceMarkerStamp;
    let insideSample = 0;
    let armed = false;
    let sourceCalls = 0;
    const finalSourceHeld = withResolvers();
    const releaseFinalSource = withResolvers();
    const revalidateSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        insideSample += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideSample -= 1;
        }
      });
    const sourceSpy = vi
      .spyOn(inventoryProto, 'sourceMarkerStamp')
      .mockImplementation(async function (this: WorktreeInventory, checkoutRoot, controlDir, linkedMainDir) {
        const stamp = await originalSourceStamp.call(this, checkoutRoot, controlDir, linkedMainDir);
        if (armed && this === worktrees.inventory && insideSample > 0 && resolve(checkoutRoot) === repo) {
          sourceCalls += 1;
          if (sourceCalls === 2) {
            armed = false;
            finalSourceHeld.resolve();
            await releaseFinalSource.promise;
          }
        }
        return stamp;
      });
    const realNow = Date.now.bind(Date);
    let offset = 750_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseFinalSource.resolve();
      sourceSpy.mockRestore();
      revalidateSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => item.path)
        .toSorted();
    const calls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === repo).length;

    expect(await paths()).toEqual([first]);
    expect(calls()).toBe(1);

    armed = true;
    offset = 750_500;
    const pending = paths();
    pending.catch(() => undefined);
    await finalSourceHeld.promise;
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'ttl-final-registry-added', added);
    releaseFinalSource.resolve();

    expect(await pending).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);

    offset = 751_000;
    expect(await paths()).toEqual([first, added].toSorted());
    expect(calls()).toBe(2);
  });

  it('rescans when a cached repository gains a worktree while a peer cached repository blocks the final batch', async () => {
    const repoA = await createRepo('batch-final-repo-a');
    const repoB = await createRepo('batch-final-repo-b');
    const firstA = join(fixture.scratch, 'batch-final-a-first');
    const addedA = join(fixture.scratch, 'batch-final-a-added');
    const firstB = join(fixture.scratch, 'batch-final-b-first');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'batch-final-a-first', firstA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'batch-final-b-first', firstB);
    const workspaceA = await post<{ id: string }>('/workspaces', { root: repoA, name: 'batch-final-a' });
    const workspaceB = await post<{ id: string }>('/workspaces', { root: repoB, name: 'batch-final-b' });
    expect(workspaceA.code).toBe(0);
    expect(workspaceB.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const aChecked = withResolvers();
    const bHeld = withResolvers();
    const releaseB = withResolvers();
    let armed = false;
    let aCalls = 0;
    let bCalls = 0;
    const cachedSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (!armed || this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        if (resolve(ref.key) === repoA) {
          aCalls += 1;
          const result = await originalSample.call(this, ref, cached);
          if (aCalls === 2) aChecked.resolve();
          return result;
        }
        if (resolve(ref.key) === repoB) {
          bCalls += 1;
          if (bCalls === 2) {
            armed = false;
            await aChecked.promise;
            bHeld.resolve();
            await releaseB.promise;
          }
        }
        return originalSample.call(this, ref, cached);
      });
    const realNow = Date.now.bind(Date);
    let offset = 760_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseB.resolve();
      cachedSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspaceA.data.id, workspaceB.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repoA || item.repo_root === repoB)
        .map((item) => item.path)
        .toSorted();
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === root).length;

    expect(await paths()).toEqual([firstA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(1);
    expect(callsFor(repoB)).toBe(1);

    armed = true;
    offset = 762_500;
    const pending = paths();
    pending.catch(() => undefined);
    await bHeld.promise;
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'batch-final-a-added', addedA);
    releaseB.resolve();

    expect(await pending).toEqual([firstA, addedA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(2);
    expect(callsFor(repoB)).toBe(1);

    offset = 763_000;
    expect(await paths()).toEqual([firstA, addedA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(2);
    expect(callsFor(repoB)).toBe(1);
  });
  it('relists a TTL-cached linked checkout repointed during the final registry validation', async () => {
    const sourceA = await createRepo('ttl-final-reg-src-a');
    const sourceB = await createRepo('ttl-final-reg-src-b');
    const worktreeA = join(fixture.scratch, 'ttl-final-reg-wt-a');
    const worktreeB = join(fixture.scratch, 'ttl-final-reg-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'ttl-final-reg-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'ttl-final-reg-b', worktreeB);
    const metadataB = join(sourceB, '.git', 'worktrees', 'ttl-final-reg-wt-b');
    const workspace = await post<{ id: string }>('/workspaces', { root: worktreeA, name: 'ttl-final-reg-repoint' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalLstat = hostFs.lstat.bind(hostFs);
    const dotGitA = join(worktreeA, '.git');
    const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
      const info = await originalLstat(path);
      return resolve(path) === dotGitA ? { ...info, ino: 0, mtimeMs: 0 } : info;
    });
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
      worktreeRegistrySample(controlDir: string, worktreesDir: string, checkReftable?: boolean): Promise<string>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const originalRegistrySample = inventoryProto.worktreeRegistrySample;
    let insideSample = 0;
    let armed = false;
    const finalRegistryHeld = withResolvers();
    const releaseFinalRegistry = withResolvers();
    const revalidateSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        insideSample += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideSample -= 1;
        }
      });
    const registrySpy = vi
      .spyOn(inventoryProto, 'worktreeRegistrySample')
      .mockImplementation(async function (this: WorktreeInventory, controlDir, worktreesDir, checkReftable) {
        const isFirst = armed && this === worktrees.inventory && insideSample > 0;
        const stamp = await originalRegistrySample.call(this, controlDir, worktreesDir, checkReftable);
        if (isFirst) {
          armed = false;
          finalRegistryHeld.resolve();
          await releaseFinalRegistry.promise;
        }
        return stamp;
      });
    const realNow = Date.now.bind(Date);
    let offset = 770_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseFinalRegistry.resolve();
      registrySpy.mockRestore();
      revalidateSpy.mockRestore();
      listSpy.mockRestore();
      lstatSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (): Promise<[string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);
    const callsA = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === worktreeA).length;

    expect(await entries()).toEqual([[worktreeA, sourceA]]);
    expect(callsA()).toBe(1);

    armed = true;
    offset = 770_500;
    const pending = entries();
    pending.catch(() => undefined);
    await finalRegistryHeld.promise;

    const pointerA = await readFile(dotGitA, 'utf8');
    const pointerB = `gitdir: ${metadataB}\n`;
    expect(pointerB.length).toBe(pointerA.length);
    await writeFile(dotGitA, pointerB);
    await writeFile(join(metadataB, 'gitdir'), `${dotGitA}\n`);
    releaseFinalRegistry.resolve();

    expect(await pending).toEqual([[worktreeA, sourceB]]);
    expect(callsA()).toBe(2);

    offset = 773_000;
    expect(await entries()).toEqual([[worktreeA, sourceB]]);
    expect(callsA()).toBe(2);
  });

  it('relists a TTL-cached worktree branch switched during a peer final registry probe', async () => {
    const repo = await createRepo('ttl-peer-registry-repo');
    const first = join(fixture.scratch, 'aaa-switch-wt');
    const second = join(fixture.scratch, 'zzz-peer-wt');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'branch-initial', first);
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'branch-peer', second);
    gitOutput(repo, 'branch', 'branch-switched');
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'ttl-peer-registry' });
    expect(workspace.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const originalReadBytes = hostFs.readBytes.bind(hostFs);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    let insideSample = 0;
    let armed = false;
    const peerHeadHeld = withResolvers();
    const releasePeerHead = withResolvers();
    const peerHead = resolve(repo, '.git', 'worktrees', 'zzz-peer-wt', 'HEAD');
    const revalidateSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        insideSample += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideSample -= 1;
        }
      });
    const readBytesSpy = vi.spyOn(hostFs, 'readBytes').mockImplementation(async (path, n, byteOffset = 0) => {
      if (armed && insideSample > 0 && resolve(path) === peerHead) {
        armed = false;
        peerHeadHeld.resolve();
        await releasePeerHead.promise;
      }
      return originalReadBytes(path, n, byteOffset);
    });
    const realNow = Date.now.bind(Date);
    let offset = 780_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releasePeerHead.resolve();
      readBytesSpy.mockRestore();
      revalidateSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const branches = async (): Promise<[string, string | undefined][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repo)
        .map((item) => [item.path, item.branch] as [string, string | undefined])
        .toSorted((a, b) => a[0].localeCompare(b[0]));
    const calls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === repo).length;

    expect(await branches()).toEqual([
      [first, 'branch-initial'],
      [second, 'branch-peer'],
    ]);
    expect(calls()).toBe(1);

    armed = true;
    offset = 780_500;
    const pending = branches();
    pending.catch(() => undefined);
    await peerHeadHeld.promise;
    gitOutput(first, 'checkout', '-q', 'branch-switched');
    releasePeerHead.resolve();

    expect(await pending).toEqual([
      [first, 'branch-switched'],
      [second, 'branch-peer'],
    ]);
    expect(calls()).toBe(2);

    offset = 783_000;
    expect(await branches()).toEqual([
      [first, 'branch-switched'],
      [second, 'branch-peer'],
    ]);
    expect(calls()).toBe(2);
  });
  it('rescans when a peer repository registers a worktree after an early dependency replay', async () => {
    const repoA = await createRepo('batch-repeat-repo-a');
    const repoB = await createRepo('batch-repeat-repo-b');
    const firstA = join(fixture.scratch, 'batch-repeat-a-first');
    const addedA = join(fixture.scratch, 'batch-repeat-a-added');
    const firstB = join(fixture.scratch, 'batch-repeat-b-first');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'batch-repeat-a-first', firstA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'batch-repeat-b-first', firstB);
    const workspaceA = await post<{ id: string }>('/workspaces', { root: repoA, name: 'batch-repeat-a' });
    const workspaceB = await post<{ id: string }>('/workspaces', { root: repoB, name: 'batch-repeat-b' });
    expect(workspaceA.code).toBe(0);
    expect(workspaceB.code).toBe(0);

    const worktrees = new SessionWorktreeService(fixture.server.core);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string },
        cached: unknown,
      ): Promise<string | undefined>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const aFirstChecked = withResolvers();
    let armed = false;
    let aCalls = 0;
    let bCalls = 0;
    const cachedSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (!armed || this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        if (resolve(ref.key) === repoA) {
          aCalls += 1;
          const result = await originalSample.call(this, ref, cached);
          if (aCalls === 2) aFirstChecked.resolve();
          return result;
        }
        if (resolve(ref.key) === repoB) {
          bCalls += 1;
          if (bCalls === 2) await aFirstChecked.promise;
          if (bCalls === 3) {
            gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'batch-repeat-a-added', addedA);
          }
        }
        return originalSample.call(this, ref, cached);
      });
    const realNow = Date.now.bind(Date);
    let offset = 790_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      cachedSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspaceA.data.id, workspaceB.data.id]) };
    const paths = async (): Promise<string[]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.repo_root === repoA || item.repo_root === repoB)
        .map((item) => item.path)
        .toSorted();
    const callsFor = (root: string) => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === root).length;

    expect(await paths()).toEqual([firstA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(1);
    expect(callsFor(repoB)).toBe(1);

    armed = true;
    offset = 792_500;
    expect(await paths()).toEqual([firstA, addedA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(2);
    expect(callsFor(repoB)).toBe(1);

    offset = 793_000;
    expect(await paths()).toEqual([firstA, addedA, firstB].toSorted());
    expect(callsFor(repoA)).toBe(2);
    expect(callsFor(repoB)).toBe(1);
  });

  it.skipIf(process.platform === 'win32')(
    'reindexes cached sessions when an ancestor symlink of a session cwd is retargeted within the TTL',
    async () => {
      const { root, workspaceId } = await project('session-alias-retarget');
      const targetA = join(fixture.scratch, 'session-alias-target-a');
      const targetB = join(fixture.scratch, 'session-alias-target-b');
      const alias = join(fixture.scratch, 'session-alias-link');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-alias-wt', worktreeA);
      gitOutput(root, 'worktree', 'lock', worktreeA);
      await cp(worktreeA, worktreeB, { recursive: true });
      await symlink(targetA, alias, 'dir');

      const [entryName] = await readdir(join(root, '.git', 'worktrees'));
      const gitdirPath = join(root, '.git', 'worktrees', entryName!, 'gitdir');
      await writeFile(gitdirPath, `${join(alias, 'wt', '.git')}\n`);

      const session = await fixture.server.core.accessor.get(ISessionManager).create({
        workspaceId,
        workDir: join(alias, 'wt'),
        clientKind: 'desktop',
      });
      const sessionIndex = fixture.server.core.accessor.get(ISessionIndex);
      const { listWorktrees } = scopedWorktrees([workspaceId]);
      const listRecentSpy = vi.spyOn(sessionIndex, 'listRecent');
      const realNow = Date.now.bind(Date);
      let offset = 800_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        clock.mockRestore();
        listRecentSpy.mockRestore();
      });
      const mine = async () =>
        (await listWorktrees()).items.filter((item) => item.repo_root === root);
      const recentCalls = () =>
        listRecentSpy.mock.calls.filter(([query]) => query?.includeArchived === true).length;

      const initial = await mine();
      expect(initial.map((item) => item.path)).toEqual([worktreeA]);
      expect(initial[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(recentCalls()).toBe(1);

      offset = 800_500;
      const cached = await mine();
      expect(cached.map((item) => item.path)).toEqual([worktreeA]);
      expect(cached[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(recentCalls()).toBe(1);

      await rm(alias);
      await symlink(targetB, alias, 'dir');

      offset = 801_000;
      const retargeted = await mine();
      expect(retargeted.map((item) => item.path)).toEqual([worktreeB]);
      expect(retargeted[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(recentCalls()).toBe(2);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'relists a TTL-cached locked worktree whose ancestor alias retargets during final cache validation',
    async () => {
      const { root, workspaceId } = await project('locked-alias-final-gen');
      const targetA = join(fixture.scratch, 'locked-alias-final-gen-a');
      const targetB = join(fixture.scratch, 'locked-alias-final-gen-b');
      const alias = join(fixture.scratch, 'locked-alias-final-gen-link');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'locked-alias-final-gen-wt', worktreeA);
      gitOutput(root, 'worktree', 'lock', worktreeA);
      await cp(worktreeA, worktreeB, { recursive: true });
      await symlink(targetA, alias, 'dir');

      const [entryName] = await readdir(join(root, '.git', 'worktrees'));
      const gitdirPath = join(root, '.git', 'worktrees', entryName!, 'gitdir');
      await writeFile(gitdirPath, `${join(alias, 'wt', '.git')}\n`);

      const session = await fixture.server.core.accessor.get(ISessionManager).create({
        workspaceId,
        workDir: join(alias, 'wt'),
        clientKind: 'desktop',
      });
      const { worktrees, listWorktrees } = scopedWorktrees([workspaceId]);
      const service = fixture.server.core.accessor.get(IWorktreeService);
      const listSpy = vi.spyOn(service, 'list');
      const inventoryProto = WorktreeInventory.prototype as unknown as {
        sampleCachedRepoGeneration(
          ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
          cached: unknown,
        ): Promise<string | undefined>;
        sourceMarkerStamp(checkoutRoot: string, controlDir?: string, linkedMainDir?: string): Promise<string>;
      };
      const originalSample = inventoryProto.sampleCachedRepoGeneration;
      const originalSourceStamp = inventoryProto.sourceMarkerStamp;
      let insideSample = 0;
      let armed = false;
      const finalSourceHeld = withResolvers();
      const releaseFinalSource = withResolvers();
      const stableSpy = vi
        .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
        .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
          if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
          insideSample += 1;
          try {
            return await originalSample.call(this, ref, cached);
          } finally {
            insideSample -= 1;
          }
        });
      const sourceSpy = vi
        .spyOn(inventoryProto, 'sourceMarkerStamp')
        .mockImplementation(async function (this: WorktreeInventory, checkoutRoot, controlDir, linkedMainDir) {
          const stamp = await originalSourceStamp.call(this, checkoutRoot, controlDir, linkedMainDir);
          if (armed && this === worktrees.inventory && insideSample > 0 && resolve(checkoutRoot) === resolve(root)) {
            armed = false;
            finalSourceHeld.resolve();
            await releaseFinalSource.promise;
          }
          return stamp;
        });
      const realNow = Date.now.bind(Date);
      let offset = 810_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        releaseFinalSource.resolve();
        sourceSpy.mockRestore();
        stableSpy.mockRestore();
        listSpy.mockRestore();
        clock.mockRestore();
      });
      const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(root)).length;

      const initial = await mine();
      expect(initial.map((item) => item.path)).toEqual([worktreeA]);
      expect(initial[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(repoCalls()).toBe(1);

      armed = true;
      offset = 810_500;
      const pending = mine();
      pending.catch(() => undefined);
      await finalSourceHeld.promise;
      await rm(alias);
      await symlink(targetB, alias, 'dir');
      releaseFinalSource.resolve();

      const refreshed = await pending;
      expect(refreshed.map((item) => item.path)).toEqual([worktreeB]);
      expect(repoCalls()).toBe(2);

      offset = 813_000;
      const settled = await mine();
      expect(settled.map((item) => item.path)).toEqual([worktreeB]);
      expect(settled[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(repoCalls()).toBe(2);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'reindexes cached sessions when an early cwd alias retargets while a peer alias probe blocks',
    async () => {
      const { root, workspaceId } = await project('session-alias-peer-batch');
      const targetA1 = join(fixture.scratch, 'session-peer-target-a1');
      const targetA2 = join(fixture.scratch, 'session-peer-target-a2');
      const targetB = join(fixture.scratch, 'session-peer-target-b');
      const aliasA = join(fixture.scratch, 'session-peer-alias-a');
      const aliasB = join(fixture.scratch, 'session-peer-alias-b');
      await mkdir(targetA1);
      await mkdir(targetA2);
      await mkdir(targetB);
      const worktreeA1 = join(targetA1, 'wt');
      const worktreeA2 = join(targetA2, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-peer-a1', worktreeA1);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-peer-a2', worktreeA2);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-peer-b', worktreeB);
      await symlink(targetA1, aliasA, 'dir');
      await symlink(targetB, aliasB, 'dir');

      const manager = fixture.server.core.accessor.get(ISessionManager);
      const sessionA = await manager.create({
        workspaceId,
        workDir: join(aliasA, 'wt'),
        clientKind: 'desktop',
      });
      const sessionB = await manager.create({
        workspaceId,
        workDir: join(aliasB, 'wt'),
        clientKind: 'desktop',
      });
      const { listWorktrees } = scopedWorktrees([workspaceId]);
      const sessionIndex = fixture.server.core.accessor.get(ISessionIndex);
      const listRecentSpy = vi.spyOn(sessionIndex, 'listRecent');
      const cwdA = resolve(aliasA, 'wt');
      const cwdB = resolve(aliasB, 'wt');
      let armed = false;
      const firstAliasResolved = withResolvers();
      const peerAliasHeld = withResolvers();
      const releasePeerAlias = withResolvers();
      const realNow = Date.now.bind(Date);
      let offset = 820_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        armed = false;
        fsRealpathHook.run = undefined;
        releasePeerAlias.resolve();
        clock.mockRestore();
        listRecentSpy.mockRestore();
      });
      fsRealpathHook.run = async (path, next) => {
        if (!armed) return next();
        if (resolve(path) === cwdA) {
          const resolved = await next();
          firstAliasResolved.resolve();
          return resolved;
        }
        if (resolve(path) === cwdB) {
          peerAliasHeld.resolve();
          await releasePeerAlias.promise;
        }
        return next();
      };
      const mine = async () =>
        new Map(
          (await listWorktrees()).items
            .filter((item) => item.repo_root === root)
            .map((item) => [item.path, item.sessions.map((ref) => ref.id)] as const),
        );
      const recentCalls = () =>
        listRecentSpy.mock.calls.filter(([query]) => query?.includeArchived === true).length;

      const initial = await mine();
      expect(initial.get(worktreeA1)).toEqual([sessionA.id]);
      expect(initial.get(worktreeA2)).toEqual([]);
      expect(initial.get(worktreeB)).toEqual([sessionB.id]);
      expect(recentCalls()).toBe(1);

      armed = true;
      offset = 820_500;
      const pending = mine();
      pending.catch(() => undefined);
      await Promise.all([firstAliasResolved.promise, peerAliasHeld.promise]);
      await rm(aliasA);
      await symlink(targetA2, aliasA, 'dir');
      armed = false;
      releasePeerAlias.resolve();

      const retargeted = await pending;
      expect(retargeted.get(worktreeA1)).toEqual([]);
      expect(retargeted.get(worktreeA2)).toEqual([sessionA.id]);
      expect(retargeted.get(worktreeB)).toEqual([sessionB.id]);
      expect(recentCalls()).toBe(2);

      offset = 821_500;
      const settled = await mine();
      expect(settled.get(worktreeA1)).toEqual([]);
      expect(settled.get(worktreeA2)).toEqual([sessionA.id]);
      expect(settled.get(worktreeB)).toEqual([sessionB.id]);
      expect(recentCalls()).toBe(2);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'relists a TTL-cached locked worktree without a .git marker when its ancestor alias retargets',
    async () => {
      const { root, workspaceId } = await project('locked-no-marker-retarget');
      const targetA = join(fixture.scratch, 'locked-no-marker-target-a');
      const targetB = join(fixture.scratch, 'locked-no-marker-target-b');
      const alias = join(fixture.scratch, 'locked-no-marker-alias');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'locked-no-marker-wt', worktreeA);
      gitOutput(root, 'worktree', 'lock', worktreeA);
      await cp(worktreeA, worktreeB, { recursive: true });
      await rm(join(worktreeA, '.git'));
      await rm(join(worktreeB, '.git'));
      await symlink(targetA, alias, 'dir');

      const [entryName] = await readdir(join(root, '.git', 'worktrees'));
      const gitdirPath = join(root, '.git', 'worktrees', entryName!, 'gitdir');
      await writeFile(gitdirPath, `${join(alias, 'wt', '.git')}\n`);

      const session = await fixture.server.core.accessor.get(ISessionManager).create({
        workspaceId,
        workDir: join(alias, 'wt'),
        clientKind: 'desktop',
      });
      const { listWorktrees } = scopedWorktrees([workspaceId]);
      const service = fixture.server.core.accessor.get(IWorktreeService);
      const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
      const originalLstat = hostFs.lstat.bind(hostFs);
      const coarseRoot = join(alias, 'wt');
      const lstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation(async (path) => {
        const info = await originalLstat(path);
        return resolve(path) === resolve(coarseRoot) ? { ...info, ino: 0, mtimeMs: 0 } : info;
      });
      const listSpy = vi.spyOn(service, 'list');
      const realNow = Date.now.bind(Date);
      let offset = 830_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        clock.mockRestore();
        lstatSpy.mockRestore();
        listSpy.mockRestore();
      });
      const mine = async () => (await listWorktrees()).items.filter((item) => item.repo_root === root);
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(root)).length;

      const initial = await mine();
      expect(initial.map((item) => item.path)).toEqual([worktreeA]);
      expect(initial[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(repoCalls()).toBe(1);

      offset = 830_500;
      const cached = await mine();
      expect(cached.map((item) => item.path)).toEqual([worktreeA]);
      expect(repoCalls()).toBe(1);

      await rm(alias);
      await symlink(targetB, alias, 'dir');

      offset = 831_000;
      const retargeted = await mine();
      expect(retargeted.map((item) => item.path)).toEqual([worktreeB]);
      expect(retargeted[0]?.sessions.map((ref) => ref.id)).toEqual([session.id]);
      expect(repoCalls()).toBe(2);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'revalidates an expired in-flight session snapshot before sharing it with a concurrent request',
    async () => {
      const { root, workspaceId } = await project('session-alias-inflight-share');
      const targetA1 = join(fixture.scratch, 'session-inflight-target-a1');
      const targetA2 = join(fixture.scratch, 'session-inflight-target-a2');
      const targetB = join(fixture.scratch, 'session-inflight-target-b');
      const aliasA = join(fixture.scratch, 'session-inflight-alias-a');
      const aliasB = join(fixture.scratch, 'session-inflight-alias-b');
      await mkdir(targetA1);
      await mkdir(targetA2);
      await mkdir(targetB);
      const worktreeA1 = join(targetA1, 'wt');
      const worktreeA2 = join(targetA2, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-inflight-a1', worktreeA1);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-inflight-a2', worktreeA2);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'session-inflight-b', worktreeB);
      await symlink(targetA1, aliasA, 'dir');
      await symlink(targetB, aliasB, 'dir');

      const manager = fixture.server.core.accessor.get(ISessionManager);
      const sessionA = await manager.create({
        workspaceId,
        workDir: join(aliasA, 'wt'),
        clientKind: 'desktop',
      });
      const sessionB = await manager.create({
        workspaceId,
        workDir: join(aliasB, 'wt'),
        clientKind: 'desktop',
      });
      const { listWorktrees } = scopedWorktrees([workspaceId]);
      const sessionIndex = fixture.server.core.accessor.get(ISessionIndex);
      const listRecentSpy = vi.spyOn(sessionIndex, 'listRecent');
      const cwdA = resolve(aliasA, 'wt');
      const cwdB = resolve(aliasB, 'wt');
      let armed = false;
      const firstAliasResolved = withResolvers();
      const peerAliasHeld = withResolvers();
      const releasePeerAlias = withResolvers();
      const realNow = Date.now.bind(Date);
      let offset = 840_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        armed = false;
        fsRealpathHook.run = undefined;
        releasePeerAlias.resolve();
        clock.mockRestore();
        listRecentSpy.mockRestore();
      });
      fsRealpathHook.run = async (path, next) => {
        if (!armed) return next();
        if (resolve(path) === cwdA) {
          const resolved = await next();
          firstAliasResolved.resolve();
          return resolved;
        }
        if (resolve(path) === cwdB) {
          peerAliasHeld.resolve();
          await releasePeerAlias.promise;
        }
        return next();
      };
      const mine = async () =>
        new Map(
          (await listWorktrees()).items
            .filter((item) => item.repo_root === root)
            .map((item) => [item.path, item.sessions.map((ref) => ref.id)] as const),
        );
      const recentCalls = () =>
        listRecentSpy.mock.calls.filter(([query]) => query?.includeArchived === true).length;

      const initial = await mine();
      expect(initial.get(worktreeA1)).toEqual([sessionA.id]);
      expect(initial.get(worktreeA2)).toEqual([]);
      expect(initial.get(worktreeB)).toEqual([sessionB.id]);
      expect(recentCalls()).toBe(1);

      armed = true;
      offset = 842_500;
      const first = mine();
      first.catch(() => undefined);
      await Promise.all([firstAliasResolved.promise, peerAliasHeld.promise]);
      await rm(aliasA);
      await symlink(targetA2, aliasA, 'dir');
      armed = false;

      offset = 842_600;
      const second = mine();
      second.catch(() => undefined);
      releasePeerAlias.resolve();

      await first;
      const shared = await second;
      expect(shared.get(worktreeA1)).toEqual([]);
      expect(shared.get(worktreeA2)).toEqual([sessionA.id]);
      expect(shared.get(worktreeB)).toEqual([sessionB.id]);
      expect(recentCalls()).toBe(3);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'reclassifies cached worktrees when the managed parent symlink retargets within and beyond the TTL',
    async () => {
      const { root, workspaceId } = await project('managed-parent-retarget');
      const targetA = join(fixture.scratch, 'managed-parent-target-a');
      const targetB = join(fixture.scratch, 'managed-parent-target-b');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'managed-parent-a', worktreeA);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'managed-parent-b', worktreeB);

      const service = fixture.server.core.accessor.get(IWorktreeService);
      const managedDir = service.worktreesDir(root);
      await mkdir(dirname(managedDir), { recursive: true });
      await symlink(targetA, managedDir, 'dir');

      const { listWorktrees } = scopedWorktrees([workspaceId]);
      const listSpy = vi.spyOn(service, 'list');
      const realNow = Date.now.bind(Date);
      let offset = 850_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        clock.mockRestore();
        listSpy.mockRestore();
      });
      const origins = async () =>
        new Map(
          (await listWorktrees()).items
            .filter((item) => item.repo_root === root)
            .map((item) => [item.path, item.origin] as const),
        );
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(root)).length;

      expect(await origins()).toEqual(
        new Map([
          [worktreeA, 'product'],
          [worktreeB, 'external'],
        ]),
      );
      expect(repoCalls()).toBe(1);

      offset = 850_500;
      expect((await origins()).get(worktreeA)).toBe('product');
      expect(repoCalls()).toBe(1);

      await rm(managedDir);
      await symlink(targetB, managedDir, 'dir');

      offset = 851_000;
      expect(await origins()).toEqual(
        new Map([
          [worktreeA, 'external'],
          [worktreeB, 'product'],
        ]),
      );
      expect(repoCalls()).toBe(2);

      offset = 851_500;
      expect((await origins()).get(worktreeB)).toBe('product');
      expect(repoCalls()).toBe(2);

      await rm(managedDir);
      await symlink(targetA, managedDir, 'dir');

      offset = 853_500;
      expect(await origins()).toEqual(
        new Map([
          [worktreeA, 'product'],
          [worktreeB, 'external'],
        ]),
      );
      expect(repoCalls()).toBe(3);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'relists a TTL-cached repository when the managed parent symlink retargets during final cache validation',
    async () => {
      const { root, workspaceId } = await project('managed-parent-final-gen');
      const targetA = join(fixture.scratch, 'managed-parent-final-a');
      const targetB = join(fixture.scratch, 'managed-parent-final-b');
      await mkdir(targetA);
      await mkdir(targetB);
      const worktreeA = join(targetA, 'wt');
      const worktreeB = join(targetB, 'wt');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'managed-parent-final-a', worktreeA);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'managed-parent-final-b', worktreeB);

      const service = fixture.server.core.accessor.get(IWorktreeService);
      const managedDir = service.worktreesDir(root);
      await mkdir(dirname(managedDir), { recursive: true });
      await symlink(targetA, managedDir, 'dir');

      const { worktrees, listWorktrees } = scopedWorktrees([workspaceId]);
      const listSpy = vi.spyOn(service, 'list');
      const inventoryProto = WorktreeInventory.prototype as unknown as {
        sampleCachedRepoGeneration(
          ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
          cached: unknown,
        ): Promise<string | undefined>;
        worktreeMarkersSample(cached: unknown): Promise<readonly string[] | undefined>;
      };
      const originalSample = inventoryProto.sampleCachedRepoGeneration;
      const originalMarkersSample = inventoryProto.worktreeMarkersSample;
      let insideSample = 0;
      let armed = false;
      const markersHeld = withResolvers();
      const releaseMarkers = withResolvers();
      const stableSpy = vi
        .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
        .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
          if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
          insideSample += 1;
          try {
            return await originalSample.call(this, ref, cached);
          } finally {
            insideSample -= 1;
          }
        });
      const markersSpy = vi
        .spyOn(inventoryProto, 'worktreeMarkersSample')
        .mockImplementation(async function (this: WorktreeInventory, cached) {
          const stamp = await originalMarkersSample.call(this, cached);
          if (armed && this === worktrees.inventory && insideSample > 0) {
            armed = false;
            markersHeld.resolve();
            await releaseMarkers.promise;
          }
          return stamp;
        });
      const realNow = Date.now.bind(Date);
      let offset = 860_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
      onTestFinished(() => {
        armed = false;
        releaseMarkers.resolve();
        markersSpy.mockRestore();
        stableSpy.mockRestore();
        listSpy.mockRestore();
        clock.mockRestore();
      });
      const origins = async () =>
        new Map(
          (await listWorktrees()).items
            .filter((item) => item.repo_root === root)
            .map((item) => [item.path, item.origin] as const),
        );
      const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(root)).length;

      expect((await origins()).get(worktreeA)).toBe('product');
      expect(repoCalls()).toBe(1);

      armed = true;
      offset = 860_500;
      const pending = origins();
      pending.catch(() => undefined);
      await markersHeld.promise;
      await rm(managedDir);
      await symlink(targetB, managedDir, 'dir');
      releaseMarkers.resolve();

      expect(await pending).toEqual(
        new Map([
          [worktreeA, 'external'],
          [worktreeB, 'product'],
        ]),
      );
      expect(repoCalls()).toBe(2);

      offset = 863_000;
      expect(await pending).toEqual(await origins());
      expect(repoCalls()).toBe(2);
    },
  );

  it('relists a TTL-cached repository when an external worktree registers during a slow second-pass source probe', async () => {
    const repo = await createRepo('ttl-second-pass-repo');
    const first = join(fixture.scratch, 'ttl-second-pass-first');
    const added = join(fixture.scratch, 'ttl-second-pass-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'ttl-second-pass-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'ttl-second-pass' });
    expect(workspace.code).toBe(0);

    const { worktrees, listWorktrees } = scopedWorktrees([workspace.data.id]);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
      worktreeRegistrySample(controlDir: string, worktreesDir: string, checkReftable?: boolean): Promise<string>;
      sourceMarkerStamp(checkoutRoot: string, controlDir?: string, linkedMainDir?: string): Promise<string>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const originalRegistrySample = inventoryProto.worktreeRegistrySample;
    const originalSourceStamp = inventoryProto.sourceMarkerStamp;
    let insideSample = 0;
    let armed = false;
    let sourceCalls = 0;
    let registryCalls = 0;
    let secondRegistryStarted = false;
    const secondRegistrySampled = withResolvers();
    const secondSourceHeld = withResolvers();
    const releaseSecondSource = withResolvers();
    const stableSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        insideSample += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideSample -= 1;
        }
      });
    const registrySpy = vi
      .spyOn(inventoryProto, 'worktreeRegistrySample')
      .mockImplementation(async function (this: WorktreeInventory, controlDir, worktreesDir, checkReftable) {
        const tracked = armed && this === worktrees.inventory && insideSample > 0;
        const callIndex = tracked ? ++registryCalls : 0;
        if (callIndex === 1) secondRegistryStarted = true;
        const stamp = await originalRegistrySample.call(this, controlDir, worktreesDir, checkReftable);
        if (callIndex === 1) secondRegistrySampled.resolve();
        return stamp;
      });
    const sourceSpy = vi
      .spyOn(inventoryProto, 'sourceMarkerStamp')
      .mockImplementation(async function (this: WorktreeInventory, checkoutRoot, controlDir, linkedMainDir) {
        const tracked = armed && this === worktrees.inventory && insideSample > 0;
        const callIndex = tracked ? ++sourceCalls : 0;
        const stamp = await originalSourceStamp.call(this, checkoutRoot, controlDir, linkedMainDir);
        if (callIndex === 1) {
          armed = false;
          secondSourceHeld.resolve();
          await releaseSecondSource.promise;
        }
        return stamp;
      });
    const realNow = Date.now.bind(Date);
    let offset = 870_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      armed = false;
      secondRegistrySampled.resolve();
      releaseSecondSource.resolve();
      sourceSpy.mockRestore();
      registrySpy.mockRestore();
      stableSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
    });
    const paths = async (): Promise<string[]> =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === slashPathOf(repo))
        .map((item) => item.path)
        .toSorted();
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(repo)).length;

    expect(await paths()).toEqual([slashPathOf(first)]);
    expect(repoCalls()).toBe(1);

    armed = true;
    offset = 870_500;
    const pending = paths();
    pending.catch(() => undefined);
    await secondSourceHeld.promise;
    if (secondRegistryStarted) await secondRegistrySampled.promise;
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'ttl-second-pass-added', added);
    releaseSecondSource.resolve();

    expect(await pending).toEqual([slashPathOf(first), slashPathOf(added)].toSorted());
    expect(repoCalls()).toBe(2);

    offset = 871_000;
    expect(await paths()).toEqual([slashPathOf(first), slashPathOf(added)].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('relists a TTL-cached repository when an external worktree registers during a slow final source probe on the second pass', async () => {
    const repo = await createRepo('ttl-second-stabilization-repo');
    const first = join(fixture.scratch, 'ttl-second-stabilization-first');
    const added = join(fixture.scratch, 'ttl-second-stabilization-added');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'ttl-second-stabilization-first', first);
    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'ttl-second-stabilization' });
    expect(workspace.code).toBe(0);

    const { worktrees, listWorktrees } = scopedWorktrees([workspace.data.id]);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const inventoryProto = WorktreeInventory.prototype as unknown as {
      sampleCachedRepoGeneration(
        ref: { key: string; listDir: string; controlDir: string; sourceStamp: string },
        cached: unknown,
      ): Promise<string | undefined>;
      worktreeRegistrySample(controlDir: string, worktreesDir: string, checkReftable?: boolean): Promise<string>;
      sourceMarkerStamp(checkoutRoot: string, controlDir?: string, linkedMainDir?: string): Promise<string>;
    };
    const originalSample = inventoryProto.sampleCachedRepoGeneration;
    const originalRegistrySample = inventoryProto.worktreeRegistrySample;
    const originalSourceStamp = inventoryProto.sourceMarkerStamp;
    let insideSample = 0;
    let armed = false;
    let sourceCalls = 0;
    let registryCalls = 0;
    let terminalRegistryStarted = false;
    const terminalRegistrySampled = withResolvers();
    const finalSourceHeld = withResolvers();
    const releaseFinalSource = withResolvers();
    const stableSpy = vi
      .spyOn(inventoryProto, 'sampleCachedRepoGeneration')
      .mockImplementation(async function (this: WorktreeInventory, ref, cached) {
        if (this !== worktrees.inventory) return originalSample.call(this, ref, cached);
        insideSample += 1;
        try {
          return await originalSample.call(this, ref, cached);
        } finally {
          insideSample -= 1;
        }
      });
    const registrySpy = vi
      .spyOn(inventoryProto, 'worktreeRegistrySample')
      .mockImplementation(async function (this: WorktreeInventory, controlDir, worktreesDir, checkReftable) {
        const tracked = armed && this === worktrees.inventory && insideSample > 0;
        const callIndex = tracked ? ++registryCalls : 0;
        if (callIndex === 2) terminalRegistryStarted = true;
        const stamp = await originalRegistrySample.call(this, controlDir, worktreesDir, checkReftable);
        if (callIndex === 2) terminalRegistrySampled.resolve();
        return stamp;
      });
    const sourceSpy = vi
      .spyOn(inventoryProto, 'sourceMarkerStamp')
      .mockImplementation(async function (this: WorktreeInventory, checkoutRoot, controlDir, linkedMainDir) {
        const tracked = armed && this === worktrees.inventory && insideSample > 0;
        const callIndex = tracked ? ++sourceCalls : 0;
        const stamp = await originalSourceStamp.call(this, checkoutRoot, controlDir, linkedMainDir);
        if (callIndex === 2) {
          armed = false;
          finalSourceHeld.resolve();
          await releaseFinalSource.promise;
        }
        return stamp;
      });
    const realNow = Date.now.bind(Date);
    let offset = 880_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      armed = false;
      terminalRegistrySampled.resolve();
      releaseFinalSource.resolve();
      sourceSpy.mockRestore();
      registrySpy.mockRestore();
      stableSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
    });
    const paths = async (): Promise<string[]> =>
      (await listWorktrees()).items
        .filter((item) => item.repo_root === slashPathOf(repo))
        .map((item) => item.path)
        .toSorted();
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(repo)).length;

    expect(await paths()).toEqual([slashPathOf(first)]);
    expect(repoCalls()).toBe(1);

    armed = true;
    offset = 880_500;
    const pending = paths();
    pending.catch(() => undefined);
    await finalSourceHeld.promise;
    if (terminalRegistryStarted) await terminalRegistrySampled.promise;
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'ttl-second-stabilization-added', added);
    releaseFinalSource.resolve();

    expect(await pending).toEqual([slashPathOf(first), slashPathOf(added)].toSorted());
    expect(repoCalls()).toBe(2);

    offset = 881_000;
    expect(await paths()).toEqual([slashPathOf(first), slashPathOf(added)].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('invalidates cached session snapshots within TTL when an explicit workspace promotes another worktree to primary', async () => {
    const repo = await createRepo('primary-promote-session-repo');
    const wtA = join(fixture.scratch, 'primary-promote-wt-a');
    const wtB = join(fixture.scratch, 'primary-promote-wt-b');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'primary-promote-a', wtA);
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'primary-promote-b', wtB);

    const workspace = await post<{ id: string }>('/workspaces', {
      root: wtA,
      additional_dirs: [wtB],
      name: 'primary-promote-ws',
    });
    expect(workspace.code).toBe(0);
    const workspaceId = workspace.data.id;

    const manager = fixture.server.core.accessor.get(ISessionManager);
    const session = await manager.create({
      workspaceId,
      workDir: wtA,
      clientKind: 'desktop',
    });

    const { listWorktrees } = scopedWorktrees([workspaceId]);
    const realNow = Date.now.bind(Date);
    let offset = 890_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
    });

    const sessionsByPath = async (): Promise<ReadonlyMap<string, readonly string[]>> =>
      new Map(
        (await listWorktrees()).items
          .filter((item) => item.repo_root === slashPathOf(repo))
          .map((item) => [item.path, item.sessions.map((ref) => ref.id)] as const),
      );

    const before = await sessionsByPath();
    expect(before.get(slashPathOf(wtA))).toEqual([session.id]);
    expect(before.get(slashPathOf(wtB))).toEqual([]);

    offset = 890_500;
    const promoted = await post<unknown>(`/workspaces/${workspaceId}/primary`, { path: wtB });
    expect(promoted.code).toBe(0);

    offset = 891_000;
    const after = await sessionsByPath();
    expect(after.get(slashPathOf(wtA))).toEqual([]);
    expect(after.get(slashPathOf(wtB))).toEqual([session.id]);
  });

  it('relists cached worktree branches when a nested symbolic ref in the HEAD chain retargets', async () => {
    const repo = await createRepo('nested-symref-repo');
    gitOutput(repo, 'branch', 'targetA');
    gitOutput(repo, 'branch', 'targetB');
    const wt = join(fixture.scratch, 'nested-symref-wt');
    gitOutput(repo, 'worktree', 'add', '-q', '-b', 'nested-symref-init', wt);
    gitOutput(repo, 'symbolic-ref', 'refs/heads/group/alias', 'refs/heads/targetA');
    gitOutput(wt, 'symbolic-ref', 'HEAD', 'refs/heads/group/alias');

    const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: 'nested-symref' });
    expect(workspace.code).toBe(0);

    const { worktrees, visibleWorkspaceIds } = scopedWorktrees([workspace.data.id]);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 900_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      listSpy.mockRestore();
      clock.mockRestore();
    });

    const branchOf = async (force = false): Promise<string | undefined> =>
      (await worktrees.inventory.list(force, { visibleWorkspaceIds }, true)).items.find(
        (item) => item.path === slashPathOf(wt),
      )?.branch;
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => resolve(cwd) === resolve(repo)).length;

    expect(await branchOf()).toBe('targetA');
    expect(repoCalls()).toBe(1);

    offset = 900_500;
    expect(await branchOf()).toBe('targetA');
    expect(repoCalls()).toBe(1);

    gitOutput(repo, 'symbolic-ref', 'refs/heads/group/alias', 'refs/heads/targetB');

    offset = 901_000;
    expect(await branchOf()).toBe('targetB');
    expect(repoCalls()).toBe(2);

    offset = 901_500;
    expect(await branchOf()).toBe('targetB');
    expect(repoCalls()).toBe(2);

    gitOutput(wt, 'symbolic-ref', 'refs/worktree/alias', 'refs/heads/targetA');
    gitOutput(wt, 'symbolic-ref', 'HEAD', 'refs/worktree/alias');

    offset = 902_000;
    expect(await branchOf()).toBe('targetA');
    expect(repoCalls()).toBe(3);

    gitOutput(wt, 'symbolic-ref', 'refs/worktree/alias', 'refs/heads/targetB');

    offset = 905_000;
    expect(await branchOf(true)).toBe('targetB');
    expect(repoCalls()).toBe(4);
  });

  it('reuses multi-repository TTL snapshots with consolidated generation validation', async () => {
    const repos: string[] = [];
    const workspaceIds: string[] = [];
    for (let r = 0; r < 3; r += 1) {
      const repo = await createRepo(`multi-repo-fast-${r}`);
      for (let w = 0; w < 5; w += 1) {
        gitOutput(
          repo,
          'worktree',
          'add',
          '-q',
          '-b',
          `multi-fast-${r}-${w}`,
          join(fixture.scratch, `multi-fast-${r}-wt-${w}`),
        );
      }
      const workspace = await post<{ id: string }>('/workspaces', { root: repo, name: `multi-repo-fast-${r}` });
      expect(workspace.code).toBe(0);
      repos.push(repo);
      workspaceIds.push(workspace.data.id);
    }

    const { listWorktrees } = scopedWorktrees(workspaceIds);
    const service = fixture.server.core.accessor.get(IWorktreeService);
    const hostFs = fixture.server.core.accessor.get(IHostFileSystem);
    const listSpy = vi.spyOn(service, 'list');
    const realNow = Date.now.bind(Date);
    let offset = 910_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const counts = { lstat: 0, readBytes: 0, readdir: 0 };
    const rawLstat = hostFs.lstat.bind(hostFs);
    const rawReadBytes = hostFs.readBytes.bind(hostFs);
    const rawReaddir = hostFs.readdir.bind(hostFs);
    const fsLstatSpy = vi.spyOn(hostFs, 'lstat').mockImplementation((...args) => {
      counts.lstat += 1;
      return rawLstat(...args);
    });
    const fsReadBytesSpy = vi.spyOn(hostFs, 'readBytes').mockImplementation((...args) => {
      counts.readBytes += 1;
      return rawReadBytes(...args);
    });
    const fsReaddirSpy = vi.spyOn(hostFs, 'readdir').mockImplementation((...args) => {
      counts.readdir += 1;
      return rawReaddir(...args);
    });
    onTestFinished(() => {
      fsReaddirSpy.mockRestore();
      fsReadBytesSpy.mockRestore();
      fsLstatSpy.mockRestore();
      listSpy.mockRestore();
      clock.mockRestore();
    });
    const repoSet = new Set(repos.map((repo) => resolve(repo)));
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => repoSet.has(resolve(cwd))).length;

    const initial = await listWorktrees();
    expect(initial.items).toHaveLength(15);
    expect(repoCalls()).toBe(3);

    counts.lstat = 0;
    counts.readBytes = 0;
    counts.readdir = 0;
    offset = 910_500;
    const warmHit = await listWorktrees();
    expect(warmHit.items).toHaveLength(15);
    expect(repoCalls()).toBe(3);
    expect(counts.readdir).toBeLessThanOrEqual(6);
    expect(counts.lstat).toBeLessThanOrEqual(600);
    expect(counts.readBytes).toBeLessThanOrEqual(250);

    counts.lstat = 0;
    counts.readBytes = 0;
    counts.readdir = 0;
    offset = 913_000;
    const postTtl = await listWorktrees();
    expect(postTtl.items).toHaveLength(15);
    expect(repoCalls()).toBe(3);
    expect(counts.readdir).toBeLessThanOrEqual(9);
    expect(counts.lstat).toBeLessThanOrEqual(900);
    expect(counts.readBytes).toBeLessThanOrEqual(400);
  });

  it('keeps size jobs alive when a scoped client scans only the session-attributed workspace after a primary swap', async () => {
    const repoA = await createRepo('reconcile-source-repo-a');
    const repoB = await createRepo('reconcile-source-repo-b');
    const wtA = join(fixture.scratch, 'reconcile-source-wt-a');
    const wtB = join(fixture.scratch, 'reconcile-source-wt-b');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'reconcile-source-a', wtA);
    gitOutput(repoB, 'worktree', 'add', '-q', '-b', 'reconcile-source-b', wtB);

    const workspaceA = await post<{ id: string }>('/workspaces', { root: repoA, name: 'reconcile-source-a' });
    const workspaceB = await post<{ id: string }>('/workspaces', {
      root: repoA,
      additional_dirs: [repoB],
      name: 'reconcile-source-b',
    });
    expect(workspaceA.code).toBe(0);
    expect(workspaceB.code).toBe(0);

    const manager = fixture.server.core.accessor.get(ISessionManager);
    await manager.create({
      workspaceId: workspaceB.data.id,
      workDir: wtA,
      clientKind: 'desktop',
    });

    const promoted = await post<unknown>(`/workspaces/${workspaceB.data.id}/primary`, { path: repoB });
    expect(promoted.code).toBe(0);

    const { worktrees } = scopedWorktrees([workspaceA.data.id, workspaceB.data.id]);
    const clientAIds = new Set([workspaceA.data.id, workspaceB.data.id]);
    const clientBIds = new Set([workspaceB.data.id]);
    const realNow = Date.now.bind(Date);
    let offset = 920_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const wtAStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let wtADuCalls = 0;
    let holdWtA = true;
    const releaseAll = (): void => {
      holdWtA = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || resolve(options.cwd) !== resolve(wtA)) {
        return realSpawn.call(this, command, args, options);
      }
      wtADuCalls += 1;
      if (!holdWtA) return realSpawn.call(this, command, args, options);
      wtAStarted.resolve();
      await new Promise<void>((resolveWaiter) => waiters.push(resolveWaiter));
      return realSpawn.call(this, command, args, options);
    });
    try {
      const initial = await worktrees.inventory.list(false, { visibleWorkspaceIds: clientAIds }, true);
      await wtAStarted.promise;
      const attributed = initial.items.find((item) => item.path === slashPathOf(wtA));
      expect(attributed?.workspace_id).toBe(workspaceB.data.id);
      expect(attributed?.size_status).toBe('measuring');

      offset = 923_000;
      const scoped = await worktrees.inventory.list(false, { visibleWorkspaceIds: clientBIds }, true);
      expect(scoped.items.some((item) => item.path === slashPathOf(wtA))).toBe(false);
      expect(scoped.items.some((item) => item.path === slashPathOf(wtB))).toBe(true);

      releaseAll();
      offset = 926_000;
      await eventually(async () => {
        const settled = await worktrees.inventory.list(false, { visibleWorkspaceIds: clientAIds }, true);
        expect(settled.items.find((item) => item.path === slashPathOf(wtA))?.size_status).toBe('ready');
      });
      expect(wtADuCalls).toBe(1);

      const extraPaths: string[] = [];
      for (let i = 0; i < WORKTREE_SIZE_CONCURRENCY + 1; i += 1) {
        const path = join(fixture.scratch, `reconcile-source-a-extra-${i}`);
        extraPaths.push(path);
        gitOutput(repoA, 'worktree', 'add', '-q', '-b', `reconcile-source-a-extra-${i}`, path);
      }
      const extraSet = new Set([resolve(wtA), ...extraPaths.map((p) => resolve(p))]);
      const extraStarted: string[] = [];
      const extraWaveStarted = withResolvers();
      holdWtA = true;
      spawnSpy.mockImplementation(async function (this: HostProcessService, command, args, options) {
        if (command !== 'du' || options?.cwd === undefined || !extraSet.has(resolve(options.cwd))) {
          return realSpawn.call(this, command, args, options);
        }
        extraStarted.push(resolve(options.cwd));
        if (!holdWtA) return realSpawn.call(this, command, args, options);
        if (extraStarted.length === WORKTREE_SIZE_CONCURRENCY) extraWaveStarted.resolve();
        await new Promise<void>((resolveWaiter) => waiters.push(resolveWaiter));
        return realSpawn.call(this, command, args, options);
      });

      offset = 929_000;
      await worktrees.inventory.list(true, { visibleWorkspaceIds: clientAIds }, true);
      await extraWaveStarted.promise;

      const deleted = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${workspaceA.data.id}`);
      expect(deleted.code).toBe(0);
      offset = 932_000;
      await worktrees.inventory.list(false, { visibleWorkspaceIds: clientBIds }, true);

      releaseAll();
      offset = 935_000;
      await eventually(async () => {
        const live = await worktrees.inventory.list(false, { visibleWorkspaceIds: clientBIds }, true);
        expect(live.items.find((item) => item.path === slashPathOf(wtB))?.size_status).toBe('ready');
      });
      expect(extraStarted).toHaveLength(WORKTREE_SIZE_CONCURRENCY);
    } finally {
      releaseAll();
      spawnSpy.mockRestore();
      clock.mockRestore();
    }
  });

  it('keeps shared repository size jobs alive when one source workspace is unregistered while another remains registered', async () => {
    const repoA = await createRepo('reconcile-multi-source-a');
    const repoB = await createRepo('reconcile-multi-source-b');
    const subA = join(repoA, 'nested-sub');
    await mkdir(subA);
    const wtA = join(fixture.scratch, 'reconcile-multi-source-wt-a');
    gitOutput(repoA, 'worktree', 'add', '-q', '-b', 'reconcile-multi-source-a', wtA);

    const wsA1 = await post<{ id: string }>('/workspaces', { root: repoA, name: 'reconcile-multi-a1' });
    const wsA2 = await post<{ id: string }>('/workspaces', { root: subA, name: 'reconcile-multi-a2' });
    const wsB = await post<{ id: string }>('/workspaces', { root: repoB, name: 'reconcile-multi-b' });
    expect(wsA1.code).toBe(0);
    expect(wsA2.code).toBe(0);
    expect(wsB.code).toBe(0);

    const { worktrees } = scopedWorktrees([wsA1.data.id]);
    const clientA1Ids = new Set([wsA1.data.id]);
    const clientA2Ids = new Set([wsA2.data.id]);
    const clientBIds = new Set([wsB.data.id]);
    const realNow = Date.now.bind(Date);
    let offset = 940_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    const realSpawn = HostProcessService.prototype.spawn;
    const wtAStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let wtADuCalls = 0;
    let holdWtA = true;
    const releaseAll = (): void => {
      holdWtA = false;
      for (const wake of waiters.splice(0)) wake();
    };
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd === undefined || resolve(options.cwd) !== resolve(wtA)) {
        return realSpawn.call(this, command, args, options);
      }
      wtADuCalls += 1;
      if (!holdWtA) return realSpawn.call(this, command, args, options);
      wtAStarted.resolve();
      await new Promise<void>((resolveWaiter) => waiters.push(resolveWaiter));
      return realSpawn.call(this, command, args, options);
    });
    try {
      await worktrees.inventory.list(false, { visibleWorkspaceIds: clientA1Ids }, true);
      await wtAStarted.promise;

      offset = 941_000;
      const secondClient = await worktrees.inventory.list(false, { visibleWorkspaceIds: clientA2Ids }, true);
      expect(secondClient.items.find((item) => item.path === slashPathOf(wtA))?.size_status).toBe('measuring');

      const deletedA1 = await fixture.request<{ deleted: boolean }>('DELETE', `/workspaces/${wsA1.data.id}`);
      expect(deletedA1.code).toBe(0);

      offset = 944_000;
      await worktrees.inventory.list(false, { visibleWorkspaceIds: clientBIds }, true);

      releaseAll();
      offset = 947_000;
      await eventually(async () => {
        const settled = await worktrees.inventory.list(false, { visibleWorkspaceIds: clientA2Ids }, true);
        expect(settled.items.find((item) => item.path === slashPathOf(wtA))?.size_status).toBe('ready');
      });
      expect(wtADuCalls).toBe(1);
    } finally {
      releaseAll();
      spawnSpy.mockRestore();
      clock.mockRestore();
    }
  });

  it('skips an obsolete in-flight scan for ordinary reads after a checkout pointer is repointed', async () => {
    const sourceA = await createRepo('flight-pointer-src-a');
    const sourceB = await createRepo('flight-pointer-src-b');
    const worktreeA = join(fixture.scratch, 'flight-pointer-wt-a');
    const worktreeB = join(fixture.scratch, 'flight-pointer-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'flight-pointer-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'flight-pointer-b', worktreeB);
    const gitDirA = join(fixture.scratch, 'flight-pointer-git-a');
    const gitDirB = join(fixture.scratch, 'flight-pointer-git-b');
    await rename(join(sourceA, '.git'), gitDirA);
    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirA}\n`);
    await rename(join(sourceB, '.git'), gitDirB);
    await writeFile(join(sourceB, '.git'), `gitdir: ${gitDirB}\n`);
    const workspace = await post<{ id: string }>('/workspaces', { root: sourceA, name: 'flight-pointer-repoint' });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const firstListHeld = withResolvers();
    const releaseFirstList = withResolvers();
    let holdFirstList = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (holdFirstList && resolve(cwd) === resolve(sourceA)) {
        holdFirstList = false;
        firstListHeld.resolve();
        await releaseFirstList.promise;
      }
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 950_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseFirstList.resolve();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (): Promise<[string, string][]> =>
      (await worktrees.inventory.list(false, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);

    const ordinary = entries();
    ordinary.catch(() => undefined);
    await firstListHeld.promise;

    await writeFile(join(sourceA, '.git'), `gitdir: ${gitDirB}\n`);
    offset = 950_500;
    expect(await entries()).toEqual([[worktreeB, sourceA]]);

    releaseFirstList.resolve();
    expect(await ordinary).toEqual([[worktreeB, sourceA]]);

    offset = 951_000;
    expect(await entries()).toEqual([[worktreeB, sourceA]]);
  });

  it('skips an obsolete in-flight scan for forced reads after a linked checkout pointer is repointed', async () => {
    const sourceA = await createRepo('forced-pointer-src-a');
    const sourceB = await createRepo('forced-pointer-src-b');
    const worktreeA = join(fixture.scratch, 'forced-pointer-wt-a');
    const worktreeB = join(fixture.scratch, 'forced-pointer-wt-b');
    gitOutput(sourceA, 'worktree', 'add', '-q', '-b', 'forced-pointer-a', worktreeA);
    gitOutput(sourceB, 'worktree', 'add', '-q', '-b', 'forced-pointer-b', worktreeB);
    const metadataB = join(sourceB, '.git', 'worktrees', 'forced-pointer-wt-b');
    const workspace = await post<{ id: string }>('/workspaces', { root: worktreeA, name: 'forced-pointer-repoint' });
    expect(workspace.code).toBe(0);

    const service = fixture.server.core.accessor.get(IWorktreeService);
    const originalList = service.list.bind(service);
    const worktrees = new SessionWorktreeService(fixture.server.core);
    const firstListHeld = withResolvers();
    const releaseFirstList = withResolvers();
    let holdFirstList = true;
    const listSpy = vi.spyOn(service, 'list').mockImplementation(async (cwd) => {
      if (holdFirstList && resolve(cwd) === resolve(worktreeA)) {
        holdFirstList = false;
        firstListHeld.resolve();
        await releaseFirstList.promise;
      }
      return originalList(cwd);
    });
    const realNow = Date.now.bind(Date);
    let offset = 955_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(async () => {
      releaseFirstList.resolve();
      listSpy.mockRestore();
      clock.mockRestore();
      await worktrees.close();
    });
    const filter = { visibleWorkspaceIds: new Set([workspace.data.id]) };
    const entries = async (force = false): Promise<[string, string][]> =>
      (await worktrees.inventory.list(force, filter, true)).items
        .filter((item) => item.workspace_id === workspace.data.id)
        .map((item) => [item.path, item.repo_root]);

    const ordinary = entries();
    ordinary.catch(() => undefined);
    await firstListHeld.promise;

    const dotGitA = join(worktreeA, '.git');
    await writeFile(dotGitA, `gitdir: ${metadataB}\n`);
    await writeFile(join(metadataB, 'gitdir'), `${dotGitA}\n`);
    offset = 955_500;
    expect(await entries(true)).toEqual([[worktreeA, sourceB]]);

    releaseFirstList.resolve();
    expect(await ordinary).toEqual([[worktreeA, sourceB]]);

    offset = 956_000;
    expect(await entries()).toEqual([[worktreeA, sourceB]]);
  });
});
