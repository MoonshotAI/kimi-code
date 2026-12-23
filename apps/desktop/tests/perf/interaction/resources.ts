import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { childProcessTree } from '@moonshot-ai/testkit/fixtures';

const exec = promisify(execFile);

export async function resources(pid: number) {
  if (process.platform === 'win32') return null;
  const tree = await childProcessTree(pid);
  const { stdout } = await exec('ps', ['-p', String(pid), '-o', 'rss=', '-o', 'time=']);
  const [rss, cpu] = stdout.trim().split(/\s+/);
  if (!Number.isFinite(Number(rss)) || !cpu) throw new Error('Missing process resource measurements');
  return { rssKiB: Number(rss), cpuSeconds: cpu.split(':').reduce((total, part) => total * 60 + Number(part), 0), processes: tree.length };
}
