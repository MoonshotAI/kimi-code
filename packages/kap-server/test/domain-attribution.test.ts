import { join } from 'node:path';

import { FileTokenStorage, resolveKimiTokenStorageName } from '@moonshot-ai/kimi-code-account';

import { startServer } from '@moonshot-ai/kap-server';
import { createTestHome, startHttpFixture, type TestHome } from '@moonshot-ai/testkit/fixtures';
import type { KapHarness, KapTurn } from '@moonshot-ai/testkit/kap';
import { startKap } from '@moonshot-ai/testkit/kap';
import { agent, held, httpError, say, todoList, withUsage, type FakeModel, type ReplyStep } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base, onTestFinished } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());

interface FeedbackBody {
  readonly session_id: string;
  readonly model: string | null;
  readonly info: {
    readonly kind: string;
    readonly turn_id?: string;
    readonly reply_id?: string;
    readonly request_id?: string;
    readonly model_id?: string;
    readonly provider?: string;
    readonly is_kfc?: boolean;
    readonly participating_models?: ReadonlyArray<{
      readonly role: 'step' | 'subagent';
      readonly step?: number;
      readonly model_id: string;
      readonly provider: string;
      readonly is_kfc: boolean;
    }>;
  };
}

function withRequestId(id: string, step: ReplyStep): ReplyStep {
  return { ...step, headers: { 'x-trace-id': id, 'x-request-id': id } };
}

async function openFeedbackKap(model: FakeModel): Promise<{
  readonly kap: KapHarness;
  readonly home: TestHome;
  readonly submitted: FeedbackBody[];
  readonly seenAuth: Array<string | undefined>;
}> {
  const submitted: FeedbackBody[] = [];
  const seenAuth: Array<string | undefined> = [];
  const feedback = await startHttpFixture((req, res) => {
    void (async () => {
      if (req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      let raw = '';
      for await (const chunk of req) raw += String(chunk);
      seenAuth.push(req.headers.authorization);
      submitted.push(JSON.parse(raw) as FeedbackBody);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ feedback_id: submitted.length }));
    })().catch((error: unknown) => {
      res.writeHead(500).end(String(error));
    });
  });
  const home = await createTestHome('lineb-domain-attribution');
  await new FileTokenStorage(join(home.dataDir, 'credentials')).save(resolveKimiTokenStorageName({ oauthKey: 'kimi-code' }), {
    accessToken: 'test-feedback-token',
    refreshToken: 'test-refresh-token',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    expiresIn: 3600,
    scope: '',
    tokenType: 'Bearer',
  });
  const kap = await startKap({
    home,
    model,
    startServer,
    env: { KIMI_CODE_FEEDBACK_BASE_URL: `${feedback.origin}/` },
    config: {
      promptPrediction: { enabled: false },
      loopControl: { max_attempts_per_step: 2 },
      raw: '[providers."managed:kimi-code"]\ntype = "kimi"\n',
    },
  });
  onTestFinished(async () => {
    await kap.close();
    await feedback.close();
    await home.remove();
  });
  return { kap, home, submitted, seenAuth };
}

async function endedTurnWith(kap: KapHarness, sessionId: string, text: string): Promise<KapTurn> {
  const turns = await kap.turns(sessionId);
  const turn = turns.find((row) => row['status'] === 'ended' && row.items.some((item) => item['text'] === text));
  expect(turn, `expected ended turn containing ${JSON.stringify(text)} in ${JSON.stringify(turns.map((t) => t.items.map((i) => i['text'])))}`).toBeDefined();
  return turn!;
}

async function waitForTurnText(kap: KapHarness, sessionId: string, text: string): Promise<KapTurn> {
  let found: KapTurn | undefined;
  await expect.poll(async () => {
    found = (await kap.turns(sessionId)).find(
      (row) => row['status'] === 'ended' && row.items.some((item) => item['text'] === text),
    );
    return found !== undefined;
  }, { timeout: 15_000 }).toBe(true);
  return found!;
}

