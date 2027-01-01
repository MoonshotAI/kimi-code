import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { trackedFiles } from './checks/ratchet.mjs';
import { AFTER_MERGE, MAX_SHARDS, SECOND_TUI_RUN, SHARD_COST_MS, UNDECLARED_READS, costOf, dependentsOf, leftForMain, readManifests, selectTargets, shardCount, withoutTests, workspacePatterns } from './select-vitest-targets.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

const manifests = {
  'packages/engine': { name: '@x/engine' },
  'packages/server': { name: '@x/server', dependencies: { '@x/engine': 'workspace:^' } },
  'packages/kap-server': { name: '@x/kap-server' },
  'packages/agent-core-v2': { name: '@x/agent-core-v2' },
  'packages/ui': { name: '@x/ui' },
  'apps/cli': { name: 'cli', devDependencies: { '@x/server': 'workspace:^', react: '^19' } },
  'apps/desktop': { name: 'desktop', peerDependencies: { '@x/ui': 'workspace:*' } },
  'tests/scenarios': { name: '@x/scenarios', devDependencies: { '@x/server': 'workspace:^' } },
  docs: { name: 'docs' },
};
const dependents = dependentsOf(manifests);
const select = changed => selectTargets({ changed, dependents });

await test('reads the package patterns of pnpm-workspace.yaml and stops at the next key', () => {
  const yaml = ['packages:', '  # comment', '  - packages/*', "  - 'apps/vis/server'", '  - "!packages/skip"', '', 'catalog:', '  - not-a-package'].join('\n');
  assert.deepEqual(workspacePatterns(yaml), ['packages/*', 'apps/vis/server', '!packages/skip']);
});

await test('reads every workspace pattern of this repository', () => {
  const patterns = workspacePatterns(readFileSync(new URL('../pnpm-workspace.yaml', import.meta.url), 'utf8'));
  assert.ok(patterns.includes('packages/*'));
  assert.ok(patterns.includes('tests/scenarios'));
});

await test('runs a changed package and every package that depends on it, through all dependency fields', () => {
  assert.deepEqual(select(['packages/engine/src/a.ts']), {
    mode: 'some',
    targets: ['apps/cli/', 'apps/desktop/tests/renderer/app/', 'apps/desktop/tests/renderer/core/shortcutKeySources.test.ts', 'packages/engine/', 'packages/server/', 'tests/scenarios/'],
    reason: '1 changed file(s)',
  });
  assert.deepEqual(select(['packages/ui/src/a.ts']).targets, ['apps/desktop/', 'packages/ui/']);
});

await test('runs only the leaf package when nothing depends on it', () => {
  assert.deepEqual(select(['apps/cli/src/a.ts', 'apps/cli/test/a.test.ts']).targets, ['apps/cli/']);
});

await test('runs every test when a file shared by all tests changes', () => {
  for (const path of ['pnpm-lock.yaml', 'package.json', 'vitest.config.ts', 'tsconfig.base.json', 'build/raw-text-plugin.mjs', 'patches/x.patch', 'scripts/vitest-l0-gate.mjs', 'scripts/select-vitest-targets.mjs', '.github/workflows/ci.yml', '.nvmrc']) {
    const selection = select(['apps/cli/src/a.ts', path]);
    assert.equal(selection.mode, 'all', path);
    assert.match(selection.reason, new RegExp(path.replaceAll('.', '\\.')));
  }
});

await test('runs every test for a file outside the packages that is not known to be test-free', () => {
  assert.equal(select(['new-root-config.json']).mode, 'all');
  assert.equal(select(['tests/new-suite/a.test.ts']).mode, 'all');
});

await test('runs nothing for files that no vitest test reads', () => {
  const selection = select(['.changeset/a.md', '.github/workflows/e2e.yml', 'scripts/release.mjs', 'scripts/icon-tools/brand/Original Logo.svg', 'AGENTS.md', 'tests/protected.yaml', 'skills/use-kimi-code/SKILL.md', 'contributing/skills/write-tui/DESIGN.md', 'release-notes/2.0.0/en.md']);
  assert.deepEqual(selection, { mode: 'none', targets: [], reason: '9 changed file(s)' });
});

