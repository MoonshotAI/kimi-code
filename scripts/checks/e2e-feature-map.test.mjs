import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMAND_TABLES, CONFIG_MANIFEST } from './e2e-cache-sources.mjs';
import {
  GENERIC_VERBS,
  LANES_FILE,
  RECORD_FILE,
  RECORD_SETUP_FILE,
  VERBS_FILE,
  codeEntries,
  layoutProblems,
  mapLayout,
  mapProblems,
  playwrightProjects,
  readMap,
  recordSetupKeys,
  verbSurfaces,
} from './e2e-feature-map.mjs';

const lines = (...rows) => rows.join('\n');
const byText = (a, b) => a.localeCompare(b);
const [TUI, APP, ACP] = COMMAND_TABLES.map(({ file }) => file);
const CLI = 'apps/kimi-code/src/cli/commands.ts';
const EDITOR_CALLS = 'packages/acp-server/src/acp-client.ts';

const repo = {
  [TUI]: lines('export const BUILTIN_SLASH_COMMANDS: readonly SlashCommand[] = [', "  { name: 'model', aliases: ['m'] },", "  { name: 'compact' },", '];'),
  [APP]: "export const SLASH_COMMANDS = [{ name: '/new' }, { name: '/compact' }];",
  [ACP]: "export const ACP_BUILTIN_SLASH_COMMANDS = ['status'];",
  'apps/desktop/src/renderer/lib/settingsTabs.ts': lines('export const SETTINGS_TABS: readonly SettingsTabDef[] = [', "  { id: 'general', labelKey: 'settings.tabs.general', icon: 'sliders' },", '];'),
  'packages/agent-core-v2/src/session/agentLifecycle/profile/profiles.ts': lines('const AGENT_TOOLS = [', "  'Read',", "  'Bash',", '  ...TOWER_MAIN_EXECUTION_TOOL_NAMES,', "  'mcp__*',", '] as const;'),
  'packages/agent-core-v2/src/features/skill/catalog/builtin/builtin.ts': lines('export const BUILTIN_SKILLS: readonly SkillDefinition[] = [', '  MCP_CONFIG_SKILL,', '];'),
  [CONFIG_MANIFEST]: lines('# Index (1 sections · 1 overlay(s))', '#   providers                src/features/providerCatalog/config/configSection.ts', '#   (overlay)                env'),
  'packages/acp-server/src/server.ts': lines(
    "const SET_SESSION_MODEL_METHOD = 'session/set_model';",
    'return app',
    '  .onRequest(methods.agent.initialize, async (ctx) => server.initialize(ctx.params))',
    '  .onNotification(methods.agent.session.cancel, async (ctx) => server.cancel(ctx.params))',
    '  .onRequest(SET_SESSION_MODEL_METHOD, parseParams, async (ctx) => server.setModel(ctx.params));',
  ),
  'packages/kap-server/schema/contract.txt': lines(
    'GET /api/v1/sessions param query:cwd: string optional',
    'GET /api/v1/sessions: operation',
    'HEAD /api/v1/hosts/{id}/proxy: operation',
    'ws client message pong.type: const "pong"',
    'ws client message pong: object',
  ),
  'packages/agent-core-v2/src/features/tower/tower.ts': "export const TOWER_FLAG_ID = 'tower';",
  'packages/agent-core-v2/src/features/tower/flag.ts': lines(
    'export const towerFlag: FlagDefinitionInput = {',
    '  id: TOWER_FLAG_ID,',
    "  title: 'Tower mode',",
    '};',
    '',
    'registerFlagDefinition(towerFlag);',
  ),
  'packages/kap-server/src/notify/flag.ts': lines('const notifyFlag = {', "  id: 'notify_user',", '};', '', 'registerFlagDefinition(notifyFlag);'),
  [EDITOR_CALLS]: lines(
    'return {',
    '  sessionUpdate: (params) => client.notify(methods.client.session.update, params),',
    '  readTextFile: (params) => client.request(methods.client.fs.readTextFile, params),',
    '};',
  ),
  [CLI]: lines(
    "import { Command, Option } from 'commander';",
    "const program = new Command('kimi').version('1.0.0');",
    "program.option('-m, --model <model>', 'Model for this run').option('--rc, --remote-control', 'Let another client drive the session');",
    "program.addOption(new Option('--debug-dump').hideHelp());",
    "program.command('vis').option('--port <port>', 'Port to listen on');",
    "const server = program.command('server', { hidden: true }).option('--open', 'Open the browser');",
    "server.command('kill');",
  ),
  [VERBS_FILE]: lines(
    "export const SURFACES = ['tui', 'acp', 'desktop', 'web'] as const;",
    'export const VERBS = {',
    '  send: { on: SURFACES, checksInterface: false },',
    '  switchModel: {',
    "    on: ['tui', 'desktop', 'web'],",
    "    absentBecause: { acp: 'An editor only picks among the models the agent offers.' },",
    '    checksInterface: false,',
    '  },',
    "  pinSession: { on: ['desktop', 'web'], checksInterface: false },",
    ...[...GENERIC_VERBS].filter((verb) => verb !== 'send').map((verb) => `  ${verb}: { on: SURFACES, checksInterface: true },`),
    '};',
  ),
  [RECORD_SETUP_FILE]: lines(
    'const data: RecordData = {',
    '  steps: this.stepRequests,',
    '  setup: {',
    '    workspace: Object.keys(options.workspace ?? {}),',
    '    config: plainValue(options.config ?? null),',
    '    mcp: plainValue(Object.fromEntries(Object.entries(options.mcp ?? {}).map(([name, server]) => [name, { ...server }]))),',
    "    kimiAccount: options.kimiAccount === undefined ? null : 'signed in',",
    '    configEdits: [...this.configEdits],',
    '  },',
    '  disk,',
    '};',
  ),
  [LANES_FILE]: "export const BUILT_IN_LANES = ['main', 'subagent', 'compaction', 'side'] as const;",
  [RECORD_FILE]: "const SETTLED: ReadonlySet<string> = new Set(['finished', 'aborted', 'cut', 'failed']);",
};
const files = Object.keys(repo);
const readText = (file) => repo[file];

