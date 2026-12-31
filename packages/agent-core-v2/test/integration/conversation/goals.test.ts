import { deferred } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, batch, call, createGoal, finishWith, held, httpError, networkError, say, updateGoal, withUsage, type ScriptedStep, type Step } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import { IAgentGoalService } from '#/features/goal/goalService';
import type { GoalSnapshot } from '#/features/goal/types';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];

afterEach(() => session.dispose());

async function open(...inputs: TestAgentInput[]): Promise<void> {
  telemetry = [];
  session = await openTestAgent(permissionModeServices('auto'), telemetryServices(recordingTelemetry(telemetry)), ...inputs, { model: model() });
  await session.restorePersisted();
}

const CONTINUE = 'Continue working toward the active goal.';
const goals = () => session.get(IAgentGoalService);
const goal = () => goals().getGoal().goal;
const settled = () => session.get(IAgentLoopService).settled();
const setBudget = (value: number, unit = 'turns') => call('SetGoalBudget', { value, unit });
const send = (text = 'Go on.') => session.rpc.prompt({ input: [{ type: 'text', text }] });
const results = () => model().requests('main').at(-1)!.texts('tool');
const spending = (output: number, step: Parameters<typeof withUsage>[1]) => withUsage({ input: 40_000, cacheRead: 100_000, output }, step);

async function ask(...steps: Step[]): Promise<void> {
  if (steps.length > 0) model().script(...steps);
  await send();
  await settled();
}

/** What reached the model as new user input, request by request. */
const asked = () => model().requests('main').map(({ userTextsSinceReply }) => userTextsSinceReply.map((text) => (text.startsWith(CONTINUE) ? 'continue' : text)));

/** Goal changes sent to clients. */
const told = () => (session.allEvents as readonly { event: string; args: unknown }[])
  .filter(({ event }) => event === 'goal.updated')
  .map(({ args }) => args as { snapshot: GoalSnapshot | null; change?: unknown });

const goalRecords = async () => (await session.persistedWireRecords()).filter(({ type }) => type.startsWith('goal.'));
const tracked = () => telemetry.filter(({ event }) => event.startsWith('goal_')).map(({ event, properties }) => [event, properties]);

/** Sends a message and makes the change while the model is still giving the held answer. */
async function whileAnswering(change: () => Promise<unknown>, step: ScriptedStep, ...rest: Step[]): Promise<void> {
  const name = `answer ${model().requests().length}`;
  model().script(held(name, step), ...rest);
  await send();
  await model().hold(name).reached();
  await change();
  model().hold(name).release();
}

/** Runs commands that end only when told to. */
function heldCommand(output: string) {
  const started = deferred();
  const finish = deferred<number>();
  const runner = createCommandRunner(output);
  const services = execEnvServices({
    processRunner: {
      ...runner,
      spawn: async (...args: Parameters<typeof runner.spawn>) => {
        started.resolve();
        return { ...await runner.spawn(...args), wait: () => finish.promise };
      },
    },
  });
  return { services, started: started.promise, finish: () => { finish.resolve(0); } };
}

it('a goal keeps the model working turn after turn until it says the goal is complete', async () => {
  await open();
  const created = await goals().createGoal({ objective: '  Migrate the parser\n', completionCriterion: ` ${'x'.repeat(5_000)}` });
  expect(created).toMatchObject({
    objective: 'Migrate the parser', completionCriterion: 'x'.repeat(4_000), status: 'active', turnsUsed: 0, tokensUsed: 0,
    budget: { tokenBudget: null, turnBudget: null, wallClockBudgetMs: null, overBudget: false },
  });
  await ask(
    spending(5, say('First slice.')), spending(6, say('Second slice.')),
    spending(7, updateGoal('complete')), spending(8, say('The parser is migrated.')),
  );

  expect(asked()).toEqual([['Go on.'], ['continue'], ['continue'], []]);
  expect(model().requests('main')[1]!.userTextsSinceReply.join('\n')).toContain('call TaskOutput with a positive timeout to wait for them inside this turn');
  expect(results()).toEqual([expect.stringMatching(/^Goal completed successfully\.\nWorked 3 turns over .*, using 18 tokens\./)]);
  expect(goal()).toBeNull();
  expect(told().map(({ snapshot, change }) => [snapshot && [snapshot.status, snapshot.turnsUsed, snapshot.tokensUsed], change])).toEqual([
    [['active', 0, 0], undefined], [['active', 1, 0], undefined], [['active', 2, 5], undefined], [['active', 3, 11], undefined],
    [['complete', 3, 18], { kind: 'completion', status: 'complete', reason: undefined, actor: 'model', stats: { turnsUsed: 3, tokensUsed: 18, wallClockMs: expect.any(Number) } }],
    [null, undefined],
  ]);
  const noBudget = { has_token_budget: false, has_turn_budget: false, has_wall_clock_budget: false };
  expect(tracked()).toMatchObject([
    ['goal_created', { actor: 'user', replace: false }],
    ['goal_continued', { turns_used: 1 }], ['goal_continued', { turns_used: 2 }], ['goal_continued', { turns_used: 3 }],
    ['goal_status_changed', { actor: 'model', status: 'complete', turns_used: 3, tokens_used: 18, wall_clock_ms: expect.any(Number), ...noBudget }],
    ['goal_cleared', { actor: 'model' }],
  ]);
  const update = { type: 'goal.update', agentId: 'main', time: expect.any(Number) };
  expect(await goalRecords()).toEqual([
    { type: 'goal.create', agentId: 'main', time: expect.any(Number), goalId: created.goalId, objective: 'Migrate the parser', completionCriterion: 'x'.repeat(4_000), wallClockResumedAt: expect.any(Number) },
    { ...update, turnsUsed: 1 }, { ...update, tokensUsed: 5 }, { ...update, turnsUsed: 2 }, { ...update, tokensUsed: 11 }, { ...update, turnsUsed: 3 }, { ...update, tokensUsed: 18 },
    { ...update, status: 'complete', wallClockMs: expect.any(Number), actor: 'model' },
    { type: 'goal.clear', agentId: 'main', time: expect.any(Number) },
  ]);
});

