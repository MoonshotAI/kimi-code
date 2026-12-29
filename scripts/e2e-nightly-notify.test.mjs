import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';

import { parse } from 'yaml';

import { ARTIFACT_JOB, briefDaytimeFailureCard, briefFailureCard, COVERAGE_JOB, daytimeFailureCard, failureCard, githubClient, jobReport, notify, notifyDaytime, readResults, send, signature, triageRequest, triageUser, UNIT_JOBS, unknownOutcomeCard } from './e2e-nightly-notify.mjs';
import { isNightlyRun, recentRuns, SELF_TESTS_LEFT_OUT } from './main-history.mjs';
import { unknownNight } from './nightly-history.mjs';

const run = {
  id: 42,
  workflow_id: 427,
  head_branch: 'main',
  head_sha: 'd5263af02c0ffee0123456789abcdef012345678',
  event: 'schedule',
  html_url: 'https://github.com/example/repo/actions/runs/42',
  created_at: '2026-11-26T20:07:29Z',
  run_started_at: '2026-11-26T20:07:31Z',
  run_attempt: 2,
  repository: { html_url: 'https://github.com/example/repo' },
};

function job(name, conclusion, steps = [], labels = ['ubuntu-latest']) {
  return { name, status: 'completed', conclusion, labels, steps: steps.map(([stepName, stepConclusion]) => ({ name: stepName, conclusion: stepConclusion })) };
}

const noHistory = {
  recentRuns: async () => [],
  commitsBetween: async () => {
    throw new Error('no base run, so no commits to compare');
  },
};

const notifyJob = { name: 'Notify Feishu about nightly failures', status: 'in_progress', conclusion: null, steps: [] };

const greenJobs = [job('Decide whether E2E runs', 'success'), job('Build (optional)', 'success'), job('TUI (optional)', 'success'), notifyJob];

function results(platform, shard, failures, errors = []) {
  return { platform, shard, status: failures.length + errors.length === 0 ? 'passed' : 'failed', errors, failures };
}

function failure(project, title, status = 'failed', note = 'expect(received).toBe(expected)') {
  return { project, file: 'scenarios/conversation/example.spec.ts', title, status, note };
}

function texts(card) {
  return card.elements.map(element => element.text?.content ?? element.elements?.[0]?.content ?? element.actions?.[0]?.url ?? element.tag);
}

await test('signs the timestamp and secret the way Feishu checks them, matching an openssl HMAC of an empty message', () => {
  assert.equal(signature('1700000000', 'test-secret'), 'mbm4Y4oluIPQ00qlBIhX8vAZ0EKv3nw0LuTb91jPL84=');
});

await test('lists finished jobs that did not pass with the step they stopped in, and ignores the running notify job', () => {
  const report = jobReport([
    job('Build (optional)', 'success'),
    job('Web (optional, 2/2)', 'failure', [['Set up job', 'success'], ['Run the scenarios and driver self-tests on the Web interface', 'failure'], ['Post Run actions/checkout@v6', 'success']]),
    job('Windows desktop (optional, 1/2)', 'cancelled', [['Set up job', 'success'], ['Run the scenarios and driver self-tests on Windows', 'cancelled']]),
    job('Windows acp (optional)', 'skipped'),
    notifyJob,
  ]);
  assert.deepEqual(report, {
    broken: [
      { name: 'Web (optional, 2/2)', conclusion: 'failure', step: 'Run the scenarios and driver self-tests on the Web interface' },
      { name: 'Windows desktop (optional, 1/2)', conclusion: 'cancelled', step: 'Run the scenarios and driver self-tests on Windows' },
    ],
    skipped: 1,
  });
});

await test('does not count the jobs that never run at night as left unrun', () => {
  const { jobs } = parse(readFileSync(new URL('../.github/workflows/e2e.yml', import.meta.url), 'utf8'));
  assert.equal(jobReport([jobs.windows, jobs['pr-summary']].map(({ name }) => job(name, 'skipped'))).skipped, 0);
  assert.equal(jobReport([job(jobs['windows-nightly'].name, 'skipped')]).skipped, 1);
});

await test('sends nothing when every job passed and no case failed', () => {
  assert.equal(failureCard({ run, jobs: greenJobs, results: [results('linux', null, []), results('win32', { current: 1, total: 2 }, [])] }), undefined);
});

await test('reports a failed build and the jobs it left unrun, even without any results file', () => {
  const jobs = [job('Decide whether E2E runs', 'success'), job('Build (optional)', 'failure', [['Run pnpm run build', 'failure']]), job('TUI (optional)', 'skipped'), job('ACP (optional)', 'skipped'), notifyJob];
  const card = failureCard({ run, jobs, results: [] });
  assert.equal(card.header.template, 'red');
  assert.equal(card.header.title.content, '每晚测试没通过 · 2026-11-27');
  assert.deepEqual(texts(card), [
    'main@d5263af02 · 定时运行',
    'hr',
    '**【E2E】**',
    '**没通过的作业（1 个）**',
    '· Build (optional)：失败，在「Run pnpm run build」这一步\n另有 2 个作业被跳过，没有运行',
    'hr',
    '各作业的报告和失败附件在运行页的 Artifacts 里',
    'https://github.com/example/repo/actions/runs/42',
  ]);
});

await test('groups failed cases by platform, project and shard, and marks cases that timed out or were interrupted', () => {
  const jobs = [job('Web (optional, 2/2)', 'failure', [['Run the scenarios', 'failure']]), job('Windows tui (optional)', 'failure', [['Run the scenarios', 'failure']]), notifyJob];
  const card = failureCard({
    run: { ...run, event: 'workflow_dispatch' },
    jobs,
    results: [
      results('win32', null, [failure('TUI', 'keeps the draft after a restart', 'timedOut', 'Test timeout of 30000ms exceeded.')]),
      results('linux', { current: 2, total: 2 }, [failure('Web', 'runs a shell command once after approval'), failure('Web', 'answers a question', 'interrupted', '')]),
      results('linux', null, []),
    ],
  });
  assert.deepEqual(texts(card).slice(0, 9), [
    'main@d5263af02 · 手动运行',
    'hr',
    '**【E2E】**',
    '**结论**',
    '· 测试工具：没有失败的记录，但结果不齐，不能算通过\n· 用户场景：3 条没通过',
    '**没通过的作业（2 个）**',
    '· Web (optional, 2/2)：失败，在「Run the scenarios」这一步\n· Windows tui (optional)：失败，在「Run the scenarios」这一步',
    '**没通过的用例（3 条）**',
    [
      'Linux · Web（第 2/2 片）',
      '· [没有复跑] runs a shell command once after approval：expect(received).toBe(expected)',
      '· [没有复跑] answers a question（被中断）',
      'Windows · TUI',
      '· [没有复跑] keeps the draft after a restart（超时）：Test timeout of 30000ms exceeded.',
    ].join('\n'),
  ]);
});

await test('keeps the card small: lists at most fifteen cases, counts the rest, and shortens long notes', () => {
  const many = Array.from({ length: 18 }, (_, index) => failure('Desktop', `case ${String(index + 1).padStart(2, '0')}`, 'failed', 'x'.repeat(300)));
  const card = failureCard({ run, jobs: [job('Desktop (optional, 1/2)', 'failure'), notifyJob], results: [results('linux', { current: 1, total: 2 }, many)] });
  const lines = texts(card)[8].split('\n');
  assert.equal(lines.length, 1 + 15 + 1);
  assert.equal(lines[1], `· [没有复跑] case 01：${'x'.repeat(120)}…`);
  assert.equal(lines.at(-1), '……另有 3 条没列出，完整的结果在运行页的摘要里');
  assert.equal(texts(card)[7], '**没通过的用例（18 条）**');
});

await test('reports errors that belong to no case, such as a scenario file that does not load', () => {
  const card = failureCard({ run, jobs: [job('ACP (optional)', 'failure'), notifyJob], results: [results('linux', null, [], ['SyntaxError: Unexpected token in scenarios/broken.spec.ts'])] });
  assert.deepEqual(texts(card).slice(7, 9), ['**用例以外的错误**', 'Linux · 用例以外的错误\n· SyntaxError: Unexpected token in scenarios/broken.spec.ts']);
});

await test('ends the card with the triage name after a plain @ and asks them to find the PR behind the failure', () => {
  const card = failureCard({ run, jobs: [job('Build (optional)', 'failure'), notifyJob], results: [], triage: 'triage-bot' });
  const last = card.elements.at(-1);
  assert.equal(last.text.tag, 'lark_md');
  assert.equal(
    last.text.content,
    '@triage-bot 看到这条消息后，请立刻打开这次运行 [https://github.com/example/repo/actions/runs/42](https://github.com/example/repo/actions/runs/42)，分析报错的根因是哪个 PR 引入的，然后 @ 提这个 PR 的人，让对方去修。',
  );
  assert.equal(failureCard({ run, jobs: [job('Build (optional)', 'failure'), notifyJob], results: [] }).elements.at(-1).tag, 'action');
});

await test('accepts a plain name and refuses anything that could turn into markup in the card', () => {
  assert.equal(triageUser('triage-bot'), 'triage-bot');
  assert.equal(triageUser('值班同学'), '值班同学');
  assert.equal(triageUser('bot.v2_on-call'), 'bot.v2_on-call');
  for (const value of ['', '@triage-bot', '<at id=all></at>', '**all**', '[x](https://example.com)', 'two words']) {
    assert.throws(() => triageUser(value), /FEISHU_E2E_TRIAGE_USER must be the name to write after @/);
  }
  assert.throws(() => failureCard({ run, jobs: [job('Build (optional)', 'failure')], results: [], triage: 'x <at' }), /FEISHU_E2E_TRIAGE_USER/);
});

