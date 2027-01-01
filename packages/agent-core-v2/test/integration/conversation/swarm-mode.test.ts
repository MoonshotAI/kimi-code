import { deferred } from '@moonshot-ai/testkit/fixtures';
import { bash, batch, call, held, httpError, say, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it, vi } from 'vitest';

import { IEventBus } from '#/app/event/eventBus';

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
const OFF = 'Swarm mode is off, so AgentSwarm did not run and no subagents were started.';
const REVIEW = { description: 'Review files', prompt_template: 'Review {{item}}', items: ['src/a.ts', 'src/b.ts'] };
const PROMPT = 'Review the files.';
const swarm = (args: Record<string, unknown> = {}) => call('AgentSwarm', { ...REVIEW, ...args });

let session: TestAgentContext;
function onceCompletedMember(ctx: TestAgentContext): Promise<void> {
  return new Promise((resolve) => {
    const subscription = ctx.get(IEventBus).subscribe('task.terminated', (event) => {
      const info = (event as unknown as { info?: { status?: string; swarmIndex?: number } }).info;
      if (info?.swarmIndex === undefined || info.status !== 'completed') return;
      subscription.dispose();
      resolve();
    });
  });
}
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

const questions = () => session.allEvents.filter(({ event }) => event === 'requestApproval').map(({ args }) => args);
const announced = () =>
  session.allEvents.flatMap(({ type, event, args }) => {
    const swarmMode = (args as { readonly swarmMode?: boolean } | undefined)?.swarmMode;
    return type !== '[wire]' && event === 'agent.status.updated' && swarmMode !== undefined ? [swarmMode] : [];
  });
const tracked = () => telemetry.filter(({ event }) => event.startsWith('swarm_mode_')).map(({ event, properties }) => [event, properties?.['trigger']]);
const delegated = () => model().requests().filter(({ firstUserText }) => firstUserText !== PROMPT);
const delegatedTo = () => delegated().map(({ firstUserText, view }) => [firstUserText, view.model]).toSorted();

const HINT = '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>';

function idsIn(text: string | undefined): string[] {
  return [...(text ?? '').matchAll(/ agent_id="([^"]+)"/g)].map(([, id]) => id!);
}

function report(text: string | undefined): string[] {
  const lines = (text ?? '').replaceAll(/ agent_id="[^"]+"/g, ' agent_id="…"').split('\n');
  return lines.slice(lines.indexOf('<agent_swarm_result>') + 1, lines.indexOf('</agent_swarm_result>'));
}

it('a swarm runs one subagent per item, reports each of them, and can continue them later', async () => {
  await open(permissionRulesServices([{ decision: 'deny', scope: 'user', pattern: 'AgentSwarm(src/*)' }]));
  await session.rpc.enterSwarm({ trigger: 'manual' });
  model().scriptFor('Review src/a.ts', say('a is fine'), say('a is still fine'));
  model().scriptFor('Review src/b.ts', httpError(400, { message: 'Bad request.' }), say('b is fine now'), say('b again'));
  model().scriptFor('Review "c" & <d>, only "c" & <d>', say('c is fine'));

  const [first] = await ask(swarm({ subagent_type: 'plan' }));
  expect(report(first)).toEqual([
    '<summary>completed: 1, failed: 1</summary>',
    HINT,
    '<subagent agent_id="…" item="src/a.ts" outcome="completed">a is fine</subagent>',
    expect.stringMatching(/^<subagent agent_id="…" item="src\/b.ts" state="started" outcome="failed">.+<\/subagent>$/),
  ]);
  expect(first).not.toContain('ERROR');
  expect(delegatedTo()).toEqual([['Review src/a.ts', 'k3.1-pro'], ['Review src/b.ts', 'k3.1-pro']]);
  const [finished, failed] = idsIn(first);
  expect(finished).not.toBe(failed);

  const [mixed, alone] = await ask(
    swarm({ prompt_template: 'Review {{item}}, only {{item}}', items: ['"c" & <d>'], resume_agent_ids: { [failed!]: 'Continue.', [finished!]: 'Look again.' } }),
    call('AgentSwarm', { description: 'Resume review', resume_agent_ids: { [failed!]: 'Once more.' } }),
  );
  expect(report(mixed)).toEqual([
    '<summary>completed: 3</summary>',
    '<subagent mode="resume" agent_id="…" item="src/b.ts" outcome="completed">b is fine now</subagent>',
    '<subagent mode="resume" agent_id="…" item="src/a.ts" outcome="completed">a is still fine</subagent>',
    '<subagent agent_id="…" item="&quot;c&quot; &amp; &lt;d&gt;" outcome="completed">c is fine</subagent>',
  ]);
  expect(report(alone)).toEqual([
    '<summary>completed: 1</summary>',
    '<subagent mode="resume" agent_id="…" item="src/b.ts" outcome="completed">b again</subagent>',
  ]);
  expect([...idsIn(mixed).slice(0, 2), ...idsIn(alone)]).toEqual([failed, finished, failed]);
  const resumed = delegated().filter(({ firstUserText }) => firstUserText?.includes('src/b.ts'));
  expect(resumed.at(-1)!.texts('user')).toEqual(expect.arrayContaining(['Continue.', 'Once more.']));

  const started = session.allEvents.flatMap(({ type, event, args }) => {
    if (type === '[wire]' || event !== 'task.started') return [];
    const info = (args as { readonly info: Record<string, unknown> }).info;
    return [{ subagentName: info['subagentType'], description: info['description'], swarmIndex: info['swarmIndex'] }];
  });
  expect(started.map(({ subagentName, description, swarmIndex }) => [description, swarmIndex, subagentName]).toSorted()).toEqual([
    ['Resume review #1 (resume)', 1, 'plan'],
    ['Review files #1 (plan)', 1, 'plan'],
    ['Review files #1 (resume)', 1, 'plan'],
    ['Review files #2 (plan)', 2, 'plan'],
    ['Review files #2 (resume)', 2, 'plan'],
    ['Review files #3 (coder)', 3, 'coder'],
  ]);
});

