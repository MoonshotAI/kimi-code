import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';
import { NPM_PATH_REPAIR } from '../../apps/kimi-code/scripts/postinstall/takeover.mjs';
import { globalInstallProblem, installedBin, installedPackageDir, POSTINSTALL_WARNING } from './cli.mjs';
import { installEnvironment, legacyBackup, legacyCommand, observationExitCode, resolveCommand, verificationExitCode } from './install-path.mjs';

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
  writeFileSync(old, legacyCommand, { mode: 0o755 });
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
  writeFileSync(backup, legacyCommand, { mode: 0o644 });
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

await test('npm setup instructions match the CLI package Node.js requirement', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const { engines } = JSON.parse(read('apps/kimi-code/package.json'));
  for (const file of ['apps/kimi-code/README.md', 'docs/en/guides/getting-started.md', 'docs/zh/guides/getting-started.md']) {
    const intro = read(file).split('npm install -g @moonshot-ai/kimi-code')[0].split(/^### /m).at(-1);
    const minimum = intro.match(/Node\.js\s+(\d+\.\d+\.\d+) (?:or later|或更高版本)/)?.[1];
    assert.ok(minimum, `Missing minimum Node.js version for npm in ${file}`);
    assert.equal(`>=${minimum}`, engines.node, file);
  }
});

await test('npm stays a single command and only the recovery guide runs the verified repair', () => {
  const snippets = path => {
    const text = readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
    return [...text.matchAll(/^```sh(?: .*?)?\n([^`]+)```/gm)]
      .map(match => match[1].trim().replaceAll(/\\\n\s*/g, ''))
      .filter(command => /npm install -g |doctor path --fix/.test(command));
  };
  const install = 'npm install -g @moonshot-ai/kimi-code';
  assert.deepEqual(snippets('apps/kimi-code/README.md'), [install]);
  for (const locale of ['en', 'zh']) {
    assert.deepEqual(snippets(`docs/${locale}/guides/getting-started.md`), [install, install + '@latest', NPM_PATH_REPAIR]);
    assert.deepEqual(snippets(`docs/${locale}/guides/migration.md`), []);
  }
});

await test('a failed repair never runs an unknown kimi or installs anything', { skip: process.platform === 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'npm recovery 测-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { PATH: root, HOME: root };
  const tool = (name, script) => writeFileSync(join(root, name), '#!/bin/sh\n' + script + '\n', { mode: 0o755 });
  tool('npm', '[ "$*" = "root -g" ] && echo "$HOME" || exit 2');
  tool('kimi', 'echo unexpected; exit 3');
  tool('node', 'printf "%s\\n" "$@"; exit 4');
  assert.throws(() => execFileSync('/bin/bash', ['-c', 'kimi() { echo unexpected; }; kimi-legacy() { :; }; ' + NPM_PATH_REPAIR], {
    env, cwd: root, stdio: 'pipe', encoding: 'utf8',
  }), error => {
    assert.equal(error.status, 4);
    assert.deepEqual(error.stdout.trim().split('\n'), [
      join(root, '@moonshot-ai/kimi-code/dist/main.mjs'), 'doctor', 'path', '--fix', 'kimi', 'kimi-legacy',
    ]);
    return true;
  });
});

await test('a failed documented recovery cannot be hidden by the raw npm 12 observation', () => {
  const report = {
    npm: '12.2.3', policy: 'default',
    rows: [{ migration: false, status: 'passed' }, { migration: true, status: 'legacy-first' }],
  };
  const rawExitCode = observationExitCode(report);
  assert.equal(rawExitCode, 2);
  const documented = { status: 'passed', stage: 'print', before: 'legacy', after: 'installed', backup: true };
  assert.equal(verificationExitCode({ rawExitCode, documented }), 0);
  assert.equal(verificationExitCode({ rawExitCode: 1, documented }), 1);
  assert.equal(verificationExitCode({ rawExitCode }), 1);
  for (const missing of [{ status: 'incomplete' }, { stage: 'install' }, { after: 'legacy' }, { backup: false }]) {
    assert.equal(verificationExitCode({ rawExitCode, documented: { ...documented, ...missing } }), 1);
  }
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
  assert.equal(pr['continue-on-error'], undefined);
  assert.match(pr.run, /doctor/);
  assert.match(pr.run, /git diff .*HEAD\^ HEAD/);
  const observer = readFileSync(new URL('./observe-npm.sh', import.meta.url), 'utf8');
  assert.match(observer, /TESTKIT_CLI_ENTRY/);
  assert.match(observer, /--tarball/);
  assert.match(observer, /--check-repair/);
  assert.doesNotMatch(observer, /dangerously-allow|--policy|e2e-results/);
  assert.equal(steps.some(step => step.with?.path?.endsWith('/cli-command.json')), true);
});
