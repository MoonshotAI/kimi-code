import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

import { ranSelfTests } from './main-history.mjs';
import { CASE_STATUSES, button, candidateSection, githubClient, heading, plain, readResults, send, shortened, triageRequest, triageUser } from './e2e-nightly-notify.mjs';

export const WATCHED = {
  E2E: { label: '主线 E2E', workflow: 'e2e.yml', state: 'main-status-e2e', greensToRecover: 2, builtBy: 'Build' },
  CI: { label: '主线 CI', workflow: 'ci.yml', state: 'main-status-ci', greensToRecover: 1 },
};
const REDS_TO_REPORT = 2;
const RUNS_READ = 20;
const MOST_CASES = 8;
const MOST_ERRORS_PER_JOB = 3;
const DOWNLOAD_TIMEOUT = 60_000;
const OUTCOMES = { success: 'green', failure: 'red', timed_out: 'red', cancelled: 'red' };
const REASONS = { failure: '失败', timed_out: '超时', cancelled: '超时或被取消' };
const MATRIX_SUFFIX = / \((?:optional(?:, \d+\/\d+)?|\d+)\)$/;
const LOG_PREFIX = /^\uFEFF?\S+Z /;
const FAILED_TEST = /^FAIL\s+(.+)$/;
const ERROR_NAME = /^\w*Error\b/;
const REPORTED_ERROR = /^##\[error\](?!Process completed with exit code)(.+)$/;
const FAILED_CHECK = /^✗ ([\w:-]+: .+)$/;

function outcomeOf({ conclusion, steps }) {
  return conclusion === 'cancelled' && steps?.length === 0 ? undefined : OUTCOMES[conclusion];
}

export function surfacesOf(jobs) {
  const surfaces = new Map();
  for (const job of jobs) {
    const outcome = outcomeOf(job);
    if (outcome === undefined) continue;
    const surface = job.name.replace(MATRIX_SUFFIX, '');
    const seen = surfaces.get(surface) ?? { outcome, reasons: [] };
    if (outcome === 'red') seen.outcome = 'red';
    if (outcome === 'red' && !seen.reasons.includes(REASONS[job.conclusion])) seen.reasons.push(REASONS[job.conclusion]);
    surfaces.set(surface, seen);
  }
  return surfaces;
}

function byPush(a, b) {
  return a.createdAt.localeCompare(b.createdAt) || a.id - b.id;
}

async function attemptsOf(github, run, runs) {
  const attempts = [];
  let earlier = [];
  const superseded = run.conclusion === 'cancelled' && runs.some(other => byPush(other, run) > 0);
  for (let attempt = 1; attempt <= run.finishedAttempts; attempt += 1) {
    const jobs = await github.jobs(run.id, attempt);
    const ran = jobs.filter(job => !earlier.some(({ name, started_at: startedAt }) => name === job.name && startedAt === job.started_at));
    attempts.push({ run, attempt, jobs: ran, surfaces: superseded ? new Map() : surfacesOf(ran), selfTests: ranSelfTests(jobs) });
    earlier = jobs;
  }
  return attempts;
}

function runToRepeat(suspects, attempts, runs) {
  const newest = attempts.findLast(({ surfaces }) => surfaces.size > 0);
  const suspect = suspects.find(({ run }) => run.id === newest.run.id);
  if (suspect === undefined || suspect.run.attempt > 1) return undefined;
  return runs.some(run => run.finishedAttempts < run.attempt && byPush(run, suspect.run) > 0) ? undefined : suspect.run;
}

function conclusive(history) {
  let selfTestsMayFail = false;
  return history.filter(({ outcome, selfTests }) => {
    if (selfTests) selfTestsMayFail = outcome === 'red';
    else if (outcome === 'red') selfTestsMayFail = false;
    return outcome === 'red' || !selfTestsMayFail;
  });
}

