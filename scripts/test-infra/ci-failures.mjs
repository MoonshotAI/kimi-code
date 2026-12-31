import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { annotations } from './ci-annotations.mjs';
import { caseId, failureEvidence, intervalMs } from '../vitest-ci-evidence.mjs';

const shaPattern = /^[0-9a-f]{40}$/;
const idPattern = /^[0-9a-f]{32}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const key = (run, attempt, shard) => `${run}/${attempt}/${shard}`;

function indexEvidence(reports) {
  const index = new Map();
  for (const report of reports) {
    const { schema, runId, attempt, shard, shards, sha, samples, results } = report;
    const name = key(runId, attempt, shard);
    if (schema !== 1 || ![runId, attempt, shard, shards].every(positive) || shard > shards ||
        !shaPattern.test(sha) || !Array.isArray(samples) || index.has(name)) {
      throw new Error(`Invalid or duplicate CI evidence: ${name}`);
    }
    const statuses = new Map();
    if (results) {
      if (!['passed', 'failed', 'interrupted'].includes(results.reason)) throw new Error(`Unknown outcome: ${name}`);
      for (const state of ['failed', 'passed']) {
        if (!Array.isArray(results[state])) throw new Error(`Missing case IDs: ${name}`);
        for (const id of results[state]) {
          if (!idPattern.test(id) || statuses.has(id)) throw new Error(`Ambiguous case: ${name}`);
          statuses.set(id, state);
        }
      }
    }
    index.set(name, { ...report, statuses });
  }
  return index;
}

function pressure(samples, timing) {
  if (!Array.isArray(timing) || !timing.every(Number.isFinite) || timing.length !== 2) return [];
  const [start, duration] = timing;
  const signals = new Set();
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const next = samples[i];
    const ms = next.time - prev.time;
    if (!(ms > 0) || next.time < start || prev.time > start + duration) continue;
    if (ms >= intervalMs + 2000) signals.add('reporter-delay');
    for (const metric of ['ioWaitUs', 'memoryWaitUs', 'cpuWaitUs', 'oomKills']) {
      if (![prev[metric], next[metric]].every(Number.isFinite)) continue;
      const delta = next[metric] - prev[metric];
      if (metric === 'oomKills' ? delta > 0 : delta >= ms * 500) signals.add(metric);
    }
  }
  return [...signals];
}

