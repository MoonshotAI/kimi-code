import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

const desktop = true;
const releaseScript = fileURLToPath(new URL('./release.mjs', import.meta.url));
const versionScript = fileURLToPath(new URL('./version-release.mjs', import.meta.url));
const dirs = [];
const sha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);
const branch = 'release/test';
const name = desktop ? 'kimi-code-app' : '@moonshot-ai/kimi-code';
const path = desktop ? 'apps/desktop' : 'apps/kimi-code';
const tag = desktop ? `kimi-code-desktop@1.0.1` : `${name}@1.0.1`;

function fixture(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'release-test-'));
  dirs.push(dir);
  mkdirSync(join(dir, path), { recursive: true });
  mkdirSync(join(dir, '.changeset'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'release-fixture', private: true }));
  const pkg = { name, version: '1.0.1', private: desktop };
  writeFileSync(join(dir, path, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(dir, path, 'CHANGELOG.md'), '# Changelog\n\n## 1.0.1\n\nFix a bug.\n\n## 1.0.0\n\nOld notes.\n');
  writeFileSync(join(dir, '.changeset/README.md'), '# Changesets');
  writeFileSync(join(dir, '.changeset/release-plan.json'), JSON.stringify({ branch, packages: [{ ...pkg, path }] }));
  const state = {
    tags: {}, releases: {}, calls: [], ...overrides,
  };
  writeFileSync(join(dir, 'state.json'), JSON.stringify(state));
  writeFileSync(join(dir, 'bin/gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const file = process.env.RELEASE_TEST_STATE;
const state = JSON.parse(fs.readFileSync(file));
const args = process.argv.slice(2);
state.calls.push(args);
function done(value) { fs.writeFileSync(file, JSON.stringify(state)); console.log(JSON.stringify(value)); }
function missing() { fs.writeFileSync(file, JSON.stringify(state)); console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
if (state.apiError) { console.error('gh: Forbidden (HTTP 403)'); process.exit(1); }
const endpoint = args[1] || '';
if (args[0] === 'api') {
  if (endpoint === 'graphql') {
    const tag = args.find(x => x.startsWith('tag=')).slice(4);
    done({ data: { repository: { release: state.releases[tag] ? { isDraft: state.releases[tag].draft } : null } } });
  } else if (endpoint.includes('/git/ref/tags/')) {
    const tag = decodeURIComponent(endpoint.split('/git/ref/tags/')[1]);
    if (!state.tags[tag]) missing();
    done({ object: { type: 'commit', sha: state.tags[tag] } });
  } else if (endpoint.endsWith('/git/refs')) {
    const tag = args.find(x => x.startsWith('ref=')).slice('ref=refs/tags/'.length);
    state.tags[tag] = args.find(x => x.startsWith('sha=')).slice(4);
    done({});
  } else if (endpoint.includes('/releases/tags/')) {
    const tag = decodeURIComponent(endpoint.split('/releases/tags/')[1]);
    if (!state.releases[tag]) missing();
    done(state.releases[tag]);
  } else throw new Error('Unexpected API: ' + endpoint);
} else if (args[0] === 'release' && args[1] === 'create') {
  state.releases[args[2]] = { draft: true, title: args[args.indexOf('--title') + 1], notes: fs.readFileSync(0, 'utf8'), assets: [] };
  done({});
} else if (args[0] === 'release' && args[1] === 'view') {
  if (!state.releases[args[2]]) missing();
  done({ assets: state.releases[args[2]].assets || [] });
} else if (args[0] === 'release' && args[1] === 'edit') {
  if (args.includes('--draft=false')) state.releases[args[2]].draft = false;
  if (args.includes('--title')) state.releases[args[2]].title = args[args.indexOf('--title') + 1];
  done({});
} else throw new Error('Unexpected command: ' + args);
`, { mode: 0o755 });
  writeFileSync(join(dir, 'bin/pnpm'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = ${JSON.stringify(path)};
const file = path + '/package.json';
const pkg = JSON.parse(fs.readFileSync(file));
if (process.argv.includes('list')) console.log(JSON.stringify([{ path: process.cwd() }, { path: process.cwd() + '/' + path }]));
else if (process.argv.slice(2).join(' ') === 'changeset version') {
  pkg.version = '1.0.2';
  fs.writeFileSync(file, JSON.stringify(pkg));
  fs.unlinkSync('.changeset/fix.md');
} else throw new Error('Unexpected pnpm command');
`, { mode: 0o755 });
  return {
    dir,
    env: { ...process.env, PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, RELEASE_TEST_STATE: join(dir, 'state.json'),
      GITHUB_REPOSITORY: 'example/project', GITHUB_REF: `refs/heads/${branch}`, GITHUB_REF_NAME: branch,
      GITHUB_SHA: sha, GITHUB_OUTPUT: join(dir, 'output') },
    state: () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')),
  };
}

function run(f, command, env = {}) {
  return spawnSync(process.execPath, [releaseScript, command], { cwd: f.dir, env: { ...f.env, ...env }, encoding: 'utf8' });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('accepts only the tested release commit', () => {
  const f = fixture();
  assert.equal(run(f, 'check').status, 0);
  assert.equal(run(f, 'check', { GITHUB_SHA: otherSha, RELEASE_SHA: sha }).status, 0);
  for (const invalid of ['', 'main', sha.slice(0, 8)]) {
    assert.match(run(f, 'check', { GITHUB_SHA: invalid }).stderr, /full commit SHA/);
  }
  assert.match(run(f, 'check', { GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main' }).stderr, /release\/\*/);
  assert.match(run(f, 'check', { GITHUB_REF: `refs/tags/${branch}` }).stderr, /release\/\*/);
});

test('rejects an old plan and unconsumed changesets', () => {
  const f = fixture();
  writeFileSync(join(f.dir, '.changeset/fix.md'), '---\n---\n');
  assert.match(run(f, 'check').stderr, /Unconsumed changesets/);
  rmSync(join(f.dir, '.changeset/fix.md'));
  writeFileSync(join(f.dir, path, 'package.json'), JSON.stringify({ name, version: '1.0.2', private: desktop }));
  assert.match(run(f, 'check').stderr, /no longer matches/);
  const next = fixture();
  assert.match(run(next, 'check', { GITHUB_REF: 'refs/heads/release/next', GITHUB_REF_NAME: 'release/next' }).stderr, /version PR/);
});

void test('release plan checks do not depend on a separate CI run', () => {
  const f = fixture({ tags: { [tag]: sha } });
  assert.equal(run(f, 'check').status, 0);
  assert.equal(f.state().calls.some(args => args[1]?.includes('/actions/workflows/')), false);
});

test('API failure and existing tags on another commit stop publication', () => {
  assert.match(run(fixture({ apiError: true }), 'prepare').stderr, /Forbidden/);
  assert.match(run(fixture({ tags: { [tag]: otherSha } }), 'prepare').stderr, /another commit/);
});

test('prepares a draft and retries an interrupted release from the same SHA', () => {
  const f = fixture();
  assert.equal(run(f, 'prepare').status, 0);
  assert.equal(f.state().tags[tag], sha);
  assert.equal(f.state().releases[tag].draft, true);
  assert.equal(f.state().releases[tag].title, 'Kimi Code Desktop 1.0.1');
  assert.match(f.state().releases[tag].notes, /Fix a bug/);
  assert.ok(f.state().releases[tag].notes.includes(`/releases/download/${tag}/Windows-Bash-Sources.tar`));
  assert.doesNotMatch(f.state().releases[tag].notes, /Old notes/);
  assert.match(readFileSync(join(f.dir, 'output'), 'utf8'), /build=true/);
  assert.equal(run(f, 'prepare').status, 0);
  assert.equal(f.state().calls.filter(x => x[0] === 'release' && x[1] === 'create').length, 1);
  assert.equal(run(f, 'finish').status, 0);
  assert.equal(f.state().releases[tag].draft, false);
  writeFileSync(join(f.dir, 'output'), '');
  assert.equal(run(f, 'prepare').status, 0);
  assert.match(readFileSync(join(f.dir, 'output'), 'utf8'), /build=false/);
});

function addCliToPlan(f) {
  const cli = { name: '@moonshot-ai/kimi-code', path: 'apps/kimi-code', version: '2.0.0', private: false };
  mkdirSync(join(f.dir, cli.path), { recursive: true });
  writeFileSync(join(f.dir, cli.path, 'package.json'), JSON.stringify(cli));
  writeFileSync(join(f.dir, cli.path, 'CHANGELOG.md'), '# Changelog\n\n## 2.0.0\n\nCLI notes.\n\n## 1.9.0\n\nOlder CLI notes.\n');
  const planFile = join(f.dir, '.changeset/release-plan.json');
  const plan = JSON.parse(readFileSync(planFile, 'utf8'));
  plan.packages.push(cli);
  writeFileSync(planFile, JSON.stringify(plan));
  return { cli, plan, planFile };
}

void test('CLI draft release is prepared from the release tag and changelog without duplicating runs', () => {
  const f = fixture();
  assert.match(run(f, 'prepare-cli', { RELEASE_TAG: 'wrong' }).stderr, /does not match the release plan/);
  const { cli } = addCliToPlan(f);
  const releaseTag = `${cli.name}@${cli.version}`;
  assert.match(run(f, 'prepare-cli', { RELEASE_TAG: '' }).stderr, /does not match the release plan/);
  assert.match(run(f, 'prepare-cli', { RELEASE_TAG: `${cli.name}@2.0.1` }).stderr, /does not match the release plan/);
  assert.equal(run(f, 'prepare-cli', { RELEASE_TAG: releaseTag }).status, 0);
  assert.equal(f.state().tags[releaseTag], sha);
  const release = f.state().releases[releaseTag];
  assert.equal(release.draft, true);
  assert.equal(release.title, 'Kimi Code CLI 2.0.0');
  assert.match(release.notes, /CLI notes/);
  assert.doesNotMatch(release.notes, /Older CLI notes/);
  assert.equal(run(f, 'prepare-cli', { RELEASE_TAG: releaseTag }).status, 0);
  assert.equal(f.state().calls.filter(x => x[0] === 'release' && x[1] === 'create').length, 1);

  const moved = fixture({ tags: { [releaseTag]: otherSha } });
  addCliToPlan(moved);
  assert.match(run(moved, 'prepare-cli', { RELEASE_TAG: releaseTag }).stderr, /another commit/);
});

void test('native asset recovery checks the draft release assets on the release tag without requiring npm first', () => {
  const f = fixture();
  const { cli } = addCliToPlan(f);
  const releaseTag = `${cli.name}@${cli.version}`;
  const files = ['kimi-code-linux-x64.zip', 'manifest.json'];
  const dist = join(f.dir, 'dist-native-release');
  mkdirSync(dist);
  for (const file of [...files, 'manifest-linux-x64.json']) writeFileSync(join(dist, file), file);
  const assets = files.map(name => ({ name, state: 'uploaded', size: 100 }));
  const state = f.state();
  state.tags[releaseTag] = sha;
  state.releases[releaseTag] = { draft: true, assets };
  writeFileSync(join(f.dir, 'bin/npm'), `#!/usr/bin/env node
process.stderr.write('npm must not be consulted before native upload');
process.exit(9);
`, { mode: 0o755 });
  const check = (extra = {}) => {
    writeFileSync(f.env.RELEASE_TEST_STATE, JSON.stringify(state));
    writeFileSync(f.env.GITHUB_OUTPUT, '');
    return run(f, 'check-cli-retry', { RELEASE_TAG: releaseTag, GITHUB_RUN_ATTEMPT: '1', ...extra });
  };
  for (const { remote, complete } of [
    { remote: [], complete: false },
    { remote: assets.slice(0, 1), complete: false },
    { remote: [assets[0], { ...assets[1], state: 'starter' }], complete: false },
    { remote: [assets[0], { ...assets[1], size: 0 }], complete: false },
    { remote: assets, complete: true },
  ]) {
    state.releases[releaseTag].assets = remote;
    const result = check();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.env.GITHUB_OUTPUT, 'utf8'), `complete=${complete}\n`);
  }
  state.releases[releaseTag].draft = false;
  state.releases[releaseTag].assets = assets;
  assert.equal(check().status, 0);
  assert.equal(readFileSync(f.env.GITHUB_OUTPUT, 'utf8'), 'complete=true\n');
  assert.notEqual(check({ RELEASE_TAG: `${cli.name}@2.0.1` }).status, 0);
  assert.match(check({ RELEASE_TAG: `${cli.name}@2.0.1` }).stderr, /does not match the release plan/);
  state.tags[releaseTag] = otherSha;
  assert.match(check().stderr, /another commit/);
  delete state.tags[releaseTag];
  assert.match(check().stderr, /Missing tag/);
});

void test('desktop only defers pnpm cache writes for a new CLI release, not a previously tagged version', () => {
  const f = fixture();
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: f.dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  const outputFor = (tag) => `tag=${tag}\ntargets=["darwin-arm64","darwin-x64","linux-arm64","linux-x64","win32-arm64","win32-x64"]\n`;
  assert.equal(run(f, 'plan-cli').status, 0);
  assert.equal(readFileSync(f.env.GITHUB_OUTPUT, 'utf8'), outputFor(''));

  const { cli, plan, planFile } = addCliToPlan(f);
  writeFileSync(f.env.GITHUB_OUTPUT, '');
  assert.equal(run(f, 'plan-cli').status, 0);
  assert.equal(readFileSync(f.env.GITHUB_OUTPUT, 'utf8'), outputFor(`${cli.name}@${cli.version}`));

  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '--quiet', '-m', 'prior release');
  git('-c', 'tag.gpgSign=false', 'tag', `${cli.name}@${cli.version}`);
  writeFileSync(f.env.GITHUB_OUTPUT, '');
  assert.equal(run(f, 'plan-cli').status, 0);
  assert.equal(readFileSync(f.env.GITHUB_OUTPUT, 'utf8'), outputFor(''));

  writeFileSync(planFile, JSON.stringify({ ...plan, packages: [cli] }));
  writeFileSync(f.env.GITHUB_OUTPUT, '');
  assert.equal(run(f, 'plan-cli', { GITHUB_SHA: git('rev-parse', 'HEAD') }).status, 0);
  assert.equal(readFileSync(f.env.GITHUB_OUTPUT, 'utf8'), outputFor(`${cli.name}@${cli.version}`));
});

void test('only CLI-only installs opt out of the Electron rebuild', () => {
  const f = fixture();
  const marker = join(f.dir, 'electron-rebuilt');
  const bin = join(f.dir, 'bin', process.platform === 'win32' ? 'electron-rebuild.cmd' : 'electron-rebuild');
  writeFileSync(bin, process.platform === 'win32' ? '@echo off\r\ntype nul > "%REBUILD_MARKER%"\r\n' : '#!/bin/sh\ntouch "$REBUILD_MARKER"\n', { mode: 0o755 });
  const script = fileURLToPath(new URL('../apps/desktop/scripts/rebuild-native.mjs', import.meta.url));
  for (const skip of ['1', '']) {
    const result = spawnSync(process.execPath, [script], { env: { ...f.env, REBUILD_MARKER: marker, KIMI_SKIP_DESKTOP_PTY_REBUILD: skip } });
    assert.equal(result.status, 0, result.stderr.toString());
    if (skip === '1') assert.throws(() => readFileSync(marker), { code: 'ENOENT' });
    else assert.equal(readFileSync(marker).length, 0);
  }
});

void test('workflow release titles use product names and full versions', () => {
  const workflow = (name) => readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), 'utf8');
  const stable = workflow('release.yml');
  assert.match(stable, /RELEASE_VERSION: \$\{\{ steps\.kimi-release\.outputs\.version \}\}/);
  assert.match(stable, /gh release edit "\$RELEASE_TAG" --title "Kimi Code CLI \$\{RELEASE_VERSION\}"/);
  const canary = workflow('canary-release.yml');
  assert.equal(canary.split('--title "Kimi Code CLI ${CANARY_VERSION}"').length - 1, 2);
  assert.doesNotMatch(canary, /--title "\$CANARY_TAG"/);
  const desktop = workflow('desktop-build.yml');
  assert.match(desktop, /--title "Kimi Code Desktop \$\{version\}"/);
  assert.doesNotMatch(desktop, /--title "Kimi Code Canary/);
});

void test('Windows Bash verification handles literal executable names and the Actions summary file', async (t) => {
  const workflow = readFileSync(new URL('../.github/workflows/desktop-build.yml', import.meta.url), 'utf8');
  const step = workflow.split('      - name: Verify Windows Bash runtime\n')[1]?.split('\n      - name:')[0];
  assert.ok(step);
  await t.test('does not treat [.exe as a wildcard when checking signatures', () => {
    assert.match(step, /Get-AuthenticodeSignature -LiteralPath \$file\.FullName/);
  });
  await t.test('appends both size reports to the PowerShell environment path', () => {
    for (const label of ['Windows Bash runtime:', 'Windows installer size:']) {
      const report = step.split('\n').find(line => line.trimStart().startsWith(`"${label}`));
      assert.match(report ?? '', />> "\$env:GITHUB_STEP_SUMMARY"$/);
    }
  });
});

void test('Windows installers and their corresponding sources ship through the same release channels', () => {
  const workflow = readFileSync(new URL('../.github/workflows/desktop-build.yml', import.meta.url), 'utf8');
  const steps = workflow.split('      - name: ');
  const release = steps.find(step => step.startsWith('Upload release bundle\n'));
  const preview = steps.find(step => step.startsWith('Upload Windows Preview Bash sources\n'));
  assert.ok(release?.includes('apps/desktop/dist-app/Windows-Bash-Sources.tar'));
  assert.ok(preview?.includes('apps/desktop/dist-app/Windows-Bash-Sources.tar'));
  assert.ok(preview.includes("runner.os == 'Windows' && inputs.preview"));
  assert.match(workflow, /steps\.upload-preview-sources\.outputs\.artifact-url/);
  assert.match(workflow, /--bundle-sources apps\/desktop\/dist-app/);
});

void test('a regular Desktop build prepares Bash without running dev or dist first', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-build-hook-'));
  dirs.push(dir);
  const { scripts } = JSON.parse(readFileSync(new URL('../apps/desktop/package.json', import.meta.url), 'utf8'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: {
    prebuild: scripts.prebuild,
    'prepare:windows-bash': `node -e "require('node:fs').writeFileSync('runtime-ready', 'yes')"`,
    'build:renderer': `node -e "require('node:fs').writeFileSync('renderer-ready', 'yes')"`,
    build: `node -e "for (const f of ['runtime-ready','renderer-ready']) require('node:fs').accessSync(f)"`,
  } }));
  const result = spawnSync('npm', ['run', 'build', '--silent'], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(result.status, 0, result.stderr);
});

void test('the Windows Bash smoke checks reject broken command lookup and diff errors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'windows-bash-smoke-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const script = fileURLToPath(new URL('../apps/desktop/scripts/verify-windows-bash.sh', import.meta.url)).replaceAll('\\', '/');
  const runCheck = (command, ...args) => spawnSync('bash', ['--noprofile', '--norc', '-c', `source "$1"; shift; ${command} "$@"`, 'smoke-test', script, ...args], {
    cwd: dir, env: { ...process.env, BASH_ENV: '' }, encoding: 'utf8',
  });
  const commands = () => runCheck('PATH="$PWD/bin"; check_commands', 'cat', 'awk', 'sed');
  for (const tool of ['cat', 'awk', 'sed']) writeFileSync(join(bin, tool), '#!/bin/sh\n', { mode: 0o755 });
  const complete = commands();
  assert.equal(complete.status, 0, complete.stderr);
  await t.test('Git on the isolated PATH is a hard failure', () => {
    writeFileSync(join(bin, 'git'), '#!/bin/sh\n', { mode: 0o755 });
    const result = spawnSync('bash', ['-c', 'PATH="$PWD/bin"; exec "$BASH" -s -- marker'], {
      cwd: dir, env: { ...process.env, BASH_ENV: '' }, input: readFileSync(script), encoding: 'utf8',
    });
    rmSync(join(bin, 'git'));
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /unexpected git/i);
  });
  await t.test('one missing command fails even when the others exist', () => {
    rmSync(join(bin, 'awk'));
    const result = commands();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /missing.*command: awk/i);
  });
  writeFileSync(join(dir, 'left'), 'alpha\nbeta\n');
  writeFileSync(join(dir, 'right'), 'alpha\n');
  const different = runCheck('check_different_files', 'left', 'right');
  assert.equal(different.status, 0, different.stderr);
  for (const [file, code] of [['left', 0], ['missing-file', 2]]) {
    await t.test(`diff exit ${code} is not an expected difference`, () => {
      const result = runCheck('check_different_files', 'left', file);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, new RegExp(`diff.*expected 1.*got ${code}`));
    });
  }
});

