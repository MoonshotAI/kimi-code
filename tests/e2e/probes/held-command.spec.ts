import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { gate, trackProcesses, type ProcessEntry } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import { ShutdownObserver, type DesktopShutdown } from '../support/desktop-shutdown';
import { HeldCommand } from '../support/held-command';
import { recordProblems, renderMarkdown, type RunRecord } from '../support/run-record';

const self: ProcessEntry = { pid: process.pid, parent: 1, started: '100', command: 'runner' };
const desktop: ProcessEntry = { pid: process.pid + 1, parent: process.pid, started: '200', command: 'application' };
const shell: ProcessEntry = {
  pid: process.pid + 2, parent: 1, started: '300',
  executable: 'D:\\home\\user-data\\windows-bash\\runtime\\usr\\bin\\sh.exe',
  command: 'sh linger.sh',
};
const sleep: ProcessEntry = { pid: process.pid + 3, parent: shell.pid, started: '301', command: 'sleep 1' };

async function fixture() {
  const path = test.info().outputPath('workspace', 'hold');
  await mkdir(dirname(path), { recursive: true });
  const stopped: number[] = [];
  let sample: (timeoutMs?: number) => Promise<readonly ProcessEntry[]> = async () => [self];
  const command = new HeldCommand(path, timeoutMs => sample(timeoutMs), async entries => {
    stopped.push(...entries.map(entry => entry.pid));
  });
  await command.create();
  const root = { ...shell, command: 'sh linger.sh "' + command.marker + '"' };
  const receipt = (status = 0, id = command.marker) => writeFile(path + '.exit', id + ' ' + status + '\n');
  return {
    path, stopped, command, root, receipt,
    sampleWith: (probe: typeof sample) => { sample = probe; },
    exit: () => command.releaseOnExit(Promise.resolve(performance.now()), 0),
  };
}

test('the actual exit releases the hold while Playwright is still waiting for inherited pipes', async () => {
  const { command, root, path, receipt, sampleWith, stopped } = await fixture();
  const processExit = gate();
  const pipesClosed = gate();
  const listed = gate();
  const shutdown = new ShutdownObserver(1, () => pipesClosed.wait());
  command.capture([self, desktop, root, sleep]);
  const verified = command.releaseOnExit(processExit.wait().then(() => performance.now()));
  sampleWith(async () => {
    listed.open();
    await receipt();
    return [self];
  });
  await Promise.resolve();
  expect(await readFile(path, 'utf8')).toBe(command.marker + '\n');
  expect(listed.isOpen).toBe(false);
  shutdown.exited(0, null);
  processExit.open();
  await listed.wait();
  expect(existsSync(path)).toBe(false);
  expect(shutdown.settled).toBe(false);
  pipesClosed.open();
  shutdown.processClosed();
  const result = await verified;
  expect(result.problems).toEqual([]);
  expect(result.evidence).toMatchObject({ pid: root.pid, started: root.started, exitCode: 0 });
  expect(result.evidence.verifiedAfterExitMs).toBeGreaterThanOrEqual(result.evidence.releasedAfterExitMs!);
  expect(await command.collect(0)).toBe(result);
  expect((await shutdown.finish()).evidence).toMatchObject({ context: 'fulfilled', pipesReleasedMs: null });
  expect(stopped).toEqual([]);
});

test('an early Playwright rejection keeps the command held until a nonzero process exit', async () => {
  const { command, root, path, sampleWith, receipt } = await fixture();
  const processExit = gate();
  const shutdown = new ShutdownObserver(1, async () => { throw new Error('context refused'); });
  command.capture([self, root]);
  const released = command.releaseOnExit(processExit.wait().then(() => performance.now()));
  await Promise.resolve();
  expect(shutdown.settled).toBe(true);
  expect(existsSync(path)).toBe(true);
  sampleWith(async () => {
    await receipt(17);
    return [self];
  });
  shutdown.exited(19, null);
  processExit.open();
  expect((await released).problems.join(' ')).toContain('code 17');
  expect(await shutdown.finish()).toMatchObject({
    evidence: { exitCode: 19, context: 'rejected' }, problem: expect.stringContaining('context refused'),
  });
});

test('a short-lived orphan can finish naturally while a PID reused by another process is left alone', async () => {
  const { command, root, stopped, sampleWith, receipt } = await fixture();
  command.capture([self, root, sleep]);
  let sample = 0;
  sampleWith(async () => {
    sample++;
    if (sample === 1) return [self, root, { ...sleep, parent: 1 }];
    await receipt();
    return [self, { ...shell, started: '400' }];
  });
  const result = await command.releaseOnExit(Promise.resolve(performance.now()));
  expect(result.problems).toEqual([]);
  expect(sample).toBe(2);
  expect(stopped).toEqual([]);
});

