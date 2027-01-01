import { vitestCaseId } from './vitest-ci-evidence.mjs';

const groups = {
  daily: ['stream', 'reading', 'terminal', 'continuation', 'worktree', 'coding', 'first', 'handoff', 'submit'],
  packaged: ['packaged'],
  web: ['history', 'background', 'recovery', 'instrument'],
  desktop: ['history', 'stream', 'reading', 'background', 'recovery', 'continuation', 'worktree', 'coding', 'first', 'handoff', 'submit'],
  sessions: ['long', 'editor'],
  windows: ['cost', 'stream', 'continuation', 'first', 'handoff', 'submit'],
  macos: ['terminal', 'history', 'worktree'],
};

const worktreeLimits = { echo: 500, dispatch: 1000 };

export const indicators = {
  submit: ['text', 'preview', 'image_echo', 'image_dispatch', 'image_total', 'input', 'echo', 'dispatch', 'total', 'settled', 'off', 'after_image'],
  handoff: ['open', 'start_typing', 'input', 'tree', 'preview', 'next', 'back', 'restore', 'continue_typing', 'resume'],
  first: ['echo', 'editable', 'draft', 'dispatch'],
  coding: ['compose', 'mention', 'sent', 'dispatch', 'review', 'approve', 'changes', 'diff', 'resume', 'total'],
  continuation: ['echo', 'dispatch'],
  worktree: Object.keys(worktreeLimits),
  stream: ['ready', 'sent', 'dispatch', 'first', 'feedback', 'output', 'stop', 'abort', 'resume', 'draft_dispatch'],
  terminal: ['ready', 'first', 'feedback', 'stop', 'resume'],
  editor: ['progress', 'stop', 'resume'],
  history: ['first', 'feedback', 'frame', 'loaded'],
  reading: ['open', 'scroll', 'restore', 'page'],
  packaged: ['start', 'switch', 'open', 'page', 'fresh', 'sent', 'dispatch', 'feedback'],
  recovery: ['input', 'switch'],
  long: ['request', 'turn', 'reopen', 'recovery'],
  agents: ['panel', 'feedback'],
  command: ['stop', 'resume'],
  output: ['panel', 'feedback'],
};

// The two panels are separate Vitest cases. Keep the expected identities independent of discovery.
const calibrationIds = [
  'detects feedback deferred until a later frame even when each key has returned',
  'includes a late draft when timing the return to a conversation with an already visible transcript',
  'counts the blocking card and waits for a usable send button even with an editor in the DOM',
  "requires both changed lines to be readable together in the open panel of the 'current' build",
  "requires both changed lines to be readable together in the open panel of the 'reference' build",
  'does not time a hidden first message or a different command as ready for review',
  'keeps focus delay, key feedback and a late driver acknowledgement separate',
  'requires the selected file and readable content in the same panel',
  'requires a decoded, visible thumbnail for the selected screenshot',
].map(title => vitestCaseId('interaction-perf-web', `instrument.perf.ts > ${title}`));

const casesPerFile = { background: 3, instrument: calibrationIds.length };

function completeCalibration({ passedIds, ambiguousIds = [] }) {
  if (!Array.isArray(ambiguousIds) || ambiguousIds.length) return false;
  if (!Array.isArray(passedIds) || passedIds.length !== calibrationIds.length) return false;
  const ids = new Set(passedIds);
  return ids.size === calibrationIds.length && calibrationIds.every(id => ids.has(id));
}

const reference = 'fba05fe11870560d3235453eb4bd5e4d0d66ae06';
const packagedReference = 'kimi-code-desktop@1.9.0';
const windowsReference = '885e1d565921212b10caebe41b8043c803e9d0e0';
const submitReference = '39d41cb5d02ed2e7d9297ba7da98bd97865019dd';
const windowsCostReference = '2d85444334677e82ecf5dd7ae6a216e0bf38fa53';

const weekly = ['web', 'desktop', 'sessions', 'windows', 'web', 'macos', 'sessions'];

export function interactionJobs(day, selection = 'scheduled') {
  if (!Number.isSafeInteger(day) || day < 0) throw new Error('Expected the UTC day from the E2E gate');
  const names = selection === 'scheduled' ? ['daily', 'packaged', weekly[day % weekly.length]] : selection === 'all' ? Object.keys(groups) : [selection];
  return names.map(name => {
    if (!Object.hasOwn(groups, name)) throw new Error(`Unknown interaction profile: ${name}`);
    return {
      name, os: name === 'windows' || name === 'packaged' ? 'windows-latest' : name === 'macos' ? 'macos-15' : 'ubuntu-latest',
      browser: name !== 'sessions' && name !== 'packaged', desktop: name === 'desktop', packaged: name === 'packaged',
      reference: name === 'windows' ? windowsReference : name === 'packaged' ? packagedReference : reference,
      ...(groups[name].includes('submit') && { submitReference }),
      ...(name === 'windows' && { costReference: windowsCostReference }),
      files: groups[name].join(' '),
    };
  });
}