const ALL_ENTRIES = [
  'tui-command:model',
  'tui-command:compact',
  'app-command:new',
  'app-command:compact',
  'acp-command:status',
  'settings-tab:general',
  'tool:Read',
  'tool:Bash',
  'skill:MCP_CONFIG_SKILL',
  'config:providers',
  'acp-method:initialize',
  'acp-method:session.cancel',
  'acp-method:session/set_model',
  'acp-client:session.update',
  'acp-client:fs.readTextFile',
  'kap:GET /api/v1/sessions',
  'kap:HEAD /api/v1/hosts/{id}/proxy',
  'kap-ws:pong',
  'flag:tower',
  'flag:notify_user',
  'cli:vis',
  'cli:--model',
  'cli:--remote-control',
  'cli:--port',
  'cli:--version',
];

function feature(id, overrides = {}) {
  return { file: 'tests/e2e/feature-map/features/test.json', feature: { id, feature: `功能 ${id}`, surfaces: ['tui'], risk: 'P1', ...overrides } };
}

const SPECS = ['conversation/first-reply.spec.ts', 'model/switch.spec.ts'];
const PROJECTS = new Map([
  ['tui', 'tui'],
  ['web', 'web'],
  ['web-insecure', 'web'],
]);

function validMap() {
  return {
    features: [
      feature('T01', { surfaces: ['tui', 'cli'], sources: ['tui-command:model', 'cli:--model', 'verb:switchModel'], tests: ['apps/kimi-code/test/model.test.ts'] }),
      feature('T02', {
        surfaces: ['tui', 'desktop', 'web', 'acp', 'cli', 'kap'],
        sources: [...ALL_ENTRIES.filter((key) => key !== 'tui-command:model' && !key.startsWith('flag:')), 'verb:pinSession', 'setup:mcp', 'setup:config.providers', 'lane:compaction', 'request:failed'],
      }),
      feature('X01', { sources: ['flag:tower'], flag: 'tower', risk: 'P2' }),
      feature('X02', { sources: ['flag:notify_user'], flag: 'notify_user', risk: 'P2' }),
    ],
    scenarios: [
      { file: 'conversation/first-reply.spec.ts', features: ['T02'] },
      { file: 'model/switch.spec.ts', features: ['T01'] },
    ],
    journeys: [
      {
        id: 'J1',
        name: '第一次启动拿到回复',
        risk: 'P0',
        surfaces: ['tui', 'web'],
        golden: ['conversation/first-reply.spec.ts'],
        features: ['T02'],
        dimensions: [
          { dimension: 'old-session', gap: '没有旧版本写下的数据' },
          { dimension: 'restart', scenarios: ['model/switch.spec.ts'] },
          { dimension: 'mid-turn-event', notApplicable: '第一条回复之前没有别的事件' },
          { dimension: 'cancel-undo-compact', gap: '还没有场景覆盖' },
          { dimension: 'two-clients', notApplicable: '只有一个客户端' },
          { dimension: 'windows-text', gap: '还没有场景覆盖' },
          { dimension: 'bad-config', gap: '还没有场景覆盖' },
        ],
      },
    ],
    stages: [{ id: 'chat', name: '对话' }],
    capabilities: [
      { id: 'switch-model', name: '切换模型', stage: 'chat', features: ['T01'] },
      { id: 'first-reply', name: '拿到第一条回复', stage: 'chat', features: ['T02'] },
    ],
  };
}