await test('reads every results file under the download folder, one folder per artifact or none at all', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-nightly-notify-'));
  try {
    mkdirSync(join(dir, 'e2e-results-tui'));
    mkdirSync(join(dir, 'e2e-results-web-2'));
    writeFileSync(join(dir, 'e2e-results-tui', 'e2e-results.json'), JSON.stringify(results('linux', null, [])));
    writeFileSync(join(dir, 'e2e-results-web-2', 'e2e-results.json'), JSON.stringify(results('linux', { current: 2, total: 2 }, [failure('Web', 'a')])));
    writeFileSync(join(dir, 'e2e-results-web-2', 'notes.txt'), 'not a results file');
    assert.deepEqual(
      readResults(dir).map(entry => entry.failures.length),
      [0, 1],
    );
    assert.deepEqual(readResults(join(dir, 'missing')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('reads the file straight from the download folder when only one artifact matched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-nightly-notify-'));
  try {
    writeFileSync(join(dir, 'e2e-results.json'), JSON.stringify(results('win32', null, [failure('ACP', 'a')])));
    assert.deepEqual(readResults(dir), [results('win32', null, [failure('ACP', 'a')])]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('lists a results file it cannot read or that has another shape instead of silently dropping its cases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-nightly-notify-'));
  try {
    mkdirSync(join(dir, 'e2e-results-acp'));
    mkdirSync(join(dir, 'e2e-results-tui'));
    writeFileSync(join(dir, 'e2e-results-acp', 'e2e-results.json'), '{"platform": "linux", "fail');
    writeFileSync(join(dir, 'e2e-results-tui', 'e2e-results.json'), JSON.stringify({ platform: 'linux', shard: null, errors: [], failedCases: [] }));
    const read = readResults(dir);
    assert.equal(read.length, 2);
    assert.match(read[0].unreadable, /^e2e-results-acp[\\/]e2e-results\.json：/);
    assert.match(read[1].unreadable, /^e2e-results-tui[\\/]e2e-results\.json：不是 run-summary 写出的结果格式$/);
    const card = failureCard({ run, jobs: greenJobs, results: read });
    assert.deepEqual(texts(card).slice(1, 4), ['hr', '**【E2E】**3 个作业全部通过', 'hr']);
    assert.match(texts(card)[4], /^结果文件没读全，有些用例没有列出\n· e2e-results-acp/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function replying(status, body, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
}

await test('posts a signed interactive card to the webhook and accepts both reply formats Feishu uses', async () => {
  const card = { header: {}, elements: [] };
  for (const reply of [{ code: 0, msg: 'success', data: {} }, { StatusCode: 0, StatusMessage: 'success' }]) {
    const calls = [];
    await send({ webhook: 'https://open.feishu.example/hook/abc', secret: 'test-secret', card, now: () => 1700000000999, fetchImpl: replying(200, reply, calls) });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://open.feishu.example/hook/abc');
    assert.equal(calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].init.body), { timestamp: '1700000000', sign: 'mbm4Y4oluIPQ00qlBIhX8vAZ0EKv3nw0LuTb91jPL84=', msg_type: 'interactive', card });
  }
});

await test('fails loudly when Feishu refuses the message, without echoing the webhook address', async () => {
  const webhook = 'https://open.feishu.example/hook/private-token';
  const refusals = [replying(200, { code: 19021, msg: 'sign match fail or timestamp is not within one hour from current time' }, []), replying(400, 'bad request', []), replying(200, 'not json', [])];
  for (const fetchImpl of refusals) {
    await assert.rejects(send({ webhook, secret: 'test-secret', card: {}, fetchImpl }), error => {
      assert.match(error.message, /^Feishu did not accept the message: HTTP \d+/);
      assert.doesNotMatch(error.message, /private-token/);
      return true;
    });
  }
});

await test('reads the run and the jobs of this attempt from the GitHub API', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, authorization: init.headers.Authorization });
    return new Response(JSON.stringify(url.endsWith('/jobs?per_page=100') ? { jobs: greenJobs } : run), { status: 200 });
  };
  const github = githubClient({ token: 'YOUR_TOKEN', repo: 'example/repo', apiUrl: 'https://api.example.test', fetchImpl });
  assert.deepEqual(await github.run('42'), run);
  assert.deepEqual(await github.jobs('42', '2'), greenJobs);
  assert.deepEqual(calls, [
    { url: 'https://api.example.test/repos/example/repo/actions/runs/42', authorization: 'Bearer YOUR_TOKEN' },
    { url: 'https://api.example.test/repos/example/repo/actions/runs/42/attempts/2/jobs?per_page=100', authorization: 'Bearer YOUR_TOKEN' },
  ]);
  const failing = githubClient({ token: 'YOUR_TOKEN', repo: 'example/repo', fetchImpl: async () => new Response('Not Found', { status: 404 }) });
  await assert.rejects(failing.run('42'), /GET repos\/example\/repo\/actions\/runs\/42 failed with HTTP 404: Not Found/);
});

await test('posts only when something failed, reading the jobs of the run\'s latest attempt', async () => {
  const posted = [];
  const post = async card => posted.push(card);
  const missing = join(tmpdir(), 'e2e-nightly-notify-missing-folder');
  const asked = [];
  const green = {
    recentRuns: async () => {
      throw new Error('a passing run needs no candidate commits');
    },
    run: async () => run,
    jobs: async (runId, attempt) => {
      asked.push([runId, attempt]);
      return greenJobs;
    },
  };
  assert.equal(await notify({ runId: '42', resultsDir: missing, github: green, post }), 'passed');
  assert.equal(posted.length, 0);
  assert.deepEqual(asked, [['42', 2]]);
  const red = { ...noHistory, run: async () => run, jobs: async () => [job('Build (optional)', 'failure'), notifyJob] };
  assert.equal(await notify({ runId: '42', resultsDir: missing, triage: 'triage-bot', github: red, post }), 'posted');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].header.title.content, '每晚测试没通过 · 2026-11-27');
  assertBriefCard(posted[0]);
  assert.match(posted[0].elements.at(-1).text.content, /^@triage-bot /);
});

await test('still posts a card, then fails, when it cannot read the run from GitHub', async () => {
  const posted = [];
  const runUrl = 'https://github.com/example/repo/actions/runs/42';
  const down = { run: async () => run, jobs: async () => Promise.reject(new Error('GET repos/example/repo/actions/runs/42/attempts/1/jobs failed with HTTP 502: Bad Gateway')) };
  await assert.rejects(
    notify({ runId: '42', runUrl, resultsDir: join(tmpdir(), 'e2e-nightly-notify-missing-folder'), triage: 'triage-bot', github: down, post: async card => posted.push(card) }),
    /HTTP 502/,
  );
  assert.deepEqual(posted, [unknownOutcomeCard({ runUrl, reason: 'GET repos/example/repo/actions/runs/42/attempts/1/jobs failed with HTTP 502: Bad Gateway', triage: 'triage-bot' })]);
  assert.equal(posted[0].header.title.content, '每晚测试：没能读到结果');
  assert.deepEqual(texts(posted[0]).slice(0, 1), ['通知作业没能读到这次运行的结果，不知道有没有作业没通过。\n原因：GET repos/example/repo/actions/runs/42/attempts/1/jobs failed with HTTP 502: Bad Gateway']);
  assert.equal(texts(posted[0]).at(-2), runUrl);
  assert.match(posted[0].elements.at(-1).text.content, /^@triage-bot /);
});