it('without the TaskOutput tool the model is not told to use it', async () => {
  await open();
  await session.rpc.setActiveTools({ names: ['UpdateGoal'] });
  await goals().createGoal({ objective: 'work' });
  await ask(say('Slice done.'), updateGoal('complete'), say('Done.'));
  expect(asked()[1]).toEqual(['continue']);
  expect(model().requests('main')[1]!.userTextsSinceReply.join('\n')).not.toContain('TaskOutput');
});

it('a goal turn cut off by the step limit goes on in a new turn', async () => {
  await open({ initialConfig: { providers: {}, loopControl: { maxStepsPerTurn: 1 } } });
  await goals().createGoal({ objective: 'work' });
  await ask(call('GetGoal', {}), updateGoal('complete'));
  expect(model().requests('main')[1]!.userTextsSinceReply.join('\n')).toMatch(/The previous goal turn reached the per-turn step limit .* Pick up where that turn stopped .* Continue working toward the active goal\./s);
  expect(model().requests('main')).toHaveLength(2);
  expect(goal()).toBeNull();
});

it('the turn in which the model creates a goal counts as its first turn', async () => {
  await open();
  await ask(
    spending(50, batch(createGoal('Migrate the parser'), setBudget(2))), spending(6, say('Goal set.')),
    spending(7, say('Second slice.')),
  );
  expect(asked()).toEqual([['Go on.'], [], ['continue']]);
  expect(goal()).toMatchObject({ status: 'blocked', turnsUsed: 2, tokensUsed: 13, terminalReason: 'Blocked after goal budget reached: turn budget 2' });
});

const invalid = (code: string) => expect.objectContaining({ code });

it('the user is told why a goal cannot be created or changed', async () => {
  await open();
  await expect(goals().createGoal({ objective: ' \n' })).rejects.toEqual(invalid('goal.objective_empty'));
  await expect(goals().createGoal({ objective: 'x'.repeat(4_001) })).rejects.toEqual(invalid('goal.objective_too_long'));
  await expect(goals().editGoalObjective({ objective: 'work' })).rejects.toEqual(invalid('goal.not_found'));
  await expect(goals().pauseGoal()).rejects.toEqual(invalid('goal.not_found'));
  await expect(goals().resumeGoal()).rejects.toEqual(invalid('goal.not_found'));
  await expect(goals().cancelGoal()).rejects.toEqual(invalid('goal.not_found'));
  expect(goal()).toBeNull();

  const { goalId } = await goals().createGoal({ objective: 'x'.repeat(4_000) });
  await expect(goals().createGoal({ objective: 'another' })).rejects.toEqual(invalid('goal.already_exists'));
  await expect(goals().createGoal({ objective: '', replace: true })).rejects.toEqual(invalid('goal.objective_empty'));
  await expect(goals().editGoalObjective({ objective: ' ' })).rejects.toEqual(invalid('goal.objective_empty'));
  await expect(goals().editGoalObjective({ objective: 'x'.repeat(4_001) })).rejects.toEqual(invalid('goal.objective_too_long'));
  expect(goal()).toMatchObject({ goalId, objective: 'x'.repeat(4_000), status: 'active' });
  await ask(updateGoal('blocked'), say('I need credentials.'));
  await expect(goals().pauseGoal()).rejects.toEqual(invalid('goal.status_invalid'));
  expect(goal()).toMatchObject({ goalId, status: 'blocked' });
});

