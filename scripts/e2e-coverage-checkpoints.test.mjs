import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

import { select } from './test-infra/select.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = join(root, 'scripts/e2e-code-coverage.mjs');
const env = { ...process.env, GITHUB_RUN_ID: '817', GITHUB_RUN_ATTEMPT: '2', GITHUB_SHA: 'c'.repeat(40), GITHUB_STEP_SUMMARY: '' };

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-checkpoints-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(dir, name, ran, failed = 0, extra = {}) {
  const match = /^(.*)-checkpoint-(\d+)-(\d+)-(\d+)-of-(\d+)$/.exec(name);
  const progress = match ? {
    job: match[1], run: match[2], attempt: match[3], completed: Number(match[4]), total: Number(match[5]), commit: env.GITHUB_SHA,
  } : undefined;
  const folder = join(dir, 'e2e-code-coverage-lines-' + name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'lines.json'), JSON.stringify({
    schema: 1, processes: ran, tests: { ran, failed }, unreadable: 0, runsWithoutResults: 0, files: {}, progress, ...extra,
  }));
  return join(folder, 'lines.json');
}

function report(dir, jobs = 'web-1,acp', producers = []) {
  const result = spawnSync(process.execPath, [script, 'report', '--jobs', jobs, '--e2e', dir,
    '--metrics-out', join(dir, 'metrics.json'), '--list-out', join(dir, 'classes.tsv'), '--lines-out', join(dir, 'out.json')],
    { encoding: 'utf8', env: { ...env, COVERAGE_PRODUCERS: JSON.stringify(producers) } });
  assert.equal(result.status, 0, result.stderr);
  const lines = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
  const metrics = JSON.parse(readFileSync(join(dir, 'metrics.json'), 'utf8')).metrics;
  const count = key => metrics.find(m => m.name === 'e2e.code_coverage.' + key)?.value;
  return { lines, count, summary: result.stdout };
}

await test('uses one cumulative snapshot per job and never adds a prefix to the final results', (t) => {
  const dir = workspace(t);
  put(dir, 'web-1-checkpoint-817-2-1-of-4', 80, 2);
  put(dir, 'web-1-checkpoint-817-2-3-of-4', 215, 3);
  put(dir, 'web-1', 281, 4);
  put(dir, 'acp', 422);
  const { lines, count } = report(dir);
  assert.deepEqual(lines.tests, { ran: 703, failed: 4 });
  assert.equal(count('jobs_missing'), 0);
});

await test('keeps the latest completed prefix after cancellation while counting the incomplete job', (t) => {
  const dir = workspace(t);
  put(dir, 'tui-1-checkpoint-817-2-9-of-12', 400, 12);
  put(dir, 'tui-1-checkpoint-817-2-11-of-12', 496, 16);
  put(dir, 'acp', 422);
  const { lines, count, summary } = report(dir, 'tui-1,acp');
  assert.deepEqual(lines.tests, { ran: 918, failed: 16 });
  assert.equal(lines.processes, 918);
  assert.equal(count('jobs_missing'), 1);
  assert.equal(count('jobs_partial'), 1);
  assert.match(summary, /tui-1.*11\/12/);
});

await test('excludes other runs, attempts, unexpected jobs and impossible batch positions', (t) => {
  const dir = workspace(t);
  put(dir, 'acp', 422);
  for (const name of ['web-1-checkpoint-817-1-3-of-4', 'web-1-checkpoint-818-2-3-of-4',
    'web-1-checkpoint-817-2-4-of-4', 'web-1-checkpoint-817-2-9-of-4', 'web-2-checkpoint-817-2-1-of-4']) {
    put(dir, name, 400);
  }
  const { lines, count } = report(dir);
  assert.equal(lines.tests.ran, 422);
  assert.equal(count('jobs_missing'), 1);
});

const actionPath = '.github/actions/e2e-coverage-batch';
const action = parse(readFileSync(join(root, actionPath, 'action.yml'), 'utf8'));
const { jobs } = parse(readFileSync(join(root, '.github/workflows/e2e.yml'), 'utf8'));
const coverage = jobs['code-coverage'];
const batches = coverage.steps.filter(step => step.uses === './' + actionPath);
const matrix = coverage.strategy.matrix.include;
const plan = coverage.steps.find(step => step.name === 'Plan the coverage batches');
const verify = coverage.steps.find(step => step.name === 'Verify the complete coverage job');

