import { IAgentLoopService } from '@moonshot-ai/agent-core-v2';
import { createFakeModel, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { InMemoryWireRecordPersistence, testAgent, type TestAgentContext } from '../../agent-core-v2/test/harness';
import { isSurveyTurnOrigin, readSurveyTurnBaseline, SurveyTurnCounter } from '#/session-rating/node/index';

const models = new Map<TestAgentContext, FakeModel>();

afterEach(async () => {
  const created = [...models.values()];
  models.clear();
  for (const model of created) {
    try {
      model.verify();
    } finally {
      await model.close();
    }
  }
});

function modelledAgent(persistence: InMemoryWireRecordPersistence): TestAgentContext {
  const model = createFakeModel();
  const ctx = testAgent({ persistence, model });
  models.set(ctx, model);
  return ctx;
}

function modelOf(ctx: TestAgentContext): FakeModel {
  const model = models.get(ctx);
  if (model === undefined) throw new Error('this agent has no fake model; create it with modelledAgent()');
  return model;
}

async function runUserTurn(ctx: TestAgentContext, text: string): Promise<void> {
  modelOf(ctx).script(say(`reply to ${text}`));
  await ctx.rpc.prompt({ input: [{ type: 'text', text }] });
  await ctx.untilTurnEnd();
}

async function restoredBaseline(records: readonly unknown[]) {
  const resumed = testAgent({
    persistence: new InMemoryWireRecordPersistence(records as never[]),
    autoConfigure: false,
  });
  await resumed.restorePersisted();
  return readSurveyTurnBaseline(resumed.get(IAgentLoopService).restoredJournalRecords());
}

async function freshAgent() {
  const ctx = modelledAgent(new InMemoryWireRecordPersistence([]));
  await ctx.restorePersisted();
  return { ctx };
}

describe('survey turn baseline', () => {
  it('counts prompts even when no context.append_message follows and exposes recovery', () => {
    const completed = [
      { type: 'metadata', protocol_version: '1.5', created_at: 1 },
      { type: 'turn.prompt', origin: { kind: 'user' }, time: 10 },
      { type: 'turn.ended', turnId: 0, reason: 'completed', requestId: 'req-1', time: 20 },
    ];
    expect(readSurveyTurnBaseline(completed)).toEqual({
      count: 1,
      recovery: {
        userTurnCount: 1,
        firstPromptAt: 10,
        origin: { kind: 'user' },
        requestId: 'req-1',
        endedAt: 20,
      },
    });
    expect(readSurveyTurnBaseline([
      ...completed,
      { type: 'turn.prompt', origin: { kind: 'user' }, time: 30 },
      { type: 'turn.ended', turnId: 1, reason: 'blocked', promptIds: ['p2'], time: 40 },
    ])).toEqual({ count: 2 });
  });

  it('returns an uncountable baseline when compaction hides earlier prompt provenance', () => {
    const baseline = readSurveyTurnBaseline([
      { type: 'context.append_message', message: { role: 'user', content: [], origin: { kind: 'user' } }, time: 10 },
      { type: 'turn.prompt', origin: { kind: 'user' }, time: 20 },
      { type: 'turn.ended', turnId: 0, reason: 'completed', time: 30 },
    ]);

    expect(baseline.count).toBeUndefined();
    expect(baseline.recovery).toBeUndefined();
  });

  it('does not invent a count for unclassifiable or corrupt history', () => {
    expect(readSurveyTurnBaseline([null]).count).toBeUndefined();
    expect(readSurveyTurnBaseline([
      { type: 'turn.prompt', origin: { kind: 'future_origin' } },
    ]).count).toBeUndefined();
    expect(readSurveyTurnBaseline([]).count).toBe(0);
  });

  it('matches between the live agent and a restore from its journal', async () => {
    const { ctx } = await freshAgent();
    await runUserTurn(ctx, 'one');
    await runUserTurn(ctx, 'two');

    expect(readSurveyTurnBaseline(ctx.get(IAgentLoopService).restoredJournalRecords()).count).toBe(2);
    await expect(restoredBaseline(await ctx.persistedWireRecords()).then((b) => b.count)).resolves.toBe(2);
  });

  it('does not drop undone turns', async () => {
    const { ctx } = await freshAgent();
    await runUserTurn(ctx, 'one');
    await runUserTurn(ctx, 'two');
    await runUserTurn(ctx, 'three');
    await ctx.rpc.undoHistory({ count: 2 });

    expect(readSurveyTurnBaseline(ctx.get(IAgentLoopService).restoredJournalRecords()).count).toBe(3);
    await expect(restoredBaseline(await ctx.persistedWireRecords()).then((b) => b.count)).resolves.toBe(3);
  });

  it('keeps turns from before a context clear', async () => {
    const { ctx } = await freshAgent();
    await runUserTurn(ctx, 'one');
    modelOf(ctx).expectCacheBreak('clearing the context starts a new history', { at: 'history' });
    await ctx.rpc.clearContext({});
    await runUserTurn(ctx, 'two');

    expect(readSurveyTurnBaseline(ctx.get(IAgentLoopService).restoredJournalRecords()).count).toBe(2);
    await expect(restoredBaseline(await ctx.persistedWireRecords()).then((b) => b.count)).resolves.toBe(2);
  });

  it('keeps turns from before a compaction', async () => {
    const { ctx } = await freshAgent();
    await runUserTurn(ctx, 'one');
    await runUserTurn(ctx, 'two');
    const completed = ctx.once('compaction.completed');
    modelOf(ctx).lane('compaction').script(say('Compacted summary.'));
    await ctx.rpc.beginCompaction({});
    await completed;
    await runUserTurn(ctx, 'three');

    expect(readSurveyTurnBaseline(ctx.get(IAgentLoopService).restoredJournalRecords()).count).toBe(3);
    await expect(restoredBaseline(await ctx.persistedWireRecords()).then((b) => b.count)).resolves.toBe(3);
  });

  it('counts only the turns a fork from a history point inherits', async () => {
    const { ctx } = await freshAgent();
    await runUserTurn(ctx, 'one');
    await runUserTurn(ctx, 'two');
    await runUserTurn(ctx, 'three');
    const records = await ctx.persistedWireRecords();
    const thirdPrompt = records.findIndex((record, index) => (
      record.type === 'turn.prompt' &&
      records.slice(0, index).filter((prior) => prior.type === 'turn.prompt').length === 2
    ));

    await expect(restoredBaseline(records.slice(0, thirdPrompt)).then((b) => b.count)).resolves.toBe(2);
    await expect(restoredBaseline(records).then((b) => b.count)).resolves.toBe(3);
  });
});

describe('survey turn counting', () => {
  it.each([
    [undefined, undefined],
    [null, undefined],
    [{ kind: 'user' }, undefined],
    [{ kind: 'skill_activation', trigger: 'user-slash' }, undefined],
    [{ kind: 'plugin_command', trigger: 'user-slash' }, undefined],
    [{ kind: 'injection' }, 1],
    [{ kind: 'shell_command', phase: 'input' }, 1],
    [{ kind: 'future_origin' }, 1],
  ])('keeps the historical message provenance policy for %j', (origin, expected) => {
    const counter = new SurveyTurnCounter();
    counter.observe({ type: 'context.append_message', message: { role: 'user', origin } }, 0);
    counter.observe({ type: 'turn.prompt', origin: { kind: 'user' } }, 1);

    expect(counter.count).toBe(expected);
  });

  it('distinguishes an empty history from an unclassifiable or corrupt history', () => {
    const empty = new SurveyTurnCounter();
    const unknown = new SurveyTurnCounter();
    unknown.observe({ type: 'turn.prompt', origin: { kind: 'user' } }, 0);
    unknown.observe({ type: 'turn.prompt', origin: { kind: 'future_origin' } }, 1);
    unknown.observe({ type: 'turn.prompt', origin: { kind: 'user' } }, 2);
    const corrupt = new SurveyTurnCounter();
    corrupt.observe({ type: 'turn.prompt', origin: { kind: 'user' } }, 0);
    corrupt.invalidate();
    expect([empty.count, unknown.count, corrupt.count]).toEqual([0, undefined, undefined]);
  });

  it('counts the same recorded actions in chronological and reverse scan order', () => {
    const records = [
      { type: 'turn.prompt', origin: { kind: 'user' } },
      { type: 'context.append_message', message: { role: 'user', origin: { kind: 'user' } } },
      { type: 'turn.prompt', origin: { kind: 'system_trigger' } },
      { type: 'turn.prompt', origin: { kind: 'skill_activation', trigger: 'user-slash' } },
      { type: 'turn.prompt', origin: { kind: 'shell_command', phase: 'input' } },
      { type: 'context.undo', count: 2 },
      { type: 'context.clear' },
      { type: 'context.apply_compaction', summary: 'summary' },
    ];
    const forward = new SurveyTurnCounter();
    const reverse = new SurveyTurnCounter();
    for (const [position, record] of records.entries()) forward.observe(record, position);
    for (const [position, record] of [...records.entries()].toReversed()) reverse.observe(record, position);

    expect([forward.count, reverse.count]).toEqual([3, 3]);
  });
});

describe('survey turn classification', () => {
  it('uses the rating policy for user actions, automatic work and unknown origins', () => {
    expect([
      { kind: 'user' },
      { kind: 'skill_activation', trigger: 'user-slash' },
      { kind: 'plugin_command', trigger: 'user-slash' },
      { kind: 'shell_command', phase: 'input' },
      { kind: 'shell_command', phase: 'result' },
      { kind: 'skill_activation', trigger: 'model' },
      { kind: 'plugin_command', trigger: 'model' },
      { kind: 'cron_job' },
      { kind: 'task' },
      { kind: 'system_trigger' },
      { kind: 'injection' },
      { kind: 'retry' },
      { kind: 'future_origin' },
      { kind: 'skill_activation' },
      { kind: 'shell_command' },
      null,
    ].map(isSurveyTurnOrigin)).toEqual([
      true, true, true, true, false, false, false, false,
      false, false, false, false, undefined, undefined, undefined, undefined,
    ]);
  });
});