function validBudget(profile, timing, over, stalls, limit) {
  const surface = profile === 'desktop' ? 'desktop' : 'web';
  const samples = [timing, over, stalls];
  if (samples.some(item => !item || !Number.isFinite(item.value) || item.labels.mode !== 'budget' ||
    item.labels.profile !== profile || item.labels.samples !== '4' || item.labels.surface !== surface ||
    !item.labels.candidate || item.labels.candidate !== timing.labels.candidate)) return false;
  if (timing.kind !== 'wallclock' || timing.unit !== 'ms' || timing.value <= 0 || timing.baseline !== limit) return false;
  if ([over, stalls].some(item => item.kind !== 'count' || item.unit !== 'samples' ||
    !Number.isInteger(item.value) || item.value < 0 || item.value > 4)) return false;
  if (over.value < 2 && timing.value >= limit) return false;
  return over.value < 3 && (limit === 1000 ? stalls.value === over.value : stalls.value <= over.value);
}

export function checkMeasurements(profile, commit, results, metrics, platform = process.platform) {
  const [{ files, costReference }] = interactionJobs(0, profile);
  if (!commit || results.suite !== 'perf' || results.platform !== platform || results.status !== 'passed') throw new Error('Missing or unsuccessful performance results');
  if (metrics.problems.length) throw new Error(metrics.problems.join('\n'));
  const expected = files.split(' ');
  const problems = [];
  for (const test of expected) {
    const records = results.files.filter(row => row.project === `interaction-perf-${profile}` && row.file === `${test}.perf.ts`);
    const [record] = records;
    if (records.length !== 1 || record.skipped || record.failed || record.passed !== (casesPerFile[test] ?? 1) ||
        (test === 'instrument' && !completeCalibration(record))) problems.push(test);
  }
  const cases = expected.filter(name => name !== 'instrument').flatMap(name => name === 'background' ? ['agents', 'output', 'command'] : [name]);
  const lines = [];
  const buildsBySurface = new Map();
  for (const name of cases) {
    const prefix = `interaction.${name}.`;
    const matches = metrics.documents.filter(doc => doc.source === 'perf' && doc.platform === platform && doc.commit === commit &&
      doc.metrics.some(item => item.name.startsWith(prefix)));
    if (matches.length !== 1) {
      problems.push(name);
      continue;
    }
    const rows = matches[0].metrics;
    if (name === 'worktree' && rows.length !== 3 * indicators.worktree.length) problems.push(name);
    if (name === 'cost') {
      const types = new Set(rows.filter(item =>
        item.name === 'interaction.cost.bytes' && item.unit === 'bytes' && item.kind === 'count' &&
        Number.isSafeInteger(item.value) && item.value > 0 && Number.isSafeInteger(item.baseline) && item.baseline > 0 &&
        item.labels.profile === profile && item.labels.costReference === costReference
      ).map(item => item.labels.type));
      if (rows.length !== 5 || !['kimi', 'openai', 'openai_responses', 'anthropic', 'google-genai'].every(type => types.has(type))) problems.push(name);
      lines.push(`${types.size} providers compared on ${platform} against ${costReference}`);
      continue;
    }
    const surface = ['terminal', 'editor', 'long', 'packaged'].includes(name) ? name : profile === 'desktop' ? 'desktop' : 'web';
    const previous = buildsBySurface.get(surface);
    const candidate = previous?.candidate ?? rows[0].labels.candidate;
    const reference = name === 'submit' ? rows[0].labels.reference : previous?.reference ?? rows[0].labels.reference;
    if (name !== 'submit') buildsBySurface.set(surface, { candidate, reference });
    if (rows.some(({ labels }) => labels.surface !== surface || labels.candidate !== candidate ||
      (name !== 'worktree' && labels.reference !== reference))) {
      problems.push(name);
    }
    if (name === 'submit') {
      if (rows.some(({ labels }) => labels.submitReference !== submitReference)) problems.push('submit reference');
      for (const key of ['main_bytes', 'prediction_bytes', 'uploaded_bytes']) {
        const items = rows.filter(item => item.name === prefix + key);
        const field = items[0];
        if (items.length !== 1 || field.kind !== 'count' || field.unit !== 'bytes' || field.labels.mode !== 'compare' ||
            field.labels.profile !== profile || field.labels.pairs !== '4' ||
            !Number.isFinite(field.value) || !Number.isFinite(field.baseline) || field.value <= 0 || field.baseline <= 0 ||
            (key === 'uploaded_bytes' ? field.value !== field.baseline : field.value - field.baseline > 1024)) {
          problems.push(prefix + key);
        }
      }
    }
    for (const indicator of indicators[name]) {
      const metric = prefix + indicator;
      const find = suffix => {
        const fields = rows.filter(row => row.name === metric + suffix);
        return fields.length === 1 ? fields[0] : undefined;
      };
      const timing = find('');
      const stalls = find('.stalls');
      if (name === 'worktree') {
        const over = find('.over');
        const limit = worktreeLimits[indicator];
        if (!validBudget(profile, timing, over, stalls, limit)) {
          problems.push(metric);
          continue;
        }
        lines.push(`${metric}: ${timing.value.toFixed(1)} ms, ${over.value}/4 at least ${limit} ms`);
        continue;
      }
      const hits = find('.hits');
      const ratio = find('.ratio');
      const delta = find('.delta');
      const fields = [timing, hits, ratio, stalls, delta];
      if (fields.some(item => !item || !Number.isFinite(item.value) || item.labels.mode !== 'compare' ||
          item.labels.profile !== profile || item.labels.pairs !== '4' || !item.labels.reference || !item.labels.candidate) ||
          timing.kind !== 'wallclock' || timing.baseline <= 0 || timing.value <= 0 || ratio.value <= 0 ||
          !Number.isInteger(hits.value) || hits.value < 0 || hits.value > 2 || !Number.isInteger(stalls.value) || stalls.value < 0 || stalls.value > 4) {
        problems.push(metric);
        continue;
      }
      const note = stalls.value ? `, ${stalls.value}/4 at least 1 s` : '';
      lines.push(`${metric}: ${timing.baseline.toFixed(1)} → ${timing.value.toFixed(1)} ms (${ratio.value.toFixed(2)}×, ${hits.value}/4 over both limits${note})`);
    }
  }
  if (problems.length) throw new Error(`Missing, incomplete or suspect interaction evidence: ${problems.join(', ')}`);
  return lines;
}

