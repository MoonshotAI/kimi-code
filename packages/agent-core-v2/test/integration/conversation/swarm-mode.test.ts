import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, batch, call, held, say, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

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
const REVIEW = {
  description: 'Review files',
  tasks: [
    { prompt: 'Review src/a.ts', description: 'Review A' },
    { prompt: 'Review src/b.ts', description: 'Review B' },
  ],
};
const PROMPT = 'Review the files.';
const swarm = (args: Record<string, unknown> = {}, id = 'swarm-1') =>
  call('AgentSwarm', { ...REVIEW, ...args }, { id });

let session: TestAgentContext;
let telemetry: TelemetryRecord[];

afterEach(async () => {
  vi.useRealTimers();
  await session.dispose();
});

async function open(...inputs: TestAgentInput[]): Promise<void> {
  telemetry = [];
  session = await openTestAgent(
    telemetryServices(recordingTelemetry(telemetry)),
    permissionModeServices('yolo'),
    execEnvServices({ processRunner: createCommandRunner('the command ran') }),
    ...inputs,
    { model: model() },
  );
}

async function send(...steps: ScriptedStep[]): Promise<void> {
  model().script(...steps);
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
}

async function ask(...steps: ScriptedStep[]): Promise<string[]> {
  const earlier = model().requests('main').at(-1)?.texts('tool').length ?? 0;
  const ended = session.untilTurnEnd();
  await send(...steps, say('Done.'));
  await ended;
  return model().requests('main').at(-1)!.texts('tool').slice(earlier);
}

function toolResult(request: { view: { messages: readonly { role: string; callId?: string; text: string }[] } }, callId: string): string {
  return request.view.messages
    .filter((message) => message.role === 'tool' && message.callId === callId)
    .map((message) => message.text)
    .join('\n');
}

function taskIdFrom(ack: string): string {
  const id = /^task_id: (\S+)$/m.exec(ack)?.[1];
  if (id === undefined) throw new Error(`Missing task_id in launch acknowledgement: ${ack}`);
  return id;
}

const questions = () => session.allEvents.filter(({ event }) => event === 'requestApproval').map(({ args }) => args);
const announced = () =>
  session.allEvents.flatMap(({ type, event, args }) => {
    const swarmMode = (args as { readonly swarmMode?: boolean } | undefined)?.swarmMode;
    return type !== '[wire]' && event === 'agent.status.updated' && swarmMode !== undefined ? [swarmMode] : [];
  });
const tracked = () => telemetry.filter(({ event }) => event.startsWith('swarm_mode_')).map(({ event, properties }) => [event, properties?.['trigger']]);
const delegated = () => model().requests().filter(({ firstUserText }) => firstUserText !== PROMPT);
const delegatedTo = () => delegated().map(({ firstUserText, view }) => [firstUserText, view.model]).toSorted();
const decodeEntities = (text: string): string =>
  text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&');
const allMainUserTexts = () => decodeEntities(model().requests('main').flatMap((request) => request.userTextsSinceReply).join('\n'));

