import { matchesRun, resultPart } from './nightly-history.mjs';

const FIRST = 'e2e.send.first_request';
const LONG_MS = 20_000;
const EXAMPLES = 5;

function group(platform, project) {
  if (['linux', 'darwin', 'win32'].includes(platform) && typeof project === 'string' && /^[a-z][a-z0-9-]*$/.test(project)) {
    return `${platform} / ${project}`;
  }
}

function time(value) {
  return Number.isFinite(value) && value >= 0;
}

function stats(values) {
  if (!values.length) return undefined;
  const sorted = values.toSorted((a, b) => a - b);
  return {
    count: values.length,
    long: values.filter(value => value >= LONG_MS).length,
    p95: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    max: Math.round(sorted.at(-1)),
  };
}

function timings(summary) {
  return summary ? `${summary.count} 次（${summary.long}） · ${summary.p95} / ${summary.max}` : '—';
}

function describe(send) {
  const marks = [];
  function add(label, ms) {
    if (time(ms)) marks.push({ label, ms: Math.round(ms) });
  }
  const web = send.web;
  add('填好', web?.inputReadyMs);
  add('发回车', web?.enterMs);
  for (const [label, request] of [['创建', web?.create], ['配置', web?.profile], ['提交', web?.submit]]) {
    add(`${label}发出`, request?.startMs);
    const code = Number.isInteger(request?.status) ? ` HTTP ${request.status}` : '';
    add(`${label}响应${code}`, request?.responseMs);
  }
  add('查到回显', web?.echoMs);
  add('发送返回', send.returnedMs);
  if (send.state === 'received') {
    add('模型收件', send.receivedMs);
    add('模型开始回复', send.replyStartedMs);
  }
  const detail = marks.toSorted((a, b) => a.ms - b.ms).map(mark => `${mark.label} ${mark.ms}`);
  if (send.state === 'not-dispatched') detail.push('未分发');
  if (send.state === 'no-request') detail.push('未见请求');
  if (send.state === 'unmatched') detail.push('无法关联');
  if (!time(send.returnedMs)) detail.push('发送未完成');
  if (send.state === 'received' && time(send.returnedMs) && send.receivedMs > send.returnedMs) {
    detail.push(`发送返回后至收件 ${Math.round(send.receivedMs - send.returnedMs)} ms`);
  }
  return detail.join('，');
}

export function directSends(record) {
  if (record.execution?.complete === false) return { incomplete: true };
  const groups = new Map();
  const examples = [];
  for (const result of record.results) {
    if (resultPart(result) !== 'e2e' || !Array.isArray(result.cases)) continue;
    if (result.commit !== record.run.sha || !matchesRun(result, record.run)) return { incomplete: true };
    if (!matchesRun(result, record.run, true)) continue;
    for (const entry of result.cases) {
      if (!entry.file.startsWith('scenarios/') || entry.status === 'skipped' || entry.repeat !== 0) continue;
      const name = group(result.platform, entry.projectName);
      if (!name) continue;
      const row = groups.get(name) ?? {
        name, received: [], notDispatched: 0, missing: 0, unmatched: 0, unfinished: 0, unknown: 0, late: 0, uncovered: 0, delayed: 0,
      };
      groups.set(name, row);
      const send = entry.firstSend;
      if (send === null) continue;
      const receipt = send?.state === 'received' && time(send.receivedMs);
      if (!receipt && !['not-dispatched', 'no-request', 'unmatched'].includes(send?.state)) {
        row.unknown++;
        continue;
      }
      if (!time(send.returnedMs)) row.unfinished++;
      if (send.delayed === true) row.delayed++;
      const covered = entry.metrics?.some(metric => metric.name === FIRST && metric.unit === 'ms' && time(metric.value)) ?? false;
      if (receipt) {
        row.received.push(send.receivedMs);
        if (!covered && send.receivedMs >= LONG_MS) row.uncovered++;
        if (time(send.returnedMs) && send.receivedMs - send.returnedMs >= LONG_MS) row.late++;
      } else if (send.state === 'no-request') row.missing++;
      else if (send.state === 'not-dispatched') row.notDispatched++;
      else row.unmatched++;
      if (!/^e2e-results-[a-z0-9-]+$/.test(result.source) || !/^scenarios\/[a-z0-9/-]+\.spec\.[cm]?[tj]s$/.test(entry.file)) continue;
      const member = typeof send.record === 'string' && /^[a-f0-9]{16}-0-0$/.test(send.record)
        ? `${entry.projectName}/${send.record}.json` : undefined;
      examples.push({
        name, file: entry.file, source: result.source, member, receipt, covered, delayed: send.delayed === true,
        elapsed: receipt ? send.receivedMs : time(send.returnedMs) ? send.returnedMs : undefined,
        failed: entry.status !== 'passed', unfinished: !time(send.returnedMs), detail: describe(send),
      });
    }
  }
  if (!groups.size) return undefined;
  const ranked = examples.toSorted((a, b) => (b.elapsed ?? 0) - (a.elapsed ?? 0));
  const selected = new Set([
    ranked.find(item => item.failed || item.unfinished),
    ranked.find(item => item.receipt && !item.covered && !item.delayed),
    ...ranked.slice(0, EXAMPLES),
  ]);
  return {
    groups: [...groups.values()].map(({ received, ...row }) => ({ ...row, timing: stats(received) })),
    long: ranked.filter(item => item.receipt && item.elapsed >= LONG_MS),
    examples: [...selected].filter(Boolean).slice(0, EXAMPLES),
  };
}