export function interactionProblems(record, documents) {
  const problems = [];
  for (const job of record.jobs) {
    const profile = /Performance \((\w+)\)$/.exec(job.name)?.[1];
    if (profile === undefined || !Object.hasOwn(groups, profile)) continue;
    if (job.conclusion !== 'success') {
      problems.push(`交互性能 ${profile} 未通过，查看对应作业和首次样本`);
      continue;
    }
    const source = `e2e-results-interaction-${profile}`;
    const results = record.results.filter(row => row.source === source);
    const platform = { windows: 'win32', packaged: 'win32', macos: 'darwin' }[profile] ?? 'linux';
    const metrics = { documents: documents.filter(doc => doc.metrics.some(item => item.labels.profile === profile)), problems: [] };
    try {
      if (results.length !== 1) throw new Error(`expected one result file, received ${results.length}`);
      checkMeasurements(profile, record.run.sha, results[0], metrics, platform);
    } catch (error) {
      problems.push(`交互性能 ${profile} 证据不完整，${error.message}`);
    }
  }
  return problems;
}

export function interactionSummary(metrics, problems = []) {
  const rows = new Map();
  for (const metric of metrics) {
    const profile = metric.labels.profile;
    if (!profile || !metric.name.startsWith('interaction.')) continue;
    const row = rows.get(profile) ?? { signals: 0, suspects: [], pauses: [], budgets: [], costs: 0 };
    const name = metric.name.split('.').slice(1, -1).join('.');
    if (metric.name.endsWith('.hits')) {
      row.signals++;
      if (metric.value >= 3) row.suspects.push(name);
    }
    if (metric.name.endsWith('.stalls') && metric.value > 0) row.pauses.push(`${name} ${metric.value}/4`);
    if (metric.name.endsWith('.over')) {
      const key = name.split('.').at(-1);
      row.budgets.push(`${name} ${metric.value}/4 (≥ ${worktreeLimits[key]} ms)`);
    }
    if (metric.name === 'interaction.cost.bytes') row.costs++;
    rows.set(profile, row);
  }
  if (!rows.size) return [];
  const lines = ['### 交互性能', '', '版本对照在同机比较四对。至少三对同时越过两条线才提示疑似回归。工作树恢复按候选四次的耗时预算单列。达到一秒的操作另列，启动、加载和整段任务也可能超过一秒。缺报见本页数据问题。', ''];
  for (const [profile, row] of rows) {
    const incomplete = problems.some(problem => problem.startsWith(`交互性能 ${profile} `));
    const status = incomplete ? '证据不完整' : '无';
    const budgets = row.budgets.length ? `恢复超预算 ${row.budgets.join('、')}。` : '';
    lines.push(`- ${profile} · ${row.signals} 个计时指标${row.costs ? `，${row.costs} 种协议的请求成本` : ''}。疑似回归 ${row.suspects.join('、') || status}。${budgets}达到一秒 ${row.pauses.join('、') || status}。`);
  }
  return [...lines, ''];
}
