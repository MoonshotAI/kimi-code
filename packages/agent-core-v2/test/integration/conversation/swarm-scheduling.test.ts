import { deferred } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, call, held, httpError, reply, say, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { AgentOpened, type AgentOpenedPayload } from '#/session/agentLifecycle/agentLifecycleEvents';
import { ISessionSubagentService, type AgentRunStateChange } from '#/features/subagent/session/subagent';

import {
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  InMemoryWireRecordPersistence,
  openTestAgent,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const model = useTestkitModel();
const LIMIT = 'KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY';
const MINUTE = 60_000;
const FAST = {
  models: { fast: { provider: 'test-provider', model: 'fast-model', maxContextSize: 100_000 } },
  secondaryModel: { models: { fast: 'Use fast.' } },
};
const HINT = '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>';
const STOPPED = 'The user stopped this subagent.';
const slowDown = httpError(429, { message: 'Slow down.' });

let session: TestAgentContext;
let clock = 0;
let launched = 0;
let opened: AgentOpenedPayload[];
let runStates: AgentRunStateChange[];

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await session.dispose();
});

function trackLifecycle(target: TestAgentContext): void {
  opened = [];
  runStates = [];
  target.get(ISessionEventBus).subscribe(AgentOpened, (event) => {
    opened.push(event);
  });
  target.get(ISessionSubagentService).onDidChangeAgentRunState((change) => {
    runStates.push(change);
  });
}

async function open(...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(
    execEnvServices({ processRunner: createCommandRunner('the command ran') }),
    { initialConfig: { loopControl: { maxAttemptsPerStep: 1 } } },
    ...inputs,
    { model: model() },
  );
  trackLifecycle(session);
  await session.rpc.enterSwarm({ trigger: 'manual' });
}

const check = (first: number, last: number) => call('AgentSwarm', {
  description: 'Check parts',
  prompt_template: 'Check part {{item}}.',
  items: Array.from({ length: last - first + 1 }, (_, index) => String(first + index)),
});
const part = (name: number, ...steps: ScriptedStep[]) => model().scriptFor(`Check part ${name}.`, ...steps);
const heldPart = (name: number) => held(`part ${name}`, say([`${name} is fine`, '']), 1);
const heldBeforeToken = (name: number, text = `${name} is fine`) => held(`part ${name}`, say(text));
const heldParts = (...names: number[]) => {
  for (const name of names) part(name, heldPart(name));
};

const prompt = (text: string) => session.rpc.prompt({ input: [{ type: 'text', text }] });

async function start(...steps: ScriptedStep[]): Promise<void> {
  model().script(...steps);
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: Date.now() });
  clock = performance.now();
  launched = requests().length;
  await prompt('Check the parts.');
}

async function ask(...steps: ScriptedStep[]): Promise<string> {
  const ended = session.untilTurnEnd();
  model().script(...steps);
  await prompt('Go on.');
  await ended;
  return model().requests('main').at(-1)!.texts('tool').at(-1)!;
}

const requests = () => model().requests().filter(({ firstUserText }) => firstUserText.startsWith('Check part '));
const partOf = (text: string) => Number(/\d+/.exec(text)![0]);
const timeline = () => requests()
  .map(({ firstUserText, receivedAt }) => [Math.round(receivedAt - clock), partOf(firstUserText)] as const)
  .toSorted(([at, name], [otherAt, otherName]) => at - otherAt || name - otherName);

async function until(done: () => boolean): Promise<void> {
  const deadline = process.hrtime.bigint() + 10_000_000_000n;
  while (!done()) {
    if (process.hrtime.bigint() > deadline) throw new Error(`Waited too long. Subagent requests so far: ${JSON.stringify(timeline())}`);
    await vi.advanceTimersByTimeAsync(0);
  }
}

async function pass(ms: number, starting = 0): Promise<void> {
  launched += starting;
  await vi.advanceTimersByTimeAsync(ms);
  // With no start expected, let a wrong one reach the model before the clock moves on. A start takes about 50 rounds.
  for (let round = 0; round < (starting > 0 ? 0 : 400); round += 1) await vi.advanceTimersByTimeAsync(0);
  await until(() => requests().length >= launched);
}

