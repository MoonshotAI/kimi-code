import { FileOwnerError, type ProcessEntry } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import type { DesktopShutdown } from '../support/desktop-shutdown';
import { selectedWindowsBash, WindowsDesktop, type DesktopCleanup } from '../support/windows-desktop';

const home = 'D:\\automation 测\\private-case';
const image = home + '\\user-data\\windows-bash\\' + 'a'.repeat(64) + '\\usr\\bin\\bash.exe';
const shell: ProcessEntry = { pid: 5804, parent: 55, started: '123450', command: 'bash -c very-secret-command', executable: image };
const locked = Object.assign(new Error('held'), { code: 'EPERM', path: image });
const exit: DesktopShutdown = {
  launch: 1, exitCode: 0, signal: null, exitMs: 110, pipesReleasedMs: 20_135,
  processCloseMs: 20_139, context: 'pending', contextMs: null, observedMs: 40_509,
};

function failedRemoval(reason: Error) {
  return {
    remove: async (notify?: (error: NodeJS.ErrnoException) => void) => {
      notify?.(locked);
      throw reason;
    },
  };
}

test('a shell outliving its parent keeps the identity captured before Stop', async () => {
  const launcher = { pid: 55, parent: process.pid, command: 'secret-launcher', started: '101' };
  let table = [launcher, shell];
  const tracker = new WindowsDesktop(home, async () => [{ pid: shell.pid, started: '123459' }], async () => table);
  await tracker.sample(1, 'before-stop', launcher.pid, 9);
  table = [shell];
  await tracker.sample(1, 'after-stop', launcher.pid, 9);
  tracker.listing(1, 'before-close')(table, []);
  tracker.observeExit(1, 'after-exit').onListing(table, []);
  const failure = new Error('unlink failed');
  let captured: DesktopCleanup | undefined;
  await expect(tracker.finish(() => tracker.remove(failedRemoval(failure), 1), [exit], async report => { captured = report; })).rejects.toBe(failure);
  expect(captured?.samples.map(sample => sample.shells[0]?.source)).toEqual(['tree', 'earlier', 'earlier', 'earlier', 'earlier']);
  expect(captured?.firstFailure).toMatchObject({ code: 'EPERM', status: 'queried', image: 'bash.exe', owners: [{ pid: 5804, started: '123459', observed: true }] });
  expect(captured).toMatchObject({ pending: [1], home: 'failed' });
  expect(JSON.stringify(captured)).not.toMatch(/very-secret|private-case|secret-launcher/);
});

test('a missing parent, a recycled PID and an unknown start time do not prove ancestry', () => {
  const tracker = new WindowsDesktop(home);
  tracker.listing(1, 'running')([shell], [shell]);
  tracker.listing(1, 'after-stop')([{ ...shell, started: '123460' }], []);
  tracker.listing(2, 'running')([{ ...shell, started: '0' }], [{ ...shell, started: '0' }]);
  tracker.listing(2, 'after-exit')([{ ...shell, pid: 123 }], []);
  expect(tracker.report([]).samples.map(sample => sample.shells[0]?.source)).toEqual(['tree', 'path', 'path', 'path']);
});

test('a program of the bundled shell that outlives the app is reported and stopped', async () => {
  const sleep: ProcessEntry = { ...shell, pid: 6100, parent: 4242, executable: image.replace('bash.exe', 'sleep.exe') };
  const stopped: number[] = [];
  const tracker = new WindowsDesktop(home, undefined, async () => [sleep], async (entries) => { stopped.push(...entries.map(entry => entry.pid)); });
  tracker.observeExit(1, 'after-exit').onListing([sleep], []);
  const left = await tracker.leftAfterExit(1, 0);
  expect(left).toContain('pid 6100 (parent 4242): sleep.exe');
  expect(left).not.toMatch(/very-secret|private-case/);
  expect(stopped).toEqual([6100]);
  expect(tracker.report([]).samples.map(sample => sample.phase)).toEqual(['after-exit', 'after-exit']);
});

test('a program of the bundled shell that exits by itself, or was never seen after the app exited, is not reported', async () => {
  let table: ProcessEntry[] = [shell];
  const stopped: number[] = [];
  const tracker = new WindowsDesktop(home, undefined, async () => table, async (entries) => { stopped.push(...entries.map(entry => entry.pid)); });
  tracker.listing(1, 'before-close')([shell], [shell]);
  expect(await tracker.leftAfterExit(1, 0)).toBeUndefined();
  tracker.observeExit(1, 'after-exit').onListing([shell], []);
  tracker.observeExit(2, 'after-exit').onListing([], []);
  expect(await tracker.leftAfterExit(2, 0)).toBeUndefined();
  table = [];
  expect(await tracker.leftAfterExit(1, 0)).toBeUndefined();
  expect(stopped).toEqual([]);
});

