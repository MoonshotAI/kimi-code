import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { create } from 'tar';
import { inspectArchive, integrityOf, stageArchive, verifyInstalled, webReferences } from './cli-archive.mjs';
import { globalBinDir, installTools, withPathFirst } from './cli.mjs';
import { onePass } from './cli-exercise.mjs';

await test('the global hook cannot discover the caller’s launchers or login shell', t => {
  const work = mkdtempSync(join(tmpdir(), 'cli install 测-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const tools = installTools(work);
  const bin = globalBinDir(join(work, 'global'));
  const env = withPathFirst(tools.env, bin);
  assert.deepEqual(env.PATH.split(delimiter), [bin, join(work, 'tools')]);
  assert.equal(env.SHELL, undefined);
  assert.equal(env.HOME, join(work, 'home'));
  assert.equal(env.npm_config_userconfig, join(work, 'home', '.npmrc'));
  const node = spawnSync('node', ['--version'], { cwd: work, env, encoding: 'utf8' });
  assert.equal(node.stdout.trim(), process.version);
});

const version = '2.10.1';
const name = '@moonshot-ai/kimi-code';
const html = '<script src="/boot.js"></script><script type="module" src="./assets/main.js?rev=5#x"></script>' +
  '<link rel="stylesheet" href="/assets/main.css"><link rel="icon" href="/favicon.ico">';

function fixture(t, changes = {}) {
  const work = mkdtempSync(join(tmpdir(), 'cli archive 测-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const root = join(work, 'package');
  const files = {
    'package.json': JSON.stringify({ name, version, bin: { kimi: 'dist/main.mjs' }, scripts: { postinstall: 'node scripts/postinstall.mjs' } }),
    'dist/main.mjs': '#!/usr/bin/env node\n',
    'scripts/postinstall.mjs': 'export {}',
    'web-dist/index.html': html,
    'web-dist/boot.js': 'boot()',
    'web-dist/assets/main.js': 'start()',
    'web-dist/assets/main.css': 'body {}',
    ...changes,
  };
  for (const [file, value] of Object.entries(files)) {
    if (value === null) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), value);
  }
  chmodSync(join(root, 'dist/main.mjs'), 0o755);
  const file = join(work, 'build.tgz');
  create({ cwd: work, file, gzip: true, sync: true }, ['package']);
  return { work, root, file, integrity: integrityOf(readFileSync(file)) };
}

await test('the expected digest selects one archive even if both versions match', t => {
  const a = fixture(t);
  const b = fixture(t, { 'dist/main.mjs': '#!/usr/bin/env node\nconsole.log(1)' });
  assert.throws(() => stageArchive(b.file, a.work, a.integrity), /integrity mismatch/);
  const staged = stageArchive(a.file, a.work, a.integrity);
  writeFileSync(a.file, '');
  assert.equal(integrityOf(readFileSync(staged)), a.integrity);
  assert.throws(() => inspectArchive(staged, name, '2.10'), /Expected/);
  assert.throws(() => inspectArchive(staged, 'other', version), /Expected/);
  const { required, missingIcons } = inspectArchive(staged, name, version);
  assert.deepEqual(missingIcons, ['favicon.ico']);
  verifyInstalled(a.root, required);
  writeFileSync(join(a.root, 'web-dist/assets/main.css'), 'changed');
  assert.throws(() => verifyInstalled(a.root, required), /web-dist\/assets\/main.css/);
});

await test('finds missing and empty local assets even when index.html exists', t => {
  for (const [file, value] of [['assets/main.js', null], ['boot.js', ''], ['assets/main.css', null]]) {
    const pack = fixture(t, { [`web-dist/${file}`]: value });
    assert.throws(() => inspectArchive(pack.file, name, version), error => error.message.endsWith(file));
  }
  const old = fixture(t, { 'web-dist/index.html': null, 'dist-web/index.html': html });
  assert.throws(() => inspectArchive(old.file, name, version), /web-dist\/index.html/);
});

await test('HTML comments, remote URLs, and icons cannot satisfy a local module requirement', () => {
  assert.throws(() => webReferences('<!--' + html + '--><script type=module src="https://outside.invalid/a.js"></script>'), /no local module/);
  assert.throws(() => webReferences('<base href="/sub/">' + html), /base/);
  const page = webReferences(html + '<link rel="modulepreload" href="/foo%20bar.js"><script src="data:text/javascript,foo"></script>');
  assert.deepEqual([...page.required], ['boot.js', 'assets/main.js', 'assets/main.css', 'foo bar.js']);
});

await test('repacking can reorder development dependencies but not conditional exports or runtime assets', t => {
  const check = (deps, conditions, script = 'start()') => {
    const manifest = {
      name, version, bin: { kimi: 'dist/main.mjs' }, scripts: { postinstall: 'node scripts/postinstall.mjs' },
      devDependencies: deps, exports: conditions, engines: { node: '>=24.15.0' },
    };
    const { file } = fixture(t, {
      'package.json': JSON.stringify(manifest),
      'README.md': 'If you prefer npm, use Node.js 22.19.0 or later:',
      'web-dist/assets/main.js': script,
    });
    return inspectArchive(file, name, version);
  };
  const first = { import: './a', default: './b' };
  const a = check({ foo: '1', bar: '2' }, first);
  const b = check({ bar: '2', foo: '1' }, first);
  assert.equal(a.node.agreement, false);
  assert.notEqual(a.required.get('package.json'), b.required.get('package.json'));
  assert.equal(a.contentDigest, b.contentDigest);
  assert.notEqual(a.contentDigest, check({ foo: '1', bar: '2' }, { default: './b', import: './a' }).contentDigest);
  assert.notEqual(a.contentDigest, check({ foo: '1', bar: '2' }, first, 'changed()').contentDigest);
});

await test('a missing module stops explicit verification before installation or entry export', t => {
  const { work, file, integrity } = fixture(t, { 'web-dist/assets/main.js': null });
  const envFile = join(work, 'env');
  const results = join(work, 'results.json');
  writeFileSync(envFile, '');
  const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, '--work', work, '--tarball', file, '--expected-version', version, '--integrity', integrity, '--export-entry', '--results', results], {
    env: { ...process.env, TESTKIT_CLI_BUILD: '', GITHUB_ENV: envFile },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(readFileSync(results, 'utf8'), /assets\/main.js/);
  assert.equal(readFileSync(envFile, 'utf8'), '');
});

await test('empty, failed, retried and skipped reports are not a passing product exercise', () => {
  const web = {
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
    errors: [],
    suites: [{ file: 'scenarios/conversation/chinese-prompt-and-reply.spec.ts',
      specs: [{ tests: [{ projectName: 'web', results: [{ status: 'passed' }] }] }] }],
  };
  assert.ok(!onePass('web', { ...web, suites: [] }));
  assert.ok(onePass('web', web));
  for (const bad of [{ expected: 0 }, { unexpected: 1 }, { flaky: 1 }, { skipped: 1 }]) {
    assert.ok(!onePass('web', { ...web, stats: { ...web.stats, ...bad } }));
  }
  const print = { success: true, numPassedTests: 1, numTotalTests: 1, numFailedTests: 0,
    testResults: [{ assertionResults: [{ status: 'passed', title: 'kimi -p frames text replies and exits' }] }] };
  assert.ok(onePass('print', print));
  assert.ok(!onePass('print', { ...print, numPassedTests: 0 }));
  assert.ok(!onePass('print', { ...print, success: false }));
});
