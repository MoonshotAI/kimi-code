import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, batch, call, createGoal, finishWith, held, say, type Step, updateGoal, withUsage } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  createCommandRunner,
  MOCK_PROVIDER,
  InMemoryWireRecordPersistence,
  execEnvServices,
  openTestAgent,
  permissionModeServices,
  telemetryServices,
  useTestkitModel,
  wireRecordPersistenceServices,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];

afterEach(async () => {
  vi.useRealTimers();
  await session.dispose();
});

async function open(...inputs: TestAgentInput[]): Promise<void> {
  telemetry = [];
  session = await openTestAgent(permissionModeServices('auto'), telemetryServices(recordingTelemetry(telemetry)), ...inputs, { model: model() });
  await session.restorePersisted();
}

const goals = () => session.get(IAgentGoalService);
const goal = () => goals().getGoal().goal;
const settled = () => session.get(IAgentLoopService).settled();
const setBudget = (value: number, unit = 'turns') => call('SetGoalBudget', { value, unit });
const send = (text = 'Go on.') => session.rpc.prompt({ input: [{ type: 'text', text }] });
const spending = (output: number, step: Parameters<typeof withUsage>[1]) => withUsage({ input: 40_000, cacheRead: 100_000, output }, step);
const requests = () => model().requests('main');
const results = () => requests().at(-1)!.texts('tool');
const resume = () => goals().resumeGoal({ continueIfPaused: true, continueIfBlocked: true });

async function ask(...steps: Step[]): Promise<void> {
  model().script(...steps);
  await send();
  await settled();
}

/** Also the result of a call after which the turn ended, which no request has carried yet. */
async function lastToolResult(): Promise<string | undefined> {
  const { history } = await session.rpc.getContext({});
  return history.findLast(({ role }) => role === 'tool')?.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

const STOP = "The goal's hard budget was reached and the goal is now blocked; the user can resume it with /goal resume. Stop immediately.";
const REJECTED = 'Goal budget exhausted; tool calls are rejected. Write your final message.';
const reached = (budget: string) => `Blocked after goal budget reached: ${budget}`;

it('a goal stops when the turns of its budget are used up', async () => {
  await open();
  await ask(createGoal('Migrate the parser'), setBudget(2), say('First slice.'), say('Second slice.'));
  expect(requests()).toHaveLength(4);
  expect(goal()).toMatchObject({
    status: 'blocked', turnsUsed: 2, terminalReason: reached('turn budget 2'),
    budget: { turnBudget: 2, remainingTurns: 0, turnBudgetReached: true, tokenBudget: null, overBudget: true },
  });
  expect(telemetry.filter(({ event }) => event === 'goal_budget_set').map(({ properties }) => properties)).toMatchObject([
    { actor: 'model', has_turn_budget: true, has_token_budget: false, has_wall_clock_budget: false },
  ]);
  expect(JSON.stringify(telemetry)).not.toContain('parser');
});

it('a goal stops once the model has written as many tokens as its budget allows', async () => {
  await open();
  await ask(batch(createGoal('work'), setBudget(20, 'tokens')), spending(9, say('First slice.')), spending(11, say('Second slice.')));
  expect(requests()).toHaveLength(3);
  expect(goal()).toMatchObject({ status: 'blocked', turnsUsed: 2, tokensUsed: 20, terminalReason: reached('token budget 20') });
});

it.each(['the message that started it', 'the goal on its own'])('when the tokens run out during %s the model gets one more step, without tools, to report', async (turn) => {
  await open();
  await goals().createGoal({ objective: 'work' });
  const slices = turn === 'the goal on its own' ? [spending(3, say('First slice.'))] : [];
  await ask(spending(1, setBudget(20, 'tokens')), ...slices, spending(30, call('GetGoal', {})), spending(5, setBudget(9)));

  expect(requests()).toHaveLength(3 + slices.length);
  expect(requests().at(-1)!.texts('user').at(-1)).toContain(STOP);
  expect(await lastToolResult()).toBe(REJECTED);
  expect(goal()).toMatchObject({ status: 'blocked', terminalReason: reached('token budget 20'), budget: { turnBudget: null } });

  await ask(say('The parser is half done.'));
  expect(requests()).toHaveLength(4 + slices.length);
});

it.each([
  { type: 'google-genai', baseUrl: 'https://api.example.test' },
  { type: 'openai_responses', baseUrl: 'https://api.example.test/v1' },
] as const)('a $type model gets the step to report too, and only when its last step called tools', async (provider) => {
  await open();
  session.configure({ provider: { ...MOCK_PROVIDER, ...provider } });
  await goals().createGoal({ objective: 'work' });
  await ask(spending(1, setBudget(20, 'tokens')), spending(30, call('GetGoal', {})), say('The parser is half done.'));
  expect(requests()).toHaveLength(3);
  expect(requests().at(-1)!.texts('user').at(-1)).toContain(STOP);

  await goals().createGoal({ objective: 'more work', replace: true });
  await ask(spending(1, setBudget(20, 'tokens')), spending(30, say('Out of tokens.')));
  expect(requests()).toHaveLength(5);
  expect(goal()).toMatchObject({ status: 'blocked', terminalReason: reached('token budget 20') });
});

it('no extra step is taken when the provider filtered the step that ran out of tokens', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await ask(spending(1, setBudget(20, 'tokens')), finishWith('filtered', spending(30, call('GetGoal', {}))));
  expect(requests()).toHaveLength(2);
  expect(goal()).toMatchObject({ status: 'blocked', terminalReason: reached('token budget 20') });
});

