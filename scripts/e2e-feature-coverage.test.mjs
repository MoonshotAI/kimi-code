import assert from 'node:assert/strict';
import { test } from 'node:test';

import { featureCoverage, featureCoverageMarkdown, loadFeatureMap } from './e2e-feature-coverage.mjs';
import { scorecard } from './nightly-scorecard.mjs';

const GOLDEN = 'conversation/first-reply.spec.ts';

function catalogEntry(file, title = 'replies', platforms = {}) {
  return { file: `scenarios/${file}`, title, kind: 'scenario', platforms, projects: ['tui', 'web', 'web-insecure'].map(project => ({ project, runs: true })) };
}

const CATALOG = { commit: 'abc', cases: [catalogEntry(GOLDEN)] };

function feature(id, risk, extra = {}) {
  return { file: 'tests/e2e/feature-map/features/test.json', feature: { id, feature: `功能 ${id}`, surfaces: ['tui'], risk, ...extra } };
}

function map({ golden = [GOLDEN] } = {}) {
  return {
    features: [
      feature('T01', 'P0'),
      feature('T02', 'P0', { tests: ['apps/kimi-code/test/a.test.ts'] }),
      feature('T03', 'P0'),
      feature('T04', 'P2', { flag: 'tower' }),
      feature('T05', 'P1', { tests: ['apps/kimi-code/test/b.test.ts'] }),
    ],
    scenarios: [{ file: GOLDEN, features: ['T01'] }],
    journeys: [
      {
        id: 'J1',
        name: '拿到第一条回复',
        risk: 'P0',
        surfaces: ['tui', 'web'],
        golden,
        features: ['T01'],
        dimensions: [
          { dimension: 'restart', scenarios: [GOLDEN] },
          { dimension: 'two-clients', gap: '还没有两个客户端的场景' },
        ],
      },
    ],
    problems: [],
  };
}

function night(cases) {
  return { run: { id: 1, sha: 'abc', createdAt: '2026-12-08T20:07:00Z' }, jobs: [], results: cases.map(([platform, projectName, status]) => ({ platform, cases: [{ projectName, file: `scenarios/${GOLDEN}`, title: 'replies', status }] })) };
}

const NIGHTS = [
  night([
    ['linux', 'tui', 'passed'],
    ['win32', 'tui', 'passed'],
    ['linux', 'web', 'passed'],
    ['win32', 'web', 'skipped'],
  ]),
  { missing: true, run: { id: 2 } },
  night([
    ['linux', 'tui', 'passed'],
    ['linux', 'web', 'failed'],
    ['win32', 'web', 'skipped'],
  ]),
];

function states(coverage) {
  return Object.fromEntries(coverage.journeys[0].cells.map((cell) => [`${cell.surface} ${cell.platform}`, cell.state]));
}

await test('marks each journey cell from the golden scenario results of the recorded nights', () => {
  const coverage = featureCoverage({ catalog: CATALOG, map: map(), nights: NIGHTS });
  assert.equal(coverage.nights, 2);
  assert.deepEqual(states(coverage), {
    'tui linux': 'covered',
    'tui win32': 'partial',
    'tui darwin': 'not_run',
    'web linux': 'failing',
    'web win32': 'not_run',
    'web darwin': 'not_run',
  });
  const ratio = coverage.metrics.find((entry) => entry.name === 'e2e.journeys.coverage' && entry.labels.risk === 'P0');
  assert.equal(ratio.value, 1 / 6);
});

await test('keeps golden scenarios that never appear in the results in the coverage denominator', () => {
  const second = 'files/read-and-edit.spec.ts';
  const twoGolden = map({ golden: [GOLDEN, second] });
  const catalog = { ...CATALOG, cases: [catalogEntry(GOLDEN, GOLDEN), catalogEntry(second, second)] };
  const ran = (files) => ({ results: [{ platform: 'linux', cases: files.map(file => ({ projectName: 'tui', file: `scenarios/${file}`, title: file, status: 'passed' })) }] });
  const coverage = featureCoverage({ catalog, map: twoGolden, nights: [ran([GOLDEN]), ran([GOLDEN]), ran([GOLDEN, second])] });
  assert.equal(states(coverage)['tui linux'], 'partial');
  assert.equal(coverage.journeys[0].cells.find(cell => cell.surface === 'tui' && cell.platform === 'linux').passed, 1);
  assert.equal(states(featureCoverage({ catalog, map: twoGolden, nights: [ran([GOLDEN]), ran([GOLDEN])] }))['tui linux'], 'partial');
});

