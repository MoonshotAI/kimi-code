import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

import { parse } from 'yaml';

const jobsOf = file => parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8')).jobs;

function typecheck(t, broken) {
  const root = mkdtempSync(join(tmpdir(), 'ci-typecheck-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['packages/alpha', 'apps/desktop', 'packages/beta', 'apps/kimi-code', 'tests/scenarios', 'tests/e2e']) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, 'tsconfig.json'), '{}');
  }
  const { run } = jobsOf('ci.yml').typecheck.steps.find(step => step.name === 'Typecheck');
  const pnpm = 'pnpm() { [[ "$3" == -p ]] || return 0; echo "checked $4"; [[ " $BROKEN " != *" $4 "* ]]; }\n';
  const { status, stdout } = spawnSync('bash', ['-e', '-c', pnpm + run], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, BROKEN: broken.join(' ') } });
  const listed = prefix => stdout.split('\n').filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length));
  return { status, checked: listed('checked '), broken: listed('Type errors in ') };
}

await test('typecheck goes through every program and then names each one with type errors', t => {
  const programs = ['packages/alpha', 'packages/beta', 'apps/kimi-code', 'tests/scenarios', 'tests/e2e'].map(folder => `${folder}/tsconfig.json`);
  assert.deepEqual(typecheck(t, []), { status: 0, checked: programs, broken: [] });
  const broken = [programs[0], programs[3]];
  assert.deepEqual(typecheck(t, broken), { status: 1, checked: programs, broken });
  const { steps } = jobsOf('ci.yml').typecheck;
  const after = steps.slice(steps.findIndex(step => step.name === 'Typecheck') + 1);
  assert.equal(after.length, 4);
  for (const step of after) assert.equal(step.if, '${{ !cancelled() }}', step.name);
});

await test('every job that starts on pull requests or pushes gives its runner back when it hangs', () => {
  for (const file of ['ci.yml', 'e2e.yml', 'nix-build.yml', 'pkg-pr-new.yml', 'pr-title-checker.yml']) {
    const unlimited = Object.entries(jobsOf(file)).filter(([, job]) => job.uses === undefined && job['timeout-minutes'] === undefined);
    assert.deepEqual(unlimited.map(([name]) => name), [], file);
  }
});

function workflowOf(file) {
  return parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
}

function evalExpr(expression, context) {
  const inner = expression.replace(/^\$\{\{([\s\S]+)\}\}$/, '$1');
  const code = inner
    .replaceAll(/!cancelled\(\)/g, 'true')
    .replaceAll(/\balways\(\)/g, 'true')
    .replaceAll(/\b(github|inputs|needs)((?:\.\w+)+)/g, (_, root, path) => root + path.replaceAll('.', '?.'));
  return runInNewContext(code, {
    startsWith: (value, prefix) => String(value).startsWith(prefix),
    ...context,
  });
}

function ciConcurrency(eventName, ref) {
  const { concurrency } = workflowOf('ci.yml');
  const github = { event_name: eventName, ref, sha: 'abc1234' };
  const group = concurrency.group.replaceAll(/\$\{\{(.+?)\}\}/g, (_, expr) => evalExpr(expr, { github }));
  return { group, cancels: evalExpr(concurrency['cancel-in-progress'], { github }) };
}

await test('CI concurrency cancels superseded pull request and main push runs but leaves manual and release runs alone', () => {
  const prA = ciConcurrency('pull_request', 'refs/pull/7/merge');
  const mainA = ciConcurrency('push', 'refs/heads/main');
  const mainB = ciConcurrency('push', 'refs/heads/main');
  assert.equal(prA.cancels, true);
  assert.equal(mainA.cancels, true);
  assert.equal(mainB.group, mainA.group);
  const relA = ciConcurrency('push', 'refs/heads/release/1.0');
  assert.equal(relA.cancels, false);
  const manualMain = ciConcurrency('workflow_dispatch', 'refs/heads/main');
  assert.equal(manualMain.cancels, false);
});