it('no extra step is taken to report when the turn has no steps left', async () => {
  await open({ initialConfig: { providers: {}, loopControl: { maxStepsPerTurn: 2 } } });
  await goals().createGoal({ objective: 'work' });
  await ask(setBudget(20, 'tokens'), spending(30, call('GetGoal', {})));
  expect(requests()).toHaveLength(2);
  expect(goal()).toMatchObject({ status: 'blocked', terminalReason: reached('token budget 20') });
});

it('a goal whose budget is used up stays blocked until the budget is raised', async () => {
  await open();
  await ask(batch(createGoal('work'), setBudget(1)), say('First slice.'));
  expect(goal()).toMatchObject({ status: 'blocked', turnsUsed: 1 });
  expect(await resume()).toMatchObject({ status: 'blocked', terminalReason: reached('turn budget 1') });
  await settled();
  expect(requests()).toHaveLength(2);

  await ask(updateGoal('active'), setBudget(5));
  expect(await lastToolResult()).toBe(REJECTED);
  expect(goal()).toMatchObject({ status: 'blocked', budget: { turnBudget: 1 } });

  await ask(setBudget(5), updateGoal('active'), say('Back to work.'), updateGoal('complete'), say('Done.'));
  expect(requests()).toHaveLength(9);
  expect(goal()).toBeNull();
});

it('a goal over its budget does not keep the model from answering', async () => {
  await open();
  await ask(batch(createGoal('work'), setBudget(1)), say('First slice.'));
  await goals().resumeGoal();
  expect(goal()).toMatchObject({ status: 'active' });
  await ask(call('GetGoal', {}), say('It is about the parser.'));
  expect(requests()).toHaveLength(4);
  expect(results().at(-1)).toContain('"objective": "work"');
  expect(goal()).toMatchObject({ status: 'blocked', turnsUsed: 1, terminalReason: reached('turn budget 1') });
});

it('budgets of different kinds are kept side by side', async () => {
  await open();
  await ask(batch(createGoal('work'), setBudget(2), setBudget(500, 'tokens'), setBudget(1, 'hours')), say('First slice.'), updateGoal('blocked'), say('I need credentials.'));
  expect(goal()?.budget).toMatchObject({ turnBudget: 2, tokenBudget: 500, wallClockBudgetMs: 3_600_000 });
});

