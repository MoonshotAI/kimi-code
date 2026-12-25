import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

function evalGha(expression, { github = {}, inputs = {}, needs = {}, steps = {}, matrix = {}, failure = false } = {}) {
  const trimmed = expression.trim();
  const inner = trimmed.startsWith('${{') ? trimmed.replace(/^\$\{\{([\s\S]+)\}\}$/, '$1') : trimmed;
  const code = inner
    .replaceAll('github.event.pull_request.labels.*.name', 'labelNames')
    .replaceAll('needs.*.result', 'needResults')
    .replaceAll(/!cancelled\(\)/g, 'true')
    .replaceAll(/\bcancelled\(\)/g, 'false')
    .replaceAll(/\balways\(\)/g, 'true')
    .replaceAll(/\bfailure\(\)/g, String(failure))
    .replaceAll(/\b(github|inputs|needs|steps)((?:\.\w+)+)/g, (_, root, path) => `${root}${path.replaceAll('.', '?.')}`);
  const needResults = Object.values(needs).map(({ result }) => result);
  const labelNames = github.event?.pull_request?.labels?.map(label => label.name) ?? [];
  return runInNewContext(code, {
    labelNames,
    github,
    inputs: { notify_run_id: '', ...inputs },
    needs,
    steps,
    needResults,
    matrix,
    failure,
    contains: (all, item) => (all === undefined || all === null ? false : all.includes(item)),
    startsWith: (value, prefix) => String(value).startsWith(prefix),
    format: (template, ...args) => template.replaceAll(/\{(\d+)\}/g, (_, index) => args[Number(index)]),
    fromJSON: value => JSON.parse(value),
  });
}

function e2eConcurrency({ eventName, branch = 'main', number, action, label, runId = 1, schedule, inputs: inputOverrides = {} }) {
  const { concurrency } = workflowOf('e2e.yml');
  const github = {
    event_name: eventName,
    ref: number === undefined ? `refs/heads/${branch}` : `refs/pull/${number}/merge`,
    ref_name: number === undefined ? branch : `${number}/merge`,
    run_id: runId,
    event: {
      schedule,
      action,
      label: label === undefined ? undefined : { name: label },
      pull_request: number === undefined ? undefined : { head: { ref: branch } },
    },
  };
  const inputs = { notify_run_id: '', notify: false, ...inputOverrides };
  const group = concurrency.group.replaceAll(/\$\{\{([\s\S]+?)\}\}/g, (_, expression) => evalGha(expression, { github, inputs }));
  return { group, cancels: evalGha(concurrency['cancel-in-progress'], { github, inputs }) };
}

await test('E2E schedules run 04:07 nightly and 13:35/18:35 Beijing time and never trigger on main push', () => {
  const { on } = workflowOf('e2e.yml');
  assert.equal(on.push, undefined);
  const beijingTimes = on.schedule.map(({ cron }) => {
    const [minute, hour] = cron.split(' ').map(Number);
    const utc = new Date(Date.UTC(2026, 0, 1, hour, minute));
    return utc.toLocaleTimeString('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' });
  });
  assert.deepEqual(beijingTimes, ['04:07', '13:35', '18:35']);
});

await test('E2E concurrency isolates scheduled runs without cancelling and keeps PR and branch manual cancellation rules', () => {
  const night = e2eConcurrency({ eventName: 'schedule', schedule: '7 20 * * *', runId: 101 });
  const dayA = e2eConcurrency({ eventName: 'schedule', schedule: '35 5 * * *', runId: 102 });
  const dayB = e2eConcurrency({ eventName: 'schedule', schedule: '35 10 * * *', runId: 103 });
  const manualMain = e2eConcurrency({ eventName: 'workflow_dispatch', branch: 'main', runId: 104 });
  for (const run of [night, dayA, dayB, manualMain]) assert.equal(run.cancels, false);
  assert.equal(new Set([night, dayA, dayB, manualMain].map(run => run.group)).size, 4);
  assert.equal(e2eConcurrency({ eventName: 'push', branch: 'main', runId: 105 }).cancels, false);

  const pr = e2eConcurrency({ eventName: 'pull_request', number: 7, branch: 'feature-x', action: 'synchronize', runId: 201 });
  const closed = e2eConcurrency({ eventName: 'pull_request', number: 7, branch: 'feature-x', action: 'closed', runId: 202 });
  const labeled = e2eConcurrency({ eventName: 'pull_request', number: 7, branch: 'feature-x', action: 'labeled', label: 'e2e', runId: 203 });
  const branchManual = e2eConcurrency({ eventName: 'workflow_dispatch', branch: 'feature-x', runId: 204 });
  for (const run of [pr, closed, labeled, branchManual]) {
    assert.equal(run.cancels, true);
    assert.equal(run.group, pr.group);
  }
  assert.notEqual(e2eConcurrency({ eventName: 'pull_request', number: 7, branch: 'feature-x', action: 'labeled', label: 'docs', runId: 205 }).group, pr.group);
  const manualNotifyBranch = e2eConcurrency({ eventName: 'workflow_dispatch', branch: 'feature-x', runId: 206, inputs: { notify: true } });
  assert.equal(manualNotifyBranch.cancels, false);
  assert.notEqual(manualNotifyBranch.group, pr.group);
});

