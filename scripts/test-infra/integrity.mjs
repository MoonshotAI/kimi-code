import { resultPart } from '../nightly-history.mjs';
import { caseKey, expectedCases } from './plan.mjs';

const kinds = { scenario: '用户场景', 'self-test': '驱动自测', 'driver-test': '底层驱动检查' };

function counts() {
  return { expected: 0, ran: 0, failed: 0, durationMs: 0 };
}

function sameShard(left, right) {
  if (left === null || right === null) return left === right;
  return left?.current === right.current && left?.total === right.total;
}

export function checkExecution(record, catalog) {
  const groups = Object.fromEntries(Object.keys(kinds).map(kind => [kind, counts()]));
  const problems = [];
  if (!catalog || !record.run.sha || catalog.commit !== record.run.sha || !Array.isArray(catalog.reports) || !catalog.reports.length) {
    return { complete: false, groups, problems: ['缺少同一提交的 E2E 用例目录或分片计划'] };
  }
  if (catalog.reports.some(report => !report?.source || !report.platform || !Array.isArray(report.projects) || !report.projects.length)
    || catalog.cases.some(entry => !Object.hasOwn(groups, entry.kind))) {
    return { complete: false, groups, problems: ['E2E 用例分类或分片计划格式错误'] };
  }

  const { expected, combinations, problems: planProblems } = expectedCases(catalog);
  problems.push(...planProblems);
  for (const kind of expected.values()) groups[kind].expected += 1;

  const planned = new Map(catalog.reports.map(report => [report.source, report]));
  if (planned.size !== catalog.reports.length) problems.push('分片计划含重复名称');
  const received = new Set();
  const seen = new Set();
  const duplicates = new Set();
  const skipped = new Set();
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
    if (platform !== plan.platform || !sameShard(result.shard, plan.shard) || result.repeatEach !== 1 || !Array.isArray(result.cases)) {
      problems.push(`${source} 平台、分片或运行模式不符`);
      continue;
    }
    if (result.errors.length || !['passed', 'failed'].includes(result.status)) problems.push(`${source} 运行中断或存在套件错误`);
    if (result.cases.length === 0) problems.push(`${source} 空报告`);
    const assigned = plan.files === undefined ? undefined : new Set(Array.isArray(plan.files) ? plan.files : []);
    for (const entry of result.cases) {
      const { projectName, file, title, status } = entry;
      if (assigned && !assigned.has(file)) problems.push(`${source} 分片不符 ${file}`);
      const key = caseKey(platform, projectName, file, title);
      const kind = expected.get(key);
      if (!plan.projects.includes(projectName) || entry.repeat !== 0 || (!kind && status !== 'skipped')) {
        problems.push(`${source} 计划外的执行 ${key}`);
        continue;
      }
      if (!kind) continue;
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
      if (status !== 'passed') group.failed++;
      if (Number.isFinite(entry.duration)) group.durationMs += entry.duration;
    }
  }

  for (const source of planned.keys()) if (!received.has(source)) problems.push(`缺少报告 ${source}`);
  const missing = [...expected.keys()].filter(key => !seen.has(key) && !skipped.has(key));
  for (const [name, keys] of [['未执行', missing], ['意外跳过', [...skipped]], ['重复执行', [...duplicates]]]) {
    if (keys.length > 0) problems.push(`${String(name)} ${keys.length} 条，例如 ${keys[0]}`);
  }
  return { complete: problems.length === 0, groups, combinations, problems };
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