it('an agent can call a heterogeneous swarm in background without swarm mode, get notified on completion, and resume members', async () => {
  await open(pool('fast', 'mock-model'));
  model().scriptFor('Review src/a.ts', held('holdA', say('a is fine')), say('a is still fine'));
  model().scriptFor('Fix src/b.ts', held('holdB', say('b is fixed')));
  model().scriptFor('Review "c" & <d>', say('c is fine'));

  model().script(
    swarm({
      tasks: [
        { prompt: 'Review src/a.ts', description: 'Review A', subagent_type: 'plan', model: 'mock-model' },
        { prompt: 'Fix src/b.ts', description: 'Fix B', subagent_type: 'coder', model: 'fast' },
      ],
    }),
    say('Launched first batch.'),
  );
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  await session.untilTurnEnd();
  await model().hold('holdA').reached();
  await model().hold('holdB').reached();

  const launched = model().requests('main').at(-1)!;
  const ack = toolResult(launched, 'swarm-1');
  expect(ack).toContain('started in the background');
  const batchTaskId = taskIdFrom(ack);
  expect(await session.rpc.getSwarmMode({})).toBe(false);
  expect(delegatedTo()).toEqual([
    ['Fix src/b.ts', 'fast-model'],
    ['Review src/a.ts', 'mock-model'],
  ]);

  model().script(held('done-1', say('Batch 1 reviewed.')));
  const firstDone = model().hold('done-1');
  model().hold('holdA').release();
  model().hold('holdB').release();
  const firstReq = await firstDone.reached();
  model().hold('done-1').release();
  await expect.poll(() => firstReq.state).toBe('finished');

  const notification = decodeEntities(firstReq.userTextsSinceReply.join('\n'));
  expect(notification).toContain(`source_id="${batchTaskId}"`);
  expect(notification).toContain('<summary>completed: 2</summary>');
  expect(notification).toContain('item="Review A"');
  expect(notification).toContain('subagent_type="plan"');
  expect(notification).toContain('>a is fine</subagent>');
  expect(notification).toContain('>b is fixed</subagent>');
  const firstIds = [...notification.matchAll(/<subagent[^>]* agent_id="([^"]+)"/g)].map((m) => m[1]!);
  expect(firstIds).toHaveLength(2);

  model().script(
    swarm({
      description: 'Follow-up batch',
      model: 'mock-model',
      tasks: [{ prompt: 'Review "c" & <d>', description: 'Special chars' }],
      resume_agent_ids: { [firstIds[0]!]: 'Look again.' },
    }, 'swarm-2'),
    say('Launched resume batch.'),
    held('done-2', say('Batch 2 reviewed.')),
  );
  const secondDone = model().hold('done-2');
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Continue swarm' }] });
  const secondReq = await secondDone.reached();
  model().hold('done-2').release();
  await expect.poll(() => secondReq.state).toBe('finished');

  const secondNotification = decodeEntities(secondReq.userTextsSinceReply.join('\n'));
  expect(secondNotification).toContain('<summary>completed: 2</summary>');
  expect(secondNotification).toContain(`<subagent mode="resume" agent_id="${firstIds[0]}" item="Review A" outcome="completed">a is still fine</subagent>`);
  expect(secondNotification).toContain('item="Special chars"');

  const started = session.allEvents.flatMap(({ type, event, args }) => type !== '[wire]' && event === 'subagent.spawned'
    ? [args as { readonly subagentName: string; readonly description: string; readonly swarmIndex: number }]
    : []);
  expect(started.map(({ subagentName, swarmIndex }) => [subagentName, swarmIndex]).toSorted()).toEqual([
    ['coder', 2],
    ['coder', 2],
    ['plan', 1],
    ['plan', 1],
  ]);
});

it('a swarm call that fails validation starts no subagent', async () => {
  await open();
  const many = Array.from({ length: 129 }, (_, index) => ({ prompt: `Review src/${String(index)}.ts` }));

  const results = await ask(
    swarm({ tasks: [] }, 's1'),
    call('AgentSwarm', { description: 'Review files', tasks: [{ prompt: '' }] }, { id: 's2', invalid: true }),
    swarm({ tasks: [{ prompt: 'same' }, { prompt: 'same' }] }, 's3'),
    call('AgentSwarm', { description: 'Review files', tasks: many }, { id: 's4', invalid: true }),
    swarm({ tasks: many.slice(1), resume_agent_ids: { 'agent-0': 'Continue.' } }, 's5'),
    swarm({ tasks: [{ prompt: 'a', subagent_type: 'nobody' }] }, 's6'),
    call('AgentSwarm', { description: 'Resume', resume_agent_ids: { 'agent-0': 'Continue.' }, model: 'mock-model' }, { id: 's7' }),
  );

  expect(results.slice(0, 7)).toEqual([
    expect.stringContaining('AgentSwarm requires at least one task in tasks unless resume_agent_ids is provided.'),
    expect.stringContaining('must NOT have fewer than 1 characters'),
    expect.stringContaining('Duplicate prompts in tasks 1 and 2.'),
    expect.stringContaining('must NOT have more than 128 items'),
    expect.stringContaining('AgentSwarm supports at most 128 subagents.'),
    expect.stringContaining('Subagent type "nobody" is not allowed for this agent.'),
    expect.stringContaining('Cannot set model when resuming existing agents without tasks.'),
  ]);
  expect(delegated()).toEqual([]);
});