function problemsOf(map, projects = PROJECTS, texts = repo) {
  const { entries, cli, verbs, run } = codeEntries(Object.keys(texts), (file) => texts[file]);
  return mapProblems({ map, entries, cli, verbs, run, specs: SPECS, exists: (file) => file === 'apps/kimi-code/test/model.test.ts', projects });
}

await test('reads every kind of entry point from the code, the way the product registers it', () => {
  const { entries, problems } = codeEntries(files, readText);
  assert.deepEqual(problems, []);
  assert.deepEqual(
    entries.map((item) => item.key).toSorted(byText),
    ALL_ENTRIES.toSorted(byText),
  );
});

await test('reports a table it cannot read instead of reading it as empty', () => {
  const broken = { ...repo, 'packages/agent-core-v2/src/session/agentLifecycle/profile/profiles.ts': "const AGENT_TOOLS = [readTool(), 'Bash'];" };
  const { problems } = codeEntries(files, (file) => broken[file]);
  assert.deepEqual(problems, ['cannot read AGENT_TOOLS in packages/agent-core-v2/src/session/agentLifecycle/profile/profiles.ts']);
});

await test('reports a list spread into the tool table that it cannot read, and a known spread whose stand-in entry point is gone', () => {
  const profiles = 'packages/agent-core-v2/src/session/agentLifecycle/profile/profiles.ts';
  const spread = { ...repo, [profiles]: lines('const AGENT_TOOLS = [', "  'Read',", '  ...TOWER_MAIN_EXECUTION_TOOL_NAMES,', '  ...BROWSER_TOOL_NAMES,', '] as const;') };
  const unread = codeEntries(files, (file) => spread[file]).problems;
  assert.equal(unread.length, 1);
  assert.match(unread[0], /^AGENT_TOOLS in packages\/agent-core-v2\/src\/session\/agentLifecycle\/profile\/profiles\.ts spreads BROWSER_TOOL_NAMES, which this check cannot read/);
  const flagless = files.filter((file) => file !== 'packages/agent-core-v2/src/features/tower/flag.ts');
  assert.deepEqual(codeEntries(flagless, readText).problems, ['TOOL_SPREADS lets TOWER_MAIN_EXECUTION_TOOL_NAMES in AGENT_TOOLS stand for flag:tower, which is no longer an entry point in the code']);
});

await test('reads CLI commands and options the way commander registers them, and leaves hidden ones out of the entry points', () => {
  const { entries, cli } = codeEntries(files, readText);
  assert.deepEqual(
    entries.filter((item) => item.key.startsWith('cli:')).map(({ key, where, aliases }) => [key, where, aliases]),
    [
      ['cli:vis', CLI, ['vis']],
      ['cli:--model', CLI, ['--model']],
      ['cli:--remote-control', CLI, ['--rc', '--remote-control']],
      ['cli:--port', CLI, ['--port']],
      ['cli:--version', CLI, ['--version']],
    ],
  );
  assert.deepEqual([...cli].toSorted(byText), ['--debug-dump', '--model', '--open', '--port', '--rc', '--remote-control', '--version', 'kill', 'server', 'vis'].toSorted(byText));
  const unlisted = { ...repo, [CLI]: repo[CLI].replace("server.command('kill');", '') };
  assert.deepEqual(codeEntries(Object.keys(unlisted), (file) => unlisted[file]).problems, ['CLI_UNDER_HIDDEN in scripts/checks/e2e-feature-map.mjs lists kill, which the CLI no longer defines; remove it']);
});

await test('reports editor calls, a CLI or a verb table it cannot find instead of reading them as empty', () => {
  const bare = Object.fromEntries(Object.entries(repo).filter(([file]) => ![EDITOR_CALLS, CLI, VERBS_FILE].includes(file)));
  assert.deepEqual(codeEntries(Object.keys(bare), (file) => bare[file]).problems, [
    'cannot find any methods.client call in packages/acp-server/src',
    'cannot find any commander command or option in apps/kimi-code/src',
    'CLI_UNDER_HIDDEN in scripts/checks/e2e-feature-map.mjs lists kill, which the CLI no longer defines; remove it',
    'CLI_UNDER_HIDDEN in scripts/checks/e2e-feature-map.mjs lists --open, which the CLI no longer defines; remove it',
    `cannot read VERBS and SURFACES in ${VERBS_FILE}`,
  ]);
});

await test('reads the surfaces each E2E verb runs on from the verb table', () => {
  const verbs = verbSurfaces(repo[VERBS_FILE]);
  assert.deepEqual(verbs.get('send'), ['tui', 'acp', 'desktop', 'web']);
  assert.deepEqual(verbs.get('switchModel'), ['tui', 'desktop', 'web']);
  assert.deepEqual(verbs.get('pinSession'), ['desktop', 'web']);
  assert.equal(verbs.size, GENERIC_VERBS.size + 2);
  assert.equal(verbSurfaces(repo[VERBS_FILE].replace("on: ['desktop', 'web']", 'on: APP_SURFACES')).get('pinSession'), undefined);
  assert.equal(verbSurfaces(repo[VERBS_FILE].replace(/export const SURFACES.*\n/, '')), undefined);
  assert.equal(verbSurfaces(undefined), undefined);
});

