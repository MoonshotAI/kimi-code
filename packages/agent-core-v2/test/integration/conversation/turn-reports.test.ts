import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { deferred, removeDirectory, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import {
  after,
  agent as subagent,
  bash,
  finishWith,
  held,
  httpError,
  networkError,
  reply,
  say,
  streamError,
  think,
  thinkSigned,
  withUsage,
  type ReplyStep,
  type Step,
} from '@moonshot-ai/testkit/model';
import { join } from 'pathe';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HostFileSystem, IAgentLoopService, ISessionRequestAttributionService, IBootstrapService, IEventBus, InMemorySkillCatalog, IPluginService, subscribeLegacyTurnEvents, type ProjectedTurnEvent, IAgentPromptService } from '#/index';

import { stubBootstrap } from '../../app/bootstrap/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubSkill } from '../../features/skill/catalog/stubs';
import {
  appService,
  createCommandRunner,
  execEnvServices,
  externalHookServices,
  homeDirServices,
  hostEnvironmentServices,
  MOCK_PROVIDER,
  openTestAgent,
  permissionModeServices,
  skillServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

type Facts = Record<string, unknown>;
type Kind = ProjectedTurnEvent['type'];

const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];
let home: string;

beforeEach(async () => {
  telemetry = [];
  home = await mkdtemp(join(tmpdir(), 'turn-reports-'));
});

afterEach(async () => {
  vi.useRealTimers();
  await session.dispose();
  await removeDirectory(home);
});

async function open(...inputs: TestAgentInput[]): Promise<void> {
  session = await openTestAgent(
    homeDirServices(home),
    hostEnvironmentServices(home),
    telemetryServices(recordingTelemetry(telemetry)),
    permissionModeServices('yolo'),
    ...inputs,
    { model: model() },
  );
  await session.restorePersisted();
}

const loop = () => session.get(IAgentLoopService);

/** A client that starts to follow the turns now. */
class Client {
  readonly shown: Facts[] = [];

  constructor() {
    subscribeLegacyTurnEvents(session.get(IEventBus), {
      agentId: 'main',
      turnView: (turnId) => session.get(IAgentPromptService).turnView(turnId),
      isTurnEnding: () => loop().snapshot().turn?.ending === true,
      snapshot: () => loop().snapshot(),
      turnSummary: (turnId) => session.get(ISessionRequestAttributionService).turnSummary('main', turnId),
      onEvent: (event) => this.shown.push({ ...event }),
    });
  }

  events(...types: Kind[]): Facts[] {
    return this.shown.filter(({ type }) => types.includes(type as Kind));
  }
}

/** Waits until the client was shown so many events of this kind. */
async function untilShown(client: Client, type: Kind, count: number): Promise<void> {
  await expect.poll(() => client.events(type).length, { interval: 5, timeout: 4_000 }).toBe(count);
}

const pick = (facts: Facts | undefined, fields: readonly string[]): Facts => Object.fromEntries(fields.map((field) => [field, facts?.[field]]));
/** These fields of every telemetry event of this kind. */
const tracked = (event: string, ...fields: string[]): Facts[] => telemetry.filter((record) => record.event === event).map(({ properties }) => pick(properties, fields));

const traced = (id: string, step: ReplyStep): ReplyStep => ({ ...step, headers: { 'x-trace-id': id } });

async function send(text: string, ...steps: Step[]): Promise<{ readonly ended: Promise<unknown> }> {
  model().script(...steps);
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text }], promptId: text });
  return { ended };
}

async function ask(text: string, ...steps: Step[]): Promise<void> {
  await (await send(text, ...steps)).ended;
}

/** Commands that run until the test lets them end. */
function heldCommands() {
  const started = deferred();
  const exit = deferred<number>();
  const runner = createCommandRunner('the command ran');
  const services = execEnvServices({
    processRunner: {
      ...runner,
      spawn: async (...args: Parameters<typeof runner.spawn>) => {
        const program = await runner.spawn(...args);
        started.resolve();
        return { ...program, wait: () => exit.promise };
      },
    },
  });
  return { services, started: started.promise, finish: () => exit.resolve(0) };
}