it('a failed resume entry is reported in the completion notification without blocking new tasks', async () => {
  await open();
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().script(
    swarm({ description: 'Mixed run', tasks: [{ prompt: 'Review src/a.ts', description: 'Review A' }], resume_agent_ids: { main: 'Continue.' } }, 'mixed'),
    say('Launched mixed batch.'),
    held('mixed-done', say('Mixed done.')),
  );
  const mixedDone = model().hold('mixed-done');
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  const req = await mixedDone.reached();
  model().hold('mixed-done').release();
  await expect.poll(() => req.state).toBe('finished');

  const notification = decodeEntities(req.userTextsSinceReply.join('\n'));
  expect(notification).toContain('<summary>completed: 1, failed: 1</summary>');
  expect(notification).toContain('<subagent mode="resume" state="not_started" outcome="failed">Agent instance "main" is not a subagent</subagent>');
});

it('the agent can issue multiple AgentSwarm calls together with other tools in one response without swarm mode', async () => {
  await open();
  for (const prompt of ['Review a', 'Review b', 'Fix c', 'Fix d']) {
    model().scriptFor(prompt, say(`${prompt} done`));
  }

  model().script(
    batch(
      swarm({ tasks: [{ prompt: 'Review a' }, { prompt: 'Review b' }] }, 'swarm-1'),
      swarm({ description: 'Fix batch', tasks: [{ prompt: 'Fix c' }, { prompt: 'Fix d' }] }, 'swarm-2'),
      bash('git status'),
    ),
    say('All launched.'),
  );
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  await session.untilTurnEnd();

  const launched = model().requests('main').at(-1)!;
  const task1 = taskIdFrom(toolResult(launched, 'swarm-1'));
  const task2 = taskIdFrom(toolResult(launched, 'swarm-2'));
  expect(toolResult(launched, 'swarm-1')).toContain('started in the background');
  expect(toolResult(launched, 'swarm-2')).toContain('started in the background');
  expect(launched.texts('tool').join('\n')).toContain('the command ran');
  expect(task1).not.toBe(task2);

  model().script(say('Batch progress.'));
  await expect.poll(() => {
    const texts = allMainUserTexts();
    return texts.includes(`task:${task1}:completed`) && texts.includes(`task:${task2}:completed`);
  }, { timeout: 10_000 }).toBe(true);
  expect(allMainUserTexts().match(/<summary>completed: 2<\/summary>/g)).toHaveLength(2);
});

it('approves a model-requested AgentSwarm call via normal permission rules while swarm mode stays off', async () => {
  await open(permissionModeServices('manual'), permissionRulesServices([
    { decision: 'ask', scope: 'user', pattern: 'AgentSwarm' },
  ]));
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', say('b is fine'));

  model().script(swarm(), say('Launched after approval.'), held('notified', say('Notified.')));
  const notified = model().hold('notified');
  const prompted = session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  const approval = session.takeApprovalRequest();
  const { respond } = await approval;
  expect(questions()).toMatchObject([{ toolName: 'AgentSwarm', display: { kind: 'agent_call', agent_name: 'swarm (2 subagents)' } }]);
  respond({ decision: 'approved' });
  await prompted;
  const doneReq = await notified.reached();
  model().hold('notified').release();
  await expect.poll(() => doneReq.state).toBe('finished');

  expect(doneReq.view.messages.filter((m) => m.role === 'tool').map((m) => m.text).join('\n')).toContain('started in the background');
  expect(await session.rpc.getSwarmMode({})).toBe(false);
  expect(decodeEntities(doneReq.userTextsSinceReply.join('\n'))).toContain('b is fine');
});