export function decide({ greensToRecover, builtBy }, runs, attempts, state = { red: {}, recovered: [] }) {
  const ordered = attempts.toSorted((a, b) => byPush(a.run, b.run) || a.attempt - b.attempt);
  const red = { ...state.red };
  const recovered = [...state.recovered];
  const broken = [];
  const suspects = [];
  const names = new Set(ordered.flatMap(({ surfaces }) => [...surfaces.keys()]));
  for (const surface of [...names].toSorted((a, b) => a.localeCompare(b))) {
    const history = conclusive(ordered.filter(({ surfaces }) => surfaces.has(surface)).map(entry => ({ ...entry, ...entry.surfaces.get(surface) })));
    const last = history.at(-1);
    const other = history.findLastIndex(({ outcome }) => outcome !== last.outcome);
    const streak = history.slice(other + 1);
    if (last.outcome === 'red' && red[surface] === undefined) {
      if (streak.length < REDS_TO_REPORT) {
        suspects.push({ surface, run: last.run });
        continue;
      }
      const first = streak[0].run;
      red[surface] = { since: first.createdAt };
      broken.push({ surface, pushes: new Set(streak.map(({ run }) => run.id)).size, reasons: [...new Set(streak.flatMap(({ reasons }) => reasons))], first, last, base: history[other]?.run });
    } else if (last.outcome === 'green' && red[surface] !== undefined && streak.length >= greensToRecover) {
      recovered.push({ surface, since: red[surface].since });
      delete red[surface];
    }
  }
  const complete = ordered.filter(({ surfaces }) => (builtBy === undefined ? surfaces.size > 0 : surfaces.get(builtBy)?.outcome === 'green'));
  if (complete.length >= REDS_TO_REPORT) for (const surface of Object.keys(red)) if (!names.has(surface)) delete red[surface];
  const over = Object.keys(red).length === 0 && recovered.length > 0;
  return {
    broken,
    recovered: over ? recovered : [],
    suspects,
    repeat: suspects.length === 0 ? undefined : runToRepeat(suspects, ordered, runs),
    state: { red, recovered: over ? [] : recovered },
  };
}

function listed(entries) {
  return entries.map(({ surface }) => surface).join('、');
}

function beijingTime(timestamp) {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(timestamp));
}

function card(template, title, elements) {
  return { config: { wide_screen_mode: true }, header: { template, title: { tag: 'plain_text', content: title } }, elements };
}

function caseLines(results) {
  const cases = new Map();
  for (const { project, title, status, note } of results.flatMap(result => result.failures ?? [])) {
    const seen = cases.get(title) ?? { projects: new Set(), status, note };
    seen.projects.add(project);
    cases.set(title, seen);
  }
  const errors = [...new Set(results.flatMap(result => [...(result.errors ?? []), ...(result.unreadable === undefined ? [] : [result.unreadable])]))].slice(0, MOST_CASES).map(error => `· 用例以外的错误：${shortened(error)}`);
  const lines = [...cases].slice(0, MOST_CASES).map(([title, { projects, status, note }]) => `· ${title}（${[...projects].join('、')}）${CASE_STATUSES[status] ?? ''}${note ? `：${shortened(note)}` : ''}`);
  return [...lines, ...(cases.size > MOST_CASES ? [`……另有 ${cases.size - MOST_CASES} 条，完整的在运行页的摘要里`] : []), ...errors];
}

function brokenLine({ surface, pushes, reasons }) {
  const how = pushes === 1 ? '自动重跑后仍没通过' : `连续 ${pushes} 次合入都没通过`;
  return `· ${surface}：${how}（${reasons.join('、')}）`;
}

export function redCard({ watched, broken, stillRed, latest, details, candidates, repository, triage }) {
  const elements = [plain(broken.map(brokenLine))];
  if (stillRed.length > 0) elements.push(plain([`之前已经提醒过、还没恢复：${stillRed.join('、')}`]));
  elements.push(heading(`最近一次的失败（${latest.run.sha.slice(0, 9)}）`), plain(details.length > 0 ? details : ['没有读到具体的失败，请看运行页里各作业的日志']));
  for (const [index, group] of candidates.entries()) {
    if (group.base === undefined && group.error === undefined) elements.push(...(index === 0 ? [heading('上次通过以来的提交')] : []), plain([`${group.jobs.join('、')}：最近 ${RUNS_READ} 次合并后运行里没有通过的记录，列不出候选提交`]));
    else elements.push(...candidateSection({ head_sha: group.head, repository: { html_url: repository } }, group.error === undefined ? { groups: [group] } : group, () => true).slice(index === 0 ? 0 : 1));
  }
  elements.push({ tag: 'hr' }, { tag: 'action', actions: [button('查看最近一次运行', latest.run.url, 'primary')] });
  if (triage !== undefined) elements.push(triageRequest(triage, latest.run.url));
  return card('red', `${watched.label} 没通过 · ${listed(broken)}`, elements);
}

