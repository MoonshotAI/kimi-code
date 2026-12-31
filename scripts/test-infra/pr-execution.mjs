import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { readCaseCatalog } from '../e2e-catalog.mjs';
import { readResults } from '../e2e-nightly-notify.mjs';
import { matchesRun, RECORD_ARTIFACT, RECORD_FILE, resultPart } from '../nightly-history.mjs';
import { checkExecution, executionMarkdown } from './integrity.mjs';
import { caseKey } from './plan.mjs';

const WEBKIT_REPORT = 'e2e-results-webkit';
const PLATFORM_NAMES = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
const MOST_FAILURES = 40;
const MAIN_RUNS = 3;
const unavailable = '### PR E2E · 证据不足\n\n无法核实本次运行的目录或分片计划。应跑和实跑数量未知。\n';

function failuresOf(results) {
  return results.flatMap(result => result.failures.map(failure => ({ ...failure, platform: result.platform, key: caseKey(result.platform, failure.projectName, failure.file, failure.title) })));
}

function regular(result) {
  return !result.unreadable && resultPart(result) === 'e2e' && Array.isArray(result.cases);
}

function sameCause(left, right) {
  const shape = note => (note ?? '').replaceAll(/session_[\da-f]+|\d+/g, '#');
  return shape(left) !== '' && shape(left) === shape(right);
}

export function mainVerdict(failure, mainRuns) {
  for (const { results, ...main } of mainRuns) {
    const holding = results.filter(regular).filter(result => result.platform === failure.platform
      && result.cases.some(entry => entry.status !== 'skipped' && caseKey(result.platform, entry.projectName, entry.file, entry.title) === failure.key));
    if (holding.length === 0) continue;
    const onMain = failuresOf(holding).find(({ key }) => key === failure.key);
    return { ...main, state: onMain === undefined ? 'passed' : sameCause(onMain.note, failure.note) ? 'same' : 'other' };
  }
  return { state: 'unknown' };
}

const MAIN_WORDS = { other: '也没通过，报错不同', passed: '通过', unknown: 'main 最近没跑过', same: '也没通过，报错一样' };

function beijingTime(timestamp) {
  return new Date(timestamp).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(5, 16);
}

function failureLines(failures, mainRuns) {
  if (failures.length === 0) return [];
  const rows = failures.map(failure => ({ ...failure, main: mainVerdict(failure, mainRuns) }))
    .toSorted((a, b) => Object.keys(MAIN_WORDS).indexOf(a.main.state) - Object.keys(MAIN_WORDS).indexOf(b.main.state));
  const count = state => rows.filter(({ main }) => main.state === state).length;
  const compared = mainRuns.length === 0
    ? '没能读到 main 的结果，没有对照。'
    : `对照 main 最近一次跑到该用例的定时运行，${count('same')} 条在那里也没通过且报错一样，多半不是本 PR 引起的；${count('other')} 条也没通过但报错不同，要自己看。main 在那次之后才坏的，这里看不出来。时间是北京时间。`;
  return [
    '', `#### 没通过的用例（${rows.length} 条）`, '', `${compared}报错见各分片作业的摘要。`, '',
    ...rows.slice(0, MOST_FAILURES).map(({ platform, projectName, title, main }) => {
      const verdict = main.url === undefined ? MAIN_WORDS[main.state] : `[main ${beijingTime(main.createdAt)}](${main.url}) ${MAIN_WORDS[main.state]}`;
      return `- ${PLATFORM_NAMES[platform] ?? platform} ${projectName}${mainRuns.length === 0 ? '' : ` · ${verdict}`} · \`${title.replaceAll('`', "'")}\``;
    }),
    ...(rows.length > MOST_FAILURES ? [`- 另有 ${rows.length - MOST_FAILURES} 条没有列出`] : []),
  ];
}

function gh(args, timeout) {
  return execFileSync('gh', args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'] });
}

function mainRun({ id, html_url: url, created_at: createdAt }, repository) {
  const dir = mkdtempSync(join(tmpdir(), 'main-e2e-'));
  const download = (...which) => gh(['run', 'download', String(id), '--repo', repository, '--dir', dir, ...which], 60_000);
  try {
    download('--name', RECORD_ARTIFACT);
    return { url, createdAt, results: JSON.parse(readFileSync(join(dir, RECORD_FILE), 'utf8')).results };
  } catch {
    try {
      download('--pattern', 'e2e-results-*');
      return { url, createdAt, results: readResults(dir) };
    } catch {
      return { url, createdAt, results: [] };
    }
  }
}

function latestMainRuns(repository) {
  try {
    const { workflow_runs: runs } = JSON.parse(gh(['api', `repos/${repository}/actions/workflows/e2e.yml/runs?event=schedule&branch=main&status=completed&per_page=${MAIN_RUNS}`], 20_000));
    return runs.map(run => mainRun(run, repository)).filter(({ results }) => results.length > 0);
  } catch {
    return [];
  }
}

export function prSummary({ run, catalog: listed, results, downloaded, upstreamFailed, windowsSkipped, mainRuns = () => [] }) {
  const catalog = listed && { ...listed, reports: listed.reports?.filter(({ source, platform }) => source !== WEBKIT_REPORT && !(windowsSkipped && platform === 'win32')) };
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
  if (upstreamFailed) lines.push('构建或分片作业有失败或取消，请检查对应作业及归档步骤。');
  if (windowsSkipped) lines.push('Linux 或构建没有全部通过，Windows 没有启动，不计入上面的数量。修好后推送，或重跑失败的作业，Linux 通过后会接着跑 Windows。');
  if (run.attempt > 1) lines.push('本表只核对本次尝试，不合并其他尝试的报告，也不覆盖先前的失败。');
  if (!downloaded) lines.push('结果下载失败或不完整。');
  if (absent.length) lines.push(`缺少报告 ${absent.filter(name => /^e2e-results-[a-z0-9-]+$/.test(name)).join('、')}`);
  if (audit.problems.length) {
    lines.push(`发现 ${audit.problems.length} 项核对异常，详见本作业日志。`);
    for (const problem of audit.problems.slice(0, 20)) console.log('E2E audit', JSON.stringify(problem));
  }
  const current = reports.filter(result => planned.includes(result.source) && result.commit === run.sha && regular(result) && matchesRun(result, run, true));
  const failures = failuresOf(current);
  return [...lines, ...failureLines(failures, failures.length === 0 ? [] : mainRuns()), '', ...executionMarkdown(audit)].join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, E2E_COMMIT, GITHUB_STEP_SUMMARY, RESULTS_DOWNLOAD } = process.env;
  let markdown;
  try {
    markdown = prSummary({
      run: { id: GITHUB_RUN_ID, attempt: Number(GITHUB_RUN_ATTEMPT), sha: E2E_COMMIT },
      catalog: readCaseCatalog(process.argv[2]), results: readResults(process.argv[3]),
      downloaded: RESULTS_DOWNLOAD === 'success', upstreamFailed: process.env.UPSTREAM_FAILED === 'true',
      windowsSkipped: process.env.WINDOWS_RESULT === 'skipped',
      mainRuns: () => latestMainRuns(GITHUB_REPOSITORY),
    });
  } catch {
    markdown = unavailable;
  }
  console.log(markdown);
  appendFileSync(GITHUB_STEP_SUMMARY, markdown);
}
