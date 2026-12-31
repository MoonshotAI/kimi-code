import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  mergeKimiConfig,
  TestProcess,
  type ProcessExit,
  writeKimiConfig,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { bash, batch, fakeModelConfig, httpError, say, think } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

function startPrint(testHome: TestHome, args: readonly string[], stdin = false): TestProcess {
  const cli = TestProcess.start({
    label: 'kimi -p output',
    command: kimiCliCommand(),
    args,
    cwd: testHome.workspace,
    env: kimiCliEnv(testHome),
    logDir: testHome.root,
    stdin,
    fetchStubs: kimiServiceStubs(),
  });
  onTestFinished(async () => {
    await cli.forceKill();
  });
  return cli;
}

async function exitOf(cli: TestProcess): Promise<ProcessExit> {
  const exit = await cli.closed;
  expect(await cli.networkViolations()).toEqual([]);
  return exit;
}

function records(cli: TestProcess): Record<string, unknown>[] {
  const stdout = cli.stdoutTail();
  expect(stdout.length).toBeLessThan(16 * 1024);
  expect(stdout.endsWith('\n')).toBe(true);
  return stdout.slice(0, -1).split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('kimi -p frames text replies and keeps thinking, tools and the resume hint off stdout', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(
    think('private reasoning', batch(say(['First line\n', 'second line']), bash('echo tool-output', { id: 'text-tool' }))),
    say('Final answer'),
  );
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const cli = startPrint(testHome, ['-p', 'Run the command and answer on two lines.']);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(cli.stdoutTail()).toBe('• First line\n  second line\n\n• Final answer\n\n');
  expect(cli.stderrTail()).toMatch(/^kimi version \S+\n/);
  expect(cli.stderrTail()).toContain('private reasoning');
  expect(cli.stderrTail()).toMatch(/To resume this session: kimi -r \S+/);
  expect(model.requests('main')).toHaveLength(2);
  expect(model.requests('main')[1]!.texts('tool').join('\n')).toContain('tool-output');
});

test('kimi -p writes the auto review outage warning to stderr without polluting stdout', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(
    bash('mkdir -p .tmp/print-review', { id: 'review-tool' }),
    say('Done'),
  );
  model.lane('side').script(
    httpError(400, { message: 'prompt is too long', type: 'context_length_exceeded' }),
  );
  await model.listen();
  await writeKimiConfig(testHome.dataDir, mergeKimiConfig(fakeModelConfig(model), {
    extra: { experimental: { cli: { auto_review: true } } },
  }));

  const cli = startPrint(testHome, ['-p', 'Create the directory.']);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(cli.stdoutTail()).toBe('• Done\n\n');
  expect(cli.stderrTail()).toContain('Warning: Tool approval review is unavailable');
});

test('kimi -p emits ordered JSON records for retries, assistant tool calls, results and the resume hint', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(
    httpError(503, { message: 'temporarily unavailable' }),
    think('private reasoning', batch(
      say('Running command'),
      bash('echo tool-output', { id: 'json-tool', argumentChunks: 3 }),
      bash('echo extra-result', { id: 'second-tool', argumentChunks: 2 }),
    )),
    say('Recovered answer'),
  );
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const cli = startPrint(testHome, ['-p', 'Run the command and report its result.', '--output-format', 'stream-json']);
  const exit = await exitOf(cli);
  const output = records(cli);

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(output).toMatchObject([
    { role: 'meta', type: 'system.version', version: expect.any(String) },
    {
      role: 'meta', type: 'turn.step.retrying', failed_attempt: 1, next_attempt: 2,
      max_attempts: expect.any(Number), delay_ms: expect.any(Number), error_name: expect.any(String),
      error_message: expect.stringContaining('temporarily unavailable'), status_code: 503,
    },
    {
      role: 'assistant', content: 'Running command',
      tool_calls: [
        { type: 'function', id: 'json-tool', function: { name: 'Bash', arguments: JSON.stringify({ command: 'echo tool-output' }) } },
        { type: 'function', id: 'second-tool', function: { name: 'Bash', arguments: JSON.stringify({ command: 'echo extra-result' }) } },
      ],
    },
    { role: 'tool' },
    { role: 'tool' },
    { role: 'assistant', content: 'Recovered answer' },
    { role: 'meta', type: 'session.resume_hint', session_id: expect.any(String) },
  ]);
  const results = output.filter((row) => row['role'] === 'tool');
  expect(results).toContainEqual(expect.objectContaining({ tool_call_id: 'json-tool', content: expect.stringContaining('tool-output') }));
  expect(results).toContainEqual(expect.objectContaining({ tool_call_id: 'second-tool', content: expect.stringContaining('extra-result') }));
  expect(output.at(-1)).toMatchObject({ command: `kimi -r ${String(output.at(-1)!['session_id'])}` });
  expect(cli.stdoutTail()).not.toContain('private reasoning');
  expect(cli.stderrTail()).not.toContain('To resume this session:');
  expect(model.requests('main')).toHaveLength(3);
  expect(model.requests('main')[0]!.view.messages).toEqual(model.requests('main')[1]!.view.messages);
  const toolOutput = model.requests('main')[2]!.texts('tool').join('\n');
  expect(toolOutput).toContain('tool-output');
  expect(toolOutput).toContain('extra-result');
});

