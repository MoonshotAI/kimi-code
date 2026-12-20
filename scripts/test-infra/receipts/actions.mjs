import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { partialEvidence } from '../shard-progress.mjs';
import { titleId, verify } from './inventory.mjs';
import { matchReport, readE2E, readLog } from './ledger.mjs';

const limits = { maxBuffer: 48 * 1024 * 1024, timeout: 45_000, stdio: ['ignore', 'pipe', 'pipe'] };

function api(path, timeout = limits.timeout, ...options) {
  return execFileSync('gh', ['api', ...options, 'repos/' + process.env.GITHUB_REPOSITORY + '/' + path], { ...limits, timeout });
}

export function progressReader(budget = 60_000) {
  let deadline;
  return id => {
    deadline ??= Date.now() + budget;
    const timeout = Math.min(15_000, deadline - Date.now());
    if (timeout <= 0 || !Number.isSafeInteger(id)) throw new Error('Log unavailable');
    return api('actions/jobs/' + id + '/logs', timeout, '--allow-escape-sequences').toString();
  };
}

export function query(path) {
  return JSON.parse(api(path));
}

function pages(path, field) {
  const rows = [];
  for (let i = 1; i <= 10; i++) {
    const data = query(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + i);
    rows.push(...data[field]);
    if (rows.length === data.total_count) return rows;
    if (data[field].length < 100) break;
  }
  throw new Error('Incomplete Actions pagination');
}

