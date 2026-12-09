import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ensureMainAgent,
  getLiveSessionById,
  IAgentFullCompactionService,
  IAgentLifecycleService,
  MAIN_AGENT_ID,
} from '@moonshot-ai/agent-core-v2';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  appendFileSync(
    join(dir, '.git', 'config'),
    '[user]\n\temail = test@example.com\n\tname = Test\n[commit]\n\tgpgsign = false\n',
  );
  writeFileSync(join(dir, 'README.md'), '# test\n');
  git(dir, 'add', '--', 'README.md');
  git(dir, 'commit', '-q', '-m', 'init');
}

function stubCompacting(service: IAgentFullCompactionService): () => void {
  const originalDescriptor = Object.getOwnPropertyDescriptor(service, 'compacting');
  Object.defineProperty(service, 'compacting', {
    configurable: true,
    get: () => ({}) as never,
  });
  return () => {
    if (originalDescriptor === undefined) {
      delete (service as unknown as Record<string, unknown>)['compacting'];
      return;
    }
    Object.defineProperty(service, 'compacting', originalDescriptor);
  };
}

describe('worktree routes', () => {
  let home: string;
  let repo: string;
  let nonGit: string;
  let server: RunningServer;
  let workspaceId: string;

  async function createWorktree(name: string): Promise<{ path: string; branch?: string }> {
    const created = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${workspaceId}/worktrees`,
      headers: authHeaders(server),
      payload: { name },
    });
    expect(created.statusCode).toBe(200);
    return created.json().data.worktree;
  }

  async function removeWorktree(path: string): Promise<void> {
    const removed = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${workspaceId}/worktrees:remove`,
      headers: authHeaders(server),
      payload: { path, discard: 'all', force: true },
    });
    expect(removed.statusCode).toBe(200);
  }

  beforeAll(async () => {
    home = realpathSync.native(mkdtempSync(join(tmpdir(), 'kimi-worktree-routes-')));
    repo = join(home, 'repo');
    nonGit = join(home, 'non-git');
    initRepo(repo);
    mkdirSync(nonGit, { recursive: true });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      skipInstanceRegistry: true,
    });
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/v1/workspaces',
      headers: authHeaders(server),
      payload: { root: repo },
    });
    expect(created.statusCode).toBe(200);
    workspaceId = created.json().data.id;
  }, 60_000);

  afterAll(async () => {
    await server.close();
    rmSync(home, { recursive: true, force: true });
  });

  it('lists an empty worktree set and reports the repository root', async () => {
    const list = await server.app.inject({
      method: 'GET',
      url: `/api/v1/workspaces/${workspaceId}/worktrees`,
      headers: authHeaders(server),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.repo_root).toBe(realpathSync.native(repo).replaceAll('\\', '/'));
    expect(list.json().data.worktrees).toHaveLength(0);
  });

  it('creates a named worktree, lists it, and removes it', async () => {
    const worktree = await createWorktree('test-wt');
    expect(existsSync(worktree.path)).toBe(true);

    const list = await server.app.inject({
      method: 'GET',
      url: `/api/v1/workspaces/${workspaceId}/worktrees`,
      headers: authHeaders(server),
    });
    expect(list.json().data.worktrees.map((item: { path: string }) => item.path)).toContain(
      worktree.path,
    );

    await removeWorktree(worktree.path);
    expect(existsSync(worktree.path)).toBe(false);
  });

  it('creates a worktree from a base with a new branch', async () => {
    const created = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${workspaceId}/worktrees`,
      headers: authHeaders(server),
      payload: { name: 'branch-wt', base: 'main', branch: 'feat-worktree' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().data.worktree.branch).toBe('feat-worktree');
    await removeWorktree(created.json().data.worktree.path);
  });

  it('inspects a dirty worktree and reports one uncommitted file', async () => {
    const worktree = await createWorktree('dirty-wt');
    writeFileSync(join(worktree.path, 'dirty.txt'), 'dirty\n');

    const inspected = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${workspaceId}/worktrees:inspect-removal`,
      headers: authHeaders(server),
      payload: { path: worktree.path },
    });
    expect(inspected.statusCode).toBe(200);
    expect(inspected.json().data.uncommitted_files).toBe(1);
    expect(inspected.json().data.open_session_ids).toEqual([]);
    await removeWorktree(worktree.path);
  });

  it('removes a dirty worktree with an explicit discard count', async () => {
    const worktree = await createWorktree('count-wt');
    writeFileSync(join(worktree.path, 'dirty.txt'), 'dirty\n');

    const removed = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${workspaceId}/worktrees:remove`,
      headers: authHeaders(server),
      payload: {
        path: worktree.path,
        discard: { uncommitted_files: 1, unique_commits: 0 },
      },
    });
    expect(removed.statusCode).toBe(200);
    expect(existsSync(worktree.path)).toBe(false);
  });

  it('removes a worktree with discard all', async () => {
    const worktree = await createWorktree('all-wt');
    expect(existsSync(worktree.path)).toBe(true);

    const removed = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${workspaceId}/worktrees:remove`,
      headers: authHeaders(server),
      payload: { path: worktree.path, discard: 'all' },
    });
    expect(removed.statusCode).toBe(200);
    expect(existsSync(worktree.path)).toBe(false);
  });

  it('returns WORKSPACE_NOT_FOUND for an unknown workspace', async () => {
    const unknown = await server.app.inject({
      method: 'GET',
      url: '/api/v1/workspaces/wd_test_000000000000/worktrees',
      headers: authHeaders(server),
    });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json().code).toBe(40410);
  });

  it('returns VALIDATION_FAILED for a non-git workspace', async () => {
    const created = await server.app.inject({
      method: 'POST',
      url: '/api/v1/workspaces',
      headers: authHeaders(server),
      payload: { root: nonGit },
    });
    const failed = await server.app.inject({
      method: 'POST',
      url: `/api/v1/workspaces/${created.json().data.id}/worktrees`,
      headers: authHeaders(server),
      payload: {},
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.json().code).toBe(40001);
  });

  it('moves a session into a worktree', async () => {
    const session = await server.app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: authHeaders(server),
      payload: { workspace_id: workspaceId, metadata: { cwd: repo } },
    });
    expect(session.statusCode).toBe(200);
    const sessionId = session.json().data.id;
    const worktree = await createWorktree('move-wt');

    const moved = await server.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}:move`,
      headers: authHeaders(server),
      payload: { work_dir: worktree.path },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().code).toBe(0);
    expect(moved.json().data.cwd).toBe(worktree.path);

    await removeWorktree(worktree.path);
  });

  it('refuses to move a busy session with SESSION_BUSY', async () => {
    const session = await server.app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: authHeaders(server),
      payload: { workspace_id: workspaceId, metadata: { cwd: repo } },
    });
    const sessionId = session.json().data.id;
    const worktree = await createWorktree('busy-wt');

    const live = getLiveSessionById(server.core.accessor, sessionId);
    expect(live).toBeDefined();
    await ensureMainAgent(live!);
    const agent = live!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    expect(agent).toBeDefined();
    const restore = stubCompacting(agent!.accessor.get(IAgentFullCompactionService));
    try {
      const moved = await server.app.inject({
        method: 'POST',
        url: `/api/v1/sessions/${sessionId}:move`,
        headers: authHeaders(server),
        payload: { work_dir: worktree.path },
      });
      expect(moved.statusCode).toBe(200);
      expect(moved.json().code).toBe(40901);
    } finally {
      restore();
    }

    await removeWorktree(worktree.path);
  });
});