async function rateReply(
  kap: KapHarness,
  submitted: FeedbackBody[],
  sessionId: string,
  text: string,
): Promise<FeedbackBody> {
  const turn = await endedTurnWith(kap, sessionId, text);
  const reply = turn.items.find((item) => item.type === 'assistant_message' && item['text'] === text)
    ?? turn.items.findLast((item) => item.type === 'assistant_message');
  expect(reply).toBeDefined();
  const before = submitted.length;
  const result = await kap.rest.post<{ readonly feedback_id: number }>('/api/v1/feedback', {
    kind: 'turn',
    session_id: sessionId,
    turn_id: turn.turn_id,
    reply_id: reply!.item_id,
    rating: 'up',
  });
  expect(result.feedback_id).toBeGreaterThan(0);
  expect(submitted.length).toBe(before + 1);
  return submitted.at(-1)!;
}

describe('domain services and attribution over KAP', () => {
  test('attributes background subagent dispatch, meanwhile reply, and completion continuation across replies', async ({ model }) => {
    const { kap, submitted, seenAuth } = await openFeedbackKap(model);
    const session = await kap.createSession();
    const helperHold = model.hold('helper-finish');
    model.lane('subagent').script(
      held('helper-finish', withRequestId('req-helper', say('Helper summary.'))),
    );
    model.script(
      withRequestId('req-spawn', agent({ description: 'check part', prompt: 'Check the part.', run_in_background: true }, { id: 'spawn', text: 'Starting helper.' })),
      withRequestId('req-spawned', say('Helper is running.')),
      withRequestId('req-meanwhile', say('Meanwhile answer.')),
      withRequestId('req-continued', say('Helper has finished.')),
    );

    await kap.prompt(session.id, 'Start a background helper.');
    await waitForTurnText(kap, session.id, 'Helper is running.');
    await helperHold.reached();
    expect((await kap.session(session.id)).activity).toBe('background');

    const first = await rateReply(kap, submitted, session.id, 'Helper is running.');
    expect(first.info.request_id).toBe('req-spawned');
    expect(first.info.participating_models?.filter((entry) => entry.role === 'step').map((entry) => entry.step)).toEqual([1, 2]);
    for (const entry of first.info.participating_models?.filter((item) => item.role === 'subagent') ?? []) {
      expect(entry.model_id).toEqual(expect.any(String));
    }

    await kap.prompt(session.id, 'Answer me meanwhile.');
    await waitForTurnText(kap, session.id, 'Meanwhile answer.');
    expect((await kap.session(session.id)).activity).toBe('background');
    const meanwhile = await rateReply(kap, submitted, session.id, 'Meanwhile answer.');
    expect(meanwhile.info.request_id).toBe('req-meanwhile');
    expect(meanwhile.info.participating_models?.map((entry) => [entry.role, entry.step])).toEqual([['step', 1]]);

    helperHold.release();
    await kap.waitIdle(session.id);
    const continued = await rateReply(kap, submitted, session.id, 'Helper has finished.');
    expect(continued.info.request_id).toBe('req-continued');
    expect(continued.info.participating_models?.map((entry) => entry.role)).toEqual(['step']);

    await kap.restart();
    const afterRestart = await rateReply(kap, submitted, session.id, 'Helper has finished.');
    expect(afterRestart.info.request_id).toBe(continued.info.request_id);
    expect(afterRestart.info.participating_models).toEqual(continued.info.participating_models);
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((value) => value === 'Bearer test-feedback-token')).toBe(true);
  });

  test('attributes same-step 429 and stream-error retries to the settled request without leaking failed request ids', async ({ model }) => {
    const { kap, submitted, seenAuth } = await openFeedbackKap(model);
    const session = await kap.createSession();
    model.script(
      httpError(429, { message: 'rate limited', requestId: 'req-429-failed', traceId: 'req-429-failed' }),
      withRequestId('req-429-ok', withUsage({ input: 12, output: 4 }, say('Recovered from 429.'))),
      httpError(500, { message: 'upstream reset', requestId: 'req-stream-failed', traceId: 'req-stream-failed' }),
      withRequestId('req-stream-ok', withUsage({ input: 16, output: 5 }, say('Recovered from reset.'))),
    );

    await kap.prompt(session.id, 'First retry question.');
    await kap.waitIdle(session.id);
    const first = await rateReply(kap, submitted, session.id, 'Recovered from 429.');
    expect(first.info.request_id).toBe('req-429-ok');
    expect(first.info.request_id).not.toBe('req-429-failed');
    expect(first.info.model_id).toEqual(expect.any(String));
    expect(first.info.participating_models?.map((entry) => [entry.role, entry.step])).toEqual([['step', 1]]);

    await kap.prompt(session.id, 'Second retry question.');
    await kap.waitIdle(session.id);
    const second = await rateReply(kap, submitted, session.id, 'Recovered from reset.');
    expect(second.info.request_id).toBe('req-stream-ok');
    expect(second.info.request_id).not.toBe('req-stream-failed');
    expect(second.info.participating_models?.map((entry) => [entry.role, entry.step])).toEqual([['step', 1]]);

    await kap.restart();
    const replayedFirst = await rateReply(kap, submitted, session.id, 'Recovered from 429.');
    const replayedSecond = await rateReply(kap, submitted, session.id, 'Recovered from reset.');
    expect(replayedFirst.info.request_id).toBe('req-429-ok');
    expect(replayedSecond.info.request_id).toBe('req-stream-ok');
    expect(replayedFirst.info.participating_models).toEqual(first.info.participating_models);
    expect(replayedSecond.info.participating_models).toEqual(second.info.participating_models);
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((value) => value === 'Bearer test-feedback-token')).toBe(true);
  });

  test('restores undoable Todo state without undone items while keeping surviving turn attribution across undo, fork, and restart', async ({ model }) => {
    const { kap, submitted, seenAuth } = await openFeedbackKap(model);
    const session = await kap.createSession();
    model.script(
      withRequestId('req-todo-a-call', todoList([{ title: 'Task Alpha', status: 'in_progress' }])),
      withRequestId('req-todo-a-done', say('Alpha recorded.')),
      withRequestId('req-todo-b-call', todoList([{ title: 'Task Alpha', status: 'done' }, { title: 'Task Beta', status: 'in_progress' }])),
      withRequestId('req-todo-b-done', say('Beta recorded.')),
      withRequestId('req-fork-turn', say('Fork branch answer.')),
      withRequestId('req-read-todos', todoList()),
      withRequestId('req-after-undo', say('Remaining todos inspected.')),
    );

    await kap.prompt(session.id, 'Track Alpha.');
    await kap.waitIdle(session.id);
    await kap.prompt(session.id, 'Finish Alpha and add Beta.');
    await kap.waitIdle(session.id);

    const firstTurn = await endedTurnWith(kap, session.id, 'Alpha recorded.');
    const secondTurn = await endedTurnWith(kap, session.id, 'Beta recorded.');
    const forked = await kap.fork(session.id, { turn_index: 0, title: 'fork before beta' });
    await kap.prompt(forked.id, 'Fork follow-up.');
    await kap.waitIdle(forked.id);

    model.expectCacheBreak('undo removes turn two from history', { at: 'history' });
    await kap.undo(session.id, secondTurn.turn_id);
    await kap.waitIdle(session.id);
    await kap.restart();

    await kap.prompt(session.id, 'Read the current todo list.');
    await kap.waitIdle(session.id);
    const readTurn = await endedTurnWith(kap, session.id, 'Remaining todos inspected.');
    const transcript = JSON.stringify(readTurn.items);
    expect(transcript).toContain('Task Alpha');
    expect(transcript).not.toContain('Task Beta');

    const lastRequest = model.requests('main').at(-1)!;
    expect(lastRequest.rawBody).toContain('Task Alpha');
    expect(lastRequest.rawBody).not.toContain('Task Beta');

    const surviving = await rateReply(kap, submitted, session.id, 'Alpha recorded.');
    expect(surviving.info.request_id).toBe('req-todo-a-done');
    expect(surviving.info.participating_models?.map((entry) => [entry.role, entry.step])).toEqual([['step', 1], ['step', 2]]);
    expect(firstTurn.turn_id).not.toBe(secondTurn.turn_id);

    await kap.restart();
    const forkRating = await rateReply(kap, submitted, forked.id, 'Fork branch answer.');
    expect(forkRating.info.request_id).toBe('req-fork-turn');
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((value) => value === 'Bearer test-feedback-token')).toBe(true);
    expect(forkRating.info.participating_models?.map((entry) => [entry.role, entry.step])).toEqual([['step', 1]]);
  });
});
