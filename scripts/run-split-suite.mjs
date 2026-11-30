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
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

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

// Bun's glob returns backslash paths on Windows; the manifest lists POSIX ones.
const files = [...new Bun.Glob('{test,src}/**/*.test.ts').scanSync({ cwd: packageDir })]
  .map((file) => file.replaceAll('\\', '/'))
  .toSorted((a, b) => a.localeCompare(b));
const vitestFiles = [];
const bunFiles = [];
for (const file of files) {
  const text = await Bun.file(resolve(packageDir, file)).text();
  (text.includes('vi.resetModules') || extraVitestFiles.includes(file) ? vitestFiles : bunFiles).push(file);
}

let failed = false;

if (bunFiles.length > 0) {
  // Bun's module mocks are process-wide and cannot be undone, so a partial
  // `vi.mock()` in one file would leak into every later file. One process per
  // file keeps the mocks scoped the way Vitest scopes them.
  const isolate = args.includes('--isolate') ? [] : ['--isolate'];
  const result = spawnSync(bun, ['test', ...isolate, '--preload', preload, ...args, ...bunFiles], {
    cwd: packageDir,
    stdio: 'inherit',
  });
  if ((result.status ?? 1) !== 0) failed = true;
}

if (vitestFiles.length > 0) {
  const vitestArgs = ['--bun', 'vitest', 'run', '--configLoader', 'native'];
  if (vitestEnvironment !== undefined) vitestArgs.push('--environment', vitestEnvironment);
  for (const arg of args) {
    if (arg.startsWith('--shard')) vitestArgs.push(arg);
    else if (arg === '--bail') vitestArgs.push('--bail', '1');
    else if (arg.startsWith('--timeout=')) vitestArgs.push(`--testTimeout=${arg.slice('--timeout='.length)}`);
    else if (arg.startsWith('--test-name-pattern=')) {
      vitestArgs.push(`--testNamePattern=${arg.slice('--test-name-pattern='.length)}`);
    }
  }
  vitestArgs.push(...vitestFiles);
  const result = spawnSync(bun, vitestArgs, { cwd: packageDir, stdio: 'inherit' });
  if ((result.status ?? 1) !== 0) failed = true;
}

process.exit(failed ? 1 : 0);
