import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { E2E_SURFACES, FEATURE_DIR, featureFiles, readMap, RISKS } from './checks/e2e-feature-map.mjs';
import { matchesRun } from './nightly-history.mjs';
import { recordedCases } from './test-infra/journey-history.mjs';
import { catalogCaseId } from './e2e-catalog.mjs';

export const COVERAGE_NIGHTS = 7;
const PLATFORMS = ['linux', 'win32', 'darwin'];
const PLATFORM_NAMES = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
const SURFACE_NAMES = { tui: 'TUI', desktop: 'Desktop', web: 'Web', acp: 'ACP' };
const CELL_STATES = ['covered', 'partial', 'failing', 'not_run', 'not_applicable', 'gap', 'unknown'];
const CELL_SYMBOLS = { covered: '✅', partial: '🟡', failing: '❌', not_run: '·', not_applicable: '—', gap: '✖', unknown: '?' };
const CELL_WORDS = { partial: '适用用例有通过，仍有缺报或跳过', failing: '有一晚没过', not_run: '适用用例没有实际执行结果', gap: '还没有金路径场景', unknown: '目录或执行证据不足' };
const LAYERS = ['e2e', 'lower', 'none'];
const FAILED = new Set(['failed', 'timedOut', 'interrupted']);
const LISTED = 30;

function metric(name, value, unit, kind, labels) {
  return { name, value, unit, kind, baseline: null, labels };
}

export function loadFeatureMap(root = resolve(import.meta.dirname, '..')) {
  return readMap(featureFiles(root), (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined));
}

export function loadRunMap(sha, root = resolve(import.meta.dirname, '..')) {
  const unavailable = { problems: ['无法读取目标提交的功能地图，未用当前版本替代'] };
  if (!/^[a-f0-9]{40}$/.test(sha)) return unavailable;
  const git = (...args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000,
  });
  try {
    const paths = git('ls-tree', '-r', '--name-only', sha, '--', FEATURE_DIR)
      .split('\n').filter(path => path.endsWith('.json'));
    if (!paths.length) return unavailable;
    const map = readMap(paths, file => {
      try {
        return git('show', `${sha}:${file}`);
      } catch {
        return undefined;
      }
    });
    if (!map.journeys.length || !map.scenarios.length) return unavailable;
    return { ...map, commit: sha };
  } catch {
    return unavailable;
  }
}

export function featureCoverage({ map, nights, catalog, incompleteRun }) {
  const indexed = new Set(map.scenarios.flatMap((scenario) => scenario.features));
  const features = map.features.map(({ feature }) => feature).filter((feature) => feature.flag === undefined);
  const layerOf = (feature) => (indexed.has(feature.id) ? 'e2e' : (feature.tests ?? []).length > 0 ? 'lower' : 'none');
  const known = nights.filter((night) => night.missing !== true).slice(0, COVERAGE_NIGHTS);
  const casesByFile = catalog === undefined ? undefined : Object.groupBy(catalog.cases, entry => entry.file);
  const snapshots = known.map((night, index) => ({
    night,
    byFile: night.journeyCatalog ? recordedCases(night)
      : !night.run || night.run.sha === catalog?.commit ? casesByFile : undefined,
    incomplete: index > 0 && night.execution?.complete === false,
  }));
  const journeys = map.journeys.map((journey) => ({
    id: journey.id,
    name: journey.name,
    risk: journey.risk,
    surfaces: journey.surfaces,
    ...(journey.note === undefined ? {} : { note: journey.note }),
    cells: journey.surfaces.flatMap((surface) => PLATFORMS.map((platform) => cellOf(journey, surface, platform, snapshots, casesByFile))),
    dimensionGaps: (journey.dimensions ?? []).filter((item) => item.gap !== undefined).map(({ dimension, gap }) => ({ dimension, gap })),
    dimensionLowerLayer: (journey.dimensions ?? []).filter((item) => item.lowerLayer !== undefined).map(({ dimension, lowerLayer }) => ({ dimension, ...lowerLayer })),
  }));
  const byRisk = RISKS.map((risk) => {
    const tier = features.filter((feature) => feature.risk === risk);
    return { risk, total: tier.length, ...Object.fromEntries(LAYERS.map((layer) => [layer, tier.filter((feature) => layerOf(feature) === layer).length])) };
  });
  const p0 = features.filter((feature) => feature.risk === 'P0');
  const gaps = {
    cells: journeys.filter((journey) => journey.risk === 'P0').flatMap((journey) => journey.cells.filter((cell) => cell.state !== 'covered' && cell.state !== 'not_applicable').map((cell) => ({ journey: journey.id, ...cell }))),
    untested: p0.filter((feature) => layerOf(feature) === 'none').map(({ id, feature }) => ({ id, feature })),
    dimensions: journeys.filter((journey) => journey.risk === 'P0').flatMap((journey) => journey.dimensionGaps.map((item) => ({ journey: journey.id, ...item }))),
    lowerOnly: p0.filter((feature) => layerOf(feature) === 'lower' && feature.blocked === undefined && feature.lowerLayer === undefined).map(({ id, feature }) => ({ id, feature })),
  };
  const lowerLayer = p0.filter((feature) => layerOf(feature) === 'lower' && feature.lowerLayer !== undefined).map(({ id, feature, lowerLayer: reason }) => ({ id, feature, reason }));
  const diagnostics = incompleteRun ? currentEvidence(map.journeys, incompleteRun) : [];
  return { nights: known.length, journeys, features: byRisk, gaps, lowerLayer, diagnostics, metrics: [...featureMetrics(byRisk), ...journeyMetrics(journeys, known.length)] };
}

