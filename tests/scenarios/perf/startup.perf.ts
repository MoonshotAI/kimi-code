import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

import {
  createTestHome,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  repoPath,
  TestProcess,
  TIMEOUTS,
  writeKimiConfig,
  type NodeCommand,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PerfReport } from '../support/perf-metrics';
import { median, ratio } from '../support/perf-stats';

const STARTUP_LIMIT = 1.12;
const PATHS = ['version', 'print', 'web', 'acp'] as const;
type StartupPath = typeof PATHS[number];

interface StartupSide {
  readonly label: string;
  readonly command: NodeCommand;
  readonly home: TestHome;
}

async function bundleBytes(entry: string): Promise<number> {
  const files = [entry, join(dirname(entry), 'app.mjs')].filter((file) => existsSync(file));
  return (await Promise.all(files.map((file) => stat(file)))).reduce((total, file) => total + file.size, 0);
}

describe('startup performance against the last release', () => {
  const report = new PerfReport('startup');
  const homes: TestHome[] = [];
  let model: FakeModel | undefined;
  let current: StartupSide;
  let release: StartupSide;
  let releaseVersion = '';
  let rounds = 0;

  beforeAll(async () => {
    const entry = process.env['PERF_RELEASE_ENTRY'];
    if (entry === undefined || !isAbsolute(entry) || !existsSync(entry)) {
      throw new Error('PERF_RELEASE_ENTRY must be the absolute path to an installed release dist/main.mjs');
    }
    const currentEntry = repoPath('apps', 'kimi-code', 'dist', 'main.mjs');
    if (!existsSync(currentEntry)) throw new Error('Missing apps/kimi-code/dist/main.mjs; build it with pnpm --filter @moonshot-ai/kimi-code build');
    const manifest = JSON.parse(await readFile(join(dirname(dirname(entry)), 'package.json'), 'utf8')) as { readonly version?: unknown };
    if (typeof manifest.version !== 'string' || manifest.version.trim() === '') throw new Error(`The release package.json has no version: ${entry}`);
    releaseVersion = manifest.version;
    rounds = Number(process.env['PERF_STARTUP_ROUNDS'] ?? 5);
    if (!Number.isSafeInteger(rounds) || rounds < 1) throw new Error('PERF_STARTUP_ROUNDS must be a positive integer');
    model = createFakeModel({ checkPromptCache: false, checkRequests: false, checkMessages: false, checkCalls: false });
    await model.listen();
    for (const label of ['current', 'release']) {
      const home = await createTestHome(`perf-startup-${label}`);
      homes.push(home);
      await writeKimiConfig(home.dataDir, fakeModelConfig(model));
      const side = { label, home, command: label === 'current' ? kimiCliCommand('dist') : { entry } };
      if (label === 'current') current = side;
      else release = side;
    }
    report.add({
      name: 'cli.bundle_bytes', value: await bundleBytes(currentEntry), unit: 'bytes', kind: 'count',
      baseline: await bundleBytes(entry), labels: { against: releaseVersion },
    });
  });

  afterAll(async () => {
    const failures: unknown[] = [];
    for (const cleanup of [() => report.write(), () => model?.verify(), () => model?.close(), ...homes.map((home) => () => home.remove())]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Startup performance cleanup failed');
  });

  it.each(PATHS)('%s starts about as quickly as the last release', async (path) => {
    if (model === undefined) throw new Error('The startup fake model was not initialized');
    await measure(path, current, model);
    await measure(path, release, model);
    const samples = { current: [] as number[], release: [] as number[] };
    for (let round = 0; round < rounds; round += 1) {
      const order = round % 2 === 0 ? [current, release] : [release, current];
      for (const side of order) samples[side === current ? 'current' : 'release'].push(await measure(path, side, model));
    }
    const currentMs = median(samples.current);
    const releaseMs = median(samples.release);
    const growth = ratio(currentMs, releaseMs);
    const labels = { against: releaseVersion };
    report.add({ name: `startup.${path}.ms`, value: currentMs, unit: 'ms', kind: 'wallclock', baseline: releaseMs, labels });
    report.add({ name: `startup.${path}`, value: growth, unit: 'ratio', kind: 'ratio', baseline: 1, labels });
    expect(growth, `${path}: current median ${currentMs} ms, release ${releaseVersion} median ${releaseMs} ms, ratio ${growth}, limit ${STARTUP_LIMIT}`).toBeLessThanOrEqual(STARTUP_LIMIT);
  });
});

async function measure(path: StartupPath, side: StartupSide, model: FakeModel): Promise<number> {
  if (path === 'web') {
    const start = performance.now();
    const server = await KapProcess.start({ home: side.home, command: side.command });
    const elapsed = performance.now() - start;
    await server.close();
    return elapsed;
  }
  const before = model.requests().length;
  if (path === 'print') model.script(say('Ready.'));
  const args = { version: ['--version'], print: ['-p', 'Say ready.'], acp: ['acp'] }[path];
  const start = performance.now();
  const child = TestProcess.start({
    label: `${side.label} ${path}`,
    command: side.command,
    args,
    cwd: side.home.workspace,
    env: kimiCliEnv(side.home),
    logDir: side.home.root,
    fetchStubs: kimiServiceStubs(),
    stdin: path === 'acp',
  });
  try {
    if (path === 'version') return (await waitForExit(child)) - start;
    if (path === 'print') {
      const request = await model.waitForRequest((record) => record.index >= before && record.lane === 'main');
      const elapsed = request.receivedAt - start;
      await waitForExit(child);
      return elapsed;
    }
    await acpResponse(child, 1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    await acpResponse(child, 2, 'session/new', { cwd: side.home.workspace, mcpServers: [] });
    const elapsed = performance.now() - start;
    child.stdin.end();
    await waitForExit(child);
    return elapsed;
  } finally {
    await child.forceKill();
  }
}

async function acpResponse(child: TestProcess, id: number, method: string, params: Readonly<Record<string, unknown>>): Promise<void> {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  const line = await child.waitForLine((text) => {
    try {
      return (JSON.parse(text) as { readonly id?: unknown }).id === id;
    } catch {
      return false;
    }
  }, { description: `the ${method} response` });
  const response = JSON.parse(line) as { readonly error?: unknown; readonly result?: unknown };
  if (response.error !== undefined || response.result === undefined) throw new Error(`${child.label} ${method} failed: ${line}`);
}

async function waitForExit(child: TestProcess): Promise<number> {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void child.forceKill();
  }, TIMEOUTS.server);
  try {
    const exit = await child.closed;
    const end = performance.now();
    if (timedOut) throw new Error(`${child.label} did not exit within ${TIMEOUTS.server} ms\n${child.describe()}`);
    if (exit.code !== 0) throw new Error(`${child.label} exited with ${exit.code}\n${child.describe()}`);
    const blocked = await child.networkViolations();
    if (blocked.length > 0) throw new Error(`${child.label} tried to reach non-loopback addresses: ${blocked.join(', ')}`);
    return end;
  } finally {
    clearTimeout(timer);
  }
}