it('every turn is reported with its settings, how it ended and the request it ended on', async () => {
  await mkdir(join(home, 'plugins'));
  const plugins = ['zeta', 'acme', 'unused'].map((id) => ({ id, root: join(home, id), source: 'zip-url', origin: 'marketplace', enabled: id !== 'unused', installedAt: '2026-01-01T00:00:00.000Z' }));
  for (const { id, root } of plugins) {
    await mkdir(root);
    await writeFile(join(root, 'kimi.plugin.json'), JSON.stringify({ name: id, version: '1.0.0' }));
  }
  await writeFile(join(home, 'plugins/installed.json'), JSON.stringify({ version: 1, plugins }));
  const hostFs = new HostFileSystem();
  await open(
    execEnvServices({ hostFs, processRunner: createCommandRunner('the command ran') }),
    { initialConfig: { providers: {}, loopControl: { maxStepsPerTurn: 2, maxAttemptsPerStep: 1 } } },
  );
  // Plugins load in the background. A turn that starts earlier is reported without them.
  await session.get(IPluginService).listPlugins();
  const client = new Client();
  await ask('Answered', after(60, traced('trace-1', say('Hi.'))));
  await ask('Without a trace', finishWith('truncated', say('Hi, I am')));
  await ask('Filtered', traced('trace-2', finishWith('filtered', say('I cannot'))));
  await ask('Refused', traced('trace-0', bash('zero')), httpError(400, { message: 'Bad request.', traceId: 'trace-3' }));
  await ask('Offline', networkError());
  await ask('Endless', traced('trace-4', bash('one')), traced('trace-5', bash('two')));
  await session.rpc.enterPlan({});
  const readText = hostFs.readText.bind(hostFs);
  const reading = vi.spyOn(hostFs, 'readText').mockImplementation(readText);
  await ask('Unreadable', () => {
    reading.mockRejectedValueOnce(new Error('The disk did not answer.'));
    return traced('trace-6', bash('three'));
  });
  for (const [by, reason] of [['the user'], ['the program', new Error('The session is closing.')]] as const) {
    const before = client.events('assistant.delta').length;
    const { ended } = await send(`Stopped by ${by}`, held(by, traced('trace-7', reply(say('One'), say('two'))), 1));
    await untilShown(client, 'assistant.delta', before + 1);
    loop().cancel(undefined, reason);
    await ended;
  }
  await ask('No call after all', traced('trace-8', finishWith('tool_calls', say('Let me look.'))));

  const settings = { agent_id: 'main', model: 'mock-model', provider_type: 'kimi', protocol: 'openai', thinking_effort: 'off' };
  const mode = (turn: number) => (turn < 6 ? 'agent' : 'plan');
  const endings = [
    { reason: 'completed', request_id: 'trace-1' },
    { reason: 'completed' },
    { reason: 'failed', error_type: 'provider.filtered', request_id: 'trace-2', interrupt_reason: 'filtered' },
    { reason: 'failed', error_type: 'provider.api_error', request_id: 'trace-3', interrupt_reason: 'error', at_step: 2 },
    { reason: 'failed', error_type: 'provider.connection_error', interrupt_reason: 'error' },
    { reason: 'failed', error_type: 'loop.max_steps_exceeded', request_id: 'trace-5', interrupt_reason: 'max_steps', at_step: 2 },
    { reason: 'failed', error_type: 'internal', request_id: 'trace-6', interrupt_reason: 'error' },
    { reason: 'cancelled', interrupt_reason: 'user_cancelled' },
    { reason: 'cancelled', interrupt_reason: 'aborted' },
    { reason: 'completed', request_id: 'trace-8' },
  ];
  const turns = endings.map((ending, turn) => ({ ...settings, turn_id: turn, mode: mode(turn), enabled_plugins: 'acme,zeta', duration_ms: expect.any(Number), ...ending }));
  const started = [...Object.keys(settings), 'turn_id', 'mode', 'enabled_plugins'];
  expect(tracked('turn_started', ...started)).toEqual(turns.map((turn) => pick(turn, started)));
  const ended = [...started, 'reason', 'duration_ms', 'error_type', 'request_id'];
  expect(tracked('turn_ended', ...ended)).toEqual(turns.map((turn) => pick(turn, ended)));
  const interrupted = [...Object.keys(settings), 'turn_id', 'mode', 'at_step', 'interrupt_reason', 'request_id'];
  expect(tracked('turn_interrupted', ...interrupted)).toEqual(turns.filter(({ interrupt_reason }) => interrupt_reason !== undefined).map((turn) => pick({ at_step: 1, ...turn }, interrupted)));

  expect(tracked('tool_call', 'turn_id', 'request_id')).toEqual([{ turn_id: 3, request_id: 'trace-0' }, { turn_id: 5, request_id: 'trace-4' }, { turn_id: 5, request_id: 'trace-5' }]);

  // Clients and the saved session are told the same.
  const outcome = ['turnId', 'reason', 'durationMs', 'error', 'requestId', 'modelSteps', 'replyModel'];
  const told = client.events('turn.ended');
  expect(told.map(({ turnId, reason, interruptReason, error, requestId }) => ({ turnId, reason, interruptReason, code: (error as Facts | undefined)?.['code'], requestId })))
    .toEqual(endings.map((ending, turnId) => ({ turnId, reason: ending.reason, interruptReason: ending.interrupt_reason, code: ending.error_type, requestId: ending.request_id })));
  const saved = (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.ended');
  expect(saved.map((record) => pick(record, outcome))).toEqual(told.map((event) => pick(event, outcome)));
  const step = { role: 'step', model: 'mock-model', provider: 'openai', isKfc: false };
  expect(told[0]!['durationMs']).toBeGreaterThanOrEqual(30);
  expect(told[0]).toMatchObject({ modelSteps: [{ ...step, step: 1, requestId: 'trace-1' }], replyModel: { provider: 'openai', model: 'mock-model' } });
  expect(told[5]).toMatchObject({ modelSteps: [{ ...step, step: 1, requestId: 'trace-4' }, { ...step, step: 2, requestId: 'trace-5' }] });
  expect(told[6]).toMatchObject({ error: { message: 'The disk did not answer.' } });
  expect(told[8]!['modelSteps']).toEqual([{ ...step, step: 1 }]);
  expect(tracked('turn_ended', 'duration_ms').map((facts) => facts['duration_ms'])).toEqual(told.map(({ durationMs }) => durationMs));
  const errors = session.allEvents.filter(({ event }) => event === 'error').map(({ args }) => (args as Facts)['code']);
  expect(errors).toEqual(endings.flatMap(({ error_type }) => error_type ?? []));
  expect(client.events('turn.step.completed').map((event) => pick(event, ['turnId', 'finishReason', 'providerFinishReason', 'rawFinishReason']))).toEqual([
    { turnId: 0, finishReason: 'completed', providerFinishReason: 'completed', rawFinishReason: 'stop' },
    { turnId: 1, finishReason: 'truncated', providerFinishReason: 'truncated', rawFinishReason: 'length' },
    { turnId: 2, finishReason: 'filtered', providerFinishReason: 'filtered', rawFinishReason: 'content_filter' },
    ...[3, 5, 5].map((turnId) => ({ turnId, finishReason: 'tool_calls', providerFinishReason: 'tool_calls', rawFinishReason: 'tool_calls' })),
    { turnId: 9, finishReason: 'tool_calls', providerFinishReason: 'tool_calls', rawFinishReason: 'tool_calls' },
  ]);
  expect(client.events('turn.step.interrupted').map((event) => pick(event, ['turnId', 'step', 'reason', 'message']))).toEqual([
    { turnId: 3, step: 2, reason: 'error', message: 'Bad request.' },
    { turnId: 4, step: 1, reason: 'error', message: 'fetch failed' },
    { turnId: 6, step: 1, reason: 'error', message: 'The disk did not answer.' },
    { turnId: 7, step: 1, reason: 'aborted', message: undefined },
    { turnId: 8, step: 1, reason: 'aborted', message: 'The session is closing.' },
  ]);
});

it('clears the turn requestId and replyModel when the final step is blocked at step.starting', async () => {
  await open(execEnvServices({ processRunner: createCommandRunner('ok') }));
  const client = new Client();
  const registration = loop().addLoopHook({
    point: 'step.starting',
    hook: (event) => (event.step === 2 ? { blocked: { reason: 'blocked', message: 'stop before step 2' } } : undefined),
  });
  try {
    await ask('Blocked on second step', traced('req-step-1', bash('one')));
  } finally {
    registration.dispose();
  }
  const ended = client.events('turn.ended');
  expect(ended).toHaveLength(1);
  expect(ended[0]).toMatchObject({ reason: 'failed', requestId: undefined, replyModel: undefined });
  const saved = (await session.persistedWireRecords()).filter(({ type }) => type === 'turn.ended');
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ reason: 'failed' });
  expect(saved[0]).not.toHaveProperty('requestId');
  expect(saved[0]).not.toHaveProperty('replyModel');
});

