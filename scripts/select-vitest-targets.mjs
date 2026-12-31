import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const MAX_SHARDS = 5;
export const SHARD_COST_MS = 1_700_000;

export const RUN_ALL = [
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^vitest\.config\.ts$/,
  /^tsconfig[^/]*\.json$/,
  /^\.npmrc$/,
  /^\.nvmrc$/,
  /^build\//,
  /^patches\//,
  /^scripts\/vitest-[^/]+$/,
  /^scripts\/select-vitest-targets\.mjs$/,
  /^\.github\/workflows\/ci\.yml$/,
];

export const NO_VITEST = [
  /^\.agents\//,
  /^contributing\/skills\/.*\.md$/,
  /^\.changeset\//,
  /^\.github\//,
  /^\.husky\//,
  /^release-notes\//,
  /^scripts\//,
  /^skills\//,
  /^tests\/[^/]+\.(?:md|yaml)$/,
  /^[^/]+\.md$/,
  /^(?:LICENSE|Makefile|flake\.nix|flake\.lock)$/,
  /^\.(?:editorconfig|env\.example|gitattributes|gitignore|oxfmtrc\.json|oxlintrc\.json|oxlintrc\.ratchet\.json)$/,
];

export const UNDECLARED_READS = [
  { from: /^tests\/e2e\/feature-map\/features\/[^/]+\.json$/, tests: 'apps/kimi-code/test/cli/feature-map.test.ts' },
  ...['nightlyReport', 'nightlySeeds', 'recovery'].map(name => ({
    from: /^scripts\/e2e-nightly-notify\.mjs$/,
    tests: `packages/agent-core-v2/test/integration/conversation/randomSequences/${name}.test.ts`,
  })),
  { from: /^tests\/scenarios\/support\/perf-stats\.ts$/, tests: 'apps/desktop/tests/perf/interaction/compare.test.ts' },
  { from: /^(?:packages\/|apps\/desktop\/src\/)/, tests: 'apps/desktop/tests/renderer/core/shortcutKeySources.test.ts' },
  { from: /^(?:packages\/|apps\/kimi-code\/src\/)/, tests: 'apps/desktop/tests/renderer/app/' },
  { from: /^tests\/scenarios\/recordings\//, tests: 'apps/desktop/tests/renderer/core/replay/' },
  { from: /^tests\/scenarios\/capabilities\//, tests: 'packages/acp-server/test/kap-parity.test.ts' },
  { from: /^packages\/agent-core-v2\/docs\//, tests: 'apps/vis/web/test/renderers.test.ts' },
  { from: /^packages\/kap-server\/src\//, tests: 'packages/agent-core-v2/test/environment/architectureBoundaries.test.ts' },
  { from: /^packages\/kap-server\/src\/services\/plugins\/pluginBridgeRuntime\.ts$/, tests: 'apps/desktop/tests/renderer/client/uiPluginHost.test.ts' },
  { from: /^packages\/kap-server\/src\/services\/plugins\/pluginBridgeRuntime\.ts$/, tests: 'apps/desktop/tests/renderer/client/uiPluginLifecycle.test.ts' },
  { from: /^packages\/kap-server\/src\/services\/plugins\/pluginBridgeRuntime\.ts$/, tests: 'apps/desktop/tests/renderer/client/uiPluginRequests.test.ts' },
  { from: /^packages\/kap-server\/src\/services\/plugins\/pluginBridgeRuntime\.ts$/, tests: 'apps/desktop/tests/renderer/client/uiPluginSessions.test.ts' },
  { from: /^packages\/kap-server\/src\/services\/plugins\/pluginBridgeRuntime\.ts$/, tests: 'apps/desktop/tests/renderer/client/uiPluginSelectionAndToast.test.ts' },
  { from: /^packages\/kap-server\/src\/services\/plugins\/pluginBridgeRuntime\.ts$/, tests: 'apps/desktop/tests/renderer/features/pluginDynamicProviderSelector.test.ts' },
  { from: /^scripts\/checks\/check-wire-v1x-boundary\.mjs$/, tests: 'packages/agent-core-v2/test/lint/wire-v1x-boundary.test.ts' },
  { from: /^packages\/kap-server\/schema\/asyncapi\.json$/, tests: 'apps/desktop/tests/renderer/core/api.test.ts' },
  { from: /^skills\/create-kimi-plugin\//, tests: 'packages/agent-core-v2/test/features/skill/catalog/builtinSkillSource.test.ts' },
  { from: /^skills\/create-kimi-plugin\//, tests: 'packages/agent-core-v2/test/features/plugin/agent/pluginValidateKcClassesAndScaffold.test.ts' },
  { from: /^skills\/create-kimi-plugin\//, tests: 'packages/agent-core-v2/test/features/plugin/app/uiPlugins.test.ts' },
];

const SCENARIO_TOOLS = /^(?:packages\/testkit\/src\/|tests\/scenarios\/(?!.*\.(?:test\.ts|md)$))/;
const CLI_OUTSIDE_TUI = /^(?:packages\/testkit\/src\/|apps\/kimi-code\/(?!(?:src|test)\/tui\/|.*\.md$))/;
const SESSION_LOCK = /^packages\/agent-core-v2\/src\/persistence\/(?:backends\/node-fs|interface)\/sessionLock/;

export const AFTER_MERGE = [
  { test: 'tests/scenarios/process-cleanup.test.ts', unless: [SCENARIO_TOOLS, /^packages\/agent-core-v2\/src\/(?:features\/(?:mcp|task)|mcpCore|os)\//] },
  { test: 'tests/scenarios/prompt-cache.test.ts', unless: [SCENARIO_TOOLS, /^packages\/agent-core-v2\/src\/(?:agent\/(?:contextMemory|prompt)|features\/(?:compaction|reminder))\//] },
  { test: 'tests/scenarios/two-clients.test.ts', unless: [SCENARIO_TOOLS, /^packages\/kap-server\/src\/(?:routes|transport)\//, SESSION_LOCK, /^packages\/agent-core-v2\/src\/app\/sessionTakeover\//, /^packages\/agent-core-v2\/src\/kap\/operations\//] },
  { test: 'tests/scenarios/providers.test.ts', unless: [SCENARIO_TOOLS, /^packages\/(?:core\/src\/llm|agent-core-v2\/src\/features\/providerCatalog)\//] },
  { test: 'tests/scenarios/session-lifecycle.test.ts', unless: [SCENARIO_TOOLS, /^packages\/agent-core-v2\/src\/features\/compaction\//] },
  { test: 'tests/scenarios/compaction-cache-recovery.test.ts', unless: [SCENARIO_TOOLS, /^packages\/agent-core-v2\/src\/features\/compaction\//] },
  { test: 'tests/scenarios/concurrent-file-writes.test.ts', unless: [SCENARIO_TOOLS, /^packages\/kap-server\/src\/(?:routes\/|services\/writableHostFiles\.ts$)/] },
  { test: 'tests/scenarios/swarm-mode.test.ts', unless: [SCENARIO_TOOLS, /^packages\/agent-core-v2\/src\/features\/swarm\//] },
  { test: 'apps/kimi-code/test/cli/print-mcp-start.test.ts', unless: [CLI_OUTSIDE_TUI, /^packages\/agent-core-v2\/src\/(?:features\/mcp|mcpCore)\//] },
  { test: 'apps/kimi-code/test/cli/print-background-config.test.ts', unless: [CLI_OUTSIDE_TUI, /^packages\/agent-core-v2\/src\/features\/task\//] },
  { test: 'apps/kimi-code/test/cli/print-sessions.test.ts', unless: [CLI_OUTSIDE_TUI, SESSION_LOCK, /^packages\/agent-core-v2\/src\/app\/session/] },
  { test: 'apps/kimi-code/test/cli/web/foreground-shutdown.test.ts', unless: [CLI_OUTSIDE_TUI, /^packages\/kap-server\/src\/(?:start|instanceRegistry)\.ts$/] },
];

export const SECOND_TUI_RUN = {
  project: 'cli-tui-dom',
  tests: 'apps/kimi-code/test/tui/',
  unless: [/^packages\/pi-tui\//, /^apps\/kimi-code\/(?:(?:src|test)\/tui\/|test\/setup|vitest\.)/],
};

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const TEST_FILE = /\.(?:test|e2e|integration)\.[cm]?tsx?$/;

export function workspacePatterns(yaml) {
  const patterns = [];
  let inPackages = false;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages || /^\s*(?:#.*)?$/.test(line)) continue;
    const item = /^\s+-\s+['"]?([^'"#\s]+)['"]?/.exec(line);
    if (item === null) break;
    patterns.push(item[1]);
  }
  return patterns;
}

export function dependentsOf(manifests) {
  const dirByName = new Map(Object.entries(manifests).map(([dir, manifest]) => [manifest.name, dir]));
  const dependents = new Map(Object.keys(manifests).map(dir => [dir, new Set()]));
  for (const [dir, manifest] of Object.entries(manifests)) {
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(manifest[field] ?? {})) {
        const dependency = dirByName.get(name);
        if (dependency !== undefined && dependency !== dir) dependents.get(dependency).add(dir);
      }
    }
  }
  return dependents;
}

export function selectTargets({ changed, dependents }) {
  const packageDirs = [...dependents.keys()].toSorted((a, b) => b.length - a.length);
  const changedDirs = new Set();
  const targets = new Set();
  for (const path of new Set(changed)) {
    if (RUN_ALL.some(pattern => pattern.test(path))) return { mode: 'all', targets: [], reason: `${path} affects every test` };
    for (const read of UNDECLARED_READS) if (read.from.test(path)) targets.add(read.tests);
    const dir = packageDirs.find(candidate => path.startsWith(`${candidate}/`));
    if (dir !== undefined) changedDirs.add(dir);
    else if (!NO_VITEST.some(pattern => pattern.test(path))) {
      return { mode: 'all', targets: [], reason: `${path} is outside the workspace packages and not known to be test-free` };
    }
  }
  const queue = [...changedDirs];
  while (queue.length > 0) {
    for (const dependent of dependents.get(queue.pop()) ?? []) {
      if (changedDirs.has(dependent)) continue;
      changedDirs.add(dependent);
      queue.push(dependent);
    }
  }
  for (const dir of changedDirs) targets.add(`${dir}/`);
  const sorted = [...targets].toSorted((a, b) => a.localeCompare(b));
  const covered = sorted.filter(target => !sorted.some(other => other !== target && other.endsWith('/') && target.startsWith(other)));
  return { mode: covered.length === 0 ? 'none' : 'some', targets: covered, reason: `${changed.length} changed file(s)` };
}

export function leftForMain(changed) {
  const touched = patterns => changed.some(path => patterns.some(pattern => pattern.test(path)));
  return {
    tests: AFTER_MERGE.filter(({ test, unless }) => !changed.includes(test) && !touched(unless)).map(({ test }) => test),
    tuiOnce: !touched(SECOND_TUI_RUN.unless),
  };
}

export function withoutTests(target, leftOut, entriesOf) {
  if (leftOut.includes(target)) return [];
  if (!target.endsWith('/') || !leftOut.some(test => test.startsWith(target))) return [target];
  return entriesOf(target).flatMap(entry => withoutTests(`${target}${entry}`, leftOut, entriesOf));
}

export function shardCount(costMs) {
  if (costMs === 0) return 0;
  return Math.min(MAX_SHARDS, Math.ceil(costMs / SHARD_COST_MS));
}

export function costOf(files, dirs, timings, tuiOnce) {
  const listed = new Map();
  for (const [key, ms] of Object.entries(timings.files)) {
    const [project, path] = [key.slice(0, key.indexOf(' ')), key.slice(key.indexOf(' ') + 1)];
    const second = project === SECOND_TUI_RUN.project ? 'second' : 'first';
    listed.set(`${second} ${path}`, Math.max(ms, listed.get(`${second} ${path}`) ?? 0));
  }
  let sum = 0;
  for (const file of files) {
    const dir = dirs.find(candidate => file.startsWith(`${candidate}/`));
    const path = dir === undefined ? file : file.slice(dir.length + 1);
    sum += listed.get(`first ${path}`) ?? timings.defaultMs;
    if (!tuiOnce && file.startsWith(SECOND_TUI_RUN.tests)) sum += listed.get(`second ${path}`) ?? timings.defaultMs;
  }
  return sum;
}

export function readManifests(root) {
  const manifests = {};
  for (const pattern of workspacePatterns(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))) {
    if (pattern.startsWith('!')) continue;
    const dirs = pattern.endsWith('/*')
      ? readdirSync(join(root, pattern.slice(0, -2)), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => `${pattern.slice(0, -2)}/${entry.name}`)
      : [pattern];
    for (const dir of dirs) {
      const manifest = join(root, dir, 'package.json');
      if (existsSync(manifest)) manifests[dir] = JSON.parse(readFileSync(manifest, 'utf8'));
    }
  }
  return manifests;
}

function entriesIn(root, dir) {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .filter(entry => entry.name !== 'node_modules' && (entry.isDirectory() || TEST_FILE.test(entry.name)))
    .map(entry => (entry.isDirectory() ? `${entry.name}/` : entry.name));
}

function testFilesIn(root, target) {
  if (!existsSync(join(root, target))) return [];
  if (!statSync(join(root, target)).isDirectory()) return TEST_FILE.test(target) ? [target] : [];
  return entriesIn(root, target).flatMap(entry => testFilesIn(root, `${target}${entry}`));
}

function changedFiles(root) {
  const diff = spawnSync('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (diff.status !== 0) return undefined;
  return diff.stdout.split('\n').map(line => line.trim()).filter(Boolean);
}

function plan(root, pullRequest) {
  const all = { mode: 'all', shards: MAX_SHARDS, targets: [], leftOut: [] };
  if (!pullRequest) return { ...all, reason: 'not a pull request' };
  const changed = changedFiles(root);
  if (changed === undefined) return { ...all, reason: 'could not diff the merge commit against its base' };
  const manifests = readManifests(root);
  const selection = selectTargets({ changed, dependents: dependentsOf(manifests) });
  if (selection.mode === 'all') return { ...all, reason: selection.reason };
  const left = leftForMain(changed);
  const found = selection.targets.flatMap(target => withoutTests(target, left.tests, dir => entriesIn(root, dir)))
    .map(target => ({ target, files: testFilesIn(root, target) })).filter(entry => entry.files.length > 0);
  const targets = found.map(entry => entry.target);
  if (targets.some(target => /\s/.test(target))) return { ...all, reason: 'a selected path contains whitespace' };
  const files = found.flatMap(entry => entry.files);
  const reached = path => selection.targets.some(target => path.startsWith(target));
  const tuiOnce = left.tuiOnce && reached(SECOND_TUI_RUN.tests);
  const dirs = Object.keys(manifests).toSorted((x, y) => y.length - x.length);
  const timings = JSON.parse(readFileSync(join(root, 'scripts/vitest-timings.json'), 'utf8'));
  const cost = costOf(files, dirs, timings, tuiOnce);
  return {
    mode: files.length === 0 ? 'none' : 'some',
    shards: shardCount(cost),
    targets: selection.targets,
    filters: targets,
    projects: tuiOnce ? `--project=!${SECOND_TUI_RUN.project}` : '',
    leftOut: [...left.tests.filter(reached), ...(tuiOnce ? [`${SECOND_TUI_RUN.tests} (${SECOND_TUI_RUN.project})`] : [])],
    reason: `${selection.reason}, ${files.length} test file(s) selected`,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      'pull-request': { type: 'boolean', default: false },
      summary: { type: 'boolean', default: false },
    },
  });
  const root = fileURLToPath(new URL('../', import.meta.url));
  let result;
  try {
    result = plan(root, values['pull-request']);
  } catch (error) {
    result = { mode: 'all', shards: MAX_SHARDS, targets: [], leftOut: [], reason: `the selection failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  const filters = (result.filters ?? []).map(target => join(root, target));
  console.log(`Vitest selection: ${result.mode}, ${result.shards} shard(s) (${result.reason})`);
  for (const target of result.targets) console.log(`  ${target}`);
  for (const test of result.leftOut) console.log(`  after merge: ${test}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `mode=${result.mode}\nshards=${result.shards}\nfilters=${[result.projects, ...filters].filter(Boolean).join(' ')}\n`);
  }
  if (values.summary && process.env.GITHUB_STEP_SUMMARY) {
    const lines = [`### Vitest selection: ${result.mode}`, '', `${result.reason}. Running on ${result.shards} shard(s).`];
    if (result.targets.length > 0) lines.push('', ...result.targets.map(target => `- \`${target}\``));
    if (result.leftOut.length > 0) lines.push('', 'Left to the full run on main and the nightly run, because this pull request does not change what they guard:', '', ...result.leftOut.map(test => `- \`${test}\``));
    if (result.mode !== 'all') lines.push('', 'Run the CI workflow manually on this branch to run every test.');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  }
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
