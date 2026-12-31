import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import { deferred, nodeShellCommand, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { batch, call, held, say, type ReplyStep, type Step } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HostFileSystem, type IHostProcess } from '#/index';
import { McpConnectionManager } from '#/mcpCore/connection-manager';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { makeHookRunner } from '../../features/externalHooks/runner-stub';
import {
  execEnvServices,
  homeDirServices,
  mcpServices,
  openTestAgent,
  permissionModeServices,
  permissionRulesServices,
  telemetryServices,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

type Hooks = Parameters<typeof makeHookRunner>[0];
type Rules = Parameters<typeof permissionRulesServices>[0];

const model = useTestkitModel();
let session: TestAgentContext;
let telemetry: TelemetryRecord[];
let programs: Programs;

/** The programs that Bash starts. Each runs until the test ends it, except `echo`, which prints its words at once. */
class Programs {
  readonly log: string[] = [];
  private readonly running = new Map<string, (output: string, exitCode: number) => void>();

  readonly spawn = async (_shell: string, args: readonly string[] = []): Promise<IHostProcess> => {
    const command = args.at(-1)!.replace(/^cd .*? && /, '');
    const [stdout, exited] = [new PassThrough(), deferred<number>()];
    let exitCode: number | null = null;
    const end = (how: string, output: string, code: number): void => {
      if (exitCode !== null) return;
      exitCode = code;
      if (how !== '') this.log.push(`${how} ${command}`);
      stdout.end(output);
      exited.resolve(code);
    };
    if (command.startsWith('echo ')) end('', `${command.slice(5)}\n`, 0);
    else this.log.push(`start ${command}`);
    this.running.set(command, (output, code) => end('end', output, code));
    return {
      _serviceBrand: undefined, pid: 42, stdin: new PassThrough(), stdout, stderr: Readable.from([]),
      get exitCode() { return exitCode; },
      wait: () => exited.promise,
      kill: async () => end('kill', '', 143),
      dispose: () => {},
    };
  };

  end(command: string, output = `${command} is done\n`, exitCode = 0): void {
    this.running.get(command)!(output, exitCode);
  }
}

beforeEach(() => {
  telemetry = [];
  programs = new Programs();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await session.dispose();
});

interface Situation {
  readonly mode?: Parameters<typeof permissionModeServices>[0];
  readonly rules?: Rules;
  readonly hooks?: Hooks;
  readonly inputs?: readonly TestAgentInput[];
}

async function open({ mode = 'yolo', rules = [], hooks, inputs = [] }: Situation = {}): Promise<void> {
  session = await openTestAgent(
    telemetryServices(recordingTelemetry(telemetry)),
    permissionModeServices(mode),
    permissionRulesServices(rules),
    execEnvServices({ processRunner: { spawn: programs.spawn } }),
    ...inputs,
    { model: model(), hookEngine: hooks === undefined ? undefined : makeHookRunner(hooks) },
  );
}

const rule = (decision: Rules[number]['decision'], pattern: string): Rules[number] => ({ decision, pattern, scope: 'user' });
/** The model calls Bash. The call is named after its command: `touch one` is `touch_one`. */
const run = (command: string): ReplyStep => call('Bash', { command }, { id: command.replaceAll(/\W+/g, '_') });

/** Sends a message and plays the model's steps. Returns the end of the turn. */
async function send(...steps: Step[]): Promise<{ readonly ended: Promise<unknown> }> {
  model().script(...steps);
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Go on.' }] });
  return { ended };
}

/** From now on, the client answers every call of its own tools with `output`. */
async function clientAnswers(output: Parameters<TestAgentContext['untilToolCall']>[0]['output']): Promise<never> {
  for (;;) await session.untilToolCall({ output, isError: false });
}

/** The user runs a command of their own, which gives every call that could start now the time to start. */
async function userCommand(): Promise<string> {
  return (await session.rpc.runShellCommand({ command: 'echo hello' })).stdout;
}

/** A program that has not started after 200 commands of the user is not going to. */
async function untilStarted(command: string): Promise<void> {
  for (let round = 0; round < 200 && !programs.log.includes(`start ${command}`); round += 1) await userCommand();
  expect(programs.log).toContain(`start ${command}`);
}

interface ToolEvent { readonly toolCallId: string; readonly [field: string]: unknown }
const events = (type: string): ToolEvent[] => session.allEvents.filter(({ event }) => event === type).map(({ args }) => args as ToolEvent).filter(({ toolCallId }) => toolCallId !== 'shell-command');
const ids = (type: string): string[] => events(type).map(({ toolCallId }) => toolCallId);
async function untilResultOf(id: string): Promise<void> {
  while (!ids('tool.result').includes(id)) await session.once('tool.result');
}

/** Fields of the telemetry that counts tool calls, one entry for each call of the model. */
const tracked = (...fields: string[]): unknown[][] => telemetry.filter(({ event, properties }) => event === 'tool_call' && properties?.['tool_call_id'] !== 'shell-command')
  .map(({ properties }) => fields.map((field) => properties?.[field]));
const FAILED = '<system>ERROR: Tool execution failed.</system>\n';
/** What each tool call gave back, in the order the model reads it. */
const results = (): string[] => model().requests('main').at(-1)!.texts('tool').map((text) => text.replace(/^Wall time: [\d.]+ seconds\n/, ''));

it('the calls of one message run in order, except that calls that only read run together', async () => {
  await open();
  await session.rpc.registerTool({ name: 'Notify', description: 'Notifies the user.', parameters: takes({}) });
  void clientAnswers('notified');
  vi.useFakeTimers({ toFake: ['performance', 'Date'] });
  const notify = call('Notify', {}, { id: 'notify', invalid: true });
  const { ended } = await send(batch(run('touch one'), run('cat a'), run('cat b'), run('touch two'), run('cat c'), notify), say('Done.'));
  await untilStarted('touch one');
  expect(await userCommand()).toBe('hello\n');
  expect(programs.log).toEqual(['start touch one']);

  vi.advanceTimersByTime(60_000);
  programs.end('touch one');
  await untilResultOf('touch_one');
  await untilStarted('cat a');
  await userCommand();
  expect(programs.log.splice(0)).toEqual(['start touch one', 'end touch one', 'start cat a', 'start cat b']);

  programs.end('cat b');
  await untilResultOf('cat_b');
  await userCommand();
  programs.end('cat a');
  await untilStarted('touch two');
  await userCommand();
  expect(programs.log.splice(0)).toEqual(['end cat b', 'end cat a', 'start touch two']);

  vi.advanceTimersByTime(2_000);
  programs.end('touch two');
  await untilStarted('cat c');
  await untilResultOf('touch_two');
  programs.end('cat c');
  await ended;
  vi.useRealTimers();
  expect(ids('tool.call.started')).toEqual(['touch_one', 'cat_a', 'cat_b', 'touch_two', 'cat_c', 'notify']);
  expect(ids('tool.result').slice(0, 4)).toEqual(['touch_one', 'cat_b', 'cat_a', 'touch_two']);
  expect(model().requests('main').at(-1)!.texts('tool')).toEqual([
    'Wall time: 60.000 seconds\ntouch one is done\n',
    'Wall time: 0.000 seconds\ncat a is done\n',
    'Wall time: 0.000 seconds\ncat b is done\n',
    'Wall time: 2.000 seconds\ntouch two is done\n',
    'Wall time: 0.000 seconds\ncat c is done\n',
    'notified',
  ]);
  // The time that a call waited for the calls before it does not count.
  expect(tracked('tool_call_id', 'duration_ms').toSorted()).toEqual([['cat_a', 0], ['cat_b', 0], ['cat_c', 0], ['notify', 0], ['touch_one', 60_000], ['touch_two', 2_000]]);

  expect(events('tool.call.started')[0]).toMatchObject({
    turnId: 0, name: 'Bash', args: { command: 'touch one' }, description: 'Running: touch one', display: { kind: 'command', command: 'touch one' },
  });
  const updates = events('tool.updated').filter(({ toolCallId }) => toolCallId === 'touch_one');
  expect(updates.map(({ status }) => status)).toEqual([...updates.slice(1).map(() => 'running'), 'success']);
  expect(updates.flatMap(({ output }) => output ?? [])).toEqual([{ offset: 0, text: 'touch one is done\n' }]);
  expect(updates.at(-1)).toMatchObject({ detached: false, fields: { task: { command: 'touch one', exitCode: 0 } } });
  expect(new Set(updates.flatMap(({ fields }) => Object.keys(fields as object)))).toEqual(new Set(['task']));
});

it('a call waits while the user decides about an earlier one, and runs whatever the user decides', async () => {
  await open({ mode: 'manual', rules: [rule('allow', 'Bash(touch two)'), rule('allow', 'Bash(touch four)'), rule('deny', 'Bash(rm *)')] });
  const { ended } = await send(
    batch(run('touch one'), run('touch two'), run('cat a')),
    batch(run('touch three'), run('rm all'), run('touch four')),
    say('Done.'),
  );
  const first = await session.takeApprovalRequest();
  await userCommand();
  expect(programs.log).toEqual([]);
  expect(ids('tool.call.started')).toEqual([]);

  // The commands of the user wait neither for the model nor for each other.
  const own = session.rpc.runShellCommand({ command: 'serve notes' });
  await untilStarted('serve notes');
  expect(await userCommand()).toBe('hello\n');
  programs.end('serve notes');
  expect((await own).stdout).toBe('serve notes is done\n');
  expect(programs.log.splice(0)).toEqual(['start serve notes', 'end serve notes']);

  first.respond({ decision: 'approved' });
  for (const command of ['touch one', 'touch two', 'cat a']) {
    await untilStarted(command);
    await userCommand();
    programs.end(command);
  }
  expect(programs.log.splice(0)).toEqual(['touch one', 'touch two', 'cat a'].flatMap((command) => [`start ${command}`, `end ${command}`]));

  const second = await session.takeApprovalRequest();
  await userCommand();
  expect(programs.log).toEqual([]);
  second.respond({ decision: 'rejected' });
  await untilStarted('touch four');
  programs.end('touch four');
  await ended;
  expect(programs.log).toEqual(['start touch four', 'end touch four']);
  expect(results()).toEqual([
    'touch one is done\n', 'touch two is done\n', 'cat a is done\n',
    `${FAILED}Tool "Bash" was not run because the user rejected the approval request.`,
    `${FAILED}Tool "Bash" was denied by permission rule.`,
    'touch four is done\n',
  ]);
  expect(tracked('tool_call_id', 'outcome', 'error_type').slice(3).toSorted()).toEqual([
    ['rm_all', 'error', 'error'], ['touch_four', 'success', undefined], ['touch_three', 'error', 'error'],
  ]);
});

it('the reviews of all calls in a message start at once, and the calls still run in order', async () => {
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_AUTO_REVIEW', '1');
  await open();
  const allow = say(JSON.stringify({ decision: 'allow', risk: 'low', reason: '' }));
  model().lane('side').script(held('review one', allow), held('review two', allow));
  const { ended } = await send(batch(run('git clean -fdx one'), run('git clean -fdx two')), say('Done.'));
  await Promise.all(['review one', 'review two'].map((name) => model().hold(name).reached()));
  const ofFirst = JSON.stringify(model().requests('side')[0]!.view.messages).includes('fdx one') ? 'review one' : 'review two';
  model().hold(ofFirst === 'review one' ? 'review two' : 'review one').release();
  await userCommand();
  await userCommand();
  expect(programs.log).toEqual([]);
  model().hold(ofFirst).release();
  await untilStarted('git clean -fdx one');
  programs.end('git clean -fdx one');
  await untilStarted('git clean -fdx two');
  programs.end('git clean -fdx two');
  await ended;
  expect(programs.log.filter((line) => line.startsWith('start'))).toEqual(['start git clean -fdx one', 'start git clean -fdx two']);
});

it('when the plan cannot be read for a moment, the turn ends with the error after its other calls have finished', async () => {
  const hostFs = new HostFileSystem();
  await open({ inputs: [execEnvServices({ hostFs, processRunner: { spawn: programs.spawn } })] });
  await session.rpc.enterPlan({});
  const readText = hostFs.readText.bind(hostFs);
  const failing = vi.spyOn(hostFs, 'readText').mockImplementation(readText);
  const { ended } = await send(() => {
    failing.mockRejectedValueOnce(new Error('The disk did not answer.'));
    return batch(run('cat a'), run('cat b'));
  });
  await untilStarted('cat b');
  programs.end('cat b');
  await ended;
  expect(programs.log).toEqual(['start cat b', 'end cat b']);
  const turns = session.allEvents.filter(({ type, event }) => type === '[wire]' && event === 'turn.ended').map(({ args }) => args);
  expect(turns).toEqual([expect.objectContaining({ reason: 'failed', error: expect.objectContaining({ message: 'The disk did not answer.' }) })]);

  const next = await send(say('Hello again.'));
  await next.ended;
  expect(results()).toEqual(['cat b is done\n']);
});

it('stopping a turn ends the running call, never starts the waiting ones, and reports all of them', async () => {
  await open();
  await session.rpc.registerTool({ name: 'Notify', description: 'Notifies the user.', parameters: takes({}) });
  const { ended } = await send(batch(run('touch one'), run('touch two'), run('cat a'), call('Notify', {}, { id: 'notify', invalid: true })));
  await untilStarted('touch one');
  await session.rpc.cancel({});
  await ended;
  expect(programs.log).toEqual(['start touch one', 'kill touch one']);
  expect(events('toolCall')).toEqual([]);
  const calls = ['cat_a', 'notify', 'touch_one', 'touch_two'];
  expect(ids('tool.call.started').toSorted()).toEqual(calls);
  expect(ids('tool.result').toSorted()).toEqual(calls);
  expect(events('tool.result').every(({ isError }) => isError === true)).toBe(true);
  expect(tracked('outcome', 'error_type')).toEqual(calls.map(() => ['error', 'error']));

  const next = await send(run('touch three'), say('Done.'));
  await untilStarted('touch three');
  programs.end('touch three');
  await next.ended;
  expect(results()).toEqual([
    `${FAILED}Interrupted by user`, `${FAILED}Aborted before command started`, `${FAILED}Aborted before command started`,
    expect.stringContaining(`${FAILED}The user manually interrupted "Notify"`),
    'touch three is done\n',
  ]);
});

it('a command that moves to the background lets the calls after it run', async () => {
  await open();
  const { ended } = await send(
    batch(run('serve one'), run('touch one')),
    batch(call('Bash', { command: 'serve two', run_in_background: true, description: 'Serve.' }, { id: 'serve_two' }), run('touch two')),
    say('Done.'),
  );
  await untilStarted('serve one');
  await userCommand();
  expect(programs.log).toEqual(['start serve one']);
  const taskId = events('tool.updated')[0]!['taskId'] as string;
  await session.rpc.detachTask({ taskId });
  for (const command of ['touch one', 'touch two']) {
    await untilStarted(command);
    programs.end(command);
  }
  await ended;
  expect(programs.log).toEqual(['start serve one', 'start touch one', 'end touch one', 'start serve two', 'start touch two', 'end touch two']);
  const [one, touched, two] = results();
  expect(one).toContain('description: Bash: serve one\nstatus: running\ndetached_by_user: true\n');
  expect(touched).toBe('touch one is done\n');
  expect(two).toContain('description: Serve.\nstatus: running\n');

  // One background command can be stopped without the other. The model hears about it.
  model().script(say('Noted.'));
  const told = session.untilTurnEnd();
  await session.rpc.stopTask({ taskId });
  await told;
  expect(programs.log.at(-1)).toBe('kill serve one');
  expect(model().requests('main').at(-1)!.texts('user').at(-1)).toContain(taskId);
  expect(programs.log).not.toContain('kill serve two');
});

const takes = (properties: Record<string, unknown>, ...required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const save = (args: Record<string, unknown>, id: string, rawArguments?: string): ReplyStep => call('Save', args, { id, invalid: true, rawArguments });

it('a call with wrong arguments does not run, and the model learns how to correct it', async () => {
  await open();
  const register = (name: string, parameters: Record<string, unknown>) => session.rpc.registerTool({ name, description: 'Saves a value.', parameters });
  await register('Save', takes({ value: { type: 'number' } }, 'value'));
  await register('Broken', { $ref: '#/definitions/missing' });
  await register('Status', takes({}));
  void clientAnswers('saved');
  const { ended } = await send(batch(
    save({}, 'cut', '{"value": '),
    save({}, 'comma', '{"value": 1,}'),
    call('Status', {}, { id: 'list', invalid: true, rawArguments: '[1]' }),
    save({ value: 'one', extra: 'x'.repeat(2100) }, 'types'),
    call('Broken', {}, { id: 'broken', invalid: true }),
    call('Missing', { value: 1 }, { id: 'missing', invalid: true }),
    call('Status', {}, { id: 'status', invalid: true, rawArguments: '' }),
    save({ value: 1 }, 'right'),
  ), say('Done.'));
  await ended;
  const wrong = (tool: string, problem: string, received: string) =>
    `${FAILED}Invalid args for tool "${tool}": ${problem}\n\nReceived arguments:\n${received}\n\nUpdate the arguments and call the tool again.`;
  const notJson = (text: string) => text.replace(/(not valid JSON): .*/, '$1');
  const long = JSON.stringify({ value: 'one', extra: 'x'.repeat(2100) }, null, 2);
  expect(results().map(notJson)).toEqual([
    wrong('Save', 'Tool arguments are not valid JSON', '{"value": '),
    wrong('Save', 'Tool arguments are not valid JSON', '{"value": 1,}'),
    wrong('Status', 'Tool arguments must be a JSON object.', '[1]'),
    wrong('Save', "must NOT have additional property 'extra'; /value must be number", `${long.slice(0, 2000)}\n[truncated ${long.length - 2000} characters]`),
    wrong('Broken', "can't resolve reference #/definitions/missing from id #", '{}'),
    `${FAILED}Tool "Missing" not found`,
    'saved',
    'saved',
  ]);
  expect(events('toolCall').map(({ toolCallId, args }) => [toolCallId, args])).toEqual([['status', {}], ['right', { value: 1 }]]);
  const calls = ['broken', 'comma', 'cut', 'list', 'missing', 'right', 'status', 'types'];
  expect(ids('tool.call.started').toSorted()).toEqual(calls);
  expect(ids('tool.result').toSorted()).toEqual(calls);
  const argsOf = (id: string) => events('tool.call.started').find(({ toolCallId }) => toolCallId === id)!['args'];
  expect([argsOf('missing'), argsOf('types'), argsOf('cut')]).toEqual([{ value: 1 }, JSON.parse(long), {}]);
  expect(tracked('tool_call_id', 'outcome', 'duration_ms').filter(([, outcome]) => outcome === 'error').toSorted()).toEqual(
    ['broken', 'comma', 'cut', 'list', 'missing', 'types'].map((id) => [id, 'error', 0]),
  );

  // The client takes the tool away, and brings it back with other parameters.
  await session.rpc.unregisterTool({ name: 'Save' });
  await (await send(save({ value: 1 }, 'gone'), say('Done.'))).ended;
  expect(results().at(-1)).toBe(`${FAILED}Tool "Save" not found`);
  await register('Save', takes({ value: { type: 'number' }, unit: { type: 'string' } }, 'value', 'unit'));
  const next = await send(batch(save({ value: 1 }, 'old'), save({ value: 1, unit: 'kg' }, 'new')), say('Done.'));
  await next.ended;
  expect(results().slice(-2)).toEqual([wrong('Save', "must have required property 'unit'", '{\n  "value": 1\n}'), 'saved']);
});

/** A hook of the user. `output` is JavaScript for the fields of its answer. */
const hook = (event: Hooks[number]['event'], matcher: string, output: string): Hooks[number] =>
  ({ event, matcher, command: nodeShellCommand(`console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: '${event}', ${output} } }))`) });

it('a hook can correct the arguments of a call, refuse it, or change what it gave back', async () => {
  await open({ hooks: [
    hook('PreToolUse', '^Save$', 'updatedInput: { value: 7 }'),
    hook('PreToolUse', '^Forbidden$', "permissionDecision: 'deny', permissionDecisionReason: 'Not today.'"),
    hook('PostToolUse', '^Bash$', "updatedToolOutput: 'The hook wrote this.'"),
    hook('PostToolUse', '^Save$', "updatedToolOutput: 'long '.repeat(12_000)"),
  ] });
  await session.rpc.registerTool({ name: 'Save', description: 'Saves a value.', parameters: takes({ value: { type: 'number' } }, 'value') });
  await session.rpc.registerTool({ name: 'Forbidden', description: 'Is forbidden.', parameters: takes({}) });
  void clientAnswers('saved');
  const { ended } = await send(batch(
    save({ value: 'seven' }, 'corrected'),
    save({}, 'cut', '{"value": '),
    call('Forbidden', {}, { id: 'refused', invalid: true }),
    run('touch one'),
  ), say('Done.'));
  await untilResultOf('refused');
  await untilStarted('touch one');
  programs.end('touch one');
  await ended;
  expect(results()).toEqual([
    expect.stringMatching(/^(long )+l\[\.\.\.truncated\]\n\[Per-line truncation occurred; the complete output was saved to a file\.\noutput_path: /),
    expect.stringContaining('Invalid args for tool "Save": Tool arguments are not valid JSON'),
    `${FAILED}Not today.`,
    'The hook wrote this.',
  ]);
  expect(events('toolCall').map(({ toolCallId, args }) => [toolCallId, args])).toEqual([['corrected', { value: 7 }]]);
  const shown = events('tool.result').map(({ toolCallId, output, isError }) => [toolCallId, output, isError]);
  expect(shown).toContainEqual(['refused', 'Not today.', true]);
  expect(shown).toContainEqual(['touch_one', 'The hook wrote this.', undefined]);
  expect(events('tool.call.started').find(({ toolCallId }) => toolCallId === 'corrected')).toMatchObject({ args: { value: 7 } });
});

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

it('MCP tools give the model text, pictures and errors, and are counted for their server and plugin', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'tool-calls-'));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, 'plugins'));
  await writeFile(join(home, 'kimi.plugin.json'), JSON.stringify({ name: 'acme', version: '1.0.0' }));
  await writeFile(join(home, 'plugins/installed.json'), JSON.stringify({
    version: 1, plugins: [{ id: 'acme', root: home, source: 'zip-url', origin: 'marketplace', enabled: true, installedAt: '2026-01-01T00:00:00.000Z' }],
  }));
  const server = await startFakeMcpHttpServer({ tools: [
    { name: 'search', reply: 'found' },
    { name: 'draw', reply: { content: [{ type: 'image', mimeType: 'image/png', data: PIXEL }] } },
    { name: 'silent', reply: { content: [] } },
    { name: 'fail', reply: { text: 'The disk is full.', isError: true } },
    { name: 'locked' },
  ], intercept({ rpcMethods, body }) {
    if (!rpcMethods.includes('tools/call')) return;
    const { id, params } = JSON.parse(body) as { readonly id: number; readonly params: { readonly name: string } };
    if (params.name === 'locked') return { status: 200, json: { jsonrpc: '2.0', id, error: { code: -32_602, message: 'The notes are locked.' } } };
  } });
  onTestFinished(() => server.close());
  const manager = new McpConnectionManager();
  onTestFinished(() => manager.shutdown());
  const longPlugin = 'a'.repeat(45);
  for (const name of ['local-fs', 'plugin-acme:docs', `plugin-${longPlugin}:docs`]) await manager.connect(name, { transport: 'http', url: server.url });
  await open({ inputs: [homeDirServices(home), mcpServices({ manager })] });
  session.configure({ modelCapabilities: { image_in: true, video_in: false, thinking: false, tool_use: true, maxContextSize: 1_000_000 } });
  await session.rpc.registerTool({ name: 'Sketch', description: 'Draws in the client.', parameters: takes({}) });
  void clientAnswers([{ type: 'image_url', imageUrl: { url: `data:image/png;base64,${PIXEL}` } }]);
  await (await send(say('Hello.'))).ended;

  const use = (name: string, id: string) => call(name, {}, { id, invalid: true });
  // The names of this server's tools are cut to the length that the provider accepts.
  const cut = model().requests('main')[0]!.view.tools.filter(({ name }) => name.includes(longPlugin.slice(0, 40)));
  await server.disconnect();
  const { ended } = await send({
    ...batch(
      use('mcp__local-fs__search', 'search'), use('mcp__plugin-acme_docs__search', 'plugin'), use(cut[0]!.name, 'cut'),
      use('mcp__local-fs__draw', 'draw'), use('Sketch', 'sketch'), use('mcp__local-fs__silent', 'silent'), use('mcp__local-fs__fail', 'fail'), use('mcp__local-fs__locked', 'locked'), use('mcp__plugin-acme_docs__gone', 'gone'),
    ),
    headers: { 'x-trace-id': 'trace-1' },
  }, say('Done.'));
  await ended;
  expect(results()).toEqual([
    'found', 'found', 'found',
    expect.stringContaining('Attachment reference: "kimi-file://'),
    'Tool returned non-text content.',
    '<system>Tool output is empty.</system>',
    `${FAILED}The disk is full.`,
    `${FAILED}Tool "mcp__local-fs__locked" failed: MCP error -32602: The notes are locked.`,
    `${FAILED}Tool "mcp__plugin-acme_docs__gone" not found`,
  ]);
  expect(events('tool.result').find(({ toolCallId }) => toolCallId === 'silent')).toMatchObject({ output: 'Tool output is empty.' });
  const pictures = model().requests('main').at(-1)!.view.messages.filter(({ parts }) => parts.some(({ type }) => type === 'image'));
  expect(pictures.map(({ callId }) => callId)).toEqual(['draw', 'sketch']);
  expect(tracked('tool_call_id', 'outcome', 'mcp_name', 'plugin_id', 'origin', 'request_id', 'dup_type').toSorted()).toEqual([
    ['cut', 'success', `plugin-${longPlugin}:docs`, longPlugin, undefined, 'trace-1', 'normal'],
    ['draw', 'success', 'local-fs', undefined, 'custom', 'trace-1', 'normal'],
    ['fail', 'error', 'local-fs', undefined, 'custom', 'trace-1', 'normal'],
    ['gone', 'error', 'plugin-acme:docs', 'acme', 'marketplace', 'trace-1', 'normal'],
    ['locked', 'error', 'local-fs', undefined, 'custom', 'trace-1', 'normal'],
    ['plugin', 'success', 'plugin-acme:docs', 'acme', 'marketplace', 'trace-1', 'normal'],
    ['search', 'success', 'local-fs', undefined, 'custom', 'trace-1', 'normal'],
    ['silent', 'success', 'local-fs', undefined, 'custom', 'trace-1', 'normal'],
    ['sketch', 'success', undefined, undefined, undefined, 'trace-1', 'normal'],
  ]);
  // The server forgot the connection, and the client is told that the call waits for a new one.
  expect(events('tool.updated').filter(({ toolCallId }) => toolCallId === 'search').map(({ fields }) => fields)).toContainEqual({ status: 'MCP connection lost — reconnecting…' });
});