it('changing the objective keeps the goal and its progress', async () => {
  await open();
  const { goalId } = await goals().createGoal({ objective: 'old task', completionCriterion: 'tests pass' });
  await ask(spending(5, updateGoal('blocked')), spending(6, say('I need credentials.')));
  const before = goal()!;
  const updates = told().length;
  const records = (await goalRecords()).length;

  await goals().editGoalObjective({ objective: ' old task ' });
  expect(told()).toHaveLength(updates);
  await goals().editGoalObjective({ objective: ' new task ' });
  expect(goal()).toEqual({ ...before, goalId, objective: 'new task', status: 'blocked' });
  expect(told().slice(updates)).toEqual([expect.objectContaining({ snapshot: goal(), change: undefined })]);
  expect((await goalRecords()).slice(records)).toEqual([{ type: 'goal.update', agentId: 'main', objective: 'new task', actor: 'user', time: expect.any(Number) }]);

  const live = session;
  session = await live.resumeFromWire();
  await live.dispose();
  expect(goal()).toEqual({ ...before, objective: 'new task' });
});

const EDITED = expect.stringContaining('The goal objective was edited since this turn started, so this status update was ignored.');

it.each([
  ['while the model is answering', 'complete'],
  ['while the call waits for approval', 'blocked'],
] as const)('the model cannot end a goal whose objective the user changes %s', async (when, status) => {
  const ask = [{ decision: 'ask', scope: 'user', pattern: 'UpdateGoal' }] as const;
  await (when === 'while the model is answering' ? open() : open(permissionModeServices('manual'), permissionRulesServices(ask)));
  await goals().createGoal({ objective: 'old task' });
  const edit = () => goals().editGoalObjective({ objective: 'new task' });
  const answers = [updateGoal(status), held('next', say('Still working.')), held('last', updateGoal(status)), say('Done.')] as const;
  if (when === 'while the model is answering') {
    await whileAnswering(edit, ...answers);
  } else {
    model().script(...answers);
    await send();
    const approval = await session.takeApprovalRequest();
    await edit();
    approval.respond({ decision: 'approved' });
  }
  await model().hold('next').reached();
  expect(results()).toEqual([EDITED]);
  expect(goal()).toMatchObject({ objective: 'new task', status: 'active' });

  model().hold('next').release();
  await model().hold('last').reached();
  expect(asked()).toEqual([['Go on.'], [], ['continue']]);
  expect(model().requests('main').at(-1)!.rawBody).toContain('new task');

  model().hold('last').release();
  if (when === 'while the call waits for approval') (await session.takeApprovalRequest()).respond({ decision: 'approved' });
  await settled();
  expect(goal()?.status ?? 'complete').toBe(status);
});

it('a goal the model sets after the change can be completed in the same turn, until the user changes that one too', async () => {
  await open();
  await goals().createGoal({ objective: 'old task' });
  await whileAnswering(() => goals().editGoalObjective({ objective: 'new task' }), createGoal({ objective: 'model task', replace: true }), updateGoal('complete'), say('Done.'));
  await settled();
  expect(results().at(-1)).toContain('Goal completed successfully');
  expect(goal()).toBeNull();

  await goals().createGoal({ objective: 'old task' });
  model().script(createGoal({ objective: 'model task', replace: true }));
  await whileAnswering(() => goals().editGoalObjective({ objective: 'user task' }), updateGoal('complete'), held('next', say('Still working.')));
  await model().hold('next').reached();
  expect(results().at(-1)).toEqual(EDITED);
  expect(goal()).toMatchObject({ objective: 'user task', status: 'active' });
});

it('cancelling a turn held in message.appending does not wedge an active goal or block continuation', async () => {
  await open();
  const loop = session.get(IAgentLoopService);
  await session.rpc.setActiveTools({ names: ['UpdateGoal'] });
  await goals().createGoal({ objective: 'keep going' });
  const gate = deferred();
  const entered = deferred();
  const hook = loop.addLoopHook({
    id: 'test-hold-goal-appending',
    point: 'message.appending',
    hook: async () => {
      entered.resolve();
      await gate.promise;
      return undefined;
    },
  });
  try {
    model().script(say('Should never run.'));
    await send('held goal prompt');
    await entered.promise;
    loop.cancel();
    gate.resolve();
    await settled();
  } finally {
    gate.resolve();
    hook.dispose();
  }

  expect(model().requests('main')).toHaveLength(0);
  expect(goal()).toMatchObject({ status: 'active', turnsUsed: 0 });
  await ask(say('Recovered slice.'), updateGoal('complete'), say('Done.'));
  expect(asked()[0]).toEqual(['Go on.']);
  expect(asked()).toContainEqual(['continue']);
  expect(goal()).toBeNull();
  expect(results().at(-1)).toMatch(/^Goal completed successfully\./);
});

