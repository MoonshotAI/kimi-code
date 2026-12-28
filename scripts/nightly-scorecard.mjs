import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { directSends, firstSendMarkdown } from './nightly-first-send.mjs';
import { interactionProblems, interactionSummary } from './interaction-evidence.mjs';
import { featureCoverage, featureCoverageMarkdown } from './e2e-feature-coverage.mjs';
import { crossNight, EARLIER_NIGHTS, nightIndex, resultPart } from './nightly-history.mjs';
import { checkExecution, checkRepeats, executionMarkdown } from './test-infra/integrity.mjs';

export const METRICS_SCHEMA = 1;
export const GREEN_RATE_TARGET = 0.8;
export const REPEAT_JOB = 'Repeat cases three times';
export const PERF_JOB = 'Performance';
export const FINDER_JOBS = ['Engine random sequences', REPEAT_JOB, PERF_JOB];

const KINDS = ['count', 'ratio', 'wallclock'];
const METRIC_NAME = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/;
const PLATFORMS = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
const DOCUMENT_PLATFORMS = new Set([...Object.keys(PLATFORMS), 'all']);
const FAILED = new Set(['failed', 'timedOut', 'interrupted']);
const MARK_KINDS = ['new', 'persistent', 'flaky', 'gap', 'unknown', 'untracked'];

function metric(name, value, unit, kind, labels = {}, baseline = null) {
  return { name, value, unit, kind, baseline, labels };
}

function isFinder(name) {
  return FINDER_JOBS.some(prefix => name.startsWith(prefix));
}

export function greenNight(record) {
  if (record.execution?.complete === false || Object.values(record.execution?.groups ?? {}).some(group => group.failed > 0)) return false;
  return record.jobs.every(job => isFinder(job.name) || job.conclusion === 'success' || job.conclusion === 'skipped');
}

function isMetric(entry) {
  return (
    typeof entry?.name === 'string' &&
    METRIC_NAME.test(entry.name) &&
    typeof entry.value === 'number' &&
    Number.isFinite(entry.value) &&
    typeof entry.unit === 'string' &&
    entry.unit !== '' &&
    KINDS.includes(entry.kind) &&
    (entry.baseline === null || (typeof entry.baseline === 'number' && Number.isFinite(entry.baseline))) &&
    typeof entry.labels === 'object' &&
    entry.labels !== null &&
    Object.values(entry.labels).every(value => typeof value === 'string')
  );
}

export function readMetricDocuments(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { documents: [], problems: [] };
    throw error;
  }
  const documents = [];
  const problems = [];
  for (const entry of entries.filter(item => item.isFile() && item.name.endsWith('.json')).toSorted((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name)))) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(dir, path);
    try {
      const document = JSON.parse(readFileSync(path, 'utf8'));
      if (document?.schema !== METRICS_SCHEMA || typeof document.source !== 'string' || typeof document.commit !== 'string' || !DOCUMENT_PLATFORMS.has(document.platform) || !Array.isArray(document.metrics)) throw new Error(`不是 schema ${METRICS_SCHEMA} 的指标文件`);
      const broken = document.metrics.filter(entry => !isMetric(entry));
      if (broken.length > 0) throw new Error(`${broken.length} 条指标的字段不对，例如 ${JSON.stringify(broken[0]).slice(0, 120)}`);
      documents.push(document);
    } catch (error) {
      problems.push(`${name}：${error.message}`);
    }
  }
  return { documents, problems };
}

function caseResults(results, part) {
  return results.filter(result => Array.isArray(result.cases) && (part === undefined || resultPart(result) === part));
}

function caseOutcomes(results) {
  const outcomes = new Map();
  for (const result of results) {
    for (const entry of result.cases) {
      if (entry.status === 'skipped') continue;
      const key = [result.platform, entry.projectName, entry.file, entry.title].join('\u0000');
      const failed = FAILED.has(entry.status);
      outcomes.set(key, { platform: result.platform, failed: (outcomes.get(key)?.failed ?? false) || failed });
    }
  }
  return outcomes;
}