it('a turn is reported with the model, mode and thinking it started with, and what happens between turns belongs to none', async () => {
  await open({
    initialConfig: {
      providers: { other: { type: 'anthropic', apiKey: 'test-key', baseUrl: 'https://api.example.test' } },
      models: { 'other-model': { provider: 'other', model: 'other-model', maxContextSize: 1_000_000 } },
    },
  });
  await session.rpc.setModel({ model: MOCK_PROVIDER.model });
  session.configure({ modelCapabilities: { image_in: false, video_in: false, thinking: true, tool_use: true, maxContextSize: 1_000_000 } });
  const client = new Client();
  await session.rpc.setThinking({ level: 'on' });
  const { ended } = await send('Think', held('thinking', traced('trace-1', say('Done.'))));
  await model().hold('thinking').reached();
  await session.rpc.setThinking({ level: 'off' });
  await session.rpc.enterPlan({});
  await session.rpc.setModel({ model: 'other-model' });
  model().hold('thinking').release();
  await ended;
  await session.rpc.setModel({ model: MOCK_PROVIDER.model });
  await session.rpc.setThinking({ level: 'on' });
  model().lane('compaction').script(traced('trace-2', say('Summary.')));
  await session.rpc.beginCompaction({});
  await session.once('compaction.completed');
  await session.rpc.setThinking({ level: 'off' });
  model().expectCacheBreak('the user turned thinking off', { at: 'header' });
  const again = await send('Again', held('again', reply(say('Done'), say(' again.')), 1));
  await untilShown(client, 'assistant.delta', 2);
  await session.rpc.setModel({ model: 'other-model' });
  await session.rpc.cancel({});
  await again.ended;
  await session.rpc.setModel({ model: MOCK_PROVIDER.model });

  const provider = { provider_type: 'kimi', protocol: 'openai' };
  for (const event of ['turn_started', 'turn_ended']) expect(tracked(event, 'provider_type', 'protocol')).toEqual([provider, provider]);
  expect(tracked('turn_interrupted', 'provider_type', 'protocol')).toEqual([provider]);
  const fields = ['turn_id', 'request_id', 'thinking_effort'];
  expect(tracked('turn_started', 'mode', ...fields)).toEqual([{ turn_id: 0, mode: 'agent', thinking_effort: 'on' }, { turn_id: 1, mode: 'plan', thinking_effort: 'off' }]);
  expect(tracked('turn_ended', 'mode', ...fields)).toEqual([{ turn_id: 0, mode: 'agent', request_id: 'trace-1', thinking_effort: 'on' }, { turn_id: 1, mode: 'plan', thinking_effort: 'off' }]);
  expect(tracked('thinking_toggle', 'effort', ...fields)).toEqual([{ effort: 'on' }, { effort: 'off', turn_id: 0, thinking_effort: 'on' }, { effort: 'on' }, { effort: 'off' }]);
  expect(client.events('turn.ended').map(({ requestId }) => requestId)).toEqual(['trace-1', undefined]);
});