await test('reads the scenario options, model lanes and request states a run record keeps', () => {
  const { run, problems } = codeEntries(files, readText);
  assert.deepEqual(problems, []);
  assert.deepEqual([...run.setup], ['workspace', 'config', 'mcp', 'kimiAccount', 'configEdits']);
  assert.deepEqual([...run.lanes], ['main', 'subagent', 'compaction', 'side']);
  assert.deepEqual([...run.states], ['finished', 'aborted', 'cut', 'failed']);
  assert.equal(recordSetupKeys('const data = { steps: [] };'), undefined);
  const bare = Object.fromEntries(Object.entries(repo).filter(([file]) => ![RECORD_SETUP_FILE, LANES_FILE, RECORD_FILE].includes(file)));
  assert.deepEqual(codeEntries(Object.keys(bare), (file) => bare[file]).problems, [
    `cannot read the setup a run record keeps in ${RECORD_SETUP_FILE}`,
    `cannot read BUILT_IN_LANES in ${LANES_FILE}`,
    `cannot read the request states a run record keeps (SETTLED) in ${RECORD_FILE}`,
  ]);
});

await test('accepts a map where every entry point has a feature and every scenario is indexed', () => {
  assert.deepEqual(problemsOf(validMap()), []);
});

await test('names a new slash command that has no feature, and a source that left the code', () => {
  const map = validMap();
  map.features[0].feature.sources = ['tui-command:models', 'verb:switchModel'];
  assert.deepEqual(problemsOf(map), [
    'T01: source tui-command:models is no longer in the code; remove it or correct its name',
    'tui-command:model (from apps/kimi-code/src/tui/commands/registry.ts) has no feature in tests/e2e/feature-map/features: add one with "sources": ["tui-command:model"], and leave "tests" empty if nothing tests it yet',
  ]);
});

await test('rejects a source of an unknown kind and tests that do not exist', () => {
  const map = validMap();
  map.features[0].feature.sources = ['tui-command:model', 'cli:--model', 'verb:switchModel', 'slash:model'];
  map.features[0].feature.tests = ['apps/kimi-code/test/gone.test.ts', 'tests/e2e/scenarios/model/switch.spec.ts'];
  assert.deepEqual(problemsOf(map), [
    `T01: source slash:model is not one of tui-command, app-command, acp-command, settings-tab, tool, skill, config, acp-method, acp-client, kap, kap-ws, flag, cli, verb, setup, lane, request`,
    'T01: tests lists apps/kimi-code/test/gone.test.ts, which does not exist',
    'T01: tests lists tests/e2e/scenarios/model/switch.spec.ts; E2E scenarios are linked to features in tests/e2e/feature-map/scenarios.json',
  ]);
});

await test('checks each word of a cli: source against what the CLI defines, hidden or not, and lets either long name of an option claim it', () => {
  const map = validMap();
  const sources = map.features[1].feature.sources;
  map.features[1].feature.sources = [...sources.map((key) => (key === 'cli:--remote-control' ? 'cli:--rc' : key)), 'cli:server --open'];
  assert.deepEqual(problemsOf(map), []);
  map.features[1].feature.sources = sources.map((key) => (key === 'cli:vis' ? 'cli:vis --nope' : key));
  assert.deepEqual(problemsOf(map), ['T02: source cli:vis --nope names --nope, which the CLI in apps/kimi-code/src no longer defines; remove it or correct its name']);
  map.features[1].feature.sources = sources.filter((key) => key !== 'cli:vis');
  assert.deepEqual(problemsOf(map), [
    `cli:vis (from ${CLI}) has no feature in tests/e2e/feature-map/features: add one with "sources": ["cli:vis"], and leave "tests" empty if nothing tests it yet`,
  ]);
});

await test('requires a feature to list the surface each of its entry points belongs to', () => {
  const map = validMap();
  map.features[0].feature.surfaces = ['tui'];
  map.features[1].feature.surfaces = ['tui', 'desktop', 'acp', 'cli'];
  assert.deepEqual(problemsOf(map), [
    'T01: source cli:--model is an entry point of cli, but surfaces lists tui',
    'T02: source kap:GET /api/v1/sessions is an entry point of kap, but surfaces lists tui, desktop, acp, cli',
    'T02: source kap:HEAD /api/v1/hosts/{id}/proxy is an entry point of kap, but surfaces lists tui, desktop, acp, cli',
    'T02: source kap-ws:pong is an entry point of kap, but surfaces lists tui, desktop, acp, cli',
  ]);
});

