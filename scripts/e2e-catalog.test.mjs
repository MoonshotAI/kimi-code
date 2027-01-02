import assert from 'node:assert/strict';
import { test } from 'node:test';

import { actionsIn, buildCatalog, projectsOf, rowsOfReadme } from './e2e-catalog.mjs';
import { reportPlan } from './test-infra/plan.mjs';

const CONFIG = [
  "    { name: 'tui', testMatch: [...SCENARIOS], use: { surface: 'tui' } },",
  "    { name: 'tui-kitty', use: { surface: 'tui', variant: 'kitty-keyboard' } },",
  "    { name: 'acp', use: { surface: 'acp' } },",
].join('\n');

const README = ['# 审批', '', '## 用例', '', '| 场景 | 保障什么 | 来源 | 改动须知 |', '|---|---|---|---|', '| `new-session-asks-again` | 新会话重新问 | #5423 | 契约：批准不跨会话 |'].join('\n');

function listed(annotations, projects = ['tui', 'tui-kitty', 'acp']) {
  return {
    suites: [
      {
        file: 'scenarios/approval/new-session-asks-again.spec.ts',
        specs: [{ title: 'asks again', file: 'support/scenario.ts', line: 1388, tests: projects.map((projectName) => ({ projectName, annotations })) }],
      },
    ],
    errors: [],
  };
}

function catalogOf(list) {
  return buildCatalog({
    list,
    projects: projectsOf(CONFIG),
    actionsOf: () => ['approve', 'send'],
    rowsOf: (folder) => (folder === 'scenarios/approval' ? rowsOfReadme(README) : new Map()),
    scenarioFeatures: new Map([['approval/new-session-asks-again.spec.ts', ['A01']]]),
    journeys: [{ id: 'J9', golden: ['approval/new-session-asks-again.spec.ts'] }, { id: 'J1', golden: [], dimensions: [{ scenarios: ['other.spec.ts'] }] }],
    commit: 'abc',
    generatedAt: '2026-12-09T00:00:00.000Z',
  });
}

await test('reads the projects with their surface and variant from the Playwright config', () => {
  assert.deepEqual(projectsOf(CONFIG), [
    { name: 'tui', surface: 'tui', variant: null },
    { name: 'tui-kitty', surface: 'tui', variant: 'kitty-keyboard' },
    { name: 'acp', surface: 'acp', variant: null },
  ]);
});

await test('every Web shard includes the HTTP smoke project in the nightly report plan', () => {
  const plan = reportPlan();
  for (const platform of ['linux', 'win32', 'darwin']) {
    const web = plan.filter(report => report.platform === platform && report.projects.includes('web'));
    assert.ok(web.length > 0, platform);
    for (const report of web) assert.ok(report.projects.includes('web-insecure'), report.source);
  }
  assert.ok(!reportPlan({ macos: false }).some(report => report.platform === 'darwin'));
});

await test('kimi -p runs on Linux, Windows and macOS, with and without the self-tests', () => {
  for (const selfTests of [true, false]) {
    const platforms = reportPlan({ selfTests }).filter(report => report.projects.includes('print')).map(report => report.platform);
    assert.deepEqual(new Set(platforms), new Set(['darwin', 'linux', 'win32']));
  }
});

await test('the WebKit smoke set is part of the nightly report plan and of no other', () => {
  assert.deepEqual(reportPlan().filter(report => report.projects.includes('web-webkit')).map(({ source, platform, projects }) => ({ source, platform, projects })), [
    { source: 'e2e-results-webkit', platform: 'linux', projects: ['web-webkit'] },
  ]);
  assert.ok(!reportPlan({ selfTests: false }).some(report => report.projects.includes('web-webkit')));
});

await test('gives a scenario its line, intent, features and journeys, and the projects it runs on', () => {
  const catalog = catalogOf(listed([{ type: 'defined at', description: 'scenarios/approval/new-session-asks-again.spec.ts:5' }]));
  assert.deepEqual(catalog.problems, []);
  assert.deepEqual(catalog.cases, [
    {
      id: 'approval/new-session-asks-again.spec.ts › asks again',
      kind: 'scenario',
      file: 'scenarios/approval/new-session-asks-again.spec.ts',
      line: 5,
      title: 'asks again',
      intent: '新会话重新问',
      source: '#5423',
      notes: '契约：批准不跨会话',
      features: ['A01'],
      journeys: ['J9'],
      actions: ['approve', 'send'],
      projects: [
        { project: 'tui', runs: true },
        { project: 'tui-kitty', runs: true },
        { project: 'acp', runs: true },
      ],
      platforms: {},
    },
  ]);
});

await test('lists each action a scenario calls on the product once', () => {
  assert.deepEqual(actionsIn("await product.send('a');\nawait product.approve();\nawait product.send('b');\nmodel.script(say('c'));"), ['approve', 'send']);
});

await test('marks the projects a scenario leaves out, with the reason, and the platforms it leaves out', () => {
  const [entry] = catalogOf(
    listed([
      { type: 'not run on surface', description: 'acp: no terminal: here' },
      { type: 'not run on variant', description: 'kitty-keyboard: the keys differ' },
      { type: 'not run on platform', description: 'win32: no clipboard' },
    ]),
  ).cases;
  assert.deepEqual(entry.projects, [
    { project: 'tui', runs: true },
    { project: 'tui-kitty', runs: false, reason: 'the keys differ' },
    { project: 'acp', runs: false, reason: 'no terminal: here' },
  ]);
  assert.deepEqual(entry.platforms, { win32: 'no clipboard' });
});

await test('reports a scenario missing from its README and the errors Playwright gave while listing', () => {
  const list = listed([]);
  list.suites[0].file = 'scenarios/approval/unlisted.spec.ts';
  list.errors = [{ message: 'SyntaxError: x\n  at y' }];
  assert.deepEqual(catalogOf(list).problems, ['playwright --list: SyntaxError: x', 'approval/unlisted.spec.ts › asks again: the scenario has no row in the case table of scenarios/approval/README.md']);
});
