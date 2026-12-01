#!/usr/bin/env bun
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { planTestLegs } from './test-plan.mjs';

const desktopDir = resolve(import.meta.dirname, '..');
const preload = resolve(desktopDir, '../../scripts/test/bun-vitest-compat.ts');
const bun = process.execPath;
const args = process.argv.slice(2);

const has = (name) => args.includes(name) || args.some((arg) => arg.startsWith(`${name}=`));
const value = (name) => {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline !== undefined) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  const next = index === -1 ? undefined : args[index + 1];
  return next !== undefined && !next.startsWith('--') ? next : undefined;
};

const watch = has('--watch');
const coverage = has('--coverage');
const coverageDir = value('--coverage-dir');
const reporter = value('--coverage-reporter');
const shard = value('--shard');
const timeout = value('--timeout') ?? '1000';
const parallel = value('--parallel') ?? '8';
const retry = value('--retry');
const namePattern = value('--test-name-pattern');
const randomize = has('--randomize');
const bailValue = (() => {
  const raw = value('--bail');
  return raw !== undefined && /^\d+$/.test(raw) ? raw : undefined;
})();
const bail = has('--bail');
const timings = value('--timings');
const ignorePatterns = args.filter((arg) => arg.startsWith('--path-ignore-patterns='));

const uiFiles = [
  ...new Bun.Glob('tests/web/**/*.test.ts').scanSync({ cwd: desktopDir }),
  ...new Bun.Glob('tests/renderer/**/*.test.ts').scanSync({ cwd: desktopDir }),
];
const backendFiles = [...new Bun.Glob('tests/backend/**/*.test.ts').scanSync({ cwd: desktopDir })];
const vitestOnlyFiles = [];
const bunFiles = [];
for (const file of uiFiles) {
  const text = await Bun.file(resolve(desktopDir, file)).text();
  const vitestOnly =
    text.includes('vi.hoisted') ||
    text.includes('vi.resetModules') ||
    text.includes('vi.useFakeTimers') ||
    text.includes('vi.advanceTimersByTime') ||
    // Bun neither hoists vi.mock above the static imports nor hands a partial
    // mock to the modules that were already loaded, so a suite that wraps a
    // real module through importOriginal sees its own binding instead.
    (text.includes('vi.mock(') && text.includes('importOriginal')) ||
    /import[^;]*\bassert\b[^;]*from 'vitest'/.test(text);
  (vitestOnly ? vitestOnlyFiles : bunFiles).push(file);
}

// tests/backend is routed by the runner its own imports name, so every suite
// there runs on the leg it was written for: one that imports bun:test can only
// load under `bun test`, and one that imports vitest belongs to the Vitest leg
// (vitest.config.ts already includes tests/**). A suite that names neither still
// runs, on the Vitest leg.
const backendBunFiles = [];
const backendVitestFiles = [];
for (const file of backendFiles) {
  const text = await Bun.file(resolve(desktopDir, file)).text();
  (text.includes("from 'bun:test'") ? backendBunFiles : backendVitestFiles).push(file);
}
// The Bun leg is planned from the files it actually runs, so a backend suite
// that imports bun:test keeps it alive even if every web/renderer suite moves
// to Vitest one day.
const bunLegFiles = [...bunFiles, ...backendBunFiles];

const bunArgs = ['test', '--preload', preload, `--parallel=${parallel}`, '--max-concurrency=1'];
if (shard !== undefined) bunArgs.push(`--shard=${shard}`);
bunArgs.push(`--timeout=${timeout}`);
if (retry !== undefined) bunArgs.push(`--retry=${retry}`);
if (bailValue !== undefined) bunArgs.push(`--bail=${bailValue}`);
else if (bail) bunArgs.push('--bail');
if (namePattern !== undefined) bunArgs.push(`--test-name-pattern=${namePattern}`);
if (randomize) bunArgs.push('--randomize');
if (coverage) {
  bunArgs.push('--coverage');
  if (reporter !== undefined) bunArgs.push(`--coverage-reporter=${reporter}`);
  if (coverageDir !== undefined) bunArgs.push(`--coverage-dir=${resolve(desktopDir, coverageDir)}`);
}
if (timings !== undefined) bunArgs.push(`--timings=${timings}`);
for (const pattern of ignorePatterns) bunArgs.push(pattern);
if (watch) bunArgs.push('--watch');
bunArgs.push(...bunLegFiles);

const vitestArgs = ['--bun', 'vitest', watch ? '--watch' : 'run', '--configLoader', 'native'];
if (shard !== undefined) vitestArgs.push(`--shard=${shard}`);
vitestArgs.push('--testTimeout', timeout);
vitestArgs.push('--maxWorkers', parallel);
if (retry !== undefined) vitestArgs.push('--retry', retry);
if (bailValue !== undefined) vitestArgs.push('--bail', bailValue);
else if (bail) vitestArgs.push('--bail', '1');
if (namePattern !== undefined) vitestArgs.push('--testNamePattern', namePattern);
if (randomize) vitestArgs.push('--sequence.shuffle');
if (coverage) {
  vitestArgs.push('--coverage');
  if (reporter !== undefined) vitestArgs.push(`--coverage.reporter=${reporter}`);
  const dir = coverageDir === undefined ? 'coverage/vitest' : `${coverageDir}/vitest`;
  vitestArgs.push(`--coverage.reportsDirectory=${resolve(desktopDir, dir)}`);
}
if (shard !== undefined) vitestArgs.push('--passWithNoTests');
vitestArgs.push(...vitestOnlyFiles, ...backendVitestFiles, 'tests/main', 'src');

const legs = planTestLegs({ bunFiles: bunLegFiles, bunArgs, vitestArgs });

if (timings !== undefined) {
  console.warn('desktop: --timings covers the Bun web/renderer group only');
}
if (coverage) {
  console.warn('desktop: coverage is written per runner; merge the two lcov reports if needed');
}

if (!watch) {
  let failed = false;
  for (const leg of legs) {
    console.log(leg.label);
    const result = spawnSync(bun, leg.args, { cwd: desktopDir, stdio: 'inherit' });
    if ((result.status ?? 1) !== 0) failed = true;
  }
  process.exit(failed ? 1 : 0);
}

const children = legs.map((leg) => spawn(bun, leg.args, { cwd: desktopDir, stdio: 'inherit' }));
const stop = (signal) => {
  for (const child of children) child.kill(signal);
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
let remaining = children.length;
let failed = false;
for (const child of children) {
  child.on('exit', (code) => {
    if (code !== 0) failed = true;
    remaining -= 1;
    if (remaining === 0) process.exit(failed ? 1 : 0);
  });
}
