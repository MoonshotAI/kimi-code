import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import {
  abortPrompt,
  abortQueuedPrompt,
  bootstrap,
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
  type KapWorktreeHooks,
  type Scope,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';
import type { PromptItem, PromptSubmission } from '#/kap/protocol/rest-prompt';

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

function holdingWorktree(overrides: Partial<KapWorktreeHooks> = {}): KapWorktreeHooks {
  return {
    holdPrompt: async (_sessionId, promptId, submission): Promise<PromptItem> => ({
      prompt_id: promptId,
      user_message_id: promptId,
      status: 'queued',
      content: submission.content,
      created_at: '2026-01-01T00:00:00.000Z',
      metadata: submission.metadata,
    }),
    withdrawHeldPrompt: async () => false,
    skillsForCheckout: async (_sessionId, skills) => (skills === undefined ? undefined : [...skills]),
    ...overrides,
  };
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

test('a submission the worktree holds is acknowledged as queued, and a repeat gets the same answer', async ({ kap: { core, sessionId } }) => {
  const holdPrompt = vi.fn(holdingWorktree().holdPrompt);
  const context: KapOperationContext = { core, worktree: holdingWorktree({ holdPrompt }) };
  const target = { session_id: sessionId, prompt_id: 'prompt-1' };

  const first = await submitPrompt(context, target, hello, { clientKind: 'cli' });
  expect(first).toEqual({
    prompt_id: 'prompt-1',
    user_message_id: 'prompt-1',
    content: hello.content,
    created_at: '2026-01-01T00:00:00.000Z',
    status: 'queued',
    accepted_as: 'queue',
    submitted: true,
  });
  expect(holdPrompt).toHaveBeenCalledWith(sessionId, 'prompt-1', hello, 'cli', expect.any(Function));

  expect(await submitPrompt(context, target, hello)).toBe(first);
  expect(holdPrompt).toHaveBeenCalledTimes(1);
});

test('reusing a prompt id for a different request is a conflict', async ({ kap: { core, sessionId } }) => {
  const context: KapOperationContext = { core, worktree: holdingWorktree() };
  const target = { session_id: sessionId, prompt_id: 'prompt-1' };
  await submitPrompt(context, target, hello);

  const error = await failure(submitPrompt(context, target, { content: [{ type: 'text', text: 'something else' }] }));
  expect(error.code).toBe(ErrorCode.PROMPT_ID_CONFLICT);
});

test('the legacy submission returns the held prompt as a queued item', async ({ kap: { core, sessionId } }) => {
  const context: KapOperationContext = { core, worktree: holdingWorktree() };

  const item = await submitLegacyPrompt(context, { session_id: sessionId }, { ...hello, prompt_id: 'prompt-1' });

  expect(item).toMatchObject({ prompt_id: 'prompt-1', status: 'queued', content: hello.content });
});

test('a prompt the worktree still holds is withdrawn instead of cancelled', async ({ kap: { core, sessionId } }) => {
  const withdrawHeldPrompt = vi.fn(async () => true);
  const context: KapOperationContext = { core, worktree: holdingWorktree({ withdrawHeldPrompt }) };

  expect(await abortPrompt(context, { session_id: sessionId, prompt_id: 'prompt-1' })).toEqual({ aborted: true });
  expect(withdrawHeldPrompt).toHaveBeenCalledWith(sessionId, 'prompt-1');
});