await test('marks a test card about an earlier run so nobody takes it for tonight\'s failure', async () => {
  const posted = [];
  const summaries = [];
  const written = [];
  const red = { ...noHistory, run: async () => ({ ...run, event: 'push' }), jobs: async () => [job('Desktop (optional, 2/2)', 'failure'), notifyJob] };
  const missing = join(tmpdir(), 'e2e-nightly-notify-missing-folder');
  await notify({ runId: '42', resultsDir: missing, triage: 'triage-bot', rehearsal: true, github: red, post: async card => posted.push(card), appendSummary: text => summaries.push(text), write: report => written.push(report) });
  assert.equal(posted[0].header.title.content, '【测试】每晚测试没通过 · 2026-11-27');
  assertBriefCard(posted[0]);
  assert.deepEqual(texts(posted[0])[0].split('\n'), ['main@d5263af02 · 合并后运行', '没通过作业 1 个，失败用例/错误 0 条']);
  assert.doesNotMatch(JSON.stringify(posted[0]), /记分卡|Desktop \(optional/);
  assert.match(posted[0].elements.at(-1).text.content, /^@triage-bot 看到这条消息后/);
  assert.equal(written[0].scorecard.headline, '记分卡：近 1 晚全绿 0 晚（目标 80%）；已连红 1 晚；近 1 晚时红时绿的用例 0 条');
  assert.ok(summaries[0].includes(written[0].scorecard.headline));
  assert.ok(summaries[0].includes('Desktop (optional, 2/2)'));
  assert.equal(unknownOutcomeCard({ runUrl: run.html_url, reason: 'x', rehearsal: true }).header.title.content, '【测试】每晚测试：没能读到结果');
  assert.equal(failureCard({ run, jobs: [job('Build (optional)', 'failure')], results: [] }).header.title.content, '每晚测试没通过 · 2026-11-27');
});

await test('writes the failed jobs and missing results note to the run summary and posts a brief card when downloading the results failed', async () => {
  const posted = [];
  const summaries = [];
  const red = { ...noHistory, run: async () => run, jobs: async () => [job('Web (optional, 1/2)', 'failure', [['Run the scenarios', 'failure']]), notifyJob] };
  const missing = join(tmpdir(), 'e2e-nightly-notify-missing-folder');
  assert.equal(await notify({ runId: '42', resultsDir: missing, resultsDownloadFailed: true, github: red, post: async card => posted.push(card), appendSummary: async text => summaries.push(text) }), 'posted');
  assertBriefCard(posted[0]);
  assert.match(texts(posted[0])[0], /没通过作业 1 个/);
  assert.match(texts(posted[0])[0], /部分结果文件未读全/);
  assert.doesNotMatch(JSON.stringify(posted[0]), /Web \(optional, 1\/2\)/);
  assert.match(summaries[0], /· Web \(optional, 1\/2\)：失败，在「Run the scenarios」这一步/);
  assert.match(summaries[0], /结果文件没读全，有些用例没有列出\n· 下载 e2e-results-\* artifact 失败/);
});

function rerunResults(platform, failures, policy = { repeats: 5, most: 3 }) {
  return { ...results(platform, null, failures), ...(policy === undefined ? {} : { rerun: policy }) };
}

function rerunOf(failed, passed, unfinished = 0, error) {
  return { failed, passed, unfinished, ...(error === undefined ? {} : { error }) };
}

await test('tags each failed case with how often its reruns on the same commit reproduced it, and sums the reruns up first', () => {
  const card = failureCard({
    run,
    jobs: [job('ACP (optional)', 'failure'), job('Windows acp (optional)', 'failure', [], ['windows-latest']), notifyJob],
    results: [
      rerunResults('linux', [
        { ...failure('ACP', 'fails every time', 'failed', 'x'), rerun: rerunOf(5, 0) },
        { ...failure('ACP', 'fails now and then', 'timedOut', 'y'), rerun: rerunOf(2, 3) },
        { ...failure('ACP', 'passes on every rerun', 'failed', ''), rerun: rerunOf(0, 5) },
        failure('ACP', 'comes after the first three', 'failed', 'z'),
      ]),
      rerunResults('win32', [
        { ...failure('ACP', 'ran out of time', 'failed', ''), rerun: rerunOf(1, 1, 3) },
        { ...failure('ACP', 'never finished a rerun', 'failed', ''), rerun: rerunOf(0, 0, 5) },
        { ...failure('ACP', 'could not be rerun', 'failed', ''), rerun: rerunOf(0, 0, 5, 'Playwright did not select the case') },
      ]),
      results('darwin', null, [failure('ACP', 'from a job that did not rerun', 'failed', '')]),
    ],
  });
  assert.equal(texts(card)[7], '**没通过的用例（8 条）**');
  assert.deepEqual(texts(card)[8].split('\n'), [
    '同一提交上复跑的结果（只用来判断能不能稳定复现，作业照样算失败）：每次都复现 1 条，时有时无 2 条，复跑都通过 1 条，没有复跑 4 条',
    'Linux · ACP',
    '· [复现 5/5] fails every time：x',
    '· [复现 2/5] fails now and then（超时）：y',
    '· [复现 0/5] passes on every rerun',
    '· [没有复跑：一个作业只复跑 3 条，用户场景优先] comes after the first three：z',
    'macOS · ACP',
    '· [没有复跑] from a job that did not rerun',
    'Windows · ACP',
    '· [复现 1/2，另 3 次没跑完] ran out of time',
    '· [复跑没跑完] never finished a rerun',
    '· [复跑出错] could not be rerun',
  ]);
});

const [UNIT_JOB] = UNIT_JOBS;
const UNIT = `${UNIT_JOB} / shard 3/6`;

function commit(index, subject = `fix: change number ${index} (#${5600 + index})`) {
  return { sha: `${String(index).padStart(2, '0')}${'c'.repeat(38)}`, subject };
}

function commits(from, to) {
  return Array.from({ length: to - from + 1 }, (_, index) => commit(from + index));
}

function baseRun(id, event, createdAt, sha = `${id}${'b'.repeat(38)}`) {
  return { id, attempt: 1, sha, url: `https://github.com/example/repo/actions/runs/${id}`, event, createdAt };
}

function since(names, base, total) {
  return `${names}：从上次通过的[${base.event === 'push' ? '合并后运行' : '定时运行'} · ${base.sha.slice(0, 9)}](${base.url})算起 ${total} 个提交，[查看全部](https://github.com/example/repo/compare/${base.sha}...${run.head_sha})`;
}

function listed(...indexes) {
  return indexes.map(index => `· #${5600 + index} fix: change number ${index}`);
}

function sectionsOf(card) {
  const all = texts(card);
  return all.flatMap((text, index) => (text === '**上次通过以来的提交**' ? [all.slice(index, all.indexOf('hr', index))] : []));
}

function summarySections(markdown) {
  const all = markdown.trim().split('\n\n').slice(1);
  return all.flatMap((text, index) => (text === '**上次通过以来的提交**' ? [all.slice(index, all.indexOf('---', index))] : []));
}

function assertBriefCard(card) {
  const json = JSON.stringify(card);
  assert.ok(json.length < 1500, `brief card should stay under 1500 chars, got ${json.length}`);
  assert.deepEqual(card.elements.filter(element => element.tag === 'action'), [
    { tag: 'action', actions: [{ tag: 'button', type: 'primary', text: { tag: 'plain_text', content: '查看运行详情' }, url: run.html_url }] },
  ]);
  assert.ok(!json.includes('没通过的作业（'));
  assert.ok(!json.includes('上次通过以来'));
}

await test('lists the commits since the failed job last passed, with their pull request numbers, and links to the whole range', () => {
  const range = [commit(1), commit(2, 'chore: pushed straight to main'), commit(3, `feat: ${'y'.repeat(200)} (#5700)`), ...commits(4, 25)];
  const base = baseRun(40, 'push', '2026-11-26T10:00:00Z', 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678');
  const card = failureCard({ run, jobs: [job('TUI (optional)', 'failure'), notifyJob], results: [], candidates: { groups: [{ jobs: ['TUI (optional)'], base, status: 'ahead', total: 25, commits: range }] } });
  const [[title, from, list]] = sectionsOf(card);
  assert.equal(title, '**上次通过以来的提交**');
  assert.equal(from, since('TUI (optional)', base, 25));
  assert.match(from, /^TUI \(optional\)：从上次通过的\[合并后运行 · a1b2c3d4e\]\(https:\/\/github\.com\/example\/repo\/actions\/runs\/40\)算起 25 个提交，\[查看全部\]/);
  const lines = list.split('\n');
  assert.equal(lines.length, 21);
  assert.deepEqual(lines.slice(0, 4), ['· #5601 fix: change number 1', `· 02ccccccc chore: pushed straight to main`, `· #5700 feat: ${'y'.repeat(114)}…`, '· #5604 fix: change number 4']);
  assert.equal(lines.at(-2), '· #5620 fix: change number 20');
  assert.equal(lines.at(-1), '……另有 5 个提交，完整的列表点「查看全部」');
  assert.deepEqual(card.elements.find(element => element.tag === 'action').actions.map(action => [action.text.content, action.url]), [['查看这次运行', run.html_url]]);
});

await test('groups the jobs that last passed in the same run, newest run first, without repeating commits within a part', () => {
  const push = baseRun(43, 'push', '2026-11-26T09:00:00Z');
  const night = baseRun(41, 'schedule', '2026-11-25T20:07:00Z');
  const jobs = [job('TUI (optional)', 'failure'), job('Windows web (optional, 1/4)', 'failure', [], ['windows-latest']), job(UNIT, 'failure', [], ['windows-latest']), notifyJob];
  const groups = [
    { jobs: ['TUI (optional)'], base: push, status: 'ahead', total: 2, commits: commits(1, 2) },
    { jobs: ['Windows web (optional, 1/4)', UNIT], base: night, status: 'ahead', total: 5, commits: commits(1, 5) },
  ];
  const card = failureCard({ run, jobs, results: [], candidates: { groups } });
  assert.deepEqual(sectionsOf(card), [
    [
      '**上次通过以来的提交**',
      since('TUI (optional)', push, 2),
      listed(1, 2).join('\n'),
      since('Windows web (optional, 1/4)', night, 5),
      ['上面已列出的 2 个不再重复', ...listed(3, 4, 5)].join('\n'),
    ],
    ['**上次通过以来的提交**', since(UNIT, night, 5), listed(1, 2, 3, 4, 5).join('\n')],
  ]);
});

await test('lists at most twenty commits in a part and counts the rest of each range', () => {
  const push = baseRun(43, 'push', '2026-11-26T09:00:00Z');
  const night = baseRun(41, 'schedule', '2026-11-25T20:07:00Z');
  const groups = [
    { jobs: ['TUI (optional)'], base: push, status: 'ahead', total: 15, commits: commits(1, 15) },
    { jobs: ['ACP (optional)'], base: night, status: 'ahead', total: 30, commits: commits(1, 30) },
  ];
  const [section] = sectionsOf(failureCard({ run, jobs: [job('TUI (optional)', 'failure'), job('ACP (optional)', 'failure'), notifyJob], results: [], candidates: { groups } }));
  assert.equal(section[2].split('\n').length, 15);
  assert.deepEqual(section[4].split('\n'), ['上面已列出的 15 个不再重复', ...listed(16, 17, 18, 19, 20), '……另有 10 个提交，完整的列表点「查看全部」']);
});

await test('says so instead of listing commits when there is no range to show', () => {
  const jobs = [job('TUI (optional)', 'failure'), notifyJob];
  const base = baseRun(40, 'push', '2026-11-26T10:00:00Z', 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678');
  const section = candidates => sectionsOf(failureCard({ run, jobs, results: [], candidates }))[0];
  const one = rest => ({ groups: [{ jobs: ['TUI (optional)'], ...rest }] });
  assert.deepEqual(section(one({ base, status: 'identical', total: 0, commits: [] })), [
    '**上次通过以来的提交**',
    'TUI (optional)：上次通过的[合并后运行 · a1b2c3d4e](https://github.com/example/repo/actions/runs/40)测的就是这个提交，之后没有新提交。',
  ]);
  for (const status of ['behind', 'diverged']) {
    assert.deepEqual(section(one({ base, status, total: 3, commits: [] })), [
      '**上次通过以来的提交**',
      'TUI (optional)：上次通过的[合并后运行 · a1b2c3d4e](https://github.com/example/repo/actions/runs/40)不在这个提交之前，列不出候选提交。',
    ]);
  }
  assert.deepEqual(section(one({})), ['**上次通过以来的提交**', 'TUI (optional)：最近 14 次每晚运行和 10 次全绿的合并后运行里都没有通过的记录，列不出候选提交']);
  assert.deepEqual(section({ error: 'GET repos/example/repo/compare/a...b failed with HTTP 404: Not Found' }), [
    '**上次通过以来的提交**',
    '没能读到候选提交：GET repos/example/repo/compare/a...b failed with HTTP 404: Not Found',
  ]);
});

await test('puts the unit test jobs of every system and the coverage run, and their cases in a part of their own after E2E, and says when the other part passed', () => {
  const coverage = `${COVERAGE_JOB} / Linux`;
  const jobs = [
    job('Decide whether E2E runs', 'success'),
    job('TUI (optional)', 'success'),
    job(UNIT, 'failure', [['Run tests', 'failure']], ['windows-latest']),
    job(`${UNIT_JOB} / shard 1/6`, 'success', [], ['windows-latest']),
    ...UNIT_JOBS.slice(1).map(name => job(`${name} / shard 1/2`, 'success')),
    job(coverage, 'failure', [['Summarize coverage per package and list the files no test ever loaded', 'failure']]),
    notifyJob,
  ];
  const unit = {
    suite: 'unit',
    platform: 'win32',
    shard: { current: 3, total: 6 },
    status: 'failed',
    errors: ['agent-core-v2 test/broken.test.ts：Error: import broke'],
    failures: [{ project: 'agent-core-v2', file: 'test/a.test.ts', title: 'test/a.test.ts > keeps the path', status: 'failed', note: 'AssertionError: expected 1 to be 2' }],
  };
  const card = failureCard({ run, jobs, results: [results('linux', null, []), unit] });
  assert.deepEqual(texts(card), [
    'main@d5263af02 · 定时运行',
    'hr',
    '**【E2E】**2 个作业全部通过',
    'hr',
    '**【单元测试】**',
    '**没通过的作业（2 个）**',
    [`· ${UNIT}：失败，在「Run tests」这一步`, `· ${coverage}：失败，在「Summarize coverage per package and list the files no test ever loaded」这一步`].join('\n'),
    '**没通过的用例（1 条）**',
    [
      'Windows · agent-core-v2（第 3/6 片）',
      '· [没有复跑] test/a.test.ts > keeps the path：AssertionError: expected 1 to be 2',
      'Windows · 用例以外的错误（第 3/6 片）',
      '· agent-core-v2 test/broken.test.ts：Error: import broke',
    ].join('\n'),
    'hr',
    '各作业的报告和失败附件在运行页的 Artifacts 里',
    run.html_url,
  ]);
});

await test('puts the release artifact jobs and every result they wrote in a part of their own after the unit tests', () => {
  const artifactJob = `${ARTIFACT_JOB} (Windows) / checks`;
  const jobs = [...greenJobs.slice(0, 3), job(`${UNIT_JOB} / shard 1/6`, 'success', [], ['windows-latest']), job(`${ARTIFACT_JOB} (Linux) / checks`, 'success'), job(artifactJob, 'failure', [['Install the newest Desktop canary and check that it starts and quits', 'failure']], ['windows-latest']), notifyJob];
  const desktop = { suite: 'artifacts', platform: 'win32', shard: null, status: 'failed', artifact: { kind: 'desktop' }, errors: [], failures: [{ project: 'desktop-packaged', file: 'kimi-code-desktop@1.7.0-canary.20261208135902-08327d6', title: 'reaches ui-ready', status: 'failed', note: 'timed out: no startup step was logged' }] };
  const scenarios = { ...results('win32', null, [failure('tui', 'shows the reply')]), suite: 'e2e', source: 'e2e-results-artifacts-windows' };
  const card = failureCard({ run, jobs, results: [results('linux', null, []), desktop, scenarios] });
  assert.deepEqual(texts(card), [
    'main@d5263af02 · 定时运行',
    'hr',
    '**【E2E】**3 个作业全部通过',
    'hr',
    '**【单元测试】**1 个作业全部通过',
    'hr',
    '**【发布产物】**',
    '**没通过的作业（1 个）**',
    `· ${artifactJob}：失败，在「Install the newest Desktop canary and check that it starts and quits」这一步`,
    '**没通过的用例（2 条）**',
    [
      'Windows · desktop-packaged',
      '· [没有复跑] reaches ui-ready：timed out: no startup step was logged',
      'Windows · tui',
      '· [没有复跑] shows the reply：expect(received).toBe(expected)',
    ].join('\n'),
    'hr',
    '各作业的报告和失败附件在运行页的 Artifacts 里',
    run.html_url,
  ]);
});

await test('reads results from a release artifacts folder as release artifact results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-nightly-notify-'));
  try {
    mkdirSync(join(dir, 'e2e-results-artifacts-linux'));
    mkdirSync(join(dir, 'e2e-results-tui'));
    writeFileSync(join(dir, 'e2e-results-artifacts-linux', 'e2e.json'), JSON.stringify(results('linux', null, [failure('tui', 'installed')])));
    writeFileSync(join(dir, 'e2e-results-tui', 'e2e-results.json'), JSON.stringify(results('linux', null, [failure('tui', 'repository')])));
    const card = failureCard({ run, jobs: greenJobs, results: readResults(dir) });
    const shown = texts(card);
    assert.ok(shown.indexOf('**【E2E】**') < shown.findIndex(text => text.includes('repository')));
    assert.ok(shown.indexOf('**【发布产物】**') < shown.findIndex(text => text.includes('installed')));
    assert.ok(shown.findIndex(text => text.includes('repository')) < shown.indexOf('**【发布产物】**'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await test('names the latest LTS Node where its release artifact job ran a case, so a case failing in both Linux jobs does not read as listed twice', () => {
  const step = 'Run a set of scenarios on the installed CLI over the TUI, ACP and the Web interface';
  const nvmrc = `${ARTIFACT_JOB} (Linux) / checks`;
  const lts = `${ARTIFACT_JOB} (Linux, latest LTS Node) / checks`;
  const jobs = [...greenJobs.slice(0, 3), job(nvmrc, 'failure', [[step, 'failure']]), job(lts, 'failure', [[step, 'failure']]), notifyJob];
  const scenarios = source => ({ ...results('linux', null, [failure('tui', 'shows the reply')]), source });
  const card = failureCard({ run, jobs, results: [scenarios('e2e-results-artifacts-linux-node-lts'), scenarios('e2e-results-artifacts-linux')] });
  assert.deepEqual(texts(card), [
    'main@d5263af02 · 定时运行',
    'hr',
    '**【E2E】**3 个作业全部通过',
    'hr',
    '**【发布产物】**',
    '**没通过的作业（2 个）**',
    [`· ${nvmrc}：失败，在「${step}」这一步`, `· ${lts}：失败，在「${step}」这一步`].join('\n'),
    '**没通过的用例（2 条）**',
    ['Linux · tui', '· [没有复跑] shows the reply：expect(received).toBe(expected)', 'Linux（最新 LTS Node）· tui', '· [没有复跑] shows the reply：expect(received).toBe(expected)'].join('\n'),
    'hr',
    '各作业的报告和失败附件在运行页的 Artifacts 里',
    run.html_url,
  ]);
});

await test('matches the names the E2E workflow gives the jobs that call the unit tests, the coverage run and the release artifact checks', () => {
  const workflow = readFileSync(new URL('../.github/workflows/e2e.yml', import.meta.url), 'utf8');
  const names = [...workflow.matchAll(/\n {4}name: (.+)\n/g)].map(([, name]) => name);
  for (const name of [...UNIT_JOBS, COVERAGE_JOB]) assert.ok(names.includes(name), `no E2E job is named ${name}`);
  assert.deepEqual(names.filter(name => name.startsWith(ARTIFACT_JOB)), [`${ARTIFACT_JOB} (\${{ matrix.label }})`, `${ARTIFACT_JOB} (macOS)`]);
  assert.match(workflow, /\n {10}- \{ id: linux-node-lts, /);
  const artifacts = readFileSync(new URL('../.github/workflows/release-artifacts.yml', import.meta.url), 'utf8');
  assert.match(artifacts, /\n {10}name: e2e-results-artifacts-\$\{\{ inputs\.id \}\}\n/);
});

function history({ runs, jobsOf, asked }) {
  return {
    run: async () => run,
    jobs: async (runId, attempt) => {
      if (runId === '42') return jobsOf[42];
      asked.push(['jobs', runId, attempt]);
      return jobsOf[runId];
    },
    recentRuns: async options => {
      asked.push(['runs', options]);
      return runs[options.event];
    },
    commitsBetween: async (from, to) => {
      asked.push(['commits', from, to]);
      return { status: 'ahead', total: 1, commits: [commit(Number(from.slice(0, 2)))] };
    },
  };
}

await test('finds, for each failed job, the newest earlier run on main it passed in, from the last passing push run and the last fourteen nightly runs, and stops once every job has one', async () => {
  const push = baseRun(45, 'push', '2026-11-26T12:00:00Z');
  const nights = [baseRun(41, 'schedule', '2026-11-25T20:07:00Z'), baseRun(39, 'schedule', '2026-11-24T20:07:00Z'), baseRun(37, 'schedule', '2026-11-23T20:07:00Z')];
  const asked = [];
  const github = history({
    asked,
    runs: { push: [push], schedule: nights },
    jobsOf: {
      42: [job('TUI (optional)', 'failure'), job('Windows web (optional, 1/4)', 'failure', [], ['windows-latest']), job(UNIT, 'failure', [], ['windows-latest']), job('macOS tui (optional)', 'failure', [], ['macos-15']), job('Desktop (optional, 1/2)', 'success'), notifyJob],
      45: [job('TUI (optional)', 'success'), job('Windows web (optional, 1/4)', 'skipped'), job('macOS tui (optional)', 'skipped')],
      41: [job('TUI (optional)', 'failure'), job('Windows web (optional, 1/4)', 'failure'), job(UNIT, 'success'), job('macOS tui (optional)', 'failure')],
      39: [job('Windows web (optional, 1/4)', 'success'), job(UNIT, 'success'), job('macOS tui (optional)', 'success')],
    },
  });
  const posted = [];
  const summaries = [];
  assert.equal(await notify({ runId: '42', resultsDir: join(tmpdir(), 'e2e-nightly-notify-missing-folder'), github, post: async card => posted.push(card), appendSummary: text => summaries.push(text) }), 'posted');
  const window = { workflow: 427, currentRunId: 42, createdBefore: '2026-11-26T20:07:29Z' };
  assert.deepEqual(asked, [
    ['runs', { ...window, event: 'push', status: 'success', most: 10 }],
    ['runs', { ...window, event: 'schedule', most: 14, match: isNightlyRun }],
    ['jobs', 45, 1],
    ['jobs', 41, 1],
    ['jobs', 39, 1],
    ['commits', push.sha, run.head_sha],
    ['commits', nights[0].sha, run.head_sha],
    ['commits', nights[1].sha, run.head_sha],
  ]);
  assertBriefCard(posted[0]);
  assert.deepEqual(summarySections(summaries[0]), [
    ['**上次通过以来的提交**', since('TUI (optional)', push, 1), listed(45).join('\n'), since('Windows web (optional, 1/4)、macOS tui (optional)', nights[1], 1), listed(39).join('\n')],
    ['**上次通过以来的提交**', since(UNIT, nights[0], 1), listed(41).join('\n')],
  ]);
});

function leftOut(jobs) {
  return [job('Decide whether E2E runs', 'success', [[SELF_TESTS_LEFT_OUT, 'success']]), ...jobs];
}

function caseIn(projectName, file, title) {
  return { project: projectName, projectName, file, title, status: 'failed', note: '' };
}

await test('starts from a push without self-tests only for a job whose scenarios alone failed, whatever shards that push used', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-nightly-notify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const written = {
    'e2e-results-desktop-1': results('linux', { current: 1, total: 5 }, [caseIn('desktop', 'scenarios/turn/a.spec.ts', 'stops')]),
    'e2e-results-desktop-2': results('linux', { current: 2, total: 5 }, [caseIn('desktop', 'scenarios/turn/b.spec.ts', 'queues'), caseIn('desktop', 'self-test/send.spec.ts', 'send positive: sends')]),
    'e2e-results-tui': results('linux', null, [caseIn('tui', 'self-test/send.spec.ts', 'send positive: sends')]),
    'e2e-results-acp': results('linux', null, [], ['the suite ran out of time']),
  };
  for (const [folder, content] of Object.entries(written)) {
    mkdirSync(join(dir, folder));
    writeFileSync(join(dir, folder, 'e2e-results.json'), JSON.stringify(content));
  }
  const all = ['Desktop (optional, 1/5)', 'Desktop (optional, 2/5)', 'TUI (optional)', 'ACP (optional)'];
  const scenarioPush = baseRun(46, 'push', '2026-11-26T14:00:00Z');
  const fullPush = baseRun(45, 'push', '2026-11-26T12:00:00Z');
  const night = baseRun(41, 'schedule', '2026-11-25T20:07:00Z');
  const github = history({
    asked: [],
    runs: { push: [scenarioPush, fullPush], schedule: [night] },
    jobsOf: {
      42: [...all.map(name => job(name, 'failure')), notifyJob],
      46: leftOut(['Desktop (optional, 1/2)', 'Desktop (optional, 2/2)', 'TUI (optional)', 'ACP (optional)'].map(name => job(name, 'success'))),
      45: all.slice(1).map(name => job(name, 'success')),
    },
  });
  const posted = [];
  const summaries = [];
  await notify({ runId: '42', resultsDir: dir, github, post: async card => posted.push(card), appendSummary: text => summaries.push(text) });
  assertBriefCard(posted[0]);
  assert.deepEqual(summarySections(summaries[0]), [
    ['**上次通过以来的提交**', since('Desktop (optional, 1/5)', scenarioPush, 1), listed(46).join('\n'), since('Desktop (optional, 2/5)、TUI (optional)、ACP (optional)', fullPush, 1), listed(45).join('\n')],
  ]);
});

await test('says first whether the driver checks hold, then how the scenarios did, and marks a scenario whose action failed its own self-test there', () => {
  const catalog = { cases: [{ file: 'scenarios/turn/a.spec.ts', actions: ['approve', 'send', 'stop'] }, { file: 'scenarios/turn/b.spec.ts', actions: ['queue'] }] };
  const jobs = [job('TUI (optional)', 'failure'), notifyJob];
  const linux = results('linux', null, [caseIn('tui', 'self-test/send.spec.ts', 'send positive: sends'), caseIn('tui-kitty', 'scenarios/turn/a.spec.ts', 'stops a turn'), caseIn('tui', 'scenarios/turn/b.spec.ts', 'queues a message')]);
  const other = [results('win32', null, [caseIn('tui', 'scenarios/turn/a.spec.ts', 'stops a turn')]), results('linux', null, [caseIn('web', 'scenarios/turn/a.spec.ts', 'stops a turn')])];
  const card = texts(failureCard({ run, jobs, results: [linux, ...other], catalog, execution: { complete: true } }));
  assert.deepEqual(card.slice(3, 5), ['**结论**', '· 测试工具：1 条检查没通过，涉及 send\n· 用户场景：4 条没通过，其中 1 条用到的动作自测也没通过，先查驱动或界面改动']);
  assert.deepEqual(card[8].split('\n'), [
    'Linux · tui', '· [没有复跑] queues a message',
    'Linux · tui-kitty', '· [没有复跑] stops a turn（先查 send：同一端的自测也没通过）',
    'Linux · web', '· [没有复跑] stops a turn',
    'Windows · tui', '· [没有复跑] stops a turn',
    'Linux · tui · 驱动自测', '· [没有复跑] send positive: sends',
  ]);
  const verdict = (failures, execution) => texts(failureCard({ run, jobs, results: [results('linux', null, failures)], execution }))[4];
  assert.equal(verdict([linux.failures[0]], { complete: true }), '· 测试工具：1 条检查没通过，涉及 send\n· 用户场景：全部通过');
  assert.equal(verdict([linux.failures[1]], { complete: false }), '· 测试工具：没有失败的记录，但结果不齐，不能算通过\n· 用户场景：1 条没通过');
  const random = { project: '引擎随机序列 · kimi', title: '种子 1', status: 'failed', note: '' };
  assert.equal(verdict([random], { complete: true }), '· 测试工具：全部通过\n· 用户场景：全部通过\n· 引擎随机探索等其他检查：1 条没通过');
});

await test('looks through every listed run before saying a job has not passed in any of them', async () => {
  const asked = [];
  const github = history({
    asked,
    runs: { push: [], schedule: [baseRun(41, 'schedule', '2026-11-25T20:07:00Z'), baseRun(39, 'schedule', '2026-11-24T20:07:00Z')] },
    jobsOf: { 42: [job('TUI fullscreen (optional)', 'failure'), notifyJob], 41: [job('TUI fullscreen (optional)', 'failure')], 39: [job('TUI fullscreen (optional)', 'cancelled')] },
  });
  const posted = [];
  const summaries = [];
  await notify({ runId: '42', resultsDir: join(tmpdir(), 'e2e-nightly-notify-missing-folder'), github, post: async card => posted.push(card), appendSummary: text => summaries.push(text) });
  assert.deepEqual(asked.slice(2), [['jobs', 41, 1], ['jobs', 39, 1]]);
  assertBriefCard(posted[0]);
  assert.deepEqual(summarySections(summaries[0]), [['**上次通过以来的提交**', 'TUI fullscreen (optional)：最近 14 次每晚运行和 10 次全绿的合并后运行里都没有通过的记录，列不出候选提交']]);
});

await test('still writes the failures and candidate errors of both parts to the run summary and posts a brief card when candidate commits cannot be read', async () => {
  const posted = [];
  const summaries = [];
  const github = {
    run: async () => run,
    jobs: async () => [job('ACP (optional)', 'failure'), job(UNIT, 'failure', [], ['windows-latest']), notifyJob],
    recentRuns: async () => {
      throw new Error('GET repos/example/repo/actions/workflows/427/runs failed with HTTP 502: Bad Gateway');
    },
  };
  assert.equal(await notify({ runId: '42', resultsDir: join(tmpdir(), 'e2e-nightly-notify-missing-folder'), github, post: async card => posted.push(card), appendSummary: text => summaries.push(text) }), 'posted');
  assert.equal(posted[0].header.title.content, '每晚测试没通过 · 2026-11-27');
  assertBriefCard(posted[0]);
  const unreadable = ['**上次通过以来的提交**', '没能读到候选提交：GET repos/example/repo/actions/workflows/427/runs failed with HTTP 502: Bad Gateway'];
  assert.deepEqual(summarySections(summaries[0]), [unreadable, unreadable]);
});

await test('reads the recent runs, the head of main and the commits since a base through the same GitHub client', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    const body = url.includes('/compare/')
      ? { status: 'ahead', total_commits: 1, commits: [{ sha: 'c1', author: { login: 'octocat' }, commit: { message: 'fix: one (#1)\n\nbody' } }] }
      : url.includes('/git/ref/') ? { ref: 'refs/heads/main', object: { type: 'commit', sha: 'bbb' } } : { workflow_runs: [{ id: 41, run_attempt: 2, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'aaa', html_url: 'run-41', created_at: '2026-11-25T20:07:00Z' }] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const github = githubClient({ token: 'YOUR_TOKEN', repo: 'example/repo', apiUrl: 'https://api.example.test', fetchImpl });
  assert.deepEqual(await github.recentRuns({ workflow: 427, event: 'schedule', currentRunId: 42, createdBefore: '2026-11-26T20:07:29Z', most: 14 }), [
    { id: 41, attempt: 2, sha: 'aaa', url: 'run-41', event: 'schedule', createdAt: '2026-11-25T20:07:00Z', completed: true, conclusion: 'success' },
  ]);
  assert.equal(await github.mainHead(), 'bbb');
  assert.deepEqual(await github.commitsBetween('aaa', 'bbb'), { status: 'ahead', total: 1, commits: [{ sha: 'c1', subject: 'fix: one (#1)', author: 'octocat' }] });
  assert.deepEqual(calls, [
    `https://api.example.test/repos/example/repo/actions/workflows/427/runs?branch=main&event=schedule&per_page=15&created=${encodeURIComponent('<2026-11-26T20:07:29Z')}`,
    'https://api.example.test/repos/example/repo/git/ref/heads/main',
    'https://api.example.test/repos/example/repo/compare/aaa...bbb',
  ]);
});

await test('asks GitHub to rerun the failed jobs of a run, and says so when it refuses', async () => {
  const calls = [];
  const client = status => githubClient({ token: 'YOUR_TOKEN', repo: 'example/repo', apiUrl: 'https://api.example.test', fetchImpl: async (url, { method }) => {
    calls.push([method, url]);
    return new Response(status === 201 ? '{}' : 'not allowed', { status });
  } });
  await client(201).rerunFailedJobs(41);
  assert.deepEqual(calls, [['POST', 'https://api.example.test/repos/example/repo/actions/runs/41/rerun-failed-jobs']]);
  await assert.rejects(client(403).rerunFailedJobs(41), /failed with HTTP 403: not allowed/);
});

await test('keeps apart the jobs that last passed in different runs of the same commit, so each links to the run it passed in', async () => {
  const sha = `41${'b'.repeat(38)}`;
  const nights = [baseRun(41, 'schedule', '2026-11-25T20:07:00Z', sha), baseRun(39, 'schedule', '2026-11-24T20:07:00Z', sha)];
  const github = history({
    asked: [],
    runs: { push: [], schedule: nights },
    jobsOf: {
      42: [job('TUI (optional)', 'failure'), job('ACP (optional)', 'failure'), notifyJob],
      41: [job('TUI (optional)', 'success'), job('ACP (optional)', 'failure')],
      39: [job('ACP (optional)', 'success')],
    },
  });
  const posted = [];
  const summaries = [];
  await notify({ runId: '42', resultsDir: join(tmpdir(), 'e2e-nightly-notify-missing-folder'), github, post: async card => posted.push(card), appendSummary: text => summaries.push(text) });
  assertBriefCard(posted[0]);
  assert.deepEqual(summarySections(summaries[0]), [
    ['**上次通过以来的提交**', since('TUI (optional)', nights[0], 1), listed(41).join('\n'), since('ACP (optional)', nights[1], 1), '上面已列出的 1 个不再重复'],
  ]);
});

await test('points to the shard logs for the Windows unit cases the card leaves out, as those jobs write no run summary', () => {
  const failures = Array.from({ length: 16 }, (_, index) => ({ project: 'core', file: 'test/a.test.ts', title: `test/a.test.ts > case ${index}`, status: 'failed', note: '' }));
  const unit = { suite: 'unit', platform: 'win32', shard: { current: 1, total: 6 }, status: 'failed', errors: [], failures };
  const all = texts(failureCard({ run, jobs: [job(UNIT, 'failure', [], ['windows-latest']), notifyJob], results: [unit] }));
  const list = all[all.indexOf('**没通过的用例（16 条）**') + 1].split('\n');
  assert.equal(list.length, 17);
  assert.equal(list.at(-1), '……另有 1 条没列出，完整的结果在各片作业的日志里');
});

function caseEntry(title, status, projectName = 'web') {
  return { projectName, file: 'scenarios/conversation/example.spec.ts', title, repeat: 0, status, duration: 1000 };
}

function trackedResults(platform, cases, extra = {}) {
  const failures = cases
    .filter(entry => entry.status === 'failed' || entry.status === 'timedOut')
    .map(entry => ({ project: 'Web', projectName: entry.projectName, file: entry.file, title: entry.title, status: entry.status, note: 'expect(received).toBe(expected)' }));
  return { schema: 2, platform, shard: null, repeatEach: 1, status: failures.length === 0 ? 'passed' : 'failed', errors: [], failures, cases, ...extra };
}

function record(id, day, results, jobs = [{ name: 'Web (optional, 1/4)', conclusion: 'success' }]) {
  return { schema: 1, run: { id, attempt: 1, sha: `sha${id}`, event: 'schedule', createdAt: `2026-11-2${day}T20:07:00Z`, url: `https://github.com/example/repo/actions/runs/${id}` }, jobs, results };
}

await test('marks each failed case as new, red several nights in a row or flaky, against the records of earlier nights', () => {
  const tonight = trackedResults('linux', [caseEntry('fresh', 'failed'), caseEntry('stuck', 'failed'), caseEntry('wobbly', 'timedOut'), caseEntry('fine', 'passed')]);
  const history = [
    record(41, 5, [trackedResults('linux', [caseEntry('fresh', 'passed'), caseEntry('stuck', 'failed'), caseEntry('wobbly', 'passed')])]),
    record(40, 4, [trackedResults('linux', [caseEntry('fresh', 'passed'), caseEntry('stuck', 'failed'), caseEntry('wobbly', 'failed')])]),
    record(39, 3, [trackedResults('linux', [caseEntry('fresh', 'passed'), caseEntry('stuck', 'passed'), caseEntry('wobbly', 'passed')])]),
  ];
  const card = failureCard({ run, jobs: [job('Web (optional, 1/4)', 'failure')], results: [tonight], history });
  const listed = texts(card).find(text => text.includes('fresh'));
  assert.ok(listed, JSON.stringify(texts(card)));
  const lines = listed.split('\n');
  assert.equal(lines[0], '跨夜比较（对照前 3 晚的记录）：新出现 1 条，连红 1 条，偶发 1 条');
  assert.deepEqual(lines.slice(1), [
    'Linux · Web',
    '· [近 4 晚里新出现][没有复跑] fresh：expect(received).toBe(expected)',
    '· [连红 3 晚][没有复跑] stuck：expect(received).toBe(expected)',
    '· [偶发：近 4 晚红 2 晚][没有复跑] wobbly（超时）：expect(received).toBe(expected)',
  ]);
});

function lostNight(id, day) {
  return unknownNight({ id, attempt: 1, sha: `sha${id}`, event: 'schedule', createdAt: `2026-11-2${day}T20:07:00Z`, url: `https://github.com/example/repo/actions/runs/${id}` });
}

await test('says when the night before could not be read, and does not count a red streak across it', () => {
  const tonight = trackedResults('linux', [caseEntry('stuck', 'failed'), caseEntry('again', 'failed')]);
  const history = [
    lostNight(41, 5),
    record(40, 4, [trackedResults('linux', [caseEntry('stuck', 'failed'), caseEntry('again', 'passed')])]),
    record(39, 3, [trackedResults('linux', [caseEntry('stuck', 'failed'), caseEntry('again', 'passed')])]),
  ];
  const card = failureCard({ run, jobs: [job('Web (optional, 1/4)', 'failure')], results: [tonight], history });
  const listed = texts(card).find(text => text.includes('stuck'));
  assert.deepEqual(listed.split('\n'), [
    '跨夜比较（对照前 2 晚的记录，另有 1 晚没读到）：中间缺记录 2 条',
    'Linux · Web',
    '· [中间缺记录；再往前它跑过的 2 晚里红过 2 晚][没有复跑] stuck：expect(received).toBe(expected)',
    '· [中间缺记录；再往前它跑过的 2 晚里红过 0 晚][没有复跑] again：expect(received).toBe(expected)',
  ]);
});

await test('leaves the failed cases unmarked when there are no records of earlier nights, or none of them could be read', () => {
  const tonight = trackedResults('linux', [caseEntry('fresh', 'failed')]);
  for (const history of [[], [lostNight(41, 5), lostNight(40, 4)]]) {
    const card = failureCard({ run, jobs: [job('Web (optional, 1/4)', 'failure')], results: [tonight], history });
    const listed = texts(card).find(text => text.includes('fresh'));
    assert.deepEqual(listed.split('\n'), ['Linux · Web', '· [没有复跑] fresh：expect(received).toBe(expected)']);
  }
});

await test('lists the cases the repeat jobs found in a part of their own, with how many repeats failed and no candidate commits', () => {
  const repeated = trackedResults('linux', [caseEntry('racy', 'failed')], {
    repeatEach: 3,
    failures: [{ project: 'Web', projectName: 'web', file: 'scenarios/conversation/example.spec.ts', title: 'racy', status: 'failed', note: 'boom', repeats: { failed: 1, passed: 2, total: 3 } }],
  });
  const jobs = [job('Repeat cases three times (optional, web)', 'failure'), job('Web (optional, 1/4)', 'success')];
  const candidates = { groups: [{ jobs: ['Repeat cases three times (optional, web)'], base: undefined }] };
  const card = failureCard({ run, jobs, results: [repeated], candidates });
  const all = texts(card);
  const part = all.findIndex(text => text.startsWith('**【每条用例重复跑三遍'));
  assert.ok(part > 0, JSON.stringify(all));
  assert.equal(all[part - 1], 'hr');
  assert.ok(all.some(text => text === '**【E2E】**1 个作业全部通过'), JSON.stringify(all));
  const listed = all.find(text => text.includes('racy'));
  assert.deepEqual(listed.split('\n'), ['同一提交上复跑的结果（只用来判断能不能稳定复现，作业照样算失败）：时有时无 1 条', 'Linux · Web，每条 3 遍', '· [重复 3 遍红 1 遍] racy：boom']);
  assert.ok(!all.some(text => text === '**上次通过以来的提交**'), JSON.stringify(all));
});

await test('writes tonight\'s record and scorecard before deciding whether to post, and still posts when the earlier records cannot be read', async () => {
  const resultsDir = mkdtempSync(join(tmpdir(), 'e2e-nightly-notify-'));
  try {
    mkdirSync(join(resultsDir, 'e2e-results-web-1'));
    writeFileSync(join(resultsDir, 'e2e-results-web-1', 'e2e-results.json'), JSON.stringify(trackedResults('linux', [caseEntry('fresh', 'failed')])));
    const written = [];
    const posted = [];
    const summaries = [];
    const red = { ...noHistory, run: async () => run, jobs: async () => [job('Web (optional, 1/4)', 'failure'), notifyJob] };
    const outcome = await notify({
      runId: '42',
      resultsDir,
      github: red,
      post: async card => posted.push(card),
      appendSummary: text => summaries.push(text),
      loadHistory: async () => {
        throw new Error('gh: HTTP 403');
      },
      write: report => written.push(report),
    });
    assert.equal(outcome, 'posted');
    assert.equal(written.length, 1);
    assert.deepEqual(written[0].record.jobs, [{ name: 'Web (optional, 1/4)', conclusion: 'failure' }]);
    assert.deepEqual(written[0].scorecard.problems, ['没能读到前几晚的记录：gh: HTTP 403']);
    assert.match(written[0].scorecard.headline, /^记分卡：/);
    assertBriefCard(posted[0]);
    assert.ok(!JSON.stringify(posted[0]).includes('fresh'));
    assert.ok(summaries[0].includes('fresh'));

    const quiet = [];
    const passing = await notify({ runId: '42', resultsDir: join(resultsDir, 'missing'), github: { ...noHistory, run: async () => run, jobs: async () => greenJobs }, post: async card => quiet.push(card), appendSummary: text => summaries.push(text), write: report => written.push(report) });
    assert.equal(passing, 'passed');
    assert.deepEqual(quiet, []);
    assert.equal(summaries.length, 1);
    assert.equal(written.length, 2);
    assert.equal(written[1].scorecard.metrics.find(item => item.name === 'nightly.green').value, 1);
  } finally {
    rmSync(resultsDir, { recursive: true, force: true });
  }
});

await test('lists the performance job and the limits it crossed in a part of their own, with the commits since it last passed', () => {
  const perf = {
    schema: 2,
    suite: 'perf',
    platform: 'linux',
    shard: null,
    status: 'failed',
    errors: [],
    failures: [{ project: 'scenarios-perf', file: 'startup.perf.ts', title: 'startup.perf.ts > startup against the last release > starts web', status: 'failed', note: 'AssertionError: web took 1.4 times as long as 2.9.1' }],
    files: [{ project: 'scenarios-perf', file: 'startup.perf.ts', passed: 3, failed: 1, skipped: 0 }],
  };
  const jobs = [job('Web (optional, 1/4)', 'success'), job('Performance (optional)', 'failure', [['Compare startup with the release and measure a long session', 'failure']]), notifyJob];
  const candidates = { groups: [{ jobs: ['Performance (optional)'], base: undefined }] };
  const all = texts(failureCard({ run, jobs, results: [perf], candidates }));
  assert.deepEqual(all.slice(2, 11), [
    '**【E2E】**1 个作业全部通过',
    'hr',
    '**【性能（和上一个发布版比、长会话）】**',
    '**没通过的作业（1 个）**',
    '· Performance (optional)：失败，在「Compare startup with the release and measure a long session」这一步',
    '**没通过的用例（1 条）**',
    ['Linux · scenarios-perf', '· [没有复跑] startup.perf.ts > startup against the last release > starts web：AssertionError: web took 1.4 times as long as 2.9.1'].join('\n'),
    '**上次通过以来的提交**',
    'Performance (optional)：最近 14 次每晚运行和 10 次全绿的合并后运行里都没有通过的记录，列不出候选提交',
  ]);
});

await test('daytime failure card lists only failed Linux jobs and cases, names the commit, and skips green runs', () => {
  const jobs = [
    job('Decide whether E2E runs', 'success'),
    job('Build (optional)', 'success'),
    job('TUI (optional)', 'failure', [['Run the TUI projects', 'failure']]),
    job('ACP (optional)', 'timed_out'),
    job('Desktop (optional, 1/2)', 'success'),
    job('Web (optional, 1/2)', 'cancelled'),
    job('Windows tui (optional)', 'skipped'),
    job('macOS desktop (optional, 1/3)', 'failure'),
    job('Windows unit tests / shard 1/6', 'skipped'),
    job('Engine random sequences', 'skipped'),
    job('Performance (optional)', 'skipped'),
    job('Repeat cases three times (optional, web)', 'skipped'),
    job('Release artifacts (Linux) / checks', 'skipped'),
    notifyJob,
  ];
  const rs = [
    results('linux', null, [failure('tui', 'stops a command', 'timedOut', 'timeout after 30s'), failure('web', 'opens a file')]),
    results('win32', null, [failure('tui', 'windows only failure')]),
  ];
  const card = daytimeFailureCard({ run, jobs, results: rs });
  assert.equal(card.header.template, 'red');
  assert.match(card.header.title.content, /^白天定时 E2E 没通过 · /);
  const body = JSON.stringify(card);
  assert.match(body, /main@d5263af02 · 白天定时 E2E/);
  assert.match(body, /TUI \(optional\)/);
  assert.match(body, /ACP \(optional\)/);
  assert.match(body, /stops a command/);
  assert.match(body, /opens a file/);
  assert.ok(body.includes(run.html_url));
  for (const noise of ['Windows', 'macOS', 'Engine random', 'Performance', 'Repeat cases', 'Release artifacts', 'windows only failure', '记分卡', '每晚', '上次通过以来']) {
    assert.ok(!body.includes(noise), `unexpected ${noise} in daytime card`);
  }

  const greenJobsOnly = [
    job('Build (optional)', 'success'),
    job('TUI (optional)', 'success'),
    job('Web (optional, 1/2)', 'success'),
    job('Windows tui (optional)', 'skipped'),
    job('macOS tui (optional)', 'skipped'),
    job('Engine random sequences', 'skipped'),
    notifyJob,
  ];
  assert.equal(daytimeFailureCard({ run, jobs: greenJobsOnly, results: [results('linux', null, [])] }), undefined);
});

await test('notifyDaytime posts to Feishu only when a Linux job or case failed and never touches the nightly scorecard writer', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-daytime-notify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reportDir = join(dir, 'e2e-results-tui');
  mkdirSync(reportDir);
  writeFileSync(join(reportDir, 'e2e-results.json'), JSON.stringify({ ...results('linux', null, []), cases: [], shard: null }));
  const writeJobSet = conclusions => [
    { name: 'Build (optional)', status: 'completed', conclusion: conclusions.build ?? 'success', steps: [] },
    { name: 'TUI (optional)', status: 'completed', conclusion: conclusions.tui ?? 'success', steps: [{ name: 'Run the TUI projects', conclusion: conclusions.tui === 'failure' ? 'failure' : 'success' }] },
    { name: 'Windows tui (optional)', status: 'completed', conclusion: 'skipped', steps: [] },
    { name: 'macOS tui (optional)', status: 'completed', conclusion: 'skipped', steps: [] },
    notifyJob,
  ];
  let jobSet = writeJobSet({});
  const posted = [];
  const summaries = [];
  const post = async card => posted.push(card);
  const appendSummary = text => summaries.push(text);
  const github = { run: async () => run, jobs: async () => jobSet };
  assert.equal(await notifyDaytime({ runId: '42', resultsDir: dir, github, post, appendSummary }), 'passed');
  assert.equal(posted.length, 0);
  assert.equal(summaries.length, 0);

  writeFileSync(join(reportDir, 'e2e-results.json'), JSON.stringify({ ...results('linux', null, [failure('tui', 'replies once')]), shard: null }));
  assert.equal(await notifyDaytime({ runId: '42', resultsDir: dir, github, post, appendSummary }), 'posted');
  assertBriefCard(posted[0]);
  assert.match(JSON.stringify(posted[0]), /main@d5263af02 · 白天定时 E2E/);
  assert.doesNotMatch(JSON.stringify(posted[0]), /replies once/);
  assert.match(summaries[0], /## 白天定时 E2E 失败详情/);
  assert.match(summaries[0], /replies once/);

  jobSet = writeJobSet({ tui: 'failure' });
  assert.equal(await notifyDaytime({ runId: '42', resultsDir: dir, github, post, appendSummary }), 'posted');
  assert.equal(posted.length, 2);
  assert.equal(summaries.length, 2);

  const emptyDir = join(dir, 'empty');
  jobSet = writeJobSet({ build: 'failure', tui: 'skipped' });
  assert.equal(await notifyDaytime({ runId: '42', resultsDir: emptyDir, resultsDownloadFailed: true, github, post, appendSummary }), 'posted');
  assertBriefCard(posted.at(-1));
  assert.doesNotMatch(JSON.stringify(posted.at(-1)), /Build \(optional\)/);
  assert.match(summaries.at(-1), /Build \(optional\)/);
  assert.match(summaries.at(-1), /部分结果文件没读到/);
});

await test('nightly failure candidates read the 04:07 nightly runs only and never use a daytime run as the last passing night', async () => {
  const dayRun = { id: 99, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'schedule', head_sha: 'daysha99999999999999999999999999999999999', html_url: 'https://github.com/example/repo/actions/runs/99', created_at: '2026-11-26T10:35:30Z' };
  const night1 = { ...dayRun, id: 41, html_url: 'https://github.com/example/repo/actions/runs/41', created_at: '2026-11-25T20:07:30Z', head_sha: 'n1'.padEnd(40, 'a') };
  const night2 = { ...dayRun, id: 39, html_url: 'https://github.com/example/repo/actions/runs/39', created_at: '2026-11-24T20:07:30Z', head_sha: 'n2'.padEnd(40, 'b') };
  const jobsCalled = [];
  const get = async path => {
    if (path.includes('event=schedule')) return { workflow_runs: [dayRun, night1, night2] };
    if (path.includes('event=push')) return { workflow_runs: [] };
    throw new Error(`unexpected path ${path}`);
  };
  const github = {
    run: async () => ({ ...run, run_attempt: 1 }),
    jobs: async (runId) => {
      jobsCalled.push(String(runId));
      if (Number(runId) === 42) return [job('TUI (optional)', 'failure'), notifyJob];
      if (Number(runId) === 41) return [job('TUI (optional)', 'failure')];
      if (Number(runId) === 39) return [job('TUI (optional)', 'success')];
      return [job('TUI (optional)', 'success')];
    },
    recentRuns: options => recentRuns({ get, repo: 'example/repo', ...options }),
    commitsBetween: async (base, head) => ({ status: 'ahead', total: 2, commits: [{ sha: head, subject: 'fix: change (#99)', author: { login: 'octocat' } }] }),
  };
  const posted = [];
  const summaries = [];
  await notify({ runId: '42', resultsDir: join(tmpdir(), 'e2e-nightly-missing-daytime-check'), github, post: async card => posted.push(card), appendSummary: text => summaries.push(text) });
  assert.ok(!jobsCalled.includes('99'), 'daytime run must not be inspected as a nightly candidate');
  assert.ok(jobsCalled.includes('41') && jobsCalled.includes('39'));
  assertBriefCard(posted[0]);
  assert.match(summaries[0], /runs\/39/);
  assert.ok(!summaries[0].includes('runs/99'));
});

await test('the CLI --daytime mode prints or sends only the daytime card and never writes nightly record or scorecard files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-daytime-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = join(dir, 'fetch-stub.mjs');
  writeFileSync(stub, [
    'globalThis.fetch = async url => {',
    '  const u = String(url);',
    '  const body = u.endsWith("/actions/runs/42") ? JSON.parse(process.env.RUN_JSON) : { jobs: JSON.parse(process.env.JOBS_JSON) };',
    '  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };',
    '};',
    '',
  ].join('\n'));
  const recordOut = join(dir, 'nightly-record.json');
  const scorecardOut = join(dir, 'nightly-scorecard.json');
  const summaryOut = join(dir, 'step-summary.md');
  const script = new URL('./e2e-nightly-notify.mjs', import.meta.url).pathname;
  const runCli = jobsList => spawnSync(process.execPath, ['--import', stub, script, '--daytime', '--dry-run', '--results-dir', join(dir, 'results'), '--run-id', '42', '--record-out', recordOut, '--scorecard-out', scorecardOut], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'example/repo', GH_TOKEN: 'test-token', GITHUB_STEP_SUMMARY: summaryOut, RUN_JSON: JSON.stringify({ ...run, run_attempt: 1 }), JOBS_JSON: JSON.stringify(jobsList) },
    encoding: 'utf8',
  });

  const red = runCli([job('Build (optional)', 'success'), job('Web (optional, 1/2)', 'failure'), job('Windows web (optional, 1/4)', 'skipped'), notifyJob]);
  assert.equal(red.status, 0, red.stderr);
  assert.match(red.stdout, /白天定时 E2E 没通过/);
  assert.match(red.stdout, /查看运行详情/);
  assert.doesNotMatch(red.stdout, /Web \(optional, 1\/2\)/);
  const summaryText = readFileSync(summaryOut, 'utf8');
  assert.match(summaryText, /## 白天定时 E2E 失败详情/);
  assert.match(summaryText, /Web \(optional, 1\/2\)/);
  assert.equal(existsSync(recordOut), false);
  assert.equal(existsSync(scorecardOut), false);

  const green = runCli([job('Build (optional)', 'success'), job('Web (optional, 1/2)', 'success'), job('Windows web (optional, 1/4)', 'skipped'), notifyJob]);
  assert.equal(green.status, 0, green.stderr);
  assert.match(green.stdout, /nothing was sent to Feishu/);
  assert.doesNotMatch(green.stdout, /白天定时 E2E 没通过/);
  assert.equal(readFileSync(summaryOut, 'utf8'), summaryText);

  const refused = spawnSync(process.execPath, [script, '--daytime', '--results-dir', join(dir, 'results'), '--run-id', '42'], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'example/repo', GH_TOKEN: 'test-token', FEISHU_E2E_SECRET: 's' },
    encoding: 'utf8',
  });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /FEISHU_E2E_WEBHOOK/);
});

