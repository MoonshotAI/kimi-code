import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { PerfReport } from '../../../../../tests/scenarios/support/perf-metrics';
import { median } from '../../../../../tests/scenarios/support/perf-stats';

import { checkBudget, compare, compareCounts, orders, type Limit, type Side } from './compare';
import { current } from './fixture';
import { packagedAssets } from './packaged';

interface Sample {
  readonly durations: Record<string, number>;
  readonly details?: unknown;
  readonly counters?: Readonly<Record<string, number>>;
  /** The version of an installed app, to name it when it is slower. */
  readonly version?: string;
}

const samples = process.env['PERF_SAMPLES_DIR'];

async function save(name: string, value: unknown) {
  if (!samples) return;
  await mkdir(samples, { recursive: true });
  await writeFile(join(samples, `${name}.json`), JSON.stringify(value));
}

function builtAssets(entry: string, surface: string) {
  const app = resolve(entry, '../app.mjs');
  const assets = existsSync(app) ? [entry, app] : [entry];
  if (surface === 'web') assets.push(resolve(entry, '../../web-dist/index.html'));
  if (surface === 'desktop') assets.push(resolve(entry, '../../../desktop/desktop-dist/index.html'), resolve(entry, '../../../desktop/out/main.cjs'));
  return assets;
}

async function fingerprint(entry: string, surface: string) {
  if (!isAbsolute(entry)) throw new Error('Use an absolute path to a built CLI or an installed app');
  const assets = surface === 'packaged' ? packagedAssets(entry) : builtAssets(entry, surface);
  const hash = createHash('sha256');
  for (const bytes of await Promise.all(assets.map(file => readFile(file)))) hash.update(bytes);
  return hash.digest('hex');
}

type Measure = (entry: string, side: Side, pair: number) => Promise<Sample>;

async function collect(name: string, keys: readonly string[], measure: Measure, kind: 'pairs' | 'budget') {
  const candidate = process.env['PERF_CANDIDATE_ENTRY'] || current;
  const mode = process.env['PERF_MODE'] ?? 'compare';
  if (mode === 'smoke') {
    if (process.env['CI']) throw new Error('A local smoke sample cannot stand in for a CI comparison');
    const sample = await measure(candidate, 'candidate', 0);
    process.stdout.write(`Smoke only: ${name} ${JSON.stringify(sample.durations)}\n`);
    await save(`${name}-smoke`, sample);
    return;
  }
  if (mode !== 'compare' && mode !== 'self') throw new Error(`Unknown PERF_MODE: ${mode}`);
  const source = name === 'submit' ? 'PERF_SUBMIT_REFERENCE_ENTRY' : 'PERF_REFERENCE_ENTRY';
  const reference = kind === 'budget' ? undefined : mode === 'self' ? candidate : process.env[source];
  if (kind === 'pairs' && !reference) throw new Error(`Set ${source} or explicitly choose PERF_MODE=self`);
  const entries = { reference, candidate };
  const surface = ['terminal', 'editor', 'long', 'packaged'].includes(name) ? name : process.env['PERF_SURFACE'] ?? 'web';
  const [headHash, baseHash] = await Promise.all([
    fingerprint(candidate, surface),
    reference && fingerprint(reference, surface),
  ]);
  const hashes = { candidate: headHash, ...(baseHash && { reference: baseHash }) };
  const identity = { hashes, surface, name, commit: process.env['GITHUB_SHA'], run: process.env['GITHUB_RUN_ID'], attempt: process.env['GITHUB_RUN_ATTEMPT'], node: process.version, platform: process.platform };
  const labels: Record<string, string> = {
    profile: process.env['PERF_PROFILE'] ?? 'local', surface, rule: '1', candidate: headHash,
    ...(baseHash ? { mode, reference: baseHash, pairs: String(orders.length) } : { mode: 'budget', samples: String(orders.length) }),
  };
  if (name === 'submit' && mode === 'compare' && reference) {
    labels['submitReference'] = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dirname(reference), encoding: 'utf8' }).trim();
  }
  const measurements = { reference: [] as Sample[], candidate: [] as Sample[] };
  for (const [index, order] of orders.entries()) {
    for (const side of order) {
      const entry = entries[side];
      if (entry === undefined) continue;
      const file = `${name}-${index}-${side}`;
      await save(file, { ...identity, index, side, status: 'started' });
      const sample = await measure(entry, side, index);
      await save(file, { ...identity, index, side, status: 'measured', sample });
      process.stdout.write(`${name} ${index + 1} ${side} ${JSON.stringify(sample.durations)}\n`);
      for (const key of keys) {
        const value = sample.durations[key];
        if (value === undefined || !Number.isFinite(value) || value <= 0) throw new Error(`Invalid ${name}.${key} measurement on ${side}`);
      }
      measurements[side].push(sample);
    }
  }
  return { identity, labels, measurements, metrics: new PerfReport(`interaction-${name}`) };
}