it.each([
  ['with a person at the keyboard', undefined, 'interactive'],
  ['that runs on its own', true, 'non_interactive'],
])('the model service is told who asks and why in a session %s, also for subagents', async (_, nonInteractive, sessionMode) => {
  await open(appService(IBootstrapService, stubBootstrap(home, process.env, { nonInteractive })));
  await session.rpc.setModel({ model: MOCK_PROVIDER.model });
  const client = new Client();
  model().lane('subagent').script(say('Found it.'));
  await ask('Delegate', traced('trace-1', subagent({ description: 'Look around', prompt: 'Look around.' })), say('Done.'));
  const main = { agentRole: 'main', turnTrigger: 'user', userInputId: 'Delegate', sessionMode };
  expect(model().requests().map(({ metadata }) => metadata)).toEqual([
    { ...main, stepReason: 'turn_start' },
    { agentRole: 'subagent', turnTrigger: 'subagent_task', stepReason: 'turn_start', userInputId: 'Delegate', parentRequestId: 'trace-1', sessionMode },
    { ...main, stepReason: 'tool_results' },
  ]);
  expect(client.events('assistant.delta').map(({ delta }) => delta)).toEqual(['Done.']);
});

it('the model service is told whether a request starts a turn, brings results or shortens the conversation', async () => {
  const skills = new InMemorySkillCatalog();
  skills.register(stubSkill('review'));
  await open(execEnvServices({ processRunner: createCommandRunner('the command ran') }), skillServices(skills));
  await session.rpc.setModel({ model: MOCK_PROVIDER.model });
  const play = async (text: string, ...steps: Step[]) => {
    await send(text, ...steps);
    await loop().settled();
  };
  const stop = async () => {
    await session.rpc.cancel({});
    await loop().settled();
  };
  await play('Sent again', networkError(), bash('one'), httpError(500, { message: 'Try again.' }), say('Done.'));
  await send('Interrupted', held('first answer', say('Never read.')), say('Something else.'));
  await model().hold('first answer').reached();
  await session.rpc.steer({ input: [{ type: 'text', text: 'Do something else.' }] });
  await loop().settled();
  await send('Stopped', bash('two'), held('second answer', say('Never read.')));
  await model().hold('second answer').reached();
  await stop();
  await play('Refused', bash('three'), httpError(400, { message: 'Bad request.' }));
  await play('Answered', say('Yes.'));
  model().lane('compaction').script(say('A shorter story.'), say('Summary.'));
  await play('Too long', httpError(400, { message: 'This model\'s maximum context length is 128000 tokens.' }), say('It fits now.'));
  model().script(say('Reviewed.'));
  await session.rpc.activateSkill({ name: 'review' });
  await loop().settled();
  const compacted = session.once('compaction.completed');
  await session.rpc.beginCompaction({});
  await compacted;
  await send('Cut off', bash('four'), held('third answer', say('Never read.')));
  await model().hold('third answer').reached();
  const reopened = await session.resumeFromWire();
  await stop();
  await session.dispose();
  session = reopened;
  model().script(say('Where were we?'));
  loop().continueTurn();
  await loop().settled();

  const [start, results] = ['turn_start', 'tool_results'];
  const [steered, skill] = [5, 14].map((request) => model().requests()[request]!.metadata?.userInputId);
  expect(model().requests().map(({ metadata }) => [metadata?.turnTrigger, metadata?.userInputId, metadata?.stepReason])).toEqual([
    ...[start, start, results, results].map((reason) => ['user', 'Sent again', reason]),
    ['user', 'Interrupted', start], ['user', steered, start],
    ['user', 'Stopped', start], ['user', 'Stopped', results],
    ['user', 'Refused', start], ['user', 'Refused', results],
    ['user', 'Answered', start],
    ['user', 'Too long', start], ['user', 'Too long', 'compact'], ['user', 'Too long', start],
    ['skill', skill, start], ['user', skill, 'compact'],
    ['user', 'Cut off', start], ['user', 'Cut off', results], ['user', 'Cut off', start],
  ]);
});