await test('checks verb: sources against the E2E verbs and the surfaces each verb runs on', () => {
  const map = validMap();
  map.features[0].feature.sources = ['tui-command:model', 'cli:--model', 'verb:switchModel', 'verb:pinSession', 'verb:flyAway'];
  assert.deepEqual(problemsOf(map), [
    'T01: source verb:pinSession names a verb that runs on desktop, web, but surfaces lists tui, cli; name a verb that runs on one of them (cli features run on tui and print in E2E)',
    `T01: source verb:flyAway is not a verb in ${VERBS_FILE}; verb sources name the E2E verbs that exercise the feature`,
  ]);
  map.features[0].feature.sources = ['tui-command:model', 'cli:--model', 'verb:switchModel', 'verb:pinSession'];
  map.features[0].feature.surfaces = ['tui', 'cli', 'web'];
  assert.deepEqual(problemsOf(map), []);
  const unread = { ...repo, [VERBS_FILE]: repo[VERBS_FILE].replace("on: ['desktop', 'web']", 'on: APP_SURFACES') };
  assert.deepEqual(problemsOf(map, PROJECTS, unread), [
    `T01: cannot read the surfaces of the verb pinSession in ${VERBS_FILE}; its on must be SURFACES or a list of surface names`,
    `T02: cannot read the surfaces of the verb pinSession in ${VERBS_FILE}; its on must be SURFACES or a list of surface names`,
  ]);
});

await test('requires every E2E verb to belong to a feature unless it is generic, and keeps generic verbs out of the sources', () => {
  const map = validMap();
  map.features[1].feature.sources = map.features[1].feature.sources.filter((key) => key !== 'verb:pinSession');
  map.features[0].feature.sources = [...map.features[0].feature.sources, 'verb:send'];
  assert.deepEqual(problemsOf(map), [
    'T01: source verb:send is a generic verb that scenarios of every kind use, so it cannot tell whether a scenario exercises this feature; name a verb specific to it',
    `verb pinSession in ${VERBS_FILE} is in no feature's sources: add verb:pinSession to the feature it exercises, or add it to GENERIC_VERBS in scripts/checks/e2e-feature-map.mjs if scenarios of every kind use it to send or check`,
  ]);
  const shorter = { ...repo, [VERBS_FILE]: repo[VERBS_FILE].replace(/^ {2}submit: .*\n/m, '') };
  assert.deepEqual(codeEntries(Object.keys(shorter), (file) => shorter[file]).problems, [
    `GENERIC_VERBS in scripts/checks/e2e-feature-map.mjs lists submit, which is not a verb in ${VERBS_FILE}; remove it`,
  ]);
});

await test('checks setup:, lane: and request: sources against what a run record keeps', () => {
  const map = validMap();
  map.features[0].feature.sources = [
    'tui-command:model',
    'cli:--model',
    'verb:switchModel',
    'setup:configEdits',
    'setup:clock',
    'setup:config.colors',
    'lane:subagent',
    'lane:title',
    'lane:main',
    'request:cut',
    'request:pending',
    'request:finished',
  ];
  assert.deepEqual(problemsOf(map), [
    'T01: source setup:clock is not a scenario option a run record keeps (workspace, config, mcp, kimiAccount, configEdits); use config.<section> for a config section the scenario writes',
    `T01: source setup:config.colors names colors, which is not a config section in ${CONFIG_MANIFEST}`,
    `T01: source lane:title is not one of the model lanes in ${LANES_FILE}: main, subagent, compaction, side`,
    'T01: source lane:main holds for every scenario, so it cannot tell whether a scenario exercises this feature',
    `T01: source request:pending is not one of the request states a run record keeps in ${RECORD_FILE}: finished, aborted, cut, failed`,
    'T01: source request:finished holds for every scenario, so it cannot tell whether a scenario exercises this feature',
  ]);
});

await test('finds a scenario that is not indexed, an index entry without a file and an unknown feature id', () => {
  const map = validMap();
  map.scenarios[1] = { file: 'model/renamed.spec.ts', features: ['T09'] };
  assert.deepEqual(problemsOf(map), [
    'tests/e2e/feature-map/scenarios.json lists model/renamed.spec.ts, but tests/e2e/scenarios/model/renamed.spec.ts does not exist',
    'tests/e2e/feature-map/scenarios.json: model/renamed.spec.ts: feature T09 is not in tests/e2e/feature-map/features',
    'tests/e2e/scenarios/model/switch.spec.ts is not in tests/e2e/feature-map/scenarios.json: add it with the ids of the features it covers',
    'tests/e2e/feature-map/journeys.json: J1: dimension restart names model/switch.spec.ts, which is not in tests/e2e/feature-map/scenarios.json',
  ]);
});

