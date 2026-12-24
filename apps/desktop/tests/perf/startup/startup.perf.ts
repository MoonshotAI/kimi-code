import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { expect, it } from 'vitest';

import { measureLaunch, profileAt, type StartupSteps } from './desktop';
import { seedProfile } from './profile';

const STEPS = ['process-start', 'app-ready', 'window-created', 'server-ready', 'ui-mounted', 'ui-ready', 'ui-visible', 'ui-usable'];
const candidateApp = process.env['PERF_STARTUP_APP'] ?? join(import.meta.dirname, '../../..');
const referenceApp = process.env['PERF_REFERENCE_APP'];
const runs = Number(process.env['PERF_STARTUP_RUNS'] ?? 9);
const sessions = Number(process.env['PERF_STARTUP_SESSIONS'] ?? 320);
const cloudDelayMs = process.env['PERF_CLOUD_DELAY_MS'];

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)]!;
}

function summarize(samples: readonly StartupSteps[]): Record<string, { median: number; min: number; max: number }> {
  const summary: Record<string, { median: number; min: number; max: number }> = {};
  for (const step of STEPS) {
    const values = samples.map((sample) => sample[step]).filter((value) => value !== undefined);
    if (values.length > 0) summary[step] = { median: median(values), min: Math.min(...values), max: Math.max(...values) };
  }
  return summary;
}

function table(label: string, samples: readonly StartupSteps[]): string {
  const rows = Object.entries(summarize(samples)).map(([step, stats]) =>
    `${step.padEnd(16)}${String(stats.median).padStart(8)}${String(stats.min).padStart(8)}${String(stats.max).padStart(8)}`);
  return [`${label}: ${samples.length} runs, ms since launch`, `${'step'.padEnd(16)}${'median'.padStart(8)}${'min'.padStart(8)}${'max'.padStart(8)}`, ...rows, ''].join('\n');
}

async function startSlowCloud(delayMs: number) {
  return startHttpFixture((request, response) => {
    request.resume();
    setTimeout(() => {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
    }, delayMs);
  });
}

it('measures startup until the composer is usable', async () => {
  const kept = process.env['PERF_STARTUP_PROFILE'];
  const home = kept === undefined ? await createTestHome('startup') : undefined;
  const profile = profileAt(kept ?? home!.root);
  const cloud = cloudDelayMs === undefined ? undefined : await startSlowCloud(Number(cloudDelayMs));
  const env: Record<string, string> = cloud === undefined ? {} : { KIMI_CODE_BASE_URL: cloud.origin };
  try {
    if (!existsSync(join(profile.home, 'config.toml'))) {
      expect(await seedProfile(referenceApp ?? candidateApp, profile, sessions), 'sessions seeded').toBeGreaterThan(0);
    }
    const apps = { candidate: candidateApp, ...(referenceApp === undefined ? {} : { reference: referenceApp }) };
    const samples: Record<string, StartupSteps[]> = {};
    for (const app of Object.values(apps)) await measureLaunch(app, profile, env);
    for (let round = 0; round < runs; round += 1) {
      const order = Object.entries(apps);
      if (round % 2 === 1) order.reverse();
      for (const [name, app] of order) (samples[name] ??= []).push(await measureLaunch(app, profile, env));
    }

    const report = Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, { summary: summarize(values), samples: values }]));
    for (const [name, values] of Object.entries(samples)) process.stdout.write(`\n${table(name, values)}`);
    const out = process.env['PERF_SAMPLES_DIR'];
    if (out !== undefined) {
      await mkdir(out, { recursive: true });
      await writeFile(join(out, 'startup.json'), `${JSON.stringify(report, null, 2)}\n`);
    }
    for (const values of Object.values(samples)) {
      expect(values, 'each launch reaches ui-usable').toHaveLength(runs);
      for (const sample of values) expect(sample['ui-usable'], 'ui-usable follows ui-ready').toBeGreaterThanOrEqual(sample['ui-ready']!);
    }
  } finally {
    await cloud?.close();
    await home?.remove();
  }
});
