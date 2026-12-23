import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { createTestHome, listProcesses } from '../../packages/testkit/src/fixtures';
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
