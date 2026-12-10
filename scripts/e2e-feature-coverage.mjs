import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { E2E_SURFACES, featureFiles, readMap, RISKS } from './checks/e2e-feature-map.mjs';

export const COVERAGE_NIGHTS = 7;
const PLATFORMS = ['linux', 'win32', 'darwin'];
const PLATFORM_NAMES = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
const SURFACE_NAMES = { tui: 'TUI', desktop: 'Desktop', web: 'Web', acp: 'ACP' };
const CELL_STATES = ['covered', 'partial', 'failing', 'not_run', 'not_applicable', 'gap'];
const CELL_SYMBOLS = { covered: '✅', partial: '🟡', failing: '❌', not_run: '·', not_applicable: '—', gap: '✖' };
const CELL_WORDS = { partial: '有几晚没跑', failing: '有一晚没过', not_run: '一晚都没跑', gap: '还没有金路径场景' };
const LAYERS = ['e2e', 'lower', 'none'];
const FAILED = new Set(['failed', 'timedOut', 'interrupted']);
const LISTED = 30;

function metric(name, value, unit, kind, labels) {
  return { name, value, unit, kind, baseline: null, labels };
}

export function loadFeatureMap(root = resolve(import.meta.dirname, '..')) {
  return readMap(featureFiles(root), (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : undefined));
}

export function featureCoverage({ map, nights }) {
  const indexed = new Set(map.scenarios.flatMap((scenario) => scenario.features));
  const features = map.features.map(({ feature }) => feature).filter((feature) => feature.flag === undefined);
  const layerOf = (feature) => (indexed.has(feature.id) ? 'e2e' : (feature.tests ?? []).length > 0 ? 'lower' : 'none');
  const known = nights.filter((night) => night.missing !== true).slice(0, COVERAGE_NIGHTS);
  const journeys = map.journeys.map((journey) => ({
    id: journey.id,
    name: journey.name,
    risk: journey.risk,
    surfaces: journey.surfaces,
    ...(journey.note === undefined ? {} : { note: journey.note }),
    cells: journey.surfaces.flatMap((surface) => PLATFORMS.map((platform) => cellOf(journey, surface, platform, known))),
    dimensionGaps: (journey.dimensions ?? []).filter((item) => item.gap !== undefined).map(({ dimension, gap }) => ({ dimension, gap })),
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
  return { nights: known.length, journeys, features: byRisk, gaps, lowerLayer, metrics: [...featureMetrics(byRisk), ...journeyMetrics(journeys, known.length)] };
}

function cellOf(journey, surface, platform, nights) {
  const files = (journey.golden ?? []).map((file) => `scenarios/${file}`);
  if (files.length === 0) return { surface, platform, state: 'gap', passed: 0 };
  const project = journey.projects?.[surface] ?? surface;
  const casesByNight = nights.map((night) => casesOn(night, project, platform));
  const expected = files.filter((file) => casesByNight.some((cases) => cases.some((entry) => entry.file === file)));
  const outcomes = casesByNight.map((cases) => nightOutcome(expected.map((file) => fileOutcome(cases.filter((entry) => entry.file === file)))));
  const passed = outcomes.filter((outcome) => outcome === 'passed').length;
  return { surface, platform, state: stateOf(outcomes, passed), passed };
}

function casesOn(night, project, platform) {
  return night.results
    .filter((result) => result.platform === platform)
    .flatMap((result) => result.cases ?? [])
    .filter((entry) => entry.projectName === project);
}

function fileOutcome(cases) {
  if (cases.length === 0) return 'absent';
  if (cases.some((entry) => FAILED.has(entry.status))) return 'failed';
  return cases.every((entry) => entry.status === 'skipped') ? 'skipped' : 'passed';
}

function nightOutcome(outcomes) {
  if (outcomes.includes('failed')) return 'failed';
  if (outcomes.length === 0 || outcomes.includes('absent')) return 'absent';
  return outcomes.every((outcome) => outcome === 'skipped') ? 'skipped' : 'passed';
}

function stateOf(outcomes, passed) {
  if (outcomes.includes('failed')) return 'failing';
  if (passed === 0) return outcomes.includes('skipped') ? 'not_applicable' : 'not_run';
  return passed === outcomes.length ? 'covered' : 'partial';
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
      ...(applicable.length === 0 ? [] : [metric('e2e.journeys.coverage', covered / applicable.length, 'ratio', 'ratio', { risk, nights: String(nights) })]),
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

function notes(journeys) {
  const noted = journeys.filter((journey) => journey.note !== undefined);
  return noted.length === 0 ? [] : ['', ...noted.map((journey) => `- ${journey.id}：${journey.note}`)];
}

export function featureCoverageMarkdown(coverage) {
  const lines = [
    '## 主链路和功能覆盖',
    '',
    `旅程的每一格看最近 ${coverage.nights} 晚有记录的夜跑：✅ 金路径场景每晚都跑了、都过了；🟡 跑了的几晚都过了，但有几晚没跑；❌ 有一晚没过；· 一晚都没跑；— 场景声明这个面或平台不适用；✖ 还没有金路径场景。每格三个符号依次是 Linux、Windows、macOS，空格表示这条旅程不经过这个面。`,
    '',
    `| 旅程 | 档 | ${E2E_SURFACES.map((surface) => SURFACE_NAMES[surface]).join(' | ')} |`,
    `|---|---|${E2E_SURFACES.map(() => '---').join('|')}|`,
    ...coverage.journeys.map((journey) => {
      const cells = E2E_SURFACES.map((surface) =>
        journey.surfaces.includes(surface) ? PLATFORMS.map((platform) => CELL_SYMBOLS[journey.cells.find((cell) => cell.surface === surface && cell.platform === platform).state]).join('') : '',
      );
      return `| ${journey.id} ${journey.name} | ${journey.risk} | ${cells.join(' | ')} |`;
    }),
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
  if (coverage.lowerLayer.length > 0) lines.push('', `另有 ${coverage.lowerLayer.length} 个 P0 功能写明了在低层测就够、不需要 E2E，理由见功能地图的 \`lowerLayer\`，不算缺口。`);
  return `${lines.join('\n')}\n`;
}