interface Told {
  readonly subagentId?: string;
  readonly description?: string;
  readonly info?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

const told = (name: string) => session.allEvents.filter(({ type, event }) => type !== '[wire]' && event === name).map(({ args }) => args as Told);
const startedInfos = () => told('task.started').map(({ info }) => info!);
const partIndexOf = (description: unknown): number => {
  const text = typeof description === 'string' ? description : '';
  const match = /#(\d+) /.exec(text);
  return match === null ? -1 : Number(match[1]);
};
const spawnedByPart = () => new Map(opened.filter((event) => event.swarmIndex !== undefined).map((event) => [event.agentId, event.swarmIndex ?? partIndexOf(event.description)]));
const idOf = (name: number) =>
  startedInfos().findLast((info) => info['swarmIndex'] === name || partIndexOf(info['description']) === name)!['agentId'] as string;
const settledParts = (outcome: 'completed' | 'failed' | 'cancelled') => {
  const names = spawnedByPart();
  return runStates
    .filter((change) => change.state === 'settled' && change.outcome === outcome)
    .map(({ agentId }) => names.get(agentId) ?? partIndexOf(startedInfos().findLast((info) => info['agentId'] === agentId)?.['description']))
    .toSorted();
};
const suspendedRuns = () => runStates.filter((change) => change.state === 'suspended');
const suspendedParts = () => {
  const names = spawnedByPart();
  return suspendedRuns().map(({ agentId }) => names.get(agentId)).toSorted();
};
const toldAbout = (name: string) => {
  if (name === 'spawned') {
    return [...new Set(opened.filter((event) => event.swarmIndex !== undefined).map((event) => event.swarmIndex ?? partIndexOf(event.description)))].toSorted();
  }
  if (name === 'suspended') return suspendedParts();
  if (name === 'completed' || name === 'failed' || name === 'cancelled') return settledParts(name);
  throw new Error(`unknown observation: ${name}`);
};
const tasksEnded = () => told('task.terminated')
  .map(({ info }) => [info!['swarmIndex'], info!['status'], info!['stopReason'] ?? info!['resultSummary']])
  .toSorted(([one], [other]) => Number(one) - Number(other));
const clientSuspendedCalls = () => told('tool.updated')
  .filter(({ fields }) => Array.isArray((fields as { swarmSuspended?: unknown[] } | undefined)?.swarmSuspended) && (fields as { swarmSuspended: unknown[] }).swarmSuspended.length > 0);

async function finish(...names: number[]): Promise<void> {
  const total = settledParts('completed').length + names.length;
  for (const name of names) model().hold(`part ${name}`).release();
  await until(() => settledParts('completed').length >= total);
}

async function reject(name: string): Promise<void> {
  const total = suspendedRuns().length + 1;
  model().hold(name).release();
  await until(() => suspendedRuns().length >= total);
}

const report = (text = model().requests('main').at(-1)!.texts('tool').at(-1)!) => {
  const lines = text.replaceAll(/ agent_id="[^"]+"/g, '').split('\n');
  return lines.slice(lines.indexOf('<agent_swarm_result>') + 1, lines.indexOf('</agent_swarm_result>'));
};
const fine = (name: number) => `<subagent item="${name}" outcome="completed">${name} is fine</subagent>`;
const stopped = (name: number, state = 'started') => `<subagent item="${name}" state="${state}" outcome="aborted">${STOPPED}</subagent>`;

it('a large swarm starts one subagent, the second on its first token and one more every 0.7 seconds', async () => {
  vi.stubEnv(LIMIT, ' ');
  await open();
  heldParts(1, 2, 3, 4, 5, 6, 7, 8);
  const ended = session.untilTurnEnd();
  await start(check(1, 8), say('Done.'));
  await pass(0, 2);
  await finish(2);
  await pass(699);
  await pass(1, 1);
  for (let name = 4; name <= 8; name += 1) await pass(700, 1);
  await pass(700);
  await finish(1, 3, 4, 5, 6, 7, 8);
  await ended;

  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3], [1400, 4], [2100, 5], [2800, 6], [3500, 7], [4200, 8]]);
  expect(report()).toEqual(['<summary>completed: 8</summary>', ...[1, 2, 3, 4, 5, 6, 7, 8].map(fine)]);
});