void test('release workflow runs candidate tests directly and supports manual SHA reruns', () => {
  const source = readFileSync(fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)), 'utf8');
  const { jobs } = parse(source);
  assert.match(source, /workflow_dispatch:[\s\S]*sha:/);
  assert.match(jobs.candidate.if, /workflow_dispatch/);
  const tests = jobs['candidate-tests'];
  assert.equal(tests.needs, 'candidate');
  assert.equal(tests.if, "needs.candidate.outputs.publish == 'true'");
  assert.equal(tests.steps[0].with.ref, '${{ needs.candidate.outputs.sha }}');
  assert.ok(tests.strategy.matrix.shard.length > 1);
  assert.ok(tests.steps.some((step) => /^pnpm run test --shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\} --exclude='[^']+\/tests\/renderer\/core\/reconnect\/[^']+'$/.test(step.run ?? '')));
  assert.doesNotMatch(source, /gh workflow run ci\.yml/);
  assert.doesNotMatch(source, /gh run watch/);
  assert.doesNotMatch(source, /ci-run-id/);
  const ci = readFileSync(fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url)), 'utf8');
  const ciOn = parse(ci).on;
  assert.deepEqual(ciOn.push.branches, ['main', 'release/*']);
  assert.deepEqual(ciOn.pull_request, { types: ['opened', 'synchronize', 'reopened', 'ready_for_review'] });
});