it('swarm mode started for one task ends with it, and otherwise lasts until the user turns it off', async () => {
  const checking = deferred();
  const checked = deferred();
  const promptChecks = [
    async () => [{ action: 'block' as const, reason: 'Not now.' }],
    async () => {
      checking.resolve();
      await checked.promise;
      return [];
    },
  ];
  await open(externalHookServices({
    trigger: async (event) => (event === 'UserPromptSubmit' ? promptChecks.shift()?.() : undefined) ?? [],
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  const on = () => session.rpc.getSwarmMode({});

  await session.rpc.enterSwarm({ trigger: 'task' });
  await send();
  const cancelled = send();
  await checking.promise;
  await session.rpc.cancel({});
  checked.resolve();
  await cancelled;
  await send(held('at work', say('Done.')));
  await model().hold('at work').reached();
  expect(await on()).toBe(true);
  session.newEvents();
  model().hold('at work').release();
  await session.untilTurnEnd();
  expect(await on()).toBe(false);

  await session.rpc.enterSwarm({ trigger: 'manual' });
  await session.rpc.enterSwarm({ trigger: 'task' });
  await ask();
  expect(await on()).toBe(true);
  expect(announced()).toEqual([true, false, true]);

  const live = session;
  session = await live.resumeFromWire();
  await live.dispose();
  expect(await on()).toBe(true);
  await session.rpc.exitSwarm({});
  await session.rpc.exitSwarm({});
  expect(await on()).toBe(false);
  expect(tracked()).toEqual([
    ['swarm_mode_entered', 'task'], ['swarm_mode_exited', 'task'],
    ['swarm_mode_entered', 'manual'], ['swarm_mode_exited', 'manual'],
  ]);
});

it('only the user turns swarm mode on, also in sessions saved by versions that let the model do it', async () => {
  await open();
  await expect(session.rpc.enterSwarm({ trigger: 'tool' })).rejects.toThrow('Only the user can turn on swarm mode.');
  expect(await session.rpc.getSwarmMode({})).toBe(false);
  await session.dispose();

  const reminder = '<system-reminder>\nYou are now in "agent swarm" mode.\n</system-reminder>';
  await open();
  await session.restore([
    { type: 'swarm_mode.enter', trigger: 'manual' },
    { type: 'context.append_message', message: { role: 'user', content: [{ type: 'text', text: reminder }], toolCalls: [], origin: { kind: 'injection', variant: 'swarm_mode' } } },
    { type: 'swarm_mode.exit' },
    { type: 'swarm_mode.enter', trigger: 'tool' },
  ]);
  expect(await session.rpc.getSwarmMode({})).toBe(false);
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', say('b is fine'));
  model().script(swarm(), say('Turn 1 done.'), held('notified', say('Notified.')));
  const notified = model().hold('notified');
  const firstTurn = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  await firstTurn;
  const doneReq = await notified.reached();
  model().hold('notified').release();
  await expect.poll(() => doneReq.state).toBe('finished');

  expect(decodeEntities(doneReq.userTextsSinceReply.join('\n'))).toContain('b is fine');
  expect(await session.rpc.getSwarmMode({})).toBe(false);
  expect(model().requests('main').at(-1)!.rawBody.match(/You are now in/g)).toHaveLength(1);

  await session.rpc.enterSwarm({ trigger: 'manual' });
  expect(tracked()).toEqual([['swarm_mode_entered', 'manual']]);
  expect((await session.persistedWireRecords()).filter(({ type }) => type === 'swarm_mode.enter').at(-1)).toEqual({
    type: 'swarm_mode.enter', agentId: 'main', trigger: 'manual', time: expect.any(Number),
  });
});

it.each([false, true])('the model sees the same AgentSwarm task schema whether swarm mode is on or off (dynamic tools: %s)', async (dynamically_loaded_tools) => {
  await open({
    modelCapabilities: { image_in: false, video_in: false, audio_in: false, thinking: false, tool_use: true, maxContextSize: 128_000, dynamically_loaded_tools },
  });
  await ask();
  await session.rpc.enterSwarm({ trigger: 'manual' });
  await ask();
  await session.rpc.exitSwarm({});
  await ask();

  const offered = model().requests('main').map(({ view }) => view.tools.find(({ name }) => name === 'AgentSwarm'));
  expect(offered).toEqual([offered[0], offered[0], offered[0]]);
  expect(offered[0]?.description).toContain('"swarm it"');
  expect(offered[0]?.description).toContain('You are the coordinator');
  expect(offered[0]?.parameters).toMatchObject({
    properties: {
      tasks: { type: 'array' },
      subagent_type: { type: 'string' },
      model: { type: 'string' },
    },
  });
});

const pool = (...aliases: string[]): TestAgentInput => ({
  initialConfig: {
    models: { fast: { provider: 'test-provider', model: 'fast-model', maxContextSize: 100_000 } },
    secondaryModel: { models: Object.fromEntries(aliases.map((alias) => [alias, `Use ${alias}.`])) },
    swarm: { timeoutMs: 5_000 },
  },
});

it('swarm members time out on their own clock and report failure in the completion notification', async () => {
  await open(pool('fast'));
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', held('slow', say('too late')));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const oneFinished = session.once('subagent.completed');
  model().script(swarm(), say('Launched with timeout.'), say('Handled timeout.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  await session.untilTurnEnd();
  await model().hold('slow').reached();
  await oneFinished;
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();

  await expect.poll(() => allMainUserTexts(), { timeout: 10_000 }).toContain('Subagent timed out.');
  expect(allMainUserTexts()).toContain('<summary>completed: 1, failed: 1</summary>');
  expect(delegatedTo()).toEqual([['Review src/a.ts', 'fast-model'], ['Review src/b.ts', 'fast-model']]);
});

it('with several subagent models each task must name a valid model, and tasks can use different models', async () => {
  await open(pool('fast', 'mock-model'));
  const [unnamed, unknown] = await ask(
    swarm({ model: undefined }, 'unnamed'),
    swarm({ tasks: [{ prompt: 'Review src/a.ts', model: 'nope' }, { prompt: 'Review src/b.ts', model: 'fast' }] }, 'unknown'),
  );

  expect(unnamed).toContain('The model parameter is required because multiple subagent models are configured. Available models: mock-model, fast.');
  expect(unknown).toContain('Invalid model "nope". Available models: mock-model, fast.');
  expect(delegated()).toEqual([]);

  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', say('b is fine'));
  model().script(
    swarm({
      tasks: [
        { prompt: 'Review src/a.ts', model: 'mock-model' },
        { prompt: 'Review src/b.ts', model: 'fast' },
      ],
    }, 'mixed-models'),
    say('Launched mixed models.'),
    held('models-done', say('Mixed models finished.')),
  );
  const modelsDone = model().hold('models-done');
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Run with two models' }] });
  const req = await modelsDone.reached();
  model().hold('models-done').release();
  await expect.poll(() => req.state).toBe('finished');

  expect(decodeEntities(req.userTextsSinceReply.join('\n'))).toContain('<summary>completed: 2</summary>');
  expect(delegatedTo()).toEqual([['Review src/a.ts', 'mock-model'], ['Review src/b.ts', 'fast-model']]);
});

it('TaskStop stops a running background swarm batch and reports completed and aborted members', async () => {
  await open();
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', held('unfinished', say('too late')));
  const oneFinished = session.once('subagent.completed');

  model().script(swarm({}, 'swarm-stop'), say('Batch running.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
  await session.untilTurnEnd();
  await oneFinished;
  await model().hold('unfinished').reached();

  const taskId = taskIdFrom(toolResult(model().requests('main').at(-1)!, 'swarm-stop'));
  model().script(
    call('TaskStop', { task_id: taskId }, { id: 'stop-swarm' }),
    held('stopped-done', say('Batch stopped.')),
  );
  const stopDone = model().hold('stopped-done');
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Stop the swarm' }] });
  const stopReq = await stopDone.reached();
  model().hold('stopped-done').release();
  await expect.poll(() => stopReq.state).toBe('finished');

  await expect.poll(() => allMainUserTexts(), { timeout: 10_000 }).toContain('<summary>completed: 1, aborted: 1</summary>');
  expect(toolResult(stopReq, 'stop-swarm')).toContain(taskId);
  model().hold('unfinished').release();
});