it('interrupting the model pauses the goal until the user resumes it', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await whileAnswering(() => session.rpc.cancel({}), say('Slice done.'));
  await settled();
  expect(model().request(0).state).toBe('aborted');
  expect(goal()).toMatchObject({ status: 'paused', terminalReason: 'Paused after interruption', turnsUsed: 1 });
  expect(told().at(-1)?.change).toEqual({ kind: 'lifecycle', status: 'paused', reason: 'Paused after interruption', actor: 'user' });

  await ask(say('It is about the parser.'));
  expect(goal()).toMatchObject({ status: 'paused', turnsUsed: 1 });

  model().script(say('Slice done.'), updateGoal('blocked'), say('I need credentials.'));
  expect(await goals().resumeGoal({ continueIfPaused: true, continueIfBlocked: true })).toMatchObject({ status: 'active' });
  await goals().resumeGoal({ continueIfPaused: true, continueIfBlocked: true });
  await settled();
  expect(asked()).toEqual([['Go on.'], ['Go on.', 'Go on.'], ['continue'], ['continue'], []]);
  expect(goal()).toMatchObject({ status: 'blocked', turnsUsed: 3 });
  expect(goal()?.terminalReason).toBeUndefined();

  model().script(updateGoal('complete'), say('Done.'));
  await goals().resumeGoal({ continueIfPaused: true, continueIfBlocked: true });
  await settled();
  expect(asked().slice(5)).toEqual([['continue'], []]);
  expect(told().flatMap(({ change }) => (change === undefined ? [] : [change]))).toMatchObject([
    { kind: 'lifecycle', status: 'paused', actor: 'user' }, { kind: 'lifecycle', status: 'active', actor: 'user' },
    { kind: 'lifecycle', status: 'blocked', actor: 'model' }, { kind: 'lifecycle', status: 'active', actor: 'user' },
    { kind: 'completion', status: 'complete', actor: 'model' },
  ]);
  expect(tracked().filter(([event]) => event === 'goal_status_changed').map(([, properties]) => properties)).toMatchObject([
    { actor: 'user', status: 'paused', turns_used: 1 }, { actor: 'user', status: 'active', turns_used: 1 },
    { actor: 'model', status: 'blocked', turns_used: 3 }, { actor: 'user', status: 'active', turns_used: 3 },
    { actor: 'model', status: 'complete', turns_used: 4 },
  ]);
});

it('a goal resumed without asking the model to go on waits for the next message', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await goals().pauseGoal();
  await goals().resumeGoal({ continueIfBlocked: true });
  await settled();
  expect(goal()).toMatchObject({ status: 'active' });
  await ask(updateGoal('blocked'), say('I need credentials.'));
  await goals().resumeGoal({ continueIfPaused: true });
  await settled();
  expect(goal()).toMatchObject({ status: 'active', turnsUsed: 1 });
  expect(model().requests('main')).toHaveLength(2);
});

it.each(['paused', 'blocked'] as const)('a %s goal resumed while the model answers a question goes on after the answer', async (status) => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await (status === 'paused' ? goals().pauseGoal() : ask(updateGoal('blocked'), say('I need credentials.')));
  const { turnsUsed, tokensUsed } = goal()!;
  const before = asked().length;
  await whileAnswering(
    () => goals().resumeGoal({ continueIfPaused: true, continueIfBlocked: true }),
    spending(5, say('It is about the parser.')), held('next', say('Slice done.')),
  );
  await model().hold('next').reached();
  expect(asked().slice(before)).toEqual([['Go on.'], ['continue']]);
  expect(goal()).toMatchObject({ status: 'active', turnsUsed: turnsUsed + 2, tokensUsed: tokensUsed + 5 });
});

it('the model resumes a goal when the user asks it to', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await goals().pauseGoal();
  await ask(updateGoal('active'), say('Back to work.'), updateGoal('complete'), say('Done.'));
  expect(model().request(1).texts('tool')).toEqual(['Goal resumed.']);
  expect(asked()).toEqual([['Go on.'], [], ['continue'], []]);
  expect(told().map(({ change }) => change).filter(Boolean)).toMatchObject([{ status: 'paused' }, { status: 'active', actor: 'model' }, { status: 'complete' }]);
});