const STATUS_FN = /always\(\)|!\s*cancelled\(\)|(?<![\w!])cancelled\(\)|failure\(\)/;

function simulateE2E({ eventName, schedule, inputs = {}, gateOutputs, outcomes = {}, labelNames = [], action = 'synchronize', number = 7 }) {
  const { jobs } = workflowOf('e2e.yml');
  const github = {
    event_name: eventName,
    ref: eventName === 'pull_request' ? `refs/pull/${number}/merge` : 'refs/heads/main',
    ref_name: eventName === 'pull_request' ? `${number}/merge` : 'main',
    run_id: 900,
    event: {
      schedule,
      action,
      label: labelNames.length === 1 ? { name: labelNames[0] } : undefined,
      pull_request: eventName === 'pull_request' ? { number, labels: labelNames.map(name => ({ name })) } : undefined,
    },
  };
  const results = {};
  for (let pass = 0; pass < 30; pass += 1) {
    let progress = false;
    for (const [id, job] of Object.entries(jobs)) {
      if (results[id] !== undefined) continue;
      const needsList = [job.needs ?? []].flat();
      if (needsList.some(name => results[name] === undefined)) continue;
      progress = true;
      const needs = Object.fromEntries(needsList.map(name => [name, { result: results[name].result, outputs: name === 'gate' ? gateOutputs : {} }]));
      const condition = job.if ?? 'true';
      const runs = (STATUS_FN.test(condition) || needsList.every(name => results[name].result === 'success'))
        && Boolean(evalGha(condition, { github, inputs, needs }));
      results[id] = { result: runs ? (outcomes[id] ?? 'success') : 'skipped', gate: id === 'gate' };
    }
    if (!progress) break;
  }
  assert.equal(Object.keys(results).length, Object.keys(jobs).length);

  const gateEval = id => {
    const needIds = [jobs[id].needs ?? []].flat();
    const needs = Object.fromEntries(needIds.map(name => [name, { result: results[name].result, outputs: name === 'gate' ? gateOutputs : {} }]));
    return Boolean(evalGha(jobs[id].if ?? 'true', { github, inputs, needs, steps: { results: { outcome: 'success' } } }));
  };
  return {
    ran: Object.entries(results).filter(([, { result }]) => result !== 'skipped').map(([id]) => id).toSorted(),
    notifyJob: gateEval('notify'),
    stepRuns: (jobId, predicate, extra = {}) => {
      const needIds = [jobs[jobId].needs ?? []].flat();
      const needs = Object.fromEntries(needIds.map(name => [name, { result: results[name]?.result ?? 'success', outputs: name === 'gate' ? gateOutputs : {} }]));
      const step = jobs[jobId].steps.find(predicate);
      if (step.if === undefined) return true;
      return Boolean(evalGha(step.if, { github, inputs, needs, failure: extra.failure ?? false, steps: extra.steps ?? { suite: { outcome: 'failure' } } }));
    },
    limitOf: jobId => evalGha(String(jobs[jobId]['timeout-minutes']), { github, inputs, needs: { gate: { outputs: gateOutputs } } }),
    shardsOf: jobId => evalGha(jobs[jobId].strategy.matrix.shard, { github, inputs, needs: { gate: { outputs: gateOutputs } } }),
    envValue: (jobId, stepName, key) => {
      const step = jobs[jobId].steps.find(s => s.name === stepName || s.id === stepName);
      return evalGha(String(step.env[key]), { github, inputs, needs: { gate: { outputs: gateOutputs } } });
    },
  };
}

