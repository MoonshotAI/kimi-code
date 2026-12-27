import { call, held, reply, say, type ReplyStep } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import {
  createCommandRunner,
  execEnvServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const model = useTestkitModel();
let agent: TestAgentContext | undefined;
let telemetry: TelemetryRecord[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await agent?.dispose();
  agent = undefined;
  telemetry = [];
});

interface SessionOptions {
  readonly command?: { readonly stdout: string; readonly exitCode?: number };
  readonly maxStepsPerTurn?: number;
  readonly inputs?: readonly TestAgentInput[];
}

async function openSession({ command = { stdout: 'found' }, maxStepsPerTurn, inputs = [] }: SessionOptions = {}): Promise<TestAgentContext> {
  agent = await openTestAgent(
    telemetryServices(recordingTelemetry(telemetry)),
    permissionModeServices('yolo'),
    execEnvServices({ processRunner: createCommandRunner(command.stdout, command.exitCode) }),
    ...inputs,
    { model: model(), initialConfig: { providers: {}, loopControl: { maxStepsPerTurn } } },
  );
  return agent;
}

async function openSessionWithClientTool(): Promise<TestAgentContext> {
  const session = await openSession();
  session.configure({ modelCapabilities: { image_in: true, video_in: false, tool_use: true, thinking: false, maxContextSize: 1_000_000 } });
  await session.rpc.registerTool({
    name: 'Lookup',
    description: 'Looks something up in the client.',
    parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  });
  return session;
}

const lookup = (id: string): ReplyStep => call('Lookup', { q: 'a' }, { id, invalid: true });
const run = (command: string, id?: string): ReplyStep => call('Bash', { command }, { id });
const repeat = (times: number, step: (index: number) => ReplyStep = () => run('look a')): ReplyStep[] =>
  Array.from({ length: times }, (_, index) => step(index));

async function submit(session: TestAgentContext, steps: readonly ReplyStep[]): Promise<void> {
  model().script(...steps);
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
}

async function endOfTurn(session: TestAgentContext): Promise<unknown> {
  const events = (await session.untilTurnEnd()) as unknown as ReadonlyArray<{ readonly event: string; readonly args: unknown }>;
  return events.findLast(({ event }) => event === 'turn.ended')?.args;
}

async function ask(session: TestAgentContext, steps: readonly ReplyStep[]): Promise<unknown> {
  await submit(session, steps);
  return endOfTurn(session);
}

function resultsSeenByModel(): string[] {
  return [...model().requests('main').at(-1)!.texts('tool')];
}

const REMINDER = /\n\n<system-reminder>\n([^<]*)\n<\/system-reminder>$/;

function reminderIn(text: string): string {
  const reminder = REMINDER.exec(text)?.[1];
  if (reminder === undefined) return text.includes('system-reminder') ? `misplaced: ${text}` : 'none';
  if (reminder.includes('write one sentence stating what new information you expect')) return 'say what is new';
  const count = /issued (\d+) times in a row\. Choose exactly one of the following/.exec(reminder)?.[1];
  if (count !== undefined && reminder.includes('Falsification check')) return `choose one, repeated ${count}`;
  if (reminder.startsWith('Write your final response now, without any further tool calls.')) return 'write final response';
  return `unknown: ${reminder}`;
}

function tracked(event: string, ...fields: readonly string[]): unknown[] {
  return telemetry
    .filter((record) => record.event === event)
    .map(({ properties = {} }) =>
      fields.length === 1 ? properties[fields[0]!] : Object.fromEntries(fields.map((field) => [field, properties[field]])),
    );
}

const LADDER = [
  'none',
  'none',
  'say what is new',
  'say what is new',
  'choose one, repeated 5',
  'choose one, repeated 6',
  'choose one, repeated 7',
  'write final response',
  'write final response',
  'write final response',
  'write final response',
];
const ACTIONS = ['none', 'r1', 'r1', 'r2', 'r2', 'r2', 'r3', 'r3', 'r3', 'r3', 'r3'];