await test('selective reruns keep untouched producers and exclude stale finals even before the first new batch', t => {
  const dir = workspace(t);
  const names = matrix.map(row => row.id).join(',');
  const producers = matrix.map(row => ({ name: coverage.name.replace('${{ matrix.name }}', row.name), run_attempt: 1 }));
  for (const { id } of matrix) {
    const progress = { job: id, run: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, attempt: '1', completed: 4, total: 4 };
    put(dir, id, 4, 1, { progress });
  }
  assert.deepEqual(report(dir, names, producers).lines.tests, { ran: matrix.length * 4, failed: matrix.length });
  producers.unshift({ name: 'E2E code coverage (Web 1/4)', run_attempt: 2 });
  put(dir, 'web-1-checkpoint-817-1-3-of-4', 3);
  const noBatch = report(dir, names, producers);
  assert.equal(noBatch.count('jobs_missing'), 1);
  assert.deepEqual(noBatch.lines.tests, { ran: (matrix.length - 1) * 4, failed: matrix.length - 1 });
  put(dir, 'web-1-checkpoint-817-2-1-of-4', 2, 2);
  const partial = report(dir, names, producers);
  assert.equal(partial.count('jobs_partial'), 1);
  assert.deepEqual(partial.lines.tests, { ran: matrix.length * 4 - 2, failed: matrix.length + 1 });
});

await test('a new check ID and attempt on a copied job do not change which run produced its artifact', t => {
  const dir = workspace(t);
  const original = {
    name: 'E2E code coverage (ACP)', run_attempt: 1, id: 11,
    started_at: '2026-12-25T23:36:50Z', completed_at: '2026-12-25T23:39:52Z',
  };
  const copy = { ...original, run_attempt: 2, id: 21 };
  const previous = {
    name: 'E2E code coverage (Web 1/4)', run_attempt: 1, id: 12,
    started_at: '2026-12-26T00:08:33Z', completed_at: '2026-12-26T00:59:45Z',
  };
  const retried = {
    ...previous, run_attempt: 2, id: 22, started_at: '2026-12-26T01:31:08Z', completed_at: '2026-12-26T02:28:02Z',
  };
  const stamp = { run: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, attempt: '1' };
  put(dir, 'acp', 18, 0, { progress: { ...stamp, job: 'acp', completed: 18, total: 18 } });
  put(dir, 'web-1', 4, 4, { progress: { ...stamp, job: 'web-1', completed: 4, total: 4 } });
  put(dir, 'web-1-checkpoint-817-2-3-of-4', 3, 1);
  for (const producers of [[copy, previous, retried, original], [original, retried, previous, copy]]) {
    const { lines, count } = report(dir, 'acp,web-1', producers);
    assert.deepEqual(lines.tests, { ran: 21, failed: 1 });
    assert.equal(count('jobs_missing'), 1);
    assert.equal(count('jobs_partial'), 1);
  }
});

await test('a checkpoint without V8 still preserves failed tests while reporting missing coverage', t => {
  const dir = workspace(t);
  put(dir, 'web-1-checkpoint-817-2-1-of-4', 2, 2, { processes: 0, unreadable: 1 });
  put(dir, 'acp', 1);
  const { lines, count } = report(dir);
  assert.deepEqual(lines.tests, { ran: 3, failed: 2 });
  assert.equal(lines.processes, 1);
  assert.equal(lines.unreadable, 1);
  assert.equal(count('jobs_missing'), 1);
  assert.equal(count('jobs_partial'), 1);
  assert.equal(lines.partial[0].completed, 1);
});

await test('a lone download at the root counts only for its stamped job', t => {
  const dir = workspace(t);
  const path = put(workspace(t), 'web-1-checkpoint-817-2-1-of-4', 80, 2);
  copyFileSync(path, join(dir, 'lines.json'));
  const { lines, count } = report(dir);
  assert.equal(count('jobs_missing'), 2);
  assert.equal(count('jobs_partial'), 1);
  assert.deepEqual(lines.tests, { ran: 80, failed: 2 });
  assert.deepEqual(lines.partial.map(p => p.job), ['web-1']);
});

