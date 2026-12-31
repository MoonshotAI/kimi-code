import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import {
  bootstrap,
  cancelSession,
  createSession,
  getSession,
  hasSession,
  KapError,
  logSeed,
  resolveLoggingConfig,
  restoreSession,
  setSessionArchived,
  shutdownApp,
  type KapOperationContext,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';
import type { PlannedWorktreeSetup, SessionWorktreeService } from '#/kap/worktrees/sessionWorktreeService';
import type { SessionWorktree, WorktreeSetupRequest } from '#/kap/protocol/worktree';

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

const worktreeRequest: WorktreeSetupRequest = { source_branch: 'main' };

const plannedWorktree: SessionWorktree = {
  setup: {
    status: 'running',
    purpose: 'create',
    request: worktreeRequest,
    steps: [],
    commands_ran: 0,
    started_at: '2026-01-01T00:00:00.000Z',
  },
};

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

test('a created session can be read back with the same fields', async ({ kap: { core, workspace } }) => {
  const created = await createSession(
    { core },
    { workspace_root: workspace, title: 'First', metadata: { ticket: 'T-1', goal: 'reserved' } },
  );

  expect(created).toMatchObject({
    cwd: workspace,
    title: 'First',
    activity: 'idle',
    pending_interaction: 'none',
    archived: false,
    metadata: { ticket: 'T-1' },
    session_access: { writable: true },
  });
  expect(await hasSession({ core }, { session_id: created.id })).toBe(true);
  expect(await getSession({ core }, { session_id: created.id })).toMatchObject({
    id: created.id,
    workspace_id: created.workspace_id,
    cwd: workspace,
    title: 'First',
    metadata: { ticket: 'T-1' },
  });
});

test('a request that names no place to work is rejected with its details', async ({ kap: { core } }) => {
  const error = await failure(createSession({ core }, {}));

  expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
  expect(error.message).toBe('workspace_root: either workspace_id or workspace_root is required');
  expect(error.details).toEqual([
    { path: 'workspace_root', message: 'either workspace_id or workspace_root is required' },
  ]);
});

test('two different roots in one request are rejected', async ({ kap: { core, workspace } }) => {
  const error = await failure(createSession({ core }, { cwd: `${workspace}/elsewhere`, workspace_root: workspace }));

  expect(error.code).toBe(ErrorCode.VALIDATION_FAILED);
  expect(error.details).toEqual([
    {
      path: 'cwd',
      message: `cwd (${workspace}/elsewhere) must equal workspace_root (${workspace})`,
    },
  ]);
});

test('an unknown workspace or session is reported with its protocol code', async ({ kap: { core } }) => {
  const workspace = await failure(createSession({ core }, { workspace_id: 'missing' }));
  expect([workspace.code, workspace.message]).toEqual([
    ErrorCode.WORKSPACE_NOT_FOUND,
    'workspace missing does not exist',
  ]);

  expect(await hasSession({ core }, { session_id: 'missing' })).toBe(false);
  for (const run of [
    () => getSession({ core }, { session_id: 'missing' }),
    () => restoreSession({ core }, { session_id: 'missing' }),
    () => cancelSession({ core }, { session_id: 'missing' }, {}),
  ]) {
    const error = await failure(run());
    expect([error.code, error.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'session missing does not exist']);
  }
});

test('cancelling a session with nothing running reports that nothing was cancelled', async ({ kap: { core, workspace } }) => {
  const { id } = await createSession({ core }, { workspace_root: workspace });

  expect(await cancelSession({ core }, { session_id: id }, {})).toEqual({ cancelled: false });

  const error = await failure(cancelSession({ core }, { session_id: id }, { agent_id: 'nobody' }));
  expect([error.code, error.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'agent nobody does not exist']);
});

test('an archived session comes back live when restored', async ({ kap: { core, workspace } }) => {
  const { id } = await createSession({ core }, { workspace_root: workspace });
  await setSessionArchived(core.accessor, id, true);
  expect(await getSession({ core }, { session_id: id })).toMatchObject({ archived: true });

  expect(await restoreSession({ core }, { session_id: id })).toMatchObject({ id, archived: false });
});

test('a worktree request is planned before the session exists and started once it does', async ({ kap: { core, workspace } }) => {
  const start = vi.fn<SessionWorktreeService['start']>();
  const planCreate = vi.fn<SessionWorktreeService['planCreate']>(async (project) => ({
    workspaceId: project.id,
    stored: { ...plannedWorktree, repo_root: project.root },
    creation: {} as PlannedWorktreeSetup['creation'],
  }));
  const context: KapOperationContext = {
    core,
    worktrees: { planCreate, start } as Partial<SessionWorktreeService> as SessionWorktreeService,
  };

  const created = await createSession(context, {
    workspace_root: workspace,
    worktree: worktreeRequest,
    metadata: { ticket: 'T-2' },
  });

  expect(planCreate).toHaveBeenCalledWith(expect.objectContaining({ root: workspace }), worktreeRequest);
  expect(start).toHaveBeenCalledWith(created.id, await planCreate.mock.results[0]?.value);
  expect(created.worktree).toMatchObject(plannedWorktree);
  expect(created.metadata).toEqual({ ticket: 'T-2' });
});

test('a worktree request is refused where the host offers no worktrees', async ({ kap: { core, workspace } }) => {
  const error = await failure(createSession({ core }, { workspace_root: workspace, worktree: worktreeRequest }));

  expect(error.code).toBe(ErrorCode.WORKTREE_UNSUPPORTED);
});
