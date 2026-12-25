import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';

import { IProjectService, ISessionAdmission, ISessionIndex, ISessionManager, IWorktreeService, SESSION_PRESENCE_DIR } from '@moonshot-ai/agent-core-v2';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { gitOutput, slashPathOf } from '@moonshot-ai/testkit/fixtures';

import { ErrorCode } from '../src/protocol/error-codes';
import type { Session } from '../src/protocol/session';
import { authedFetch } from './helpers/auth';
import { storeDeletedProjectWorktrees, storeProjectWorktrees } from './helpers/projectWorktreeRecords';
import { useWorktreeServer, withResolvers, type Envelope } from './helpers/worktreeServer';

interface WorktreeWire {
  path: string;
  name: string;
  repo_root: string;
  workspace_id?: string;
  workspace_name?: string;
  branch?: string;
  origin: 'product' | 'external';
  size_bytes?: number;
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

  async function listWorktrees(query = ''): Promise<{ items: WorktreeWire[]; total_size_bytes?: number }> {
    const listed = await get<{ items: WorktreeWire[]; total_size_bytes?: number }>(`/worktrees${query}`);
    expect(listed.code).toBe(0);
    return listed.data;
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
    expect(product.size_bytes).toBeGreaterThan(0);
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
    expect(listed.total_size_bytes).toBe(
      listed.items.reduce((total, item) => total + (item.size_bytes ?? 0), 0),
    );
    expect((await listedAt(path))?.size_bytes).toBe(product.size_bytes);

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
