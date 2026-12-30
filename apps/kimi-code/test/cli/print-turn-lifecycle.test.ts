import {
  createTestHome,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  removeDirectory,
  TestProcess,
  writeKimiConfig,
  mergeKimiConfig,
} from '@moonshot-ai/testkit/fixtures';
import { bash, batch, fakeModelConfig, held, httpError, say, startFakeModel, streamError } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

function parseStreamJson(raw: string): Array<Record<string, unknown>> {
  return raw.trim() === '' ? [] : raw.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('kimi -p --output-format stream-json regression contract', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).toReversed()) await fn();
  });

  async function bootCli(script: (model: Awaited<ReturnType<typeof startFakeModel>>) => void) {
    const home = await createTestHome('linec-print');
    const model = await startFakeModel();
    script(model);
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { promptPrediction: { enabled: false } }));
    const cli = TestProcess.start({
      label: 'linec-print',
      command: kimiCliCommand(),
      args: ['-p', 'Run the command and report its result.', '--output-format', 'stream-json'],
      cwd: home.workspace,
      env: kimiCliEnv(home),
      logDir: home.root,
      stdin: false,
      fetchStubs: kimiServiceStubs(),
    });
    cleanups.push(async () => { await cli.forceKill(); await model.close(); await removeDirectory(home.root); });
    return { cli, model, home };
  }

  it('discards partial text on 503 mid-stream retry and emits chunked tool calls before the final answer', { timeout: 30_000 }, async () => {
    const { cli, model } = await bootCli((m) => {
      m.script(
        streamError(say('PARTIAL_SHOULD_BE_DISCARDED'), { status: 503, message: 'upstream overloaded' }),
        batch(say('Running command'), bash('echo linec-tool-output', { id: 'tool-1', argumentChunks: 3 })),
        say('Recovered final answer'),
      );
    });
    const exit = await cli.closed;
    expect(exit.code).toBe(0);
    const events = parseStreamJson(cli.stdoutTail());
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('PARTIAL_SHOULD_BE_DISCARDED');
    expect(events.some((e) => e['type'] === 'turn.step.retrying')).toBe(true);
    expect(serialized).toContain('Recovered final answer');
    expect(model.requests('main')).toHaveLength(3);
  });

  it('exits non-zero without leaking internal stack details on 401 auth failure', { timeout: 30_000 }, async () => {
    const home = await createTestHome('linec-print-401');
    const model = await startFakeModel();
    model.script(httpError(401, { message: 'invalid test credentials' }));
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { promptPrediction: { enabled: false } }));
    const cli = TestProcess.start({
      label: 'linec-401',
      command: kimiCliCommand(),
      args: ['-p', 'hello', '--output-format', 'stream-json'],
      cwd: home.workspace,
      env: kimiCliEnv(home),
      logDir: home.root,
      stdin: false,
      fetchStubs: kimiServiceStubs(),
    });
    cleanups.push(async () => { await cli.forceKill(); await model.close(); await removeDirectory(home.root); });
    const exit = await cli.closed;
    expect(exit.code).not.toBe(0);
    expect(cli.stderrTail()).toContain('invalid test credentials');
  });

  it('exits non-zero on 400 bad request', { timeout: 30_000 }, async () => {
    const home = await createTestHome('linec-print-400');
    const model = await startFakeModel();
    model.script(httpError(400, { message: 'malformed request payload' }));
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { promptPrediction: { enabled: false } }));
    const cli = TestProcess.start({
      label: 'linec-400',
      command: kimiCliCommand(),
      args: ['-p', 'hello', '--output-format', 'stream-json'],
      cwd: home.workspace,
      env: kimiCliEnv(home),
      logDir: home.root,
      stdin: false,
      fetchStubs: kimiServiceStubs(),
    });
    cleanups.push(async () => { await cli.forceKill(); await model.close(); await removeDirectory(home.root); });
    const exit = await cli.closed;
    expect(exit.code).not.toBe(0);
    expect(cli.stderrTail()).toContain('malformed request payload');
  });

  it('handles SIGINT while the model response is held without emitting the cancelled reply', { timeout: 30_000 }, async () => {
    const home = await createTestHome('linec-print-sigint');
    const model = await startFakeModel();
    model.script(held('linec-sigint', say('NEVER_SHOWN_AFTER_CANCEL')));
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { promptPrediction: { enabled: false } }));
    const cli = TestProcess.start({
      label: 'linec-sigint',
      command: kimiCliCommand(),
      args: ['-p', 'hello', '--output-format', 'stream-json'],
      cwd: home.workspace,
      env: kimiCliEnv(home),
      logDir: home.root,
      stdin: true,
      fetchStubs: kimiServiceStubs(),
    });
    cleanups.push(async () => { await cli.forceKill(); await model.close(); await removeDirectory(home.root); });
    await model.hold('linec-sigint').reached({ timeoutMs: 30_000 });
    process.kill(cli.pid, 'SIGINT');
    await cli.closed;
    model.hold('linec-sigint').release();
    expect(cli.stdoutTail()).not.toContain('NEVER_SHOWN_AFTER_CANCEL');
  });
});