void test('every release job waits for the candidate unit tests to pass', () => {
  const { jobs } = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)), 'utf8'));
  const needsOf = (name) => [jobs[name].needs ?? []].flat();
  const waitsForTests = (name, seen = new Set()) =>
    needsOf(name).some((dependency) => {
      if (dependency === 'candidate-tests') return true;
      if (seen.has(dependency)) return false;
      seen.add(dependency);
      return waitsForTests(dependency, seen);
    });
  for (const name of Object.keys(jobs)) {
    if (['version', 'candidate', 'candidate-tests'].includes(name)) continue;
    assert.ok(waitsForTests(name), `${name} must wait for candidate-tests`);
    assert.doesNotMatch(String(jobs[name].if ?? ''), /always\(\)|failure\(\)|cancelled\(\)/, `${name} must not run when candidate-tests fails`);
  }
});

void test('release plan verification passes a GitHub token for tag lookups', () => {
  const workflow = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)), 'utf8'));
  const verify = workflow.jobs.candidate.steps.find((step) => step.run === 'node scripts/release.mjs check');
  assert.ok(verify);
  assert.equal(verify.env.GH_TOKEN, '${{ github.token }}');
});

void test('native assets reach the CLI release draft before npm publish, and docs deploy last', () => {
  const { jobs } = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)), 'utf8'));
  const needsOf = (name) => [jobs[name].needs ?? []].flat();
  assert.ok(!needsOf('publish-native-assets').includes('release'));
  assert.ok(needsOf('release').includes('publish-native-assets'));
  assert.ok(!String(jobs['publish-native-assets'].if).includes('needs.release'));
  assert.deepEqual(needsOf('deploy-docs'), ['publish-native-assets', 'release']);

  const nativeSteps = jobs['publish-native-assets'].steps;
  const prepIndex = nativeSteps.findIndex((step) => step.run === 'node scripts/release.mjs prepare-cli');
  const uploadIndex = nativeSteps.findIndex((step) => step.run?.includes('gh release upload "$RELEASE_TAG"'));
  assert.ok(prepIndex >= 0 && uploadIndex > prepIndex);
  assert.equal(nativeSteps[uploadIndex].if, "steps.retry.outputs.complete == 'false'");

  const releaseSteps = jobs.release.steps;
  const changesetsIndex = releaseSteps.findIndex((step) => step.id === 'changesets');
  const publishReleaseIndex = releaseSteps.findIndex((step) => step.run === 'gh release edit "$RELEASE_TAG" --draft=false');
  assert.ok(changesetsIndex >= 0 && publishReleaseIndex > changesetsIndex);
  assert.equal(releaseSteps[changesetsIndex].with.createGithubReleases, 'false');
});