function selection(journey, surface, platform, byFile) {
  const project = journey.projects?.[surface] ?? surface;
  const files = journey.golden.map(file => `scenarios/${file}`);
  const missing = files.some(file => !Object.hasOwn(byFile, file));
  const ids = new Set(files.flatMap(file => byFile[file] ?? [])
    .filter(entry => !Object.hasOwn(entry.platforms, platform) && entry.projects.some(option => option.project === project && option.runs))
    .map(catalogCaseId));
  return { project, files, ids, missing };
}

function nightOutcome({ night, byFile, incomplete, diagnosticPlan }, journey, surface, platform, current) {
  const runId = night.run?.id;
  const unknown = { runId, status: 'unknown', reason: 'catalog' };
  const legacy = !byFile && !night.journeyCatalog && night.historicalFiles;
  if (!byFile && !legacy) return unknown;
  const journeys = night.journeyCatalog?.journeys;
  const prior = journeys ? journeys.find(item => item.id === journey.id) : journey;
  if (!prior || !prior.surfaces.includes(surface)) return { runId, status: 'not_introduced', introducedLater: current.ids.size };
  if (!prior.golden.length) return unknown;
  const scope = legacy
    ? Object.fromEntries(current.files.filter(file => legacy.includes(file)).map(file => [file, current.byFile[file]]))
    : byFile;
  const { project, ids, missing } = selection(prior, surface, platform, scope);
  if (missing && journeys) return unknown;
  const introducedLater = [...current.ids].filter(id => !ids.has(id)).length;
  const entries = night.results.filter(r => r.platform === platform && (r.repeatEach ?? 1) === 1);
  const isTarget = entry => entry?.projectName === project && ids.has(catalogCaseId(entry));
  const sources = entries.filter(r => r.cases?.some(isTarget));
  const checkCommit = diagnosticPlan ? sources : entries;
  if (checkCommit.some(r => (r.commit || diagnosticPlan) && r.commit !== night.run?.sha)) return { ...unknown, reason: 'commit' };
  if (diagnosticPlan && sources.some(r => !matchesRun(r, night.run, diagnosticPlan.runId !== undefined)
    || !diagnosticPlan.reports.some(report => report?.source === r.source && report?.platform === platform
      && report.projects?.includes(project) && report.shard?.current === r.shard?.current && report.shard?.total === r.shard?.total))) {
    return { ...unknown, reason: 'identity' };
  }
  const relevant = sources.flatMap(r => r.cases.filter(isTarget));
  const passed = relevant.filter(entry => entry.status === 'passed').length;
  const skipped = relevant.filter(entry => entry.status === 'skipped').length;
  const unique = new Set(relevant.map(catalogCaseId)).size;
  let status;
  if (relevant.some(entry => FAILED.has(entry.status))) status = 'failed';
  else if (incomplete || relevant.length !== unique) status = 'unknown';
  else if (!ids.size) status = missing ? 'not_introduced' : 'not_applicable';
  else if (passed === ids.size) status = 'passed';
  else if (legacy) status = 'unknown';
  else status = passed ? 'partial' : 'absent';
  const result = { runId, status, expected: ids.size, passed, skipped, introducedLater };
  if (status !== 'unknown') return result;
  if (sources.some(r => !matchesRun(r, night.run))) result.reason = 'identity';
  else if (relevant.length !== unique) result.reason = 'duplicate';
  else if (legacy) result.reason = 'catalog';
  else if (!ids.size) result.reason = missing ? 'not_introduced' : 'not_applicable';
  else if (unique < ids.size) result.reason = 'missing';
  else if (skipped) result.reason = 'skipped';
  else if (passed === ids.size) result.reason = 'observed';
  else result.reason = 'invalid';
  return result;
}

