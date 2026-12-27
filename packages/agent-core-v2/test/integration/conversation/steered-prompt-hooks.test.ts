import { appendFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { deferred, nodeShellCommand, removeDirectory, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { bash, call, held, say } from '@moonshot-ai/testkit/model';
import { join } from 'pathe';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HostProcessService, IAgentLoopService, IConfigService, IEventBus, subscribeLegacyTurnEvents, IAgentPromptService } from '#/index';

import { createCommandRunner, execEnvServices, openTestAgent, useTestkitModel, type TestAgentContext } from '../../harness';

interface Hook {
  readonly event: string;
  readonly command: string;
  readonly matcher?: string;
}

const WAIT = { timeout: TIMEOUTS.wait, interval: 5 };
const model = useTestkitModel();
const host = new HostProcessService();
let dir: string;
let session: TestAgentContext;
let command: { readonly started: ReturnType<typeof deferred<void>>; readonly exit: ReturnType<typeof deferred<number>> };
/** Scripts started and ended so far. */
let scripts: { started: number; ended: number };
/** Scripts with these numbers, counted from 0, begin to work when the test says so. */
let waiting: Map<number, ReturnType<typeof deferred<void>>>;
let ended: unknown[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'steer-hooks-'));
  await appendFile(join(dir, 'notes'), '');
});

afterEach(async () => {
  await session.get(IConfigService).replace('hooks', []);
  await session.dispose();
  await removeDirectory(dir);
});

/** A script that notes what it was told and then answers. */
const hook = (event: string, answer = '', matcher?: string): Hook => ({
  event,
  command: nodeShellCommand(`
    let text = '';
    process.stdin.on('data', (chunk) => { text += chunk; }).on('end', () => {
      const input = JSON.parse(text);
      require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'notes'))}, JSON.stringify(input) + '\\n');
      const said = JSON.stringify(input.prompt);
      ${answer}
    });`),
  ...(matcher === undefined ? {} : { matcher }),
});

const noPasswords = () => hook('UserPromptSubmit', `if (/password/.test(said)) { process.stderr.write('No passwords.'); process.exitCode = 2; }`);

/** Hook scripts really run; the commands of the Bash tool end when the test says so. */
async function open(hooks: readonly Hook[]): Promise<void> {
  command = { started: deferred(), exit: deferred<number>() };
  scripts = { started: 0, ended: 0 };
  waiting = new Map();
  const pretend = createCommandRunner('the command ran');
  session = await openTestAgent(
    execEnvServices({
      processRunner: {
        ...pretend,
        spawn: async (file, args, options) => {
          if (options?.shell === true) {
            const number = scripts.started;
            scripts.started += 1;
            await waiting.get(number)?.promise;
            const script = await host.spawn(file, args, options);
            void script.wait().finally(() => { scripts.ended += 1; });
            return script;
          }
          const result = await pretend.spawn(file, args, options);
          let exitCode: number | null = null;
          void command.exit.promise.then((code) => { exitCode = code; });
          command.started.resolve();
          return { ...result, get exitCode() { return exitCode; }, wait: () => command.exit.promise };
        },
      },
    }),
    { cwd: tmpdir(), initialConfig: { hooks } },
    { model: model() },
  );
  await session.rpc.setPermission({ mode: 'auto' });
  ended = [];
  subscribeLegacyTurnEvents(session.get(IEventBus), {
    agentId: 'main',
    turnView: (turnId) => session.get(IAgentPromptService).turnView(turnId),
    onEvent: (event) => { if (event.type === 'turn.ended') ended.push(event.reason === 'blocked' ? event.error?.message : event.reason); },
  });
}

const loop = () => session.get(IAgentLoopService);
const input = (text: string) => ({ input: [{ type: 'text' as const, text }] });
const asked = () => model().requests('main').map(({ userTextsSinceReply }) => userTextsSinceReply);
/** What the scripts for this event were told, once this many have run. */
async function told(event: string, count: number): Promise<Record<string, unknown>[]> {
  const read = async () => (await readFile(join(dir, 'notes'), 'utf8')).split('\n').filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>).filter((note) => note['hook_event_name'] === event);
  await vi.waitFor(async () => { expect(await read()).toHaveLength(count); }, WAIT);
  return read();
}
const facts = ({ hook_event_name: _event, session_id: _session, session_title: _title, client_type: _client, cwd: _cwd, ...rest }: Record<string, unknown>) => rest;
const submitted = async (count: number) => (await told('UserPromptSubmit', count))
  .map(({ prompt, is_steer }) => [(prompt as { text: string }[])[0]!.text, is_steer]);
/** What people see about hooks. */
const shown = () => session.allEvents.filter(({ event }) => event === 'hook.result')
  .map(({ args }) => { const { content, blocked } = args as { content: string; blocked?: boolean }; return [content, blocked === true]; });

