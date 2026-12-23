import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { parse } from 'yaml';

const jobsOf = file => parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8')).jobs;

function typecheck(t, broken) {
  const root = mkdtempSync(join(tmpdir(), 'ci-typecheck-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['packages/alpha', 'packages/app-ui', 'packages/beta', 'apps/kimi-code', 'tests/scenarios', 'tests/e2e']) {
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
  for (const file of ['ci.yml', 'desktop-ci.yml', 'e2e.yml', 'nix-build.yml', 'pkg-pr-new.yml', 'pr-title-checker.yml', 'windows-changed-tests.yml']) {
    const unlimited = Object.entries(jobsOf(file)).filter(([, job]) => job.uses === undefined && job['timeout-minutes'] === undefined);
    assert.deepEqual(unlimited.map(([name]) => name), [], file);
  }
});