function currentEvidence(journeys, { night, catalog }) {
  if (!catalog || catalog.commit !== night.run.sha || catalog.problems?.length ||
      (catalog.runId !== undefined && catalog.runId !== String(night.run.id))) return [];
  const byFile = Object.groupBy(catalog.cases, entry => entry.file);
  const rows = [];
  for (const journey of journeys) {
    if (!journey.golden?.length) continue;
    for (const surface of journey.surfaces) {
      for (const platform of PLATFORMS) {
        const current = selection(journey, surface, platform, byFile);
        if (!current.ids.size && !current.missing) continue;
        const outcome = current.missing ? { runId: night.run.id, status: 'unknown', reason: 'catalog' }
          : nightOutcome({ night, byFile, incomplete: true, diagnosticPlan: catalog }, journey, surface, platform, current);
        rows.push({ journey: journey.id, surface, platform, ...outcome });
      }
    }
  }
  return rows;
}

function cellOf(journey, surface, platform, nights, casesByFile) {
  if (!journey.golden?.length) return { surface, platform, state: 'gap', passed: 0 };
  const current = casesByFile && selection(journey, surface, platform, casesByFile);
  if (!current || current.missing) return { surface, platform, state: 'unknown', passed: 0 };
  if (!current.ids.size) return { surface, platform, state: 'not_applicable', passed: 0 };
  const history = nights.map(night => nightOutcome(night, journey, surface, platform, { ...current, byFile: casesByFile }));
  const applicableNights = history.filter(item => !['not_applicable', 'not_introduced'].includes(item.status));
  const passed = history.filter(item => item.status === 'passed').length;
  const statuses = new Set(history.map(item => item.status));
  let state;
  if (statuses.has('failed')) state = 'failing';
  else if (statuses.has('unknown')) state = 'unknown';
  else if (!passed && !statuses.has('partial')) state = 'not_run';
  else state = passed === applicableNights.length ? 'covered' : 'partial';
  return { surface, platform, state, passed, applicableNights: applicableNights.length, history };
}

function featureMetrics(byRisk) {
  return byRisk.flatMap((tier) => [
    ...LAYERS.map((layer) => metric('features.count', tier[layer], 'features', 'count', { risk: tier.risk, layer })),
    ...(tier.total === 0
      ? []
      : [
          metric('features.tested_rate', (tier.e2e + tier.lower) / tier.total, 'ratio', 'ratio', { risk: tier.risk }),
          metric('features.e2e_rate', tier.e2e / tier.total, 'ratio', 'ratio', { risk: tier.risk }),
        ]),
  ]);
}

function journeyMetrics(journeys, nights) {
  return RISKS.flatMap((risk) => {
    const cells = journeys.filter((journey) => journey.risk === risk).flatMap((journey) => journey.cells);
    const applicable = cells.filter((cell) => cell.state !== 'not_applicable');
    const covered = cells.filter((cell) => cell.state === 'covered').length;
    return [
      ...CELL_STATES.map((state) => metric('e2e.journeys.cells', cells.filter((cell) => cell.state === state).length, 'cells', 'count', { risk, state, nights: String(nights) })),
      ...(applicable.length === 0 || applicable.some(cell => cell.state === 'unknown' || cell.history?.some(item => item.status === 'unknown')) ? [] : [metric('e2e.journeys.coverage', covered / applicable.length, 'ratio', 'ratio', { risk, nights: String(nights) })]),
    ];
  });
}

function percent(part, whole) {
  return whole === 0 ? '—' : `${Math.round((part / whole) * 100)}%`;
}

function listed(items, line) {
  const shown = items.slice(0, LISTED).map(line);
  return items.length > LISTED ? [...shown, `- 还有 ${items.length - LISTED} 条，见 \`scorecard.json\` 的 \`featureCoverage\``] : shown;
}

const reasonNames = {
  observed: '目标逐项有通过记录，整晚证据不足', missing: '目标缺结果', skipped: '目标有跳过',
  failed: '目标有失败', duplicate: '目标重复', catalog: '目录无法核实', commit: '提交不符',
  identity: '运行、尝试或分片不符', invalid: '结果状态不明', not_applicable: '当晚不适用', not_introduced: '当晚未引入',
};

