import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { readCaseCatalog } from '../e2e-catalog.mjs';
import { readResults } from '../e2e-nightly-notify.mjs';
import { checkExecution, executionMarkdown } from './integrity.mjs';

const unavailable = '### PR E2E · 证据不足\n\n无法核实本次运行的目录或分片计划。应跑和实跑数量未知。\n';

export function prSummary({ run, catalog: listed, results, downloaded, upstreamFailed, windowsSkipped }) {
  const catalog = windowsSkipped && listed ? { ...listed, reports: listed.reports?.filter(report => report.platform !== 'win32') } : listed;
  if (!catalog || catalog.runId !== String(run.id) || catalog.commit !== run.sha || !catalog.cases.length) return unavailable;
  const reports = results.filter(result => !result.unreadable);
  const audit = checkExecution({ run, results: reports }, catalog);
  if (audit.missing === undefined) return unavailable;
  const planned = catalog.reports.map(r => r.source);
  const absent = planned.filter(source => !reports.some(report => report.source === source));
  const unreadable = results.length - reports.length;
  if (!downloaded || unreadable) audit.complete = false;

  const totals = Object.values(audit.groups);
  const sum = key => totals.reduce((count, group) => count + group[key], 0);
  const verdict = !audit.complete ? '证据不足' : sum('failed') ? '有失败' : upstreamFailed ? '用例通过，作业未成功' : '适用用例全部通过';
  const lines = [
    `### PR E2E · ${verdict}`, '',
    `第 ${run.attempt} 次尝试，适用 ${sum('expected')} 项，已核实结束 ${sum('ran')} 项，其中失败 ${sum('failed')} 项。意外跳过 ${audit.skipped} 项，缺少终态 ${audit.missing} 项。另有 ${audit.excluded} 条适用范围外的跳过记录。`,
    `计划 ${planned.length} 片，缺报 ${absent.length} 片，无法读取 ${unreadable} 份。`,
  ];
  if (catalog.chosen) lines.push(`本次只跑选中的 ${catalog.chosen.length} 个用例文件，其余由主线和夜跑覆盖。要在这个 PR 上跑全部，加 \`e2e\` 标签。`);
  if (upstreamFailed) lines.push('构建或分片作业有失败或取消，请检查对应作业及归档步骤。');
  if (windowsSkipped) lines.push('Linux 或构建没有全部通过，Windows 没有启动，不计入上面的数量。修好后推送，或重跑失败的作业，Linux 通过后会接着跑 Windows。');
  if (run.attempt > 1) lines.push('本表只核对本次尝试，不合并其他尝试的报告，也不覆盖先前的失败。');
  if (!downloaded) lines.push('结果下载失败或不完整。');
  if (absent.length) lines.push(`缺少报告 ${absent.filter(name => /^e2e-results-[a-z0-9-]+$/.test(name)).join('、')}`);
  if (audit.problems.length) {
    lines.push(`发现 ${audit.problems.length} 项核对异常，详见本作业日志。`);
    for (const problem of audit.problems.slice(0, 20)) console.log('E2E audit', JSON.stringify(problem));
  }
  return [...lines, '', ...executionMarkdown(audit)].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, E2E_COMMIT, GITHUB_STEP_SUMMARY, RESULTS_DOWNLOAD } = process.env;
  let markdown;
  try {
    markdown = prSummary({
      run: { id: GITHUB_RUN_ID, attempt: Number(GITHUB_RUN_ATTEMPT), sha: E2E_COMMIT },
      catalog: readCaseCatalog(process.argv[2]), results: readResults(process.argv[3]),
      downloaded: RESULTS_DOWNLOAD === 'success', upstreamFailed: process.env.UPSTREAM_FAILED === 'true',
      windowsSkipped: process.env.WINDOWS_RESULT === 'skipped',
    });
  } catch {
    markdown = unavailable;
  }
  appendFileSync(GITHUB_STEP_SUMMARY, markdown);
}
