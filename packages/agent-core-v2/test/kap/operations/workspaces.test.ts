import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  bootstrap,
  createSession,
  createWorkspace,
  deleteWorkspace,
  getContextItem,
  getContextSummary,
  getWorkspaceTrust,
  inspectWorktrees,
  KapError,
  listContextOutline,
  listTurnFileChanges,
  listWorkspaceGitBranches,
  listWorkspaces,
  listWorktrees,
  logSeed,
  lookupWorktree,
  readProjectConfigDirs,
  readTurnFileContent,
  resolveLoggingConfig,
  runSessionWorktreeAction,
  SessionWorktreeService,
  setWorkspacePrimaryDir,
  shutdownApp,
  trustWorkspace,
  untrustWorkspace,
  updateWorkspace,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope; readonly workspace: string };
}

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const { app } = bootstrap(
      { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    await use({ core: app, workspace });
    await shutdownApp(app);
  },
});

const MISSING = { workspace_id: 'wd_missing_000000000000' };

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

async function folder(parent: string, name: string): Promise<string> {
  const path = join(parent, name);
  await mkdir(path, { recursive: true });
  return path;
}

test('a workspace is registered with its source folders, renamed, re-rooted and removed', async ({ kap: { core, workspace } }) => {
  const docs = await folder(workspace, 'docs');

  const created = await createWorkspace({ core }, { root: workspace, name: 'Main', additional_dirs: ['docs'] });
  expect(created).toMatchObject({ root: workspace, name: 'Main', additional_dirs: [docs], session_count: 0 });
  expect((await listWorkspaces({ core })).items.map((item) => item.id)).toContain(created.id);
  expect(await readProjectConfigDirs({ core }, { root: workspace })).toEqual({ additional_dirs: [] });

  const renamed = await updateWorkspace({ core }, { workspace_id: created.id }, { name: 'Renamed' });
  expect(renamed).toMatchObject({ id: created.id, name: 'Renamed', additional_dirs: [docs] });

  const swapped = await setWorkspacePrimaryDir({ core }, { workspace_id: created.id }, { path: 'docs' });
  expect(swapped).toMatchObject({ id: created.id, root: docs });

  expect(await deleteWorkspace({ core }, { workspace_id: created.id })).toEqual({ deleted: true });
  expect((await listWorkspaces({ core })).items.map((item) => item.id)).not.toContain(created.id);
});

test('bad folders are refused with the reason and where it is', async ({ kap: { core, workspace } }) => {
  const relative = await failure(createWorkspace({ core }, { root: 'relative/path' }));
  expect([relative.code, relative.message, relative.details]).toEqual([
    ErrorCode.VALIDATION_FAILED,
    'root: root must be an absolute path',
    [{ path: 'root', message: 'root must be an absolute path' }],
  ]);

  const absent = await failure(createWorkspace({ core }, { root: join(workspace, 'absent') }));
  expect(absent.code).toBe(ErrorCode.FS_PATH_NOT_FOUND);

  const twice = await failure(createWorkspace({ core }, { root: workspace, additional_dirs: ['.'] }));
  expect([twice.code, twice.details]).toEqual([
    ErrorCode.WORKSPACE_DUPLICATE_DIR,
    [{ path: 'additional_dirs.0', directory: workspace }],
  ]);

  const created = await createWorkspace({ core }, { root: workspace });
  const outside = await failure(
    setWorkspacePrimaryDir({ core }, { workspace_id: created.id }, { path: await folder(workspace, 'other') }),
  );
  expect([outside.code, outside.message]).toEqual([
    ErrorCode.VALIDATION_FAILED,
    'path: path is not in the workspace dir set',
  ]);
});

test('an unknown workspace is reported by every call that names one', async ({ kap: { core } }) => {
  const calls = [
    () => updateWorkspace({ core }, MISSING, { name: 'Nope' }),
    () => deleteWorkspace({ core }, MISSING),
    () => getWorkspaceTrust({ core }, MISSING),
    () => trustWorkspace({ core }, MISSING),
    () => untrustWorkspace({ core }, MISSING),
    () => setWorkspacePrimaryDir({ core }, MISSING, { path: '.' }),
    () => listWorkspaceGitBranches({ core }, MISSING),
  ];
  for (const call of calls) {
    const error = await failure(call());
    expect([error.code, error.message]).toEqual([
      ErrorCode.WORKSPACE_NOT_FOUND,
      'workspace wd_missing_000000000000 does not exist',
    ]);
  }
});

