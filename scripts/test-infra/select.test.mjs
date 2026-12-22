import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { pullRequestFiles, select } from './select.mjs';

await test('production code, docs and generic lockfile changes do not schedule an infrastructure job', () => {
  assert.equal(select([]), null);
  assert.equal(select(['apps/kimi-code/src/tui/kimi-tui.ts', 'apps/desktop/packages/app-client/src/chat.ts', 'docs/tests/README.md',
    'tests/e2e/README.md', 'packages/testkit/README.md', 'pnpm-lock.yaml', 'package.json', '.github/workflows/release.yml']), null);
});

await test('selects the changed test layer, including test-specific metadata and shared inputs', () => {
  const unit = select(['packages/core/src/a.ts', 'packages/core/test/a.test.ts']);
  assert.deepEqual(unit, { matched: 1, drivers: false, fixtures: false, model: false, native: false, probes: false });
  for (const path of ['tests/e2e/scenarios/browser/README.md', 'tests/e2e/support/scenario.ts', 'tests/e2e/feature-map/journeys.json', 'scripts/e2e-catalog.mjs']) {
    assert.equal(select([path]).drivers, true, path);
  }
  for (const path of ['scripts/select-vitest-targets.mjs', 'vitest.config.ts', 'apps/desktop/tests/main/example.ts', 'pkg/__snapshots__/a.snap', 'test/fixtures/SKILL.md']) {
    assert.ok(select([path]), path);
  }
  assert.ok(select(['.github/actions/setup-windows-test-bash/action.yml']));
  assert.equal(select(['packages/testkit/src/fixtures/home.ts']).native, true);
  assert.equal(select(['packages/testkit/test-fixtures/a.json']).model, true);
  assert.equal(select(['scripts/test-infra/select.mjs']).drivers, true);
  assert.equal(select(['apps/kimi-code/test/cli/login.test.ts']).fixtures, true);
  assert.equal(select(['.github/workflows/test-infra.yml']).fixtures, true);
});

await test('the image paste fixture runs on native platforms when its test changes', () => {
  const selection = select(['apps/kimi-code/test/tui/components/editor/image-preview.test.ts']);
  assert.ok(selection.fixtures && selection.native);
  assert.equal(select(['apps/kimi-code/src/tui/components/editor/image-preview.ts']), null);
});

await test('only driver inputs and the five pilot actions need the browser probes', () => {
  for (const file of [
    'support/scenario.ts', 'surfaces/tui.ts', 'probes/renderer.spec.ts', 'playwright.config.ts',
    ...['expect-sessions', 'expect-tool', 'expect-reply', 'expect-transcript', 'wait-idle'].map(name => `self-test/${name}.spec.ts`),
  ]) {
    const plan = select([`tests/e2e/${file}`]);
    assert.ok(plan.drivers && plan.probes, file);
  }
  assert.ok(select(['packages/testkit/src/fixtures/wait.ts']).probes);
  assert.ok(select(['.github/workflows/test-infra.yml']).probes);
  assert.equal(select(['tests/e2e/self-test/open-session.spec.ts']).probes, false);
  assert.equal(select(['tests/e2e/scenarios/sessions/new.spec.ts']).probes, false);
  assert.equal(select(['scripts/e2e-catalog.mjs']).probes, false);
});

await test('reads the full merge diff including removed paths, renames and changes before the last commit', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-infra-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Infra Test', '-c', 'user.email=infra@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(cwd, '测试 case.spec.ts'), '');
  writeFileSync(join(cwd, 'old.test.ts'), '');
  git('add', '.');
  git('commit', '-qm', 'baseline');
  git('checkout', '-qb', 'topic');
  git('mv', '测试 case.spec.ts', 'moved.ts');
  git('rm', 'old.test.ts');
  git('commit', '-qm', 'rename and delete');
  for (let n = 0; n < 310; n++) writeFileSync(join(cwd, `file-${n}.ts`), '');
  git('add', '.');
  git('commit', '-qm', 'product only');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  writeFileSync(join(cwd, 'other-pr.test.ts'), 'unrelated base change');
  git('add', '.');
  git('commit', '-qm', 'advance the base before creating the merge ref');
  git('merge', '--no-ff', '-qm', 'merge', 'topic');
  const files = pullRequestFiles(head, cwd);
  assert.ok(!files.includes('other-pr.test.ts'));
  assert.equal(files.length, 313);
  assert.ok(files.includes('测试 case.spec.ts'));
  assert.equal(select(files).matched, 2);
  assert.throws(() => pullRequestFiles(git('rev-parse', 'HEAD'), cwd), /expected PR merge/);
});
