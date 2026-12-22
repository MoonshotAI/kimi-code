import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { button, candidateSection, githubClient, heading, plain, readResults, send, shortened, triageRequest, triageUser } from './e2e-nightly-notify.mjs';

export const STATE_ARTIFACT = 'e2e-main-status';
export const IN_A_ROW = 2;
const RUNS_READ = 12;
const BUILD = 'Build';
const MOST_CASES = 8;
const DOWNLOAD_TIMEOUT = 60_000;
const OUTCOMES = { success: 'green', failure: 'red', timed_out: 'red', cancelled: 'red' };
const REASONS = { failure: '失败', timed_out: '超时', cancelled: '超时或被取消' };
const MATRIX_SUFFIX = / \(optional(?:, \d+\/\d+)?\)$/;

export function surfacesOf(jobs) {
  const surfaces = new Map();
  for (const { name, conclusion } of jobs) {
    const outcome = OUTCOMES[conclusion];
    if (outcome === undefined) continue;
    const surface = name.replace(MATRIX_SUFFIX, '');
    const seen = surfaces.get(surface) ?? { outcome, reasons: [] };
    if (outcome === 'red') seen.outcome = 'red';
    if (outcome === 'red' && !seen.reasons.includes(REASONS[conclusion])) seen.reasons.push(REASONS[conclusion]);
    surfaces.set(surface, seen);
  }
  return surfaces;
}

export function decide(runs, state = { red: {}, recovered: [] }) {
  const ordered = runs.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).map(run => ({ run, surfaces: surfacesOf(run.jobs) }));
  const red = { ...state.red };
  const recovered = [...state.recovered];
  const broken = [];
  const names = new Set(ordered.flatMap(({ surfaces }) => [...surfaces.keys()]));
  for (const surface of [...names].toSorted((a, b) => a.localeCompare(b))) {
    const history = ordered.filter(({ surfaces }) => surfaces.has(surface)).map(({ run, surfaces }) => ({ run, ...surfaces.get(surface) }));
    const latest = history.at(-1).outcome;
    const other = history.findLastIndex(({ outcome }) => outcome !== latest);
    const streak = history.slice(other + 1);
    if (streak.length < IN_A_ROW) continue;
    if (latest === 'red' && red[surface] === undefined) {
      const first = streak[0].run;
      red[surface] = { since: first.createdAt };
      broken.push({ surface, times: streak.length, reasons: [...new Set(streak.flatMap(({ reasons }) => reasons))], first, last: streak.at(-1).run, base: history[other]?.run });
    } else if (latest === 'green' && red[surface] !== undefined) {
      recovered.push({ surface, since: red[surface].since });
      delete red[surface];
    }
  }
  const built = ordered.filter(({ surfaces }) => surfaces.get(BUILD)?.outcome === 'green');
  if (built.length >= IN_A_ROW) for (const surface of Object.keys(red)) if (!names.has(surface)) delete red[surface];
  const over = Object.keys(red).length === 0 && recovered.length > 0;
  return { broken, recovered: over ? recovered : [], state: { red, recovered: over ? [] : recovered } };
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
  for (const { project, title, note } of results.flatMap(result => result.failures ?? [])) {
    const seen = cases.get(title) ?? { projects: new Set(), note };
    seen.projects.add(project);
    cases.set(title, seen);
  }
  const errors = [...new Set(results.flatMap(result => [...(result.errors ?? []), ...(result.unreadable === undefined ? [] : [result.unreadable])]))].slice(0, MOST_CASES).map(error => `· 用例以外的错误：${shortened(error)}`);
  const lines = [...cases].slice(0, MOST_CASES).map(([title, { projects, note }]) => `· ${title}（${[...projects].join('、')}）${note ? `：${shortened(note)}` : ''}`);
  return [...lines, ...(cases.size > MOST_CASES ? [`……另有 ${cases.size - MOST_CASES} 条，完整的在运行页的摘要里`] : []), ...errors];
}

export function redCard({ broken, stillRed, latest, results, candidates, repository, triage }) {
  const elements = [plain(broken.map(({ surface, times, reasons }) => `· ${surface}：连续 ${times} 次没通过（${reasons.join('、')}）`))];
  if (stillRed.length > 0) elements.push(plain([`之前已经提醒过、还没恢复：${stillRed.join('、')}`]));
  const cases = caseLines(results);
  elements.push(heading(`最近一次没通过的用例（${latest.sha.slice(0, 9)}）`), plain(cases.length > 0 ? cases : ['没有读到用例级的结果，请看运行页里各作业的日志']));
  for (const group of candidates) {
    if (group.base === undefined && group.error === undefined) elements.push(plain([`${group.jobs.join('、')}：最近 ${RUNS_READ} 次合并后运行里没有通过的记录，列不出候选提交`]));
    else elements.push(...candidateSection({ head_sha: group.head, repository: { html_url: repository } }, group.error === undefined ? { groups: [group] } : group, () => true));
  }
  elements.push({ tag: 'hr' }, { tag: 'action', actions: [button('查看最近一次运行', latest.url, 'primary')] });
  if (triage !== undefined) elements.push(triageRequest(triage, latest.url));
  return card('red', `主线 E2E 连续没通过 · ${listed(broken)}`, elements);
}