await test('briefFailureCard stays tiny under heavy failures with one run link button and optional triage, and skips green runs', () => {
  const jobs = [
    ...Array.from({ length: 5 }, (_, index) => job(`Web (optional, ${index + 1}/5)`, 'failure', [['Run the scenarios', 'failure']])),
    job(UNIT, 'failure', [['Run tests', 'failure']], ['windows-latest']),
    job('Windows desktop (optional, 1/2)', 'timed_out', [], ['windows-latest']),
    notifyJob,
  ];
  const many = Array.from({ length: 150 }, (_, index) => failure('Web', `unique failing case title ${index}`, 'failed', 'long stack trace '.repeat(40)));
  const rs = [results('linux', { current: 1, total: 5 }, many, ['suite level error']), results('win32', null, [], ['windows error'])];
  for (const rehearsal of [false, true]) {
    const card = briefFailureCard({ run, jobs, results: rs, triage: 'triage-bot', rehearsal });
    const json = JSON.stringify(card);
    assert.ok(json.length < 1500, `expected < 1500 chars, got ${json.length}`);
    assertBriefCard(card);
    assert.equal(card.elements.length, 3);
    assert.equal(card.elements[0].text.tag, 'plain_text');
    assert.deepEqual(card.header, failureCard({ run, jobs, results: rs, rehearsal }).header);
    assert.equal(card.header.template, 'red');
    assert.equal(card.header.title.content, `${rehearsal ? '【测试】' : ''}每晚测试没通过 · 2026-11-27`);
    assert.deepEqual(texts(card).slice(0, 2), [
      'main@d5263af02 · 定时运行\n没通过作业 7 个，失败用例/错误 152 条',
      run.html_url,
    ]);
    assert.deepEqual(card.elements.at(-1), triageRequest('triage-bot', run.html_url));
    assert.ok(!json.includes('unique failing case title'));
    assert.ok(!json.includes('Web (optional'));
    assert.ok(!json.includes('Windows desktop'));
    assert.ok(!json.includes('long stack trace'));
  }
  const noTriage = briefFailureCard({ run, jobs, results: rs });
  assert.equal(noTriage.elements.length, 2);
  assert.equal(noTriage.elements.at(-1).tag, 'action');
  assert.equal(JSON.stringify(noTriage).split(run.html_url).length - 1, 1);

  const onlyUnreadable = briefFailureCard({ run, jobs: greenJobs, results: [{ unreadable: 'broken.json: bad json' }] });
  assert.match(texts(onlyUnreadable)[0], /部分结果文件未读全/);
  assert.equal(briefFailureCard({ run, jobs: greenJobs, results: [results('linux', null, [])] }), undefined);
});