export async function budgeted(name: string, limits: Readonly<Record<string, number>>, measure: (entry: string) => Promise<Sample>) {
  const series = await collect(name, Object.keys(limits), measure, 'budget');
  if (!series) return;
  const { identity, labels, measurements, metrics } = series;
  const results = Object.entries(limits).map(([key, limit]) => {
    const values = measurements.candidate.map(sample => sample.durations[key]!);
    const { value, over, stalls, exceeded } = checkBudget(values, limit);
    const metric = `interaction.${name}.${key}`;
    metrics.add({ name: metric, kind: 'wallclock', unit: 'ms', value, baseline: limit, labels });
    metrics.add({ name: `${metric}.over`, kind: 'count', unit: 'samples', value: over, labels });
    metrics.add({ name: `${metric}.stalls`, kind: 'count', unit: 'samples', value: stalls, labels });
    return { key, limit, values, value, over, stalls, exceeded };
  });
  await save(name, { ...identity, mode: labels['mode'], labels, results });
  await metrics.write();
  const failed = results.filter(row => row.exceeded);
  if (failed.length) throw new Error(`${name} exceeded the recovery budget: ${JSON.stringify(failed)}`);
}

/** `extra` holds the counters that are compared too, and how many more of them count as worse. */
export async function paired(name: string, limits: Readonly<Record<string, Limit>>, measure: Measure, extra: Readonly<Record<string, number>> = {}) {
  const keys = Object.keys(limits);
  const series = await collect(name, keys, measure, 'pairs');
  if (!series) return;
  const { identity, labels, measurements, metrics } = series;
  const results = [];
  const alerts = [];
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
  for (const counter of new Set([...counters, ...Object.keys(extra)])) {
    const counts = (side: Side) => measurements[side].map(sample => {
      const result = sample.counters?.[counter];
      if (result === undefined || !Number.isFinite(result)) throw new Error(`Incomplete ${name}.${counter} sample`);
      return result;
    });
    const [reference, candidate] = [counts('reference'), counts('candidate')];
    const metric = `interaction.${name}.${counter}`;
    metrics.add({ name: metric, value: median(candidate), baseline: median(reference), kind: 'count', unit: counter.split('_').at(-1)!, labels });
    const limit = extra[counter];
    if (limit === undefined) continue;
    const pairs = candidate.map((value, i) => ({ reference: reference[i]!, candidate: value }));
    const result = compareCounts(pairs, limit);
    results.push({ key: counter, limit, pairs, result });
    metrics.add({ name: `${metric}.hits`, kind: 'count', unit: 'pairs', value: result.hits, labels });
    if (result.suspect) alerts.push(`${counter}: ${median(reference)} to ${median(candidate)}, ${result.hits}/4 pairs`);
  }
  await save(name, { ...identity, mode: labels['mode'], results, labels });
  await metrics.write();
  const [older, newer] = [measurements.reference[0]!.version, measurements.candidate[0]!.version];
  const versions = older && newer ? ` of ${newer} against ${older}` : '';
  if (alerts.length) throw new Error(`Possible slowdown in ${name}${versions}: ${alerts.join(', ')}. Repeat on a clean runner.`);
}