await test('runs nothing for a package without dependents and without tests', () => {
  assert.deepEqual(select(['docs/zh/index.md']).targets, ['docs/']);
});

await test('adds the tests that read files of another package without depending on it', () => {
  assert.deepEqual(select(['tests/scenarios/recordings/first-turn/trace.json']).targets, ['apps/desktop/tests/renderer/core/replay/', 'tests/scenarios/']);
  assert.deepEqual(select(['tests/scenarios/capabilities/conversation.json']).targets, ['packages/acp-server/test/kap-parity.test.ts', 'tests/scenarios/']);
  assert.ok(select(['packages/agent-core-v2/docs/wire-manifest.d.ts']).targets.includes('apps/vis/web/test/renderers.test.ts'));
  assert.ok(select(['packages/kap-server/src/a.ts']).targets.includes('packages/agent-core-v2/test/environment/architectureBoundaries.test.ts'));
  assert.ok(select(['packages/kap-server/src/a.ts']).targets.includes('apps/desktop/tests/renderer/core/shortcutKeySources.test.ts'));
});

await test('drops a test file already covered by its selected package', () => {
  assert.deepEqual(select(['apps/desktop/src/renderer/a.vue']).targets, ['apps/desktop/']);
});

await test('points every undeclared read at a test path that exists', () => {
  for (const read of UNDECLARED_READS) assert.ok(existsSync(new URL(read.tests, `file://${root}`)), read.tests);
});