it('a swarm call that cannot work starts no subagent', async () => {
  await open();
  await session.rpc.enterSwarm({ trigger: 'manual' });
  const many = Array.from({ length: 129 }, (_, index) => `src/${index}.ts`);

  const results = await ask(
    swarm({ items: ['src/only.ts'] }),
    call('AgentSwarm', { description: 'Review files', items: REVIEW.items }),
    swarm({ prompt_template: 'Review files' }),
    swarm({ items: ['same', 'same'] }),
    call('AgentSwarm', { ...REVIEW, items: many }, { invalid: true }),
    call('AgentSwarm', { ...REVIEW, items: ['src/a.ts', ''] }, { invalid: true }),
    swarm({ items: many.slice(1), resume_agent_ids: { 'agent-0': 'Continue.' } }),
    swarm({ subagent_type: 'nobody' }),
    call('AgentSwarm', { description: 'Resume', resume_agent_ids: { 'agent-0': 'Continue.' }, model: 'mock-model' }),
    call('AgentSwarm', { description: 'Resume', resume_agent_ids: { main: 'Continue.' } }),
  );
  const notSubagent = results.pop();

  expect(results).toEqual([
    expect.stringContaining('AgentSwarm requires at least 2 items unless resume_agent_ids is provided.'),
    expect.stringContaining('prompt_template is required when items are provided.'),
    expect.stringContaining('prompt_template must include the {{item}} placeholder.'),
    expect.stringContaining('Duplicate subagent prompts from items 1 and 2.'),
    expect.stringContaining('must NOT have more than 128 items'),
    expect.stringContaining('must NOT have fewer than 1 characters'),
    expect.stringContaining('AgentSwarm supports at most 128 subagents.'),
    expect.stringContaining('Subagent type "nobody" is not allowed for this agent.'),
    expect.stringContaining('Cannot set model when resuming existing agents without items.'),
  ]);
  for (const text of results) expect(text).toContain('ERROR');
  expect(report(notSubagent)).toEqual([
    '<summary>failed: 1</summary>',
    '<subagent mode="resume" state="not_started" outcome="failed">Agent instance "main" is not a subagent</subagent>',
  ]);
  expect(delegated()).toEqual([]);
});

