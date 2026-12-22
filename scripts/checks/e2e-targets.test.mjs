import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parse } from 'yaml';

import { markdown, preview, targetCases, targetProblems } from '../e2e-targets.mjs';
import { select } from '../test-infra/select.mjs';

const goal = 'apps/kimi-code/src/tui/commands/goal.ts';
const config = 'apps/kimi-code/src/tui/commands/config.ts';
const menu = 'apps/kimi-code/src/tui/components/editor/completion-menu.ts';
const editor = 'apps/kimi-code/src/tui/components/editor/custom-editor.ts';
const picker = 'apps/desktop/packages/app-components/src/settings/SecondaryModelPicker.vue';
const settings = 'apps/desktop/packages/app-components/src/settings/SecondaryModelSettings.vue';
const workflow = parse(readFileSync(new URL('../../.github/workflows/e2e.yml', import.meta.url), 'utf8'));

await test('a product diff selects distinct project/file pairs without selecting infrastructure jobs', () => {
  assert.deepEqual(targetCases(['docs/goal.md', goal + '.bak']), []);
  const files = [goal, config, editor, menu, picker, settings, editor];
  assert.equal(select(files), null);
  const targets = targetCases(files);
  assert.deepEqual(targets.map(({ project, file }) => [project, file]), [
    ['tui-regular', 'scenarios/goal/goal-runs-until-the-agent-completes-it.spec.ts'],
    ['tui-dom', 'scenarios/files/mentioned-file-reaches-the-model.spec.ts'],
    ['tui-regular', 'scenarios/model/subagents-use-the-model-picked-for-them.spec.ts'],
    ['web', 'scenarios/model/subagents-use-the-model-picked-for-them.spec.ts'],
  ]);
  assert.deepEqual(targets[1].reasons, [menu, editor]);
  assert.deepEqual(targetCases([settings, picker]), [targets[3]]);
  assert.deepEqual(targetCases([config]), [targets[2]]);
});

await test('a missing Linux job, excluded scenario or ambiguous file cannot silently change the preview', () => {
  const targets = targetCases([goal, config, menu, settings]);
  const reports = [{ platform: 'linux', projects: targets.map(t => t.project) }];
  const cases = [...new Set(targets.map(t => t.file))].map(file => ({
    file, platforms: {}, projects: targets.filter(t => t.file === file).map(t => ({ project: t.project, runs: true })),
  }));
  assert.deepEqual(targetProblems({ reports, cases }), []);
  assert.equal(targetProblems({ reports: [], cases }).length, 4);
  assert.equal(targetProblems({ reports, cases: [...cases, cases[0]] }).length, 1);
  cases[0].platforms.linux = 'unavailable';
  cases[1].projects[0].runs = false;
  assert.equal(targetProblems({ reports, cases }).length, 2);
});

await test('observe the checked out merge, including old paths, independently of the gate decision', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'pr-targets-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const add = path => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), path);
    git('add', path);
  };
  git('init', '-q', '-b', 'main');
  add(goal);
  add(menu);
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'topic');
  git('rm', goal);
  git('mv', menu, 'renamed.ts');
  git('commit', '-qm', 'remove and rename');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  add(config);
  git('commit', '-qm', 'unrelated main change');
  git('merge', '--no-ff', '-qm', 'merge', 'topic');
  const merge = git('rev-parse', 'HEAD');
  const observe = overrides => preview({ head, merge, run: 'false', ...overrides }, cwd);
  const result = observe();
  assert.deepEqual(result.targets, targetCases([goal, menu]));
  assert.equal(result.decision, 'candidate');
  assert.match(markdown({ head, ...result }), /仅为候选，本次未执行/);
  const suite = observe({ run: 'true' });
  assert.equal(suite.decision, 'suite');
  assert.match(markdown({ head, ...suite }), /不重复选择/);
  assert.throws(() => observe({ merge: head }), /checkout/);
  assert.throws(() => observe({ head: merge }), /expected PR merge/);
  assert.throws(() => observe({ run: '' }), /decision/);

  const script = fileURLToPath(new URL('../e2e-targets.mjs', import.meta.url));
  for (const [eventHead, decision] of [[head, 'candidate'], [merge, 'unknown']]) {
    const summary = join(cwd, decision);
    const log = execFileSync(process.execPath, [script], {
      cwd, encoding: 'utf8',
      env: {
        PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary, PR_NUMBER: '42', E2E_COMMIT: eventHead,
        GITHUB_SHA: merge, GITHUB_RUN_ID: '101', GITHUB_RUN_ATTEMPT: '2', SUITE_SELECTED: 'false',
      },
    });
    assert.match(log, /^E2E_TARGETS_V1 /);
    const record = JSON.parse(log.slice('E2E_TARGETS_V1 '.length));
    assert.deepEqual([record.pr, record.runId, record.attempt, record.head, record.merge, record.decision],
      [42, '101', 2, eventHead, merge, decision]);
    assert.equal(readFileSync(summary, 'utf8'), markdown(record));
    assert.deepEqual(record.targets, decision === 'candidate' ? result.targets : undefined);
  }
});

await test('preview cannot set gate outputs and reports unavailable checkouts as unknown', t => {
  const { gate } = workflow.jobs;
  const checkout = gate.steps.find(step => step.id === 'preview_checkout');
  const report = gate.steps.at(-1);
  assert.match(gate.if, /!github.event.pull_request.draft/);
  assert.match(report.if, /!cancelled\(\).*pull_request/);
  assert.equal(checkout.if, "github.event_name == 'pull_request'");
  assert.equal(checkout.with['fetch-depth'], 2);
  assert.equal(checkout.with['persist-credentials'], false);
  assert.ok(checkout['continue-on-error'] && report['continue-on-error']);
  for (const output of Object.values(gate.outputs)) assert.match(output, /steps\.decide\.outputs\./);
  const dir = mkdtempSync(join(tmpdir(), 'preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = join(dir, 'summary');
  execFileSync('bash', ['-eu', '-c', report.run], { cwd: dir, env: { CHECKOUT: 'failure', GITHUB_STEP_SUMMARY: summary } });
  assert.match(readFileSync(summary, 'utf8'), /证据不足/);
});