function notes(row) {
  const counts = { 未分发: row.notDispatched, 未见请求: row.missing, 无法关联: row.unmatched,
    发送未完成: row.unfinished, 缺记录: row.unknown, 配有延迟: row.delayed };
  return Object.entries(counts).filter(([, count]) => count).map(([name, count]) => `${name} ${count}`).join('，') || '—';
}

export function firstSendMarkdown(metrics, direct) {
  const heading = '### 常规 E2E 首次发送';
  if (direct?.incomplete) return [heading, '', '常规执行记录不完整或来源冲突，首次发送时长暂不汇总。', ''];
  const rows = new Map();
  for (const item of metrics) {
    if (item.name !== FIRST || item.labels.source !== undefined || item.unit !== 'ms' || !time(item.value)) continue;
    const { part, repeat, platform, project, file } = item.labels;
    if (part !== 'e2e' || repeat !== '0' || typeof file !== 'string' || !file.startsWith('scenarios/')) continue;
    const name = group(platform, project);
    if (!name) continue;
    const row = rows.get(name) ?? { times: [] };
    row.times.push(item.value);
    rows.set(name, row);
  }
  for (const data of direct?.groups ?? []) {
    rows.set(data.name, { times: rows.get(data.name)?.times ?? [], data });
  }
  if (!rows.size) return [];
  const lines = [
    heading, '',
    '从驱动分发到假模型收件，含输入和驱动等待。两列均为样本数（其中至少 20 秒）及 P95 / 最长，单位 ms。20 秒只用于查长等待，不判版本回归。', '',
    '原计时只取下一次非观察动作之前的收件。直接首问只取开场就发送、能匹配首个主请求的场景。未覆盖指直接首问至少 20 秒但没有原计时。返回后指发送步骤结束后仍等至少 20 秒才收件。各项有重叠。', '',
    '| 平台 / 入口 | 原计时 | 直接首问 | 未覆盖 | 返回后 | 直接首问备注 |',
    '|---|---:|---:|---:|---:|---|',
  ];
  for (const [name, { times, data }] of [...rows].toSorted(([a], [b]) => a.localeCompare(b))) {
    const fields = data ? `${timings(data.timing)} | ${data.uncovered} | ${data.late} | ${notes(data)}` : '— | — | — | —';
    lines.push(`| ${name} | ${timings(stats(times))} | ${fields} |`);
  }
  if (direct?.examples.length) {
    lines.push('', '抽取慢例和未完成样本。各时刻相对分发，单位 ms。所有长直接首问见记分卡 JSON 的 directSends.long。', '');
    for (const item of direct.examples) {
      const artifact = item.source.replace('e2e-results-', 'e2e-records-');
      const member = item.member ? ` → ${item.member}` : '';
      const flags = [item.failed && '未通过', !item.covered && '无原计时', item.delayed && '场景配有延迟'].filter(Boolean);
      lines.push(`- ${item.name} · ${item.file}${flags.length ? '（' + flags.join('，') + '）' : ''}。${item.detail}。${artifact}${member}`);
    }
  }
  return [...lines, ''];
}