const idle: ProcessEntry = { ...shell, parent: 4242, activity: '156250 90' };
const second = { ...idle, pid: 6200 };

async function leftWith(first: readonly ProcessEntry[], later: (check: number) => readonly ProcessEntry[]) {
  const listingsBeforeSecondLook = 3;
  let listings = 0;
  const list = async () => {
    listings += 1;
    return listings <= listingsBeforeSecondLook ? first : later(listings - listingsBeforeSecondLook);
  };
  const stopped: number[] = [];
  const tracker = new WindowsDesktop(home, undefined, list, async (entries) => { stopped.push(...entries.map(entry => entry.pid)); }, 1);
  tracker.observeExit(1, 'after-exit').onListing(first, []);
  const left = await tracker.leftAfterExit(1, 0);
  return { left, stopped, idleShells: tracker.report([]).idleShells };
}

test('up to two idle shells left after the app exits are recorded and stopped, not reported', async () => {
  expect(await leftWith([idle], () => [idle])).toEqual({ left: undefined, stopped: [5804], idleShells: [{ launch: 1, pids: [5804] }] });
  expect(await leftWith([idle, second], () => [idle, second])).toEqual({ left: undefined, stopped: [5804, 6200], idleShells: [{ launch: 1, pids: [5804, 6200] }] });
});

test('an idle shell already known before the app closed is recorded the same way, unless another program is left or shells are held', async () => {
  const stopped: number[] = [];
  const tracker = new WindowsDesktop(home, undefined, async () => [idle, second], async (entries) => { stopped.push(...entries.map(entry => entry.pid)); }, 1);
  const { settle } = tracker.observeExit(1, 'after-exit', true);
  const program: ProcessEntry = { ...idle, pid: 7100, executable: 'C:\\node\\node.exe' };
  expect(await settle?.([idle])).toBe(true);
  expect(tracker.report([]).idleShells).toEqual([{ launch: 1, pids: [5804, 6200] }]);
  expect(stopped).toEqual([5804, 6200]);
  const tables = [[idle, program]];
  const withProgram = new WindowsDesktop(home, undefined, async () => tables.shift() ?? [idle], async () => {}, 1);
  expect(await withProgram.observeExit(1, 'after-exit', true).settle?.([idle, program])).toBe(false);
  expect(withProgram.report([]).idleShells).toBeUndefined();
  expect(tracker.observeExit(1, 'after-exit').settle).toBeUndefined();
});

for (const [what, afterStop, settled] of [
  ['exits once the idle shell using it is stopped is part of the same leftover', [], true],
  ['stays after the idle shell using it is stopped is still reported', ['console'], false],
] as const) {
  test(`a console host that ${what}`, async () => {
    const consoleHost: ProcessEntry = { pid: 7200, parent: 55, started: '123440', command: 'conhost.exe 0x4', executable: 'C:\\Windows\\system32\\conhost.exe', activity: '625000 2313' };
    let table: ProcessEntry[] = [consoleHost, idle];
    const tracker = new WindowsDesktop(home, undefined, async () => table, async () => { table = afterStop.map(() => consoleHost); }, 1);
    const { settle } = tracker.observeExit(1, 'after-exit', true);
    expect(await settle?.([consoleHost])).toBe(settled);
    expect(tracker.report([]).idleShells).toEqual(settled ? [{ launch: 1, pids: [5804] }] : undefined);
    table = [consoleHost];
    expect(await settle?.([consoleHost])).toBe(false);
  });
}

const worked = { ...idle, activity: '312500 90' };
const own: ProcessEntry = { pid: 7000, parent: idle.pid, started: '123460', command: 'node server.js', executable: 'C:\\node\\node.exe', activity: '0 0' };
const { activity: _activity, ...unmeasured } = idle;

for (const [what, first, later] of [
  ['a third idle shell', [idle, second, { ...idle, pid: 6300 }], undefined],
  ['another program of the bundled shell', [{ ...idle, executable: image.replace('bash.exe', 'sleep.exe') }], undefined],
  ['a shell that used the processor', [idle], (check: number) => [check === 5 ? worked : idle]],
  ['a shell that wrote a file without measurable processor time', [idle], (check: number) => [check === 5 ? { ...idle, activity: '156250 91' } : idle]],
  ['a shell that started a program of its own', [idle], (check: number) => (check === 3 ? [idle, own] : [idle])],
  ['a shell replaced by another one', [idle], () => [{ ...idle, pid: 6400 }]],
  ['a shell joined by another one', [idle], (check: number) => (check === 3 ? [idle, second] : [idle])],
  ['a shell whose activity is unknown', [unmeasured], undefined],
] as const) {
  test(`${what} left after the app exits is still reported`, async () => {
    const { left, idleShells } = await leftWith(first, later ?? (() => first));
    expect(left).toContain(`${first.length} process(es)`);
    expect(idleShells).toBeUndefined();
  });
}

