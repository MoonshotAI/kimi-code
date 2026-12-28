import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { readCaseCatalog } from '../e2e-catalog.mjs';
import { githubClient } from '../e2e-nightly-notify.mjs';
import { ranSelfTests } from '../main-history.mjs';

const windowSize = 20;
const parallelRequests = 3;

function interruption(steps) {
  const step = steps?.find(item => ['cancelled', 'timed_out'].includes(item.conclusion));
  if (!step) return 'unknown';
  if (step.name?.startsWith('Run actions/upload-artifact@')) return 'upload';
  if (/^Run the (scenarios|TUI projects)\b/.test(step.name)) return 'suite';
  return 'other';
}

function sample(run, name) {
  const ref = { run: run.id };
  if (!Array.isArray(run.jobs)) return { ...ref, missing: 'jobs_unavailable' };
  const matches = run.jobs.filter(job => job.name === name);
  if (!matches.length) return { ...ref, missing: 'job_not_found' };
  if (matches.length !== 1) return { ...ref, missing: 'duplicate_job' };
  const [job] = matches;
  if (!Number.isSafeInteger(job.id) || !run.sha || job.run_id !== run.id || job.run_attempt !== 1 ||
      job.head_sha !== run.sha) return { ...ref, missing: 'wrong_identity' };
  const result = { ...ref, id: job.id, conclusion: job.conclusion };
  if (job.status !== 'completed') return { ...result, missing: 'unfinished' };
  const seconds = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
  if (Number.isFinite(seconds) && seconds >= 0) result.seconds = seconds;
  if (['cancelled', 'timed_out'].includes(job.conclusion)) result.interruption = interruption(job.steps);
  else if (job.conclusion === 'success' && !result.seconds) result.missing = 'invalid_duration';
  else if (!['success', 'failure'].includes(job.conclusion)) result.missing = 'no_result';
  return result;
}

export function budgetRows(reports, runs) {
  const rows = [];
  const linux = reports.filter(report => report.platform === 'linux' && report.push);
  for (const report of linux) {
    const { name, minutes } = report.push ?? {};
    if (!name || name.includes('${{') || linux.filter(item => item.push?.name === name).length !== 1) {
      rows.push({ unavailable: report.source, reason: 'unresolved_name' });
      continue;
    }
    const samples = runs.map(run => sample(run, name));
    const known = samples.filter(job => !job.missing);
    const successes = known.filter(job => job.conclusion === 'success').toSorted((a, b) => a.seconds - b.seconds);
    const interrupted = known.filter(job => job.interruption);
    const limit = Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
    const close = limit === null ? null : successes.filter(job => job.seconds >= limit * 60 * 0.9).length;
    rows.push({
      name, minutes: limit, passed: successes.length, failed: known.filter(job => job.conclusion === 'failure').length,
      missing: samples.length - known.length, interrupted: interrupted.length, close, samples,
      p90: successes[Math.ceil(successes.length * 0.9) - 1]?.seconds, slowest: successes.at(-1), latestInterruption: interrupted[0],
    });
  }
  if (!rows.length) throw new Error('No Linux reports');
  return rows;
}

export function rowsByScope({ reports, scenarioPush = [] }, runs) {
  const partial = runs.filter(run => Array.isArray(run.jobs) && !ranSelfTests(run.jobs));
  const full = runs.filter(run => !partial.includes(run));
  return [
    ...budgetRows(reports, full).map(row => ({ scope: 'all', ...row })),
    ...(scenarioPush.length ? budgetRows(scenarioPush, partial).map(row => ({ scope: 'scenarios', ...row })) : []),
  ];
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
  return render({ window: runs, rows: budgetRows(reports, runs) }, repoUrl);
}