const sleepEvents = (): TelemetryRecord[] => telemetry.filter(({ event }) => event === 'bash_command_executed');

it('emits bash_command_executed distinguishing raw_sleep, no_output, noop_only, and sleep_with_output kinds', async () => {
  await open();
  const { ended } = await send(
    batch(
      call('Bash', { command: 'echo hello', run_in_background: false }, { id: 'call_bash_plain' }),
      call('Bash', { command: 'sleep 600s; tail xx.log', run_in_background: false }, { id: 'call_sleep_tail' }),
      call('Bash', { command: 'sleep 60s; true', run_in_background: false }, { id: 'call_sleep_true' }),
      call('Bash', { command: 'sleep 10s', run_in_background: false }, { id: 'call_sleep_pure' }),
      call('Bash', { command: 'true', run_in_background: false }, { id: 'call_bare_true' }),
    ),
    say('Done.'),
  );
  for (const command of ['sleep 600s; tail xx.log', 'sleep 60s; true', 'sleep 10s', 'true']) {
    await untilStarted(command);
    programs.end(command, `${command} out\n`);
  }
  await ended;

  const events = sleepEvents();
  const byCallId = new Map(events.map((record) => [record.properties?.['tool_call_id'], record]));
  expect(byCallId.size).toBe(events.length);
  expect(byCallId.get('call_bash_plain')).toBeUndefined();
  expect(byCallId.get('call_sleep_tail')).toMatchObject({
    event: 'bash_command_executed',
    properties: {
      tool_call_id: 'call_sleep_tail',
      run_in_background: false,
      nonsense_kind: 'sleep_with_output',
      sleep_seconds: 600,
    },
  });
  expect(byCallId.get('call_sleep_tail')?.properties).toMatchObject({
    output_length: 'sleep 600s; tail xx.log out\n'.length,
  });
  expect(byCallId.get('call_sleep_tail')?.properties).not.toHaveProperty('output_content');
  expect(byCallId.get('call_sleep_true')).toMatchObject({
    properties: {
      tool_call_id: 'call_sleep_true',
      run_in_background: false,
      nonsense_kind: 'no_output',
      sleep_seconds: 60,
    },
  });
  expect(byCallId.get('call_sleep_pure')).toMatchObject({
    properties: {
      tool_call_id: 'call_sleep_pure',
      run_in_background: false,
      nonsense_kind: 'raw_sleep',
      sleep_seconds: 10,
    },
  });
  expect(byCallId.get('call_bare_true')).toMatchObject({
    properties: {
      tool_call_id: 'call_bare_true',
      run_in_background: false,
      nonsense_kind: 'noop_only',
    },
  });
  expect(tracked('tool_call_id').length).toBe(5);
});

it('emits bash_command_executed after execution settles rather than at start, once per call', async () => {
  await open();
  const { ended } = await send(
    call('Bash', { command: 'sleep 5', run_in_background: false }, { id: 'call_sleep_pending' }),
    say('Done.'),
  );
  await untilStarted('sleep 5');
  expect(sleepEvents()).toHaveLength(0);

  programs.end('sleep 5', 'slept done\n');
  await ended;

  expect(sleepEvents()).toEqual([
    {
      event: 'bash_command_executed',
      properties: expect.objectContaining({
        tool_call_id: 'call_sleep_pending',
        run_in_background: false,
        nonsense_kind: 'raw_sleep',
        sleep_seconds: 5,
        output_length: 'slept done\n'.length,
      }),
    },
  ]);
});