/** Starts a goal and stops the model in the turn that follows the user's first message. */
async function duringContinuation(...rest: Step[]): Promise<void> {
  await open();
  await goals().createGoal({ objective: 'old task' });
  model().script(say('Slice done.'), held('working', say('Another slice.')), ...rest);
  await send();
  await model().hold('working').reached();
}

it('messages sent while the model works on a goal are answered before it goes on', async () => {
  await duringContinuation(say('Halfway.'), updateGoal('complete'), say('Done.'));
  await send('How far are you?');
  model().hold('working').release();
  await settled();
  expect(asked()).toEqual([['Go on.'], ['continue'], ['How far are you?'], ['continue'], []]);
});

it('pausing stops the model at once, and resuming right away starts it again', async () => {
  await duringContinuation(updateGoal('complete'), say('Done.'));
  await goals().pauseGoal();
  expect(goal()).toMatchObject({ status: 'paused' });
  await goals().resumeGoal({ continueIfPaused: true, continueIfBlocked: true });
  await settled();
  expect(model().request(1).state).toBe('aborted');
  expect(asked()).toEqual([['Go on.'], ['continue'], ['continue', 'continue'], []]);
  expect(goal()).toBeNull();
});

it('pausing lets the model finish its answer to the user', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await whileAnswering(() => goals().pauseGoal(), say('Slice done.'));
  await settled();
  expect(model().request(0).state).toBe('finished');
  expect(model().requests('main')).toHaveLength(1);
  expect(goal()).toMatchObject({ status: 'paused' });
});

const CANCELLED = 'The user cancelled the current goal. Ignore earlier active-goal reminders for that goal.';

it.each(['the message that started it', 'the goal on its own'])('cancelling a goal stops the model working on %s and tells it to forget the goal', async (turn) => {
  if (turn === 'the goal on its own') {
    await duringContinuation();
    await goals().cancelGoal();
  } else {
    await open();
    await goals().createGoal({ objective: 'old task' });
    await whileAnswering(() => goals().cancelGoal(), say('Slice done.'));
  }
  await settled();
  expect(model().requests('main').at(-1)!.state).toBe('aborted');
  expect(goal()).toBeNull();
  expect(told().at(-1)).toMatchObject({ snapshot: null });
  await ask(say('Hello.'));
  expect(model().requests('main').at(-1)!.rawBody).toContain(CANCELLED);
  expect(tracked().at(-1)).toMatchObject(['goal_cleared', { actor: 'user' }]);
});

it('replacing the goal stops the work on the old one and starts the new one from zero', async () => {
  await duringContinuation();
  const { goalId } = await goals().createGoal({ objective: 'new task', replace: true });
  await settled();
  expect(model().request(1).state).toBe('aborted');
  expect(goal()).toMatchObject({ goalId, objective: 'new task', status: 'active', turnsUsed: 0, tokensUsed: 0 });
  expect(tracked().slice(-2)).toMatchObject([['goal_cleared', { actor: 'system' }], ['goal_created', { actor: 'user', replace: true }]]);
  await ask(spending(5, updateGoal('blocked')), spending(6, say('I need credentials.')));
  expect(goal()).toMatchObject({ goalId, status: 'blocked', turnsUsed: 1, tokensUsed: 5 });
});

it.each([
  ['finishes', () => Promise.resolve(), spending(5, say('Slice done.'))],
  ['fails', () => Promise.resolve(), httpError(401, { message: 'Unauthorized' })],
  ['is interrupted', () => session.rpc.cancel({}), say('Slice done.')],
] as const)('a new goal is not affected when the turn that worked on the old one %s', async (_, end, step) => {
  await open();
  await goals().createGoal({ objective: 'old task' });
  await whileAnswering(async () => {
    await goals().createGoal({ objective: 'new task', replace: true });
    await end();
  }, step);
  await settled();
  expect(goal()).toMatchObject({ objective: 'new task', status: 'active', turnsUsed: 0, tokensUsed: 0 });
  expect(model().requests('main')).toHaveLength(1);
});

it('told to change course, the model sets a new goal and goes on with it from zero', async () => {
  await duringContinuation(
    spending(6, createGoal({ objective: 'new task', replace: true })), spending(7, say('On it.')),
    spending(8, updateGoal('blocked')), spending(9, say('I need credentials.')),
  );
  await session.rpc.steer({ input: [{ type: 'text', text: 'Do the new task instead.' }] });
  model().hold('working').release();
  await settled();
  expect(asked().slice(2)).toEqual([['continue', 'Do the new task instead.'], [], ['continue'], []]);
  expect(goal()).toMatchObject({ objective: 'new task', status: 'blocked', turnsUsed: 1, tokensUsed: 8 });
});

