import type { TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import {
  bootstrap,
  interactions,
  ISessionManager,
  KapError,
  listSessionInteractions,
  logSeed,
  resolveLoggingConfig,
  respondToInteraction,
  shutdownApp,
  type KapOperationContext,
  type QuestionResult,
  type SessionApprovalResponse,
} from '#/index';
import { ErrorCode } from '#/kap/protocol/error-codes';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

interface OperationFixtures {
  readonly kap: { readonly context: KapOperationContext; readonly sessionId: string };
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
    await use({ context: { core: app }, sessionId: session.id });
    interactions.purgeSession(session.id);
    await shutdownApp(app);
  },
});

function parkApproval(sessionId: string): string {
  return interactions.enqueue({
    kind: 'approval',
    payload: { toolCallId: 'call_1', toolName: 'Bash', action: 'run', display: { kind: 'command', command: 'echo hi' } },
    tags: { agentId: 'main', sessionId, toolCallId: 'call_1' },
  }).id;
}

function parkQuestion(sessionId: string): string {
  return interactions.enqueue({
    kind: 'question',
    payload: { questions: [{ question: 'Which env?', options: [{ label: 'dev' }, { label: 'prod' }] }] },
    tags: { agentId: 'main', sessionId, toolCallId: 'call_2' },
  }).id;
}

async function failure(run: Promise<unknown>): Promise<KapError> {
  const error = await run.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(KapError);
  return error as KapError;
}

test('lists what a session is waiting on, and nothing once each is answered', async ({ kap: { context, sessionId } }) => {
  expect(await listSessionInteractions(context, { session_id: sessionId })).toEqual({ items: [] });

  const approvalId = parkApproval(sessionId);
  const questionId = parkQuestion(sessionId);
  const { items } = await listSessionInteractions(context, { session_id: sessionId });
  expect(items.map((item) => [item.interaction_id, item.kind]).toSorted()).toEqual(
    [
      [approvalId, 'approval'],
      [questionId, 'question'],
    ].toSorted(),
  );

  await respondToInteraction(context, { session_id: sessionId, interaction_id: approvalId }, { kind: 'approval', decision: 'approved' });
  await respondToInteraction(context, { session_id: sessionId, interaction_id: questionId }, { kind: 'question', dismissed: true });
  expect(await listSessionInteractions(context, { session_id: sessionId })).toEqual({ items: [] });
});

test('an approval reaches the waiting tool with the decision, scope and feedback the client sent', async ({ kap: { context, sessionId } }) => {
  const id = parkApproval(sessionId);
  const waiting = interactions.wait<SessionApprovalResponse>(id);

  const result = await respondToInteraction(
    context,
    { session_id: sessionId, interaction_id: id },
    { kind: 'approval', decision: 'rejected', feedback: 'not this one', selected_label: 'No' },
  );

  expect(result.outcome).toBe('rejected');
  expect(Number.isNaN(Date.parse(result.ended_at))).toBe(false);
  expect(await waiting).toEqual({ decision: 'rejected', scope: undefined, feedback: 'not this one', selectedLabel: 'No' });
});

test('question answers reach the tool keyed by question text with option labels', async ({ kap: { context, sessionId } }) => {
  const id = parkQuestion(sessionId);
  const waiting = interactions.wait<QuestionResult>(id);

  const result = await respondToInteraction(
    context,
    { session_id: sessionId, interaction_id: id },
    { kind: 'question', answers: { q_0: { kind: 'single', option_id: 'opt_0_1' } }, method: 'enter' },
  );

  expect(result.outcome).toBe('answered');
  expect(await waiting).toEqual({ answers: { 'Which env?': 'prod' }, method: 'enter' });
});

test('a dismissed question reaches the tool as no answer', async ({ kap: { context, sessionId } }) => {
  const id = parkQuestion(sessionId);
  const waiting = interactions.wait<QuestionResult>(id);

  const result = await respondToInteraction(context, { session_id: sessionId, interaction_id: id }, { kind: 'question', dismissed: true });

  expect(result.outcome).toBe('dismissed');
  expect(await waiting).toBeNull();
});

test('each way a response can miss is reported with its protocol error code', async ({ kap: { context, sessionId } }) => {
  const approve = { kind: 'approval', decision: 'approved' } as const;

  const noSession = await failure(respondToInteraction(context, { session_id: 'session_missing', interaction_id: 'x' }, approve));
  expect([noSession.code, noSession.message]).toEqual([ErrorCode.SESSION_NOT_FOUND, 'session session_missing does not exist']);

  const noList = await failure(listSessionInteractions(context, { session_id: 'session_missing' }));
  expect(noList.code).toBe(ErrorCode.SESSION_NOT_FOUND);

  const unknown = await failure(respondToInteraction(context, { session_id: sessionId, interaction_id: 'approval_missing' }, approve));
  expect([unknown.code, unknown.message]).toEqual([ErrorCode.INTERACTION_NOT_FOUND, 'interaction approval_missing not found']);

  const id = parkApproval(sessionId);
  const wrongKind = await failure(respondToInteraction(context, { session_id: sessionId, interaction_id: id }, { kind: 'question', dismissed: true }));
  expect([wrongKind.code, wrongKind.message]).toEqual([ErrorCode.VALIDATION_FAILED, `interaction ${id} is a approval, not a question`]);

  await respondToInteraction(context, { session_id: sessionId, interaction_id: id }, approve);
  const again = await failure(respondToInteraction(context, { session_id: sessionId, interaction_id: id }, approve));
  expect([again.code, again.message]).toEqual([ErrorCode.INTERACTION_ENDED, `interaction ${id} has ended`]);
});
