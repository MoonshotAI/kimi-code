import { repeatFiles } from '../e2e-nightly-sample.mjs';
import { matchesRun, resultPart, validCase } from '../nightly-history.mjs';
import { caseKey, expectedCases, scenarioInventoryProblems } from './plan.mjs';

const kinds = { scenario: '用户场景', 'self-test': '驱动自测', 'driver-test': '底层驱动检查' };

function counts() {
  return { expected: 0, ran: 0, failed: 0, durationMs: 0 };
}

function sameShard(left, right) {
  if (left === null || right === null) return left === right;
  return left?.current === right.current && left?.total === right.total;
}

export function checkExecution(record, catalog, scenarios) {
  const groups = Object.fromEntries(Object.keys(kinds).map(kind => [kind, counts()]));
  const problems = [];
  if (!catalog || !record.run.sha || catalog.commit !== record.run.sha || !Array.isArray(catalog.reports) || !catalog.reports.length) {
    return { complete: false, groups, problems: ['缺少同一提交的 E2E 用例目录或分片计划'] };
  }
  if (catalog.runId !== undefined && catalog.runId !== String(record.run.id)) {
    return { complete: false, groups, problems: ['E2E 用例目录来自其他运行'] };
  }
  if (catalog.reports.some(report => !report?.source || !report.platform || !Array.isArray(report.projects) || !report.projects.length)
    || catalog.cases.some(entry => !Object.hasOwn(groups, entry.kind))) {
    return { complete: false, groups, problems: ['E2E 用例分类或分片计划格式错误'] };
  }

  const { expected, combinations, problems: planProblems } = expectedCases(catalog);
  problems.push(...planProblems);
  if (scenarios) {
    for (const problem of scenarioInventoryProblems(catalog.cases, scenarios)) {
      if (!problems.includes(problem)) problems.push(problem);
    }
  }
  for (const kind of expected.values()) groups[kind].expected += 1;

  const planned = new Map(catalog.reports.map(report => [report.source, report]));
  if (planned.size !== catalog.reports.length) problems.push('分片计划含重复名称');
  const received = new Set();
  const seen = new Set();
  const duplicates = new Set();
  const skipped = new Set();
  let excluded = 0;
  for (const result of record.results) {
    const { source, platform } = result;
    const plan = planned.get(source);
    if (!plan) {
      if (resultPart(result) === 'e2e' && Array.isArray(result.cases)) problems.push(`计划外的报告 ${source}`);
      continue;
    }
    if (received.has(source)) {
      problems.push(`重复报告 ${source}`);
      continue;
    }
    received.add(source);
    if (result.commit !== record.run.sha) {
      problems.push(`${source} 提交不匹配或缺少提交号`);
      continue;
    }
    if (!matchesRun(result, record.run, catalog.runId !== undefined)) {
      problems.push(`${source} 运行、尝试或分片来源不匹配`);
      continue;
    }
    if (platform !== plan.platform || !sameShard(result.shard, plan.shard) || result.repeatEach !== 1 || !Array.isArray(result.cases)) {
      problems.push(`${source} 平台、分片或运行模式不符`);
      continue;
    }
    if (!Array.isArray(result.errors) || result.errors.length || !['passed', 'failed'].includes(result.status)) problems.push(`${source} 运行中断或存在套件错误`);
    if (result.cases.length === 0 && !catalog.chosen) problems.push(`${source} 空报告`);
    const failed = new Set();
    for (const entry of result.cases) {
      if (!validCase(entry)) {
        problems.push(`${source} 用例结果格式错误`);
        continue;
      }
      const { projectName, file, title, status } = entry;
      const key = caseKey(platform, projectName, file, title);
      const kind = expected.get(key);
      if (!plan.projects.includes(projectName) || entry.repeat !== 0 || (!kind && status !== 'skipped')) {
        problems.push(`${source} 计划外的执行 ${key}`);
        continue;
      }
      if (!kind) {
        excluded++;
        continue;
      }
      if (seen.has(key) || skipped.has(key)) {
        duplicates.add(key);
        continue;
      }
      if (status === 'skipped') {
        skipped.add(key);
        continue;
      }
      if (!['passed', 'failed', 'timedOut'].includes(status)) continue;
      seen.add(key);
      const group = groups[kind];
      group.ran++;
      if (status !== 'passed') {
        group.failed++;
        failed.add(key);
      }
      if (Number.isFinite(entry.duration)) group.durationMs += entry.duration;
    }
    if ((result.status === 'failed') !== (failed.size > 0) || !Array.isArray(result.failures)
      || result.failures.length !== failed.size || result.failures.some(f => !f || !failed.delete(caseKey(platform, f.projectName, f.file, f.title)))) {
      problems.push(`${source} 用例首错、失败清单与分片状态不一致`);
    }
  }

  for (const source of planned.keys()) if (!received.has(source)) problems.push(`缺少报告 ${source}`);
  const missing = [...expected.keys()].filter(key => !seen.has(key) && !skipped.has(key));
  for (const [name, keys] of [['未执行', missing], ['意外跳过', [...skipped]], ['重复执行', [...duplicates]]]) {
    if (keys.length > 0) problems.push(`${String(name)} ${keys.length} 条，例如 ${keys[0]}`);
  }
  return { complete: problems.length === 0, groups, combinations, problems, excluded, missing: missing.length, skipped: skipped.size };
}