it('the user can limit how many subagents run at once, and a limit that is not a positive whole number starts none', async () => {
  await open();
  for (const value of ['0', '-1', '2.5', 'abc']) {
    vi.stubEnv(LIMIT, value);
    expect(await ask(check(1, 2), say('Done.'))).toContain(`${LIMIT} must be a positive integer, got "${value}".`);
  }
  expect(requests()).toEqual([]);

  vi.stubEnv(LIMIT, ' 3 ');
  heldParts(1, 2, 3, 4, 5, 6, 7);
  const ended = session.untilTurnEnd();
  await start(check(1, 7), say('Done.'));
  await pass(0, 2);
  await pass(700, 1);
  await pass(700);
  await finish(1, 2);
  await pass(700, 1);
  await pass(700, 1);
  await pass(700);
  await finish(3);
  await pass(700, 1);
  await finish(4);
  await pass(700, 1);
  await finish(5, 6, 7);
  await ended;

  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3], [2100, 4], [2800, 5], [4200, 6], [4900, 7]]);
  expect(report()).toEqual(['<summary>completed: 7</summary>', ...[1, 2, 3, 4, 5, 6, 7].map(fine)]);
});

it('when the provider limits the rate, the swarm slows down and tries the rejected subagents again', async () => {
  await open();
  heldParts(1, 4, 5, 6, 7, 8);
  part(2, held('reject 2', slowDown), held('reject 2 again', slowDown), held('reject 2 for good', slowDown));
  part(3, held('reject 3', slowDown), heldPart(3));
  const ended = session.untilTurnEnd();
  await start(check(1, 8), say('Done.'));
  await pass(0, 2);
  for (let name = 3; name <= 5; name += 1) await pass(700, 1);
  await reject('reject 3');
  await reject('reject 2');
  await pass(2999);
  await pass(1, 1);
  await pass(4000);
  await finish(1);
  await pass(0, 1);
  await finish(4);
  await pass(3000, 1);
  await finish(5);
  await reject('reject 2 again');
  await pass(3000, 1);
  await finish(3);
  await pass(3000, 1);
  await finish(6);
  await pass(3000, 1);
  await finish(7, 8);
  model().hold('reject 2 for good').release();
  await ended;

  expect(timeline()).toEqual([
    [0, 1], [0, 2], [700, 3], [1400, 4], [2100, 5],
    [5100, 2], [9100, 3], [12_100, 6], [15_100, 7], [18_100, 2], [21_100, 8],
  ]);
  const [first, retried] = requests().filter(({ firstUserText }) => firstUserText === 'Check part 3.');
  expect(retried!.view.messages).toEqual(first!.view.messages);
  expect(report()).toEqual([
    '<summary>completed: 7, failed: 1</summary>',
    HINT,
    fine(1),
    '<subagent item="2" state="started" outcome="failed">Slow down.</subagent>',
    ...[3, 4, 5, 6, 7, 8].map(fine),
  ]);
  expect(toldAbout('spawned')).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(opened.find(({ agentId }) => agentId === idOf(3))).toMatchObject({
    profile: 'coder', description: 'Check parts #3 (coder)', swarmIndex: 3, parentToolCallId: model().callId(0, 0), runInBackground: false,
    model: 'mock-model',
  });
  expect(startedInfos().find((info) => info['agentId'] === idOf(3))).toMatchObject({
    subagentType: 'coder', description: 'Check parts #3 (coder)', swarmIndex: 3, parentToolCallId: model().callId(0, 0), detached: false,
    model: 'mock-model',
  });
  expect(toldAbout('suspended')).toEqual([2, 2, 3]);
  expect(clientSuspendedCalls().length).toBeGreaterThanOrEqual(1);
  expect(clientSuspendedCalls()[0]!['fields']).toMatchObject({
    swarmSuspended: expect.arrayContaining([
      expect.objectContaining({ reason: 'Provider rate limit; subagent requeued for retry.' }),
    ]),
  });
  expect(toldAbout('failed')).toEqual([2]);
  expect(tasksEnded().filter(([, status]) => status === 'failed')).toEqual([[2, 'failed', 'Slow down.']]);
  expect(toldAbout('cancelled')).toEqual([]);
  expect(told('task.started').map(({ info }) => info!['swarmIndex']).toSorted()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(tasksEnded()).toEqual([
    [1, 'completed', '1 is fine'],
    [2, 'failed', 'Slow down.'],
    ...[3, 4, 5, 6, 7, 8].map((name) => [name, 'completed', `${name} is fine`]),
  ]);
  const [begun, over] = ['task.started', 'task.terminated'].map((name) => told(name).find(({ info }) => info!['swarmIndex'] === 3)!.info!);
  expect(begun).toMatchObject({
    taskId: idOf(3), agentId: idOf(3), kind: 'agent', description: 'Check parts #3 (coder)', subagentType: 'coder',
    status: 'running', detached: false, model: 'mock-model', thinkingEffort: 'high', parentToolCallId: model().callId(0, 0), endedAt: null,
  });
  expect(over).toEqual({
    ...begun, status: 'completed', endedAt: Number(begun!['startedAt']) + 14_400, resultSummary: '3 is fine', stateReason: undefined, stopReason: undefined,
  });
});

it('after a rate limit the free places are filled one every three seconds, even when a subagent is slow to start', async () => {
  await open();
  part(2, held('reject 2', slowDown), heldPart(2));
  heldParts(1, 3, 4, 5, 6, 7);
  const ended = session.untilTurnEnd();
  await start(check(1, 7), say('Done.'));
  await pass(0, 2);
  for (let name = 3; name <= 5; name += 1) await pass(700, 1);
  await reject('reject 2');
  await finish(1, 3, 4);
  vi.advanceTimersByTime(8000);
  await pass(0, 2);
  await pass(2999);
  await pass(1, 1);
  await finish(2, 5, 6, 7);
  await ended;

  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3], [1400, 4], [2100, 5], [10_100, 2], [10_100, 6], [13_100, 7]]);
  expect(report()).toEqual(['<summary>completed: 7</summary>', ...[1, 2, 3, 4, 5, 6, 7].map(fine)]);
});

