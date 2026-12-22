import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { createGitRepository, createTestHome, listProcesses, runGit } from '../../packages/testkit/src/fixtures';
import { describeHeldDirectory, undeletedDirectory } from '../../tests/e2e/support/held-directory';
import { WindowsDesktop } from '../../tests/e2e/support/windows-desktop';

it.runIf(process.platform === 'win32')('identifies the owner of an actual Windows lock on the first failed removal', async () => {
  const home = await createTestHome('file-owner');
  const path = join(home.workspace, "owner's file 测.txt");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '$f = [IO.File]::Open($env:TESTKIT_HOLD, "Create", "ReadWrite", "None")',
    'try { [Console]::WriteLine("locked"); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }',
  ].join('; ');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    env: { ...process.env, TESTKIT_HOLD: path }, windowsHide: true, stdio: 'pipe',
  });
  const closed = once(child, 'close');
  try {
    const message = await Promise.race([once(child.stdout, 'data'), closed]);
    expect(String(message[0])).toContain('locked');
    const holder = (await listProcesses()).find(entry => entry.pid === child.pid);
    expect(holder?.executable?.toLowerCase()).toMatch(/powershell\.exe$/);
    const tracker = new WindowsDesktop(home.root);
    await expect(tracker.remove(home, 1)).rejects.toThrow(path);
    const report = tracker.report([]);
    expect(report.home).toBe('failed');
    expect(report.samples.filter(sample => sample.phase === 'remove')).toHaveLength(1);
    expect(report.firstFailure?.status, JSON.stringify(report.firstFailure)).toBe('queried');
    const observed = report.firstFailure?.owners.find(entry => entry.pid === child.pid);
    expect(observed).toBeDefined();
    expect(observed?.observed).toBe(false);
    expect(BigInt(observed!.started) / 10n).toBe(BigInt(holder!.started) / 10n);
  } finally {
    child.stdin.end('\n');
    await closed;
    await home.remove();
  }
});

it.runIf(process.platform === 'win32')('names the process whose current directory keeps git from removing a worktree', async () => {
  const home = await createTestHome('held-directory');
  const checkout = join(home.root, 'checkout');
  const repository = await createGitRepository(home.workspace);
  await runGit(repository, ['worktree', 'add', '-q', checkout]);
  const child = spawn(process.execPath, ['-e', "process.stdin.resume(); console.log('ready')"], { cwd: checkout, windowsHide: true, stdio: 'pipe' });
  const closed = once(child, 'close');
  try {
    const message = await Promise.race([once(child.stdout, 'data'), closed]);
    expect(String(message[0])).toContain('ready');
    const error: unknown = await runGit(repository, ['worktree', 'remove', checkout]).then(() => undefined, (problem: unknown) => problem);
    const path = undeletedDirectory(error);
    expect(path, String(error)).toBeDefined();
    const report = await describeHeldDirectory(path!);
    expect(report.holders).toEqual([{ pid: child.pid, started: expect.stringMatching(/^[1-9]\d*$/), image: 'node', cwd: checkout }]);
    expect(report.left).toEqual([]);
    expect(report.processes).toContainEqual(expect.objectContaining({ pid: child.pid, parent: process.pid }));
  } finally {
    child.stdin.end();
    await closed;
    await home.remove();
  }
});