test('kimi -p exits with an error and no resume hint when the provider rejects authentication', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(httpError(401, { message: 'invalid test credentials' }));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const cli = startPrint(testHome, ['-p', 'hello', '--output-format', 'stream-json']);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(1);
  expect(records(cli)).toMatchObject([{ role: 'meta', type: 'system.version', version: expect.any(String) }]);
  expect(cli.stderrTail()).toMatch(/^error: .*invalid test credentials/m);
  expect(cli.stderrTail()).not.toContain('To resume this session:');
  expect(model.requests('main')).toHaveLength(1);
});

test('kimi -p leaves a goal that cannot go on with the exit code for paused and logs the reason', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(httpError(401, { message: 'invalid test credentials' }));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const cli = startPrint(testHome, ['-p', '/goal Ship the feature']);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(6);
  const logFile = join(testHome.dataDir, 'logs', 'kimi-code.log');
  expect(cli.stderrTail()).toContain(`See log: ${logFile}`);
  expect(await readFile(logFile, 'utf8')).toMatch(/startup failed .*operation="run prompt"[\s\S]*invalid test credentials/);
});

test('kimi -p --stdin passes piped input verbatim to the model', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(say('Read from stdin'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const prompt = '  Line one\nLine two\n';
  const cli = startPrint(testHome, ['-p', '--stdin'], true);
  cli.stdin.end(prompt);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(cli.stdoutTail()).toBe('• Read from stdin\n\n');
  expect(model.requests('main')).toHaveLength(1);
  expect(model.requests('main')[0]!.texts('user')).toContain(prompt);
});

test('kimi -p --file passes file content verbatim to the model in stream-json mode', { timeout: 90_000 }, async ({ model, testHome }) => {
  model.script(say('Read from file'));
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const prompt = 'File line one\n文件第二行\n\n';
  await writeFile(join(testHome.workspace, 'prompt.txt'), prompt, 'utf8');
  const cli = startPrint(testHome, ['-p', '--file', 'prompt.txt', '--output-format', 'stream-json']);
  const exit = await exitOf(cli);
  const output = records(cli);

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(output).toMatchObject([
    { role: 'meta', type: 'system.version', version: expect.any(String) },
    { role: 'assistant', content: 'Read from file' },
    { role: 'meta', type: 'session.resume_hint', session_id: expect.any(String) },
  ]);
  expect(model.requests('main')).toHaveLength(1);
  expect(model.requests('main')[0]!.texts('user')).toContain(prompt);
});

test('kimi -p --stdin rejects whitespace-only stdin before requesting the model', { timeout: 90_000 }, async ({ model, testHome }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const cli = startPrint(testHome, ['-p', '--stdin'], true);
  cli.stdin.end('  \n');
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(1);
  expect(cli.stdoutTail()).toBe('');
  expect(cli.stderrTail()).toContain('Prompt cannot be empty.');
  expect(model.requests()).toHaveLength(0);
});

test('kimi -p --file rejects an empty file before requesting the model', { timeout: 90_000 }, async ({ model, testHome }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));
  await writeFile(join(testHome.workspace, 'empty.txt'), '', 'utf8');

  const cli = startPrint(testHome, ['-p', '--file', 'empty.txt']);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(1);
  expect(cli.stdoutTail()).toBe('');
  expect(cli.stderrTail()).toContain('Prompt cannot be empty.');
  expect(model.requests()).toHaveLength(0);
});

test.for([
  { input: 'an unsupported output format', args: ['-p', 'hello', '--output-format', 'json'], error: "Allowed choices are text, stream-json" },
  { input: 'a conflicting permission option', args: ['-p', 'hello', '--yolo'], error: 'Cannot combine --prompt with --yolo.' },
  { input: 'an empty prompt', args: ['-p', ''], error: 'Prompt cannot be empty.' },
  { input: 'a bare -p flag', args: ['-p'], error: '--prompt requires inline text, --stdin, or --file.' },
  { input: '--stdin without prompt mode', args: ['--stdin'], error: '--stdin and --file are only supported in prompt mode.' },
  { input: '--file without prompt mode', args: ['--file', 'prompt.txt'], error: '--stdin and --file are only supported in prompt mode.' },
  { input: 'an inline prompt with --stdin', args: ['-p', 'hello', '--stdin'], error: 'Cannot combine an inline prompt with --stdin or --file.' },
  { input: 'an inline prompt with --file', args: ['-p', 'hello', '--file', 'prompt.txt'], error: 'Cannot combine an inline prompt with --stdin or --file.' },
  { input: '--stdin combined with --file', args: ['-p', '--stdin', '--file', 'prompt.txt'], error: 'Cannot combine --stdin with --file.' },
  { input: 'a missing prompt file', args: ['-p', '--file', 'missing-prompt.txt'], error: 'Failed to read prompt file "missing-prompt.txt"' },
])('kimi -p rejects $input before requesting the model', { timeout: 90_000 }, async ({ args, error }, { model, testHome }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

  const cli = startPrint(testHome, args);
  const exit = await exitOf(cli);

  expect(exit.code, cli.stderrTail()).toBe(1);
  expect(cli.stdoutTail()).toBe('');
  expect(cli.stderrTail()).toContain(error);
  expect(cli.stderrTail()).not.toContain('To resume this session:');
  expect(model.requests()).toHaveLength(0);
});
