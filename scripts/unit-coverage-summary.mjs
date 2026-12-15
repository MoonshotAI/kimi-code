import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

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

function packageTotals(files) {
  const packages = new Map();
  for (const { file, lines } of files) {
    const name = packageOf(file);
    const totals = packages.get(name) ?? { files: 0, never: 0, lines: 0, covered: 0 };
    packages.set(name, { files: totals.files + 1, never: totals.never + (lines.covered === 0 ? 1 : 0), lines: totals.lines + lines.total, covered: totals.covered + lines.covered });
  }
  return [...packages].toSorted(([left], [right]) => left.localeCompare(right));
}

export function coverageReport({ summary, root, tests, commit, provider }) {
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
  if (provider) {
    for (const item of metrics) item.labels = { ...item.labels, provider };
  }
  return { document: { schema: 1, source: SOURCE, commit, platform: 'linux', metrics }, packages, never, lines, covered, provider };
}

function percent(covered, total) {
  return total === 0 ? '—' : `${((covered / total) * 100).toFixed(1)}%`;
}

export function coverageMarkdown({ packages, never, lines, covered, provider = 'v8' }, tests) {
  const out = [
    `## 单测覆盖率（${provider}，按行）`,
    '',
    `全部：${percent(covered, lines)}（${covered}/${lines} 行）；一行都没执行过的文件 ${never.length} 个。只看缺口和趋势，不设目标，也不挡 PR。`,
  ];
  if (tests !== undefined) out.push('', `这次覆盖率运行跑了 ${tests.ran} 条测试，${tests.failed} 条没通过（插桩会让计时敏感的测试变慢；单测是否通过以 CI 为准，这里只记数）。`);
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
    },
  });
  if (values.summary === undefined || values['metrics-out'] === undefined || values['list-out'] === undefined) throw new Error('Pass --summary, --metrics-out and --list-out');
  if (!existsSync(values.summary)) throw new Error(`${values.summary} does not exist: the coverage run wrote no json-summary report`);
  const summary = JSON.parse(readFileSync(values.summary, 'utf8'));
  const raw = values.tests !== undefined && existsSync(values.tests) ? JSON.parse(readFileSync(values.tests, 'utf8')) : undefined;
  const tests = testCounts(raw);
  if (!tests || !tests.ran) console.log('::warning::单测覆盖率没有可核对的单测执行结果。');
  else if (tests.failed) console.log(`::warning::覆盖率运行中有 ${tests.failed} 条单测失败，计入报告并保留首错。`);
  const report = coverageReport({ summary, root: resolve(values.root), tests, commit: process.env.GITHUB_SHA ?? '', provider: process.env.UNIT_COVERAGE_PROVIDER });
  for (const [path, content] of [
    [values['metrics-out'], `${JSON.stringify(report.document)}\n`],
    [values['list-out'], neverExecutedList(report.never)],
  ]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  const failed = (raw?.testResults ?? []).flatMap(file => file.assertionResults.filter(test => test.status === 'failed').map(test => {
    const label = [relative(values.root, file.name), test.fullName].join(' › ').replaceAll(/[`<>\r\n]/g, ' ');
    return `- \`${label}\``;
  }));
  const markdown = coverageMarkdown(report, tests) + (failed.length ? ['','### 插桩运行首错','', ...failed, ''].join('\n') : '');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
