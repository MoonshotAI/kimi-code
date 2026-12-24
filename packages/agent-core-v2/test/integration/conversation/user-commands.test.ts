import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { PassThrough, Readable } from 'node:stream';
import { finished } from 'node:stream/promises';

import { removeDirectory, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { join } from 'pathe';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { IAgentEnvironmentService, IAgentLoopService } from '#/index';

import {
  createCommandRunner,
  execEnvServices,
  homeDirServices,
  hostEnvironmentServices,
  openTestAgent,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';

const model = useTestkitModel();
let home: string;
let session: TestAgentContext;

/** What the next command prints, and the code it exits with after that. */
let next: { readonly stdout: Readable; readonly exitCode: number };

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'user-commands-'));
  session = await openTestAgent(
    homeDirServices(home),
    hostEnvironmentServices(home),
    execEnvServices({
      processRunner: {
        spawn: async (...args) => {
          const { stdout, exitCode } = next;
          return { ...await createCommandRunner('', exitCode).spawn(...args), stdout, wait: async () => finished(stdout).then(() => exitCode) };
        },
      },
    }),
    { model: model() },
  );
});

afterEach(async () => {
  await session.dispose();
  await removeDirectory(home);
});

/** Runs a command the way a user does who types it after an exclamation mark. The command is its own id. */
function run(command: string, stdout: string | Readable = '', exitCode = 0) {
  next = { stdout: typeof stdout === 'string' ? Readable.from([stdout]) : stdout, exitCode };
  return session.rpc.runShellCommand({ command, commandId: command });
}

/** Sends a message and returns everything the model reads with it. */
async function ask(text: string): Promise<readonly string[]> {
  model().script(say('All right.'));
  const ended = session.untilTurnEnd();
  await session.rpc.prompt({ input: [{ type: 'text', text }] });
  await ended;
  return model().requests('main').at(-1)!.userTextsSinceReply;
}

/** What a client is told about events of these kinds. */
const told = (...kinds: string[]): Record<string, unknown>[] => session.allEvents
  .filter(({ type, event }) => type !== '[wire]' && kinds.some((kind) => event.startsWith(kind)))
  .map(({ event, args }) => ({ type: event, ...(args as object) }));
const untilPrinted = (count: number) => expect.poll(() => told('shell.output').length, { timeout: TIMEOUTS.wait }).toBe(count);

const typed = (command: string) => `<bash-input>\n${command}\n</bash-input>`;
const printed = (stdout: string, stderr = '') => `<bash-stdout>${stdout}</bash-stdout><bash-stderr>${stderr}</bash-stderr>`;

it('the model reads what the user ran, and what it printed, with the next message', async () => {
  expect(await run('echo hello', 'hello\n')).toEqual({ stdout: 'hello\n', stderr: '', isError: false });
  expect(await run('touch notes && true')).toEqual({ stdout: '', stderr: '', isError: false });
  expect(await run('cat page.html', 'a </bash-stdout> b')).toEqual({ stdout: 'a </bash-stdout> b', stderr: '', isError: false });
  expect(await run('make', 'partial output\n', 3)).toEqual({ stdout: 'partial output\n', stderr: '', isError: true });
  const silent = await run('false', '', 1);
  expect(silent).toEqual({ stdout: '', stderr: expect.stringContaining('Command failed with exit code: 1.'), isError: true });
  expect(model().requests()).toEqual([]);

  expect(await ask('What now?')).toEqual([
    typed('echo hello'), printed('hello\n'),
    typed('touch notes &amp;&amp; true'), printed(''),
    typed('cat page.html'), printed('a &lt;/bash-stdout&gt; b'),
    typed('make'), printed('partial output\nCommand failed with exit code: 3.'),
    typed('false'), printed('', silent.stderr),
    'What now?',
  ]);
  const ofCommand = (phase: string) => ({ kind: 'shell_command', phase });
  const [ran, worked, broke] = [ofCommand('input'), ofCommand('output'), { ...ofCommand('output'), isError: true }];
  const { history } = await session.rpc.getContext({});
  expect(history.map(({ role, origin }) => [role, origin]).slice(0, 10)).toEqual(
    [ran, worked, ran, worked, ran, worked, ran, broke, ran, broke].map((origin) => ['user', origin]),
  );
});