await test('briefDaytimeFailureCard counts only failed daytime jobs and Linux cases and errors, and skips green or non-Linux-only failures', () => {
  const jobs = [
    job('Build (optional)', 'failure', [['Build', 'failure']]),
    job('TUI (optional)', 'timed_out'),
    job('Web (optional, 1/2)', 'cancelled'),
    job('Windows tui (optional)', 'failure', [], ['windows-latest']),
    job('macOS desktop (optional, 1/3)', 'failure', [], ['macos-15']),
    job('Linux unit tests on the latest LTS Node / shard 1/6', 'failure'),
    job('Performance (optional)', 'failure'),
    job('Engine random sequences', 'failure'),
    notifyJob,
  ];
  const rs = [
    results('linux', null, [failure('tui', 'linux case one'), failure('tui', 'linux case two')], ['linux suite error']),
    results('win32', null, [failure('tui', 'windows only case')]),
    results('darwin', null, [failure('desktop', 'mac only case')]),
  ];
  const card = briefDaytimeFailureCard({ run, jobs, results: rs, resultsDownloadFailed: true });
  assertBriefCard(card);
  assert.equal(card.elements.length, 2);
  assert.equal(card.header.title.content, '白天定时 E2E 没通过 · 2026-11-27');
  assert.deepEqual(texts(card), [
    'main@d5263af02 · 白天定时 E2E\n没通过作业 3 个，失败用例/错误 3 条\n部分结果文件未读全',
    run.html_url,
  ]);
  const json = JSON.stringify(card);
  for (const noise of ['Windows', 'macOS', 'unit', 'Performance', 'Engine random', 'linux case one', 'linux suite error']) {
    assert.ok(!json.includes(noise), `unexpected ${noise} in brief daytime card`);
  }
  assert.equal(briefDaytimeFailureCard({
    run,
    jobs: [job('Windows tui (optional)', 'failure'), job('macOS desktop (optional, 1/3)', 'failure'), job('TUI (optional)', 'success'), notifyJob],
    results: [results('win32', null, [failure('tui', 'windows only case')]), results('darwin', null, [failure('tui', 'mac only case')])],
  }), undefined);
  assert.equal(briefDaytimeFailureCard({ run, jobs: [job('Build (optional)', 'success'), job('TUI (optional)', 'success')], results: [results('linux', null, [])] }), undefined);
});

