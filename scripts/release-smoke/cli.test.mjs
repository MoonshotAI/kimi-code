import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { globalBinDir, globalInstallProblem, installedBin, installedPackageDir, isOutside, POSTINSTALL_COMMAND, POSTINSTALL_WARNING, prepareWorkDirectory, withPathFirst } from './cli.mjs';
import { needsShell, outputTail, resultsOf, shellArg } from './results.mjs';

const REPO = resolve(import.meta.dirname, '../..');

await test('finds the installed package and its command where npm puts them', () => {
  assert.equal(installedPackageDir('/p', 'local', 'linux'), join('/p', 'node_modules', '@moonshot-ai', 'kimi-code'));
  assert.equal(installedPackageDir('/p', 'global', 'darwin'), join('/p', 'lib', 'node_modules', '@moonshot-ai', 'kimi-code'));
  assert.equal(installedPackageDir('C:\\p', 'global', 'win32'), join('C:\\p', 'node_modules', '@moonshot-ai', 'kimi-code'));
  assert.equal(installedBin('/p', 'local', 'linux'), join('/p', 'node_modules', '.bin', 'kimi'));
  assert.equal(installedBin('C:\\p', 'local', 'win32'), join('C:\\p', 'node_modules', '.bin', 'kimi.cmd'));
  assert.equal(installedBin('/p', 'global', 'linux'), join('/p', 'bin', 'kimi'));
  assert.equal(installedBin('C:\\p', 'global', 'win32'), join('C:\\p', 'kimi.cmd'));
  assert.equal(globalBinDir('/p', 'darwin'), join('/p', 'bin'));
  assert.equal(globalBinDir('C:\\p', 'win32'), 'C:\\p');
});

await test('runs package managers and command shims through the shell only on Windows', () => {
  assert.equal(needsShell('npm', 'win32'), true);
  assert.equal(needsShell('pnpm', 'win32'), true);
  assert.equal(needsShell('C:\\p\\kimi.cmd', 'win32'), true);
  assert.equal(needsShell('C:\\node\\node.exe', 'win32'), false);
  assert.equal(needsShell('npm', 'linux'), false);
  assert.equal(needsShell('/p/bin/kimi', 'darwin'), false);
  assert.equal(shellArg('--prefix'), '--prefix');
  assert.equal(shellArg('D:\\a\\_temp\\kimi-cli\\pack\\moonshot-ai-kimi-code-2.9.1.tgz'), 'D:\\a\\_temp\\kimi-cli\\pack\\moonshot-ai-kimi-code-2.9.1.tgz');
  assert.equal(shellArg('C:\\Program Files\\x'), '"C:\\Program Files\\x"');
  assert.equal(shellArg('say "hi"'), '"say ""hi"""');
});

await test('puts a directory first on whichever PATH key the environment uses', () => {
  const delimiterOf = process.platform === 'win32' ? ';' : ':';
  assert.deepEqual(withPathFirst({ Path: 'a', HOME: '/h' }, 'bin'), { Path: `bin${delimiterOf}a`, HOME: '/h' });
  assert.deepEqual(withPathFirst({ PATH: 'a' }, 'bin'), { PATH: `bin${delimiterOf}a` });
  assert.deepEqual(withPathFirst({}, 'bin'), { PATH: `bin${delimiterOf}` });
});

await test('uses the physical work directory when a temporary path goes through a link', t => {
  const root = mkdtempSync(join(tmpdir(), 'release-smoke-link-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, 'volume');
  const alias = join(root, 'tmp');
  mkdirSync(target);
  symlinkSync(target, alias, 'junction');

  const work = prepareWorkDirectory(join(alias, 'cli'));
  assert.equal(work, realpathSync(join(target, 'cli')));
  assert.equal(isOutside(target, join(alias, 'cli')), false);
});

await test('tells a directory outside the repository from one inside it', () => {
  const outside = mkdtempSync(join(tmpdir(), 'release-smoke-cli-'));
  try {
    assert.equal(isOutside(REPO, outside), true);
    const inside = join(REPO, 'scripts', 'release-smoke');
    mkdirSync(inside, { recursive: true });
    assert.equal(isOutside(REPO, inside), false);
    assert.equal(isOutside(REPO, REPO), false);
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

await test('accepts a global install only when npm ran the postinstall and it did not warn', () => {
  const ran = `> ${POSTINSTALL_COMMAND}\n\nadded 1 package in 2s\n`;
  assert.equal(globalInstallProblem({ ok: true, output: ran, note: '' }), '');
  assert.match(globalInstallProblem({ ok: true, output: 'added 1 package in 2s\nnpm warn install-scripts 1 package has install scripts not yet covered by allowScripts\n', note: '' }), /^npm did not run the postinstall/);
  assert.match(globalInstallProblem({ ok: true, output: `${ran}${POSTINSTALL_WARNING}: EACCES\n`, note: '' }), /^postinstall warned/);
  assert.equal(globalInstallProblem({ ok: false, output: ran, note: 'npm install exited with 1' }), 'npm install exited with 1');
});

await test('keeps the last lines of long command output', () => {
  assert.equal(outputTail('a\nb\r\nc\n', 2), 'b\nc');
});

await test('writes the nightly results shape with only the failed checks as failures', () => {
  const artifact = { kind: 'cli', version: '2.9.1', file: 'pack/moonshot-ai-kimi-code-2.9.1.tgz' };
  assert.deepEqual(resultsOf({ project: 'cli-package', platform: 'linux', artifact, errors: [], checks: [{ title: 'pnpm pack', passed: true, note: '' }] }), {
    suite: 'artifacts',
    platform: 'linux',
    shard: null,
    status: 'passed',
    artifact,
    ran: 1,
    errors: [],
    failures: [],
  });
  const failed = resultsOf({
    project: 'cli-package',
    platform: 'win32',
    artifact,
    errors: ['Expected one .tgz'],
    checks: [
      { title: 'pnpm pack', passed: true, note: '' },
      { title: 'global install', passed: false, note: 'postinstall warned' },
    ],
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.ran, 2);
  assert.deepEqual(failed.errors, ['Expected one .tgz']);
  assert.deepEqual(failed.failures, [{ project: 'cli-package', file: artifact.file, title: 'global install', status: 'failed', note: 'postinstall warned' }]);
});