test('only a bundled runtime in this isolated home counts, never a matching command line', () => {
  const tracker = new WindowsDesktop(home);
  const paths = [image.replace(home, home + '-other'), image.replace('usr', '..'), 'C:\\Git\\bin\\bash.exe', 'bash.exe', image.replace('bash.exe', 'bash.exe.old')];
  const rows = paths.map(executable => ({ ...shell, command: image, executable }));
  tracker.listing(1, 'running')(rows, rows);
  tracker.listing(1, 'after-stop')([{ ...shell, executable: image.toUpperCase() }], []);
  expect(tracker.report([]).samples.map(sample => sample.shells.length)).toEqual([0, 1]);
});

test('a recovered lock keeps its first observation, without leaking data or trusting a reused PID', async () => {
  let calls = 0;
  const tracker = new WindowsDesktop(home, async () => {
    calls++;
    return [{ pid: shell.pid, started: '123460' }];
  }, async () => [shell]);
  await tracker.remove({ remove: async notify => {
    notify?.(locked);
    notify?.(Object.assign(new Error('busy'), { code: 'EBUSY', path: image }));
  } }, 1);
  expect(calls).toBe(1);
  expect(tracker.report([])).toMatchObject({
    home: 'removed',
    firstFailure: { code: 'EPERM', status: 'queried', owners: [{ pid: 5804, observed: false }] },
  });
});

test('a file outside the test home is never sent to Restart Manager', async () => {
  let calls = 0;
  const tracker = new WindowsDesktop(home, async () => { calls++; return []; }, async () => []);
  await tracker.remove({ remove: async notify => notify?.(Object.assign(new Error('held'), { code: 'EPERM', path: image.replace(home, home + '2') })) }, 1);
  expect(calls).toBe(0);
  expect(tracker.report([]).firstFailure?.status).toBe('outside-home');
});

for (const status of ['unavailable', 'timeout', 'queried'] as const) {
  test(`the removal error survives a lock lookup with status ${status}`, async () => {
    const failure = new Error('unlink failed');
    const tracker = new WindowsDesktop(home, async () => {
      if (status === 'queried') return [];
      if (status === 'timeout') throw new FileOwnerError('query', 'timeout');
      throw new Error('secret-probe-output');
    }, async () => { throw new Error('private diagnostics'); });
    await expect(tracker.remove(failedRemoval(failure), 1)).rejects.toBe(failure);
    expect(tracker.report([])).toMatchObject({
      home: 'failed', samples: [{ phase: 'remove', unavailable: true }], firstFailure: { status, owners: [] },
    });
    expect(JSON.stringify(tracker.report([]))).not.toContain('secret');
  });
}

test('an unresolved close cannot turn green even after the directory was removed', async () => {
  const tracker = new WindowsDesktop(home);
  const reports: DesktopCleanup[] = [];
  const done = { ...exit, launch: 2, context: 'fulfilled' as const, contextMs: 20_598 };
  await expect(tracker.finish(() => tracker.remove({ remove: async () => {} }, 2), [exit, done], async report => { reports.push(report); }))
    .rejects.toThrow('still pending after pipe release on Desktop launch 1');
  expect(reports[0]).toMatchObject({ home: 'removed', pending: [1] });
});

test('a completed late close after releasing inherited pipes still passes', async () => {
  const tracker = new WindowsDesktop(home);
  await tracker.finish(() => tracker.remove({ remove: async () => {} }, 1),
    [{ ...exit, context: 'fulfilled', contextMs: 20_598 }], async report => {
      expect(report).toEqual({ home: 'removed', pending: [], samples: [] });
    });
});

test('cleanup evidence cannot replace an earlier failure even if attaching fails', async () => {
  const tracker = new WindowsDesktop(home);
  const primary = new Error('first failure');
  let captured: DesktopCleanup | undefined;
  await expect(tracker.finish(async () => { throw primary; }, [exit], async report => {
    captured = report;
    throw new Error('attachment unavailable');
  })).rejects.toBe(primary);
  expect(captured?.home).toBe('retained');
});

test('the Bash a Desktop launch selected is read from what that launch logged', () => {
  const launched = '[launch] version=2.11.0 packaged=false\n';
  const fallback = '[kimi-desktop] Windows Bash selected bundled=true source=fallback path="D:\\bash.exe"\n';
  const system = '[kimi-desktop] Windows Bash selected bundled=false source=system path="C:\\Git\\bin\\bash.exe"\n';
  expect(selectedWindowsBash(launched + fallback)).toBe(fallback.trimEnd());
  expect(selectedWindowsBash(launched + fallback + launched + '[startup] server-ready took=900ms\n')).toBeUndefined();
  expect(selectedWindowsBash(launched + fallback + launched + system)).toBe(system.trimEnd());
});
