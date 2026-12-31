import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  abortPrompt,
  abortQueuedPrompt,
  bootstrap,
  ISessionIndex,
  ISessionManager,
  KapError,
  listPrompts,
  logSeed,
  moveQueuedPrompt,
  resolveLoggingConfig,
  shutdownApp,
  submitLegacyPrompt,
  submitPrompt,
  type KapOperationContext,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';
import type { SessionWorktreeService } from '#/kap/worktrees/sessionWorktreeService';
import type { PromptSubmission } from '#/kap/protocol/rest-prompt';
import {
  storedSessionWorktree,
  writeStoredWorktree,
  type StoredSessionWorktree,
} from '#/kap/worktrees/sessionWorktreeState';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly core: Scope; readonly sessionId: string };
}

const test = base.extend<HomeFixtures & OperationFixtures>({
  ...homeFixtures(),
  kap: async ({ testHome }, use) => {
    const { dataDir, home, workspace }: TestHome = testHome;
    const { app } = bootstrap(
      { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
      logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
    );
    const session = await app.accessor.get(ISessionManager).create({ workDir: workspace });
    await use({ core: app, sessionId: session.id });
    await shutdownApp(app);
  },
});

const hello: PromptSubmission = { content: [{ type: 'text', text: 'hello' }] };

const settingUp: StoredSessionWorktree = {
  repo_root: '/repo',
  setup: {
    status: 'running',
    purpose: 'create',
    request: { source_branch: 'main' },
    steps: [],
    commands_ran: 0,
    started_at: '2026-01-01T00:00:00.000Z',
  },
};

/** Stands in for a running worktree service: holding a prompt only needs one to exist. */
const worktrees = {} as SessionWorktreeService;

async function heldPromptId(core: Scope, sessionId: string): Promise<string | undefined> {
  const summary = await core.accessor.get(ISessionIndex).get(sessionId);
  return storedSessionWorktree(summary?.custom)?.held_prompt?.prompt_id;
}

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

test('a fresh session has no active or queued prompt', async ({ kap: { core, sessionId } }) => {
  expect(await listPrompts({ core }, { session_id: sessionId })).toEqual({ active: null, queued: [] });
});

test('an unknown session is reported with the protocol code', async ({ kap: { core } }) => {
  const error = await failure(listPrompts({ core }, { session_id: 'missing' }));
  expect(error.code).toBe(ErrorCode.SESSION_NOT_FOUND);
  expect(error.message).toBe('session missing does not exist');
});

test('moving or aborting a prompt that is not queued is reported as not found', async ({ kap: { core, sessionId } }) => {
  const target = { session_id: sessionId, agent_id: 'main', prompt_id: 'prompt-1' };

  const moved = await failure(moveQueuedPrompt({ core }, target, {}));
  expect([moved.code, moved.message]).toEqual([ErrorCode.PROMPT_NOT_FOUND, 'prompt prompt-1 is not queued']);

  const aborted = await failure(abortQueuedPrompt({ core }, target));
  expect([aborted.code, aborted.message]).toEqual([ErrorCode.PROMPT_NOT_FOUND, 'prompt prompt-1 is not queued']);

  const unknown = await failure(abortPrompt({ core }, { session_id: sessionId, prompt_id: 'prompt-1' }));
  expect(unknown.code).toBe(ErrorCode.PROMPT_NOT_FOUND);
});

test('a prompt sent while the worktree is being set up is held and acknowledged as queued', async ({ kap: { core, sessionId } }) => {
  await writeStoredWorktree(core, sessionId, () => settingUp);
  const context: KapOperationContext = { core, worktrees };
  const target = { session_id: sessionId, prompt_id: 'prompt-1' };

  const first = await submitPrompt(context, target, hello, { clientKind: 'cli' });
  expect(first).toEqual({
    prompt_id: 'prompt-1',
    user_message_id: 'prompt-1',
    content: hello.content,
    created_at: expect.any(String),
    status: 'queued',
    accepted_as: 'queue',
    submitted: true,
  });
  expect(await heldPromptId(core, sessionId)).toBe('prompt-1');

  expect(await submitPrompt(context, target, hello)).toBe(first);
});

test('reusing a prompt id for a different request is a conflict', async ({ kap: { core, sessionId } }) => {
  await writeStoredWorktree(core, sessionId, () => settingUp);
  const context: KapOperationContext = { core, worktrees };
  const target = { session_id: sessionId, prompt_id: 'prompt-1' };
  await submitPrompt(context, target, hello);

  const error = await failure(submitPrompt(context, target, { content: [{ type: 'text', text: 'something else' }] }));
  expect(error.code).toBe(ErrorCode.PROMPT_ID_CONFLICT);
});

test('the legacy submission returns the held prompt as a queued item', async ({ kap: { core, sessionId } }) => {
  await writeStoredWorktree(core, sessionId, () => settingUp);
  const context: KapOperationContext = { core, worktrees };

  const item = await submitLegacyPrompt(context, { session_id: sessionId }, { ...hello, prompt_id: 'prompt-1' });

  expect(item).toMatchObject({ prompt_id: 'prompt-1', status: 'queued', content: hello.content });
});

test('a prompt the worktree still holds is withdrawn instead of cancelled', async ({ kap: { core, sessionId } }) => {
  await writeStoredWorktree(core, sessionId, () => settingUp);
  const context: KapOperationContext = { core, worktrees };
  await submitPrompt(context, { session_id: sessionId, prompt_id: 'prompt-1' }, hello);

  expect(await abortPrompt(context, { session_id: sessionId, prompt_id: 'prompt-1' })).toEqual({ aborted: true });
  expect(await heldPromptId(core, sessionId)).toBeUndefined();
});
