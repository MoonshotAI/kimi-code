import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { census, inspectRun, jobName, mainRuns, progressReader, readCatalogs, readProgress } from './actions.mjs';

function interrupted(j) {
  return j.assigned && ['cancelled', 'timed_out'].includes(j.status)
    && /^(?:(?:Windows|macOS) )?(?:TUI|ACP|Web|Desktop)\b/i.test(j.name);
}

function recover(w, readProgressLog, load, issues) {
  const jobs = w.jobs.filter(interrupted);
  if (!jobs.length) return [];
  const catalogs = readCatalogs(w, issues, load);
  return jobs.map(job => {
    try {
      const reports = catalogs.flatMap(c => c.reports.filter(r => jobName(null, r) === job.name));
      const sources = new Set(reports.map(r => r.source));
      if (sources.size !== 1 || jobs.filter(j => j.name === job.name && j.attempt === job.attempt).length !== 1) {
        throw new Error('Ambiguous job');
      }
      const context = { stage: 'push', commit: w.sha, readProgressLog };
      const recordName = reports[0].source.replace(/^e2e-results-/, 'e2e-records-');
      const related = w.artifacts.filter(a => a.name === recordName).map(a => ({ id: a.id, expired: a.expired }));
      return { ...readProgress(w, catalogs, { job, report: reports[0] }, context), related };
    } catch {
      issues.push(w.id + '/' + job.id + ':progress-unavailable');
      return { stage: 'push', run: w.id, checkout: w.sha, job: job.id, attempt: job.attempt, complete: false };
    }
  });
}

export function interruptions(at = new Date(), list = mainRuns, inspect = inspectRun, load, log = progressReader(150_000)) {
  const from = new Date(at.getTime() - 48 * 3600_000).toISOString().slice(0, 19) + 'Z';
  const until = at.toISOString().slice(0, 19) + 'Z';
  const deadline = Date.now() + 180_000;
  const report = { from, until, issues: [], runs: [], shards: [] };
  let runs;
  try {
    runs = list(from, until).flatMap(r => census([r], 'push', r.head_sha))
      .filter(w => w.kind === 'E2E' && w.created >= from && w.created <= until);
  } catch {
    report.issues.push('list-unavailable');
    return report;
  }
  const seen = new Set();
  for (const w of runs) {
    if (seen.has(w.id)) {
      report.issues.push(w.id + ':duplicate-run');
      continue;
    }
    seen.add(w.id);
    const row = { run: w.id, sha: w.sha, status: w.status, attempt: w.attempt, inspected: false };
    report.runs.push(row);
    if (!['cancelled', 'timed_out', 'failure'].includes(w.status) && w.attempt === 1) continue;
    if (Date.now() >= deadline) {
      report.issues.push(w.id + ':budget');
      continue;
    }
    try {
      const detail = inspect(w, { artifactsFor: interrupted });
      report.shards.push(...recover(detail, log, load, report.issues));
      row.inspected = true;
    } catch {
      report.issues.push(w.id + ':jobs-unavailable');
    }
  }
  return report;
}

export function mainSummary({ runs, shards, issues }) {
  const related = shards.filter(r => r.related?.length).length;
  const cases = shards.flatMap(r => r.related?.length ? [] : r.entries ?? []);
  const count = status => cases.filter(r => r.status === status).length;
  const confirmed = count('passed') + count('failed');
  return ['### 主线中断的 E2E 分片', '',
    '近 48 小时创建的主线 E2E 共 ' + runs.length + ' 次，检查取消、超时、失败或重跑的 ' + runs.filter(r => r.inspected).length + ' 次。',
    '已分配后取消或超时的分片 ' + shards.length + ' 个，能解析 ' + shards.filter(r => r.entries).length + ' 个。'
      + '其中 ' + related + ' 个有同名记录工件，待核对尝试和内容，以下排除这些分片。可见通过 '
      + count('passed') + ' 条，失败 ' + count('failed') + ' 条，另有 ' + (cases.length - confirmed) + ' 条未确认。',
    '查询异常 ' + issues.length + ' 项。只保留日志线索，不归入 PR 或正式回执。跨天按作业号去重。详见 main-interruptions.json。', ''].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const report = interruptions();
  writeFileSync(process.argv[2], JSON.stringify(report));
  const summary = mainSummary(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  else console.log(summary);
  if (report.issues.length) process.exitCode = 1;
}