function* relativeInputs(file, files) {
  const source = readFileSync(join(root, file), 'utf8');
  const references = /(?:\bfrom\s+|\bimport\s*\(\s*|new URL\(\s*|(?:resolve|join)\(\s*(?:import\.meta\.dirname|__dirname),\s*)['"]((?:\.\.\/)+[^'"]+)['"]/g;
  for (const [, specifier] of source.matchAll(references)) {
    const path = posix.join(posix.dirname(file), specifier);
    const input = [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`].find(name => files.has(name));
    if (input) yield input;
    else if (path !== '.' && source.includes('readdir') && source.includes('.json')) {
      for (const name of files) if (name.endsWith('.json') && posix.dirname(name) === path) yield name;
    }
  }
}

await test('selects consumers of relative imports and JSON directory reads across packages', () => {
  const graph = dependentsOf(readManifests(root));
  const files = new Set(trackedFiles(root, () => true));
  const missing = [];
  for (const file of files) {
    if (!/^(?:apps|packages|tests\/scenarios)\/.*\.(?:test|integration|e2e)\.[cm]?tsx?$/.test(file)) continue;
    for (const changed of relativeInputs(file, files)) {
      const selection = selectTargets({ changed: [changed], dependents: graph });
      if (selection.mode === 'all') continue;
      const selected = selection.targets.some(target => target === file || (target.endsWith('/') && file.startsWith(target)));
      if (!selected || leftForMain([changed]).tests.includes(file)) missing.push(`${changed} -> ${file}`);
    }
  }
  assert.deepEqual(missing, [], 'Register cross-package inputs in UNDECLARED_READS');
});

await test('sizes the shard count by how long the selected tests take', () => {
  assert.equal(shardCount(0), 0);
  assert.equal(shardCount(1), 1);
  assert.equal(shardCount(SHARD_COST_MS), 1);
  assert.equal(shardCount(SHARD_COST_MS + 1), 2);
  assert.equal(shardCount(SHARD_COST_MS * 100), MAX_SHARDS);
});

await test('counts a TUI test once for each renderer it runs on, and an unlisted test at the default', () => {
  const timings = { defaultMs: 10, files: { 'cli test/tui/a.test.ts': 100, 'cli-tui-dom test/tui/a.test.ts': 200, 'scenarios b.test.ts': 1000 } };
  const cost = (files, tuiOnce) => costOf(files, ['apps/kimi-code', 'tests/scenarios'], timings, tuiOnce);
  assert.equal(cost(['apps/kimi-code/test/tui/a.test.ts'], false), 300);
  assert.equal(cost(['apps/kimi-code/test/tui/a.test.ts'], true), 100);
  assert.equal(cost(['apps/kimi-code/test/tui/new.test.ts'], false), 20);
  assert.equal(cost(['tests/scenarios/b.test.ts', 'packages/new/test/c.test.ts'], false), 1010);
});

const slow = AFTER_MERGE.map(({ test: file }) => file);

await test('leaves the slow process tests to main unless the pull request changes them or what they guard', () => {
  assert.deepEqual(leftForMain(['packages/agent-core-v2/src/agent/undo/undo.ts']), { tests: slow, tuiOnce: true });
  const kept = (...changed) => slow.filter(file => !leftForMain(changed).tests.includes(file)).map(file => file.split('/').at(-1).replace('.test.ts', ''));
  assert.deepEqual(kept('tests/scenarios/two-clients.test.ts'), ['two-clients']);
  for (const path of ['persistence/backends/node-fs/sessionLockService.ts', 'persistence/interface/sessionLock.ts', 'features/sessionTakeover/sessionTakeoverService.ts']) {
    assert.deepEqual(kept(`packages/agent-core-v2/src/${path}`), ['two-clients', 'print-sessions'], path);
  }
  assert.deepEqual(kept('packages/agent-core-v2/src/features/swarm/swarm.ts'), ['swarm-mode']);
  assert.deepEqual(kept('packages/core/src/llm/index.ts'), ['providers']);
  assert.deepEqual(kept('tests/scenarios/AGENTS.md', 'apps/kimi-code/README.md', 'apps/kimi-code/src/tui/kimi-tui.ts'), []);
  assert.deepEqual(kept('apps/kimi-code/src/cli/run-prompt.ts'), ['print-mcp-start', 'print-background-config', 'print-sessions', 'foreground-shutdown']);
  assert.equal(kept('tests/scenarios/support/setup.ts').length, 8);
  assert.equal(kept('packages/testkit/src/kap/index.ts').length, slow.length);
});

await test('runs the TUI tests on the second renderer only for changes to the TUI', () => {
  const twice = path => !leftForMain([path]).tuiOnce;
  for (const path of ['apps/kimi-code/src/tui/kimi-tui.ts', 'apps/kimi-code/test/tui/a.test.ts', 'apps/kimi-code/test/setup-tui-dom.ts', 'apps/kimi-code/vitest.projects.ts', 'packages/pi-tui/src/tui.ts']) assert.ok(twice(path), path);
  for (const path of ['apps/kimi-code/src/cli/main.ts', 'packages/agent-core-v2/src/index.ts']) assert.ok(!twice(path), path);
});

await test('splits a selected directory around the tests left out and keeps everything else in it', () => {
  const tree = { 'app/': ['src/', 'test/'], 'app/test/': ['cli/', 'tui/'], 'app/test/cli/': ['fast.test.ts', 'slow.test.ts'] };
  const without = (target, ...leftOut) => withoutTests(target, leftOut, dir => tree[dir]);
  assert.deepEqual(without('app/', 'app/test/cli/slow.test.ts'), ['app/src/', 'app/test/cli/fast.test.ts', 'app/test/tui/']);
  assert.deepEqual(without('app/', 'other/slow.test.ts'), ['app/']);
  assert.deepEqual(without('app/test/cli/fast.test.ts', 'app/test/cli/slow.test.ts'), ['app/test/cli/fast.test.ts']);
});

await test('points every test left out, and every path that brings one back, at something that exists', () => {
  const files = trackedFiles(root, () => true);
  for (const { test: file, unless } of [...AFTER_MERGE, { test: 'apps/kimi-code/test/setup-tui-dom.ts', unless: SECOND_TUI_RUN.unless }]) {
    assert.ok(files.includes(file), file);
    for (const pattern of unless) assert.ok(files.some(path => pattern.test(path)), `${file}: ${pattern}`);
  }
  assert.match(readFileSync(join(root, 'apps/kimi-code/vitest.projects.ts'), 'utf8'), new RegExp(`name: '${SECOND_TUI_RUN.project}'`));
});

await test('keeps the tests that guard a published contract on pull requests', () => {
  for (const name of ['released-sessions', 'session-compat', 'cold-recovery', 'v1-compatibility', 'v1-launcher', 'approval-and-recovery', 'conversation', 'request-cost']) {
    const file = `tests/scenarios/${name}.test.ts`;
    assert.ok(existsSync(join(root, file)), file);
    assert.ok(!slow.includes(file), file);
  }
  assert.deepEqual(slow.filter(file => /print-(?:output|run|permission|mcp-untrusted)/.test(file)), []);
});

function run(t, changed, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'select-vitest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'git'), `#!/bin/sh\nprintf '%s\\n' ${changed.map(path => `'${path}'`).join(' ')}\n`, { mode: 0o755 });
  const output = join(dir, 'output');
  const { status, stdout } = spawnSync(process.execPath, [join(root, 'scripts/select-vitest-targets.mjs'), ...args], { encoding: 'utf8', env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: output } });
  assert.equal(status, 0);
  return { ...Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])), stdout };
}

await test('runs the consumers of a feature map or nightly report change on its own', { skip: process.platform === 'win32' }, t => {
  const cli = 'apps/kimi-code/test/cli/feature-map.test.ts';
  const sequences = 'packages/agent-core-v2/test/integration/conversation/randomSequences/';
  for (const [input, expected] of [
    ['tests/e2e/feature-map/features/cli.json', [cli]],
    ['tests/e2e/feature-map/features/engine.json', [cli]],
    ['scripts/e2e-nightly-notify.mjs', ['nightlyReport', 'nightlySeeds', 'recovery'].map(name => `${sequences}${name}.test.ts`)],
  ]) {
    const { mode, shards, filters } = run(t, [input], '--pull-request');
    assert.equal(mode, 'some', input);
    assert.equal(shards, '1', input);
    assert.deepEqual(filters.split(' '), expected.map(file => join(root, file)), input);
  }
});

await test('gives Vitest every test a pull request reaches except the ones it names as left out', { skip: process.platform === 'win32' }, t => {
  const { mode, filters, stdout } = run(t, ['packages/agent-core-v2/src/agent/undo/undo.ts'], '--pull-request');
  assert.equal(mode, 'some');
  assert.doesNotMatch(stdout, /selection failed/);
  const [project, ...paths] = filters.split(' ');
  assert.equal(project, '--project=!cli-tui-dom');
  const selected = path => paths.some(filter => join(root, path).includes(filter));
  for (const file of slow) {
    assert.ok(!selected(file), file);
    assert.ok(stdout.includes(`after merge: ${file}`), file);
  }
  for (const dir of ['tests/scenarios', 'apps/kimi-code/test/cli', 'apps/kimi-code/test/cli/web', 'apps/kimi-code/test/tui']) {
    for (const name of readdirSync(join(root, dir)).filter(entry => entry.endsWith('.test.ts'))) {
      if (!slow.includes(`${dir}/${name}`)) assert.ok(selected(`${dir}/${name}`), `${dir}/${name}`);
    }
  }
});

await test('runs everything on pushes and manual runs, and on a pull request that changes what every test shares', { skip: process.platform === 'win32' }, t => {
  for (const result of [run(t, ['packages/agent-core-v2/src/index.ts']), run(t, ['pnpm-lock.yaml'], '--pull-request')]) {
    assert.deepEqual([result.mode, result.shards, result.filters], ['all', String(MAX_SHARDS), '']);
    assert.doesNotMatch(result.stdout, /after merge|selection failed/);
  }
});

await test('loads nothing that has to be installed, because CI selects the tests before installing', () => {
  const source = readFileSync(join(root, 'scripts/select-vitest-targets.mjs'), 'utf8');
  const modules = [...source.matchAll(/^import .* from '(.+)';$/gm)].map(([, name]) => name);
  assert.ok(modules.length > 0);
  assert.deepEqual(modules.filter(name => !name.startsWith('node:')), []);
});