const NIGHTLY_GATE = { run: 'true', self_tests: 'true', macos: 'true', nightly: 'true', daytime: 'false', day: '20452', linux: 'tui acp desktop web', windows: '[{"surface":"tui"}]', surface: 'all', cases: '', filter: '', extras: 'true' };
const DAYTIME_GATE = { run: 'true', self_tests: 'false', macos: 'false', nightly: 'false', daytime: 'true', day: '20452', linux: 'tui acp desktop web', windows: '[]', surface: 'all', cases: '', filter: '', extras: 'false' };

await test('nightly schedule runs the whole suite and nightly Feishu scorecard, unchanged by daytime schedules', () => {
  const plan = simulateE2E({ eventName: 'schedule', schedule: '7 20 * * *', gateOutputs: NIGHTLY_GATE });
  const expected = [
    'acp', 'artifacts', 'build', 'code-coverage', 'code-coverage-report', 'desktop', 'engine-random', 'gate', 'interaction', 'macos', 'macos-artifacts', 'macos-unit', 'node-unit', 'notify', 'perf', 'repeat', 'tui', 'unit-coverage', 'web', 'windows-desktop-bash', 'windows-nightly', 'windows-unit',
  ].toSorted();
  assert.deepEqual(plan.ran, expected);
  assert.equal(plan.limitOf('acp'), 75);
  assert.deepEqual(plan.shardsOf('desktop'), [1, 2, 3, 4, 5]);
  assert.equal(plan.stepRuns('acp', step => step.run?.includes('e2e-rerun-failures.mjs'), { failure: true }), true);
  assert.equal(plan.stepRuns('notify', step => step.name === 'Score the night and post the jobs and cases that did not pass to Feishu'), true);
  assert.equal(plan.stepRuns('notify', step => step.name === 'Post daytime E2E failures to Feishu'), false);
  assert.equal(plan.stepRuns('notify', step => step.with?.name === 'nightly-record'), true);
  assert.equal(plan.stepRuns('notify', step => step.with?.name === 'nightly-scorecard'), true);
});

await test('daytime schedules run only Linux user scenarios without self-tests, extras or cancellation, and notify only on failure without nightly records', () => {
  const plan = simulateE2E({ eventName: 'schedule', schedule: '35 5 * * *', gateOutputs: DAYTIME_GATE });
  assert.deepEqual(plan.ran, ['acp', 'build', 'desktop', 'gate', 'notify', 'tui', 'web']);
  for (const id of ['tui', 'acp', 'desktop', 'web']) {
    assert.equal(plan.limitOf(id), 60, id);
    assert.equal(plan.stepRuns(id, step => step.run?.includes('e2e-rerun-failures.mjs'), { failure: true }), false, `${id} rerun`);
    assert.equal(plan.stepRuns(id, step => step.with?.name?.startsWith('e2e-results-')), true, `${id} results upload`);
  }
  assert.deepEqual(plan.shardsOf('desktop'), [1, 2]);
  assert.deepEqual(plan.shardsOf('web'), [1, 2]);
  assert.equal(plan.envValue('build', 'List every E2E case, where it runs and what it guards', 'E2E_REPEAT_DAY'), '');

  assert.equal(plan.notifyJob, true);
  assert.equal(plan.stepRuns('notify', step => step.name === 'Post daytime E2E failures to Feishu'), true);
  assert.equal(plan.stepRuns('notify', step => step.name === 'Score the night and post the jobs and cases that did not pass to Feishu'), false);
  assert.equal(plan.stepRuns('notify', step => step.with?.name === 'nightly-record'), false);
  assert.equal(plan.stepRuns('notify', step => step.with?.name === 'nightly-scorecard'), false);
  assert.equal(plan.stepRuns('notify', step => step.run?.includes('push-budget.mjs')), false);

  const failedLinux = simulateE2E({ eventName: 'schedule', schedule: '35 10 * * *', gateOutputs: DAYTIME_GATE, outcomes: { desktop: 'failure' } });
  assert.equal(failedLinux.notifyJob, true);
  assert.equal(failedLinux.stepRuns('notify', step => step.name === 'Post daytime E2E failures to Feishu'), true);
  assert.ok(!failedLinux.ran.includes('windows-nightly'));

  const skippedByDedup = simulateE2E({ eventName: 'schedule', schedule: '35 5 * * *', gateOutputs: { ...DAYTIME_GATE, run: 'false' } });
  assert.deepEqual(skippedByDedup.ran, ['gate']);
  assert.equal(skippedByDedup.notifyJob, false);
});

