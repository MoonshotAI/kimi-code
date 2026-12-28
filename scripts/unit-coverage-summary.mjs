import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { nodeResult } from './unit-coverage-node.mjs';

const SOURCE = 'unit-coverage';
const PACKAGE = /^(apps\/vis\/[^/]+|apps\/[^/]+|packages\/[^/]+)\//;

function metric(name, value, unit, kind, labels = {}) {
  return { name, value, unit, kind, baseline: null, labels };
}

export function packageOf(file) {
  return PACKAGE.exec(file)?.[1] ?? 'other';
}

export function coverageFiles(summary, root) {
  return Object.entries(summary)
    .filter(([path]) => path !== 'total')
    .map(([path, entry]) => ({ file: relative(root, path).split(sep).join('/'), lines: entry.lines, ...(entry.functions === undefined ? {} : { functions: entry.functions }) }))
    .filter(entry => entry.lines.total > 0)
    .toSorted((left, right) => left.file.localeCompare(right.file));
}

export function lcovLines(text, base) {
  const files = new Map();
  let lines;
  for (const row of text.split('\n')) {
    if (row.startsWith('SF:')) {
      const path = resolve(base, row.slice(3).trim());
      lines = files.get(path) ?? new Map();
      files.set(path, lines);
    } else if (row.startsWith('DA:')) {
      const [line, count] = row.slice(3).split(',').map(Number);
      lines.set(line, Math.max(lines.get(line) ?? 0, count));
    }
  }
  return files;
}

export function lineCounts(entry) {
  const lines = new Map();
  for (const [id, { start }] of Object.entries(entry.statementMap)) lines.set(start.line, Math.max(lines.get(start.line) ?? 0, entry.s[id]));
  return lines;
}

export function mergeNodeCoverage(summary, detail, nodeFiles) {
  const merged = { ...summary };
  const counts = new Map(Object.entries(detail).map(([path, entry]) => [path, lineCounts(entry)]));
  for (const [path, nodeLines] of nodeFiles) {
    const lines = counts.get(path);
    if (lines === undefined || merged[path] === undefined) continue;
    for (const [line, count] of lines) lines.set(line, Math.max(count, nodeLines.get(line) ?? 0));
    merged[path] = { ...merged[path], lines: { ...merged[path].lines, total: lines.size, covered: [...lines.values()].filter(count => count > 0).length } };
  }
  return { summary: merged, counts };
}

function ranges(lines) {
  const spans = [];
  let open;
  for (const [line, count] of [...lines].toSorted(([left], [right]) => left - right)) {
    if (count > 0) open = undefined;
    else if (open === undefined) spans.push((open = [line, line]));
    else open[1] = line;
  }
  return spans.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`)).join(',');
}

export function uncoveredList(counts, root) {
  return [...counts]
    .map(([path, lines]) => ({ file: relative(root, path).split(sep).join('/'), total: lines.size, missed: [...lines.values()].filter(count => count === 0).length, lines }))
    .filter(entry => entry.missed > 0)
    .toSorted((left, right) => right.missed - left.missed || left.file.localeCompare(right.file))
    .map(entry => `${entry.file}\t${entry.total}\t${entry.missed}\t${ranges(entry.lines)}\n`)
    .join('');
}

function packageTotals(files) {
  const packages = new Map();
  for (const { file, lines } of files) {
    const name = packageOf(file);
    const totals = packages.get(name) ?? { files: 0, never: 0, lines: 0, covered: 0 };
    packages.set(name, { files: totals.files + 1, never: totals.never + (lines.covered === 0 ? 1 : 0), lines: totals.lines + lines.total, covered: totals.covered + lines.covered });
  }
  return [...packages].toSorted(([left], [right]) => left.localeCompare(right));
}

export function coverageReport({ summary, root, tests, piTui, commit }) {
  const files = coverageFiles(summary, root);
  const packages = packageTotals(files);
  const never = files.filter(entry => entry.lines.covered === 0);
  const lines = files.reduce((sum, entry) => sum + entry.lines.total, 0);
  const covered = files.reduce((sum, entry) => sum + entry.lines.covered, 0);
  const metrics = [
    metric('unit.coverage.lines', lines === 0 ? 0 : covered / lines, 'ratio', 'ratio'),
    metric('unit.coverage.files', files.length, 'files', 'count'),
    metric('unit.coverage.never_executed_files', never.length, 'files', 'count'),
    ...(tests === undefined ? [] : [metric('unit.coverage.tests_ran', tests.ran, 'tests', 'count'), metric('unit.coverage.tests_failed', tests.failed, 'tests', 'count')]),
    ...packages.flatMap(([name, totals]) => [
      metric('unit.coverage.lines', totals.lines === 0 ? 0 : totals.covered / totals.lines, 'ratio', 'ratio', { package: name }),
      metric('unit.coverage.never_executed_files', totals.never, 'files', 'count', { package: name }),
    ]),
  ];
  if (piTui) {
    metrics.push(metric('unit.coverage.pi_tui.complete', Number(piTui.ran !== undefined), 'runs', 'count'));
    if (piTui.commandFailed !== undefined) metrics.push(metric('unit.coverage.pi_tui.command_failed', Number(piTui.commandFailed), 'runs', 'count'));
    if (piTui.ran !== undefined) {
      metrics.push(metric('unit.coverage.pi_tui.ran', piTui.ran, 'tests', 'count'));
      metrics.push(metric('unit.coverage.pi_tui.failed', piTui.failed, 'tests', 'count'));
    }
  }
  return { document: { schema: 1, source: SOURCE, commit, platform: 'linux', metrics }, packages, never, lines, covered, piTui };
}

function percent(covered, total) {
  return total === 0 ? '—' : `${((covered / total) * 100).toFixed(1)}%`;
}

export function coverageMarkdown({ packages, never, lines, covered, piTui }, tests) {
  const out = [
    '## 单测覆盖率（v8，按行）',
    '',
    `全部：${percent(covered, lines)}（${covered}/${lines} 行）；一行都没执行过的文件 ${never.length} 个。只看缺口和趋势，不设目标，也不挡 PR。`,
  ];
  if (tests !== undefined) out.push('', `Vitest 插桩跑了 ${tests.ran} 条测试，${tests.failed} 条没通过。插桩可能影响计时，单测是否通过以 CI 为准。`);
  if (piTui) {
    out.push('', piTui.ran === undefined
      ? `pi-tui 插桩${piTui.commandFailed ? '命令失败，' : ''}测试计数不完整，见 Node 测试步骤。`
      : `pi-tui 插桩记录了 ${piTui.ran} 条叶子用例结果，${piTui.failed} 条没通过。未纳入 Vitest 同机对照。`);
    for (const failure of piTui.failures ?? []) out.push(`- \`${failure.replace(/[`<>\r\n]/g, ' ')}\``);
  }
  out.push('', '| 包 | 行覆盖率 | 文件 | 一行都没执行过的文件 |', '|---|---|---|---|', ...packages.map(([name, totals]) => `| \`${name}\` | ${percent(totals.covered, totals.lines)} | ${totals.files} | ${totals.never} |`));
  return `${out.join('\n')}\n`;
}