export function signature(row) {
  const message = (row.message ?? '').replaceAll(/\x1b\[[0-9;]*m/g, '')
    .replaceAll(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replaceAll(/\s+/g, ' ').trim();
  if (!row.title || !message) return null;
  return caseId(JSON.stringify([row.title, row.path, row.line ?? null, message]));
}

function groupFailures(rows) {
  const groups = new Map();
  for (const row of rows) {
    const digest = signature(row);
    if (!digest) continue;
    if (!groups.has(digest)) groups.set(digest, {
      digest, title: row.title, jobs: new Set(), main: new Set(), branches: new Set(),
    });
    const group = groups.get(digest);
    group.jobs.add(row.jobId);
    group.branches.add(row.branch);
    if (row.event === 'push' && row.branch === 'main' && shaPattern.test(row.sha)) group.main.add(row.sha);
  }
  return groups;
}

function failedJobDiagnostics(report) {
  if (!report) return 'missing';
  if (!report.results) return 'partial';
  return report.results.reason === 'passed' ? 'conflict' : report.results.reason;
}

function classifyJob(rows, groups, evidence) {
  const { runId, attempt, jobId, job, branch, latestAttempt, event } = rows[0];
  if (![runId, attempt, jobId].every(positive) ||
      rows.some(row => row.runId !== runId || row.attempt !== attempt || row.job !== job)) {
    throw new Error(`Inconsistent job identity: ${jobId}`);
  }
  const shard = Number(/^test \((\d+)\)$/.exec(job)?.[1]);
  const first = evidence.get(key(runId, attempt, shard));
  const retries = [...evidence.values()].filter(next => next.runId === runId && next.shard === shard &&
    next.attempt > attempt && next.attempt <= latestAttempt);
  const comparable = retries.filter(next => first && first.sha === next.sha && first.shards === next.shards);
  const matched = new Set();
  const failures = rows.map(row => {
    const group = groups.get(signature(row));
    const id = caseId(row.title ?? '');
    const observed = Boolean(row.title) && first?.statuses.get(id) === 'failed';
    if (observed) matched.add(id);
    const compared = observed ? comparable.filter(r => r.statuses.has(id)) : [];
    const comparedOn = compared.map(r => r.attempt);
    const passedOn = compared.filter(r => r.statuses.get(id) === 'passed').map(r => r.attempt);
    const signals = observed ? pressure(first.samples, first.results.timings?.[id]) : [];
    return {
      title: row.title, digest: group?.digest ?? null, observed, comparedOn, passedOn, signals,
      mainCommits: group?.main.size ?? 0, branches: group?.branches.size ?? 0,
      timeout: /timed out|ETIMEDOUT|exceeded timeout/i.test(row.message ?? ''),
    };
  });
  const result = first?.results;
  const comparableAttempts = new Set(failures.flatMap(f => f.comparedOn));
  let category = 'unknown';
  if (failures.some(f => f.passedOn.length)) category = 'case-flip';
  else if (failures.some(f => f.mainCommits >= 2)) category = 'main-cluster';
  else if (failures.some(f => f.timeout && f.signals.length)) category = 'environment-suspect';
  else if (failures.some(f => f.branches > 1)) category = 'cross-branch';
  else if (event === 'pull_request' && failures.every(f => f.digest && !f.mainCommits)) category = 'pr-only';
  return {
    runId, attempt, jobId, job, branch, category,
    url: `https://github.com/MoonshotAI/kimi-code/actions/runs/${runId}/job/${jobId}`,
    checkout: first?.sha ?? null, mergeBase: first?.mergeBase ?? null,
    diagnostics: failedJobDiagnostics(first),
    evidence: failureEvidence(result, matched.size),
    reportedReason: result?.vitestReason ?? result?.reason ?? null,
    exitCode: result?.exitCode ?? null, unhandled: result?.unhandled ?? null, counts: result?.counts ?? null,
    laterRunAttempt: latestAttempt > attempt, rerunReports: retries.length,
    comparableReports: comparableAttempts.size, failures,
  };
}

export function classify(rows, reports = []) {
  const evidence = indexEvidence(reports);
  const groups = groupFailures(rows);
  const jobs = [...Map.groupBy(rows, row => row.jobId).values()].map(items => classifyJob(items, groups, evidence));
  const clusters = [...groups.values()].map(group => ({
    digest: group.digest, title: group.title, jobIds: [...group.jobs],
    mainCommits: [...group.main], branches: [...group.branches],
  })).toSorted((a, b) => b.jobIds.length - a.jobIds.length);
  const count = predicate => jobs.filter(predicate).length;
  return {
    summary: {
      failedJobs: jobs.length, annotations: rows.filter(row => typeof row.title === 'string').length,
      signatures: groups.size, withoutSignature: count(job => job.failures.every(f => !f.digest)),
      withLaterRunAttempt: count(job => job.laterRunAttempt),
      withRerunReport: count(job => job.rerunReports > 0),
      withCaseComparison: count(job => job.failures.some(f => f.comparedOn.length)),
      withCaseFlip: count(job => job.failures.some(f => f.passedOn.length)),
      conflictingDiagnostics: count(job => job.diagnostics === 'conflict'),
      partialDiagnostics: count(job => job.diagnostics === 'partial'),
      missingDiagnostics: count(job => job.diagnostics === 'missing'),
      byCategory: Object.fromEntries([...Map.groupBy(jobs, job => job.category)].map(([label, values]) => [label, values.length])),
    },
    clusters, jobs,
  };
}

function artifacts(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name === 'ci-test-evidence.json')
    .map(entry => JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8')));
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [input, dir] = process.argv.slice(2);
  if (!input) throw new Error('Usage: node scripts/test-infra/ci-failures.mjs <runId[,runId...]|failures.jsonl> [artifact-directory]');
  const rows = /^\d+(,\d+)*$/.test(input)
    ? [...new Set(input.split(','))].flatMap(runId => annotations(runId))
    : readFileSync(input, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  console.log(JSON.stringify(classify(rows, dir ? artifacts(dir) : []), null, 2));
}