export function greenCard({ watched, recovered, latest }) {
  const now = watched.greensToRecover === 1 ? '现在通过了' : `现在连续 ${watched.greensToRecover} 次通过`;
  return card('green', `${watched.label} 恢复了 · ${listed(recovered)}`, [
    plain(recovered.map(({ surface, since }) => `· ${surface}：从 ${beijingTime(since)} 的提交开始没通过，${now}`)),
    { tag: 'action', actions: [button('查看最近一次运行', latest.url)] },
  ]);
}

async function candidatesFor(github, broken) {
  const groups = new Map();
  for (const { surface, base, first } of broken) {
    const key = `${base?.sha}...${first.sha}`;
    const group = groups.get(key) ?? { jobs: [], base, head: first.sha };
    group.jobs.push(surface);
    groups.set(key, group);
  }
  return Promise.all([...groups.values()].map(async group => {
    if (group.base === undefined) return group;
    try {
      const between = await github.commitsBetween(group.base.sha, group.head);
      return { ...group, ...between, commits: between.commits.map(({ author, ...commit }) => ({ ...commit, by: author })) };
    } catch (error) {
      return { head: group.head, error: error.message };
    }
  }));
}

export function errorsIn(log) {
  const lines = log.split('\n').map(line => stripVTControlCharacters(line.replace(LOG_PREFIX, '')).trim());
  const matching = pattern => lines.flatMap((line, index) => {
    const text = pattern.exec(line)?.[1];
    if (text === undefined) return [];
    const cause = pattern === FAILED_TEST && ERROR_NAME.test(lines[index + 1] ?? '') ? `：${shortened(lines[index + 1])}` : '';
    return [`${shortened(text)}${cause}`];
  });
  const found = [FAILED_TEST, REPORTED_ERROR, FAILED_CHECK].map(matching).find(errors => errors.length > 0) ?? [];
  return [...new Set(found)].slice(0, MOST_ERRORS_PER_JOB);
}

export async function failedCases(latest, load) {
  const results = await load(latest.run.id);
  return caseLines(results.filter(({ attempt }) => attempt === undefined || attempt === latest.attempt));
}

export async function failedJobs(latest, github) {
  const failed = latest.jobs.filter(job => outcomeOf(job) === 'red');
  const lines = await Promise.all(failed.map(async ({ id, name }) => {
    const errors = await github.jobLog(id).then(errorsIn, error => [`没能读到日志：${shortened(error.message)}`]);
    return errors.length === 0 ? [`· ${name}`] : errors.map(error => `· ${name}：${error}`);
  }));
  return lines.flat();
}

async function runsOf(github, watched, trigger) {
  const recent = await github.recentRuns({ workflow: watched.workflow, event: 'push', most: RUNS_READ });
  if (trigger !== undefined && !recent.some(({ id }) => String(id) === trigger.id)) {
    const run = await github.run(trigger.id);
    recent.push({ id: run.id, attempt: run.run_attempt, sha: run.head_sha, url: run.html_url, event: run.event, createdAt: run.created_at, completed: run.status === 'completed', conclusion: run.conclusion });
  }
  return recent.map(run => {
    const finished = run.completed ? run.attempt : run.attempt - 1;
    return { ...run, finishedAttempts: String(run.id) === trigger?.id ? Math.max(finished, trigger.attempt) : finished };
  });
}