test('trust is off until granted and can be revoked', async ({ kap: { core, workspace } }) => {
  const target = { workspace_id: (await createWorkspace({ core }, { root: workspace })).id };

  expect(await getWorkspaceTrust({ core }, target)).toEqual({ trusted: false });
  expect(await trustWorkspace({ core }, target)).toEqual({ trusted: true });
  expect(await getWorkspaceTrust({ core }, target)).toEqual({ trusted: true });
  expect(await untrustWorkspace({ core }, target)).toEqual({ trusted: false });
});

test('a folder that is not a git repository has no branches to offer', async ({ kap: { core, workspace } }) => {
  const created = await createWorkspace({ core }, { root: workspace });

  expect(await listWorkspaceGitBranches({ core }, { workspace_id: created.id })).toEqual({
    is_repo: false,
    dirty: false,
    remotes: [],
    branches: [],
    worktree_unavailable_reason: 'not_git_repo',
  });
});

test('worktree calls are refused where no worktree service runs', async ({ kap: { core, workspace } }) => {
  const calls = [
    () => listWorktrees({ core }, {}),
    () => inspectWorktrees({ core }, { paths: [workspace] }),
    () => lookupWorktree({ core }, { path: workspace }),
    () => runSessionWorktreeAction({ core }, { session_id: 'missing' }, 'retry'),
  ];
  for (const call of calls) expect((await failure(call())).code).toBe(ErrorCode.WORKTREE_UNSUPPORTED);
});

test('with a worktree service, a plain folder is known not to be a worktree', async ({ kap: { core, workspace } }) => {
  const worktrees = new SessionWorktreeService(core);
  try {
    const context = { core, worktrees };
    await createWorkspace(context, { root: workspace });

    expect((await listWorktrees(context, {})).items).toEqual([]);
    expect(await lookupWorktree(context, { path: workspace })).toEqual({ worktree: null, enclosing_repo_root: null });

    const session = await createSession(context, { workspace_root: workspace });
    const refusal = await failure(runSessionWorktreeAction(context, { session_id: session.id }, 'retry'));
    expect(refusal.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);
    const unknown = await failure(runSessionWorktreeAction(context, { session_id: 'missing' }, 'retry'));
    expect(unknown.code).toBe(ErrorCode.SESSION_NOT_FOUND);
  } finally {
    await worktrees.close();
  }
});

test('the context of a fresh session can be outlined, and unknown sessions and items are refused', async ({ kap: { core, workspace } }) => {
  const session = await createSession({ core }, { workspace_root: workspace });
  const target = { session_id: session.id };

  expect(await getContextSummary({ core }, target)).toMatchObject({ session_id: session.id, agent_id: 'main' });
  const outline = await listContextOutline({ core }, target, { limit: 1 });
  expect(outline.items.length).toBeLessThanOrEqual(1);
  expect(outline.has_more).toBe(outline.total > outline.items.length);
  expect((await listContextOutline({ core }, target, { role: 'user' })).items).toEqual([]);

  const item = await failure(getContextItem({ core }, { ...target, item_id: 'missing' }));
  expect([item.code, item.message]).toEqual([ErrorCode.MESSAGE_NOT_FOUND, 'Context item not found: missing']);
  expect((await failure(getContextSummary({ core }, { session_id: 'missing' }))).code).toBe(ErrorCode.SESSION_NOT_FOUND);
  expect((await failure(getContextSummary({ core }, target, { agent_id: 'nobody' }))).code).toBe(
    ErrorCode.SESSION_NOT_FOUND,
  );
});

test('a turn that never ran has no recorded file changes', async ({ kap: { core, workspace } }) => {
  const session = await createSession({ core }, { workspace_root: workspace });
  const target = { session_id: session.id };

  expect(await listTurnFileChanges({ core }, target, { turn_number: 1 })).toEqual({ changes: [], recorded: false });
  expect(await readTurnFileContent({ core }, target, { turn_number: 1, path: 'notes.md' })).toEqual({ content: null });
  const unknown = await failure(listTurnFileChanges({ core }, { session_id: 'missing' }, { turn_number: 1 }));
  expect([unknown.code, unknown.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'session missing does not exist']);
});