it('the model can wait for a background command inside a goal turn', async () => {
  const { services, started, finish } = heldCommand('BUILD OK');
  await open(services);
  await goals().createGoal({ objective: 'work' });
  model().script(
    bash({ command: 'make', run_in_background: true, description: 'Build' }), say('Building.'),
    call('TaskOutput', { timeout: 30 }), updateGoal('complete'), say('Done.'),
  );
  await send();
  await started;
  await model().waitForRequest(({ index }) => index === 2);
  await session.once('tool.call.started');
  finish();
  await settled();
  expect(asked().map(([first]) => first)).toEqual(['Go on.', undefined, 'continue', expect.stringContaining('Build completed.'), undefined]);
  expect(model().request(3).texts('tool').at(-1)).toContain('BUILD OK');
  expect(goal()).toBeNull();
});

it('a goal resumed while a shell command of the user runs goes on when the command ends', async () => {
  const { services, started, finish } = heldCommand('ok');
  await open(services);
  await goals().createGoal({ objective: 'work' });
  await goals().pauseGoal();
  const command = session.rpc.runShellCommand({ command: 'make' });
  await started;
  await goals().resumeGoal({ continueIfPaused: true });
  await settled();
  expect(model().requests('main')).toHaveLength(0);

  model().script(updateGoal('complete'), say('Done.'));
  finish();
  await command;
  await model().waitForRequest(({ index }) => index === 1);
  await settled();
  expect(goal()).toBeNull();
});

it.each([
  ['a rate limit', httpError(429, { message: 'Slow down.' }), 'Paused after provider rate limit'],
  ['a dropped connection', networkError(), 'Paused after provider connection error: fetch failed'],
  ['a rejected key', httpError(401, { message: 'Unauthorized' }), 'Paused after provider authentication error: Unauthorized'],
  ['a refused request', httpError(400, { message: 'Bad request' }), 'Paused after provider API error: Bad request'],
  ['a filtered answer', finishWith('filtered', say('I cannot')), 'Paused after provider safety policy block'],
])('%s pauses the goal and says why', async (_, step, terminalReason) => {
  await open({ initialConfig: { providers: {}, loopControl: { maxAttemptsPerStep: 1 } } });
  await goals().createGoal({ objective: 'work' });
  await ask(step);
  expect(goal()).toMatchObject({ status: 'paused', terminalReason });
  expect(model().requests('main')).toHaveLength(1);
});

it('a missing model pauses the goal and says how to log in', async () => {
  await open({ autoConfigure: false });
  await goals().createGoal({ objective: 'work' });
  await ask();
  expect(goal()).toMatchObject({ status: 'paused', terminalReason: 'Paused after model configuration error: LLM not set, send "/login" to login' });
});