describe('a model that repeats the same tool call', () => {
  it('gets stronger reminders, then one last request for a final response', async () => {
    const session = await openSession();

    const ended = await ask(session, [...repeat(12), say('Here is what I know.')]);

    expect(ended).toMatchObject({ reason: 'completed' });
    expect(ended).not.toHaveProperty('stopReason');
    const results = resultsSeenByModel();
    expect(results.map(reminderIn)).toEqual([...LADDER, 'none']);
    expect(results.every((result) => result.includes('found'))).toBe(true);
    const closing = model().requests('main').at(-1)!.view.messages.at(-1)!;
    expect(closing.role).toBe('user');
    expect(closing.text).toContain('Write your final response now, without any further tool calls.');
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(tracked('tool_call_repeat', 'action')).toEqual(ACTIONS);
    expect(tracked('tool_call_repeat', 'tool_name')).toEqual(Array(11).fill('Bash'));
  });

  it('is stopped at the 13th call, and can work normally in the next turn', async () => {
    const session = await openSession();

    const ended = await ask(session, repeat(13));

    expect(ended).toMatchObject({ reason: 'completed', stopReason: 'repeat_breaker' });
    expect(model().requests('main')).toHaveLength(13);
    expect(tracked('tool_call_repeat', 'action')).toEqual([...ACTIONS, 'stop']);

    telemetry.length = 0;
    const next = await ask(session, [run('look a'), say('Done.')]);

    expect(next).not.toHaveProperty('stopReason');
    expect(resultsSeenByModel().map(reminderIn)).toEqual([...LADDER, 'none', 'write final response', 'none']);
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([]);
    expect(tracked('tool_call_dedup_detected', 'tool_name')).toEqual([]);
    expect(tracked('tool_call_turn_repeat', 'tool_name')).toEqual([]);
  });

  it('is left alone when KIMI_CODE_REPEAT_BREAKER is 0', async () => {
    vi.stubEnv('KIMI_CODE_REPEAT_BREAKER', '0');
    const session = await openSession();

    const ended = await ask(session, [...repeat(14), say('Done.')]);

    expect(ended).not.toHaveProperty('stopReason');
    expect(resultsSeenByModel().map(reminderIn)).toEqual(Array(14).fill('none'));
    expect(JSON.stringify(model().requests('main').at(-1)!.view.messages)).not.toContain('Write your final response now');
  });

  it('starts over after a different call', async () => {
    const session = await openSession();

    await ask(session, [run('look a'), run('look a'), run('look b'), run('look b'), run('look a'), say('Done.')]);

    expect(resultsSeenByModel().map(reminderIn)).toEqual(Array(5).fill('none'));
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([2, 2]);
  });

  it('is judged by tool and arguments, whatever their order', async () => {
    const session = await openSession();

    await ask(session, [call('TaskList', {}), call('CronList', {}), call('TaskList', {}), say('Done.')]);
    expect(tracked('tool_call_repeat', 'tool_name')).toEqual([]);

    await ask(session, [call('Bash', { command: 'look a', timeout: 60 }), call('Bash', { timeout: 60, command: 'look a' }), say('Done.')]);
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([2]);
  });

  it('runs identical calls from one message separately', async () => {
    const session = await openSessionWithClientTool();

    await submit(session, [reply(lookup('first'), lookup('second')), say('Done.')]);
    await session.untilToolCall({ output: 'one' });
    await session.untilToolCall({ output: 'two' });
    await endOfTurn(session);

    expect(resultsSeenByModel()).toEqual(['one', 'two']);
    expect(tracked('tool_call_turn_repeat', 'tool_call_id')).toEqual([]);
  });
});