function render({ status, reason, window, rows }, repoUrl) {
  if (status === 'unavailable') return `### 主线 Linux E2E 耗时\n\n无法核对本次目录、作业时限或主线推送记录（${reason}）。\n`;
  if (!window.length) return '### 主线 Linux E2E 耗时\n\n没有可比较的主线推送。\n';
  const link = (job, text) => `[${text}](${repoUrl}/actions/runs/${job.run}/job/${job.id})`;
  const lines = [
    '### 主线 Linux E2E 耗时', '',
    `main 已改为定时触发 E2E，这里只读本次运行之前留下的最近 ${window.length} 次历史 main 推送首次尝试。按本次配置的普通推送时限对照，包含安装和上传时间。仅供排查，不参与夜跑判定。`,
    'P90 和最长耗时仅统计成功作业。接近时限指成功作业用时达到当前时限的 90%。中断包括取消和超时，不能据此推断原因。缺数据包括未执行、名称变更和无法核对的记录。', '',
    '中断时所在步骤和逐次样本见 e2e-push-budget 的 push-budget.json。', '',
    '全跑含驱动自测。只跑场景的推送把自测留给夜跑，分片也更少，所以分开统计。', '',
    '| 范围 | 作业 | 时限（分） | 成功 | 接近时限 | P90（秒） | 最长（秒） | 失败 | 中断 | 缺数据 |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const row of rows) {
    const scope = row.scope === 'scenarios' ? '只跑场景' : '全跑';
    if (row.unavailable) {
      lines.push(`| ${scope} | ${row.unavailable} | 作业名无法核对 | — | — | — | — | — | — | ${window.length} |`);
      continue;
    }
    const slowest = row.slowest ? link(row.slowest, row.slowest.seconds) : '—';
    const stopped = row.latestInterruption ? link(row.latestInterruption, row.interrupted) : 0;
    lines.push(`| ${scope} | ${row.name} | ${row.minutes ?? '未知'} | ${row.passed} | ${row.close ?? '—'} | ${row.p90 ?? '—'} | ${slowest} | ${row.failed} | ${stopped} | ${row.missing} |`);
  }
  const stages = rows.flatMap(row => row.samples ?? []).filter(job => job.interruption);
  if (stages.length) {
    const count = stage => stages.filter(job => job.interruption === stage).length;
    lines.push('', `中断步骤分布 · 测试 ${count('suite')}，上传 ${count('upload')}，其他 ${count('other')}，无法确定 ${count('unknown')}。`);
  }
  return lines.join('\n') + '\n';
}

export async function collectBudget(github, catalog, context) {
  const base = { schema: 1, ...context, window: [], rows: [] };
  let reason = 'run_unavailable';
  try {
    const run = await github.run(context.runId);
    reason = 'catalog_mismatch';
    if (!catalog || catalog.runId !== context.runId || !run.head_sha || catalog.commit !== run.head_sha
      || String(run.id) !== context.runId || run.head_sha !== context.commit) throw new Error(reason);
    reason = 'history_unavailable';
    const runs = await pushHistory(github, run);
    base.window = runs.map(({ id, sha }) => ({ id, sha, attempt: 1 }));
    reason = 'plan_unavailable';
    const rows = rowsByScope(catalog, runs);
    const gaps = rows.some(row => row.unavailable || row.minutes === null || row.missing);
    return { ...base, rows, status: !runs.length ? 'empty' : gaps ? 'partial' : 'complete' };
  } catch {
    return { ...base, status: 'unavailable', reason };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_API_URL, GH_TOKEN, GITHUB_STEP_SUMMARY } = process.env;
  const signal = AbortSignal.timeout(20000);
  const github = githubClient({
    repo: GITHUB_REPOSITORY, apiUrl: GITHUB_API_URL, token: GH_TOKEN,
    fetchImpl: (url, options) => fetch(url, { ...options, signal }),
  });
  const snapshot = await collectBudget(github, readCaseCatalog(process.argv[2]), {
    runId: GITHUB_RUN_ID, attempt: Number(GITHUB_RUN_ATTEMPT), commit: GITHUB_SHA,
  });
  if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(snapshot) + '\n');
  appendFileSync(GITHUB_STEP_SUMMARY, render(snapshot, `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}`));
}