void test('CLI draft release uses the selected release commit when dispatch specifies a sha', () => {
  const { jobs } = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)), 'utf8'));
  const step = jobs['publish-native-assets'].steps.find((item) => item.run === 'node scripts/release.mjs prepare-cli');
  assert.ok(step);
  assert.equal(step.env.RELEASE_SHA, '${{ needs.candidate.outputs.sha }}');
});

void test('canary uploads native assets into a draft prerelease, publishes npm, then promotes it', () => {
  const workflow = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/canary-release.yml', import.meta.url)), 'utf8'));
  const steps = workflow.jobs.publish.steps;
  const names = steps.map((step) => step.name);
  const guardIndex = names.indexOf('Reject stale publish');
  const draftIndex = names.indexOf('Prepare draft prerelease');
  const npmIndex = names.indexOf('Publish to npm (canary dist-tag)');
  const publicIndex = names.indexOf('Publish GitHub prerelease');
  assert.ok(guardIndex >= 0 && draftIndex > guardIndex && npmIndex > draftIndex && publicIndex > npmIndex);
  assert.ok(steps[draftIndex].run.includes('gh release upload "$CANARY_TAG"'));
  assert.ok(steps[publicIndex].run.includes('--draft=false'));
});

void test('VS Code publish supports manual dispatch only for commits on a release branch', () => {
  const workflow = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/vscode-publish.yml', import.meta.url)), 'utf8'));
  assert.equal(workflow.on.workflow_dispatch.inputs.sha.required, false);
  assert.equal(workflow.on.workflow_dispatch.inputs.sha.default, '');
  assert.equal(workflow.jobs.publish.if, "github.repository_owner == 'MoonshotAI'");
  const [branchCheck, checkout] = workflow.jobs.publish.steps;
  assert.equal(branchCheck.id, 'branch');
  assert.equal(checkout.uses, 'actions/checkout@v6');
  for (const ref of ['refs/heads/main', 'refs/tags/v1.0.0', 'refs/pull/1/merge']) {
    const result = spawnSync('bash', ['-c', branchCheck.run], {
      env: { ...process.env, RELEASE_REF: ref },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, ref);
    assert.match(result.stderr, /requires a release\/\* branch/);
  }
  assert.equal(spawnSync('bash', ['-c', branchCheck.run], { env: { ...process.env, RELEASE_REF: 'refs/heads/release/test' } }).status, 0);
  const resolve = workflow.jobs.publish.steps.find((step) => step.id === 'commit');
  assert.ok(resolve);
  assert.equal(resolve.if, "github.event_name == 'workflow_dispatch'");

  const dir = mkdtempSync(join(tmpdir(), 'vscode-dispatch-'));
  dirs.push(dir);
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const commit = (message) => {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet', '--bare', join(dir, 'origin.git'));
  git('init', '--quiet', '-b', 'release/test');
  git('remote', 'add', 'origin', join(dir, 'origin.git'));
  const first = commit('first');
  const second = commit('second');
  git('push', '--quiet', 'origin', 'release/test');
  git('switch', '--quiet', '-c', 'feat/unmerged');
  const unmerged = commit('unmerged');

  const runResolve = (checkout, env) => {
    git('checkout', '--quiet', '--detach', checkout);
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', resolve.run], {
      cwd: repo,
      env: { ...process.env, GITHUB_OUTPUT: output, REQUESTED_SHA: '', EVENT_SHA: second, RELEASE_BRANCH: 'release/test', ...env },
      encoding: 'utf8',
    });
    return { status: result.status, output: readFileSync(output, 'utf8'), stderr: result.stderr };
  };

  assert.deepEqual(runResolve(second, {}), { status: 0, output: `sha=${second}\n`, stderr: '' });
  assert.deepEqual(runResolve(first, { REQUESTED_SHA: first }), { status: 0, output: `sha=${first}\n`, stderr: '' });
  assert.match(runResolve(first, { REQUESTED_SHA: first.slice(0, 8) }).stderr, /full commit SHA/);
  const offBranch = runResolve(unmerged, { REQUESTED_SHA: unmerged });
  assert.equal(offBranch.status, 1);
  assert.match(offBranch.stderr, /is not on release branch release\/test/);
  assert.match(runResolve(second, { RELEASE_BRANCH: 'main' }).stderr, /requires a release\/\* branch/);
});