it('when every subagent is rejected the swarm keeps trying one at a time, until the user stops it', async () => {
  await open();
  part(1, held('reject 1', slowDown), held('reject 1 again', slowDown));
  part(2, held('reject 2', slowDown), held('reject 2 again', slowDown));
  const ended = session.untilTurnEnd();
  await start(check(1, 2));
  await pass(0, 1);
  await pass(10_000, 1);
  await reject('reject 1');
  await reject('reject 2');
  await pass(3000, 1);
  await pass(2000);
  await reject('reject 2 again');
  await pass(2999);
  await pass(1, 1);
  await reject('reject 1 again');
  await session.rpc.cancel({});
  await ended;

  expect(timeline()).toEqual([[0, 1], [10_000, 2], [13_000, 2], [18_000, 1]]);
  expect(report(await ask(say('Stopped.')))).toEqual(['<summary>aborted: 2</summary>', HINT, stopped(1), stopped(2)]);
  expect([toldAbout('cancelled'), toldAbout('failed')]).toEqual([[1, 2], []]);
  expect(tasksEnded()).toEqual([[1, 'killed', STOPPED], [2, 'killed', STOPPED]]);
});

it('after a rate limit the swarm gets one place back every three quiet minutes, up to the limit set by the user', async () => {
  vi.stubEnv(LIMIT, '3');
  await open({ initialConfig: { swarm: { timeoutMs: 0 } } });
  heldParts(1, 4, 5, 6);
  part(2, held('reject 2', slowDown), heldPart(2));
  part(3, held('reject 3', slowDown), heldPart(3));
  const ended = session.untilTurnEnd();
  await start(check(1, 6), say('Done.'));
  await pass(0, 2);
  await pass(700, 1);
  await finish(1);
  await pass(700, 1);
  await reject('reject 2');
  await pass(2000);
  await reject('reject 3');
  await pass(3 * MINUTE - 1);
  await pass(1, 1);
  await pass(3 * MINUTE - 1000);
  await finish(4);
  await pass(0, 1);
  await pass(1000, 1);
  await pass(3 * MINUTE);
  await finish(3);
  await pass(0, 1);
  await finish(2, 5, 6);
  await ended;

  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3], [1400, 4], [183_400, 3], [362_400, 2], [363_400, 5], [543_400, 6]]);
  expect(report()).toEqual(['<summary>completed: 6</summary>', ...[1, 2, 3, 4, 5, 6].map(fine)]);
});

