import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { isNightlyRun } from './main-history.mjs';
import { vitestCaseId } from './vitest-ci-evidence.mjs';
import { SUITES } from './vitest-nightly-results.mjs';

export const RECORD_ARTIFACT = 'nightly-record';
export const RECORD_FILE = 'night.json';
export const MOST_NIGHTS = 14;
export const EARLIER_NIGHTS = MOST_NIGHTS - 1;
const DOWNLOAD_TIMEOUT = 20_000;
const ARTIFACT_RESULTS = 'e2e-results-artifacts-';

function identity(parts) {
  return parts.join('\u0000');
}

export function resultPart(result) {
  if (result.suite === 'artifacts' || result.source?.startsWith(ARTIFACT_RESULTS)) return 'artifacts';
  if (SUITES.includes(result.suite)) return result.suite;
  return (result.repeatEach ?? 1) > 1 ? 'repeat' : 'e2e';
}

export function matchesRun(result, run, required = false) {
  if (!required && result.runId === undefined && result.attempt === undefined && result.shardSource === undefined) return true;
  return typeof result.runId === 'string' && result.runId === String(run.id)
    && Number.isSafeInteger(result.attempt) && result.attempt > 0 && result.attempt === run.attempt
    && typeof result.shardSource === 'string' && result.shardSource === result.source;
}

export function validCase(entry) {
  return typeof entry?.projectName === 'string' && typeof entry.file === 'string' && typeof entry.title === 'string'
    && typeof entry.status === 'string' && (entry.metrics === undefined ||
      (Array.isArray(entry.metrics) && entry.metrics.every(metric => typeof metric?.name === 'string')));
}

function comparedAs(result) {
  const part = resultPart(result);
  if (part === 'artifacts') return result.source ?? part;
  return part === 'repeat' ? 'e2e' : part;
}

function failureIdentity(result, failure) {
  return identity([result.platform, comparedAs(result), failure.projectName ?? failure.project, failure.file ?? '', failure.title]);
}

function caseIdentity(result, entry) {
  return identity([result.platform, comparedAs(result), entry.projectName, entry.file, entry.title]);
}

function fileIdentity(result, entry) {
  return identity([result.platform, comparedAs(result), entry.project, entry.file]);
}

export function nightRecord({ run, jobs, results }) {
  return {
    schema: 1,
    run: { id: run.id, attempt: run.run_attempt, sha: run.head_sha, event: run.event, createdAt: run.created_at, url: run.html_url },
    jobs: jobs.filter(job => job.status === 'completed').map(job => ({ name: job.name, conclusion: job.conclusion })),
    results: results.filter(result => result.unreadable === undefined),
  };
}

export function unknownNight(night) {
  return { schema: 1, missing: true, run: { id: night.id, attempt: night.attempt, sha: night.sha, event: night.event, createdAt: night.createdAt, url: night.url } };
}

export function nightIndex(record) {
  const failed = new Set();
  const passed = new Set();
  const files = new Map();
  const uncertainFiles = new Set();
  const missingModules = new Set();
  if (record.missing === true) return { missing: true, failed, passed, files };
  const incomplete = record.execution?.complete === false;
  for (const result of record.results) {
    if (incomplete && comparedAs(result) === 'e2e') continue;
    for (const failure of result.failures ?? []) failed.add(failureIdentity(result, failure));
    for (const entry of result.cases ?? []) if (entry.status === 'passed') passed.add(caseIdentity(result, entry));
    if (result.files?.length === 0 && result.errors?.length) missingModules.add(identity([result.platform, comparedAs(result)]));
    for (const entry of result.files ?? []) {
      const id = fileIdentity(result, entry);
      if (Array.isArray(entry.passedIds)) files.set(id, entry);
      else if (entry.passed + entry.failed > 0) {
        if (!entry.passed || entry.skipped > 0 || result.errors?.length) uncertainFiles.add(id);
        else files.set(id, entry);
      }
    }
  }
  return { missing: false, incomplete, failed, passed, files, uncertainFiles, missingModules };
}

function currentFile(result, failure) {
  return result.files?.find(entry => entry.project === failure.project && entry.file === failure.file);
}

export function statusOn(index, result, failure) {
  if (index.missing || (index.incomplete && comparedAs(result) === 'e2e')) return 'unknown';
  const key = failureIdentity(result, failure);
  if (!SUITES.includes(result.suite)) {
    if (index.failed.has(key)) return 'failed';
    return index.passed.has(key) ? 'passed' : 'absent';
  }
  const id = fileIdentity(result, failure);
  const file = index.files.get(id);
  const target = vitestCaseId(failure.project, failure.title);
  if (file?.ambiguousIds?.includes(target)) return 'unknown';
  if (index.failed.has(key)) return 'failed';
  if (file?.passedIds) return file.passedIds.includes(target) ? 'passed' : 'absent';
  if (index.uncertainFiles.has(id)) return 'unknown';
  if (file) return result.errors?.length || currentFile(result, failure)?.passedIds ? 'unknown' : 'passed';
  return index.missingModules.has(identity([result.platform, comparedAs(result)])) ? 'unknown' : 'absent';
}