export function greenCard({ recovered, latest }) {
  return card('green', `主线 E2E 恢复了 · ${listed(recovered)}`, [
    plain(recovered.map(({ surface, since }) => `· ${surface}：从 ${beijingTime(since)} 的提交开始没通过，现在连续 ${IN_A_ROW} 次通过`)),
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
      return { ...group, ...(await github.commitsBetween(group.base.sha, group.head)) };
    } catch (error) {
      return { head: group.head, error: error.message };
    }
  }));
}

export async function report({ github, workflow, runId, repository, triage, loadState, loadResults, post }) {
  const recent = await github.recentRuns({ workflow, event: 'push', status: 'completed', most: RUNS_READ });
  if (runId !== undefined && !recent.some(({ id }) => String(id) === String(runId))) {
    const run = await github.run(runId);
    recent.push({ id: run.id, attempt: run.run_attempt, sha: run.head_sha, url: run.html_url, event: run.event, createdAt: run.created_at });
  }
  const runs = await Promise.all(recent.map(async run => ({ ...run, jobs: await github.jobs(run.id, run.attempt) })));
  const previous = await loadState();
  const { broken, recovered, state } = decide(runs, previous);
  if (broken.length > 0) {
    const latest = broken.map(({ last }) => last).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const results = await loadResults(latest.id).catch(error => {
      console.warn(`Could not read the failed cases of run ${latest.id}: ${error.message}`);
      return [];
    });
    const stillRed = Object.keys(previous?.red ?? {}).filter(surface => state.red[surface] !== undefined);
    await post(redCard({ broken, stillRed, latest, results, candidates: await candidatesFor(github, broken), repository, triage }));
  }
  if (recovered.length > 0) await post(greenCard({ recovered, latest: runs.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0] }));
  return { broken, recovered, state };
}

function download(repo, runId, ...selection) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-main-status-'));
  execFileSync('gh', ['run', 'download', String(runId), '--repo', repo, ...selection, '--dir', dir], { stdio: ['ignore', 'ignore', 'pipe'], timeout: DOWNLOAD_TIMEOUT });
  return dir;
}

async function main() {
  const { values } = parseArgs({ options: { 'run-id': { type: 'string' }, 'state-out': { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  const dryRun = values['dry-run'];
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repo, FEISHU_E2E_WEBHOOK: webhook, FEISHU_E2E_SECRET: secret, FEISHU_E2E_TRIAGE_USER: triageName } = process.env;
  const required = { GH_TOKEN: token, GITHUB_REPOSITORY: repo, ...(dryRun ? {} : { FEISHU_E2E_WEBHOOK: webhook, FEISHU_E2E_SECRET: secret, FEISHU_E2E_TRIAGE_USER: triageName, '--state-out': values['state-out'] }) };
  const missing = Object.keys(required).filter(name => !required[name]);
  if (missing.length > 0) throw new Error(`Missing ${missing.join(', ')}`);
  const github = githubClient({ token, repo, apiUrl: process.env.GITHUB_API_URL });
  const { broken, recovered, state } = await report({
    github,
    workflow: 'e2e.yml',
    runId: values['run-id'],
    repository: `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}`,
    triage: triageName ? triageUser(triageName) : undefined,
    loadState: async () => {
      const [last] = await github.recentRuns({ workflow: 'e2e-main-status.yml', event: 'workflow_run', status: 'success', most: 1 });
      return last === undefined ? undefined : JSON.parse(readFileSync(join(download(repo, last.id, '--name', STATE_ARTIFACT), 'state.json'), 'utf8'));
    },
    loadResults: async runId => readResults(download(repo, runId, '--pattern', 'e2e-results-*')),
    post: dryRun ? async message => console.log(JSON.stringify(message, null, 2)) : message => send({ webhook, secret, card: message }),
  });
  console.log(`New red: ${listed(broken) || 'none'}. Recovered: ${listed(recovered) || 'none'}. Still red: ${Object.keys(state.red).join(', ') || 'none'}.`);
  if (values['state-out'] !== undefined) {
    mkdirSync(dirname(values['state-out']), { recursive: true });
    writeFileSync(values['state-out'], `${JSON.stringify(state)}\n`);
  }
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
