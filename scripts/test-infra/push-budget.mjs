import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { readCaseCatalog } from '../e2e-catalog.mjs';
import { githubClient } from '../e2e-nightly-notify.mjs';

const windowSize = 20;
const parallelRequests = 3;

function sample(run, name) {
  const matches = run.jobs?.filter(job => job.name === name);
  if (matches?.length !== 1) return;
  const [job] = matches;
  if (!Number.isSafeInteger(job.id) || !run.sha || job.run_id !== run.id || job.run_attempt !== 1 ||
      job.head_sha !== run.sha || job.status !== 'completed') return;
  const seconds = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
  return { conclusion: job.conclusion, seconds, id: job.id, run: run.id };
}

export function budgetRows(reports, runs) {
  const rows = [];
  const linux = reports.filter(report => report.platform === 'linux');
  for (const report of linux) {
    const { name, minutes } = report.push ?? {};
    if (!name || name.includes('${{') || linux.filter(item => item.push?.name === name).length !== 1) {
      rows.push({ unavailable: report.source });
      continue;
    }
    const successes = [];
    const interrupted = [];
    let failed = 0;
    for (const run of runs) {
      const job = sample(run, name);
      if (!job) continue;
      if (job.conclusion === 'success' && job.seconds > 0) successes.push(job);
      if (job.conclusion === 'failure') failed++;
      if (['cancelled', 'timed_out'].includes(job.conclusion)) interrupted.push(job);
    }
    const missing = runs.length - successes.length - interrupted.length - failed;
    successes.sort((a, b) => a.seconds - b.seconds);
    const limit = Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
    const close = limit === null ? null : successes.filter(job => job.seconds >= limit * 60 * 0.9).length;
    rows.push({
      name, minutes: limit, passed: successes.length, failed, missing, interrupted: interrupted.length, close,
      p90: successes[Math.ceil(successes.length * 0.9) - 1]?.seconds, slowest: successes.at(-1), latestInterruption: interrupted[0],
    });
  }
  if (!rows.length) throw new Error('No Linux reports');
  return rows;
}

export async function pushHistory(github, run) {
  const pushes = await github.recentRuns({
    workflow: run.workflow_id, event: 'push', status: 'completed', currentRunId: run.id,
    createdBefore: run.created_at, most: windowSize,
  });
  const runs = [];
  for (let i = 0; i < pushes.length; i += parallelRequests) {
    const batch = pushes.slice(i, i + parallelRequests);
    runs.push(...await Promise.all(batch.map(async push => {
      try {
        return { ...push, jobs: await github.jobs(push.id, 1) };
      } catch {
        return push;
      }
    })));
  }
  return runs;
}

export function summary(reports, runs, repoUrl) {
  if (!runs.length) return '### 主线 Linux E2E 耗时\n\n没有可比较的主线推送。\n';
  const rows = budgetRows(reports, runs);
  const link = (job, text) => `[${text}](${repoUrl}/actions/runs/${job.run}/job/${job.id})`;
  const lines = [
    '### 主线 Linux E2E 耗时', '',
    `选取本次运行之前发起且已结束的最近 ${runs.length} 次 main 推送，仅读首次尝试。按本次配置的普通推送时限对照，包含安装和上传时间。仅供排查，不参与夜跑判定。`,
    'P90 和最长耗时仅统计成功作业。接近时限指成功作业用时达到当前时限的 90%。中断包括取消和超时，不能据此推断原因。缺数据包括未执行、名称变更和无法核对的记录。', '',
    '| 作业 | 时限（分） | 成功 | 接近时限 | P90（秒） | 最长（秒） | 失败 | 中断 | 缺数据 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const row of rows) {
    if (row.unavailable) {
      lines.push(`| ${row.unavailable} | 作业名无法核对 | — | — | — | — | — | — | ${runs.length} |`);
      continue;
    }
    const slowest = row.slowest ? link(row.slowest, row.slowest.seconds) : '—';
    const stopped = row.latestInterruption ? link(row.latestInterruption, row.interrupted) : 0;
    lines.push(`| ${row.name} | ${row.minutes ?? '未知'} | ${row.passed} | ${row.close ?? '—'} | ${row.p90 ?? '—'} | ${slowest} | ${row.failed} | ${stopped} | ${row.missing} |`);
  }
  return lines.join('\n') + '\n';
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { GITHUB_RUN_ID, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_API_URL, GH_TOKEN, GITHUB_STEP_SUMMARY } = process.env;
  const signal = AbortSignal.timeout(20000);
  const github = githubClient({
    repo: GITHUB_REPOSITORY, apiUrl: GITHUB_API_URL, token: GH_TOKEN,
    fetchImpl: (url, options) => fetch(url, { ...options, signal }),
  });
  let markdown;
  try {
    const catalog = readCaseCatalog(process.argv[2]);
    const run = await github.run(GITHUB_RUN_ID);
    if (!catalog || catalog.runId !== GITHUB_RUN_ID || catalog.commit !== run.head_sha) throw new Error('Unmatched catalog');
    markdown = summary(catalog.reports, await pushHistory(github, run), `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}`);
  } catch {
    markdown = '### 主线 Linux E2E 耗时\n\n无法核对本次目录、作业时限或主线推送记录。\n';
  }
  appendFileSync(GITHUB_STEP_SUMMARY, markdown);
}