it('clients learn which message each turn answers and what the user wrote', async () => {
  const command = heldCommands();
  const answers = [[{ action: 'allow' as const, message: 'from the hook' }], [], [], [], [{ action: 'block' as const, reason: 'Not now.' }]];
  await open(command.services, externalHookServices({
    trigger: async (event) => (event === 'UserPromptSubmit' ? answers.shift() : undefined) ?? [],
    triggerBlock: async () => undefined,
    fireAndForgetTrigger: async () => [],
  }));
  const client = new Client();
  const text = (value: string) => ({ type: 'text' as const, text: value });
  const image = { type: 'image_url' as const, imageUrl: { url: `data:image/png;base64,${PIXEL}` } };
  const prompt = (promptId: string, ...more: typeof image[]) => session.rpc.prompt({ input: [text(promptId), ...more], promptId });
  // Two messages wait and a background command ends while the model answers: the model reads all three at once.
  model().script(bash({ command: 'make', run_in_background: true, description: 'Build' }), held('answer', say('Building.')), say('It is built.'), say('Anything else?'));
  await prompt('first', image);
  await model().hold('answer').reached();
  await prompt('second');
  await prompt('third');
  command.finish();
  await expect.poll(() => loop().snapshot().notificationCount, { timeout: TIMEOUTS.wait, interval: 5 }).toBe(1);
  model().hold('answer').release();
  await loop().settled();
  loop().continueTurn();
  await loop().settled();
  expect(model().requests()).toHaveLength(4);
  model().script(held('cut short', say('Never read.')), held('instead', say('Never read either.')));
  await prompt('cut short');
  await model().hold('cut short').reached();
  // The user does not want to wait for the end of the answer.
  await session.rpc.steer({ input: [text('instead')] });
  await model().hold('instead').reached();
  await session.rpc.cancel({});
  await loop().settled();
  // Nothing of the stopped turn is told again about the next one.
  await prompt('refused');
  await loop().settled();

  const hook = { type: 'text', text: '<hook_result hook_event="UserPromptSubmit">\nfrom the hook\n</hook_result>', meta: { contentType: 'text/xml', source: 'user prompt submit hook' } };
  const user = { kind: 'user' };
  const task = expect.objectContaining({ kind: 'task', status: 'completed' });
  const taskId = expect.stringMatching(/^task:bash-.*:completed$/);
  const notice = expect.stringContaining('Build completed.');
  const fields: Partial<Record<Kind, readonly string[]>> = {
    'turn.prompt': ['trigger', 'promptId', 'origin', 'input'],
    'turn.started': ['promptId', 'origin', 'prompt'],
    'turn.step.started': ['step'],
    'turn.step.interrupted': ['step', 'reason'],
    'turn.ended': ['reason', 'stopReason'],
  };
  const [cutShort] = client.events('turn.step.interrupted');
  expect(cutShort).toMatchObject({ stepId: client.events('turn.step.started').find(({ turnId }) => turnId === cutShort?.['turnId'])?.['stepId'] });
  expect(client.events('turn.prompt', 'turn.started', 'turn.step.started', 'turn.step.interrupted', 'turn.ended').map((event) => [event['turnId'], event['type'], ...fields[event['type'] as Kind]!.map((field) => event[field])])).toEqual([
    [0, 'turn.prompt', 'normal', 'first', user, [hook, text('first'), image]],
    [0, 'turn.started', 'first', user, 'first'],
    [0, 'turn.step.started', 1],
    [0, 'turn.step.started', 2],
    [0, 'turn.ended', 'completed', undefined],
    [1, 'turn.prompt', 'normal', 'second', user, [text('second')]],
    [1, 'turn.started', 'second', user, 'second'],
    [1, 'turn.ended', 'completed', 'prompt_only'],
    [2, 'turn.prompt', 'normal', 'third', user, [text('third')]],
    [2, 'turn.started', 'third', user, 'third'],
    [2, 'turn.ended', 'completed', 'prompt_only'],
    [3, 'turn.prompt', 'notify', taskId, task, [expect.objectContaining({ text: notice })]],
    [3, 'turn.started', taskId, task, notice],
    [3, 'turn.step.started', 1],
    [3, 'turn.ended', 'completed', undefined],
    [4, 'turn.prompt', 'continue', undefined, user, []],
    [4, 'turn.started', undefined, user, undefined],
    [4, 'turn.step.started', 1],
    [4, 'turn.ended', 'completed', undefined],
    [5, 'turn.prompt', 'normal', 'cut short', user, [text('cut short')]],
    [5, 'turn.started', 'cut short', user, 'cut short'],
    [5, 'turn.step.started', 1],
    [5, 'turn.step.interrupted', 1, 'steered'],
    [5, 'turn.ended', 'completed', undefined],
    [6, 'turn.prompt', 'notify', expect.any(String), user, [text('instead')]],
    [6, 'turn.started', expect.any(String), user, 'instead'],
    [6, 'turn.step.started', 1],
    [6, 'turn.step.interrupted', 1, 'aborted'],
    [6, 'turn.ended', 'cancelled', undefined],
    [7, 'turn.started', 'refused', user, undefined],
    [7, 'turn.ended', 'blocked', undefined],
  ]);
  expect(client.shown.at(-1)).toMatchObject({ error: { code: 'prompt.blocked', message: expect.stringContaining('Not now.') }, interruptReason: 'blocked' });
});