test('a process whose command line disappears during exit still has to leave the process table', async () => {
  const { command, root, sampleWith, receipt, stopped } = await fixture();
  command.capture([self, root]);
  let sample = 0;
  sampleWith(async () => {
    sample++;
    if (sample === 1) {
      await receipt();
      return [self, { ...root, command: '(sh)' }];
    }
    return [self];
  });
  const result = await command.releaseOnExit(Promise.resolve(performance.now()));
  expect(result.problems).toEqual([]);
  expect(sample).toBe(2);
  expect(stopped).toEqual([]);
});

test('directory removal and an empty former tree cannot prove that the detached command stopped', async () => {
  const { command, root, path, stopped, sampleWith, exit } = await fixture();
  command.capture([self, desktop, root, sleep]);
  const outside = [self, root, { ...sleep, parent: 1 }];
  expect(trackProcesses([desktop])(outside)).toEqual([]);
  sampleWith(async () => {
    await rm(dirname(path), { recursive: true, force: true });
    return outside;
  });
  const result = await exit();
  expect(existsSync(dirname(path))).toBe(false);
  expect(result.problems.join(' ')).toContain('live processes');
  expect(result.evidence.verifiedAfterExitMs).toBeNull();
  expect(stopped).toEqual([root.pid, sleep.pid]);
});

test('a receipt and PID reuse cannot conceal a still-running descendant or authorize stopping its replacement', async () => {
  const { command, root, stopped, sampleWith, receipt, exit } = await fixture();
  command.capture([self, root, sleep]);
  let first = true;
  sampleWith(async () => {
    if (first) {
      first = false;
      await receipt();
      return [self, { ...sleep, parent: 1 }];
    }
    return [self, { ...sleep, parent: 1, started: '402' }];
  });
  expect((await exit()).problems.join(' ')).toContain('live processes');
  expect(stopped).toEqual([]);
});

test('an exhausted listing budget still cleans up a confirmed survivor and retains the sampling failure', async () => {
  const { command, root, sampleWith, exit, stopped } = await fixture();
  command.capture([self, root]);
  sampleWith(async (timeoutMs) => {
    if (timeoutMs === 1) throw new Error('listing timed out');
    return [self, root];
  });
  const result = await exit();
  expect(result.problems.join(' ')).toContain('sampling failed');
  expect(result.evidence.verifiedAfterExitMs).toBeNull();
  expect(stopped).toEqual([root.pid]);
});

test('an exec by a tracked descendant cannot hide its subsequently reparented child', async () => {
  const { command, root, sampleWith, receipt, stopped } = await fixture();
  command.capture([self, root, sleep]);
  const replacement = { ...sleep, command: 'worker', parent: 1 };
  const child = { ...sleep, pid: sleep.pid + 1, parent: sleep.pid, started: '400' };
  let sample = 0;
  sampleWith(async () => {
    sample++;
    if (sample === 1) {
      await receipt();
      return [self, replacement, child];
    }
    if (sample === 2) return [self, { ...child, parent: 1 }];
    return [self];
  });
  const result = await command.releaseOnExit(Promise.resolve(performance.now()));
  expect(result.problems).toEqual([]);
  expect(sample).toBe(3);
  expect(stopped).toEqual([]);
});

for (const state of ['attached', 'orphaned'] as const) {
  test('an ' + state + ' worker with a different command cannot grant kill authority to its child', async () => {
    const { command, root, sampleWith, stopped, exit } = await fixture();
    command.capture([self, root, sleep]);
    const replacement = { ...sleep, parent: state === 'attached' ? root.pid : 1, command: 'new worker' };
    const child = { ...sleep, pid: sleep.pid + 1, parent: sleep.pid, started: '400' };
    sampleWith(async timeoutMs => timeoutMs === 1
      ? [self, root, replacement, child]
      : [self, { ...child, parent: 1 }]);
    const result = await exit();
    expect(result.problems.join(' ')).toContain('Cannot safely stop');
    expect(result.evidence.verifiedAfterExitMs).toBeNull();
    expect(stopped).toEqual([]);
  });
}