void test('VS Code publish gate checks marketplaces even when the version bump landed in an earlier release commit', () => {
  const workflow = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/vscode-publish.yml', import.meta.url)), 'utf8'));
  const gate = workflow.jobs.publish.steps.find((step) => step.id === 'gate');
  assert.ok(gate);
  const platforms = ['darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64'];
  const dir = mkdtempSync(join(tmpdir(), 'vscode-gate-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'apps/vscode'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'apps/vscode/package.json'), JSON.stringify({ name: 'kimi-code', version: '0.11.0' }));
  writeFileSync(join(dir, 'bin/git'), '#!/usr/bin/env node\nconsole.log(JSON.stringify({ version: process.env.PREV_VERSION }));\n', { mode: 0o755 });
  writeFileSync(join(dir, 'bin/curl'), '#!/usr/bin/env node\nprocess.exit(process.env.OVSX_ONLINE === \'true\' ? 0 : 22);\n', { mode: 0o755 });
  writeFileSync(join(dir, 'bin/pnpm'), `#!/usr/bin/env node\nconst targets = process.env.VSIX_ONLINE === 'true' ? ${JSON.stringify(platforms)} : [];\nconsole.log(JSON.stringify({ versions: [{ version: '0.11.0', targetPlatform: '' }, ...targets.map((targetPlatform) => ({ version: '0.11.0', targetPlatform }))] }));\n`, { mode: 0o755 });

  const runGate = (env) => {
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', gate.run], {
      cwd: dir,
      env: { ...process.env, PATH: `${join(dir, 'bin')}${delimiter}${process.env.PATH}`, GITHUB_OUTPUT: output, BEFORE_SHA: 'a'.repeat(40), PREV_VERSION: '0.10.0', OVSX_ONLINE: 'false', VSIX_ONLINE: 'false', ...env },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => line.split('=')));
  };

  assert.deepEqual(runGate({ PREV_VERSION: '0.11.0' }), { version: '0.11.0', ovsx_published: 'false', vsix_published: 'false', should_publish: 'true' });
  assert.deepEqual(runGate({ PREV_VERSION: '0.11.0', OVSX_ONLINE: 'true', VSIX_ONLINE: 'true' }), { version: '0.11.0', ovsx_published: 'true', vsix_published: 'true', should_publish: 'false' });
  assert.deepEqual(runGate({ OVSX_ONLINE: 'false', VSIX_ONLINE: 'true' }), { version: '0.11.0', ovsx_published: 'false', vsix_published: 'true', should_publish: 'true' });
  assert.deepEqual(runGate({ BEFORE_SHA: '', OVSX_ONLINE: 'true', VSIX_ONLINE: 'true' }), { version: '0.11.0', ovsx_published: 'true', vsix_published: 'true', should_publish: 'false' });
});

