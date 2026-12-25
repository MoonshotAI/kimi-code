import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

export async function reportLeftovers(mark: string): Promise<void> {
  if (process.platform !== 'win32') return;
  await sleep(3000);
  const run = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "Name='bash.exe' or Name='sh.exe'" | Where-Object { $_.CommandLine -like '*${mark};*' } | ForEach-Object { "$($_.ProcessId) parent=$($_.ParentProcessId) started=$($_.CreationDate.ToString('HH:mm:ss')) $($_.CommandLine)" }`,
  ], { encoding: 'utf8', windowsHide: true });
  const lines = run.stdout.split(/\r?\n/).filter(Boolean);
  process.stderr.write(`PROBE ${new Date().toISOString()} ${mark} status=${run.status} left=${lines.length} ${lines.join(' || ').slice(0, 1500)}\n`);
}
