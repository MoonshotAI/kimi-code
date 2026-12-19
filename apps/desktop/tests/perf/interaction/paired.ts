import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import { PerfReport } from '../../../../../tests/scenarios/support/perf-metrics';
import { median } from '../../../../../tests/scenarios/support/perf-stats';

import { compare, orders, type Limit, type Side } from './compare';
import { current } from './fixture';

interface Sample {
  readonly durations: Record<string, number>;
  readonly details?: unknown;
  readonly counters?: Readonly<Record<string, number>>;
}

const samples = process.env['PERF_SAMPLES_DIR'];

async function save(name: string, value: unknown) {
  if (!samples) return;
  await mkdir(samples, { recursive: true });
  await writeFile(join(samples, `${name}.json`), JSON.stringify(value));
}

async function fingerprint(entry: string) {
  if (!isAbsolute(entry)) throw new Error('Use an absolute path to a built CLI');
  return createHash('sha256').update(await readFile(entry)).digest('hex');
}

export async function paired(name: string, limits: Readonly<Record<string, Limit>>, measure: (entry: string, side: Side) => Promise<Sample>) {
  const reference = process.env['PERF_REFERENCE_ENTRY'];
  const candidate = process.env['PERF_CANDIDATE_ENTRY'] ?? current;
  const mode = process.env['PERF_MODE'] ?? 'compare';
  if (mode === 'smoke') {
    if (process.env['CI']) throw new Error('A local smoke sample cannot stand in for a CI comparison');
    const sample = await measure(candidate, 'candidate');
    process.stdout.write(`Smoke only: ${name} ${JSON.stringify(sample.durations)}\n`);
    await save(`${name}-smoke`, sample);
    return;
  }
  if (mode !== 'compare' && mode !== 'self') throw new Error(`Unknown PERF_MODE: ${mode}`);
  if (mode === 'compare' && !reference) throw new Error('Set PERF_REFERENCE_ENTRY or explicitly choose PERF_MODE=self');
  const entries = { reference: mode === 'self' ? candidate : reference!, candidate };
  const hashes = { reference: await fingerprint(entries.reference), candidate: await fingerprint(candidate) };
  const metrics = new PerfReport(`interaction-${name}`);
  const measurements = { reference: [] as Sample[], candidate: [] as Sample[] };
  const keys = Object.keys(limits);
  for (const [index, order] of orders.entries()) {
    for (const side of order) {
      const sample = await measure(entries[side], side);
      await save(`${name}-${index}-${side}`, { name, index, side, hashes, sample });
      process.stdout.write(`${name} ${index + 1} ${side} ${JSON.stringify(sample.durations)}\n`);
      for (const key of keys) {
        const value = sample.durations[key];
        if (value === undefined || !Number.isFinite(value) || value <= 0) throw new Error(`Invalid ${name}.${key} measurement on ${side}`);
      }
      measurements[side].push(sample);
    }
  }
  const results = [];
  const alerts = [];
  const surface = ['terminal', 'editor', 'long'].includes(name) ? name : process.env['PERF_SURFACE'] ?? 'web';
  const labels = {
    mode, reference: hashes.reference, candidate: hashes.candidate,
    profile: process.env['PROFILE'] ?? 'local', surface,
    rule: '1', pairs: String(orders.length),
  };
  for (const key of keys) {
    const pairs = measurements.candidate.map((sample, i) => ({
      reference: measurements.reference[i]!.durations[key]!,
      candidate: sample.durations[key]!,
    }));
    const limit = limits[key]!;
    const result = compare(pairs, limit);
    const stalls = pairs.filter(item => item.candidate >= 1000).length;
    const metric = `interaction.${name}.${key}`;
    results.push({ key, limit, pairs, result, stalls });
    metrics.add({ name: metric, kind: 'wallclock', unit: 'ms', value: result.candidate, baseline: result.reference, labels });
    metrics.add({ name: `${metric}.ratio`, kind: 'ratio', unit: 'ratio', value: result.ratio, baseline: limit.ratio, labels });
    metrics.add({ name: `${metric}.hits`, kind: 'count', unit: 'pairs', value: result.hits, labels });
    metrics.add({ name: `${metric}.delta`, kind: 'wallclock', unit: 'ms', value: result.delta, baseline: limit.extraMs, labels });
    metrics.add({ name: `${metric}.stalls`, kind: 'count', unit: 'samples', value: stalls, labels });
    if (result.suspect) alerts.push(`${key}: ${result.reference.toFixed(0)} to ${result.candidate.toFixed(0)} ms, ${result.hits}/4 pairs`);
  }
  const counters = new Set([...measurements.candidate, ...measurements.reference].flatMap(s => Object.keys(s.counters ?? {})));
  for (const counter of counters) {
    const count = (side: Side) => median(measurements[side].map(sample => {
      const result = sample.counters?.[counter];
      if (result === undefined || !Number.isFinite(result)) throw new Error(`Incomplete ${name}.${counter} sample`);
      return result;
    }));
    metrics.add({
      name: `interaction.${name}.${counter}`, value: count('candidate'), baseline: count('reference'),
      kind: 'count', unit: counter.split('_').at(-1)!, labels,
    });
  }
  await save(name, { hashes, mode, results, labels });
  await metrics.write();
  if (alerts.length) throw new Error(`Possible slowdown in ${name}: ${alerts.join(', ')}. Repeat on a clean runner.`);
}
