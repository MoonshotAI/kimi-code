#!/usr/bin/env bun
import { resolve } from 'node:path';

import { limitSelfToCpus, resolveTestCpuLimit } from './lib/cpu-limit.mjs';
import { killProcessTree } from './lib/kill-process-tree.mjs';
import { listTestProjects } from './lib/test-projects.mjs';
import { acquireTestSuiteLock } from './lib/test-suite-lock.mjs';
import { TEST_TIMEOUT_EXIT_CODE } from './lib/test-timeout-guard.mjs';

const ROOT = resolve(import.meta.dirname, '..');

const cpuLimit = resolveTestCpuLimit();
if (process.env['KIMI_TEST_CPU_LIMIT_APPLIED'] !== '1' && cpuLimit > 0) {
  if (limitSelfToCpus(cpuLimit, (line) => process.stderr.write(`${line}\n`))) {
    process.env['KIMI_TEST_CPU_LIMIT_APPLIED'] = '1';
  }
}
acquireTestSuiteLock(ROOT, ['run-tests', ...process.argv.slice(2)].join(' '));
process.env['KIMI_TEST_SUITE_LOCK'] = 'off';

const DEFAULT_PACKAGE_TIMEOUT_MS = 15 * 60 * 1000;

const PASS_THROUGH = new Set([
  '--shard',
  '--parallel',
  '--retry',
  '--timeout',
  '--coverage',
  '--coverage-reporter',
  '--coverage-dir',
  '--bail',
  '--test-name-pattern',
  '--randomize',
  '--timings',
]);

const args = process.argv.slice(2);
const forwarded = [];
let watch = false;
let only = undefined;
let script = 'test';
for (const arg of args) {
  const name = arg.split('=')[0];
  if (name === '--watch') {
    watch = true;
    continue;
  }
  if (name === '--package') {
    only = arg.slice('--package='.length);
    continue;
  }
  if (name === '--script') {
    script = arg.slice('--script='.length);
    continue;
  }
  if (PASS_THROUGH.has(name)) forwarded.push(arg);
}
const packageTimeoutArg = args.find((arg) => arg.startsWith('--package-timeout='));
const parsedPackageTimeout =
  packageTimeoutArg === undefined
    ? DEFAULT_PACKAGE_TIMEOUT_MS
    : Number(packageTimeoutArg.slice('--package-timeout='.length));
const packageTimeoutMs = Number.isFinite(parsedPackageTimeout)
  ? parsedPackageTimeout
  : DEFAULT_PACKAGE_TIMEOUT_MS;

if (watch) forwarded.push('--watch');
if (args.includes('--include-heavy')) forwarded.push('--path-ignore-patterns=**/node_modules/**');
if (args.some((arg) => arg.startsWith('--shard'))) forwarded.push('--pass-with-no-tests');

const packages = listTestProjects(ROOT, script);
packages.sort((a, b) => a.name.localeCompare(b.name));

const selected =
  only === undefined
    ? packages
    : packages.filter((pkg) => pkg.name === only || pkg.path === only || pkg.dir.endsWith(only));

if (selected.length === 0) {
  process.stderr.write(`no package matched --package=${String(only)}\n`);
  process.exit(1);
}

if (watch) {
  const children = selected.map((pkg) => {
    const label = pkg.path;
    process.stdout.write(`\n=== ${pkg.name} (${label}) ===\n`);
    return Bun.spawn(['bun', 'run', pkg.script, '--', ...forwarded], {
      cwd: pkg.dir,
      stdio: ['inherit', 'inherit', 'inherit'],
      env: process.env,
    });
  });
  await Promise.all(children.map((child) => child.exited));
  process.exit(0);
}

const failures = [];
for (const pkg of selected) {
  const label = pkg.path;
  process.stdout.write(`\n=== ${pkg.name} (${label}) ===\n`);
  const child = Bun.spawn(
    ['bun', 'run', pkg.script, ...(forwarded.length > 0 ? ['--', ...forwarded] : [])],
    {
      cwd: pkg.dir,
      stdio: ['inherit', 'inherit', 'inherit'],
      env: process.env,
      detached: process.platform !== 'win32',
    },
  );
  let timedOut = false;
  const timer =
    packageTimeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          killProcessTree(child.pid);
        }, packageTimeoutMs)
      : undefined;
  timer?.unref?.();
  const status = await child.exited;
  if (timer !== undefined) clearTimeout(timer);
  if (status === TEST_TIMEOUT_EXIT_CODE) {
    process.stdout.write(
      `TEST TIMEOUT ${pkg.name} — aborted on the first timed-out test; stopping the run\n`,
    );
    process.exit(1);
  }
  if (timedOut) {
    process.stdout.write(
      `TIMEOUT ${pkg.name} — still running after ${String(packageTimeoutMs)}ms; process tree killed. ` +
        `Override with --package-timeout=<ms>, or 0 to disable.\n`,
    );
    failures.push({ name: pkg.name, status: 124, timedOut: true });
    continue;
  }
  if (status !== 0) failures.push({ name: pkg.name, status: status ?? 1 });
}

process.stdout.write('\n');
if (failures.length > 0) {
  for (const failure of failures) {
    const kind = failure.timedOut === true ? 'TIMEOUT' : 'FAILED';
    process.stdout.write(`${kind} ${failure.name} (exit ${failure.status})\n`);
  }
  process.exit(1);
}
process.stdout.write(`all ${selected.length} package suites passed\n`);