it('a subagent that the user stops or that runs out of time leaves the others working, and waiting does not use up its time', async () => {
  vi.stubEnv(LIMIT, '2');
  await open({ initialConfig: { swarm: { timeoutMs: 5000 } } });
  heldParts(1, 2, 3, 4);
  const ended = session.untilTurnEnd();
  await start(check(1, 4), say('Done.'));
  await pass(0, 2);
  await pass(4000);
  session.get(IAgentLifecycleService).handleOf(idOf(1))!.accessor.get(IAgentLoopService).cancel();
  await pass(700, 1);
  await pass(299);
  await pass(1);
  await pass(700, 1);
  await pass(3999);
  await finish(3);
  await pass(1000);
  await finish(4);
  await ended;

  expect(timeline()).toEqual([[0, 1], [0, 2], [4700, 3], [5700, 4]]);
  expect(report()).toEqual([
    '<summary>completed: 2, failed: 1, aborted: 1</summary>',
    HINT,
    stopped(1),
    '<subagent item="2" state="started" outcome="failed">Subagent timed out.</subagent>',
    fine(3),
    fine(4),
  ]);
  expect([toldAbout('cancelled'), toldAbout('failed')]).toEqual([[1], [2]]);
  expect(tasksEnded().filter(([, status]) => status === 'failed')).toEqual([[2, 'failed', 'Subagent timed out.']]);
  expect(tasksEnded()).toEqual([[1, 'killed', STOPPED], [2, 'failed', 'Subagent timed out.'], [3, 'completed', '3 is fine'], [4, 'completed', '4 is fine']]);
});

it('a subagent that cannot start is reported as not started, and the others are kept', async () => {
  vi.stubEnv(LIMIT, '1');
  await open({ initialConfig: FAST });
  heldParts(1);
  const ended = session.untilTurnEnd();
  await start(check(1, 2), say('Done.'));
  await pass(0, 1);
  const { fast: _removed, ...models } = session.kimiConfig.models!;
  session.kimiConfig = { ...session.kimiConfig, models };
  await finish(1);
  await ended;

  expect(report()).toEqual([
    '<summary>completed: 1, failed: 1</summary>',
    HINT,
    fine(1),
    expect.stringMatching(/^<subagent item="2" state="not_started" outcome="failed">Model "fast" is not configured in config.toml/),
  ]);
  expect([toldAbout('spawned'), toldAbout('failed'), tasksEnded()]).toEqual([[1], [], [[1, 'completed', '1 is fine']]]);
});

it('stopping the turn ends every unfinished subagent once, whether it runs, waits for another try, is starting or never started', async () => {
  await open();
  heldParts(1, 4);
  part(2, heldBeforeToken(2, 'too late'));
  part(3, held('reject 3', slowDown), held('reject 3 again', slowDown));
  part(5, heldBeforeToken(5, 'too late'));
  const ended = session.untilTurnEnd();
  await start(check(1, 7));
  await pass(0, 2);
  for (let name = 3; name <= 5; name += 1) await pass(700, 1);
  await finish(1);
  await reject('reject 3');
  await pass(3000, 1);
  await reject('reject 3 again');
  await finish(4);
  vi.advanceTimersByTime(3000);
  await session.rpc.cancel({});
  await ended;
  await pass(MINUTE);

  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3], [1400, 4], [2100, 5], [5100, 3]]);
  expect(report(await ask(say('Stopped.')))).toEqual([
    '<summary>completed: 2, aborted: 5</summary>',
    HINT,
    fine(1),
    stopped(2),
    stopped(3),
    fine(4),
    stopped(5),
    stopped(6, 'not_started'),
    stopped(7, 'not_started'),
  ]);
  expect([toldAbout('spawned'), toldAbout('cancelled'), toldAbout('failed')]).toEqual([[1, 2, 3, 4, 5, 6], [2, 3, 5, 6], []]);
  expect(tasksEnded()).toEqual([
    [1, 'completed', '1 is fine'], [2, 'killed', STOPPED], [3, 'killed', STOPPED], [4, 'completed', '4 is fine'], [5, 'killed', STOPPED],
  ]);
});