function platformCases(results) {
  const platforms = new Map();
  for (const { platform, failed } of caseOutcomes(results).values()) {
    const counts = platforms.get(platform) ?? { ran: 0, failed: 0 };
    platforms.set(platform, { ran: counts.ran + 1, failed: counts.failed + (failed ? 1 : 0) });
  }
  return [...platforms].toSorted(([left], [right]) => left.localeCompare(right));
}

function unstableCases(nights) {
  const seen = new Map();
  for (const night of nights) {
    if (night.execution?.complete === false) continue;
    for (const [key, { failed }] of caseOutcomes(caseResults(night.results, 'e2e'))) {
      const states = seen.get(key) ?? new Set();
      states.add(failed);
      seen.set(key, states);
    }
  }
  return { ran: seen.size, unstable: [...seen.values()].filter(states => states.size === 2).length };
}

function redStreak(nights) {
  const end = nights.findIndex(night => night.missing === true || greenNight(night));
  return end === -1 ? nights.length : end;
}

export function failureMarks(record, history) {
  const indexes = history.slice(0, EARLIER_NIGHTS).map(nightIndex);
  return record.results.flatMap(result =>
    (result.failures ?? []).map(failure => {
      const mark = crossNight(indexes, result, failure);
      return mark === undefined ? { kind: 'untracked' } : mark;
    }),
  );
}

function caseMetrics(record) {
  return caseResults(record.results).flatMap(result =>
    result.cases.flatMap(entry =>
      (entry.metrics ?? []).map(item => ({
        ...item,
        labels: { ...item.labels, platform: result.platform, project: entry.projectName, file: entry.file, title: entry.title, repeat: String(entry.repeat ?? 0), part: resultPart(result) },
      })),
    ),
  );
}

function unitMetrics(record) {
  const platforms = new Map();
  for (const result of record.results.filter(item => resultPart(item) === 'unit' && Array.isArray(item.files))) {
    const counts = platforms.get(result.platform) ?? { files: 0, tests: 0, failed: 0 };
    for (const file of result.files) {
      counts.files += 1;
      counts.tests += file.passed + file.failed;
      counts.failed += file.failed;
    }
    platforms.set(result.platform, counts);
  }
  return [...platforms].flatMap(([platform, counts]) => [
    metric('unit.files.ran', counts.files, 'files', 'count', { platform }),
    metric('unit.tests.ran', counts.tests, 'tests', 'count', { platform }),
    metric('unit.tests.failed', counts.failed, 'tests', 'count', { platform }),
  ]);
}

