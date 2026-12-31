import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import {
  archiveSession,
  archiveSessions,
  bootstrap,
  closeSessionAgent,
  createSession,
  deleteSession,
  forkSession,
  generateSessionTitle,
  getSession,
  hasSession,
  importSessions,
  KapError,
  listImportableSessions,
  listSessions,
  listSessionWarnings,
  logSeed,
  rateSession,
  resolveLoggingConfig,
  restoreSessions,
  shutdownApp,
  undoSession,
  updateSessionProfile,
  waitForSession,
  type Scope,
  type SessionRatingPort,
} from '#/index';
import { ConversationService } from '#/kap/events/conversationService';
import { ErrorCode } from '#/kap/protocol/error-codes';
import type { SessionWorktreeService } from '#/kap/worktrees/sessionWorktreeService';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope; readonly workspace: string; readonly conversations: ConversationService };
}

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const { app } = bootstrap(
      { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    const conversations = new ConversationService(app);
    await use({ core: app, workspace, conversations });
    conversations.dispose();
    await shutdownApp(app);
  },
});

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

function flatItems(page: Awaited<ReturnType<typeof listSessions>>): readonly { id: string }[] {
  if (!('items' in page)) throw new Error('expected a flat page');
  return page.items as readonly { id: string }[];
}

test('a new title and metadata are stored and returned with the agent state', async ({ kap: { core, workspace } }) => {
  const created = await createSession({ core }, { workspace_root: workspace, title: 'Before' });

  const updated = await updateSessionProfile(
    { core },
    { session_id: created.id },
    { title: 'After', metadata: { ticket: 'T-2' } },
  );

  expect(updated.session).toMatchObject({ id: created.id, title: 'After', metadata: { ticket: 'T-2' } });
  expect(updated.agent).toMatchObject({ status: 'idle', compacting: false });
  expect(await getSession({ core }, { session_id: created.id })).toMatchObject({
    title: 'After',
    metadata: { ticket: 'T-2' },
  });
});

test('the list shows a session until it is archived, and again after it is restored', async ({
  kap: { core, workspace },
}) => {
  const kept = await createSession({ core }, { workspace_root: workspace, title: 'Kept' });
  const shelved = await createSession({ core }, { workspace_root: workspace, title: 'Shelved' });
  const ids = async (): Promise<string[]> => flatItems(await listSessions({ core }, {})).map((item) => item.id);

  expect((await ids()).toSorted()).toEqual([kept.id, shelved.id].toSorted());

  expect(await archiveSession({ core }, { session_id: shelved.id })).toEqual({ archived: true });
  expect(await ids()).toEqual([kept.id]);
  expect(flatItems(await listSessions({ core }, { archived: 'true' })).map((item) => item.id)).toEqual([shelved.id]);

  expect(await restoreSessions({ core }, { ids: [shelved.id] })).toEqual({
    results: [{ id: shelved.id, ok: true }],
    succeeded: 1,
    failed: 0,
  });
  expect((await ids()).toSorted()).toEqual([kept.id, shelved.id].toSorted());
});

test('a batch reports a missing session in its own item and still handles the others', async ({
  kap: { core, workspace },
}) => {
  const created = await createSession({ core }, { workspace_root: workspace });

  const result = await archiveSessions({ core }, { ids: [created.id, 'missing', created.id] });

  expect(result.succeeded).toBe(1);
  expect(result.failed).toBe(1);
  expect(result.results).toEqual([
    { id: created.id, ok: true },
    { id: 'missing', ok: false, error: { code: ErrorCode.SESSION_NOT_FOUND, message: expect.any(String) } },
  ]);
  expect(await importSessions({ core }, { ids: ['missing'], target: 'desktop' })).toMatchObject({
    succeeded: 0,
    failed: 1,
  });
});

test('a page token from a different query is refused', async ({ kap: { core, workspace } }) => {
  await createSession({ core }, { workspace_root: workspace });
  await createSession({ core }, { workspace_root: workspace });
  const first = await listSessions({ core }, { page_size: 1 });
  const token = 'next_page_token' in first ? first.next_page_token : undefined;
  expect(token).toEqual(expect.any(String));

  const error = await failure(listSessions({ core }, { page_size: 1, page_token: token, archived: 'all' }));

  expect(error.code).toBe(ErrorCode.PAGE_TOKEN_MISMATCH);
  expect((await failure(listImportableSessions({ core }, { target: 'desktop', cursor: 'not-a-cursor' }))).code).toBe(
    ErrorCode.PAGE_TOKEN_MISMATCH,
  );
});

test('a fork is a new session with its own title, announced and listed beside the original', async ({
  kap: { core, workspace },
}) => {
  const source = await createSession({ core }, { workspace_root: workspace, title: 'Original' });

  const forked = await forkSession({ core }, { session_id: source.id }, { title: 'Branch' });

  expect(forked.id).not.toBe(source.id);
  expect(forked).toMatchObject({ title: 'Branch', cwd: workspace, workspace_id: source.workspace_id });
  expect(await hasSession({ core }, { session_id: forked.id })).toBe(true);
  expect((await failure(forkSession({ core }, { session_id: 'missing' }, {}))).code).toBe(
    ErrorCode.SESSION_NOT_FOUND,
  );
});

