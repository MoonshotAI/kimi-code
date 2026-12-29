import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { IProjectService, ISessionAdmission, ISessionIndex, ISessionManager, IWorktreeService, SESSION_PRESENCE_DIR } from '@moonshot-ai/agent-core-v2';
import { HostProcessService } from '@moonshot-ai/agent-core-v2/os/backends/node-local/hostProcessService';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { gitOutput, slashPathOf } from '@moonshot-ai/testkit/fixtures';

import { ErrorCode } from '../src/protocol/error-codes';
import type { Session } from '../src/protocol/session';
import { SessionWorktreeService } from '../src/services/worktrees/sessionWorktreeService';
import { WORKTREE_SIZE_CONCURRENCY } from '../src/services/worktrees/worktreeInventory';
import { authedFetch } from './helpers/auth';
import { storeDeletedProjectWorktrees, storeProjectWorktrees } from './helpers/projectWorktreeRecords';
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
  project?: {
    id: string;
    name: string;
    archived: boolean;
    deleted: boolean;
    worktree_id: string;
    state: string;
    thread_id?: string;
    thread_title?: string;
  };
}

interface Deletion {
  deleted: boolean;
  worktree?: { outcome: string; output?: string };
}

describe('server-v2 worktree inventory', () => {
  const fixture = useWorktreeServer('worktree-inventory');
  const { post, get, createRepo, addRemote, project, settledWorktree, forceRunning, stored, sessionEvents } =
    fixture;

  const scopedServices: SessionWorktreeService[] = [];
  afterEach(async () => {
    for (const service of scopedServices.splice(0)) await service.close();
  });

  async function listLegacyWorktrees(query = ''): Promise<{ items: WorktreeWire[]; total_size_bytes?: number }> {
    const listed = await get<{ items: WorktreeWire[]; total_size_bytes?: number }>(`/worktrees${query}`);
    expect(listed.code).toBe(0);
    return listed.data;
  }

  async function listWorktrees(query = ''): Promise<{ items: WorktreeWire[]; total_size_bytes?: number }> {
    return listLegacyWorktrees(`${query}${query === '' ? '?' : '&'}size_status=1`);
  }

  async function listedAt(path: string): Promise<WorktreeWire | undefined> {
    return (await listWorktrees()).items.find((item) => item.path === slashPathOf(path));
  }

  function deleteSession(id: string, body?: { remove_worktree?: boolean; delete_branch?: boolean }) {
    return post<Deletion>(`/sessions/${id}:delete`, body);
  }

  async function keepUndeletable(folder: string): Promise<void> {
    if (process.platform !== 'win32') {
      await chmod(folder, 0o500);
      onTestFinished(() => chmod(folder, 0o700).catch(() => undefined));
      return;
    }
    const processWorkingInFolder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { cwd: folder, stdio: 'ignore' });
    const exited = once(processWorkingInFolder, 'exit');
    onTestFinished(async () => {
      processWorkingInFolder.kill();
      await exited;
    });
    await once(processWorkingInFolder, 'spawn');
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

    const listed = await listWorktrees('?refresh=sizes');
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
    expect((await post<{ id: string }>('/workspaces', { root: first })).code).toBe(0);
    const plain = join(fixture.scratch, 'plain-folder');
    await mkdir(plain, { recursive: true });
    await post('/workspaces', { root: plain });

    const listSpy = vi.spyOn(fixture.server.core.accessor.get(IWorktreeService), 'list');
    const realNow = Date.now.bind(Date);
    let offset = 5_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });
    const repoCalls = () => listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    const mine = async () =>
      (await listWorktrees()).items.filter((item) => item.repo_root === root).map((item) => item.path);

    expect(await mine()).toEqual([first]);
    expect(repoCalls()).toBe(1);

    expect(await mine()).toEqual([first]);
    offset = 10_000;
    expect(await mine()).toEqual([first]);
    expect(repoCalls()).toBe(1);

    offset = 15_000;
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'two', second);
    expect(await mine()).toEqual([first, second].toSorted());
    expect(repoCalls()).toBe(2);
  });

  it('shares one in-flight scan across concurrent ordinary reads', async () => {
    const { root, workspaceId } = await project('flight-shared');
    const linked = join(fixture.scratch, 'flight-shared-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'flight-shared', linked);
    const service = new SessionWorktreeService(fixture.server.core);
    scopedServices.push(service);
    const filter = { visibleWorkspaceIds: new Set([workspaceId]) };

    const worktreeList = vi.spyOn(fixture.server.core.accessor.get(IWorktreeService), 'list');
    const sessionList = vi.spyOn(fixture.server.core.accessor.get(ISessionIndex), 'listRecent');
    onTestFinished(() => {
      worktreeList.mockRestore();
      sessionList.mockRestore();
    });

    const [first, second] = await Promise.all([
      service.inventory.list(false, filter, true),
      service.inventory.list(false, filter, true),
    ]);

    expect(first.items.map((item) => item.path)).toEqual([linked]);
    expect(second.items).toEqual(first.items);
    expect(worktreeList.mock.calls.filter(([cwd]) => cwd === root)).toHaveLength(1);
    expect(sessionList.mock.calls.filter(([query]) => query.includeArchived === true)).toHaveLength(1);
  });

  it('invalidates cached session snapshots within the TTL when sessions change', async () => {
    const { root, workspaceId } = await project('session-ttl');
    const session = await settledWorktree(workspaceId);
    const path = session.worktree!.path!;

    const listSpy = vi.spyOn(fixture.server.core.accessor.get(IWorktreeService), 'list');
    const realNow = Date.now.bind(Date);
    let offset = 45_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    onTestFinished(() => {
      clock.mockRestore();
      listSpy.mockRestore();
    });

    await listWorktrees();
    const initialCalls = listSpy.mock.calls.filter(([cwd]) => cwd === root).length;
    expect((await listedAt(path))?.sessions.map((ref) => ref.id)).toEqual([session.id]);

    offset = 45_500;
    const forked = await post<Session>(`/sessions/${session.id}:fork`, { title: 'forked-in-ttl' });
    expect((await listedAt(path))?.sessions).toHaveLength(2);

    offset = 45_800;
    await post(`/sessions/${forked.data.id}:archive`);
    expect((await listedAt(path))?.sessions.find((ref) => ref.id === forked.data.id)?.archived).toBe(true);

    offset = 46_100;
    expect((await deleteSession(forked.data.id)).data.deleted).toBe(true);
    expect((await listedAt(path))?.sessions.map((ref) => ref.id)).toEqual([session.id]);
    expect(listSpy.mock.calls.filter(([cwd]) => cwd === root)).toHaveLength(initialCalls);
  });

  it('matches sessions by directory boundary rather than string prefix', async () => {
    const { root, workspaceId } = await project('boundary');
    const app = join(fixture.scratch, 'app');
    const other = join(fixture.scratch, 'app-other');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'app', app);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'app-other', other);
    expect((await post<Session>('/sessions', { workspace_id: workspaceId, cwd: other, title: 'Other' })).code).toBe(0);

    const mine = (await listWorktrees()).items.filter((item) => item.repo_root === root);
    expect(mine.find((item) => item.path === app)?.sessions).toEqual([]);
    expect(mine.find((item) => item.path === other)?.sessions.map((ref) => ref.title)).toEqual(['Other']);
  });

  it('lists worktrees of an independent bare repository from its registered linked checkout', async () => {
    const source = await createRepo('bare-source');
    const bare = join(fixture.scratch, 'bare-source.git');
    gitOutput(fixture.scratch, 'clone', '-q', '--bare', source, bare);
    const linked = join(fixture.scratch, 'bare-linked');
    const sibling = join(fixture.scratch, 'bare-sibling');
    gitOutput(bare, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
    gitOutput(bare, 'worktree', 'add', '-q', '-b', 'sibling', sibling, 'HEAD');
    expect((await post<{ id: string }>('/workspaces', { root: linked })).code).toBe(0);

    const mine = (await listWorktrees()).items.filter((item) => item.repo_root === bare);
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
    });

    const listed = await listWorktrees();
    expect(mine(listed)).toHaveLength(count);
    expect(mine(listed).filter((item) => item.size_status === 'measuring')).toHaveLength(WORKTREE_SIZE_CONCURRENCY);
    expect(mine(listed).filter((item) => item.size_status === 'pending')).toHaveLength(
      count - WORKTREE_SIZE_CONCURRENCY,
    );
    expect(listed.total_size_bytes).toBeUndefined();

    await firstWaveStarted.promise;
    const refreshed = await listWorktrees('?refresh=sizes');
    expect(duCalls).toBe(WORKTREE_SIZE_CONCURRENCY);
    expect(mine(refreshed).every((item) => item.size_status === 'pending' || item.size_status === 'measuring')).toBe(
      true,
    );

    releaseAll();
    await eventually(async () => {
      const done = await listWorktrees();
      expect(done.items.every((item) => item.size_status === 'ready' && (item.size_bytes ?? 0) > 0)).toBe(true);
      expect(done.total_size_bytes).toBe(done.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0));
    });
    expect(peak).toBe(WORKTREE_SIZE_CONCURRENCY);
    expect(duCwds.filter((cwd) => expectedPaths.has(cwd))).toHaveLength(count);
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

    await listWorktrees('?refresh=sizes');
    await eventually(async () => {
      expect((await listedAt(path))?.size_status).toBe('failed');
    });
    expect(targetDuCalls).toBe(1);

    await listWorktrees();
    await listWorktrees();
    const settled = await listedAt(path);
    expect(settled?.size_status).toBe('failed');
    expect(settled?.size_bytes).toBeUndefined();
    expect(targetDuCalls).toBe(1);

    failDu = false;
    await listWorktrees('?refresh=sizes');
    await eventually(async () => {
      const item = await listedAt(path);
      expect(item?.size_status).toBe('ready');
      expect(item?.size_bytes).toBeGreaterThan(0);
    });
    expect(targetDuCalls).toBe(2);
  });

  it.skipIf(process.platform === 'win32')('falls back to walking when du cannot be spawned', async () => {
    const { root } = await project('size-no-du');
    const path = join(fixture.scratch, 'size-no-du-one');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'no-du-one', path);
    await writeFile(join(path, 'payload.bin'), 'x'.repeat(4096));
    const realSpawn = HostProcessService.prototype.spawn;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du') return realSpawn.call(this, command, args, options);
      throw Object.assign(new Error('spawn du ENOENT'), { code: 'ENOENT' });
    });
    onTestFinished(() => {
      spawnSpy.mockRestore();
    });

    await listWorktrees('?refresh=sizes');
    await eventually(async () => {
      const item = await listedAt(path);
      expect(item?.size_status).toBe('ready');
      expect(item?.size_bytes).toBeGreaterThanOrEqual(4096);
    });
  });

  it.skipIf(process.platform === 'win32')('marks a worktree size failed when its directory cannot be read', async () => {
    const { root } = await project('size-unreadable');
    const readyPath = join(fixture.scratch, 'size-unreadable-ready');
    const lockedPath = join(fixture.scratch, 'size-unreadable-locked');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'unreadable-ready', readyPath);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'unreadable-locked', lockedPath);
    const lockedDir = join(lockedPath, 'locked');
    await mkdir(lockedDir);
    await chmod(lockedDir, 0o000);
    onTestFinished(() => chmod(lockedDir, 0o700).catch(() => undefined));

    await listWorktrees('?refresh=sizes');
    await eventually(async () => {
      const listed = await listWorktrees();
      const ready = listed.items.find((item) => item.path === readyPath);
      const locked = listed.items.find((item) => item.path === lockedPath);
      expect(ready?.size_status).toBe('ready');
      expect(ready?.size_bytes).toBeGreaterThan(0);
      expect(locked?.size_status).toBe('failed');
      expect(locked?.size_bytes).toBeUndefined();
      expect(listed.total_size_bytes).toBeUndefined();
    });
  });

  it('keeps aborted size jobs visible to shutdown until their child processes settle', async () => {
    const { root } = await project('size-abort-close');
    const path = join(fixture.scratch, 'size-abort-close-wt');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'size-abort-close', path);
    const service = new SessionWorktreeService(fixture.server.core);
    scopedServices.push(service);
    const duStarted = withResolvers();
    const killCalled = withResolvers();
    const releaseExit = withResolvers();
    const realSpawn = HostProcessService.prototype.spawn;
    const spawnSpy = vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
      this: HostProcessService,
      command,
      args,
      options,
    ) {
      if (command !== 'du' || options?.cwd !== path) return realSpawn.call(this, command, args, options);
      const proc = await realSpawn.call(this, process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], options);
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
    expect(closed).toBe(false);

    releaseExit.resolve();
    await closing;
    expect(closed).toBe(true);
  });

  it('omits size_status for legacy clients and waits for refresh=sizes to settle', async () => {
    const { root } = await project('size-legacy');
    const count = WORKTREE_SIZE_CONCURRENCY + 2;
    const expectedPaths = new Set<string>();
    for (let i = 0; i < count; i++) {
      const path = join(fixture.scratch, `size-legacy-${i}`);
      expectedPaths.add(path);
      gitOutput(root, 'worktree', 'add', '-q', '-b', `size-legacy-${i}`, path);
    }
    const mine = (page: { items: WorktreeWire[] }) => page.items.filter((item) => item.repo_root === root);
    const realSpawn = HostProcessService.prototype.spawn;
    const allStarted = withResolvers();
    const waiters: (() => void)[] = [];
    let holdOpen = true;
    let active = 0;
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
    });

    const listed = await listLegacyWorktrees();
    expect(mine(listed)).toHaveLength(count);
    expect(mine(listed).every((item) => item.size_status === undefined && item.size_bytes === undefined)).toBe(true);
    expect(listed.total_size_bytes).toBeUndefined();

    await allStarted.promise;
    expect(duCalls).toBe(count);
    releaseAll();

    const refreshed = await listLegacyWorktrees('?refresh=sizes');
    expect(mine(refreshed).every((item) => item.size_status === undefined && (item.size_bytes ?? 0) > 0)).toBe(true);
    expect(refreshed.total_size_bytes).toBe(
      refreshed.items.reduce((sum, item) => sum + (item.size_bytes ?? 0), 0),
    );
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
    const second = await post('/worktrees:remove', { path });
    held.resolve();

    expect(second).toMatchObject({
      code: ErrorCode.WORKTREE_REMOVE_FAILED,
      details: { reason: 'session_busy', output: 'this worktree is already being removed' },
    });
    expect(spy).toHaveBeenCalledOnce();
    expect(prompt.code).toBe(ErrorCode.SESSION_BUSY);
    expect(prompt.msg).toContain('is being removed');
    expect((await removal).code).toBe(0);
    expect(existsSync(path)).toBe(false);
  });

  it('counts commits two worktrees share as lost only when both would be removed', async () => {
    const { root } = await project('inspect-together');
    const [first, second] = ['together-a', 'together-b'].map((name) => join(fixture.scratch, name)) as [string, string];
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'together-a', first);
    await writeFile(join(first, 'shared.txt'), 'shared\n');
    gitOutput(first, 'add', '.');
    gitOutput(first, 'commit', '-q', '-m', 'shared work');
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'together-b', second, 'together-a');
    const unpushed = async (paths: string[]) => {
      const inspected = await post<{ items: { path: string; unpushed_commits: number }[] }>('/worktrees:inspect', { paths });
      return inspected.data.items.map((item) => [item.path, item.unpushed_commits]);
    };

    expect(await unpushed([first])).toEqual([[first, 0]]);
    expect(await unpushed([first, second])).toEqual([[first, 1], [second, 1]]);
  });

  it('names a worktree git cannot read without hiding what the others would lose', async () => {
    const { root } = await project('inspect-broken');
    const [healthy, broken] = ['inspect-healthy', 'inspect-unreadable'].map((name) => join(fixture.scratch, name)) as [string, string];
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'inspect-healthy', healthy);
    gitOutput(root, 'worktree', 'add', '-q', '-b', 'inspect-unreadable', broken);
    await writeFile(join(healthy, 'new.txt'), 'x\n');
    await rm(join(broken, '.git'));
    await writeFile(join(broken, '.git'), 'gitdir: nowhere\n');

    const inspected = await post('/worktrees:inspect', { paths: [broken, healthy] });

    expect(inspected.data).toEqual({
      items: [{ path: healthy, branch: 'inspect-healthy', uncommitted_files: 1, unpushed_commits: 0, sessions: [] }],
      errors: { [broken]: { code: ErrorCode.FS_GIT_UNAVAILABLE, msg: expect.stringContaining(`of ${slashPathOf(broken)}.`) } },
    });
  });

  it('keeps a worktree whose session is open in another window or in the CLI', async () => {
    const { workspaceId } = await project('open-elsewhere');
    const session = await settledWorktree(workspaceId);
    const { path } = session.worktree as { path: string };
    const summary = (await fixture.server.core.accessor.get(ISessionIndex).get(session.id))!;
    const markers = join(fixture.home, 'sessions', summary.projectId, session.id, SESSION_PRESENCE_DIR);
    const elsewhere = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const exited = once(elsewhere, 'exit');
    onTestFinished(() => {
      elsewhere.kill('SIGKILL');
    });
    await once(elsewhere, 'spawn');
    expect(existsSync(markers)).toBe(true);
    await writeFile(
      join(markers, `${elsewhere.pid}-elsewhere.json`),
      JSON.stringify({ version: 1, pid: elsewhere.pid, hostname: hostname(), startedAt: Date.now() }),
    );

    const inspected = await post<{ items: { sessions: object[] }[] }>('/worktrees:inspect', { paths: [path] });
    expect(inspected.data.items[0]!.sessions).toEqual([{ id: session.id, title: '', archived: false, busy: true }]);
    const refused = await post('/worktrees:remove', { path });
    expect(refused).toMatchObject({
      code: ErrorCode.WORKTREE_REMOVE_FAILED,
      details: { reason: 'session_busy', output: 'a session that uses this worktree is open in another window or in the CLI' },
    });
    expect(existsSync(path)).toBe(true);

    elsewhere.kill('SIGKILL');
    await exited;
    expect((await post('/worktrees:remove', { path })).code).toBe(0);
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

  it('keeps the session deletion when the worktree directory cannot be removed', { timeout: 60_000 }, async () => {
    const { workspaceId } = await project('delete-failure');
    const lockedWorktree = async (): Promise<Session> => {
      const session = await settledWorktree(workspaceId);
      const locked = join(session.worktree!.path!, 'locked');
      await mkdir(locked);
      await writeFile(join(locked, 'file.txt'), 'x\n');
      await keepUndeletable(locked);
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

  describe('worktrees that belong to a project', () => {
    async function threadWorktree(name: string) {
      const root = await createRepo(name);
      const created = await post<{ id: string }>('/projects', { name, workspace_path: root });
      expect(created.code).toBe(0);
      await fixture.createWorkspace(root);
      const path = join(fixture.scratch, `${name}-thread`);
      const branch = `kimi/${name}`;
      gitOutput(root, 'worktree', 'add', '-q', '-b', branch, path);
      await writeFile(join(path, 'work.txt'), 'unsaved\n');
      return { root, path, branch, projectId: created.data.id };
    }

    async function expectRefused(path: string): Promise<void> {
      const removed = await post('/worktrees:remove', { path, delete_branch: true });
      expect(removed.code).toBe(ErrorCode.PROJECT_WORKTREE_OWNED);
      const inspected = await post<{ items: unknown[]; errors: Record<string, { code: number }> }>(
        '/worktrees:inspect',
        { paths: [path] },
      );
      expect(inspected.data.items).toEqual([]);
      expect(inspected.data.errors[path]?.code).toBe(ErrorCode.PROJECT_WORKTREE_OWNED);
    }

    it('lists the owning project and refuses to inspect or remove the worktree', async () => {
      const { root, path, branch, projectId } = await threadWorktree('owned');
      const plain = join(fixture.scratch, 'owned-plain');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'plain', plain);
      await storeProjectWorktrees(fixture.home, projectId, [
        { path, repoRoot: root, branch, threadId: 'thread-1', lastThreadTitle: 'Fix login' },
      ]);

      expect((await listedAt(path))?.project).toEqual({
        id: projectId,
        name: 'owned',
        archived: false,
        deleted: false,
        worktree_id: 'wt-00000000',
        state: 'in_use',
        thread_id: 'thread-1',
        thread_title: 'Fix login',
      });
      expect((await listedAt(plain))?.project).toBeUndefined();
      await expectRefused(path);
      expect(existsSync(join(path, 'work.txt'))).toBe(true);
      expect(gitOutput(root, 'branch', '--list', branch)).toContain(branch);
      expect((await post('/worktrees:remove', { path: plain })).code).toBe(0);
    });

    it.each(['kept', 'spare', 'attention', 'preparing', 'removing'])(
      'refuses a worktree in state %s',
      async (state) => {
        const { root, path, projectId } = await threadWorktree(`state-${state}`);
        await storeProjectWorktrees(fixture.home, projectId, [{ path, repoRoot: root, state }]);

        await expectRefused(path);
        expect(existsSync(join(path, 'work.txt'))).toBe(true);
      },
    );

    it('recognises the worktree through a symlink, a trailing slash and another letter case', async () => {
      const { root, path, projectId } = await threadWorktree('spelling');
      const link = join(fixture.scratch, 'spelling-link');
      await symlink(fixture.scratch, link, 'dir');
      const spellings = [join(link, 'spelling-thread'), `${path}/`];
      if (existsSync(path.toUpperCase())) spellings.push(path.toUpperCase());
      for (const stored of spellings) {
        await storeProjectWorktrees(fixture.home, projectId, [{ path: stored, repoRoot: root }]);
        expect((await listedAt(path))?.project?.id, stored).toBe(projectId);
        await expectRefused(path);
      }
      await storeProjectWorktrees(fixture.home, projectId, [{ path, repoRoot: root }]);
      for (const asked of spellings) await expectRefused(asked);
      expect(existsSync(join(path, 'work.txt'))).toBe(true);
    });

    it('protects the branch of a worktree whose folder is gone', async () => {
      const { root, path, branch, projectId } = await threadWorktree('gone');
      const link = join(fixture.scratch, 'gone-link');
      await symlink(fixture.scratch, link, 'dir');
      await storeProjectWorktrees(fixture.home, projectId, [
        { path: join(link, 'gone-thread'), repoRoot: root },
      ]);
      await rm(path, { recursive: true, force: true });

      const removed = await post('/worktrees:remove', { path, delete_branch: true });

      expect(removed.code).toBe(ErrorCode.PROJECT_WORKTREE_OWNED);
      expect(gitOutput(root, 'branch', '--list', branch)).toContain(branch);
    });

    it('follows a worktree that was moved with git', async () => {
      const { root, path, branch, projectId } = await threadWorktree('moved');
      await storeProjectWorktrees(fixture.home, projectId, [{ path, repoRoot: root, branch }]);
      const target = `${path}-elsewhere`;
      gitOutput(root, 'worktree', 'move', path, target);

      expect((await listedAt(target))?.project?.id).toBe(projectId);
      await expectRefused(target);
      expect(existsSync(join(target, 'work.txt'))).toBe(true);
    });

    it('refuses a worktree that holds the worktree of a project', async () => {
      const { root, projectId } = await threadWorktree('nested');
      const outer = join(fixture.scratch, 'nested-outer');
      const inner = join(outer, 'threads', 'inner');
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'outer', outer);
      gitOutput(root, 'worktree', 'add', '-q', '-b', 'inner', inner);
      await storeProjectWorktrees(fixture.home, projectId, [{ path: inner, repoRoot: root }]);

      expect((await listedAt(outer))?.project).toBeUndefined();
      await expectRefused(outer);
      expect(existsSync(inner)).toBe(true);
    });

    it('refuses worktrees of the repository while the records of its project cannot be read', async () => {
      const broken = await threadWorktree('unreadable');
      const other = await threadWorktree('unreadable-other');
      await writeFile(join(fixture.home, 'projects', broken.projectId, 'worktrees.json'), '{"version":1,"work');

      await expectRefused(broken.path);
      expect(existsSync(join(broken.path, 'work.txt'))).toBe(true);
      expect((await post('/worktrees:remove', { path: other.path })).code).toBe(0);
    });

    it('checks the owner again right before it removes the folder', async () => {
      const { root, path, projectId } = await threadWorktree('late');
      const worktrees = fixture.server.core.accessor.get(IWorktreeService);
      const remove = vi.spyOn(worktrees, 'remove');
      const admission = fixture.server.core.accessor.get(ISessionAdmission);
      const suspend = admission.suspend.bind(admission);
      const suspended = vi.spyOn(admission, 'suspend').mockImplementation((ids, reason) => {
        writeFileSync(
          join(fixture.home, 'projects', projectId, 'worktrees.json'),
          JSON.stringify({ version: 1, worktrees: [{ id: 'wt-late', path, repoRoot: root }] }),
        );
        return suspend(ids, reason);
      });
      onTestFinished(() => {
        remove.mockRestore();
        suspended.mockRestore();
      });

      const removed = await post('/worktrees:remove', { path });

      expect(removed.code).toBe(ErrorCode.PROJECT_WORKTREE_OWNED);
      expect(remove).not.toHaveBeenCalled();
      expect(existsSync(join(path, 'work.txt'))).toBe(true);
    });

    it('keeps the worktree when a session that ran in it is deleted with its worktree', async () => {
      const { root, path, projectId } = await threadWorktree('session-delete');
      await storeProjectWorktrees(fixture.home, projectId, [{ path, repoRoot: root }]);
      const session = await post<Session>('/sessions', { metadata: { cwd: path } });
      expect(session.code).toBe(0);

      const deleted = await deleteSession(session.data.id, { remove_worktree: true, delete_branch: true });

      expect(deleted.data).toMatchObject({ deleted: true, worktree: { outcome: 'kept_in_use' } });
      expect(existsSync(join(path, 'work.txt'))).toBe(true);
    });

    it('removes what a deleted project left behind', async () => {
      const { root, path, branch, projectId } = await threadWorktree('leftover');
      await rm(join(fixture.home, 'projects', projectId), { recursive: true });
      await storeDeletedProjectWorktrees(fixture.home, projectId, [{ path, repoRoot: root, branch, state: 'kept' }]);

      expect((await listedAt(path))?.project).toMatchObject({ id: projectId, deleted: true, state: 'kept' });
      const inspected = await post<{ items: { path: string; uncommitted_files: number }[] }>('/worktrees:inspect', {
        paths: [path],
      });
      expect(inspected.data.items).toMatchObject([{ path, uncommitted_files: 1 }]);
      expect((await post('/worktrees:remove', { path })).code).toBe(0);
      expect(existsSync(path)).toBe(false);
    });
  });
});
