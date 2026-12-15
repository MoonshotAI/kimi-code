import { spawnSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { TIMINGS_FILE } from './vitest-shards.mjs';

export const LISTED_MIN_MS = 1000;
export const MIN_RUNS = 3;
export const MIN_FILE_COVERAGE = 0.95;
export const MIN_GH_VERSION = '2.97.0';

const ESCAPES = /\u001B\[[0-9;?]*[A-Za-z]|\u001B\][^\u0007]*\u0007/g;
const FILE_LINE = /[✓×↓❯] {1,2}(\S+) {1,2}(\S+\.(?:test|e2e|integration|spec)\.[cm]?[jt]sx?) \(\d+ tests?[^)]*\)(?: (\d+)ms)?/;
const TOTAL_FILES = /Test Files {2}.*\((\d+)\)\s*$/;
const DURATION = /Duration {2}\S+ \((.*)\)\s*$/;
const OVERHEAD_PHASES = new Set(['import', 'setup', 'environment']);

export function parseShardLog(log) {
  const files = new Map();
  let totalFiles;
  let overheadMs;
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.replace(ESCAPES, '');
    const file = FILE_LINE.exec(line);
    if (file !== null) {
      files.set(`${file[1]} ${file[2]}`, Number(file[3] ?? 0));
      continue;
    }
    const total = TOTAL_FILES.exec(line);
    if (total !== null) totalFiles = Number(total[1]);
    const duration = DURATION.exec(line);
    if (duration !== null) overheadMs = sumOverhead(duration[1]);
  }
  if (totalFiles === undefined || overheadMs === undefined) return undefined;
  return { files, totalFiles, overheadMs };
}

function sumOverhead(phases) {
  let sum = 0;
  for (const phase of phases.split(', ')) {
    const match = /^(\w+) ([\d.]+)(ms|s)$/.exec(phase);
    if (match === null) throw new Error(`unexpected Vitest duration phase: ${phase}`);
    if (OVERHEAD_PHASES.has(match[1])) sum += Number(match[2]) * (match[3] === 's' ? 1000 : 1);
  }
  return sum;
}

export function usableShard(shard) {
  return shard !== undefined && shard.files.size >= shard.totalFiles * MIN_FILE_COVERAGE;
}

export function buildTimings(runs) {
  if (runs.length < MIN_RUNS) throw new Error(`need at least ${MIN_RUNS} complete CI runs, got ${runs.length}`);
  const overheadMs = median(runs.map((run) => sum(run.shards.map((shard) => shard.overheadMs)) / sum(run.shards.map((shard) => shard.totalFiles))));
  const samples = new Map();
  for (const run of runs) {
    for (const shard of run.shards) {
      for (const [key, ms] of shard.files) samples.set(key, [...(samples.get(key) ?? []), ms]);
    }
  }
  const files = {};
  const unlisted = [];
  for (const key of [...samples.keys()].toSorted((a, b) => (a < b ? -1 : Number(a > b)))) {
    const testMs = median(samples.get(key));
    if (testMs >= LISTED_MIN_MS) files[key] = roundMs(testMs + overheadMs);
    else unlisted.push(testMs);
  }
  return {
    runs: runs.map((run) => run.id),
    defaultMs: roundMs(overheadMs + (unlisted.length === 0 ? 0 : sum(unlisted) / unlisted.length)),
    files,
  };
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function roundMs(ms) {
  return Math.round(ms / 100) * 100;
}

export function checkGhVersion(versionOutput) {
  const match = /^gh version (\d+)\.(\d+)\.(\d+)/m.exec(versionOutput);
  if (match === null) throw new Error(`cannot read the gh version from: ${versionOutput.trim()}`);
  const found = match.slice(1).map(Number);
  const wanted = MIN_GH_VERSION.split('.').map(Number);
  const differs = found.findIndex((part, index) => part !== wanted[index]);
  if (differs !== -1 && found[differs] < wanted[differs]) {
    throw new Error(`fetching CI logs needs gh ${MIN_GH_VERSION} or later, which added gh api --allow-escape-sequences; found gh ${found.join('.')}`);
  }
}

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`gh ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

function fetchRun(id) {
  const { jobs } = JSON.parse(gh(['api', `repos/{owner}/{repo}/actions/runs/${id}/jobs?per_page=100`]));
  const testJobs = jobs.filter((job) => /^test \(\d+\)$/.test(job.name));
  if (testJobs.length === 0) return undefined;
  const shards = testJobs.map((job) => parseShardLog(gh(['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${job.id}/logs`])));
  if (!shards.every(usableShard)) return undefined;
  return { id, shards };
}

function main() {
  checkGhVersion(gh(['--version']));
  const { values } = parseArgs({ options: { runs: { type: 'string', default: '10' } } });
  const wanted = Number(values.runs);
  const listed = JSON.parse(
    gh(['run', 'list', '--workflow', 'ci.yml', '--branch', 'main', '--event', 'push', '--status', 'success', '--limit', String(wanted), '--json', 'databaseId']),
  );
  const runs = [];
  for (const { databaseId } of listed) {
    try {
      const run = fetchRun(databaseId);
      if (run === undefined) console.error(`skipped run ${databaseId}: its test shard logs are incomplete`);
      else runs.push(run);
    } catch (error) {
      console.error(`skipped run ${databaseId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const timings = buildTimings(runs);
  writeFileSync(TIMINGS_FILE, `${JSON.stringify(timings, null, 2)}\n`);
  console.log(`wrote ${Object.keys(timings.files).length} file timings from ${runs.length} CI runs to ${fileURLToPath(TIMINGS_FILE)}`);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
