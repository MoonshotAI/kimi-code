import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';
import { globalInstallProblem, installedBin, installedPackageDir, POSTINSTALL_WARNING } from './cli.mjs';
import { installEnvironment, legacyBackup, observationExitCode, resolveCommand } from './install-path.mjs';

await test('a warning naming the hook is not an execution record', () => {
  const warning = 'npm warn install-scripts   @moonshot-ai/kimi-code@2.10.1 (postinstall: node scripts/postinstall.mjs)';
  const check = output => globalInstallProblem({ ok: true, output, note: '' });
  assert.match(check(warning), /^npm did not run/);
  assert.match(check('npm notice run node scripts/postinstall.mjs.old'), /^npm did not run/);
  for (const line of ['> node scripts/postinstall.mjs', 'npm notice run node scripts/postinstall.mjs']) {
    assert.equal(check(`${warning}\r\n${line}\r\n`), '');
    assert.match(check(`${line}\n${POSTINSTALL_WARNING}: cannot preserve old command`), /^postinstall warned/);
  }
});

await test('a working absolute bin does not guarantee a migration on PATH', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'npm command 测-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = installEnvironment({ root, home: root, workspace: root, dataDir: root }, process.execPath);
  assert.equal(f.env.PATH.split(delimiter).length, 3);
  assert.ok(f.env.PATH.split(delimiter).every(path => path.startsWith(realpathSync(root) + '/')));
  assert.equal(f.env.SHELL, undefined);
  assert.equal(resolveCommand(f), 'missing');
  const old = join(f.legacy, 'kimi');
  writeFileSync(old, '#!/bin/sh\n# kimi_cli migration fixture\necho legacy-fixture\n', { mode: 0o755 });
  const bin = installedBin(f.prefix, 'global');
  const entry = join(installedPackageDir(f.prefix, 'global'), 'dist', 'main.mjs');
  mkdirSync(dirname(bin), { recursive: true });
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, '#!/bin/sh\necho current\n', { mode: 0o755 });
  symlinkSync(entry, bin);
  const version = command => execFileSync(command, ['--version'], { env: f.env, cwd: root, encoding: 'utf8' }).trim();
  assert.equal(version(bin), 'current');
  assert.equal(resolveCommand(f), 'legacy');
  assert.equal(version('kimi'), 'legacy-fixture');
  renameSync(old, join(f.legacy, 'kimi-legacy'));
  assert.equal(resolveCommand(f), 'installed');
  assert.equal(version('kimi'), 'current');
  symlinkSync(process.execPath, old);
  assert.throws(() => resolveCommand(f), /Refusing/);
});

await test('the preserved command must still run by name', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'npm backup 测-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = installEnvironment({ root, home: root, workspace: root, dataDir: root }, process.execPath);
  const backup = join(f.legacy, 'kimi-legacy');
  assert.equal(legacyBackup(f), false);
  writeFileSync(backup, '#!/bin/sh\n# kimi_cli migration fixture\necho legacy-fixture\n', { mode: 0o644 });
  assert.throws(() => legacyBackup(f));
  chmodSync(backup, 0o755);
  assert.equal(legacyBackup(f), true);
  writeFileSync(backup, '#!/bin/sh\necho legacy-fixture\n');
  assert.throws(() => legacyBackup(f), /Legacy backup/);
});

await test('the known npm 12 observation cannot hide a broken clean install or a missing result', () => {
  const judge = (first, second, npm = '12.2.3', policy = 'default') => observationExitCode({
    npm, policy, rows: [{ migration: false, status: first }, { migration: true, status: second }],
  });
  assert.equal(judge('passed', 'passed'), 0);
  assert.equal(judge('passed', 'legacy-first'), 2);
  assert.equal(judge('passed', 'legacy-first', '11.19.0'), 1);
  assert.equal(judge('passed', 'legacy-first', '12.2.3', 'allow'), 1);
  assert.equal(judge('incomplete', 'legacy-first'), 1);
  assert.equal(judge('passed', 'incomplete'), 1);
  assert.equal(observationExitCode({ rows: [] }), 1);
});

await test('the observation reuses the Linux nightly artifact and stays out of the scorecard', () => {
  const workflow = parse(readFileSync(new URL('../../.github/workflows/release-artifacts.yml', import.meta.url), 'utf8'));
  const steps = workflow.jobs.checks.steps;
  const probe = steps.find(step => step.id === 'npm-command');
  assert.match(probe.if, /inputs.id == 'linux'/);
  assert.equal(probe['continue-on-error'], true);
  const ci = parse(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  assert.equal(probe.run, 'bash scripts/release-smoke/observe-npm.sh');
  const pr = ci.jobs.build.steps.find(step => step.run?.includes(probe.run));
  assert.equal(pr.if, "github.event_name == 'pull_request'");
  assert.equal(pr['continue-on-error'], true);
  assert.match(pr.run, /git diff .*HEAD\^ HEAD/);
  const observer = readFileSync(new URL('./observe-npm.sh', import.meta.url), 'utf8');
  assert.match(observer, /TESTKIT_CLI_ENTRY/);
  assert.match(observer, /--tarball/);
  assert.doesNotMatch(observer, /dangerously-allow|--policy|e2e-results/);
  assert.equal(steps.some(step => step.with?.path?.endsWith('/cli-command.json')), true);
});