await test('allocates enough batch steps for every runner, including both shards of each variant', () => {
  assert.equal(select([actionPath + '/action.yml']).drivers, true);
  const size = row => row.last - row.first + 1 + (row.variants?.split(' ').length ?? 0) * 2;
  assert.ok(batches.length >= Math.max(...matrix.map(size)));
  for (const batch of batches) {
    assert.equal(batch.if, "env.COVERAGE_BATCH != 'done'");
    assert.equal(batch.with.job, '${{ matrix.id }}');
  }
  assert.equal(coverage.steps.at(-2), verify);
  assert.equal(coverage.steps.at(-1).if, "${{ !cancelled() && env.COVERAGE_BATCH == 'done' }}");
  assert.equal(coverage.steps.at(-1).with.name, 'e2e-code-coverage-lines-${{ matrix.id }}');
  assert.equal(action.runs.steps[1]['continue-on-error'], true);
  assert.equal(action.runs.steps[1].with.name, 'e2e-code-coverage-lines-${{ inputs.job }}-checkpoint-${{ steps.reduce.outputs.checkpoint }}');
  assert.ok(jobs['code-coverage-report'].steps.some(step => step.with?.pattern === 'e2e-code-coverage-lines-*'));
  const reporting = jobs['code-coverage-report'];
  assert.equal(reporting.permissions.actions, 'read');
  const producers = reporting.steps.find(step => step.run?.includes('COVERAGE_PRODUCERS='));
  assert.equal(producers.if, "github.run_attempt != '1'");
  assert.match(producers.run, /gh api --paginate .*jobs\?filter=all/);
  assert.match(producers.run, /run_attempt, started_at, completed_at/);
});

function shell(dir, command, extra = {}) {
  return spawnSync('bash', ['-eo', 'pipefail', '-c', command], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...env, RUNNER_TEMP: dir, GITHUB_ENV: join(dir, 'env'), GITHUB_OUTPUT: join(dir, 'output'),
      E2E_CODE_COVERAGE_DIR: join(dir, 'v8'), ...extra,
    },
  });
}