it('stopping the turn while a subagent is being tried again or its start hook is running reports it as stopped once', async () => {
  let hooks = 0;
  await open(externalHookServices({
    trigger: async (event, options) => {
      if (event !== 'SubagentStart') return [];
      hooks += 1;
      if (options?.inputData?.['prompt'] !== 'Check part 4.') return [];
      return new Promise((_, fail) => {
        options.signal!.addEventListener('abort', () => fail(options.signal!.reason as Error), { once: true });
      });
    },
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  heldParts(1, 3);
  part(2, held('reject 2', slowDown));
  part(4, say('4 is fine'));

  let ended = session.untilTurnEnd();
  await start(check(1, 2));
  await pass(0, 2);
  await reject('reject 2');
  await finish(1);
  vi.advanceTimersByTime(3000);
  await session.rpc.cancel({});
  await ended;
  expect(timeline()).toEqual([[0, 1], [0, 2]]);
  ended = session.untilTurnEnd();
  await start(check(3, 4));
  await pass(0, 2);
  await finish(3);
  await until(() => hooks === 4);
  await session.rpc.cancel({});
  await ended;

  await ask(say('Stopped.'));
  expect(model().requests('main').at(-1)!.texts('tool').map(report)).toEqual([
    ['<summary>completed: 1, aborted: 1</summary>', HINT, fine(1), stopped(2)],
    ['<summary>completed: 1, aborted: 1</summary>', HINT, fine(3), stopped(4)],
  ]);
  const cancelledIds = runStates.filter((change) => change.state === 'settled' && change.outcome === 'cancelled').map((change) => change.agentId);
  expect(cancelledIds).toEqual([suspendedRuns()[0]!.agentId, idOf(2)]);
  expect(settledParts('failed')).toEqual([]);
});

it('cancelling the goal that started a swarm ends every running subagent and one that waits for another try, not one that is done', async () => {
  await open();
  heldParts(1, 2, 3);
  part(4, held('reject 4', slowDown));
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const ended = session.untilTurnEnd();
    await session.rpc.createGoal({ objective: 'Check the parts.' });
    await start(check(1, 4));
    await pass(0, 2);
    await pass(700, 1);
    await pass(700, 1);
    await finish(3);
    await reject('reject 4');
    await session.rpc.cancelGoal({});
    await ended;
    await pass(MINUTE);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }

  expect(await ask(say('Stopped.'))).toBe('<system>ERROR: Tool execution failed.</system>\nGoal cancelled');
  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3], [1400, 4]]);
  expect([toldAbout('cancelled'), toldAbout('failed'), unhandled]).toEqual([[1, 2, 4], [], []]);
  expect(tasksEnded().map(([name]) => name)).toEqual([1, 2, 3, 4]);
});

it('pausing the goal in a later turn ends every running subagent of its swarm', async () => {
  await open();
  heldParts(1, 2, 3);
  await session.rpc.createGoal({ objective: 'Check the parts.' });
  await start(say('The parts are listed.'), check(1, 3));
  await pass(0, 2);
  await pass(700, 1);
  await session.rpc.pauseGoal({});
  await pass(MINUTE);

  expect(requests().map(({ state }) => state)).toEqual(['aborted', 'aborted', 'aborted']);
  expect([toldAbout('cancelled'), toldAbout('failed')]).toEqual([[1, 2, 3], []]);
  expect((await session.rpc.getGoal({})).goal).toMatchObject({ status: 'paused' });
});