function missingServices(record) {
  const owners = new Map();
  const totals = new Map();
  for (const result of record.results) {
    if (resultPart(result) !== 'unit') continue;
    for (const { project, file, missingServices } of result.files ?? []) {
      if (!Array.isArray(missingServices)) continue;
      for (const key of missingServices) {
        if (!owners.has(key)) owners.set(key, new Set());
        owners.get(key).add(`${project}/${file}`.replaceAll(/[`|<>\r\n]/g, ' '));
      }
    }
    for (const [pair, count] of Object.entries(result.missingServices ?? {})) {
      if (!/^[\w.-]+ → [\w.-]+$/.test(pair) || !Number.isSafeInteger(count) || count <= 0) continue;
      totals.set(pair, (totals.get(pair) ?? 0) + count);
    }
  }
  return [...totals].toSorted((a, b) => b[1] - a[1]).map(([pair, count]) => [pair, count, [...(owners.get(pair) ?? [])].toSorted((a, b) => a.localeCompare(b))]);
}

function percent(value) {
  if (value < 1 && (value * 100).toFixed(1) === '100.0') return '<100%';
  return `${(value * 100).toFixed(1).replace(/\.0$/, '')}%`;
}

function controlSummary(documents, commit, failures) {
  const matches = documents.filter(doc => doc.source === 'unit-coverage-control' && doc.commit === commit && doc.platform === 'linux');
  if (matches.length !== 1) return '同机对照缺失或无法核对';
  const values = ['passed', 'failed', 'unknown', 'success'].map(key => {
    const items = matches[0].metrics.filter(item => item.name === `unit.coverage.control_${key}`);
    return items.length === 1 ? items[0].value : undefined;
  });
  const [passed, failed, unknown, success] = values;
  if (!values.every(n => Number.isSafeInteger(n) && n >= 0) || passed + failed + unknown !== failures
    || ![0, 1].includes(success) || (success && failed)) return '同机对照计数不一致';
  const warning = success ? '' : '，对照命令未通过';
  return `同机未插桩对照中 ${passed} 条通过，${failed} 条仍失败，${unknown} 条证据不足${warning}`;
}

function evidenceLines(execution, repeat, interrupted, brokenJobs) {
  if (!execution) return [];
  const { scenario, 'self-test': self, 'driver-test': driver } = execution.groups;
  const status = (failed, ran, expected) => {
    if (failed) return `首跑失败 ${failed} 条`;
    return execution.complete && ran && ran === expected ? `${ran} 条通过` : `已核对 ${ran} 条，证据不足`;
  };
  const lines = [
    `产品场景：${status(scenario.failed, scenario.ran, scenario.expected)}`,
    `驱动检查：${status(self.failed + driver.failed, self.ran + driver.ran, self.expected + driver.expected)}`,
    `执行完整性：常规${execution.complete ? '齐全' : '不完整'}${repeat ? repeat.problems.length ? '、额外重复不完整' : '、额外重复齐全' : ''}`,
  ];
  const finders = brokenJobs.filter(job => isFinder(job.name));
  if (finders.length) lines.push(`探索、重复或性能异常 ${finders.length} 个作业`);
  if (interrupted?.length) lines.push(`中断 ${interrupted.length} 片，${interrupted.filter(s => s.source).length} 片有可核对的进度，未补入通过率`);
  return lines;
}

const PI_TUI_COVERAGE = 'unit.coverage.pi_tui.';

function piTuiSummary(documents, commit) {
  const reports = documents.filter(doc => doc.source === 'unit-coverage' && doc.metrics.some(item => item.name.startsWith(PI_TUI_COVERAGE)));
  if (!reports.length) return undefined;
  const incomplete = 'pi-tui 插桩证据不足';
  if (reports.length !== 1 || reports[0].commit !== commit || reports[0].platform !== 'linux') return incomplete;
  const [complete, commandFailed, ran, failed] = ['complete', 'command_failed', 'ran', 'failed'].map(key => {
    const items = reports[0].metrics.filter(item => item.name === PI_TUI_COVERAGE + key);
    return items.length === 1 ? items[0].value : undefined;
  });
  if (complete !== 1 || !Number.isSafeInteger(ran) || ran <= 0 || !Number.isSafeInteger(failed)
    || failed < 0 || failed > ran || commandFailed !== Number(failed > 0)) {
    return commandFailed === 1 ? 'pi-tui 插桩命令失败，计数证据不足' : incomplete;
  }
  return failed ? `pi-tui 插桩 ${failed} 条失败，未做同机对照` : undefined;
}

function headline({ evidence, nights, green, streak, cases, unstable, problems, execution, coverageFailures, control, piTui, missingHistory }) {
  const parts = [`${execution ? '常规套件' : ''}近 ${nights} 晚全绿 ${green} 晚（目标 ${percent(GREEN_RATE_TARGET)}）`];
  if (streak > 0) parts.push(`已连红 ${streak} 晚`);
  parts.push(...evidence);
  if (execution?.complete === false) parts.push('常规 E2E 结果不完整，暂停计算当晚通过率');
  else if (cases.length > 0) parts.push(`今晚 E2E 用例通过率 ${cases.map(([platform, counts]) => {
    const passed = counts.ran - counts.failed;
    return `${PLATFORMS[platform] ?? platform} ${percent(passed / counts.ran)}${execution ? `（${passed}/${counts.ran}）` : ''}`;
  }).join('、')}`);
  parts.push(`近 ${nights} 晚时红时绿的用例 ${unstable} 条`);
  if (coverageFailures) parts.push(`Vitest 插桩单测 ${coverageFailures} 条失败，${control}`);
  if (piTui) parts.push(piTui);
  if (missingHistory) parts.push(`${missingHistory} 次历史记录缺失`);
  if (problems > 0) parts.push(`有 ${problems} 项数据没读全，见运行页摘要`);
  return `记分卡：${parts.join('；')}`;
}

export function scorecard({ record: original, history, metricDocuments = [], problems: readProblems = [], featureMap, catalog }) {
  const mismatch = featureMap?.commit !== undefined && featureMap.commit !== original.run.sha;
  const map = mismatch ? undefined : featureMap;
  const execution = catalog || featureMap ? checkExecution(original, catalog, map?.scenarios) : original.execution;
  const record = { ...original, execution };
  const nights = [record, ...history.slice(0, EARLIER_NIGHTS)];
  const problems = [...readProblems, ...(execution?.problems ?? []), ...(map?.problems ?? []).map(problem => `功能地图：${problem}`)];
  const codeCoverage = metricDocuments.find(doc =>
    doc.source === 'e2e-code-coverage' && doc.commit === original.run.sha && doc.platform === 'linux');
  const missing = codeCoverage?.metrics.find(item => item.name === 'e2e.code_coverage.jobs_missing')?.value;
  const partial = codeCoverage?.metrics.find(item => item.name === 'e2e.code_coverage.jobs_partial')?.value;
  if (missing > 0) {
    const recovered = partial > 0 ? `，其中 ${partial} 个已恢复部分批次` : '';
    problems.push(`E2E 代码覆盖率不完整，${missing} 个作业缺少完整结果${recovered}。请勿用本次数据比较覆盖率变化。`);
  }
  problems.push(...interactionProblems(record, metricDocuments));
  if (mismatch) problems.push('功能地图与运行的提交不一致，未计算旅程覆盖');
  const runCatalog = catalog?.commit === record.run.sha ? catalog : undefined;
  if (featureMap !== undefined && runCatalog === undefined) problems.push('用例目录缺失、无法读取或不属于这次运行的提交，旅程覆盖待核实');
  const repeatExecution = runCatalog?.repeat ? checkRepeats(record, runCatalog) : undefined;
  if (repeatExecution) problems.push(...repeatExecution.problems);
  if ((catalog?.reports && execution?.complete === false) || repeatExecution?.problems.length) {
    record.results = original.results.filter(result => {
      if (!Array.isArray(result.cases)) return true;
      const part = resultPart(result);
      if (part === 'repeat') return !repeatExecution?.problems.length;
      return part !== 'e2e' || execution?.complete !== false;
    });
  }
  const incomplete = runCatalog?.reports && !execution?.complete;
  const coverage = !map?.journeys ? undefined : featureCoverage({
    map,
    catalog: incomplete ? undefined : runCatalog,
    incompleteRun: incomplete
      ? { catalog: runCatalog, night: { ...original, results: caseResults(original.results, 'e2e') } }
      : undefined,
    nights: nights.map(night => (night.missing === true ? night : { ...night, results: caseResults(night.results, 'e2e') })),
  });
  const unregistered = missingServices(record);
  const known = nights.filter(night => night.missing !== true);
  const green = known.filter(greenNight).length;
  const streak = redStreak(nights);
  const cases = platformCases(caseResults(record.results, 'e2e'));
  const repeats = platformCases(caseResults(record.results, 'repeat'));
  const window = unstableCases(known);
  const marks = failureMarks(record, history);
  const ranJobs = record.jobs.filter(job => job.conclusion !== 'skipped');
  const brokenJobs = ranJobs.filter(job => job.conclusion !== 'success');
  const metrics = [
    metric('nightly.jobs.ran', ranJobs.length, 'jobs', 'count'),
    metric('nightly.jobs.failed', brokenJobs.filter(job => !isFinder(job.name)).length, 'jobs', 'count', { group: 'suite' }),
    metric('nightly.jobs.failed', brokenJobs.filter(job => isFinder(job.name)).length, 'jobs', 'count', { group: 'finder' }),
    metric('nightly.green', greenNight(record) ? 1 : 0, 'nights', 'count'),
    metric('nightly.green_nights', green, 'nights', 'count', { nights: String(known.length) }),
    metric('nightly.green_rate', green / known.length, 'ratio', 'ratio', { nights: String(known.length), target: String(GREEN_RATE_TARGET) }),
    metric('nightly.red_streak', streak, 'nights', 'count'),
    ...cases.flatMap(([platform, counts]) => [
      metric('e2e.cases.ran', counts.ran, 'cases', 'count', { platform }),
      metric('e2e.cases.failed', counts.failed, 'cases', 'count', { platform }),
      ...(execution?.complete === false ? [] : [metric('e2e.cases.pass_rate', (counts.ran - counts.failed) / counts.ran, 'ratio', 'ratio', { platform })]),
    ]),
    ...repeats.flatMap(([platform, counts]) => [
      metric('e2e.repeat.cases.ran', counts.ran, 'cases', 'count', { platform }),
      metric('e2e.repeat.cases.failed', counts.failed, 'cases', 'count', { platform }),
    ]),
    metric('e2e.cases.unstable', window.unstable, 'cases', 'count', { nights: String(known.length) }),
    metric('e2e.cases.unstable_rate', window.ran === 0 ? 0 : window.unstable / window.ran, 'ratio', 'ratio', { nights: String(known.length) }),
    ...MARK_KINDS.map(kind => metric('nightly.failures', marks.filter(mark => mark.kind === kind).length, 'failures', 'count', { mark: kind })),
    ...unitMetrics(record),
    ...caseMetrics(record),
    ...(coverage?.metrics ?? []),
    ...metricDocuments.flatMap(document => document.metrics.map(item => ({ ...item, labels: { platform: document.platform, ...item.labels, source: document.source } }))),
  ];
  const evidence = evidenceLines(execution, repeatExecution, record.interruptedShards, brokenJobs);
  const coverageFailures = metrics.find(item => item.name === 'unit.coverage.tests_failed')?.value;
  return {
    schema: METRICS_SCHEMA,
    source: 'nightly-scorecard',
    commit: record.run.sha,
    platform: 'all',
    run: { id: record.run.id, url: record.run.url, createdAt: record.run.createdAt },
    nights: nights.map(night => ({ id: night.run.id, sha: night.run.sha, createdAt: night.run.createdAt, green: night.missing === true ? null : greenNight(night) })),
    headline: headline({
      evidence, nights: known.length, green, streak, cases, unstable: window.unstable, execution,
      problems: problems.filter(problem => !/^前 \d+ 次定时运行里有 \d+ 次的记录没读到/.test(problem)).length,
      missingHistory: nights.length - known.length,
      coverageFailures,
      piTui: piTuiSummary(metricDocuments, record.run.sha),
      control: coverageFailures ? controlSummary(metricDocuments, record.run.sha, coverageFailures) : undefined,
    }),
    ...(execution && { execution }),
    directSends: directSends(record),
    ...(record.interruptedShards?.length && { interruptedShards: record.interruptedShards }),
    ...(repeatExecution && { repeatExecution }),
    ...(unregistered.length && { missingServices: unregistered }),
    problems,
    metrics,
    ...(coverage === undefined ? {} : { featureCoverage: coverage }),
  };
}

const COVERAGE_METRICS = new Set(['features.count', 'features.tested_rate', 'features.e2e_rate', 'e2e.journeys.cells', 'e2e.journeys.coverage']);
const NIGHT_STATES = { true: '绿', false: '红', null: '没有记录' };

function value(entry) {
  if (entry.kind === 'ratio' && entry.unit === 'ratio') return percent(entry.value);
  return `${Number.isInteger(entry.value) ? entry.value : entry.value.toFixed(2)} ${entry.unit}`;
}

function labelText(labels) {
  const text = Object.entries(labels)
    .map(([key, entry]) => `${key}=${entry}`)
    .join(', ');
  return text === '' ? '—' : text.replaceAll('|', String.raw`\|`);
}

export function scorecardMarkdown(card) {
  const headlineNames = new Set(['nightly.jobs.ran', 'nightly.jobs.failed', 'nightly.green', 'nightly.green_nights', 'nightly.green_rate', 'nightly.red_streak', 'e2e.cases.ran', 'e2e.cases.failed', 'e2e.cases.pass_rate', 'e2e.repeat.cases.ran', 'e2e.repeat.cases.failed', 'e2e.cases.unstable', 'e2e.cases.unstable_rate', 'nightly.failures', 'unit.files.ran', 'unit.tests.ran', 'unit.tests.failed', 'unit.coverage.tests_ran', 'unit.coverage.tests_failed']);
  const versions = card.metrics.filter(item => item.name === 'artifacts.checks.ran' && item.labels.artifact === 'desktop');
  for (const suffix of ['complete', 'command_failed', 'ran', 'failed']) headlineNames.add(PI_TUI_COVERAGE + suffix);
  const own = card.metrics.filter(entry => headlineNames.has(entry.name));
  const others = card.metrics.filter(entry => !entry.name.startsWith('interaction.') && !headlineNames.has(entry.name) && !COVERAGE_METRICS.has(entry.name));
  const counts = new Map();
  for (const entry of others) counts.set(`${entry.labels.source ?? 'e2e'} · ${entry.name}`, (counts.get(`${entry.labels.source ?? 'e2e'} · ${entry.name}`) ?? 0) + 1);
  const lines = [
    '## 每晚记分卡',
    '',
    card.headline,
    '',
    ...(card.execution ? ['常规套件的全绿统计沿用原口径。引擎随机探索、额外重复与性能检查单独报告。产品场景失败仍需区分产品、驱动和环境原因。', ''] : []),
    ...executionMarkdown(card.execution),
    ...(card.interruptedShards?.length ? [
      '### 中断分片的日志旁证', '',
      '只计目录及本次尝试能核实的进度，不替代完整报告。未确认包括中断、意外跳过和未收到终态的用例。', '',
      ...card.interruptedShards.map(item => `- ${item.job} · ${item.source
        ? `适用 ${item.applicable}，通过 ${item.passed}，失败 ${item.failed}，未确认 ${item.unconfirmed}（已启动未完成 ${item.unfinished}，意外跳过 ${item.skipped}，无启动证据 ${item.noStartEvidence}）`
        : '未取得可信进度'}`), '',
    ] : []),
    ...(card.repeatExecution ? [
      `额外重复执行 ${card.repeatExecution.ran}/${card.repeatExecution.expected} 次，${card.repeatExecution.problems.length ? '证据不足' : '记录齐全'}。`, '',
    ] : []),
    ...(versions.length ? [
      '### Desktop 安装验证版本', '',
      ...versions.map(({ labels }) => `- ${labels.platform} · ${labels.version ?? '版本未知'}`),
      ...(new Set(versions.map(item => item.labels.version)).size > 1 ? ['各系统安装的 canary 版本不同，请按平台核对结果。'] : []), '',
    ] : []),
    ...(card.missingServices?.length ? [
      '### 常规单测的未注册依赖', '',
      '按消费者和依赖汇总各系统的日志行，保留原日志。可选依赖也会触发，次数不计为用例失败。', '',
      '| 消费者 → 依赖 | 行数 | 涉及的测试文件 |', '|---|---:|---|',
      ...card.missingServices.map(([pair, count, files = []]) => `| ${pair} | ${count} | ${files.join('、') || '未定位'} |`), '',
    ] : []),
    ...interactionSummary(card.metrics, card.problems),
    ...firstSendMarkdown(card.metrics, card.directSends),
    `前几晚：${card.nights.map(night => `${night.createdAt.slice(0, 10)} ${NIGHT_STATES[String(night.green)]}`).join('，')}`,
    '',
    '| 指标 | 维度 | 值 |',
    '|---|---|---|',
    ...own.map(entry => `| \`${entry.name}\` | ${labelText(entry.labels)} | ${value(entry)} |`),
  ];
  if (counts.size > 0) {
    lines.push('', '其他专题和作业交来的指标（完整的在 artifact `nightly-scorecard` 的 `scorecard.json` 里）：', '', ...[...counts].map(([name, count]) => `- ${name}：${count} 条`));
  }
  if (card.problems.length > 0) lines.push('', '没读全的数据：', '', ...card.problems.map(problem => `- ${problem}`));
  return `${lines.join('\n')}\n${card.featureCoverage === undefined ? '' : `\n${featureCoverageMarkdown(card.featureCoverage)}`}`;
}
