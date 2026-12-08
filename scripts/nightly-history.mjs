import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RECORD_ARTIFACT = 'nightly-record';
export const RECORD_FILE = 'night.json';
export const MOST_NIGHTS = 14;

function identity(parts) {
  return parts.join('\u0000');
}

function suiteOf(result) {
  return result.suite === 'unit' ? 'unit' : 'e2e';
}

function failureIdentity(result, failure) {
  return identity([result.platform, suiteOf(result), failure.projectName ?? failure.project, failure.file ?? '', failure.title]);
}

function caseIdentity(result, entry) {
  return identity([result.platform, 'e2e', entry.projectName, entry.file, entry.title]);
}

function fileIdentity(result, entry) {
  return identity([result.platform, 'unit', entry.project, entry.file]);
}

export function nightRecord({ run, jobs, results }) {
  return {
    schema: 1,
    run: { id: run.id, attempt: run.run_attempt, sha: run.head_sha, event: run.event, createdAt: run.created_at, url: run.html_url },
    jobs: jobs.filter(job => job.status === 'completed').map(job => ({ name: job.name, conclusion: job.conclusion })),
    results: results.filter(result => result.unreadable === undefined),
  };
}

export function nightIndex(record) {
  const failed = new Set();
  const passed = new Set();
  const files = new Set();
  for (const result of record.results) {
    for (const failure of result.failures ?? []) failed.add(failureIdentity(result, failure));
    for (const entry of result.cases ?? []) if (entry.status === 'passed') passed.add(caseIdentity(result, entry));
    for (const entry of result.files ?? []) files.add(fileIdentity(result, entry));
  }
  return { failed, passed, files };
}

export function statusOn(index, result, failure) {
  if (index.failed.has(failureIdentity(result, failure))) return 'failed';
  if (suiteOf(result) === 'unit') return index.files.has(identity([result.platform, 'unit', failure.project, failure.file ?? ''])) ? 'passed' : 'absent';
  return index.passed.has(failureIdentity(result, failure)) ? 'passed' : 'absent';
}

export function tracksPasses(result) {
  return Array.isArray(result.cases) || Array.isArray(result.files);
}

export function crossNight(indexes, result, failure) {
  if (!tracksPasses(result)) return undefined;
  const earlier = indexes.map(index => statusOn(index, result, failure)).filter(status => status !== 'absent');
  const firstPass = earlier.indexOf('passed');
  const streak = 1 + (firstPass === -1 ? earlier.length : firstPass);
  const failedNights = 1 + earlier.filter(status => status === 'failed').length;
  const ranNights = 1 + earlier.length;
  if (earlier.length === 0) return { kind: 'unknown', streak, failedNights, ranNights };
  if (streak > 1) return { kind: 'persistent', streak, failedNights, ranNights };
  return { kind: failedNights === 1 ? 'new' : 'flaky', streak, failedNights, ranNights };
}

export function markText(mark) {
  if (mark.kind === 'persistent') return `连红 ${mark.streak} 晚`;
  if (mark.kind === 'new') return `近 ${mark.ranNights} 晚里新出现`;
  if (mark.kind === 'flaky') return `偶发：近 ${mark.ranNights} 晚红 ${mark.failedNights} 晚`;
  return '之前几晚没有它的记录';
}

export function readHistory(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const records = entries
    .filter(entry => entry.isFile() && entry.name === RECORD_FILE)
    .flatMap(entry => {
      try {
        const record = JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8'));
        return record?.schema === 1 && Array.isArray(record.results) && typeof record.run?.createdAt === 'string' ? [record] : [];
      } catch {
        return [];
      }
    });
  const unique = new Map(records.map(record => [record.run.id, record]));
  return [...unique.values()].toSorted((a, b) => b.run.createdAt.localeCompare(a.run.createdAt));
}

export async function downloadHistory({ github, run, dir, download, most = MOST_NIGHTS }) {
  const nights = await github.recentRuns({ workflow: run.workflow_id, event: 'schedule', currentRunId: run.id, createdBefore: run.created_at, most });
  const outcomes = [];
  for (const night of nights) {
    try {
      download(night.id, join(dir, String(night.id)));
      outcomes.push({ id: night.id, downloaded: true });
    } catch (error) {
      outcomes.push({ id: night.id, downloaded: false, reason: String(error.message ?? error).split('\n')[0] });
    }
  }
  return outcomes;
}

export function ghDownload(repo) {
  return (runId, target) => {
    mkdirSync(target, { recursive: true });
    execFileSync('gh', ['run', 'download', String(runId), '--repo', repo, '--name', RECORD_ARTIFACT, '--dir', target], { stdio: ['ignore', 'ignore', 'pipe'] });
  };
}