describe('a user who repeats the same command', () => {
  it.each([
    ['prints something', { stdout: 'found' }],
    ['fails without a word', { stdout: '', exitCode: 1 }],
  ])('is not taken for a model going in circles when the command %s', async (_, command) => {
    const session = await openSession({ command });
    const type = () => session.rpc.runShellCommand({ command: 'look a' });

    const first = await type();
    for (let time = 2; time <= 13; time += 1) expect(await type()).toEqual(first);
    const ended = await ask(session, [run('look a'), say('Done.')]);

    expect(ended).not.toHaveProperty('stopReason');
    const read = model().requests('main').at(-1)!.view.messages.filter(({ role }) => role !== 'system').map(({ text }) => text);
    expect(read.filter((text) => text.includes('<bash-stdout>'))).toHaveLength(13);
    expect(read.join('\n')).not.toMatch(/repeated several times|times in a row|Write your final response now/);
    for (const event of ['tool_call_repeat', 'tool_call_turn_repeat', 'tool_call_dedup_detected']) expect(tracked(event, 'tool_name')).toEqual([]);
  });

  // The app runs a user's command with a two-minute timeout, so only a model call with that timeout is the very same call.
  it.each(['look a', 'look b'])('neither adds to nor resets the count of a model at work by running %s', async (command) => {
    const session = await openSession();
    const again = call('Bash', { command: 'look a', timeout: 120 });

    await submit(session, [again, again, held('third', again, 1), again, again, say('Done.')]);
    await model().hold('third').reached();
    await session.rpc.runShellCommand({ command });
    model().hold('third').release();
    await endOfTurn(session);

    expect(resultsSeenByModel().map(reminderIn)).toEqual(LADDER.slice(0, 5));
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([2, 3, 4, 5]);
  });
});

describe('the reminder keeps the tool result intact', () => {
  async function thirdResult(result: Parameters<TestAgentContext['untilToolCall']>[0]) {
    const session = await openSessionWithClientTool();
    await submit(session, [...repeat(3, (index) => lookup(`c${index}`)), say('Done.')]);
    for (let index = 0; index < 3; index += 1) await session.untilToolCall(result);
    await endOfTurn(session);
    return model().requests('main').at(-1)!.view.messages.findLast(({ role }) => role === 'tool')!;
  }

  it('for text parts', async () => {
    const { text } = await thirdResult({ output: [{ type: 'text', text: 'hello' }] });
    expect(text).toMatch(/^hello\n\n<system-reminder>/);
    expect(reminderIn(text)).toBe('say what is new');
  });

  it('for an image', async () => {
    const { parts } = await thirdResult({ output: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } }] });
    expect(parts.some(({ type }) => type === 'image')).toBe(true);
    expect(parts.at(-1)).toMatchObject({ type: 'text', text: expect.stringMatching(REMINDER) });
  });

  it('for an image with a caption', async () => {
    const { parts } = await thirdResult({
      output: [
        { type: 'image_url', imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        { type: 'text', text: 'caption' },
      ],
    });
    expect(parts.some(({ type }) => type === 'image')).toBe(true);
    expect(parts.at(-1)).toMatchObject({ type: 'text', text: expect.stringMatching(/^caption\n\n<system-reminder>/) });
  });

  it('for an error', async () => {
    const { text } = await thirdResult({ output: 'boom', isError: true });
    expect(text).toMatch(/^<system>ERROR: Tool execution failed\.<\/system>\nboom\n\n<system-reminder>/);
    expect(tracked('tool_call', 'outcome')).toEqual(['error', 'error', 'error']);
  });

  it('for output too long to show in full', async () => {
    const session = await openSession({ command: { stdout: `${'x'.repeat(99)}\n`.repeat(100_001), exitCode: 1 } });
    await ask(session, [...repeat(3), say('Done.')]);
    const last = resultsSeenByModel().at(-1)!;
    expect(last).toContain('the full output was saved to a file');
    expect(last).toContain('Command failed with exit code: 1.');
    expect(reminderIn(last)).toBe('say what is new');
  });
});