it('a swarm must be the only call in a reply while swarm mode is on, and never runs while it is off', async () => {
  await open(permissionModeServices('manual'), permissionRulesServices([
    { decision: 'allow', scope: 'user', pattern: 'Bash' },
    { decision: 'ask', scope: 'user', pattern: 'AgentSwarm' },
  ]));
  const [off, ran] = await ask(batch(swarm(), bash('git status')));
  expect(off).toContain(OFF);
  expect(off).toContain('they can turn it on with /swarm, or run /swarm <task>');
  expect(ran).toContain('the command ran');

  await session.rpc.enterSwarm({ trigger: 'manual' });
  const results = await ask(batch(swarm(), swarm()), batch(swarm(), bash('git status')), batch(bash('git status'), bash('git log')));
  expect(results).toEqual([
    expect.stringContaining('one swarm at a time'),
    expect.stringContaining('one swarm at a time'),
    expect.stringContaining('AgentSwarm must be the only tool call'),
    expect.stringContaining('AgentSwarm must be the only tool call'),
    expect.stringContaining('the command ran'),
    expect.stringContaining('the command ran'),
  ]);
  expect(questions()).toEqual([]);

  const approval = session.takeApprovalRequest();
  const late = ask(swarm());
  const { respond } = await approval;
  await session.rpc.exitSwarm({});
  respond({ decision: 'approved' });
  expect(await late).toEqual([expect.stringContaining(OFF)]);
  expect(questions()).toMatchObject([{ toolName: 'AgentSwarm', display: { kind: 'agent_call', agent_name: 'swarm (2 subagents)' } }]);
  expect(delegated()).toEqual([]);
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
  expect(await ask(swarm())).toEqual([expect.stringContaining(OFF)]);
  expect(model().requests('main').at(-1)!.rawBody.match(/You are now in/g)).toHaveLength(1);

  await session.rpc.enterSwarm({ trigger: 'manual' });
  expect(tracked()).toEqual([['swarm_mode_entered', 'manual']]);
  expect((await session.persistedWireRecords()).filter(({ type }) => type === 'swarm_mode.enter').at(-1)).toEqual({
    type: 'swarm_mode.enter', agentId: 'main', trigger: 'manual', time: expect.any(Number),
  });
});

it.each([false, true])('the model sees the same AgentSwarm tool whether swarm mode is on or off (dynamic tools: %s)', async (dynamically_loaded_tools) => {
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
  expect(offered[0]?.description).toContain('{{item}}');
  expect(offered[0]?.description).not.toContain('Available models');
  expect(offered[0]?.parameters).toMatchObject({ properties: { subagent_type: { type: 'string' }, model: { type: 'string' } } });
  expect(model().requests('main').at(-1)!.rawBody).not.toContain('has an update, but the update is not applied');
});

const pool = (...aliases: string[]): TestAgentInput => ({
  initialConfig: {
    models: { fast: { provider: 'test-provider', model: 'fast-model', maxContextSize: 100_000 } },
    secondaryModel: { models: Object.fromEntries(aliases.map((alias) => [alias, `Use ${alias}.`])) },
    swarm: { timeoutMs: 5_000 },
  },
});

it('a swarm runs on the configured subagent model and gives up on a subagent after its own time limit', async () => {
  await open(pool('fast'));
  await session.rpc.enterSwarm({ trigger: 'manual' });
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', held('slow', say('too late')));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const oneFinished = onceCompletedMember(session);
  const asked = ask(swarm());
  await model().hold('slow').reached();
  await oneFinished;
  vi.advanceTimersByTime(5_000);

  expect(report((await asked)[0])).toEqual([
    '<summary>completed: 1, failed: 1</summary>',
    HINT,
    '<subagent agent_id="…" item="src/a.ts" outcome="completed">a is fine</subagent>',
    '<subagent agent_id="…" item="src/b.ts" state="started" outcome="failed">Subagent timed out.</subagent>',
  ]);
  expect(delegatedTo()).toEqual([['Review src/a.ts', 'fast-model'], ['Review src/b.ts', 'fast-model']]);
});

it('with several subagent models the swarm has to name one, which may be the main model', async () => {
  await open(pool('fast', 'mock-model'));
  await session.rpc.enterSwarm({ trigger: 'manual' });
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', say('b is fine'));
  const [unnamed, unknown, named] = await ask(swarm(), swarm({ model: 'nope' }), swarm({ model: 'mock-model' }));

  expect(unnamed).toContain('The model parameter is required because multiple subagent models are configured. Available models: mock-model, fast.');
  expect(unknown).toContain('Invalid model "nope". Available models: mock-model, fast.');
  expect(named).toContain('<summary>completed: 2</summary>');
  expect(delegatedTo()).toEqual([['Review src/a.ts', 'k3.1-pro'], ['Review src/b.ts', 'k3.1-pro']]);
});

it('stopping the turn reports which subagents finished', async () => {
  await open();
  await session.rpc.enterSwarm({ trigger: 'manual' });
  model().scriptFor('Review src/a.ts', say('a is fine'));
  model().scriptFor('Review src/b.ts', held('unfinished', say('too late')));
  const oneFinished = onceCompletedMember(session);
  const ended = session.untilTurnEnd();
  await send(swarm());
  await model().hold('unfinished').reached();
  await oneFinished;
  await session.rpc.cancel({});
  await ended;

  expect(report((await ask())[0])).toEqual([
    '<summary>completed: 1, aborted: 1</summary>',
    HINT,
    '<subagent agent_id="…" item="src/a.ts" outcome="completed">a is fine</subagent>',
    '<subagent agent_id="…" item="src/b.ts" state="started" outcome="aborted">The user stopped this subagent.</subagent>',
  ]);
});