await test('checks that journeys name indexed golden scenarios and say how each dimension is covered', () => {
  const map = validMap();
  map.journeys[0].golden = ['conversation/missing.spec.ts'];
  map.journeys[0].surfaces = ['tui', 'kap'];
  map.journeys[0].dimensions = [
    ...map.journeys[0].dimensions.filter((item) => item.dimension !== 'restart' && item.dimension !== 'two-clients'),
    { dimension: 'restart' },
    { dimension: 'reboot', gap: '没有' },
    { dimension: 'two-clients', gap: '没有', notApplicable: '只有一个客户端' },
  ];
  assert.deepEqual(problemsOf(map), [
    'tests/e2e/feature-map/journeys.json: J1: surfaces: kap is not one of tui, desktop, web, acp',
    'tests/e2e/feature-map/journeys.json: J1: golden scenario conversation/missing.spec.ts is not in tests/e2e/feature-map/scenarios.json',
    'tests/e2e/feature-map/journeys.json: J1: dimension restart needs scenarios, a gap, notApplicable, or lowerLayer',
    'tests/e2e/feature-map/journeys.json: J1: dimension must be one of old-session, restart, mid-turn-event, cancel-undo-compact, two-clients, windows-text, bad-config',
    'tests/e2e/feature-map/journeys.json: J1: dimension two-clients must use only one of scenarios, gap, notApplicable and lowerLayer',
  ]);
});

await test('accepts lower-layer coverage of a journey dimension only with a reason and existing lower-layer tests', () => {
  const map = validMap();
  const dimension = map.journeys[0].dimensions.find(item => item.dimension === 'bad-config');
  delete dimension.gap;
  dimension.lowerLayer = { reason: '由配置解析测试守', tests: ['apps/kimi-code/test/model.test.ts'] };
  assert.deepEqual(problemsOf(map), []);
  dimension.lowerLayer = { reason: '', tests: ['tests/e2e/scenarios/model/switch.spec.ts', 'missing.test.ts'] };
  const where = 'tests/e2e/feature-map/journeys.json: J1: dimension bad-config lowerLayer';
  assert.deepEqual(problemsOf(map), [
    `${where} must explain why the lower layer is enough`,
    `${where}: tests lists tests/e2e/scenarios/model/switch.spec.ts; E2E scenarios are linked to features in tests/e2e/feature-map/scenarios.json`,
    `${where}: tests lists missing.test.ts, which does not exist`,
  ]);
});

await test('requires a P0 journey to say how each of the seven dimensions is covered, and lets other journeys list some', () => {
  const map = validMap();
  map.journeys[0].dimensions = map.journeys[0].dimensions.filter((item) => item.dimension === 'restart' || item.dimension === 'bad-config');
  assert.deepEqual(problemsOf(map), [
    'tests/e2e/feature-map/journeys.json: J1: a P0 journey lists every dimension; add old-session, mid-turn-event, cancel-undo-compact, two-clients, windows-text with scenarios, a gap, notApplicable or lowerLayer',
  ]);
  delete map.journeys[0].dimensions;
  assert.equal(problemsOf(map).length, 1);
  map.journeys[0].risk = 'P1';
  assert.deepEqual(problemsOf(map), []);
});

await test('rejects fields the map does not define and a flag that is not registered', () => {
  const map = validMap();
  map.features[2].feature.flag = 'towers';
  map.features[3].feature.owner = 'someone';
  assert.deepEqual(problemsOf(map), [
    'X01: flag towers is not a registered experimental flag',
    'X02: unknown field owner (allowed: id, feature, surfaces, risk, sources, tests, flag, blocked, lowerLayer, note)',
  ]);
});

await test('accepts lowerLayer only on a feature that names its lower-layer tests, is not blocked and no scenario covers', () => {
  const map = validMap();
  map.features.push(feature('T03', { tests: ['apps/kimi-code/test/model.test.ts'], lowerLayer: '外部客户端才调这个路由，由协议层测试守' }));
  map.capabilities[0].features.push('T03');
  assert.deepEqual(problemsOf(map), []);
  map.features.push(feature('T04', { lowerLayer: '低层就够' }), feature('T05', { tests: ['apps/kimi-code/test/model.test.ts'], blocked: '要系统辅助技术', lowerLayer: '低层就够' }), feature('T06', { lowerLayer: ' ' }));
  map.capabilities[0].features.push('T04', 'T05', 'T06');
  map.features[0].feature.lowerLayer = '低层就够';
  assert.deepEqual(problemsOf(map), [
    'T01: has lowerLayer, but a scenario in tests/e2e/feature-map/scenarios.json covers it; drop lowerLayer',
    'T04: lowerLayer says the lower layer is enough, so tests must list the lower-layer tests that guard it',
    'T05: has both blocked and lowerLayer; blocked means E2E cannot build it, lowerLayer means E2E is not the right layer, so keep the one that holds',
    'T06: lowerLayer must be a non-empty string when present',
    'T06: lowerLayer says the lower layer is enough, so tests must list the lower-layer tests that guard it',
  ]);
});