it('after the session is reopened, a swarm continues its own subagents with their model and history under the current permissions', async () => {
  const storage = new InMemoryStorageService();
  const write = vi.spyOn(storage, 'write');
  await open({ initialConfig: FAST, storage });
  await session.rpc.setPermission({ mode: 'manual' });
  part(1, say('1 is fine'), bash('npm publish'), say('1 is still fine'));
  part(2, say('2 is fine'), say('2 is still fine'));
  part(3, ...Array.from({ length: 13 }, () => reply(say('Still looking.'), bash('ls'))));
  expect(report(await ask(check(1, 3), say('Done.')))).toEqual([
    '<summary>completed: 3</summary>', HINT, fine(1), fine(2), '<subagent item="3" outcome="completed" stop_reason="repeat_breaker">Still looking.</subagent>',
  ]);
  const [first, second, third] = [idOf(1), idOf(2), idOf(3)];

  const live = session;
  const closed = await live.resumeFromWire();
  await live.dispose();
  const [scope, file] = write.mock.calls.findLast(([, key]) => key === 'state.json')!;
  const saved = JSON.parse(new TextDecoder().decode(await storage.read(scope, file)));
  saved.agents[first] = { type: 'sub', parentAgentId: 'main', swarmItem: '1' };
  Object.assign(saved.agents[second], { parentAgentId: 'someone', swarmItem: 'an old name' });
  saved.agents[third].labels.parentAgentId = 'someone';
  await storage.write(scope, file, new TextEncoder().encode(JSON.stringify(saved)));
  session = await closed.resumeFromWire();
  await closed.dispose();
  trackLifecycle(session);

  await session.rpc.setPermission({ mode: 'yolo' });
  heldParts(4);
  await ask(subagent({ description: 'Check #4 alone', prompt: 'Check part 4.', run_in_background: true }), say('Started.'));
  const running = idOf(4);
  const before = opened.length;
  const resumed = await ask(
    call('AgentSwarm', { description: 'Go on', resume_agent_ids: { [first]: 'Go on with 1.', [second]: 'Go on with 2.', [third]: 'Go on with 3.', [running]: 'Go on with 4.' } }),
    say('Done.'),
  );
  expect(report(resumed)).toEqual([
    '<summary>completed: 2, failed: 2</summary>',
    HINT,
    '<subagent mode="resume" item="1" outcome="completed">1 is still fine</subagent>',
    '<subagent mode="resume" item="2" outcome="completed">2 is still fine</subagent>',
    `<subagent mode="resume" state="not_started" outcome="failed">Agent instance "${third}" does not belong to this parent agent</subagent>`,
    `<subagent mode="resume" state="not_started" outcome="failed">Agent instance "${running}" is already running and cannot run concurrently</subagent>`,
  ]);
  expect(opened.slice(before).filter((event) => event.swarmIndex !== undefined).toSorted((one, other) => Number(one.swarmIndex) - Number(other.swarmIndex))).toMatchObject([
    { agentId: first, profile: 'coder', description: 'Go on #1 (resume)', swarmIndex: 1, model: 'fast', runInBackground: false, reopened: true },
    { agentId: second, profile: 'coder', description: 'Go on #2 (resume)', swarmIndex: 2, model: 'fast', runInBackground: false, reopened: true },
  ]);
  expect(told('task.started').map(({ info }) => info!).filter(({ description }) => String(description).startsWith('Go on #'))).toMatchObject([
    { agentId: first, model: 'fast', thinkingEffort: 'off' },
    { agentId: second, model: 'fast', thinkingEffort: 'off' },
  ]);
  expect(session.allEvents.filter(({ event }) => event === 'requestApproval')).toEqual([]);
  const continued = requests().filter(({ firstUserText }) => firstUserText === 'Check part 1.').at(-1)!;
  expect(continued.view.model).toBe('fast-model');
  expect(continued.view.messages.map(({ role, text }) => [role, text])).toEqual(expect.arrayContaining([
    ['user', 'Check part 1.'],
    ['assistant', '1 is fine'],
    ['user', 'Go on with 1.'],
    ['tool', expect.stringContaining('the command ran')],
  ]));
  const { agents } = JSON.parse(new TextDecoder().decode(await storage.read(scope, file)));
  expect(agents[first].labels).toEqual({ parentAgentId: 'main', swarmItem: '1' });
  expect(agents[second].labels).toMatchObject({ parentAgentId: 'main', swarmItem: '2' });

  const reported = session.untilTurnEnd();
  model().script(say('Noted.'));
  model().hold('part 4').release();
  await reported;
});

it('a swarm can continue a subagent whose previous run is still being saved and closed', async () => {
  const persistence = new InMemoryWireRecordPersistence();
  await open({ persistence });
  part(1, say('1 is fine'), say('1 is still fine'));
  part(2, say('2 is fine'));
  await ask(check(1, 2), say('Done.'));
  const first = idOf(1);
  const saved = deferred();
  const saving = vi.spyOn(persistence, 'flush').mockReturnValue(saved.promise);
  const lifecycle = session.get(IAgentLifecycleService);
  const closed = lifecycle.remove(lifecycle.get(first)!);
  await vi.waitFor(() => expect(saving).toHaveBeenCalled());
  const resumed = ask(call('AgentSwarm', { description: 'Go on', resume_agent_ids: { [first]: 'Go on with 1.' } }), say('Done.'));
  await model().waitForRequest(4);
  setTimeout(() => {
    saving.mockRestore();
    saved.resolve();
  }, 20);
  await closed;

  expect(report(await resumed)).toEqual(['<summary>completed: 1</summary>', '<subagent mode="resume" item="1" outcome="completed">1 is still fine</subagent>']);
});

it('waiting for warmup does not count toward the subagent timeout', async () => {
  await open({ initialConfig: { swarm: { timeoutMs: 3000 } } });
  part(1, heldBeforeToken(1));
  heldParts(2, 3);
  const ended = session.untilTurnEnd();
  await start(check(1, 3), say('Done.'));
  await pass(0, 1);
  await pass(2999);
  await finish(1);
  await pass(0, 1);
  await pass(700, 1);
  await pass(2299);
  await finish(2);
  await pass(700);
  await finish(3);
  await ended;

  expect(timeline()).toEqual([[0, 1], [2999, 2], [3699, 3]]);
  expect(report()).toEqual(['<summary>completed: 3</summary>', fine(1), fine(2), fine(3)]);
});

