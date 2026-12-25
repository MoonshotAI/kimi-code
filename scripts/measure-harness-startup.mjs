import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const probes = join(root, 'scripts', 'harness-startup');

export const ENTRIES = [
  { id: 'node', label: 'Node alone', probe: 'probe-node.ts' },
  { id: 'sdk', label: 'SDK entry', probe: 'probe-sdk.ts' },
  { id: 'harness', label: 'In-process entry', probe: 'probe-harness.ts' },
];

export const METRICS = [
  { key: 'load_ms', label: 'Module load', unit: 'ms' },
  { key: 'create_ms', label: 'Create', unit: 'ms' },
  { key: 'first_session_ms', label: 'First session', unit: 'ms' },
  { key: 'total_ms', label: 'Total', unit: 'ms' },
  { key: 'rss_mb', label: 'RSS', unit: 'MB' },
  { key: 'heap_used_mb', label: 'Heap used', unit: 'MB' },
];

export function median(values) {
  if (values.length === 0) throw new Error('No samples to summarize');
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(samples) {
  return Object.fromEntries(
    METRICS.map(({ key }) => {
      const values = samples.map((sample) => sample[key]);
      return [key, { median: median(values), min: Math.min(...values), max: Math.max(...values) }];
    }),
  );
}

export function formatTable(results) {
  const header = ['Entry', 'Bundle', ...METRICS.map(({ label, unit }) => `${label} (${unit})`)];
  const rows = results.map(({ label, bundle_mb: bundleMb, summary }) => [
    label,
    `${bundleMb.toFixed(1)} MB`,
    ...METRICS.map(({ key }) => `${summary[key].median.toFixed(0)} (${summary[key].min.toFixed(0)}–${summary[key].max.toFixed(0)})`),
  ]);
  return [header, header.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');
}

async function bundle(entry, outDir) {
  const { build } = await import('tsdown');
  const { rawTextPlugin } = await import(pathToFileURL(join(root, 'build', 'raw-text-plugin.mjs')).href);
  const { esmEntryAlias } = await import(pathToFileURL(join(root, 'build', 'esm-entry-alias.mjs')).href);
  const file = `${entry.id}.mjs`;
  await build({
    config: false,
    cwd: join(root, 'apps', 'kimi-code'),
    entry: [join(probes, entry.probe)],
    format: ['esm'],
    outDir,
    clean: false,
    dts: false,
    hash: false,
    logLevel: 'silent',
    banner: {
      js: [
        "import { fileURLToPath as __cjsShimFileURLToPath } from 'node:url';",
        "import { dirname as __cjsShimDirname } from 'node:path';",
        'const __filename = __cjsShimFileURLToPath(import.meta.url);',
        'const __dirname = __cjsShimDirname(__filename);',
      ].join('\n'),
    },
    plugins: [rawTextPlugin()],
    alias: {
      ...esmEntryAlias,
      '@moonshot-ai/agent-core-v2': join(root, 'packages', 'agent-core-v2', 'src', 'index.ts'),
      '@moonshot-ai/kimi-code-sdk': join(root, 'packages', 'node-sdk', 'src', 'index.ts'),
    },
    define: { __KIMI_CODE_BUILT_IN_CATALOG__: 'undefined' },
    deps: { onlyBundle: false },
    outputOptions: { codeSplitting: false, entryFileNames: file },
  });
  return join(outDir, file);
}

function runOnce(file, scratch, index) {
  const home = join(scratch, `home-${index}`);
  const workspace = join(home, 'workspace');
  mkdirSync(join(home, '.kimi-code'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const child = spawnSync(process.execPath, [file], {
    cwd: workspace,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      KIMI_CODE_HOME: join(home, '.kimi-code'),
      KIMI_DISABLE_TELEMETRY: '1',
      KIMI_CODE_NO_AUTO_UPDATE: '1',
      KIMI_CODE_TRUST_WORKSPACE: '1',
      KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START: '0',
      KIMI_CODE_MODEL_CATALOG_REFRESH_INTERVAL_MS: '0',
    },
  });
  if (child.status !== 0) throw new Error(`${file} exited with ${child.status ?? child.signal}\n${child.stderr}`);
  const line = child.stdout.split('\n').find((text) => text.startsWith('{'));
  if (line === undefined) throw new Error(`${file} printed no measurement\n${child.stdout}\n${child.stderr}`);
  rmSync(home, { recursive: true, force: true });
  return JSON.parse(line);
}

export async function measure({ runs, only = ENTRIES.map(({ id }) => id) }) {
  const scratch = mkdtempSync(join(tmpdir(), 'harness-startup-'));
  const outDir = join(root, 'node_modules', '.cache', 'harness-startup');
  mkdirSync(outDir, { recursive: true });
  try {
    const results = [];
    for (const entry of ENTRIES.filter(({ id }) => only.includes(id))) {
      const file = await bundle(entry, outDir);
      runOnce(file, scratch, 'warm-up');
      const samples = Array.from({ length: runs }, (_, index) => runOnce(file, scratch, index));
      results.push({ id: entry.id, label: entry.label, bundle_mb: statSync(file).size / 1024 / 1024, runs, summary: summarize(samples), samples });
    }
    return results;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '10' }, json: { type: 'string' }, only: { type: 'string' } } });
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive whole number');
  const results = await measure({ runs, only: values.only?.split(',') });
  const machine = { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length };
  if (values.json !== undefined) writeFileSync(values.json, `${JSON.stringify({ machine, results }, null, 2)}\n`);
  process.stdout.write(`${formatTable(results)}\n\nMedian of ${runs} runs after one warm-up, with the lowest and highest in brackets. ${machine.node} on ${machine.platform}-${machine.arch}, ${machine.cores} × ${machine.cpu}.\n`);
}