async function sendIntoReply(how: string, text: string): Promise<void> {
  if (how === 'a waiting message') await loop().steer([(await session.rpc.prompt(input(text)))!.id]);
  else await session.rpc.steer(input(text));
}

it.each(['a new message', 'a waiting message'])('%s sent into a reply is refused by the prompt script before the model sees it, and the reply goes on', async (how) => {
  await open([noPasswords()]);
  model().script(held('reply', say('Working on it.'), 1), say('Sure.'));
  await session.rpc.prompt(input('Start.'));
  await model().hold('reply').reached();
  await sendIntoReply(how, 'My password is moon.');
  await vi.waitFor(() => { expect(shown()).toEqual([['No passwords.', true]]); }, WAIT);
  expect(ended).toEqual([]);
  model().hold('reply').release();
  await loop().settled();
  await session.rpc.prompt(input('Go on.'));
  await loop().settled();

  expect(asked()).toEqual([['Start.'], ['Go on.']]);
  expect(model().requests('main')[1]!.texts('assistant')).toEqual(['Working on it.']);
  expect(await submitted(3)).toEqual([['Start.', false], ['My password is moon.', true], ['Go on.', false]]);
  expect(ended).toEqual(['completed', 'No passwords.', 'completed']);
  expect(shown()).toEqual([['No passwords.', true]]);
});

it('a message sent while a command runs is refused too, and the command and the waiting messages are not affected', async () => {
  await open([noPasswords()]);
  model().script(bash('make'), say('Built.'), say('Tested.'));
  await session.rpc.prompt(input('Build it.'));
  await command.started.promise;
  await session.rpc.prompt(input('Then test it.'));
  await session.rpc.steer(input('My password is moon.'));
  await vi.waitFor(() => { expect(shown()).toEqual([['No passwords.', true]]); }, WAIT);
  command.exit.resolve(0);
  await loop().settled();

  expect(asked()).toEqual([['Build it.'], [], ['Then test it.']]);
  expect(model().requests('main')[1]!.texts('tool')).toEqual([expect.stringContaining('the command ran')]);
  expect(ended).toEqual(['completed', 'No passwords.', 'completed']);
  expect(await submitted(3)).toEqual([['Build it.', false], ['My password is moon.', true], ['Then test it.', false]]);
});

it('allowed messages wait for the script without stopping the reply, then reach the model in order with what the script adds', async () => {
  await open([hook('UserPromptSubmit', `if (/tests/.test(said)) process.stdout.write('On branch main.');`)]);
  model().script(held('reply', say('Working on it.'), 1), say('Tests, then docs.'));
  await session.rpc.prompt(input('Start.'));
  await model().hold('reply').reached();
  waiting.set(1, deferred());
  await session.rpc.steer(input('Run the tests.'));
  await vi.waitFor(() => { expect(scripts.started).toBe(2); }, WAIT);
  await session.rpc.steer(input('Write the docs.'));
  await vi.waitFor(() => { expect(scripts).toEqual({ started: 3, ended: 2 }); }, WAIT);
  expect(asked()).toEqual([['Start.']]);
  expect(ended).toEqual([]);
  waiting.get(1)!.resolve();
  await loop().settled();

  expect(asked()).toEqual([
    ['Start.'],
    ['<hook_result hook_event="UserPromptSubmit">\nOn branch main.\n</hook_result>Run the tests.', 'Write the docs.'],
  ]);
  expect(shown()).toEqual([['On branch main.', false]]);
});

it('when the reply ends before the script has answered, the message waits for the answer and the script runs once', async () => {
  await open([noPasswords()]);
  model().script(held('reply', say('Done.')), say('Sure.'));
  await session.rpc.prompt(input('Start.'));
  await model().hold('reply').reached();
  waiting.set(1, deferred());
  await session.rpc.steer(input('My password is moon.'));
  await vi.waitFor(() => { expect(scripts.started).toBe(2); }, WAIT);
  await session.rpc.steer(input('Thanks.'));
  model().hold('reply').release();
  await vi.waitFor(() => { expect(ended).toEqual(['completed']); }, WAIT);
  waiting.get(1)!.resolve();
  await loop().settled();

  expect(asked()).toEqual([['Start.'], ['Thanks.']]);
  expect(ended).toEqual(['completed', 'No passwords.', 'completed']);
  expect((await submitted(3)).slice(1).toSorted()).toEqual([['My password is moon.', true], ['Thanks.', true]]);
});

