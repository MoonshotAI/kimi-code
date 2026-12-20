import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

import { BaseSequencer } from 'vitest/node';

export const TIMINGS_FILE = new URL('./vitest-timings.json', import.meta.url);

export function parseTimings(text) {
  const timings = JSON.parse(text);
  const valid = (value) => Number.isFinite(value) && value >= 0;
  if (!valid(timings?.defaultMs)) throw new Error('vitest-timings.json: defaultMs must be a non-negative number');
  if (typeof timings.files !== 'object' || timings.files === null) throw new Error('vitest-timings.json: files must be an object');
  for (const [key, value] of Object.entries(timings.files)) {
    if (!valid(value)) throw new Error(`vitest-timings.json: ${key} must map to a non-negative number`);
  }
  return timings;
}

export function timingKey(projectName, projectRoot, moduleId) {
  return `${projectName} ${relative(projectRoot, moduleId).split(sep).join('/')}`;
}

export function estimateCost(timings, key) {
  return Object.hasOwn(timings.files, key) ? timings.files[key] : timings.defaultMs;
}

export function byCost(a, b) {
  if (a.cost !== b.cost) return b.cost - a.cost;
  if (a.key === b.key) return 0;
  return a.key < b.key ? -1 : 1;
}

export function planShards(entries, count) {
  const loads = Array.from({ length: count }, () => 0);
  const shards = Array.from({ length: count }, () => []);
  const order = entries.map((entry, index) => ({ ...entry, index })).toSorted(byCost);
  for (const entry of order) {
    const lightest = loads.indexOf(Math.min(...loads));
    shards[lightest].push(entry.index);
    loads[lightest] += entry.cost;
  }
  return shards;
}

export class TimedSequencer extends BaseSequencer {
  #timings;

  constructor(ctx, timings) {
    super(ctx);
    this.#timings = timings;
  }

  async shard(files) {
    const { index, count } = this.ctx.config.shard;
    const entries = this.#entries(files);
    return planShards(entries, count)[index - 1].map((position) => files[position]);
  }

  async sort(files) {
    // oxlint-disable-next-line unicorn/no-array-sort -- Vitest's sequencer API names this method sort; it is not Array#sort
    if (!this.ctx.config.shard) return super.sort(files);
    let priorities;
    if (process.env.TEST_PRIORITY) {
      try {
        const { readPriority } = await import('./test-infra/receipts/priority.mjs');
        priorities = readPriority(process.env.TEST_PRIORITY);
      } catch {
        console.warn('Advisory policy unavailable. Keeping the timed order.');
      }
    }
    const entries = this.#entries(files).map((entry, index) => ({
      ...entry, spec: files[index],
      tier: priorities?.get(relative(process.cwd(), files[index].moduleId).split(sep).join('/')) ?? 2,
    }));
    return entries
      .toSorted((a, b) => a.spec.project.config.sequence.groupOrder - b.spec.project.config.sequence.groupOrder || a.tier - b.tier || byCost(a, b))
      .map((entry) => entry.spec);
  }

  #entries(files) {
    this.#timings ??= parseTimings(readFileSync(TIMINGS_FILE, 'utf8'));
    return files.map((spec) => {
      const key = timingKey(spec.project.name, spec.project.config.root, spec.moduleId);
      return { key, cost: estimateCost(this.#timings, key) };
    });
  }
}