await test('the real batch commands retain failures on interruption and publish one final total', { skip: process.platform === 'win32' }, t => {
  const dir = workspace(t);
  const runner = join(dir, 'runner');
  mkdirSync(runner);
  mkdirSync(join(runner, 'v8'));
  const run = row => shell(runner, plan.run, {
    PROJECTS: row.projects, FIRST: String(row.first), LAST: String(row.last), OF: String(row.of),
    VARIANTS: row.variants ?? '', UTC_DAY: '20811',
  });
  for (const row of matrix) {
    const result = run(row);
    assert.equal(result.status, 0, result.stderr);
    const expected = Array.from({ length: row.last - row.first + 1 }, (_, i) => row.projects + ' --shard=' + (i + row.first) + '/' + row.of);
    for (const variant of row.variants?.split(' ') ?? []) {
      for (const part of [2, 12]) expected.push('--project=' + variant + ' --shard=' + part + '/20');
    }
    assert.deepEqual(readFileSync(join(runner, 'e2e-coverage-plan'), 'utf8').trim().split('\n'), expected);
  }
  const web = matrix.find(row => row.id === 'web-1');
  assert.equal(run(web).status, 0);
  const lines = join(runner, 'e2e-code-coverage-lines/lines.json');
  const stub = `pnpm() {
    echo "$*" >> "$RUNNER_TEMP/calls"
    printf '%s' '{"result":[]}' > "$E2E_CODE_COVERAGE_DIR/coverage-1.json"
    if [[ "$COVERAGE_BATCH" = 1 ]]; then
      printf '%s' '{"cases":[{"status":"failed"},{"status":"skipped"}]}' > "$E2E_RESULTS_FILE"
      return 1
    fi
    printf '%s' '{"cases":[{"status":"passed"}]}' > "$E2E_RESULTS_FILE"
  }\n`;
  const batch = index => shell(runner, stub + action.runs.steps[0].run, { COVERAGE_BATCH: String(index), COVERAGE_JOB: web.id });
  const publish = suffix => {
    const folder = join(dir, 'e2e-code-coverage-lines-' + web.id + suffix);
    mkdirSync(folder);
    copyFileSync(lines, join(folder, 'lines.json'));
  };
  put(dir, 'acp', 2);
  let index = readFileSync(join(runner, 'env'), 'utf8').trim().split('=').at(-1);
  for (let i = 1; i <= 4; i++) {
    assert.equal(index, String(i));
    writeFileSync(join(runner, 'output'), '');
    const result = batch(index);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(runner, 'v8/coverage-1.json')), false);
    index = readFileSync(join(runner, 'env'), 'utf8').trim().split('=').at(-1);
    const checkpoint = readFileSync(join(runner, 'output'), 'utf8').trim();
    if (i < 4) {
      assert.equal(checkpoint, 'checkpoint=817-2-' + i + '-of-4');
      publish('-checkpoint-' + checkpoint.slice('checkpoint='.length));
    } else {
      assert.equal(checkpoint, '');
    }
    const verified = shell(runner, verify.run, { COVERAGE_BATCH: index });
    if (i === 4) {
      assert.equal(verified.status, 0, verified.stderr);
      publish('');
    } else {
      assert.notEqual(verified.status, 0);
    }
    const summary = report(dir);
    assert.equal(summary.count('jobs_missing'), Number(i !== 4));
    assert.deepEqual(summary.lines.tests, { ran: i + 2, failed: 1 });
    assert.equal(summary.lines.processes, i + 2);
  }
  assert.deepEqual(readFileSync(join(runner, 'calls'), 'utf8').trim().split('\n'), [1, 2, 3, 4].map(part =>
    '--filter @moonshot-ai/e2e exec playwright test --project=web --project=web-insecure --shard=' + part + '/16'));
});

await test('a corrupt, mislabelled or truncated checkpoint cannot cover an earlier verified prefix', t => {
  const dir = workspace(t);
  put(dir, 'web-1-checkpoint-817-2-1-of-4', 51, 2);
  put(dir, 'web-1-checkpoint-817-2-2-of-4', 133);
  put(dir, 'web-1-checkpoint-817-2-3-of-4', 215);
  const path = name => join(dir, 'e2e-code-coverage-lines-web-1' + name, 'lines.json');
  writeFileSync(path('-checkpoint-817-2-3-of-4'), '{"schema":');
  const wrong = JSON.parse(readFileSync(path('-checkpoint-817-2-2-of-4')));
  wrong.progress.commit = 'b'.repeat(40);
  writeFileSync(path('-checkpoint-817-2-2-of-4'), JSON.stringify(wrong));
  put(dir, 'web-1', 300);
  writeFileSync(path(''), JSON.stringify({ ...wrong, progress: { ...wrong.progress, completed: 4 } }));
  const { lines, count } = report(dir, 'web-1');
  assert.deepEqual(lines.tests, { ran: 51, failed: 2 });
  assert.equal(lines.partial[0].completed, 1);
  assert.equal(count('jobs_missing'), 1);
});

await test('a later batch cannot skip a predecessor or continue a different attempt', t => {
  const dir = workspace(t);
  const into = join(dir, 'lines.json');
  const reduce = (index, attempt = env.GITHUB_RUN_ATTEMPT) => spawnSync(process.execPath, [
    script, 'reduce', '--raw', join(dir, 'empty'), '--into', into, '--job', 'acp',
    '--batch', String(index), '--total', '3',
  ], { env: { ...env, GITHUB_RUN_ATTEMPT: attempt }, encoding: 'utf8' });
  assert.equal(reduce(1).status, 0);
  const start = readFileSync(into);
  for (const result of [reduce(3), reduce(1), reduce(2, '3')]) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, /run consecutively/);
    assert.deepEqual(readFileSync(into), start);
  }
  const verifyResult = spawnSync(process.execPath, [script, 'verify', '--lines', into], { encoding: 'utf8', env });
  assert.match(verifyResult.stderr, /Incomplete coverage batch sequence/);
});