await test('requires every applicable case within a golden file and honors declared exclusions', () => {
  const catalog = { ...CATALOG, cases: [catalogEntry(GOLDEN), catalogEntry(GOLDEN, 'second', { win32: 'Linux and macOS only' })] };
  const record = night([['linux', 'tui', 'passed'], ['win32', 'tui', 'passed']]);
  record.results[0].cases.push({ projectName: 'tui', file: `scenarios/${GOLDEN}`, title: 'second', status: 'skipped' });
  const coverage = featureCoverage({ catalog, map: map(), nights: [record] });
  assert.equal(states(coverage)['tui linux'], 'partial');
  assert.equal(states(coverage)['tui win32'], 'covered');
  const excluded = { ...catalog, cases: [catalogEntry(GOLDEN, 'replies', { win32: 'Linux and macOS only' })] };
  assert.equal(states(featureCoverage({ catalog: excluded, map: map(), nights: [record] }))['tui win32'], 'not_applicable');
});

await test('marks unverified cells and withholds the ratio when a golden file is missing from the catalog', () => {
  const coverage = featureCoverage({ catalog: CATALOG, map: map({ golden: [GOLDEN, 'missing.spec.ts'] }), nights: NIGHTS });
  assert.equal(states(coverage)['tui linux'], 'unknown');
  assert.ok(!coverage.metrics.some(entry => entry.name === 'e2e.journeys.coverage'));
});

await test('drops the cells of a journey to gaps when its golden scenario leaves the index', () => {
  const coverage = featureCoverage({ catalog: CATALOG, map: map({ golden: [] }), nights: NIGHTS });
  assert.deepEqual(new Set(Object.values(states(coverage))), new Set(['gap']));
  assert.equal(coverage.metrics.find((entry) => entry.name === 'e2e.journeys.coverage' && entry.labels.risk === 'P0').value, 0);
  assert.equal(coverage.gaps.cells.length, 6);
});

await test('counts features by the layer that tests them and leaves flagged features out', () => {
  const coverage = featureCoverage({ catalog: CATALOG, map: map(), nights: NIGHTS });
  assert.deepEqual(coverage.features, [
    { risk: 'P0', total: 3, e2e: 1, lower: 1, none: 1 },
    { risk: 'P1', total: 1, e2e: 0, lower: 1, none: 0 },
    { risk: 'P2', total: 0, e2e: 0, lower: 0, none: 0 },
  ]);
  assert.deepEqual(coverage.gaps.untested, [{ id: 'T03', feature: '功能 T03' }]);
  assert.deepEqual(coverage.gaps.lowerOnly, [{ id: 'T02', feature: '功能 T02' }]);
  assert.deepEqual(coverage.gaps.dimensions, [{ journey: 'J1', dimension: 'two-clients', gap: '还没有两个客户端的场景' }]);
});

await test('lists a P0 feature whose lower layer is enough apart from the gaps, with its reason', () => {
  const marked = map();
  marked.features[1].feature.lowerLayer = '只有外部客户端用，由协议层测试守';
  const coverage = featureCoverage({ catalog: CATALOG, map: marked, nights: NIGHTS });
  assert.deepEqual(coverage.gaps.lowerOnly, []);
  assert.deepEqual(coverage.lowerLayer, [{ id: 'T02', feature: '功能 T02', reason: '只有外部客户端用，由协议层测试守' }]);
  assert.deepEqual(coverage.features[0], { risk: 'P0', total: 3, e2e: 1, lower: 1, none: 1 });
  assert.match(featureCoverageMarkdown(coverage), /另有 1 个 P0 功能写明了在低层测就够/);
  assert.doesNotMatch(featureCoverageMarkdown(featureCoverage({ catalog: CATALOG, map: map(), nights: NIGHTS })), /另有/);
});