export function withArchive(artifact, callback) {
  if (!artifact || artifact.expired || artifact.size_in_bytes > 16 * 1024 * 1024) throw new Error('Missing or oversized artifact');
  const dir = mkdtempSync(join(tmpdir(), 'observation-'));
  try {
    const file = join(dir, 'report.zip');
    writeFileSync(file, api('actions/artifacts/' + artifact.id + '/zip'));
    return callback(pattern => execFileSync('unzip', ['-p', file, pattern], { ...limits, encoding: 'utf8' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function download(artifact, pattern = '*.json') {
  return withArchive(artifact, read => read(pattern));
}

export const preview = 'Test receipts';

export function census(runs, event, sha) {
  return runs.filter(w => w.event === event && w.head_sha === sha && (event !== 'push' || w.head_branch === 'main')
    && (['.github/workflows/ci.yml', '.github/workflows/e2e.yml'].includes(w.path)
      || (event === 'pull_request' && w.path === '.github/workflows/test-receipts.yml' && w.name === preview))).map(w => ({
    id: w.id, created: w.created_at, updated: w.updated_at, sha, event, kind: w.name,
    attempt: w.run_attempt, status: w.conclusion ?? w.status,
  }));
}

export function listRuns(event, sha) {
  const runs = pages('actions/runs?event=' + event + '&head_sha=' + sha, 'workflow_runs');
  return census(runs, event, sha);
}

export function mainRuns(since, until) {
  const path = 'actions/workflows/e2e.yml/runs?event=push&branch=main&created=' + since + '..' + until;
  return pages(path, 'workflow_runs');
}

export function executionJobs(attempts) {
  const jobs = [];
  const original = new Map();
  for (const [i, list] of attempts.entries()) {
    for (const job of list) {
      const attempt = i + 1;
      if (job.run_attempt !== attempt) throw new Error('Mismatched job attempt');
      const record = { id: job.id, name: job.name, attempt, status: job.conclusion ?? job.status,
        started: job.started_at, finished: job.completed_at, assigned: Boolean(job.runner_id) };
      if (record.assigned && record.started && record.finished) {
        const key = JSON.stringify([job.name, job.runner_id, record.started, record.finished]);
        const prior = original.get(key);
        if (prior) {
          if (prior.attempt >= attempt || prior.status !== record.status) throw new Error('Ambiguous job copy');
          record.carriedFrom = prior.attempt;
          record.assigned = false;
        } else original.set(key, record);
      }
      jobs.push(record);
    }
  }
  return jobs;
}

export function inspectRun(w, { artifactsFor } = {}) {
  const jobs = executionJobs(Array.from({ length: w.attempt }, (_, i) =>
    pages('actions/runs/' + w.id + '/attempts/' + (i + 1) + '/jobs', 'jobs')));
  if (artifactsFor && !jobs.some(artifactsFor)) return { ...w, jobs, artifacts: [] };
  const artifacts = pages('actions/runs/' + w.id + '/artifacts', 'artifacts')
    .filter(a => a.workflow_run?.id === w.id && a.workflow_run.head_sha === w.sha);
  return { ...w, jobs, artifacts };
}

export function parentIndex(runs, base) {
  for (const w of runs) {
    if (w.sha !== base || w.kind !== 'E2E' || w.event !== 'push') continue;
    const artifact = w.artifacts.find(a => !a.expired && /^parent-inventory-\d+$/.test(a.name));
    if (!artifact) continue;
    const index = JSON.parse(download(artifact));
    verify(index, base);
    return index;
  }
}

export function unitLogs(text, tag, expected) {
  const records = text.trim().split(/\n(?=\{"schema":1,)/);
  return records.map(line => {
    const first = JSON.parse(line.split('\n')[0]);
    const name = first.source;
    const valid = tag === 'scripts' ? /^receipts-(checks|scripts|smoke|install)$/.test(name)
      : tag === 'infrastructure' ? /^receipts-infra-(selection|failures|playwright|budget)$/.test(name)
      : name === 'receipts-' + tag;
    if (!valid) throw new Error('Wrong unit source');
    const runner = ['scripts', 'pi-tui', 'infrastructure'].includes(tag) ? 'node' : 'vitest';
    const receipt = readLog(line, { ...expected, platform: 'linux', source: name, runner, stage: 'C' });
    return { ...receipt, slot: { ...receipt.slot, stage: expected.stage } };
  });
}

export function caseRecords(text, w, index) {
  let attempt;
  const entries = [];
  for (const line of text.trim().split('\n')) {
    const { case: item, run, attempt: result } = JSON.parse(line);
    if (String(run.runId) !== w.run || run.commit !== w.commit || item.platform !== w.platform
        || result.retry !== 0 || result.repeat !== 0 || !index.projects.includes(item.project)) throw new Error('Stale case record');
    attempt ??= run.runAttempt;
    if (attempt !== run.runAttempt) throw new Error('Mixed run attempts');
    entries.push({ project: item.project, file: item.file.replaceAll('\\', '/'), id: titleId(item.title), status: result.status });
  }
  return { slot: { ...w, attempt }, entries, issues: [] };
}

export function jobName(tag, report) {
  if (report) {
    if (report.push) return report.push.name;
    const project = report.projects[0];
    const host = { win32: 'Windows', darwin: 'macOS' }[report.platform];
    const suffix = report.shard ? ', ' + report.shard.current + '/' + report.shard.total : '';
    return host + ' ' + project + ' (optional' + suffix + ')';
  }
  if (tag.startsWith('vitest-')) return 'test (' + tag.slice(7) + ')';
  return { built: 'build', 'pi-tui': 'test-standalone-suites', scripts: 'lint',
    infrastructure: 'test-infrastructure / Test infrastructure (ubuntu-latest)' }[tag];
}

export function accept(w, receipt, label, artifact) {
  const matches = w.jobs.filter(j => j.name === label && j.attempt === receipt.slot.attempt && j.assigned);
  if (matches.length !== 1 || matches[0].status === 'skipped') throw new Error('Unbound receipt attempt');
  const [job] = matches;
  const slot = { ...receipt.slot, job: job.id, artifact: artifact.id };
  return { ...receipt, slot };
}

export function checkUnitAttempts(w, receipts) {
  const jobs = w.jobs.filter(j => j.assigned && j.status !== 'skipped');
  for (const row of receipts) {
    if (row.slot.attempt <= 1) continue;
    const job = jobs.find(j => j.id === row.slot.job);
    const first = jobs.find(j => j.name === job.name);
    if (first.attempt >= job.attempt || receipts.some(r => r.slot.job === first.id && r.slot.source === row.slot.source)) continue;
    row.slot.missingFirst = first.attempt;
    row.issues.push('missing-first-attempt');
  }
}

function bindCatalog(w, catalogs, attempt) {
  const matches = w.jobs.filter(j => j.attempt === attempt && j.name === 'Build (optional)' && j.status === 'success');
  if (matches.length !== 1) throw new Error('Unbound catalog job');
  const [job] = matches;
  const catalogAttempt = job.carriedFrom ?? (job.assigned ? job.attempt : null);
  const found = catalogs.filter(c => c.attempt === catalogAttempt);
  if (!catalogAttempt || catalogAttempt > attempt || found.length !== 1) throw new Error('Missing or ambiguous catalog');
  return { catalog: found[0], catalogAttempt };
}

function checkReports(w, reports, receipts, faults) {
  const received = new Set(receipts.map(r => r.slot.job));
  const missing = [];
  for (const report of reports) {
    const name = jobName(null, report);
    const jobs = w.jobs.filter(j => j.name === name && j.assigned && j.status !== 'skipped');
    for (const job of jobs) {
      if (received.has(job.id)) continue;
      faults.push(w.id + '/' + job.id + ':missing-e2e-receipt');
      if (['success', 'failure', 'cancelled', 'timed_out'].includes(job.status)
          && jobs.filter(j => j.attempt === job.attempt).length === 1) missing.push({ job, report });
    }
    if (!jobs.length || received.has(jobs[0].id)) continue;
    const next = jobs.find(j => received.has(j.id));
    if (next) receipts.find(r => r.slot.job === next.id).slot.missingFirst = jobs[0].attempt;
  }
  return missing;
}

export function readProgress(w, catalogs, { job, report }, { stage, commit, readProgressLog }) {
  const legacy = w.attempt === 1 && job.attempt === 1 && catalogs.length === 1
    && catalogs[0].checkout === undefined && catalogs[0].attempt === undefined;
  const plans = legacy ? [{ ...catalogs[0], attempt: 1 }] : catalogs;
  const { catalog, catalogAttempt } = bindCatalog(w, plans, job.attempt);
  if (catalog.runId !== String(w.id) || catalog.commit !== w.sha || (!legacy && catalog.checkout !== commit)) {
    throw new Error('Stale progress');
  }
  matchReport(catalog, report, report);
  const log = readProgressLog(job.id);
  const checkout = /git(?:\.exe"?)? log -1 --format=%H\r?\n\S+ ([a-f0-9]{40})[\r\n]/.exec(log)?.[1];
  if ((legacy || checkout) && checkout !== commit) throw new Error('Unbound checkout');
  const run = { id: w.id, head_sha: w.sha, run_attempt: job.attempt };
  const { cases, source, complete } = partialEvidence(log, catalog, run, job.name);
  if (source !== report.source) throw new Error('Wrong shard');
  const entries = cases.map(({ project, file, title, status }) => ({ project, file, id: titleId(title), status }));
  return { stage, source, complete, head: w.sha, run: w.id, job: job.id, attempt: job.attempt, checkout: commit,
    platform: report.platform, catalogAttempt, legacy, entries };
}

export function readCatalogs(w, faults, load = download) {
  const catalogs = [];
  for (const a of w.artifacts.filter(a => a.name === 'e2e-catalog')) {
    try {
      catalogs.push(JSON.parse(load(a)));
    } catch {
      faults.push(w.id + ':unreadable-' + a.id);
    }
  }
  return catalogs;
}

export function collect(w, context, faults, load = download) {
  const { stage, commit, tree, index } = context;
  const base = { stage, commit, tree, head: w.sha, run: String(w.id), created: Date.parse(w.created) };
  const receipts = [];
  if (!w.jobs.some(j => j.assigned)) faults.push(w.id + ':no-job');
  for (const job of w.jobs) {
    if (!job.carriedFrom && ['cancelled', 'timed_out', 'startup_failure', 'stale', 'action_required'].includes(job.status)) {
      faults.push(w.id + '/' + job.id + ':' + job.status);
    }
  }
  let catalogs;
  const plans = () => catalogs ??= readCatalogs(w, faults, load);
  for (const a of w.artifacts) {
    try {
      const match = /^receipts-(\d+)-(vitest-[1-5]|built|pi-tui|scripts|infrastructure)$/.exec(a.name);
      if (match && w.kind === 'CI') {
        const expected = { ...base, attempt: Number(match[1]) };
        for (const receipt of unitLogs(load(a, '*.jsonl'), match[2], expected)) receipts.push(accept(w, receipt, jobName(match[2]), a));
      }
      if (w.kind !== 'E2E') continue;
      const name = stage === 'A' ? a.name.replace(/^e2e-records-/, 'e2e-results-') : a.name;
      const report = index.reports.find(r => r.source === name);
      if (!report) {
        if (stage === 'C' && name.startsWith('e2e-results-')) faults.push(w.id + ':unmapped-project-' + a.id);
        continue;
      }
      const slot = { ...base, runner: 'playwright', platform: report.platform, source: name };
      if (stage === 'A' && a.name.startsWith('e2e-records-')) {
        receipts.push(accept(w, caseRecords(load(a), slot, report), jobName(null, report), a));
      } else if (stage === 'C' && a.name.startsWith('e2e-results-')) {
        const data = JSON.parse(load(a));
        const { catalog, catalogAttempt } = bindCatalog(w, plans(), data.attempt);
        receipts.push(accept(w, readE2E(data, catalog, { ...slot, attempt: data.attempt, catalogAttempt }, report), jobName(null, report), a));
      }
    } catch {
      faults.push(w.id + ':unreadable-' + a.id);
    }
  }
  if (w.kind === 'E2E') {
    const missing = checkReports(w, index.reports, receipts, faults);
    for (const item of context.readProgressLog ? missing : []) {
      try {
        context.progress.push(readProgress(w, plans(), item, context));
      } catch {
        faults.push(w.id + '/' + item.job.id + ':progress-unavailable');
      }
    }
  }
  if (w.kind === 'CI') checkUnitAttempts(w, receipts);
  return receipts;
}

export function prior(runs, cutoff) {
  return runs.filter(run => run.event === 'push' && run.kind === 'E2E' && ['success', 'failure'].includes(run.status)
    && run.updated < cutoff).toSorted((a, b) => b.created.localeCompare(a.created) || b.id - a.id)[0];
}

export function recent(cutoff, index, runs, receipts) {
  const { workflow_runs: heads } = query('actions/workflows/e2e.yml/runs?branch=main&event=push&per_page=100');
  const history = heads.flatMap(w => census([w], 'push', w.head_sha));
  const previous = prior(history, cutoff);
  const units = [];
  const e2e = [];
  const source = { cutoff, run: previous?.id, completed: previous?.updated };
  for (const w of runs.filter(r => r.kind === 'CI' && r.event === 'push' && r.updated < cutoff)) {
    for (const log of receipts.filter(r => r.slot.run === String(w.id))) {
      for (const r of log.entries) if (r.tests?.some(t => t[1] === 'failed')) units.push({ project: r.project, file: r.file });
    }
  }
  if (previous?.status === 'failure') {
    const issues = [];
    const docs = runs.some(w => w.id === previous.id) ? receipts.filter(r => r.slot.run === String(previous.id))
      : collect(inspectRun(previous), { stage: 'A', commit: previous.sha, index }, issues);
    for (const doc of docs) for (const r of doc.entries) if (['failed', 'timedOut'].includes(r.status)) e2e.push(r);
    source.reports = docs.length;
    source.issues = issues.length;
  }
  return { units, e2e, source };
}
