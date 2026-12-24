import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const GIT = 'C:\\Program Files\\Git';

it.runIf(process.platform === 'win32')('reports how Git Bash finds /tmp', async () => {
  const base = mkdtempSync(join(tmpdir(), 'msys-tmp-'));
  const root = join(base, 'git');
  const bin = join(root, 'usr', 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(root, 'etc'));
  for (const name of readdirSync(join(GIT, 'usr', 'bin'))) {
    if (name.endsWith('.dll') || ['bash.exe', 'sleep.exe', 'cygpath.exe', 'mount.exe'].includes(name)) copyFileSync(join(GIT, 'usr', 'bin', name), join(bin, name));
  }
  for (const name of ['fstab', 'nsswitch.conf']) copyFileSync(join(GIT, 'etc', name), join(root, 'etc', name));
  const bash = join(bin, 'bash.exe');
  const temp = (name: string): string => {
    const dir = join(base, name);
    mkdirSync(dir);
    return dir;
  };
  const env = (dir: string): NodeJS.ProcessEnv => ({ ...process.env, TEMP: dir, TMP: dir, TMPDIR: undefined, PATH: `${bin};${process.env['PATH'] ?? ''}` });
  const look = (dir: string): string => {
    const run = spawnSync(bash, ['-c', 'cygpath -w /tmp'], { env: env(dir), encoding: 'utf8' });
    return JSON.stringify({ status: run.status, out: run.stdout.replaceAll(base, '<base>'), err: run.stderr });
  };
  const report: string[] = [];
  const own = temp('own');
  report.push(`alone, own TEMP exists: ${look(own)}`);
  report.push(`alone, TEMP does not exist: ${look(join(base, 'missing'))}`);
  const first = temp('first');
  const holder = spawn(bash, ['-c', 'echo ready; exec sleep 60'], { env: env(first), stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = new Promise((resolve) => holder.once('close', resolve));
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  report.push(`another Bash is alive with TEMP=first: ${look(own)}`);
  rmSync(first, { recursive: true, force: true });
  report.push(`the same, after first is deleted: ${look(own)}`);
  holder.kill();
  await closed;
  report.push(`after that Bash ended: ${look(own)}`);
  writeFileSync(join(base, 'done'), '');
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  expect(report.join('\n')).toBe('');
}, 60_000);