test('a fork waits for worktree setup, and deleting a session stops setup and removes the worktree', async ({ kap: { core, workspace } }) => {
  const source = await createSession({ core }, { workspace_root: workspace });
  const stopSetup = vi.fn<SessionWorktreeService['stopSetup']>(async () => {});
  const removeAfterSessionDeletion = vi.fn<SessionWorktreeService['inventory']['removeAfterSessionDeletion']>(
    async () => ({ outcome: 'removed' as const }),
  );
  const worktrees = {
    read: async () => ({
      repo_root: workspace,
      setup: {
        status: 'running',
        purpose: 'create',
        request: { source_branch: 'main' },
        steps: [],
        commands_ran: 0,
        started_at: '2026-01-01T00:00:00.000Z',
      },
    }),
    stopSetup,
    inventory: { removeAfterSessionDeletion },
  } as unknown as SessionWorktreeService;

  const refusal = await failure(forkSession({ core, worktrees }, { session_id: source.id }, {}));
  expect(refusal.code).toBe(ErrorCode.WORKTREE_STATE_INVALID);

  const deleted = await deleteSession(
    { core, worktrees },
    { session_id: source.id },
    { remove_worktree: true, delete_branch: true },
  );

  expect(deleted).toEqual({ deleted: true, worktree: { outcome: 'removed' } });
  expect(stopSetup).toHaveBeenCalledWith(source.id);
  expect(removeAfterSessionDeletion).toHaveBeenCalledWith(workspace, true);
  expect(await hasSession({ core }, { session_id: source.id })).toBe(false);
});

test('waiting on an idle session answers at once with nothing pending', async ({ kap: { core, workspace } }) => {
  const created = await createSession({ core }, { workspace_root: workspace });

  const waited = await waitForSession({ core }, { session_id: created.id }, { timeout_ms: 1000 });

  expect(waited).toMatchObject({
    session: { id: created.id, activity: 'idle', pending_interaction: 'none' },
    pending_interactions: [],
    timed_out: false,
  });
  expect((await failure(waitForSession({ core }, { session_id: 'missing' }, {}))).code).toBe(
    ErrorCode.SESSION_NOT_FOUND,
  );
});

test('undoing in a session that has no turn yet is refused', async ({ kap: { core, workspace, conversations } }) => {
  const created = await createSession({ core }, { workspace_root: workspace });

  const error = await failure(undoSession({ core, conversations }, { session_id: created.id }, { turn_id: 'missing' }));

  expect(error.code).toBe(ErrorCode.TURN_NOT_FOUND);
  await expect(undoSession({ core }, { session_id: created.id }, { turn_id: 'missing' })).rejects.toThrow(
    'this operation needs the conversation service in its context',
  );
});

test('a session without a prompt has no warnings, no title to generate and no side agent to close', async ({
  kap: { core, workspace },
}) => {
  const created = await createSession({ core }, { workspace_root: workspace });

  expect(await listSessionWarnings({ core }, { session_id: created.id })).toEqual({ warnings: [] });
  expect((await failure(generateSessionTitle({ core }, { session_id: created.id }, {}))).code).toBe(
    ErrorCode.SESSION_TITLE_UNAVAILABLE,
  );
  expect((await failure(closeSessionAgent({ core }, { session_id: created.id, agent_id: 'main' }))).code).toBe(
    ErrorCode.AGENT_NOT_CLOSABLE,
  );
  expect((await failure(listSessionWarnings({ core }, { session_id: 'missing' }))).code).toBe(
    ErrorCode.SESSION_NOT_FOUND,
  );
});

test('a rating is only offered for the latest finished turn, and reports reach the rating module', async ({
  kap: { core, workspace, conversations },
}) => {
  const created = await createSession({ core }, { workspace_root: workspace });
  const rating: SessionRatingPort = {
    whenReady: vi.fn(async () => {}),
    evaluate: vi.fn(() => ({ appearanceId: 'a-1', survey: 'session' as const })),
    report: vi.fn(),
  };
  const context = { core, conversations };

  expect(await rateSession(context, { session_id: created.id }, { op: 'evaluate', turn_id: 't-1' }, rating)).toEqual({
    appearance: null,
  });
  expect(rating.evaluate).not.toHaveBeenCalled();

  expect(
    await rateSession(
      context,
      { session_id: created.id },
      { op: 'respond', appearance_id: 'a-1', response: 'good' },
      rating,
    ),
  ).toBeNull();
  expect(rating.report).toHaveBeenCalledWith(created.id, { type: 'respond', appearanceId: 'a-1', response: 'good' });
});