export async function report({ watched, github, trigger, repository, triage, loadState, loadDetails, post, repeatFailedJobs }) {
  const runs = await runsOf(github, watched, trigger);
  const attempts = (await Promise.all(runs.map(run => attemptsOf(github, run, runs)))).flat();
  const previous = await loadState();
  const { broken, recovered, suspects, repeat, state } = decide(watched, runs, attempts, previous);
  if (repeat !== undefined) {
    await repeatFailedJobs(repeat).catch(error => {
      console.log(`::warning::Could not rerun the failed jobs of run ${repeat.id}: ${error.message}`);
    });
  }
  if (broken.length > 0) {
    const latest = broken.map(({ last }) => last).toSorted((a, b) => byPush(b.run, a.run) || b.attempt - a.attempt)[0];
    const details = await loadDetails(latest).catch(error => {
      console.warn(`Could not read what failed in run ${latest.run.id}: ${error.message}`);
      return [];
    });
    const stillRed = Object.keys(previous?.red ?? {}).filter(surface => state.red[surface] !== undefined);
    await post(redCard({ watched, broken, stillRed, latest, details, candidates: await candidatesFor(github, broken), repository, triage }));
  }
  if (recovered.length > 0) await post(greenCard({ watched, recovered, latest: attempts.filter(({ surfaces }) => surfaces.size > 0).toSorted((a, b) => byPush(b.run, a.run))[0].run }));
  return { broken, recovered, suspects, repeat, state };
}

function download(repo, runId, ...selection) {
  const dir = mkdtempSync(join(tmpdir(), 'main-status-'));
  execFileSync('gh', ['run', 'download', String(runId), '--repo', repo, ...selection, '--dir', dir], { stdio: ['ignore', 'ignore', 'pipe'], timeout: DOWNLOAD_TIMEOUT });
  return dir;
}

function required(values) {
  const missing = Object.keys(values).filter(name => !values[name]);
  if (missing.length > 0) throw new Error(`Missing ${missing.join(', ')}`);
}

async function main() {
  const { values } = parseArgs({ options: { workflow: { type: 'string' }, 'run-id': { type: 'string' }, 'run-attempt': { type: 'string' }, 'state-out': { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  const dryRun = values['dry-run'];
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repo, FEISHU_E2E_WEBHOOK: webhook, FEISHU_E2E_SECRET: secret, FEISHU_E2E_TRIAGE_USER: triageName } = process.env;
  required({ GH_TOKEN: token, GITHUB_REPOSITORY: repo });
  if (!dryRun) required({ FEISHU_E2E_WEBHOOK: webhook, FEISHU_E2E_SECRET: secret, FEISHU_E2E_TRIAGE_USER: triageName, '--workflow': values.workflow, '--run-id': values['run-id'], '--run-attempt': values['run-attempt'], '--state-out': values['state-out'] });
  const watched = WATCHED[values.workflow];
  if (watched === undefined) throw new Error(`--workflow must be one of ${Object.keys(WATCHED).join(', ')}`);
  const github = githubClient({ token, repo, apiUrl: process.env.GITHUB_API_URL });
  const { broken, recovered, suspects, repeat, state } = await report({
    watched,
    github,
    trigger: values['run-id'] === undefined ? undefined : { id: values['run-id'], attempt: Number(values['run-attempt']) },
    repository: `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}`,
    triage: triageName ? triageUser(triageName) : undefined,
    loadState: async () => {
      const runId = await github.newestMainArtifactRun(watched.state);
      return runId === undefined ? undefined : JSON.parse(readFileSync(join(download(repo, runId, '--name', watched.state), 'state.json'), 'utf8'));
    },
    loadDetails: watched === WATCHED.E2E ? latest => failedCases(latest, async runId => readResults(download(repo, runId, '--pattern', 'e2e-results-*'))) : latest => failedJobs(latest, github),
    post: dryRun ? async message => console.log(JSON.stringify(message, null, 2)) : message => send({ webhook, secret, card: message }),
    repeatFailedJobs: dryRun ? async run => console.log(`Would rerun the failed jobs of ${run.url}`) : run => github.rerunFailedJobs(run.id),
  });
  console.log(`${values.workflow}. New red: ${listed(broken) || 'none'}. Recovered: ${listed(recovered) || 'none'}. Red once: ${listed(suspects) || 'none'}. Rerun: ${repeat?.url ?? 'none'}. Still red: ${Object.keys(state.red).join(', ') || 'none'}.`);
  if (values['state-out'] !== undefined) {
    mkdirSync(dirname(values['state-out']), { recursive: true });
    writeFileSync(values['state-out'], `${JSON.stringify(state)}\n`);
  }
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