await test('reports lower-layer journey evidence without counting it as a P0 gap', () => {
  const marked = map();
  const lowerLayer = { reason: '由协议层测试守', tests: ['tests/scenarios/two-clients.test.ts'] };
  marked.journeys[0].dimensions[1] = { dimension: 'two-clients', lowerLayer };
  const coverage = featureCoverage({ catalog: CATALOG, map: marked, nights: NIGHTS });
  assert.deepEqual(coverage.journeys[0].dimensionLowerLayer, [{ dimension: 'two-clients', ...lowerLayer }]);
  assert.deepEqual(coverage.gaps.dimensions, []);
  assert.match(featureCoverageMarkdown(coverage), /已有低层守卫的 P0 故障维度[\s\S]*tests\/scenarios\/two-clients\.test\.ts/);
});

await test('looks at no more than seven recorded nights', () => {
  const failedLongAgo = night([['linux', 'tui', 'failed']]);
  const passed = night([['linux', 'tui', 'passed']]);
  const coverage = featureCoverage({ catalog: CATALOG, map: map(), nights: [...Array.from({ length: 7 }, () => passed), failedLongAgo] });
  assert.equal(coverage.nights, 7);
  assert.equal(states(coverage)['tui linux'], 'covered');
});

await test('writes the journey table with the Linux, Windows and macOS symbols of each surface', () => {
  const markdown = featureCoverageMarkdown(featureCoverage({ catalog: CATALOG, map: map(), nights: NIGHTS }));
  assert.match(markdown, /\| 旅程 \| 档 \| TUI \| Desktop \| Web \| ACP \|\n\|---\|---\|---\|---\|---\|---\|\n\| J1 拿到第一条回复 \| P0 \| ✅🟡· \| {2}\| ❌·· \| {2}\|/);
  assert.match(markdown, /- J1 Web · Linux：有一晚没过/);
  assert.match(markdown, /- T03 功能 T03/);
  assert.match(markdown, /- J1 `two-clients`：还没有两个客户端的场景/);
});

await test('reads a surface from the Playwright project the journey names for it and prints the journey note', () => {
  const lan = map();
  lan.journeys[0].surfaces = ['web'];
  lan.journeys[0].projects = { web: 'web-insecure' };
  lan.journeys[0].note = '从别的设备经局域网地址打开 Web';
  const nights = [
    night([
      ['linux', 'web', 'failed'],
      ['linux', 'web-insecure', 'passed'],
    ]),
  ];
  const coverage = featureCoverage({ catalog: CATALOG, map: lan, nights });
  assert.equal(states(coverage)['web linux'], 'covered');
  assert.equal(states(featureCoverage({ catalog: CATALOG, map: map(), nights }))['web linux'], 'failing');
  assert.match(featureCoverageMarkdown(coverage), /\| J1 拿到第一条回复 \| P0 \| {2}\| {2}\| ✅·· \| {2}\|\n\n- J1：从别的设备经局域网地址打开 Web\n/);
});

await test('scores journeys with the regular E2E results only, not the repeat runs', () => {
  const record = night([['linux', 'tui', 'passed']]);
  record.results.push({ platform: 'linux', repeatEach: 3, cases: [{ projectName: 'tui', file: `scenarios/${GOLDEN}`, title: 'replies', status: 'failed' }] });
  const card = scorecard({ record, history: [], featureMap: map(), catalog: CATALOG });
  assert.equal(card.featureCoverage.journeys[0].cells.find((cell) => cell.surface === 'tui' && cell.platform === 'linux').state, 'covered');
  assert.ok(card.metrics.some((entry) => entry.name === 'features.count' && entry.labels.risk === 'P0' && entry.labels.layer === 'none' && entry.value === 1));
});

await test('the scorecard ignores a missing or different-commit catalog', () => {
  const record = night([['linux', 'tui', 'passed']]);
  for (const catalog of [undefined, { ...CATALOG, commit: 'different' }]) {
    const card = scorecard({ record, history: [], featureMap: map(), catalog });
    assert.equal(states(card.featureCoverage)['tui linux'], 'unknown');
    assert.ok(card.problems.some(problem => problem.includes('用例目录')));
    assert.ok(!card.metrics.some(entry => entry.name === 'e2e.journeys.coverage'));
  }
});

await test('reads the map that is checked in', () => {
  const loaded = loadFeatureMap();
  assert.deepEqual(loaded.problems, []);
  assert.ok(loaded.features.length > 0);
});