it('stopping the turn during warmup leaves the queued subagents unstarted', async () => {
  await open();
  part(1, heldBeforeToken(1));
  const ended = session.untilTurnEnd();
  await start(check(1, 3));
  await pass(0, 1);
  await pass(2000);
  await session.rpc.cancel({});
  await ended;
  await pass(10_000);

  expect(timeline()).toEqual([[0, 1]]);
  expect(toldAbout('spawned')).toEqual([1]);
  expect(tasksEnded()).toEqual([[1, 'killed', STOPPED]]);
  expect(report(await ask(say('Stopped.')))).toEqual([
    '<summary>aborted: 3</summary>', HINT, stopped(1), stopped(2, 'not_started'), stopped(3, 'not_started'),
  ]);
});

it('first-token warmup starts the second subagent on the first token, then one more every 0.7 seconds', async () => {
  await open();
  part(1, heldBeforeToken(1));
  heldParts(2, 3, 4);
  const ended = session.untilTurnEnd();
  await start(check(1, 4), say('Done.'));
  await pass(0, 1);
  await pass(2000);
  expect(timeline()).toEqual([[0, 1]]);
  model().hold('part 1').release();
  await pass(0, 1);
  await pass(700, 1);
  await pass(700, 1);
  await finish(2, 3, 4);
  await ended;

  expect(timeline()).toEqual([[0, 1], [2000, 2], [2700, 3], [3400, 4]]);
  expect(report()).toEqual(['<summary>completed: 4</summary>', ...[1, 2, 3, 4].map(fine)]);
});

it('first-token warmup starts the second subagent after ten seconds without a token', async () => {
  await open();
  part(1, heldBeforeToken(1));
  heldParts(2, 3);
  const ended = session.untilTurnEnd();
  await start(check(1, 3), say('Done.'));
  await pass(0, 1);
  await pass(9_999);
  expect(timeline()).toEqual([[0, 1]]);
  await pass(1, 1);
  expect(timeline()).toEqual([[0, 1], [10_000, 2]]);
  await finish(1);
  await pass(699);
  expect(timeline()).toEqual([[0, 1], [10_000, 2]]);
  await pass(1, 1);
  await finish(2, 3);
  await ended;

  expect(timeline()).toEqual([[0, 1], [10_000, 2], [10_700, 3]]);
  expect(report()).toEqual(['<summary>completed: 3</summary>', fine(1), fine(2), fine(3)]);
});

it('a rate limit during first-token warmup keeps the retry schedule after the first token and timeout', async () => {
  await open();
  part(1, held('reject 1', slowDown), heldPart(1));
  heldParts(2, 3, 4);
  const ended = session.untilTurnEnd();
  await start(check(1, 4), say('Done.'));
  await pass(0, 1);
  await reject('reject 1');
  await pass(2999);
  await pass(1, 1);
  await finish(1);
  await pass(2999);
  expect(timeline()).toEqual([[0, 1], [3000, 1]]);
  await pass(1, 1);
  await finish(2);
  await pass(3000, 1);
  await finish(3);
  await pass(1000);
  expect(timeline()).toEqual([[0, 1], [3000, 1], [6000, 2], [9000, 3]]);
  await pass(2000, 1);
  await finish(4);
  await ended;

  expect(timeline()).toEqual([[0, 1], [3000, 1], [6000, 2], [9000, 3], [12_000, 4]]);
  expect(toldAbout('suspended')).toEqual([1]);
  expect(report()).toEqual(['<summary>completed: 4</summary>', ...[1, 2, 3, 4].map(fine)]);
});

it('starts queued subagents without waiting for the timeout when the leader fails before its first token', async () => {
  await open();
  part(1, httpError(400, { message: 'Bad request.' }));
  heldParts(2, 3);
  const ended = session.untilTurnEnd();
  await start(check(1, 3), say('Done.'));
  await pass(0, 2);
  await pass(699);
  await pass(1, 1);
  await finish(2, 3);
  await ended;

  expect(timeline()).toEqual([[0, 1], [0, 2], [700, 3]]);
  expect(report()).toEqual([
    '<summary>completed: 2, failed: 1</summary>',
    HINT,
    '<subagent item="1" state="started" outcome="failed">Bad request.</subagent>',
    fine(2),
    fine(3),
  ]);
});
