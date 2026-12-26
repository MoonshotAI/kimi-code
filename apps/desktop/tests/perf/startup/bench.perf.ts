import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { startHttpFixture } from '@moonshot-ai/testkit/fixtures';
import { expect, it } from 'vitest';

import { profileAt, recordLaunch, leakedEnvironment, unindexedChanges, type LaunchOptions, type MeasuredLaunch, type Profile, type StartupSteps } from './desktop';
import { checkFirstPage, INSPECTED_ARGS, profilePage, watchPageActivity, type PageActivity } from './page-inspector';
import { seedProfile } from './profile';

const WARMUP_LINGER_MS = 6_000;
const PROFILE_LINGER_MS = 9_000;
const CHECK_LINGER_MS = 14_000;
const CLOUD_DELAY_MS = 100;
const LONG_TASK_ROUNDS = 8;
const FRAME_TIMES_MS = [1_000, 1_200, 1_400, 1_600, 1_800];
const LONG_TASK_SETTLE_MS = 300;

interface Variant extends LaunchOptions {
  readonly app: string;
  readonly profile?: Profile;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

const candidate = required('PERF_STARTUP_APP');
const reference = process.env['PERF_REFERENCE_APP'];
const mode = required('PERF_BENCH_MODE');
const rounds = Number(required('PERF_STARTUP_RUNS'));
const out = required('PERF_SAMPLES_DIR');
const profileRoot = required('PERF_STARTUP_PROFILE');
const profile = profileAt(profileRoot);
const referenceProfile: Profile = { ...profileAt(`${profileRoot}-reference`), projects: profile.projects };

function delayed(where: 'MAIN' | 'CONFIG', ms: number): Variant {
  return { app: candidate, env: { [`KIMI_PERF_DELAY_${where}_MS`]: String(ms) } };
}

function variantsOf(name: string): Record<string, Variant> {
  if (name === 'baseline') return { candidate: { app: candidate } };
  if (name === 'validate-main') return { base: { app: candidate }, 'main+50': delayed('MAIN', 50), 'main+200': delayed('MAIN', 200) };
  if (name === 'validate-config') return { base: { app: candidate }, 'config+50': delayed('CONFIG', 50), 'config+200': delayed('CONFIG', 200) };
  if (name === 'compare' || name === 'frames') return { reference: { app: required('PERF_REFERENCE_APP'), profile: referenceProfile }, candidate: { app: candidate } };
  throw new Error(`Unknown PERF_BENCH_MODE: ${name}`);
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length % 2 === 1 ? sorted[Math.floor(middle)]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function summarize(samples: readonly StartupSteps[]): Record<string, { median: number; min: number; max: number; n: number }> {
  const steps = [...new Set(samples.flatMap((sample) => Object.keys(sample)))];
  return Object.fromEntries(steps.map((step) => {
    const values = samples.map((sample) => sample[step]).filter((value) => value !== undefined);
    return [step, { median: median(values), min: Math.min(...values), max: Math.max(...values), n: values.length }];
  }));
}

function screenshot(path: string): void {
  if (process.platform === 'linux') spawnSync('import', ['-window', 'root', path], { stdio: 'ignore' });
  if (process.platform === 'darwin') spawnSync('/usr/sbin/screencapture', ['-x', path], { stdio: 'ignore' });
}

it('records launches until the session is on screen', async () => {
  mkdirSync(out, { recursive: true });
  const cloud = await startHttpFixture((request, response) => {
    request.resume();
    setTimeout(() => {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{}');
    }, CLOUD_DELAY_MS);
  });
  const launch = (variant: Variant, extra: LaunchOptions = {}): Promise<MeasuredLaunch> => recordLaunch(variant.app, variant.profile ?? profile, {
    ...variant,
    ...extra,
    env: { KIMI_CODE_BASE_URL: cloud.origin, ...variant.env, ...extra.env },
  });
  const samples: Record<string, StartupSteps[]> = {};
  const writeReport = (): void => {
    const report = Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, { summary: summarize(values), samples: values }]));
    writeFileSync(join(out, 'startup.json'), `${JSON.stringify({ platform: process.platform, cpu: cpus()[0]?.model, cores: cpus().length, memMb: Math.round(totalmem() / 1048576), mode, report }, null, 2)}\n`);
  };
  try {
    if (!existsSync(join(profile.home, 'config.toml'))) await seedProfile(reference ?? candidate, profile, Number(process.env['PERF_STARTUP_SESSIONS'] ?? 320));
    if (mode === 'seed') return;

    const variants = Object.entries(variantsOf(mode));
    if (mode === 'compare' || mode === 'frames') {
      cpSync(profile.home, referenceProfile.home, { recursive: true, preserveTimestamps: true });
      cpSync(profile.userData, referenceProfile.userData, { recursive: true, preserveTimestamps: true });
    }
    for (const { app, profile: own } of new Map(variants.map(([, variant]) => [variant.app, variant])).values()) {
      for (let warmup = 0; warmup < 2; warmup += 1) {
        await launch({ app, profile: own }, { lingerMs: WARMUP_LINGER_MS, onVisible: () => {
          screenshot(join(out, `visible-${warmup}.png`));
          if (process.platform !== 'win32') expect(leakedEnvironment(own ?? profile)).toEqual([]);
        } });
      }
    }
    const unindexed = Object.fromEntries(variants.map(([name, variant]) => [name, unindexedChanges(variant.profile ?? profile)]));
    writeFileSync(join(out, 'unindexed.json'), JSON.stringify(unindexed));
    if (mode === 'frames') {
      for (const at of FRAME_TIMES_MS) {
        for (const [name, variant] of variants) {
          const capture = setTimeout(() => {
            spawn('import', ['-window', 'root', join(out, `${name}-${at}.png`)], { stdio: 'ignore' });
          }, at);
          const { steps } = await launch(variant, { lingerMs: 3_000 });
          clearTimeout(capture);
          writeFileSync(join(out, `${name}-${at}.json`), JSON.stringify(steps));
        }
      }
      return;
    }
    for (let round = 0; round < rounds; round += 1) {
      const shift = round % variants.length;
      const rotated = [...variants.slice(shift), ...variants.slice(0, shift)];
      for (const [name, variant] of rotated) {
        const load = loadavg()[0]!;
        const { steps, log } = await launch(variant);
        (samples[name] ??= []).push(steps);
        writeFileSync(join(out, `${String(round).padStart(2, '0')}-${name}.log`), `load=${load}\n${log}`);
      }
    }
    writeReport();
    if (mode === 'compare') {
      const observed: { name: string; startedAt: number; steps: StartupSteps; activity: PageActivity }[] = [];
      for (let round = 0; round < LONG_TASK_ROUNDS; round += 1) {
        for (const [name, variant] of round % 2 === 0 ? variants : variants.toReversed()) {
          let activity: Promise<PageActivity> = Promise.resolve({ longTasks: [], requests: [] });
          const watching = watchPageActivity();
          const { steps, startedAt } = await launch(variant, {
            args: INSPECTED_ARGS,
            lingerMs: 1_000,
            onVisible: () => { activity = sleep(LONG_TASK_SETTLE_MS).then(async () => (await watching)()); },
          });
          observed.push({ name, startedAt, steps, activity: await activity });
        }
      }
      writeFileSync(join(out, 'page-activity.json'), JSON.stringify(observed));
      for (const [name, variant] of variants) {
        const traced = profilePage();
        const { steps, startedAt } = await launch(variant, { args: INSPECTED_ARGS, lingerMs: PROFILE_LINGER_MS });
        const page = await traced;
        writeFileSync(join(out, `renderer-${name}.cpuprofile`), JSON.stringify(page.profile));
        writeFileSync(join(out, `renderer-${name}.json`), JSON.stringify({ url: page.url, pages: page.pages, profileStart: page.startedAt - startedAt, steps }));
      }
      if (process.env['PERF_CHECK_FIRST_PAGE'] === '1') {
        const checking = checkFirstPage();
        const checked = await launch({ app: candidate }, { args: INSPECTED_ARGS, lingerMs: CHECK_LINGER_MS });
        const firstPage = await checking;
        writeFileSync(join(out, 'first-page.json'), JSON.stringify(firstPage));
        writeFileSync(join(out, 'first-page.log'), checked.log);
        expect(firstPage.reloaded).toEqual({ url: expect.stringMatching(/^app:\/\/renderer\/sessions\//), mounted: true, navigations: ['reload'] });
        expect(checked.log).toContain('[asset] 404 /assets/gone.js');
      }
      expect(observed.filter(({ activity }) => activity.longTasks.length === 0), 'launches without recorded long tasks').toHaveLength(0);
    }
    if (process.env['PERF_CPU_PROFILE'] === '1') {
      const dir = join(out, 'profiles');
      mkdirSync(dir, { recursive: true });
      const traced = await launch({ app: candidate }, {
        lingerMs: PROFILE_LINGER_MS,
        args: [
          '--trace-startup=toplevel,toplevel.flow,base,ipc,mojom,navigation,loading,gpu,ui,views,electron,node,node.fs.async,node.threadpoolwork.async,startup,browser,disabled-by-default-v8.cpu_profiler',
          '--trace-startup-duration=6',
          '--trace-startup-format=json',
          `--trace-startup-file=${join(dir, 'startup-trace.json')}`,
        ],
      });
      writeFileSync(join(dir, 'trace.log'), traced.log);
      const active = await launch({ app: candidate }, { lingerMs: PROFILE_LINGER_MS, env: { KIMI_PERF_ACTIVITY_FILE: join(dir, 'activity.log') } });
      writeFileSync(join(dir, 'activity-startup.log'), active.log);
      const rendered = await launch({ app: candidate }, { lingerMs: PROFILE_LINGER_MS, env: { KIMI_PERF_RENDERER_PROFILE: join(dir, 'renderer.cpuprofile') } });
      writeFileSync(join(dir, 'renderer.log'), rendered.log);
      const sampled = await launch({ app: candidate }, { lingerMs: PROFILE_LINGER_MS, env: { KIMI_PERF_CPU_PROFILE_DIR: dir } });
      writeFileSync(join(dir, 'main.log'), sampled.log);
    }
    for (const [name, values] of Object.entries(samples)) {
      expect(values, `${name} launches`).toHaveLength(rounds);
    }
  } finally {
    writeReport();
    for (const [name, values] of Object.entries(samples)) {
      process.stdout.write(`\n${name} (ms since launch)\n`);
      for (const [step, stats] of Object.entries(summarize(values))) {
        process.stdout.write(`${step.padEnd(18)}${String(stats.median).padStart(8)}  ${stats.min}..${stats.max}  n=${stats.n}\n`);
      }
    }
    if (existsSync(join(profile.home, 'logs'))) cpSync(join(profile.home, 'logs'), join(out, 'logs'), { recursive: true });
    await cloud.close();
  }
});
