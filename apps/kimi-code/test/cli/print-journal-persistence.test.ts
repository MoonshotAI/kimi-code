import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  TestProcess,
  type ProcessExit,
  TIMEOUTS,
  writeKimiConfig,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { bash, fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

function startPrint(testHome: TestHome, args: readonly string[]): TestProcess {
  const cli = TestProcess.start({
    label: 'kimi -p journal persistence',
    command: kimiCliCommand(),
    args: [...args, '--output-format', 'stream-json'],
    cwd: testHome.workspace,
    env: kimiCliEnv(testHome),
    logDir: testHome.root,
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
  return stdout.slice(0, -1).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

function findNamedFiles(dir: string, name: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...findNamedFiles(full, name));
    else if (entry.name === name) found.push(full);
  }
  return found;
}

function mainWirePaths(homeDir: string): string[] {
  return findNamedFiles(join(homeDir, 'sessions'), 'wire.jsonl')
    .filter((file) => file.endsWith(join('agents', 'main', 'wire.jsonl')));
}

function diskToolOutputs(wirePath: string): string[] {
  const outputs: string[] = [];
  for (const line of readFileSync(wirePath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const record = JSON.parse(line) as {
      readonly type?: string;
      readonly event?: { readonly type?: string; readonly result?: { readonly output?: string } };
    };
    if (record.type === 'context.append_loop_event' && record.event?.type === 'tool.result') {
      outputs.push(record.event.result?.output ?? '');
    }
  }
  return outputs;
}

test('kimi -p saves every record and restores full context when only journal metadata changes', { timeout: TIMEOUTS.server * 4 }, async ({ model, testHome }) => {
  const markers = ['alpha', 'beta', 'gamma', 'delta'].map((name) => `fixture_${name}_output`);
  model.script(
    bash('echo fixture_alpha_output'),
    bash('echo fixture_beta_output'),
    bash('echo fixture_gamma_output'),
    bash('echo fixture_delta_output'),
    say('All four fixture steps ran.'),
    say('OK'),
  );
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo' });

  let metadataWrites = 0;
  let toggle = false;
  const churn = setInterval(() => {
    for (const file of findNamedFiles(join(testHome.dataDir, 'sessions'), 'wire.jsonl')) {
      try {
        toggle = !toggle;
        chmodSync(file, toggle ? 0o640 : 0o600);
        metadataWrites += 1;
      } catch {}
    }
  }, 15);

  const first = startPrint(testHome, ['-p', 'Run the four fixture steps.']);
  let firstExit: ProcessExit;
  try {
    firstExit = await exitOf(first);
  } finally {
    clearInterval(churn);
  }

  expect(firstExit.code, first.stderrTail()).toBe(0);
  expect(metadataWrites).toBeGreaterThan(0);

  const sessionId = String(records(first).at(-1)!['session_id']);
  const mainWires = mainWirePaths(testHome.dataDir);
  expect(mainWires).toHaveLength(1);
  const persistedOutputs = diskToolOutputs(mainWires[0]!);
  for (const marker of markers) {
    expect(persistedOutputs.some((text) => text.includes(marker)), `missing persisted tool output ${marker}`).toBe(true);
  }

  const resumed = startPrint(testHome, ['-S', sessionId, '-p', 'Reply OK.']);
  expect((await exitOf(resumed)).code, resumed.stderrTail()).toBe(0);

  const resumeRequest = model.requests('main')[5];
  expect(resumeRequest).toBeDefined();
  const restoredTools = resumeRequest!.texts('tool');
  for (const marker of markers) {
    expect(restoredTools.some((text) => text.includes(marker)), `missing restored tool output ${marker}`).toBe(true);
  }
});

test('kimi -p exits non-zero and reports unsaved records when the write guard declines them until close', { timeout: TIMEOUTS.server * 3 }, async ({ model, testHome }) => {
  model.script(
    bash('echo fixture_alpha_output'),
    held('second-step', bash('echo fixture_beta_output')),
    bash('echo fixture_gamma_output'),
    say('Finished despite lock loss.'),
  );
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo' });

  const first = startPrint(testHome, ['-p', 'Run the fixture steps.']);
  try {
    await model.hold('second-step').reached({ timeoutMs: TIMEOUTS.server });
    const lockDir = join(testHome.dataDir, 'locks', 'sessions');
    const lockFile = readdirSync(lockDir).find((name) => name.endsWith('.lock'));
    expect(lockFile).toBeDefined();
    const lockPath = join(lockDir, lockFile!);
    const holder = JSON.parse(readFileSync(lockPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(lockPath, JSON.stringify({
      ...holder,
      token: `${process.pid}:fixture-external-lock`,
      pid: process.pid,
      startedAt: Date.now(),
    }));
    model.hold('second-step').release();

    const exit = await exitOf(first);
    expect(exit.code, first.stderrTail()).not.toBe(0);
    expect(first.stderrTail()).toContain('Session history was not fully saved');

    const mainWires = mainWirePaths(testHome.dataDir);
    expect(mainWires).toHaveLength(1);
    expect(diskToolOutputs(mainWires[0]!).length).toBeLessThan(3);
  } finally {
    model.hold('second-step').release();
  }
});