it.each([
  { verdict: 'allowed', hooks: () => [hook('UserPromptSubmit')], states: ['checking', undefined], texts: [['Start.'], ['Check this.']] },
  { verdict: 'refused', hooks: () => [hook('UserPromptSubmit', `if (/Check/.test(said)) process.exitCode = 2;`)], states: ['checking', 'refused'], texts: [['Start.']] },
])('people are told while a script checks a steered message, and when it is $verdict', async ({ hooks, states, texts }) => {
  await open(hooks());
  model().script(held('reply', say('Working on it.'), 1), ...(texts.length > 1 ? [say('Sure.')] : []));
  await session.rpc.prompt(input('Start.'));
  await model().hold('reply').reached();
  waiting.set(1, deferred());
  const { prompt_id } = await session.rpc.steer(input('Check this.'));
  const seen = [loop().queuedSteerState(prompt_id)];
  loop().onDidChangeQueuedSteers(() => { seen.push(loop().queuedSteerState(prompt_id)); });
  waiting.get(1)!.resolve();
  await vi.waitFor(() => { expect(seen).toEqual(states); }, WAIT);
  model().hold('reply').release();
  await loop().settled();

  expect(asked()).toEqual(texts);
});

it('a message taken back while the script is still checking it is never sent', async () => {
  await open([noPasswords()]);
  model().script(held('reply', say('Done.')));
  await session.rpc.prompt(input('Start.'));
  await model().hold('reply').reached();
  waiting.set(1, deferred());
  const steered = await session.rpc.steer(input('Never mind this.'));
  expect(steered).toMatchObject({ steered: true });
  await vi.waitFor(() => { expect(scripts.started).toBe(2); }, WAIT);
  loop().cancel({ promptId: steered.prompt_id });
  waiting.get(1)!.resolve();
  model().hold('reply').release();
  await loop().settled();

  expect(asked()).toEqual([['Start.']]);
  expect(ended).toEqual(['completed']);
});

it.each([
  { result: 'completed', code: 0, severity: 'info' },
  { result: 'failed', code: 1, severity: 'warning' },
])('a background command that $result is announced once to the scripts for that result, and is not taken for a prompt', async ({ result, code, severity }) => {
  await open([
    hook('UserPromptSubmit'), hook('TaskStarted'), hook('Stop'),
    hook('Notification', '', `task\\.${result}`), hook('Notification', '', 'task\\.(killed|timed_out|lost)'),
  ]);
  model().script(bash({ command: 'make', run_in_background: true, description: 'Build' }), say('Started.'), say('Built.'), say('Bye.'));
  await session.rpc.prompt(input('Build it.'));
  await loop().settled();
  await told('Stop', 1);
  command.exit.resolve(code);
  await told('Stop', 2);
  await session.rpc.prompt(input('Thanks.'));
  await loop().settled();
  await told('Stop', 3);

  const heard = model().requests('main')[2]!.userTextsSinceReply.join('\n');
  const [notification] = await told('Notification', 1);
  const payload = facts(notification!);
  expect(payload).toEqual({
    agent_id: 'main', sink: 'context', notification_type: `task.${result}`, title: `Background process ${result}`,
    body: expect.stringMatching(new RegExp(`^Wall time: .+\nBuild ${result}\\.`)), severity, source_kind: 'background_task', source_id: expect.any(String),
  });
  expect(heard).toContain(`source_id="${String(payload['source_id'])}"`);
  expect(heard).toContain(String(payload['body']));
  expect(await submitted(2)).toEqual([['Build it.', false], ['Thanks.', false]]);
  await told('TaskStarted', 1);
});

it('an answer to a background question is announced as an answer', async () => {
  await open([hook('Notification'), hook('Stop')]);
  await session.rpc.setPermission({ mode: 'manual' });
  const questions = [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'Warm.' }, { label: 'Blue', description: 'Cold.' }] }];
  model().script(call('AskUserQuestion', { questions, background: true }), say('Asked.'), say('Red it is.'));
  await session.rpc.prompt(input('Pick a colour.'));
  await session.untilQuestion({ answers: { 'Which colour?': 'Red' } });
  await told('Stop', 2);

  expect((await told('Notification', 1)).map(facts)).toEqual([{
    agent_id: 'main', sink: 'context', notification_type: 'task.completed', title: 'Background question answered',
    body: 'The user answered "Which colour?".', severity: 'info', source_kind: 'background_task', source_id: expect.any(String),
  }]);
});

it('a background command cut off by a restart is announced once, when the model hears that it is lost', async () => {
  await open([hook('Notification'), hook('Stop')]);
  model().script(bash({ command: 'make', run_in_background: true, description: 'Build' }), say('Started.'), say('It was cut off.'), say('Bye.'));
  await session.rpc.prompt(input('Build it.'));
  await told('Stop', 1);
  const before = session;
  session = await before.resumeFromWire();
  // Closing a test agent resumes a copy of it to compare the two, and that copy would announce the lost command as well.
  await before.get(IConfigService).replace('hooks', []);
  await before.dispose();
  await session.rpc.prompt(input('Is it built?'));
  await loop().settled();
  await session.rpc.prompt(input('Thanks.'));
  await told('Stop', 3);

  expect((await told('Notification', 1)).map(facts)).toMatchObject([{ notification_type: 'task.lost', title: 'Background process lost', severity: 'warning' }]);
  expect(model().requests('main')[2]!.userTextsSinceReply.join('\n')).toContain('type="task.lost"');
});
