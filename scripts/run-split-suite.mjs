#!/usr/bin/env bun
/**
 * Runs one package's suites on bun:test and hands the files that need a
 * capability Bun lacks to Vitest.
 *
 * Bun has no module-registry reset, so a suite that calls `vi.resetModules()`
 * to re-import a module with fresh state cannot run on bun:test. Those files
 * run under Vitest; everything else stays on bun:test with the compatibility
 * preload.
 *
 * Usage, from the package directory:
 *   bun ../../scripts/run-split-suite.mjs [--shard=N/M] [--bail] [--timeout=MS]
 *                                         [--test-name-pattern=...] [bun test flags]
 *
 * Both legs bound a test with DEFAULT_TEST_TIMEOUT_MS unless `--timeout=MS`
 * overrides it. That budget catches a hang; it is not a speed limit, and the
 * timeout guard aborts the leg on the first timeout marker so a hang is
 * reported once instead of repeated per remaining file.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

import { killProcessTree } from './lib/kill-process-tree.mjs';
import { discoverSuiteFiles } from './lib/suite-files.mjs';
import {
  DEFAULT_TEST_TIMEOUT_MS,
  TEST_TIMEOUT_EXIT_CODE,
  detectTestTimeout,
} from './lib/test-timeout-guard.mjs';

const packageDir = process.cwd();
const preload = resolve(packageDir, '../../scripts/test/bun-vitest-compat.ts');
const bun = process.execPath;
const args = process.argv.slice(2).filter((arg) => arg !== '--');

// A package may name extra Vitest suites that no content rule can detect
// (`kimi.vitestSuites` in its package.json), and the environment they need
// (`kimi.vitestEnvironment`).
const manifest = await Bun.file(resolve(packageDir, 'package.json')).json();
const extraVitestFiles = manifest.kimi?.vitestSuites ?? [];
const vitestEnvironment = manifest.kimi?.vitestEnvironment;

// The package runner and this one share one definition of what a test file is
// (`scripts/lib/suite-files.mjs`), so a `.spec.tsx` or a `src/human/test` suite
// is discovered the same way by both.
const files = discoverSuiteFiles(packageDir);
const vitestFiles = [];
const bunFiles = [];
for (const file of files) {
  const text = await Bun.file(resolve(packageDir, file)).text();
  (text.includes('vi.resetModules') || extraVitestFiles.includes(file) ? vitestFiles : bunFiles).push(file);
}

let failed = false;

function runLeg(label, commandArgs) {
  return new Promise((resolve) => {
    const child = spawn(bun, commandArgs, {
      cwd: packageDir,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let captured = '';
    let aborted = false;
    const relay = (stream, target) => {
      stream.on('data', (chunk) => {
        captured += chunk.toString();
        target.write(chunk);
        if (!aborted && detectTestTimeout(captured)) {
          aborted = true;
          process.stderr.write(
            `\nTEST TIMEOUT ${label} — a test exceeded the per-test budget; aborting the run\n`,
          );
          killProcessTree(child.pid);
          resolve(TEST_TIMEOUT_EXIT_CODE);
        }
      });
    };
    relay(child.stdout, process.stdout);
    relay(child.stderr, process.stderr);
    child.on('close', (status) => {
      resolve(status ?? 1);
    });
    child.on('error', () => {
      resolve(1);
    });
  });
}

if (bunFiles.length > 0) {
  // Bun's module mocks are process-wide and cannot be undone, so a partial
  // `vi.mock()` in one file would leak into every later file. One process per
  // file keeps the mocks scoped the way Vitest scopes them.
  const isolate = args.includes('--isolate') ? [] : ['--isolate'];
  const timeoutArgs = args.some((arg) => arg.startsWith('--timeout='))
    ? []
    : [`--timeout=${DEFAULT_TEST_TIMEOUT_MS}`];
  const status = await runLeg('bun:test', [
    'test',
    ...isolate,
    '--preload',
    preload,
    ...timeoutArgs,
    ...args,
    ...bunFiles,
  ]);
  if (status === TEST_TIMEOUT_EXIT_CODE) process.exit(TEST_TIMEOUT_EXIT_CODE);
  if (status !== 0) failed = true;
}

if (vitestFiles.length > 0) {
  const vitestArgs = ['--bun', 'vitest', 'run', '--configLoader', 'native'];
  if (vitestEnvironment !== undefined) vitestArgs.push('--environment', vitestEnvironment);
  let timeoutPushed = false;
  for (const arg of args) {
    if (arg.startsWith('--shard')) vitestArgs.push(arg);
    else if (arg === '--bail') vitestArgs.push('--bail', '1');
    else if (arg.startsWith('--timeout=')) {
      vitestArgs.push(`--testTimeout=${arg.slice('--timeout='.length)}`);
      timeoutPushed = true;
    } else if (arg.startsWith('--test-name-pattern=')) {
      vitestArgs.push(`--testNamePattern=${arg.slice('--test-name-pattern='.length)}`);
    }
  }
  if (!timeoutPushed) vitestArgs.push(`--testTimeout=${DEFAULT_TEST_TIMEOUT_MS}`);
  vitestArgs.push(...vitestFiles);
  const status = await runLeg('vitest', vitestArgs);
  if (status === TEST_TIMEOUT_EXIT_CODE) process.exit(TEST_TIMEOUT_EXIT_CODE);
  if (status !== 0) failed = true;
}

process.exit(failed ? 1 : 0);