await test('pull requests and manual runs keep their existing job selection and cancellation-aware summary behavior', () => {
  const prScenario = { ...DAYTIME_GATE, self_tests: 'false', daytime: 'false' };
  const pr = simulateE2E({ eventName: 'pull_request', action: 'synchronize', gateOutputs: prScenario });
  assert.deepEqual(pr.ran, ['acp', 'build', 'desktop', 'gate', 'pr-summary', 'tui', 'web']);
  assert.equal(pr.limitOf('web'), 60);

  const prLabel = simulateE2E({ eventName: 'pull_request', action: 'labeled', labelNames: ['e2e-macos'], gateOutputs: { ...NIGHTLY_GATE, nightly: 'false', daytime: 'false', extras: 'false', macos: 'true' } });
  assert.ok(prLabel.ran.includes('macos'));
  assert.ok(!prLabel.ran.includes('engine-random'));
  assert.ok(!prLabel.ran.includes('windows-nightly'));

  const closed = simulateE2E({ eventName: 'pull_request', action: 'closed', gateOutputs: { ...DAYTIME_GATE, run: 'false', linux: '', windows: '[]' } });
  assert.deepEqual(closed.ran, []);

  const manualBranch = simulateE2E({ eventName: 'workflow_dispatch', inputs: { surface: 'web', system: 'linux', cases: '', full: false, notify: false, notify_run_id: '' }, gateOutputs: { ...DAYTIME_GATE, daytime: 'false', linux: 'web', windows: '[]' } });
  assert.deepEqual(manualBranch.ran, ['build', 'gate', 'web']);

  const rehearsal = simulateE2E({ eventName: 'workflow_dispatch', inputs: { notify_run_id: '12345' }, gateOutputs: { ...DAYTIME_GATE, run: 'false', daytime: 'false', linux: '', windows: '[]' } });
  assert.deepEqual(rehearsal.ran, ['gate', 'notify']);
  assert.equal(rehearsal.stepRuns('notify', step => step.name === 'Score the night and post the jobs and cases that did not pass to Feishu'), true);
  assert.equal(rehearsal.stepRuns('notify', step => step.with?.name === 'nightly-record'), false);
});

await test('every e2e job that needs gate outputs declares gate in needs', () => {
  const { jobs } = workflowOf('e2e.yml');
  for (const [id, job] of Object.entries(jobs)) {
    if (id === 'gate') continue;
    const text = JSON.stringify(job);
    if (text.includes('needs.gate.outputs')) assert.ok([job.needs ?? []].flat().includes('gate'), `${id} must declare needs: gate`);
  }
});

function casesInShard(t, shard, weights) {
  const e2e = fileURLToPath(new URL('../tests/e2e/', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'ci-shard-weights-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(join(e2e, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(root, 'playwright.config.ts'), 'export default { fullyParallel: true };');
  writeFileSync(join(root, 'ten.spec.ts'), "import { test } from '@playwright/test';\nfor (let i = 0; i < 10; i += 1) test(`case ${i}`, () => {});\n");
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(e2e, 'node_modules/@playwright/test/cli.js'), 'test', '--list', `--shard=${shard}`], {
    cwd: root, encoding: 'utf8', env: { ...process.env, PWTEST_SHARD_WEIGHTS: weights },
  });
  assert.equal(status, 0, stdout + stderr);
  return stdout.match(/case \d+/g).length;
}

await test('Playwright still shares the cases out by PWTEST_SHARD_WEIGHTS, which it does not document', t => {
  assert.deepEqual([casesInShard(t, '1/2', ''), casesInShard(t, '2/2', '')], [5, 5]);
  assert.deepEqual([casesInShard(t, '1/2', '1:4'), casesInShard(t, '2/2', '1:4')], [2, 8], 'the Windows Web shards are back to equal counts; share the cases out another way in e2e.yml');
});

await test('every full Windows Web shard gets weights, one for each shard', () => {
  const { jobs } = workflowOf('e2e.yml');
  const all = JSON.parse(jobs.gate.steps.find(step => step.id === 'scope').env.WINDOWS_JOBS);
  for (const id of ['windows', 'windows-nightly']) {
    const { env } = jobs[id].steps.find(step => step.id === 'suite');
    const weightsOf = matrix => evalGha(env.PWTEST_SHARD_WEIGHTS, { matrix });
    const web = all.filter(({ surface }) => surface === 'web');
    assert.ok(web.length > 1);
    for (const matrix of web) assert.equal(weightsOf(matrix).split(':').length, matrix.shards, `${id} web ${matrix.shard}/${matrix.shards}`);
    for (const matrix of [...all.filter(({ surface }) => surface !== 'web'), { ...web[0], shards: 1 }]) assert.equal(weightsOf(matrix), '', `${id} ${matrix.surface}`);
  }
});