void test('desktop canary fetches the main base ref when resolving versions on main', () => {
  const workflow = parse(readFileSync(fileURLToPath(new URL('../.github/workflows/desktop-build.yml', import.meta.url)), 'utf8'));
  const steps = workflow.jobs['matrix-source'].steps;
  const fetchBase = steps.find((step) => step.name === 'Fetch Changesets base branch');
  assert.ok(fetchBase);
  assert.equal(fetchBase.run, 'git fetch --no-tags origin main:refs/heads/main');
  assert.match(fetchBase.if, /startsWith\(github\.ref, 'refs\/heads\/release\/'\)/);
  assert.match(fetchBase.if, /github\.ref == 'refs\/heads\/main'/);
  assert.match(fetchBase.if, /inputs\.canary/);
});

test('version command records the consumed changesets and changed package versions', () => {
  const f = fixture();
  writeFileSync(join(f.dir, '.changeset/fix.md'), '---\n---\n');
  const result = spawnSync(process.execPath, [versionScript], { cwd: f.dir, env: f.env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(readFileSync(join(f.dir, '.changeset/release-plan.json'), 'utf8'));
  assert.equal(plan.branch, branch);
  assert.deepEqual(plan.changesets, ['fix.md']);
  assert.deepEqual(plan.packages, [{ name, path, version: '1.0.2', private: desktop }]);
});

test('a later version PR retains earlier packages from the same release cycle', () => {
  const f = fixture();
  const earlier = { name: '@example/sdk', path: 'packages/sdk', version: '2.0.0', private: false };
  const planFile = join(f.dir, '.changeset/release-plan.json');
  const plan = JSON.parse(readFileSync(planFile, 'utf8'));
  plan.packages.push(earlier);
  plan.changesets = ['earlier.md'];
  writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(join(f.dir, '.changeset/fix.md'), '---\n---\n');
  const result = spawnSync(process.execPath, [versionScript], { cwd: f.dir, env: f.env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const next = JSON.parse(readFileSync(planFile, 'utf8'));
  assert.deepEqual(next.packages, [{ name, path, version: '1.0.2', private: desktop }, earlier]);
  assert.deepEqual(next.changesets, ['fix.md', 'earlier.md']);
});

test('the next release cycle discards the old package plan', () => {
  const f = fixture();
  const planFile = join(f.dir, '.changeset/release-plan.json');
  writeFileSync(planFile, JSON.stringify({ branch: 'release/old', changesets: ['old.md'], packages: [{ name: '@example/old' }] }));
  writeFileSync(join(f.dir, '.changeset/fix.md'), '---\n---\n');
  const result = spawnSync(process.execPath, [versionScript], { cwd: f.dir, env: f.env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const next = JSON.parse(readFileSync(planFile, 'utf8'));
  assert.equal(next.packages.length, 1);
  assert.deepEqual(next.changesets, ['fix.md']);
});

void test('skips desktop publication when the plan has no desktop package', () => {
  const f = fixture();
  mkdirSync(join(f.dir, 'packages/sdk'), { recursive: true });
  writeFileSync(join(f.dir, 'packages/sdk/package.json'), JSON.stringify({ name: '@example/sdk', version: '2.0.0' }));
  writeFileSync(join(f.dir, '.changeset/release-plan.json'), JSON.stringify({
    branch,
    packages: [{ name: '@example/sdk', path: 'packages/sdk', version: '2.0.0', private: false }],
  }));
  assert.equal(run(f, 'check').status, 0);
  assert.equal(run(f, 'prepare').status, 0);
  assert.match(readFileSync(join(f.dir, 'output'), 'utf8'), /build=false/);
  assert.equal(run(f, 'finish').status, 0);
  assert.deepEqual(f.state().tags, {});
  assert.deepEqual(f.state().releases, {});
});

test('publishes the triggering commit without querying CI runs', () => {
  const f = fixture();
  for (const command of ['check', 'prepare', 'finish']) {
    const result = run(f, command);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(f.state().tags[tag], sha);
  assert.equal(f.state().releases[tag].draft, false);
  assert.equal(f.state().calls.some(args => args[1]?.includes('/actions/workflows/')), false);
});