await test('reports a feature file that is not JSON instead of skipping it', () => {
  const texts = { 'tests/e2e/feature-map/features/tui.json': '{"features": [', 'tests/e2e/feature-map/scenarios.json': '{"scenarios": []}' };
  const { problems } = readMap(['tests/e2e/feature-map/features/tui.json'], (file) => texts[file]);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^tests\/e2e\/feature-map\/features\/tui\.json is not valid JSON: /);
  assert.equal(problems[1], 'tests/e2e/feature-map/journeys.json is missing');
  assert.equal(problems[2], 'tests/e2e/feature-map/capabilities.json is missing');
});

await test('reads the stages and capabilities lists and names the one a capability file is missing', () => {
  const texts = {
    'tests/e2e/feature-map/scenarios.json': '{"scenarios": []}',
    'tests/e2e/feature-map/journeys.json': '{"journeys": []}',
    'tests/e2e/feature-map/capabilities.json': '{"stages": [{"id": "chat", "name": "对话"}]}',
  };
  const map = readMap([], (file) => texts[file]);
  assert.deepEqual(map.problems, ['tests/e2e/feature-map/capabilities.json must be an object with a "capabilities" list']);
  assert.deepEqual([map.stages, map.capabilities], [[], []]);
  texts['tests/e2e/feature-map/capabilities.json'] = '{"stages": [{"id": "chat", "name": "对话"}], "capabilities": [{"id": "send", "name": "发消息", "stage": "chat", "features": ["T01"]}]}';
  const complete = readMap([], (file) => texts[file]);
  assert.deepEqual(complete.problems, []);
  assert.deepEqual(complete.stages, [{ id: 'chat', name: '对话' }]);
  assert.deepEqual(complete.capabilities.map((capability) => capability.id), ['send']);
});

await test('puts every feature users reach outside an experimental flag in exactly one capability', () => {
  const map = validMap();
  map.features.push(feature('K01', { surfaces: ['kap'] }), feature('T03', { surfaces: ['desktop', 'kap'] }));
  map.capabilities[0].features = ['T01', 'T02', 'X01', 'K01', 'T09', 'T01'];
  const file = 'tests/e2e/feature-map/capabilities.json';
  assert.deepEqual(problemsOf(map), [
    `${file}: switch-model: features lists the same value twice`,
    `${file}: switch-model: feature X01 is behind the experimental flag tower; add it once the flag is removed`,
    `${file}: switch-model: feature K01 is only reachable over KAP; capabilities group what users do in tui, desktop, web, acp, cli`,
    `${file}: switch-model: feature T09 is not in tests/e2e/feature-map/features`,
    `${file}: first-reply: feature T02 is already in switch-model; a feature belongs to one capability`,
    `T03 (功能 T03) is in no capability: add its id to the capability in ${file} that it belongs to, or add a capability for it`,
  ]);
});

await test('checks capability and stage ids, names, fields and stage references', () => {
  const map = validMap();
  map.stages.push({ id: 'chat', name: '重复' }, { id: 'Later', name: ' ' }, { id: 'unused', name: '没人用', note: '多余' });
  map.capabilities.push({ id: 'switch-model', name: '', stage: 'nowhere', features: [] }, { id: 'send_message', name: '发消息', stage: 'chat', features: 'T02', owner: 'someone' });
  const file = 'tests/e2e/feature-map/capabilities.json';
  assert.deepEqual(problemsOf(map), [
    `${file}: stage chat is listed more than once`,
    `${file}: stage Later: id must be lowercase words joined by hyphens, like first-run`,
    `${file}: stage Later: name must say what part of using the product the stage covers`,
    `${file}: stage unused: unknown field note (allowed: id, name)`,
    `${file}: capability switch-model is listed more than once`,
    `${file}: switch-model: name must say what the user can do`,
    `${file}: switch-model: stage nowhere is not one of the stages in ${file}`,
    `${file}: switch-model: features must list the ids of the features that make up this capability`,
    `${file}: send_message: unknown field owner (allowed: id, name, stage, features)`,
    `${file}: send_message: id must be lowercase words joined by hyphens, like switch-model`,
    `${file}: send_message: features must list the ids of the features that make up this capability`,
    `${file}: stage unused has no capability`,
  ]);
});