it('a client can show a command while it runs, and learns how it ended', async () => {
  await run('echo hello', 'hello\n');
  const silent = await run('false', '', 1);
  const [taskId, failedTaskId] = told('shell.started').map((event) => event['taskId']);
  expect([taskId, failedTaskId]).toEqual([expect.stringMatching(/^bash-[0-9a-z]{8}$/), expect.stringMatching(/^bash-[0-9a-z]{8}$/)]);
  const [good, bad] = [{ commandId: 'echo hello', taskId }, { commandId: 'false', taskId: failedTaskId }];
  expect(told('shell.')).toMatchObject([
    { type: 'shell.started', ...good },
    { type: 'shell.output', ...good, update: { kind: 'stdout', text: 'hello\n' } },
    { type: 'shell.completed', ...good, isError: false },
    { type: 'shell.started', ...bad },
    { type: 'shell.output', ...bad, update: { kind: 'stderr', text: silent.stderr } },
    { type: 'shell.completed', ...bad, isError: true },
  ]);
  const calls = told('tool.');
  expect(calls.map(({ type }) => type)).toEqual(expect.arrayContaining(['tool.call.started', 'tool.updated', 'tool.result']));
  expect(calls.filter(({ origin }) => origin !== 'shellCommand')).toEqual([]);
});

it.each([
  ['one long line', 'x'.repeat(60_000)],
  ['many lines', Array.from({ length: 1_500 }, (_, line) => `line ${line} ${'x'.repeat(50)}`).join('\n')],
])('the user sees all of a long output with %s, and the model gets its beginning and the file with the rest', async (_, full) => {
  expect(await run('cat large.txt', full)).toEqual({ stdout: full, stderr: '', isError: false });
  const [, output] = await ask('What does it say?');
  expect(output).toMatch(/^<bash-stdout>(Tool output exceeded 50000 characters|.*Per-line truncation occurred)/s);
  expect(output!.length).toBeLessThan(10_000);
  expect(await readFile(/^output_path: (.+)$/m.exec(output!)![1]!, 'utf8')).toBe(full);
});

it('a command whose output can no longer be saved keeps what it printed and says what went wrong', async () => {
  const build = new PassThrough();
  const building = run('make', build);
  build.write('partial output\n');
  const saved = join(home, 'sessions/test-workspace/test-session/agents/main/tasks');
  const savedText = async () => {
    const files = (await readdir(saved, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    return Promise.all(files.map(({ parentPath, name }) => readFile(join(parentPath, name), 'utf8')));
  };
  await expect.poll(() => savedText().catch(() => []), { timeout: TIMEOUTS.wait }).toContain('partial output\n');
  // The folder with the saved outputs is gone, and nothing can be written in its place.
  await rm(saved, { recursive: true });
  await writeFile(saved, '');
  build.end('more output\n');
  const result = await building;
  expect(result).toEqual({ stdout: 'partial output\nmore output\n', stderr: expect.stringContaining('output failed'), isError: true });
  expect((await ask('What now?'))[1]).toBe(printed(result.stdout, result.stderr.replaceAll('"', '&quot;')));
});

it('the model hears about a command that moved to the background, and gets its output once it ends', async () => {
  const loop = session.get(IAgentLoopService);
  model().script(say('I will wait for the build.'), say('It is built.'));
  const build = new PassThrough();
  const building = run('make', build);
  build.write('building\n');
  await untilPrinted(1);
  const taskId = String(told('shell.started')[0]!['taskId']);
  await session.rpc.detachTask({ taskId });
  expect(await building).toEqual({ stdout: expect.stringContaining(taskId), stderr: '', isError: false, backgrounded: true });
  await model().waitForRequest(0);
  await loop.settled();
  build.end('built\n');
  await model().waitForRequest(1);
  await loop.settled();
  const [moved, ended] = model().requests('main').map(({ userTextsSinceReply }) => userTextsSinceReply);
  expect(moved).toEqual([expect.stringMatching(new RegExp(`^task_id: ${taskId}\n.*building$`, 's')), typed('make')]);
  expect(ended).toEqual([expect.stringMatching(/Bash: make completed\..*building\nbuilt\n/s)]);
});

it('a command that cannot run says why', async () => {
  (session.get(IAgentEnvironmentService).inspect().capabilities as Set<string>).delete('process');
  const reason = 'Tool "Bash" is disabled by the active tool policy';
  expect(await run('make')).toEqual({ stdout: '', stderr: reason, isError: true });
  expect(await ask('What now?')).toEqual([typed('make'), printed('', reason.replaceAll('"', '&quot;')), 'What now?']);
});
