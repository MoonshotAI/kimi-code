import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');

export function failedFiles(report) {
  return [...new Set(report.testResults.filter(file => file.status === 'failed').map(file => {
    const path = relative(root, file.name).replaceAll('\\', '/');
    if (!/^(apps|packages|tests)\/.+\.[cm]?[jt]sx?$/.test(path)) throw new Error('Unexpected Vitest module path');
    return path;
  }))];
}

function byTest(report) {
  return Map.groupBy(report.testResults.flatMap(file => file.assertionResults.map(test => ({
    id: JSON.stringify([file.name, test.fullName]), status: test.status,
  }))), test => test.id);
}

export function compareFailures(original, control) {
  const outcomes = byTest(control);
  let passed = 0;
  let failed = 0;
  let unknown = 0;
  for (const [id, tests] of byTest(original)) {
    const count = tests.filter(test => test.status === 'failed').length;
    if (!count) continue;
    const replay = outcomes.get(id);
    if (replay?.length !== tests.length) unknown += count;
    else if (replay.every(test => test.status === 'passed')) passed += count;
    else if (replay.every(test => test.status === 'failed')) failed += count;
    else unknown += count;
  }
  return { passed, failed, unknown };
}

export function controlDocument(counts, success, commit) {
  const metrics = Object.entries(counts).map(([result, value]) => ({
    name: `unit.coverage.control_${result}`, value, unit: 'tests', kind: 'count', baseline: null, labels: {},
  }));
  metrics.push({ name: 'unit.coverage.control_success', value: Number(success), unit: 'runs', kind: 'count', baseline: null, labels: {} });
  return { schema: 1, source: 'unit-coverage-control', commit, platform: 'linux', metrics };
}

function report(line) {
  console.log(`::warning::${line}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### 覆盖率失败对照\n\n${line}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const path = resolve(root, '.tmp/unit-tests/vitest.json');
  const out = resolve(root, '.tmp/unit-tests/control.json');
  if (!existsSync(path)) {
    report('插桩单测未生成用例报告，无法核对失败范围。');
  } else {
    const original = JSON.parse(readFileSync(path, 'utf8'));
    const files = failedFiles(original);
    if (!files.length) {
      report('插桩命令失败但没有可复跑的失败文件，请核对套件或环境错误。');
    } else {
      const require = createRequire(import.meta.url);
      const cli = resolve(dirname(require.resolve('vitest/package.json')), require('vitest/package.json').bin.vitest);
      rmSync(out, { force: true });
      const result = spawnSync(process.execPath, [cli, 'run', ...files, '--reporter=default', '--reporter=json', `--outputFile.json=${out}`],
        { cwd: root, stdio: 'inherit', timeout: 300_000 });
      if (result.error || !existsSync(out)) {
        report('同机未插桩对照未完成，保留原覆盖率和首错。');
      } else {
        const control = JSON.parse(readFileSync(out, 'utf8'));
        const counts = compareFailures(original, control);
        const { passed, failed, unknown } = counts;
        const success = result.status === 0 && control.success === true;
        const metrics = process.env.UNIT_COVERAGE_CONTROL_METRICS;
        if (metrics) writeFileSync(metrics, JSON.stringify(controlDocument(counts, success, process.env.GITHUB_SHA)));
        const conclusion = success ? '通过' : '失败或存在套件错误';
        report(`同机未插桩对照${conclusion}。首错中 ${passed} 条对照通过，${failed} 条仍失败，${unknown} 条证据不足。仅重跑失败文件，不覆盖首次结果。`);
      }
    }
  }
}