await test('reads each Playwright project and the surface it runs on from the config', () => {
  const config = lines(
    '  projects: [',
    "    { name: 'tui', testMatch: [...SCENARIOS, 'surfaces/tui-*.spec.ts'], use: { surface: 'tui' } },",
    "    { name: 'desktop', use: { surface: 'desktop' }, workers: process.env['E2E_HEADED'] === '1' ? 1 : 2 },",
    "    { name: 'web-insecure', testMatch: INSECURE_ORIGIN_SMOKE, use: { surface: 'web', variant: 'insecure-origin' } },",
    '  ],',
  );
  assert.deepEqual(
    playwrightProjects(config),
    new Map([
      ['tui', 'tui'],
      ['desktop', 'desktop'],
      ['web-insecure', 'web'],
    ]),
  );
  assert.equal(playwrightProjects('export default defineConfig({});'), undefined);
  assert.equal(playwrightProjects(undefined), undefined);
});

await test('checks that a journey reads each surface from a Playwright project on that surface', () => {
  const map = validMap();
  map.journeys[0].projects = { web: 'web-insecure' };
  assert.deepEqual(problemsOf(map), []);
  map.journeys[0].projects = { web: 'tui', acp: 'acp', tui: 'tui-kitty' };
  assert.deepEqual(problemsOf(map), [
    'tests/e2e/feature-map/journeys.json: J1: projects maps web to tui, which is not a Playwright project on that surface in tests/e2e/playwright.config.ts',
    "tests/e2e/feature-map/journeys.json: J1: projects names acp, which is not one of the journey's surfaces",
    'tests/e2e/feature-map/journeys.json: J1: projects maps tui to tui-kitty, which is not a Playwright project on that surface in tests/e2e/playwright.config.ts',
  ]);
  map.journeys[0].projects = ['web-insecure'];
  map.journeys[0].note = ' ';
  assert.deepEqual(problemsOf(map), [
    'tests/e2e/feature-map/journeys.json: J1: projects must map a surface to the Playwright project whose results its cells read',
    'tests/e2e/feature-map/journeys.json: J1: note must be a non-empty string when present',
  ]);
});

await test('reports a journey that names projects when the Playwright config cannot be read', () => {
  const map = validMap();
  map.journeys[0].projects = { web: 'web-insecure' };
  const { entries, cli, verbs, run } = codeEntries(files, readText);
  assert.deepEqual(mapProblems({ map, entries, cli, verbs, run, specs: SPECS, exists: () => true, projects: undefined }), [
    'tests/e2e/feature-map/journeys.json: J1: cannot read the Playwright projects in tests/e2e/playwright.config.ts',
  ]);
});

await test('lays out feature and scenario files one entry per line in field order, and journeys as indented JSON', () => {
  const features = { features: [{ note: '只读', id: 'T01', feature: '切换模型', surfaces: ['tui'], risk: 'P1', sources: ['tui-command:model'] }] };
  assert.equal(
    mapLayout('tests/e2e/feature-map/features/tui.json', features),
    '{\n  "features": [\n    {"id": "T01", "feature": "切换模型", "surfaces": ["tui"], "risk": "P1", "sources": ["tui-command:model"], "note": "只读"}\n  ]\n}\n',
  );
  assert.equal(mapLayout('tests/e2e/feature-map/scenarios.json', { scenarios: [] }), '{\n  "scenarios": []\n}\n');
  const journeys = { journeys: [{ id: 'J1', golden: ['conversation/first-reply.spec.ts'] }] };
  assert.equal(mapLayout('tests/e2e/feature-map/journeys.json', journeys), `${JSON.stringify(journeys, null, 2)}\n`);
  const capabilities = { capabilities: [{ features: ['T01'], stage: 'chat', name: '切换模型', id: 'switch-model' }], stages: [{ name: '对话', id: 'chat' }] };
  assert.equal(
    mapLayout('tests/e2e/feature-map/capabilities.json', capabilities),
    '{\n  "stages": [\n    {"id": "chat", "name": "对话"}\n  ],\n  "capabilities": [\n    {"id": "switch-model", "name": "切换模型", "stage": "chat", "features": ["T01"]}\n  ]\n}\n',
  );
  assert.equal(mapLayout('tests/e2e/feature-map/capabilities.json', { stages: [], capabilities: [] }), '{\n  "stages": [],\n  "capabilities": []\n}\n');
});

await test('names a map file that is not in its layout and accepts one that is', () => {
  const scenarios = lines('{', '  "scenarios": [', '    {"file": "model/switch.spec.ts", "features": ["T01"]}', '  ]', '}', '');
  const journeys = lines('{', '  "journeys": []', '}', '');
  const layoutOf = (scenarioText) => layoutProblems(readMap([], (file) => (file === 'tests/e2e/feature-map/scenarios.json' ? scenarioText : journeys)).documents);
  assert.deepEqual(layoutOf(scenarios), []);
  assert.deepEqual(layoutOf(`${JSON.stringify(JSON.parse(scenarios), null, 2)}\n`), [
    "tests/e2e/feature-map/scenarios.json is not in the map's layout (one entry per line): run node scripts/checks/e2e-feature-map.mjs --write",
  ]);
});