describe('calls that never run', () => {
  const invalid = (index: number): ReplyStep => call('Bash', { timeout: 60 }, { id: `bad-${index}`, invalid: true });
  const malformed = (rawArguments: string): ReplyStep => call('Bash', {}, { rawArguments, invalid: true });
  const denied = { inputs: [permissionRulesServices([{ decision: 'deny', scope: 'user', pattern: 'Bash' }])] };

  it('count as repeats when the arguments are invalid', async () => {
    const session = await openSession();

    const ended = await ask(session, repeat(13, invalid));

    expect(ended).toMatchObject({ reason: 'completed', stopReason: 'repeat_breaker' });
    expect(tracked('tool_call_repeat', 'action')).toEqual([...ACTIONS, 'stop']);
    await ask(session, [say('Done.')]);
    const results = resultsSeenByModel();
    expect(results.every((result) => result.includes('ERROR') && !result.includes('found'))).toBe(true);
    expect(reminderIn(results.at(-1)!)).toBe('write final response');
  });

  it('count as repeats when the same broken JSON is sent again', async () => {
    const session = await openSession();

    await ask(session, [...repeat(2, () => malformed('{"command":')), say('Done.')]);

    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([2]);
  });

  it('count as repeats when permission is denied', async () => {
    const session = await openSession(denied);

    const ended = await ask(session, repeat(13));

    expect(ended).toMatchObject({ reason: 'completed', stopReason: 'repeat_breaker' });
    expect(model().requests('main')).toHaveLength(13);
    expect(resultsSeenByModel().some((result) => result.includes('found'))).toBe(false);
    expect(tracked('tool_call_repeat', 'action')).toEqual([...ACTIONS, 'stop']);
  });

  it('do not count when every denied call is different', async () => {
    const session = await openSession(denied);

    const ended = await ask(session, [...repeat(13, (index) => run(`look ${index}`)), say('Recovered.')]);

    expect(ended).not.toHaveProperty('stopReason');
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([]);
  });

  it('do not get steps beyond the limit from the last reminder', async () => {
    const session = await openSession({ ...denied, maxStepsPerTurn: 12 });

    const ended = await ask(session, repeat(12));

    expect(ended).toMatchObject({ reason: 'failed' });
    expect(model().requests('main')).toHaveLength(12);
  });
});

describe('repeat telemetry', () => {
  it('links a repeated call to its turn, step and model request', async () => {
    const session = await openSession();
    const traced = (id: string): ReplyStep => ({ ...run('look a', id), headers: { 'x-trace-id': `trace-${id}` } });

    await ask(session, [traced('c1'), traced('c2'), say('Done.')]);

    const turn_id = tracked('tool_call', 'turn_id')[0];
    const repeated = { turn_id, request_id: 'trace-c2', tool_name: 'Bash' };
    expect(tracked('tool_call_dedup_detected', 'turn_id', 'request_id', 'tool_name', 'step_no', 'tool_call_id', 'dup_type', 'args_hash')).toEqual([
      { ...repeated, step_no: 2, tool_call_id: 'c2', dup_type: 'cross_step', args_hash: expect.stringMatching(/^[0-9a-f]{8}$/) },
    ]);
    expect(tracked('tool_call_repeat', 'turn_id', 'request_id', 'tool_name', 'repeat_count')).toEqual([{ ...repeated, repeat_count: 2 }]);
    expect(tracked('tool_call', 'tool_call_id', 'dup_type')).toEqual([
      { tool_call_id: 'c1', dup_type: 'normal' },
      { tool_call_id: 'c2', dup_type: 'cross_step' },
    ]);
  });

  it('counts calls repeated within a turn even when others come between', async () => {
    const session = await openSession();

    await ask(session, [run('a', 'a1'), run('b', 'b1'), run('c', 'c1'), run('a', 'a2'), run('b', 'b2'), run('c', 'c2'), say('Done.')]);

    expect(resultsSeenByModel().map(reminderIn)).toEqual(Array(6).fill('none'));
    expect(tracked('tool_call_turn_repeat', 'tool_call_id', 'step_no', 'turn_repeat_count')).toEqual([
      { tool_call_id: 'a2', step_no: 4, turn_repeat_count: 1 },
      { tool_call_id: 'b2', step_no: 5, turn_repeat_count: 2 },
      { tool_call_id: 'c2', step_no: 6, turn_repeat_count: 3 },
    ]);
    expect(tracked('tool_call_repeat', 'repeat_count')).toEqual([]);
    expect(tracked('tool_call_dedup_detected', 'tool_call_id')).toEqual([]);
  });
});