it('a message stopped by a hook leaves the goal as it was', async () => {
  const answers = [[{ action: 'block' as const, reason: 'Not now.' }]];
  await open(externalHookServices({
    trigger: async (event) => (event === 'UserPromptSubmit' ? answers.shift() : undefined) ?? [],
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  await goals().createGoal({ objective: 'work' });
  await ask();
  expect(model().requests('main')).toHaveLength(0);
  expect(goal()).toMatchObject({ status: 'active', turnsUsed: 0 });
  await ask(updateGoal('complete'), say('Done.'));
  expect(goal()).toBeNull();
});

it.each([['auto', 'auto'], ['yolo', 'yolo'], [undefined, 'manual']] as const)('agreeing to a goal with "%s" sets the permission mode', async (selectedLabel, mode) => {
  await open(permissionModeServices('manual'));
  model().script(createGoal({ objective: 'Migrate the parser', completionCriterion: 'tests pass' }), held('next', say('On it.')));
  await send();
  const { events, respond } = await session.takeApprovalRequest();
  expect(events).toContainEqual(expect.objectContaining({
    event: 'requestApproval',
    args: expect.objectContaining({ display: { kind: 'goal_start', objective: 'Migrate the parser', completionCriterion: 'tests pass', mode: 'manual' } }),
  }));
  respond({ decision: 'approved', selectedLabel });
  await model().hold('next').reached();
  expect((await session.rpc.getPermission({})).mode).toBe(mode);
  expect(goal()).toMatchObject({ objective: 'Migrate the parser', completionCriterion: 'tests pass', status: 'active' });
});

it('subagents cannot have goals', async () => {
  await open();
  model().script(agent({ description: 'Review', prompt: 'Review a.ts.' }), say('Reviewed.'));
  model().lane('subagent').script(held('reviewing', say('No problems.')));
  await send();
  await model().hold('reviewing').reached();
  const lifecycle = session.get(IAgentLifecycleService);
  const subagent = lifecycle.list().find(({ agentId }) => agentId !== 'main')!;
  const theirs = lifecycle.handleOf(subagent.agentId)!.accessor.get(IAgentGoalService);
  const refused = expect.objectContaining({ code: 'goal.unsupported_agent', details: { agentId: subagent.agentId } });
  expect(() => theirs.getGoal()).toThrow(refused);
  for (const operation of [
    () => theirs.createGoal({ objective: 'work' }), () => theirs.editGoalObjective({ objective: 'work' }),
    () => theirs.pauseGoal(), () => theirs.resumeGoal(), () => theirs.cancelGoal(),
  ]) await expect(operation()).rejects.toEqual(refused);
  model().hold('reviewing').release();
  await settled();
  expect(goal()).toBeNull();
});

const FORKED = 'This fork does not have a current goal. Ignore earlier active-goal reminders from the source session.';

it('a fork starts without the goal and tells the model once', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await ask(updateGoal('blocked'), say('I need credentials.'));
  const source = session;
  const fork = await source.forkFromWire({ model: model() });
  expect(source.get(IAgentGoalService).getGoal().goal).toMatchObject({ status: 'blocked' });
  await source.dispose();
  session = fork;
  expect(goal()).toBeNull();
  await ask(say('Hello.'));
  expect(model().requests('main').at(-1)!.rawBody.split(FORKED)).toHaveLength(2);

  session = await fork.resumeFromWire();
  await fork.dispose();
  await ask(say('Hello again.'));
  expect(model().requests('main').at(-1)!.rawBody.split(FORKED)).toHaveLength(2);
});

it('a fork of a session whose goal is over says nothing about goals', async () => {
  await open();
  await goals().createGoal({ objective: 'work' });
  await ask(updateGoal('complete'), say('Done.'));
  const source = session;
  session = await source.forkFromWire({ model: model() });
  await source.dispose();
  await ask(say('Hello.'));
  expect(model().requests('main').at(-1)!.rawBody).not.toContain('This fork does not have');
});

it('a session saved right after its goal was completed opens without a goal', async () => {
  session = await openTestAgent({ model: model() });
  await session.restore([
    { type: 'goal.create', goalId: 'goal-1', objective: 'work' },
    { type: 'goal.update', status: 'complete' },
  ]);
  expect(goal()).toBeNull();
  expect(told()).toEqual([]);
  expect((await goalRecords()).map(({ type }) => type)).toEqual(['goal.create', 'goal.update', 'goal.clear']);
});

it('a fork saved by an older version, which already told the model, does not tell it again', async () => {
  session = await openTestAgent({ model: model() });
  await session.restore([
    { type: 'goal.create', goalId: 'goal-1', objective: 'work' },
    { type: 'forked' },
    { type: 'context.append_message', message: {
      role: 'user', content: [{ type: 'text', text: '<system-reminder>\nThe goal stayed behind.\n</system-reminder>' }],
      toolCalls: [], origin: { kind: 'system_trigger', name: 'goal_fork_cleared' },
    } },
  ]);
  await ask(say('Hello.'));
  expect(model().requests('main').at(-1)!.rawBody).toContain('The goal stayed behind.');
  expect(model().requests('main').at(-1)!.rawBody).not.toContain(FORKED);
});

const ACTIVE_GOAL_REMINDER = 'You are working under an active goal (goal mode).';
const REMINDER_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

const plainUserTexts = (index = -1): string[] =>
  model().requests('main').at(index)!.texts('user')
    .map((text) => text.replace(REMINDER_BLOCK, '').trim())
    .filter((text) => text !== '');

it('withdrawing a goal that just completed removes its turns, continuation and reminders with a single undo', async () => {
  await open();
  const river = 'Name a river.';
  const objective = 'Write the release notes';
  model().script(say('The Loire.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: river }] });
  await settled();

  await goals().createGoal({ objective });
  model().script(say('Wrote the first half.'), updateGoal('complete'), say('The notes are done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: objective }] });
  await settled();
  expect(goal()).toBeNull();
  expect(model().requests('main')).toHaveLength(4);
  expect(results().at(-1)).toMatch(/^Goal completed successfully\./);
  const recordsAfterGoal = await session.persistedWireRecords();
  const promptRecords = recordsAfterGoal.filter((record) => record.type === 'turn.prompt');
  expect(promptRecords).toHaveLength(3);
  expect(promptRecords.every((record) => Array.isArray(record['input']) && record['input'].length > 0)).toBe(true);
  const emptyUserMessages = recordsAfterGoal.filter((record) => {
    if (record.type !== 'context.append_message') return false;
    const message = record['message'] as { role?: string; content?: readonly unknown[] } | undefined;
    return message?.role === 'user' && Array.isArray(message.content) && message.content.length === 0;
  });
  expect(emptyUserMessages).toEqual([]);
  expect(session.get(IAgentConversationUndoService).availability()).toEqual({
    maxTurns: 2,
    stoppedAtCompaction: false,
  });

  expect(await session.rpc.undoHistory({ count: 1 })).toBe(1);
  model().expectCacheBreak('undo rewrites the history', { at: 'history' });
  model().script(say('Started over.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: objective }] });
  await settled();

  const resubmitted = model().requests('main').at(-1)!;
  expect(plainUserTexts()).toEqual([river, objective]);
  expect(resubmitted.texts('assistant')).toEqual(['The Loire.']);
  expect(resubmitted.rawBody).not.toContain(ACTIVE_GOAL_REMINDER);
  expect(resubmitted.rawBody).not.toContain('Wrote the first half.');
  expect(resubmitted.rawBody).not.toContain('Continue working toward the active goal.');
  expect(goal()).toBeNull();

  const beforeReopen = session;
  session = await beforeReopen.resumeFromWire();
  await beforeReopen.dispose();
  model().script(say('Still clean.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Anything else?' }] });
  await settled();
  const afterReopen = model().requests('main').at(-1)!;
  expect(plainUserTexts()).toEqual([river, objective, 'Anything else?']);
  expect(afterReopen.texts('assistant')).toEqual(['The Loire.', 'Started over.']);
  expect(afterReopen.rawBody).not.toContain(ACTIVE_GOAL_REMINDER);
});

it('undoing a later question while a goal stays blocked keeps reminding the model of that goal', async () => {
  await open();
  const objective = 'Write the release notes';
  await goals().createGoal({ objective });
  await ask(updateGoal('blocked'), say('I need credentials.'));
  expect(goal()).toMatchObject({ status: 'blocked' });

  model().script(say('First answer.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'First side question?' }] });
  await settled();
  expect(model().requests('main').at(-1)!.rawBody).toContain(objective);

  expect(await session.rpc.undoHistory({ count: 1 })).toBe(1);
  model().expectCacheBreak('undo rewrites the history', { at: 'history' });
  model().script(say('Second answer.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Second side question?' }] });
  await settled();

  const after = model().requests('main').at(-1)!;
  expect(plainUserTexts()).not.toContain('First side question?');
  expect(plainUserTexts()).toContain('Second side question?');
  expect(after.rawBody).toContain(objective);
  expect(goal()).toMatchObject({ status: 'blocked' });
});

it('withdrawing a completed goal recorded by older builds with an empty user wake-up still drops the whole goal', async () => {
  await open();
  const river = 'Name a river.';
  const objective = 'Write the release notes';
  model().script(say('The Loire.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: river }] });
  await settled();

  await goals().createGoal({ objective });
  model().script(say('Wrote the first half.'), updateGoal('complete'), say('The notes are done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: objective }] });
  await settled();

  const recorded = await session.persistedWireRecords();
  const endedTurnIds = recorded
    .filter((record) => record.type === 'turn.ended')
    .map((record) => record['turnId'])
    .filter((id): id is number => typeof id === 'number');
  const legacyWakeTurnId = Math.max(...endedTurnIds) + 1;
  const time = Date.now();
  const legacyRecords = [
    ...recorded,
    { type: 'turn.prompt', agentId: 'main', input: [], origin: { kind: 'user' }, promptId: 'legacy-wake', turnId: legacyWakeTurnId, trigger: 'notify', time },
    { type: 'context.append_message', agentId: 'main', message: { role: 'user', content: [], toolCalls: [], id: 'legacy-wake', origin: { kind: 'user' } }, time: time + 1 },
    { type: 'context.append_message', agentId: 'main', message: { role: 'assistant', content: [{ type: 'text', text: 'The notes are done.' }], toolCalls: [] }, time: time + 2 },
    { type: 'turn.ended', agentId: 'main', turnId: legacyWakeTurnId, reason: 'completed', time: time + 3 },
  ];
  await session.restore(legacyRecords);
  expect(session.get(IAgentConversationUndoService).availability()).toEqual({
    maxTurns: 2,
    stoppedAtCompaction: false,
  });

  expect(await session.rpc.undoHistory({ count: 1 })).toBe(1);
  model().expectCacheBreak('undo rewrites the history', { at: 'history' });
  model().script(say('Started over.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: objective }] });
  await settled();

  const resubmitted = model().requests('main').at(-1)!;
  expect(plainUserTexts()).toEqual([river, objective]);
  expect(resubmitted.texts('assistant')).toEqual(['The Loire.']);
  expect(resubmitted.rawBody).not.toContain('Wrote the first half.');
  expect(resubmitted.rawBody).not.toContain('Continue working toward the active goal.');
});