export function neverExecutedList(never) {
  return `${never.map(entry => `${entry.file}\t${entry.lines.total}`).join('\n')}\n`;
}

export function testCounts(report) {
  if (typeof report?.numTotalTests !== 'number' || typeof report.numFailedTests !== 'number') return undefined;
  return { ran: report.numPassedTests + report.numFailedTests, failed: report.numFailedTests };
}

function main() {
  const { values } = parseArgs({
    options: {
      summary: { type: 'string' },
      tests: { type: 'string' },
      root: { type: 'string', default: process.cwd() },
      'metrics-out': { type: 'string' },
      'list-out': { type: 'string' },
      detail: { type: 'string' },
      'node-lcov': { type: 'string', multiple: true, default: [] },
      'node-tests': { type: 'string' },
      'node-outcome': { type: 'string' },
      'uncovered-out': { type: 'string' },
    },
  });
  if (values.summary === undefined || values['metrics-out'] === undefined || values['list-out'] === undefined) throw new Error('Pass --summary, --metrics-out and --list-out');
  if (!existsSync(values.summary)) throw new Error(`${values.summary} does not exist: the coverage run wrote no json-summary report`);
  let summary = JSON.parse(readFileSync(values.summary, 'utf8'));
  let uncovered;
  if (values.detail !== undefined) {
    const nodeFiles = new Map();
    for (const source of values['node-lcov']) {
      const [base, path] = source.split('=');
      const files = existsSync(path) ? lcovLines(readFileSync(path, 'utf8'), resolve(values.root, base)) : new Map();
      if (files.size === 0) console.log(`::warning::${base} 自己的测试没有写出覆盖率，这次的数字没有算上它们。`);
      for (const [file, lines] of files) nodeFiles.set(file, lines);
    }
    const merged = mergeNodeCoverage(summary, JSON.parse(readFileSync(values.detail, 'utf8')), nodeFiles);
    summary = merged.summary;
    uncovered = uncoveredList(merged.counts, resolve(values.root));
  }
  const raw = values.tests !== undefined && existsSync(values.tests) ? JSON.parse(readFileSync(values.tests, 'utf8')) : undefined;
  const tests = testCounts(raw);
  if (!tests || !tests.ran) console.log('::warning::单测覆盖率没有可核对的单测执行结果。');
  else if (tests.failed) console.log(`::warning::Vitest 覆盖率运行中有 ${tests.failed} 条单测失败，计入报告并保留首错。`);
  const piTui = values['node-tests'] || values['node-outcome'] || values['node-lcov'].length
    ? nodeResult(values['node-tests'], values['node-outcome']) : undefined;
  if (piTui && piTui.ran === undefined) console.log('::warning::pi-tui 插桩结果不完整，请核对 Node 测试步骤。');
  else if (piTui?.failed) console.log(`::warning::pi-tui 插桩有 ${piTui.failed} 条测试失败，未纳入 Vitest 同机对照。`);
  const report = coverageReport({ summary, root: resolve(values.root), tests, piTui, commit: process.env.GITHUB_SHA ?? '' });
  for (const [path, content] of [
    [values['metrics-out'], `${JSON.stringify(report.document)}\n`],
    [values['list-out'], neverExecutedList(report.never)],
    ...(uncovered === undefined || values['uncovered-out'] === undefined ? [] : [[values['uncovered-out'], uncovered]]),
  ]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const failed = (raw?.testResults ?? []).flatMap(file => file.assertionResults.filter(test => test.status === 'failed').map(test => {
    const label = [relative(values.root, file.name), test.fullName].join(' › ').replaceAll(/[`<>\r\n]/g, ' ');
    return `- \`${label}\``;
  }));
  const markdown = coverageMarkdown(report, tests) + (failed.length ? ['','### Vitest 插桩运行首错','', ...failed, ''].join('\n') : '');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
  if (uncovered !== undefined) console.log(`::group::没有单测执行到的行（文件、总行数、没执行的行数、行号）\n${uncovered}::endgroup::`);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