await test('notify awaits the full Markdown summary before posting a brief run-link card', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-brief-notify-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'e2e-results-web-1'));
  writeFileSync(join(dir, 'e2e-results-web-1', 'e2e-results.json'), JSON.stringify(trackedResults('linux', [caseEntry('nightly case that broke', 'failed')])));
  mkdirSync(join(dir, 'e2e-results-bad'));
  writeFileSync(join(dir, 'e2e-results-bad', 'e2e-results.json'), '{broken json');
  const base = baseRun(41, 'schedule', '2026-11-25T20:07:00Z');
  const events = [];
  const summaries = [];
  const posted = [];
  const github = history({
    asked: [],
    runs: { push: [], schedule: [base] },
    jobsOf: {
      42: [job('Web (optional, 1/4)', 'failure', [['Run scenarios', 'failure']]), notifyJob],
      41: [job('Web (optional, 1/4)', 'success')],
    },
  });
  assert.equal(await notify({
    runId: '42', resultsDir: dir, triage: 'triage-bot', github,
    post: async card => { events.push('post'); posted.push(card); },
    appendSummary: async text => { events.push('summary'); summaries.push(text); },
  }), 'posted');
  assert.deepEqual(events, ['summary', 'post']);
  assertBriefCard(posted[0]);
  assert.deepEqual(posted[0].elements.at(-1), triageRequest('triage-bot', run.html_url));
  const markdown = summaries[0];
  assert.match(markdown, /^## 每晚测试失败详情$/m);
  assert.ok(markdown.includes('nightly case that broke'));
  assert.ok(markdown.includes('· Web (optional, 1/4)：失败，在「Run scenarios」这一步'));
  assert.ok(markdown.includes('#5641 fix: change number 41'));
  assert.ok(markdown.includes('结果文件没读全'));
  assert.ok(markdown.includes(`[查看这次运行](${run.html_url})`));
  assert.ok(markdown.includes('各作业的报告和失败附件在运行页的 Artifacts 里'));
  assert.ok(!markdown.includes('看到这条消息后'));
  assert.ok(!markdown.includes('@triage-bot'));
});
