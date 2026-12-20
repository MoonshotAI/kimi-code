import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { changes, dependencies, revisions } from './changes.mjs';
import { digest, read } from './inventory.mjs';
import { plan } from './queue.mjs';

export function modulePriorities(queue) {
  const levels = new Map();
  for (const { file, tier } of queue) levels.set(file, Math.min(levels.get(file) ?? 3, tier));
  return [...levels].filter(([, level]) => level < 2);
}

export function readPriority(file) {
  if (!file) return new Map();
  try {
    const { checkout, levels } = read(file);
    if (checkout === process.env.GITHUB_SHA && levels.every(([path, tier]) => typeof path === 'string' && [0, 1].includes(tier))) return new Map(levels);
  } catch {
    console.warn('Advisory test order unavailable. Keeping the timed order.');
  }
  return new Map();
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { PR_BASE: base, PR_HEAD: head, GITHUB_SHA: checkout, GITHUB_STEP_SUMMARY: summary } = process.env;
  const event = revisions({ base, head, checkout });
  const diff = changes(event);
  const units = [...diff.files.keys()].filter(file => !file.startsWith('tests/e2e/') && /\.(?:test|integration|e2e|spec)\.[cm]?[jt]sx?$/.test(file))
    .map(file => ({ file }));
  const provisional = { base, units, e2e: [], problems: [] };
  const queue = plan(event, { ...provisional, digest: digest(provisional) }, diff, dependencies(diff, units));
  const levels = modulePriorities(queue.units);
  writeFileSync(process.argv[2], JSON.stringify({ checkout, levels }));
  if (process.argv[3] === '--summary' && summary) {
    appendFileSync(summary, '\n### 旧单测顺序预览\n\n父版 ' + base + '，head ' + head + '，检出 ' + checkout
      + '。优先文件 ' + levels.length + ' 份。仅在原分片内排序，独立汇总核对实际项目、用例和漏跑。\n');
  }
}