export function executionMarkdown(audit) {
  if (!audit) return [];
  const failed = audit.groups['self-test'].failed + audit.groups['driver-test'].failed;
  const health = failed > 0 ? `${failed} 条驱动检查失败，相关用户场景需复核` : audit.complete ? '驱动检查通过' : '无法确认驱动检查齐全';
  const lines = [
    `### 常规 E2E 执行完整性 · ${audit.complete ? '完整' : '证据不足'}`,
    '',
    `基建健康 · ${health}`,
    '',
    '| 分类 | 应跑 | 实跑 | 首跑失败 | 累计用例时间（分钟） |',
    '|---|---:|---:|---:|---:|',
  ];
  for (const [kind, label] of Object.entries(kinds)) {
    const { expected, ran, failed, durationMs } = audit.groups[kind];
    lines.push(`| ${label} | ${expected} | ${ran} | ${failed} | ${(durationMs / 60000).toFixed(1)} |`);
  }
  lines.push('', '时间按用例累加，含并发。复跑不替代首跑。报告不完整时只列已核对的数据。', '');
  return lines;
}

export function checkRepeats(record, catalog) {
  const { day, reports } = catalog.repeat;
  if (!Number.isSafeInteger(day) || day < 0 || !Array.isArray(reports) || !reports.length
    || reports.some(item => !item?.source || !Array.isArray(item.projects) || !item.projects.length)
    || new Set(reports.map(item => item.source)).size !== reports.length) {
    return { expected: 0, ran: 0, problems: ['额外重复计划无效'] };
  }
  const scenarios = catalog.cases.filter(entry => entry.kind === 'scenario');
  const selected = new Set(repeatFiles([...new Set(scenarios.map(c => c.file))], day));
  const problems = [];
  let expected = 0;
  let ran = 0;
  for (const result of record.results) {
    if (resultPart(result) === 'repeat' && !reports.some(item => item.source === result.source)) {
      problems.push(`额外重复出现计划外报告 ${result.source}`);
    }
  }
  for (const { source, projects } of reports) {
    const remaining = new Set();
    for (const entry of scenarios) {
      if (!selected.has(entry.file) || Object.hasOwn(entry.platforms, 'linux')) continue;
      for (const { project, runs } of entry.projects) {
        if (!runs || !projects.includes(project)) continue;
        for (const n of [0, 1, 2]) remaining.add(JSON.stringify([project, entry.file, entry.title, n]));
      }
    }
    expected += remaining.size;
    const matches = record.results.filter(result => result.source === source);
    const result = matches[0];
    if (matches.length !== 1 || !matchesRun(result, record.run, catalog.runId !== undefined)
      || result.commit !== record.run.sha || result.platform !== 'linux'
      || result.repeatEach !== 3 || result.shard !== null || !['passed', 'failed'].includes(result.status)
      || !Array.isArray(result.cases) || !result.cases.every(validCase) || result.errors?.length) {
      problems.push(`额外重复 ${source} 缺报、重复或元数据无效`);
      continue;
    }
    let extra = 0;
    for (const test of result.cases) {
      if (!['passed', 'failed', 'timedOut'].includes(test.status)) continue;
      if (remaining.delete(JSON.stringify([test.projectName, test.file, test.title, test.repeat]))) ran++;
      else extra++;
    }
    if (remaining.size || extra) problems.push(`额外重复 ${source} 缺 ${remaining.size} 次，多出或重复 ${extra} 次`);
  }
  if (!expected) problems.push('额外重复计划为空');
  return { expected, ran, problems };
}