export function tracksPasses(result) {
  return Array.isArray(result.cases) || Array.isArray(result.files);
}

export function crossNight(indexes, result, failure) {
  if (!tracksPasses(result)) return undefined;
  if (SUITES.includes(result.suite) && currentFile(result, failure)?.ambiguousIds?.includes(vitestCaseId(failure.project, failure.title))) return undefined;
  const earlier = indexes.map(index => statusOn(index, result, failure)).filter(status => status !== 'absent');
  const streakEnd = earlier.findIndex(status => status !== 'failed');
  const streak = 1 + (streakEnd === -1 ? earlier.length : streakEnd);
  const known = earlier.filter(status => status !== 'unknown');
  const failedNights = 1 + known.filter(status => status === 'failed').length;
  const ranNights = 1 + known.length;
  if (known.length === 0) return { kind: 'unknown', streak, failedNights, ranNights };
  if (streak > 1) return { kind: 'persistent', streak, failedNights, ranNights };
  if (earlier[0] === 'unknown') return { kind: 'gap', streak, failedNights, ranNights };
  return { kind: failedNights === 1 ? 'new' : 'flaky', streak, failedNights, ranNights };
}

export function markText(mark) {
  if (mark.kind === 'persistent') return `连红 ${mark.streak} 晚`;
  if (mark.kind === 'new') return `近 ${mark.ranNights} 晚里新出现`;
  if (mark.kind === 'flaky') return `偶发：近 ${mark.ranNights} 晚红 ${mark.failedNights} 晚`;
  if (mark.kind === 'gap') return `中间缺记录；再往前它跑过的 ${mark.ranNights - 1} 晚里红过 ${mark.failedNights - 1} 晚`;
  return '之前几晚没有它的记录';
}

function readRecord(dir, { id, sha, attempt }) {
  const record = JSON.parse(readFileSync(join(dir, RECORD_FILE), 'utf8'));
  if (record?.schema !== 1 || !Array.isArray(record.jobs) || !Array.isArray(record.results) || typeof record.run?.createdAt !== 'string') throw new Error(`${RECORD_FILE} 不是 schema 1 的每晚记录`);
  if (String(record.run.id) !== String(id)) throw new Error(`${RECORD_FILE} 记的是运行 ${record.run.id}，不是运行 ${id}`);
  if (!sha || record.run.sha !== sha) throw new Error(`${RECORD_FILE} 的提交与运行 ${id} 不一致`);
  if (attempt && record.run.attempt !== attempt) throw new Error(`${RECORD_FILE} 的尝试号与运行 ${id} 不一致`);
  if (record.results.some(r => !r || !matchesRun(r, record.run)
    || (r.cases !== undefined && (!Array.isArray(r.cases) || !r.cases.every(validCase))))) {
    throw new Error(`${RECORD_FILE} 包含错配或损坏的分片`);
  }
  return record;
}

function failureReason(error) {
  if (error.code === 'ETIMEDOUT') return '下载超时';
  const detail = String(error.stderr ?? '').trim();
  return (detail === '' ? String(error.message ?? error) : detail).split('\n')[0];
}

function unreadLine(total, reasons) {
  const distinct = [...new Set(reasons)];
  return `前 ${total} 次定时运行里有 ${reasons.length} 次的记录没读到：${distinct.slice(0, 2).join('；')}${distinct.length > 2 ? '；……' : ''}`;
}

export async function downloadHistory({ github, run, dir, download, most = EARLIER_NIGHTS }) {
  const runs = await github.recentRuns({ workflow: run.workflow_id, event: 'schedule', currentRunId: run.id, createdBefore: run.created_at, most, match: isNightlyRun });
  const nights = [];
  const reasons = [];
  for (const night of runs) {
    const target = join(dir, String(night.id));
    try {
      download(night.id, target);
      nights.push(readRecord(target, night));
    } catch (error) {
      reasons.push(failureReason(error));
      nights.push(unknownNight(night));
    }
  }
  return { nights, problems: reasons.length === 0 ? [] : [unreadLine(runs.length, reasons)] };
}

export function ghDownload(repo) {
  return (runId, target) => {
    mkdirSync(target, { recursive: true });
    execFileSync('gh', ['run', 'download', String(runId), '--repo', repo, '--name', RECORD_ARTIFACT, '--dir', target], { stdio: ['ignore', 'ignore', 'pipe'], timeout: DOWNLOAD_TIMEOUT });
  };
}