test('a clean final sample cannot convert a failed observation into a verified exit', async () => {
  const { command, root, sampleWith, stopped, receipt, exit } = await fixture();
  command.capture([self, root]);
  sampleWith(async timeoutMs => {
    if (timeoutMs === 1) throw new Error('unavailable');
    await receipt();
    return [self];
  });
  const result = await exit();
  expect(result.problems.join(' ')).toContain('sampling failed');
  expect(result.evidence.verifiedAfterExitMs).toBeNull();
  expect(stopped).toEqual([]);
});

test('neither an executable path nor an ambiguous or unknown identity grants ownership', async () => {
  const { command, root, stopped, exit } = await fixture();
  for (const rows of [[shell], [{ ...root, started: '0' }], [root, { ...root, pid: root.pid + 5 }]]) {
    expect(() => command.capture([self, ...rows])).toThrow('unique');
  }
  expect((await exit()).problems.join(' ')).toContain('no verified identity');
  expect(stopped).toEqual([]);
});

test('leaving a hold without an observed process exit fails even if cleanup can release it', async () => {
  const { command, root, sampleWith, receipt } = await fixture();
  command.capture([self, root]);
  sampleWith(async () => {
    await receipt();
    return [self];
  });
  expect((await command.collect(0)).problems.join(' ')).toContain('exit was not observed');
});

test('premature completion and a replaced hold both fail with a matching receipt', async () => {
  const { command, root, path, receipt, exit } = await fixture();
  command.capture([self, root]);
  await writeFile(path, 'changed');
  await receipt();
  const result = await exit();
  expect(result.problems.join(' ')).toContain('before release');
  expect(result.problems.join(' ')).toContain('hold changed');
});

for (const failure of ['unavailable', 'incomplete', 'unknown start', 'different marker', 'missing receipt', 'different receipt'] as const) {
  test('refuses to certify a clean exit with ' + failure, async () => {
    const { command, root, stopped, exit, sampleWith, receipt } = await fixture();
    command.capture([self, root]);
    sampleWith(async () => {
      if (failure === 'unavailable') throw new Error('private query details');
      if (failure === 'incomplete') return [];
      if (failure === 'unknown start') return [self, { ...root, started: '0' }];
      if (failure === 'different marker') return [self, shell];
      if (failure === 'different receipt') await receipt(0, 'unrelated');
      return [self];
    });
    const result = await exit();
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.evidence.verifiedAfterExitMs).toBeNull();
    expect(JSON.stringify(result)).not.toContain(command.marker);
    expect(JSON.stringify(result)).not.toContain('private query details');
    expect(stopped).toEqual([]);
  });
}

test('a passing record requires a complete matching exit for every declared background command', () => {
  const proof = { pid: shell.pid, started: shell.started, exitCode: 0, releasedAfterExitMs: 3, verifiedAfterExitMs: 101 };
  const shutdown: DesktopShutdown = {
    launch: 1, exitMs: 99, exitCode: 0, signal: null, processCloseMs: 190, pipesReleasedMs: null,
    context: 'fulfilled', contextMs: 190, observedMs: 210, background: [proof],
  };
  const record: RunRecord = {
    schema: 1,
    case: {
      id: 'waitIdle', file: 'self-test/wait-idle.spec.ts', title: 'check cleanup', line: 1,
      project: 'desktop', surface: 'desktop', platform: 'win32', variant: null, intent: null, source: null, notes: null,
    },
    run: { commit: null, pr: null, event: 'local', runId: null, runAttempt: null, job: null, shard: null, rerun: false },
    attempt: { status: 'passed', startedAt: new Date().toISOString(), durationMs: 500, retry: 0, repeat: 0, worker: 0 },
    steps: [], model: [], setup: {}, desktopCommands: 1, disk: [], closing: { ran: true, problems: [] },
    media: [], logs: [], metrics: [], problems: [], failure: null, desktopShutdown: [shutdown],
    desktopCleanup: { home: 'removed', pending: [], samples: [] },
  };
  expect(recordProblems(record)).toEqual([]);
  expect(renderMarkdown(record)).toContain('101 ms');
  expect(recordProblems({ ...record, desktopShutdown: [] }).join(' ')).toContain('background');
  expect(recordProblems({ ...record, desktopShutdown: [{ ...shutdown, pipesReleasedMs: 100 }] }).join(' ')).toContain('background');
  for (const background of [[], [proof, proof], [{ ...proof, started: '0' }], [{ ...proof, exitCode: 19 }],
    [{ ...proof, verifiedAfterExitMs: null }], [{ ...proof, verifiedAfterExitMs: 2 }]]) {
    expect(recordProblems({ ...record, desktopShutdown: [{ ...shutdown, background }] }).join(' ')).toContain('background');
  }
});
