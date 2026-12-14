import { readFileSync } from 'node:fs';

import type { Reporter } from '@playwright/test/reporter';

interface Timings {
  readonly groups: readonly string[];
  readonly followMs: Record<string, number>;
  readonly files: Record<string, (number | null)[]>;
}

export function shardFiles(
  platform: string, surface: string, files: readonly string[], total: number, mode: string,
  timings: Timings = JSON.parse(readFileSync(new URL('./shard-times.json', import.meta.url), 'utf8')),
): string[][] {
  if (!Number.isInteger(total) || total < 1 || files.length < total || new Set(files).size !== files.length) {
    throw new Error(`Invalid ${platform}/${surface} plan: ${files.length} files for ${total} shards`);
  }
  const column = timings.groups.indexOf(`${platform}/${surface}`);
  if (column < 0 || !['balanced', 'nightly'].includes(mode)) throw new Error(`Unknown shard plan: ${platform}/${surface}/${mode}`);
  const known = Object.values(timings.files).map(row => row[column]).filter((ms): ms is number => typeof ms === 'number').toSorted((a, b) => a - b);
  const fallback = known[Math.floor(known.length / 2)] ?? 1;
  const weights = files.map(file => {
    const sample = timings.files[file]?.[column];
    if (sample !== undefined && sample !== null && (!Number.isFinite(sample) || sample < 0)) throw new Error(`Invalid timing for ${file}`);
    const ms = sample === undefined ? fallback : Math.max(1, sample ?? 0);
    return { file, ms };
  }).toSorted((a, b) => b.ms - a.ms || (a.file < b.file ? -1 : 1));
  const loads = Array<number>(total).fill(0);
  const groups = Array.from({ length: total }, (): string[] => []);
  if (platform === 'darwin' && mode === 'nightly') {
    const cap = weights.reduce((sum, item) => sum + item.ms, 0) / total;
    const reserved = timings.followMs[surface] ?? 0;
    if (!Number.isFinite(reserved) || reserved < 0) throw new Error(`Invalid reservation for ${surface}`);
    loads[total - 1] = Math.min(cap, reserved);
  }
  let empty = total;
  for (const [position, { file, ms }] of weights.entries()) {
    const index = weights.length - position === empty ? groups.findIndex(group => !group.length) : loads.indexOf(Math.min(...loads));
    if (!groups[index]!.length) empty--;
    groups[index]!.push(file);
    loads[index] = loads[index]! + ms;
  }
  if (groups.some(group => group.length === 0)) throw new Error(`Empty ${surface} shard`);
  return groups.map(group => group.toSorted());
}

export default class Shards implements Reporter {
  async preprocess({ config, suite, testRun }: Parameters<NonNullable<Reporter['preprocess']>>[0]): Promise<void> {
    const mode = process.env['E2E_SHARD_MODE'];
    const shard = config.shard;
    if (!mode || !shard || shard.total === 1) return;
    const tests = suite.allTests();
    const files = tests.map(test => test.titlePath()[2]!.replaceAll('\\', '/'));
    const surface = tests[0]?.titlePath()[1];
    if (!surface || !tests.every(test => test.titlePath()[1] === surface || (surface === 'web' && test.titlePath()[1] === 'web-insecure'))) {
      throw new Error('Expected a single surface in a balanced shard');
    }
    const groups = shardFiles(process.platform, surface, [...new Set(files)], shard.total, mode);
    const selected = new Set(groups[shard.current - 1]);
    testRun.skipSharding();
    for (const [index, test] of tests.entries()) if (!selected.has(files[index]!)) testRun.exclude(test);
  }
}