it('a request that fails is shown as another try of the same step, also to clients that join while it goes on', async () => {
  const command = heldCommands();
  await open(command.services);
  const client = new Client();
  model().script(
    httpError(429, { message: 'Slow down.' }),
    streamError(reply(think('Hm.'), say('A first try')), { status: 429, message: 'Slow down again.' }),
    withUsage({ input: 120, output: 34, cacheRead: 56 }, reply(say('The answer.'), bash('build'), bash('test'))),
    held('last', reply(think('So.'), say('All'), say(' done.')), 1),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  /** The pause before the next try is over at once. */
  const nextTry = async (tries: number) => {
    for (let round = 0; round < 50 && model().requests().length < tries; round += 1) await vi.advanceTimersByTimeAsync(2_000);
  };
  await send('Work');
  await untilShown(client, 'turn.step.retrying', 1);
  await nextTry(2);
  await untilShown(client, 'turn.step.retrying', 2);
  const whileWaiting = new Client();
  await nextTry(3);
  vi.useRealTimers();
  await command.started;
  const whileWorking = new Client();
  command.finish();
  await untilShown(client, 'thinking.delta', 2);
  const whileAnswering = new Client();
  model().hold('last').release();
  await loop().settled();

  const said = (delta: string, block: number) => ({ type: 'assistant.delta', turnId: 0, delta, block });
  const thought = (delta: string) => ({ type: 'thinking.delta', turnId: 0, delta, block: 0 });
  const stepId = client.events('turn.step.started')[0]!['stepId'];
  const nextStepId = client.events('turn.step.started').at(-1)!['stepId'];
  const start = { type: 'turn.step.started', turnId: 0, step: 1, stepId };
  const reset = { type: 'turn.step.stream_reset', turnId: 0, step: 1, stepId };
  const retry = { type: 'turn.step.retrying', turnId: 0, step: 1, stepId, maxAttempts: 10, delayMs: expect.any(Number) };
  const numbers = Object.fromEntries(['FirstTokenLatency', 'StreamDuration', 'RequestBuild', 'ServerFirstToken', 'ServerDecode', 'ClientConsume', 'ClientBlocked'].map((name) => [`llm${name}Ms`, expect.any(Number)]));
  const answer = [
    said('The answer.', 0),
    ...['build', 'test'].flatMap((command, call) => [
      { type: 'tool.call.delta', turnId: 0, toolCallId: `call_2_${call}`, name: 'Bash', argumentsPart: '' },
      { type: 'tool.call.delta', turnId: 0, toolCallId: `call_2_${call}`, argumentsPart: `{"command":"${command}"}` },
    ]),
  ];
  const worked = {
    ...{ type: 'turn.step.completed', turnId: 0, step: 1, stepId, finishReason: 'tool_calls', providerFinishReason: 'tool_calls', rawFinishReason: 'tool_calls' },
    ...{ usage: { inputOther: 120, output: 34, inputCacheRead: 56, inputCacheCreation: 0 }, ...numbers },
  };
  const nextStart = { type: 'turn.step.started', turnId: 0, step: 2, stepId: nextStepId };
  const rest = [
    said('All', 1),
    said(' done.', 1),
    { type: 'turn.step.completed', turnId: 0, step: 2, stepId: nextStepId, finishReason: 'completed', providerFinishReason: 'completed', rawFinishReason: 'stop', ...numbers },
    { type: 'turn.ended', turnId: 0, reason: 'completed' },
  ];
  expect(nextStepId).not.toBe(stepId);
  expect(client.shown).toMatchObject([
    { type: 'turn.prompt', turnId: 0, promptId: 'Work' },
    { type: 'turn.started', turnId: 0, promptId: 'Work' },
    start,
    reset,
    { ...retry, failedAttempt: 1, nextAttempt: 2, statusCode: 429, errorName: 'rate_limit', errorMessage: 'Slow down.' },
    start,
    thought('Hm.'),
    said('A first try', 1),
    reset,
    { ...retry, failedAttempt: 2, nextAttempt: 3, errorName: 'status', errorMessage: 'Slow down again.' },
    start,
    ...answer,
    worked,
    nextStart,
    thought('So.'),
    ...rest,
  ]);
  expect(whileWaiting.shown).toMatchObject([start, ...answer, worked, nextStart, thought('So.'), ...rest]);
  expect(whileWorking.shown).toMatchObject([worked, nextStart, thought('So.'), ...rest]);
  expect(whileAnswering.shown).toMatchObject(rest);
  for (const { delayMs } of client.events('turn.step.retrying')) expect(delayMs).toBeGreaterThan(0);
  // The saved session holds the same times.
  const steps = (await session.persistedWireRecords()).flatMap(({ event }) => ((event as Facts | undefined)?.['type'] === 'step.end' ? [event as Facts] : []));
  const times = Object.keys(numbers);
  expect(client.events('turn.step.completed').map((event) => pick(event, times))).toEqual(steps.map((event) => pick(event, times)));
});

it('a step that cannot start because the conversation could not be compacted is shown as interrupted', async () => {
  await open(execEnvServices({ processRunner: createCommandRunner('a.ts') }));
  const client = new Client();
  model().lane('compaction').script(httpError(400, { message: 'No summary today.' }));
  await ask('Look', withUsage({ input: 990_000 }, bash('ls')));
  expect(client.events('turn.step.started', 'turn.step.completed', 'turn.step.interrupted', 'turn.ended')).toMatchObject([
    { type: 'turn.step.started', step: 1 },
    { type: 'turn.step.completed', step: 1 },
    { type: 'turn.step.started', step: 2 },
    { type: 'turn.step.interrupted', turnId: 0, step: 2, reason: 'error', message: expect.stringContaining('No summary today.') },
    { type: 'turn.ended', turnId: 0, reason: 'failed', interruptReason: 'error', error: { code: 'compaction.failed' } },
  ]);
});

it('a summary of thoughts that the client has already shown is not shown as well', async () => {
  await open();
  const client = new Client();
  await ask('Why?', reply(think('Rain falls on both.'), thinkSigned('In short: rain.', 'signature-1'), say('Because of the rain.')));
  expect(client.events('thinking.delta').map(({ delta }) => delta).join('')).toBe('Rain falls on both.');
  expect(client.events('assistant.delta')).toMatchObject([{ delta: 'Because of the rain.' }]);
});