function scopeNotes(journeys, diagnostics = []) {
  const cells = journeys.flatMap(journey => journey.cells);
  const changed = cells.filter(cell => cell.history?.some(night => night.introducedLater > 0));
  const unknown = cells.filter(cell => cell.history?.some(night => night.status === 'unknown'));
  const evidence = [...diagnostics, ...unknown.flatMap(cell => cell.history.filter(item => item.status === 'unknown'))];
  if (!changed.length && !unknown.length && !evidence.length) return [];
  const detail = Object.entries(Object.groupBy(evidence, item => item.runId)).map(([run, items]) => {
    const groups = Object.groupBy(items, item => item.reason ?? item.status);
    const counts = Object.entries(groups).map(([reason, group]) => `${reasonNames[reason]} ${group.length} 格`);
    return `- 运行 ${run} · ${counts.join('，')}。`;
  });
  return [
    '',
    ...(changed.length ? [`- ${changed.length} 格的适用集合有变化。新增或当晚不适用的用例不算漏跑，逐晚应跑、通过和跳过数见 scorecard.json 的 history。`] : []),
    ...(evidence.length ? ['- 以下仅用于定位，不改变缺报判定和覆盖率。逐格明细见 featureCoverage 的 diagnostics（当晚）和 history（历史）。', ...detail] : []),
    ...(unknown.length ? [`- ${unknown.length} 格缺少可核实的历史目录或运行证据，该风险档暂停计算覆盖率。`] : []),
  ];
}

function notes(journeys) {
  const noted = journeys.filter((journey) => journey.note !== undefined);
  return noted.length === 0 ? [] : ['', ...noted.map((journey) => `- ${journey.id}：${journey.note}`)];
}

export function featureCoverageMarkdown(coverage) {
  const lines = [
    '## 主链路和功能覆盖',
    '',
    `旅程按各晚提交的目录核对，比较最近 ${coverage.nights} 晚有记录的常规 E2E。✅ 每晚适用用例都通过。🟡 有通过，仍有缺报或跳过。❌ 有失败。· 适用用例没有实际执行结果。— 目录中没有适用用例。✖ 还没有金路径。? 目录或执行证据不足，该风险档暂不算覆盖率。每格依次为 Linux、Windows、macOS，空格表示旅程不经过这个面。`,
    '',
    `| 旅程 | 档 | ${E2E_SURFACES.map((surface) => SURFACE_NAMES[surface]).join(' | ')} |`,
    `|---|---|${E2E_SURFACES.map(() => '---').join('|')}|`,
    ...coverage.journeys.map((journey) => {
      const cells = E2E_SURFACES.map((surface) =>
        journey.surfaces.includes(surface) ? PLATFORMS.map((platform) => CELL_SYMBOLS[journey.cells.find((cell) => cell.surface === surface && cell.platform === platform).state]).join('') : '',
      );
      return `| ${journey.id} ${journey.name} | ${journey.risk} | ${cells.join(' | ')} |`;
    }),
    ...scopeNotes(coverage.journeys, coverage.diagnostics),
    ...notes(coverage.journeys),
    '',
    '| 档 | 功能 | 有 E2E | 只在低层测 | 哪层都没测 |',
    '|---|---|---|---|---|',
    ...coverage.features.map((tier) => `| ${tier.risk} | ${tier.total} | ${tier.e2e}（${percent(tier.e2e, tier.total)}） | ${tier.lower} | ${tier.none} |`),
  ];
  const { cells, untested, dimensions, lowerOnly } = coverage.gaps;
  if (cells.length + untested.length + dimensions.length > 0) lines.push('', '### P0 的缺口');
  if (cells.length > 0) lines.push('', '旅程里没覆盖的格子：', '', ...listed(cells, (cell) => `- ${cell.journey} ${SURFACE_NAMES[cell.surface]} · ${PLATFORM_NAMES[cell.platform]}：${CELL_WORDS[cell.state]}`));
  if (untested.length > 0) lines.push('', '哪层都没测的 P0 功能：', '', ...listed(untested, (feature) => `- ${feature.id} ${feature.feature}`));
  if (dimensions.length > 0) lines.push('', '旅程的故障维度还没有场景的：', '', ...listed(dimensions, (item) => `- ${item.journey} \`${item.dimension}\`：${item.gap}`));
  if (lowerOnly.length > 0) lines.push('', `只在低层测、没有 E2E 的 P0 功能有 ${lowerOnly.length} 个，清单见 \`scorecard.json\`。`);
  const lowerDimensions = coverage.journeys.filter(journey => journey.risk === 'P0').flatMap(journey =>
    (journey.dimensionLowerLayer ?? []).map(item => ({ journey: journey.id, ...item })),
  );
  if (lowerDimensions.length > 0) lines.push('', '已有低层守卫的 P0 故障维度', '', ...listed(lowerDimensions, item => `- ${item.journey} \`${item.dimension}\`：${item.reason}（${item.tests.map(test => `\`${test}\``).join('、')}）`));
  if (coverage.lowerLayer.length > 0) lines.push('', `另有 ${coverage.lowerLayer.length} 个 P0 功能写明了在低层测就够、不需要 E2E，理由见功能地图的 \`lowerLayer\`，不算缺口。`);
  return `${lines.join('\n')}\n`;
}