describe('a time budget', () => {
  const timeUp = reached('wall-clock budget 10000ms');
  const stopClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'hrtime'] });
  const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1_000);

  /** Stops the clock and starts a goal that may take ten seconds. */
  async function start(...inputs: TestAgentInput[]): Promise<void> {
    stopClock();
    await open(...inputs);
    model().script(batch(createGoal('work'), setBudget(10, 'seconds')), held('working', say('First slice.')));
    await send();
    await model().hold('working').reached();
  }

  it('stops the model in the middle of an answer', async () => {
    await start();
    pass(9);
    expect(goal()).toMatchObject({ status: 'active', budget: { remainingWallClockMs: 1_000 } });
    pass(1);
    await settled();
    expect(requests().at(-1)!.state).toBe('aborted');
    expect(requests()).toHaveLength(2);
    expect(goal()).toMatchObject({ status: 'blocked', wallClockMs: 10_000, terminalReason: timeUp, budget: { wallClockBudgetReached: true } });
  });

  it('stops the model while it works on its own', async () => {
    await start();
    model().script(held('second', say('Second slice.')));
    model().hold('working').release();
    await model().hold('second').reached();
    pass(10);
    await settled();
    expect(requests().at(-1)!.state).toBe('aborted');
    expect(requests()).toHaveLength(3);
    expect(goal()).toMatchObject({ status: 'blocked', terminalReason: timeUp });
  });

  it('stops a running command', async () => {
    const started = deferred();
    const killed = deferred<number>();
    const runner = createCommandRunner('');
    await start(execEnvServices({
      processRunner: {
        ...runner,
        spawn: async (...args: Parameters<typeof runner.spawn>) => {
          started.resolve();
          return { ...await runner.spawn(...args), exitCode: null, wait: () => killed.promise, kill: async () => { killed.resolve(143); } };
        },
      },
    }));
    model().script(bash('make'));
    model().hold('working').release();
    await started.promise;
    pass(10);
    await killed.promise;
    await settled();
    expect(requests()).toHaveLength(3);
    expect(goal()).toMatchObject({ status: 'blocked', terminalReason: timeUp });
  });

  it('stops every running subagent of a swarm', async () => {
    await start();
    await session.rpc.enterSwarm({ trigger: 'manual' });
    const parts = ['the parser', 'the printer', 'the tests'];
    for (const part of parts) model().scriptFor(`Check ${part}.`, held(part, say(['It is ', 'fine.']), 1));
    model().script(call('AgentSwarm', { description: 'Check parts', prompt_template: 'Check {{item}}.', items: parts }));
    model().hold('working').release();
    await model().hold('the parser').reached();
    await model().hold('the printer').reached();
    pass(1);
    await model().hold('the tests').reached();
    pass(9);
    await settled();
    expect(model().requests().filter(({ firstUserText }) => firstUserText.startsWith('Check ')).map(({ state }) => state)).toEqual(['aborted', 'aborted', 'aborted']);
    expect(goal()).toMatchObject({ status: 'blocked', terminalReason: timeUp });
  });

  it('does not run while the goal is paused or the session is closed', async () => {
    const saved = new InMemoryWireRecordPersistence();
    await start(wireRecordPersistenceServices(saved));
    pass(3);
    await goals().pauseGoal();
    pass(60);
    model().hold('working').release();
    await settled();
    const reopened = new InMemoryWireRecordPersistence([...saved.records]);
    vi.useRealTimers();
    await session.dispose();

    stopClock();
    await open(wireRecordPersistenceServices(reopened));
    pass(60);
    await goals().resumeGoal();
    pass(2);
    await session.get(IAgentLifecycleService).remove(session.agentContext);
    await session.dispose();

    pass(60);
    await open(wireRecordPersistenceServices(reopened));
    pass(60);
    expect(goal()).toMatchObject({ status: 'paused', wallClockMs: 5_000, terminalReason: 'Paused after agent closed', budget: { remainingWallClockMs: 5_000 } });
    await goals().resumeGoal();
    pass(4);
    expect(goal()).toMatchObject({ status: 'active', wallClockMs: 9_000 });
    pass(1);
    expect(goal()).toMatchObject({ status: 'blocked', wallClockMs: 10_000, terminalReason: timeUp });
  });

  it('no longer matters once the goal is cancelled', async () => {
    await start();
    await goals().cancelGoal();
    await settled();
    model().script(held('answer', say('It is about the parser.')));
    await send();
    await model().hold('answer').reached();
    pass(60);
    model().hold('answer').release();
    await settled();
    expect(requests().at(-1)!.state).toBe('finished');
    expect(goal()).toBeNull();
  });
});
