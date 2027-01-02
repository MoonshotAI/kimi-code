import { createHmac } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { partialEvidence, sourceOf } from './test-infra/shard-progress.mjs';
import { journeyCatalog, previousCatalog, withHistoricalCatalog } from './test-infra/journey-history.mjs';
import { kindOf, readCaseCatalog } from './e2e-catalog.mjs';
import { COVERAGE_NIGHTS, loadRunMap } from './e2e-feature-coverage.mjs';
import { commitsBetween, isNightlyRun, newestMainArtifactRun, ranSelfTests, recentRuns } from './main-history.mjs';
import { crossNight, downloadHistory, EARLIER_NIGHTS, ghDownload, markText, MOST_NIGHTS, nightIndex, nightRecord, resultPart, validCase } from './nightly-history.mjs';
import { PERF_JOB, readMetricDocuments, REPEAT_JOB, scorecard, scorecardMarkdown } from './nightly-scorecard.mjs';

const MOST_CASES = 15;
const MOST_COMMITS = 20;
const MOST_PUSHES = 10;
const MOST_ACTIONS = 5;
const LONGEST_NOTE = 240;
const LONGEST_SUBJECT = 120;
const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const TRIAGE_NAME = /^[\p{L}\p{N}_.-]+$/u;

const PLATFORMS = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' };
const ARTIFACT_NODES = new Map([['e2e-results-artifacts-linux-node-lts', '最新 LTS Node']]);

const EVENTS = { schedule: '定时运行', workflow_dispatch: '手动运行', push: '合并后运行', pull_request: 'PR 上运行' };
const REHEARSAL = '【测试】';
const RUN_ID = /^\d+$/;

const CONCLUSIONS = { failure: '失败', cancelled: '被取消', timed_out: '超时', action_required: '等人批准', neutral: '结果不明' };

export const CASE_STATUSES = { failed: '', timedOut: '（超时）', interrupted: '（被中断）' };

const VERDICTS = ['每次都复现', '时有时无', '复跑都通过', '没有复跑'];
export const UNIT_JOBS = ['Windows unit tests', 'macOS unit tests', 'Linux unit tests on the latest LTS Node'];
export const COVERAGE_JOB = 'Unit test coverage';
export const ARTIFACT_JOB = 'Release artifacts';
const PARTS = [
  { key: 'e2e', title: 'E2E', fullResults: '运行页的摘要里', candidates: true },
  { key: 'repeat', title: '每条用例重复跑三遍（找竞态，每晚轮到七分之一的场景文件）', fullResults: '运行页的摘要里', candidates: false },
  { key: 'unit', title: '单元测试', fullResults: '各片作业的日志里', candidates: true },
  { key: 'artifacts', title: '发布产物', fullResults: '各作业的日志里', candidates: true },
  { key: 'perf', title: '性能（和上一个发布版比、长会话）', fullResults: '作业的日志里', candidates: true },
];
const MARK_ORDER = ['new', 'persistent', 'flaky', 'gap', 'unknown'];
const MARK_NAMES = { new: '新出现', persistent: '连红', flaky: '偶发', gap: '中间缺记录', unknown: '之前几晚没有记录' };
const SELF_TEST_ACTION = /^(\w+) (?:positive|negative): /;
const SHARD = /, \d+\/\d+\)$/;
const PULL_REQUEST = /^(.*?)\s*\(#(\d+)\)$/;

const NEVER_AT_NIGHT = /^(?:Check PR E2E execution|Windows .+ after Linux) \(/;
const DAYTIME_JOB = /^(?:Build|TUI|ACP|Desktop|Web)(?:\s|\()/;

function settled(conclusion) {
  return conclusion === 'success' || conclusion === 'skipped';
}

function brokenStep(job) {
  return (job.steps ?? []).find(step => step.conclusion !== null && !settled(step.conclusion))?.name;
}

export function jobReport(jobs) {
  const finished = jobs.filter(job => job.status === 'completed');
  const broken = finished.filter(job => !settled(job.conclusion)).map(job => ({ name: job.name, conclusion: job.conclusion, step: brokenStep(job) }));
  return { broken, skipped: finished.filter(job => job.conclusion === 'skipped' && !NEVER_AT_NIGHT.test(job.name)).length };
}

export function readResults(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => join(entry.parentPath, entry.name))
    .toSorted()
    .map(path => resultsIn(path, relative(dir, path)));
}

function resultsIn(path, name) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { unreadable: `${name}：${error.message}` };
  }
  const shaped = typeof parsed?.platform === 'string' && Array.isArray(parsed.errors) && Array.isArray(parsed.failures) && (parsed.shard === null || typeof parsed.shard?.total === 'number');
  if (!shaped || (parsed.cases !== undefined && (!Array.isArray(parsed.cases) || !parsed.cases.every(validCase)))
      || parsed.failures.some(failure => typeof failure?.title !== 'string')) return { unreadable: `${name}：不是 run-summary 写出的结果格式` };
  const [folder, ...inside] = name.split(/[\\/]/);
  return inside.length === 0 ? parsed : { ...parsed, source: folder };
}

function placeOf(result, label) {
  const shard = result.shard === null ? '' : `（第 ${result.shard.current}/${result.shard.total} 片）`;
  const platform = PLATFORMS[result.platform] ?? result.platform;
  const node = ARTIFACT_NODES.get(result.source);
  return `${node === undefined ? `${platform} ` : `${platform}（${node}）`}· ${label}${shard}`;
}

export function shortened(text, longest = LONGEST_NOTE) {
  const line = text.replaceAll(/\s+/g, ' ').trim();
  return line.length > longest ? `${line.slice(0, longest)}…` : line;
}

function rerunTag(rerun, policy) {
  if (rerun === undefined) return policy === undefined ? '没有复跑' : `没有复跑：一个作业只复跑 ${policy.most} 条，用户场景优先`;
  if (rerun.error !== undefined) return '复跑出错';
  const done = rerun.failed + rerun.passed;
  if (done === 0) return '复跑没跑完';
  return `复现 ${rerun.failed}/${done}${rerun.unfinished > 0 ? `，另 ${rerun.unfinished} 次没跑完` : ''}`;
}

function verdict(rerun) {
  if (rerun === undefined || rerun.error !== undefined || rerun.failed + rerun.passed === 0) return '没有复跑';
  if (rerun.passed === 0) return '每次都复现';
  return rerun.failed === 0 ? '复跑都通过' : '时有时无';
}

function evidence(failure) {
  return failure.rerun ?? failure.repeats;
}

function verdictLine(failures) {
  const counts = failures.map(failure => verdict(evidence(failure)));
  const parts = VERDICTS.map(name => [name, counts.filter(count => count === name).length]).filter(([, count]) => count > 0);
  return `同一提交上复跑的结果（只用来判断能不能稳定复现，作业照样算失败）：${parts.map(([name, count]) => `${name} ${count} 条`).join('，')}`;
}

function caseLine({ title, status, note, rerun, repeats }, policy, mark, suspects = []) {
  const said = shortened(note);
  const doubt = suspects.length === 0 ? '' : `（先查 ${suspects.join('、')}：同一端的自测也没通过）`;
  const tag = repeats === undefined ? rerunTag(rerun, policy) : `重复 ${repeats.total} 遍红 ${repeats.failed} 遍`;
  return `· ${mark === undefined ? '' : `[${markText(mark)}]`}[${tag}] ${title}${CASE_STATUSES[status] ?? `（${status}）`}${doubt}${said === '' ? '' : `：${said}`}`;
}

function groupedCases(results, markOf, suspectsOf = () => []) {
  const groups = new Map();
  const add = (place, line) => groups.set(place, [...(groups.get(place) ?? []), line]);
  for (const result of results) {
    const label = result.repeatEach > 1 ? project => `${project}，每条 ${result.repeatEach} 遍` : project => project;
    for (const error of result.errors) add(placeOf(result, '用例以外的错误'), `· ${shortened(error)}`);
    for (const failure of result.failures) add(placeOf(result, label(failure.project)), caseLine(failure, result.rerun, markOf(result, failure), suspectsOf(result, failure)));
  }
  return [...groups].toSorted(([left], [right]) => left.localeCompare(right));
}

function marker(earlier) {
  if (earlier.every(night => night.missing === true)) return () => undefined;
  const indexes = earlier.map(nightIndex);
  return (result, failure) => crossNight(indexes, result, failure);
}

function crossNightLine(results, markOf, earlier) {
  const marks = results.flatMap(result => result.failures.map(failure => markOf(result, failure))).filter(mark => mark !== undefined);
  if (marks.length === 0) return [];
  const counts = MARK_ORDER.map(kind => [MARK_NAMES[kind], marks.filter(mark => mark.kind === kind).length]).filter(([, count]) => count > 0);
  const lost = earlier.filter(night => night.missing === true).length;
  const compared = `对照前 ${earlier.length - lost} 晚的记录${lost > 0 ? `，另有 ${lost} 晚没读到` : ''}`;
  return [`跨夜比较（${compared}）：${counts.map(([name, count]) => `${name} ${count} 条`).join('，')}`];
}

function caseLines(groups, fullResults) {
  const lines = [];
  let listed = 0;
  let left = 0;
  for (const [place, cases] of groups) {
    const room = Math.max(0, MOST_CASES - listed);
    if (room > 0) lines.push(place, ...cases.slice(0, room));
    listed += Math.min(room, cases.length);
    left += Math.max(0, cases.length - room);
  }
  if (left > 0) lines.push(`……另有 ${left} 条没列出，完整的结果在${fullResults}`);
  return lines;
}

function jobLine({ name, conclusion, step }) {
  return `· ${name}：${CONCLUSIONS[conclusion] ?? conclusion}${step === undefined ? '' : `，在「${step}」这一步`}`;
}

function beijingDate(timestamp) {
  return new Date(Date.parse(timestamp) + BEIJING_OFFSET).toISOString().slice(0, 10);
}

function lark(text) {
  return { tag: 'div', text: { tag: 'lark_md', content: text } };
}

export function heading(text) {
  return lark(`**${text}**`);
}

export function plain(lines) {
  return { tag: 'div', text: { tag: 'plain_text', content: lines.join('\n') } };
}

export function button(text, url, type = 'default') {
  return { tag: 'button', type, text: { tag: 'plain_text', content: text }, url };
}

function commitLine({ sha, subject, by }) {
  const pull = PULL_REQUEST.exec(subject);
  const line = pull === null ? `· ${sha.slice(0, 9)} ${shortened(subject, LONGEST_SUBJECT)}` : `· #${pull[2]} ${shortened(pull[1], LONGEST_SUBJECT)}`;
  return by === undefined ? line : `${line}（${by}）`;
}

function runLink(base) {
  return `[${EVENTS[base.event] ?? base.event} · ${base.sha.slice(0, 9)}](${base.url})`;
}

function candidateLines(run, { jobs, base, status, total, commits }, listed) {
  const names = jobs.join('、');
  if (base === undefined) return [plain([`${names}：最近 ${MOST_NIGHTS} 次每晚运行和 ${MOST_PUSHES} 次全绿的合并后运行里都没有通过的记录，列不出候选提交`])];
  if (status === 'identical') return [lark(`${names}：上次通过的${runLink(base)}测的就是这个提交，之后没有新提交。`)];
  if (status === 'behind' || status === 'diverged') return [lark(`${names}：上次通过的${runLink(base)}不在这个提交之前，列不出候选提交。`)];
  const fresh = commits.filter(({ sha }) => !listed.has(sha));
  const shown = fresh.slice(0, Math.max(0, MOST_COMMITS - listed.size));
  for (const { sha } of shown) listed.add(sha);
  const repeated = commits.length - fresh.length;
  const left = total - repeated - shown.length;
  const lines = [...(repeated > 0 ? [`上面已列出的 ${repeated} 个不再重复`] : []), ...shown.map(commitLine), ...(left > 0 ? [`……另有 ${left} 个提交，完整的列表点「查看全部」`] : [])];
  const since = lark(`${names}：从上次通过的${runLink(base)}算起 ${total} 个提交，[查看全部](${run.repository.html_url}/compare/${base.sha}...${run.head_sha})`);
  return lines.length === 0 ? [since] : [since, plain(lines)];
}

export function candidateSection(run, candidates, inPart) {
  const title = heading('上次通过以来的提交');
  if (candidates.error !== undefined) return [title, plain([`没能读到候选提交：${shortened(candidates.error)}`])];
  const groups = candidates.groups.map(group => ({ ...group, jobs: group.jobs.filter(inPart) })).filter(group => group.jobs.length > 0);
  const listed = new Set();
  return groups.length === 0 ? [] : [title, ...groups.flatMap(group => candidateLines(run, group, listed))];
}

export function triageUser(value) {
  if (!TRIAGE_NAME.test(value)) throw new Error("FEISHU_E2E_TRIAGE_USER must be the name to write after @, made of letters, digits, '.', '_' or '-'");
  return value;
}

export function triageRequest(user, url) {
  return {
    tag: 'div',
    text: {
      tag: 'lark_md',
      content: `@${triageUser(user)} 看到这条消息后，请立刻打开这次运行 [${url}](${url})，分析报错的根因是哪个 PR 引入的，然后 @ 提这个 PR 的人，让对方去修。`,
    },
  };
}

function partOf(name) {
  if ([...UNIT_JOBS, COVERAGE_JOB].some(job => name.startsWith(`${job} / `))) return 'unit';
  if (name.startsWith(`${ARTIFACT_JOB} (`)) return 'artifacts';
  if (name.startsWith(PERF_JOB)) return 'perf';
  return name.startsWith(REPEAT_JOB) ? 'repeat' : 'e2e';
}

function somethingFailed(jobs, results) {
  return jobReport(jobs).broken.length > 0 || results.some(result => result.unreadable !== undefined || result.errors.length > 0 || result.failures.length > 0);
}

function isToolCheck({ file }) {
  return typeof file === 'string' && kindOf(file) !== 'scenario';
}

function surfaceKey(result, { projectName }) {
  return `${result.platform}/${projectName?.split('-')[0]}`;
}

function suspectActions(results, catalog) {
  const failing = new Map();
  for (const result of results) {
    for (const failure of result.failures) {
      const action = isToolCheck(failure) ? SELF_TEST_ACTION.exec(failure.title)?.[1] : undefined;
      if (action === undefined) continue;
      const key = surfaceKey(result, failure);
      failing.set(key, (failing.get(key) ?? new Set()).add(action));
    }
  }
  const used = new Map(catalog?.cases.map(entry => [entry.file, entry.actions ?? []]));
  return (result, failure) => (isToolCheck(failure) ? [] : (used.get(failure.file) ?? []).filter(action => failing.get(surfaceKey(result, failure))?.has(action)));
}

function verdictSection(results, execution, suspectsOf) {
  const found = results.flatMap(result => result.failures.map(failure => ({ result, failure })));
  const tools = found.filter(({ failure }) => isToolCheck(failure));
  const scenarios = found.filter(({ failure }) => typeof failure.file === 'string' && !isToolCheck(failure));
  const others = found.length - tools.length - scenarios.length;
  const actions = [...new Set(tools.map(({ failure }) => SELF_TEST_ACTION.exec(failure.title)?.[1]).filter(action => action !== undefined))];
  const doubtful = scenarios.filter(({ result, failure }) => suspectsOf(result, failure).length > 0).length;
  const unproven = execution?.complete === true ? '全部通过' : '没有失败的记录，但结果不齐，不能算通过';
  const named = actions.length === 0 ? '' : `，涉及 ${actions.slice(0, MOST_ACTIONS).join('、')}${actions.length > MOST_ACTIONS ? ` 等 ${actions.length} 个动作` : ''}`;
  return [heading('结论'), plain([
    `· 测试工具：${tools.length === 0 ? unproven : `${tools.length} 条检查没通过${named}`}`,
    `· 用户场景：${scenarios.length === 0 ? unproven : `${scenarios.length} 条没通过${doubtful > 0 ? `，其中 ${doubtful} 条用到的动作自测也没通过，先查驱动或界面改动` : ''}`}`,
    ...(others > 0 ? [`· 引擎随机探索等其他检查：${others} 条没通过`] : []),
  ])];
}

function toolChecksLast(results, group) {
  const only = tools => results.map(result => ({ ...result, errors: tools ? [] : result.errors, failures: result.failures.filter(failure => isToolCheck(failure) === tools) }));
  return [...group(only(false)), ...group(only(true)).map(([place, cases]) => [`${place} · 驱动自测`, cases])];
}

function caseSection(results, part, history, suspectsOf) {
  const earlier = history.slice(0, EARLIER_NIGHTS);
  const markOf = marker(earlier);
  const group = listed => groupedCases(listed, markOf, suspectsOf);
  const groups = part.key === 'e2e' ? toolChecksLast(results, group) : group(results);
  if (groups.length === 0) return [];
  const failures = results.flatMap(result => result.failures);
  const lines = caseLines(groups, part.fullResults);
  const reran = failures.length > 0 && (results.some(result => result.rerun !== undefined) || failures.some(failure => failure.repeats !== undefined));
  const header = [...(reran ? [verdictLine(failures)] : []), ...crossNightLine(results, markOf, earlier)];
  return [heading(failures.length > 0 ? `没通过的用例（${failures.length} 条）` : '用例以外的错误'), plain([...header, ...lines])];
}

function partSection(run, part, jobs, results, { candidates, history, execution, catalog }) {
  const ran = jobs.filter(job => job.status === 'completed' && job.conclusion !== 'skipped');
  const { broken, skipped } = jobReport(jobs);
  const suspectsOf = part.key === 'e2e' ? suspectActions(results, catalog) : undefined;
  const cases = caseSection(results, part, history, suspectsOf);
  if (broken.length === 0 && cases.length === 0) return ran.length === 0 ? [] : [{ tag: 'hr' }, lark(`**【${part.title}】**${ran.length} 个作业全部通过`)];
  const elements = [{ tag: 'hr' }, lark(`**【${part.title}】**`)];
  if (part.key === 'e2e' && results.length > 0) elements.push(...verdictSection(results, execution, suspectsOf));
  if (broken.length > 0) {
    const lines = broken.map(jobLine);
    if (skipped > 0) lines.push(`另有 ${skipped} 个作业被跳过，没有运行`);
    elements.push(heading(`没通过的作业（${broken.length} 个）`), plain(lines));
  }
  elements.push(...cases);
  if (candidates !== undefined && part.candidates) elements.push(...candidateSection(run, candidates, name => partOf(name) === part.key));
  return elements;
}

function nightlyFailureCard(run, elements, triage, rehearsal) {
  return {
    config: { wide_screen_mode: true },
    header: { template: 'red', title: { tag: 'plain_text', content: `${rehearsal ? REHEARSAL : ''}每晚测试没通过 · ${beijingDate(run.run_started_at ?? run.created_at)}` } },
    elements: triage === undefined ? elements : [...elements, triageRequest(triage, run.html_url)],
  };
}

export function failureCard({ run, jobs, results, triage, rehearsal = false, candidates, history = [], scorecardLine, execution, catalog }) {
  if (!somethingFailed(jobs, results)) return undefined;
  const readable = results.filter(result => result.unreadable === undefined);
  const unreadable = results.filter(result => result.unreadable !== undefined);
  const elements = [plain([`${run.head_branch}@${run.head_sha.slice(0, 9)} · ${EVENTS[run.event] ?? run.event}`, ...(scorecardLine === undefined ? [] : [scorecardLine])])];
  for (const part of PARTS) {
    const partJobs = jobs.filter(job => partOf(job.name) === part.key);
    elements.push(...partSection(run, part, partJobs, readable.filter(result => resultPart(result) === part.key), { candidates, history, execution, catalog }));
  }
  if (unreadable.length > 0) elements.push({ tag: 'hr' }, plain(['结果文件没读全，有些用例没有列出', ...unreadable.map(result => `· ${shortened(result.unreadable)}`)]));
  elements.push(
    { tag: 'hr' },
    { tag: 'note', elements: [{ tag: 'plain_text', content: '各作业的报告和失败附件在运行页的 Artifacts 里' }] },
    { tag: 'action', actions: [button('查看这次运行', run.html_url, 'primary')] },
  );
  return nightlyFailureCard(run, elements, triage, rehearsal);
}

export function briefFailureCard({ run, jobs, results, triage, rehearsal = false, resultsDownloadFailed = false }) {
  if (!somethingFailed(jobs, results)) return undefined;
  const broken = jobReport(jobs).broken.length;
  const readable = results.filter(result => result.unreadable === undefined);
  const failed = readable.reduce((sum, result) => sum + result.failures.length + result.errors.length, 0);
  const missing = readable.length < results.length || resultsDownloadFailed;
  const countLines = broken === 0 && failed === 0
    ? ['部分结果文件未读全，没能统计失败数']
    : [`没通过作业 ${broken} 个，失败用例/错误 ${failed} 条`, ...(missing ? ['部分结果文件未读全'] : [])];
  return nightlyFailureCard(run, [
    plain([`${run.head_branch}@${run.head_sha.slice(0, 9)} · ${EVENTS[run.event] ?? run.event}`, ...countLines]),
    { tag: 'action', actions: [button('查看运行详情', run.html_url, 'primary')] },
  ], triage, rehearsal);
}

export function signature(timestamp, secret) {
  return createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
}

export async function send({ webhook, secret, card, now = Date.now, fetchImpl = fetch }) {
  const timestamp = String(Math.floor(now() / 1000));
  const response = await fetchImpl(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ timestamp, sign: signature(timestamp, secret), msg_type: 'interactive', card }),
  });
  const text = await response.text();
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    reply = undefined;
  }
  const code = reply?.code ?? reply?.StatusCode;
  if (!response.ok || code !== 0) throw new Error(`Feishu did not accept the message: HTTP ${response.status}, ${text.slice(0, 300)}`);
}

export function githubClient({ token, repo, apiUrl = 'https://api.github.com', fetchImpl = fetch }) {
  const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28' };
  async function get(path, text = false) {
    const response = await fetchImpl(`${apiUrl}/${path}`, { headers, ...(text && { signal: AbortSignal.timeout(15000) }) });
    if (!response.ok) throw new Error(`GET ${path} failed with HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    return text ? response.text() : response.json();
  }
  return {
    jobLog: id => get(`repos/${repo}/actions/jobs/${id}/logs`, true),
    run: runId => get(`repos/${repo}/actions/runs/${runId}`),
    jobs: async (runId, attempt) => (await get(`repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`)).jobs,
    recentRuns: options => recentRuns({ get, repo, ...options }),
    mainHead: async () => (await get(`repos/${repo}/git/ref/heads/main`)).object.sha,
    commitsBetween: (base, head) => commitsBetween({ get, repo, base, head }),
    newestMainArtifactRun: name => newestMainArtifactRun({ get, repo, name }),
    rerunFailedJobs: async runId => {
      const path = `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`;
      const response = await fetchImpl(`${apiUrl}/${path}`, { method: 'POST', headers });
      if (!response.ok) throw new Error(`POST ${path} failed with HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    },
  };
}

export function unknownOutcomeCard({ runUrl, reason, triage, rehearsal = false }) {
  const elements = [
    plain(['通知作业没能读到这次运行的结果，不知道有没有作业没通过。', `原因：${shortened(reason)}`]),
    { tag: 'hr' },
    { tag: 'action', actions: [button('查看这次运行', runUrl, 'primary')] },
  ];
  if (triage !== undefined) elements.push(triageRequest(triage, runUrl));
  return { config: { wide_screen_mode: true }, header: { template: 'orange', title: { tag: 'plain_text', content: `${rehearsal ? REHEARSAL : ''}每晚测试：没能读到结果` } }, elements };
}

function onlyScenariosFailed(name, results) {
  const source = sourceOf(name)?.source;
  const own = results.filter(result => result.source === source && source !== undefined);
  const failures = own.flatMap(result => result.failures ?? []);
  return failures.length > 0 && own.every(result => result.errors?.length === 0) && !failures.some(isToolCheck);
}

function passedIn(candidate, jobs, scenarioOnly) {
  const passed = jobs.filter(job => job.conclusion === 'success').map(job => job.name);
  const exact = new Set(passed);
  if (candidate.event !== 'push') return name => exact.has(name);
  const surfaces = new Set(passed.map(name => name.replace(SHARD, ')')));
  const full = ranSelfTests(jobs);
  return name => (scenarioOnly(name) ? surfaces.has(name.replace(SHARD, ')')) : full && exact.has(name));
}

async function basesFor(github, run, names, scenarioOnly) {
  const window = { workflow: run.workflow_id, currentRunId: run.id, createdBefore: run.created_at };
  const pushes = await github.recentRuns({ ...window, event: 'push', status: 'success', most: MOST_PUSHES });
  const nights = await github.recentRuns({ ...window, event: 'schedule', most: MOST_NIGHTS, match: isNightlyRun });
  const bases = new Map();
  for (const candidate of [...pushes, ...nights].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const pending = names.filter(name => !bases.has(name));
    if (pending.length === 0) break;
    const passed = passedIn(candidate, await github.jobs(candidate.id, candidate.attempt), scenarioOnly);
    for (const name of pending) if (passed(name)) bases.set(name, candidate);
  }
  return bases;
}

async function candidatesFor(github, run, jobs, results) {
  const names = jobReport(jobs).broken.map(job => job.name);
  try {
    const bases = await basesFor(github, run, names, name => onlyScenariosFailed(name, results));
    const groups = [];
    for (const name of names) {
      const base = bases.get(name);
      const group = groups.find(entry => entry.base?.id === base?.id);
      if (group === undefined) groups.push({ jobs: [name], base });
      else group.jobs.push(name);
    }
    const ordered = groups.toSorted((a, b) => (b.base?.createdAt ?? '').localeCompare(a.base?.createdAt ?? ''));
    return { groups: await Promise.all(ordered.map(async group => (group.base === undefined ? group : { ...group, ...(await github.commitsBetween(group.base.sha, run.head_sha)) }))) };
  } catch (error) {
    return { error: error.message };
  }
}

async function earlierNights(loadHistory, run) {
  try {
    return await loadHistory(run);
  } catch (error) {
    return { history: [], problems: [`没能读到前几晚的记录：${shortened(error.message)}`] };
  }
}

export async function interruptedShards({ jobs, github, catalog, run }) {
  const cancelled = jobs.filter(job => ['cancelled', 'timed_out'].includes(job.conclusion)
    && /^(?:(?:Windows|macOS) )?(?:tui|acp|web|desktop|repeat cases three times)\b/i.test(job.name));
  return Promise.all(cancelled.map(async job => {
    const info = { job: job.name, jobId: job.id, complete: false };
    try {
      if (!catalog || !github.jobLog || !Number.isSafeInteger(job.id)) return info;
      const log = await github.jobLog(job.id);
      return { ...info, ...partialEvidence(log, catalog, run, job.name) };
    } catch {
      return info;
    }
  }));
}

export function daytimeFailureCard({ run, jobs, results, resultsDownloadFailed = false }) {
  const broken = jobs.filter(job => DAYTIME_JOB.test(job.name) && job.status === 'completed' && !settled(job.conclusion));
  const readable = results.filter(result => result.unreadable === undefined && result.platform === 'linux');
  const groups = new Map();
  const add = (place, line) => groups.set(place, [...(groups.get(place) ?? []), line]);
  for (const result of readable) {
    for (const failure of result.failures) {
      add(placeOf(result, failure.project), `· ${failure.title}${CASE_STATUSES[failure.status] ?? ''}${failure.note ? `：${shortened(failure.note)}` : ''}`);
    }
  }
  const errors = readable.flatMap(result => result.errors.map(error => `· 用例以外的错误：${shortened(error)}`));
  const failedCount = readable.reduce((sum, result) => sum + result.failures.length, 0);
  if (broken.length === 0 && failedCount === 0 && errors.length === 0) return undefined;
  const elements = [plain([`main@${run.head_sha.slice(0, 9)} · 白天定时 E2E（仅 Linux 用户场景）`])];
  if (broken.length > 0) elements.push(heading(`没通过的作业（${broken.length} 个）`), plain(broken.map(jobLine)));
  if (groups.size > 0 || errors.length > 0) {
    elements.push(heading(failedCount > 0 ? `没通过的用例（${failedCount} 条）` : '用例以外的错误'));
    elements.push(plain([...caseLines(groups, '运行页的摘要'), ...errors]));
  }
  if (resultsDownloadFailed) elements.push(plain(['部分结果文件没读到，完整的失败列表见运行页和作业日志']));
  elements.push({ tag: 'hr' }, { tag: 'action', actions: [button('查看这次运行', run.html_url, 'primary')] });
  return {
    config: { wide_screen_mode: true },
    header: { template: 'red', title: { tag: 'plain_text', content: `白天定时 E2E 没通过 · ${beijingDate(run.run_started_at ?? run.created_at)}` } },
    elements,
  };
}

export function briefDaytimeFailureCard({ run, jobs, results, resultsDownloadFailed = false }) {
  const broken = jobs.filter(job => DAYTIME_JOB.test(job.name) && job.status === 'completed' && !settled(job.conclusion)).length;
  const readable = results.filter(result => result.unreadable === undefined && result.platform === 'linux');
  const failed = readable.reduce((sum, result) => sum + result.failures.length + result.errors.length, 0);
  if (broken === 0 && failed === 0) return undefined;
  const lines = [
    `main@${run.head_sha.slice(0, 9)} · 白天定时 E2E`,
    `没通过作业 ${broken} 个，失败用例/错误 ${failed} 条`,
    ...(resultsDownloadFailed ? ['部分结果文件未读全'] : []),
  ];
  return {
    config: { wide_screen_mode: true },
    header: { template: 'red', title: { tag: 'plain_text', content: `白天定时 E2E 没通过 · ${beijingDate(run.run_started_at ?? run.created_at)}` } },
    elements: [
      plain(lines),
      { tag: 'action', actions: [button('查看运行详情', run.html_url, 'primary')] },
    ],
  };
}

function detailsMarkdown(title, card, triage) {
  const elements = triage === undefined ? card.elements : card.elements.slice(0, -1);
  const blocks = elements.map(element => {
    if (element.tag === 'hr') return '---';
    if (element.tag === 'note') return element.elements.map(item => item.content).join('\n');
    if (element.tag === 'action') return element.actions.map(action => `[${action.text.content}](${action.url})`).join('\n');
    return element.text?.content ?? '';
  }).filter(block => block !== '');
  return `\n## ${title}\n\n${blocks.join('\n\n')}\n`;
}

export async function notifyDaytime({ runId, resultsDir, resultsDownloadFailed = false, github, post, appendSummary = async () => {} }) {
  const run = await github.run(runId);
  const jobs = await github.jobs(runId, run.run_attempt);
  const results = readResults(resultsDir);
  const detailed = daytimeFailureCard({ run, jobs, results, resultsDownloadFailed });
  if (detailed === undefined) return 'passed';
  await appendSummary(detailsMarkdown('白天定时 E2E 失败详情', detailed));
  await post(briefDaytimeFailureCard({ run, jobs, results, resultsDownloadFailed }));
  return 'posted';
}

export async function notify({ runId, runUrl, resultsDir, resultsDownloadFailed = false, triage, rehearsal = false, github, post, appendSummary = async () => {}, loadHistory = async () => ({ history: [], problems: [] }), metrics = { documents: [], problems: [] }, featureMap, mapForRun, catalog, write = () => {} }) {
  let card;
  let summary;
  try {
    const run = await github.run(runId);
    const jobs = await github.jobs(runId, run.run_attempt);
    const results = [...readResults(resultsDir), ...(resultsDownloadFailed ? [{ unreadable: '下载 e2e-results-* artifact 失败' }] : [])];
    const record = nightRecord({ run, jobs, results });
    const partial = await interruptedShards({ jobs, github, catalog, run });
    if (partial.length) record.interruptedShards = partial;
    const { history, problems } = await earlierNights(loadHistory, run);
    const map = mapForRun ? mapForRun(run.head_sha) : featureMap;
    const scores = scorecard({ record, history, metricDocuments: metrics.documents, problems: [...metrics.problems, ...problems], featureMap: map, catalog });
    if (scores.execution) record.execution = scores.execution;
    if (catalog?.commit === record.run.sha && catalog?.reports?.length) record.journeyCatalog = journeyCatalog(catalog);
    write({ record, scorecard: scores });
    if (!somethingFailed(jobs, results)) return scores.execution?.complete === false || scores.repeatExecution?.problems.length ? 'incomplete' : 'passed';
    const detailed = failureCard({ run, jobs, results, triage, rehearsal, candidates: await candidatesFor(github, run, jobs, results), history, scorecardLine: scores.headline, execution: scores.execution, catalog });
    summary = detailsMarkdown('每晚测试失败详情', detailed, triage);
    card = briefFailureCard({ run, jobs, results, triage, rehearsal, resultsDownloadFailed });
  } catch (error) {
    await post(unknownOutcomeCard({ runUrl, reason: error.message, triage, rehearsal }));
    throw error;
  }
  await appendSummary(summary);
  await post(card);
  return 'posted';
}

async function main() {
  const { values } = parseArgs({
    options: {
      'results-dir': { type: 'string' },
      'run-id': { type: 'string' },
      repo: { type: 'string' },
      rehearsal: { type: 'boolean', default: false },
      'results-download-failed': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'history-dir': { type: 'string' },
      'metrics-dir': { type: 'string' },
      'metrics-download-failed': { type: 'boolean', default: false },
      'case-catalog': { type: 'string' },
      daytime: { type: 'boolean', default: false },
      'record-out': { type: 'string' },
      'scorecard-out': { type: 'string' },
    },
  });
  const dryRun = values['dry-run'];
  const settings = {
    '--results-dir': values['results-dir'],
    GITHUB_RUN_ID: values['run-id'] ?? process.env.GITHUB_RUN_ID,
    GITHUB_REPOSITORY: values.repo ?? process.env.GITHUB_REPOSITORY,
    GH_TOKEN: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN,
    ...(dryRun
      ? {}
      : values.daytime
        ? { FEISHU_E2E_WEBHOOK: process.env.FEISHU_E2E_WEBHOOK, FEISHU_E2E_SECRET: process.env.FEISHU_E2E_SECRET }
        : {
            FEISHU_E2E_WEBHOOK: process.env.FEISHU_E2E_WEBHOOK,
            FEISHU_E2E_SECRET: process.env.FEISHU_E2E_SECRET,
            FEISHU_E2E_TRIAGE_USER: process.env.FEISHU_E2E_TRIAGE_USER,
          }),
  };
  const missing = Object.entries(settings)
    .filter(([, value]) => value === undefined || value === '')
    .map(([name]) => name);
  if (missing.length > 0) throw new Error(`Missing ${missing.join(', ')}; the Feishu webhook, its signing secret and the user to mention are repository secrets`);
  if (!RUN_ID.test(settings.GITHUB_RUN_ID)) throw new Error(`The run ID must be a number, got ${JSON.stringify(settings.GITHUB_RUN_ID)}`);
  if (!dryRun && !settings.FEISHU_E2E_WEBHOOK.startsWith('https://')) throw new Error('FEISHU_E2E_WEBHOOK must be an https:// address');
  const triageValue = settings.FEISHU_E2E_TRIAGE_USER ?? process.env.FEISHU_E2E_TRIAGE_USER;
  const triage = triageValue === undefined || triageValue === '' ? undefined : triageUser(triageValue);
  const github = githubClient({ token: settings.GH_TOKEN, repo: settings.GITHUB_REPOSITORY, apiUrl: process.env.GITHUB_API_URL });
  const post = dryRun
    ? async card => console.log(JSON.stringify(card, null, 2))
    : card => send({ webhook: settings.FEISHU_E2E_WEBHOOK, secret: settings.FEISHU_E2E_SECRET, card });
  const appendSummary = markdown => {
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary !== undefined && summary !== '') appendFileSync(summary, markdown);
  };
  const resultsDownloadFailed = values['results-download-failed'];
  if (values.daytime) {
    const outcome = await notifyDaytime({ runId: settings.GITHUB_RUN_ID, resultsDir: settings['--results-dir'], resultsDownloadFailed, github, post, appendSummary });
    if (outcome === 'passed') console.log(`Every Linux job of daytime run ${settings.GITHUB_RUN_ID} passed; nothing was sent to Feishu.`);
    else console.log(dryRun ? 'Printed the daytime Feishu card above instead of sending it (--dry-run).' : 'Posted a summary card with the run link to Feishu.');
    return;
  }
  const runUrl = `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${settings.GITHUB_REPOSITORY}/actions/runs/${settings.GITHUB_RUN_ID}`;
  const rehearsal = values.rehearsal;
  const historyDir = values['history-dir'];
  const loadHistory = async run => {
    if (historyDir === undefined) return { history: [], problems: [] };
    const { nights, problems } = await downloadHistory({ github, run, dir: historyDir, download: ghDownload(settings.GITHUB_REPOSITORY) });
    console.log(`Read the records of ${nights.filter(night => night.missing !== true).length} of the last ${nights.length} nightly runs.`);
    const load = id => previousCatalog(settings.GITHUB_REPOSITORY, historyDir, id);
    let remaining = COVERAGE_NIGHTS - 1;
    const history = nights.map(night => night.missing || remaining-- <= 0 ? night : withHistoricalCatalog(night, load));
    return { history, problems };
  };
  const read = values['metrics-dir'] === undefined ? { documents: [], problems: [] } : readMetricDocuments(values['metrics-dir']);
  const metrics = values['metrics-download-failed'] ? { ...read, problems: [...read.problems, '下载 nightly-metrics-* artifact 失败'] } : read;
  const write = ({ record, scorecard: card }) => {
    for (const [path, content] of [
      [values['record-out'], record],
      [values['scorecard-out'], card],
    ]) {
      if (path === undefined) continue;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(content)}\n`);
    }
    appendSummary(scorecardMarkdown(card));
    console.log(card.headline);
  };
  const outcome = await notify({ runId: settings.GITHUB_RUN_ID, runUrl, resultsDir: settings['--results-dir'], resultsDownloadFailed, triage, rehearsal, github, post, appendSummary, loadHistory, metrics, mapForRun: loadRunMap, catalog: readCaseCatalog(values['case-catalog']), write });
  if (outcome === 'incomplete') console.warn('::warning::Incomplete E2E evidence. See the run summary for missing reports and cases.');
  else if (outcome === 'passed') console.log(`Every job of run ${settings.GITHUB_RUN_ID} passed; nothing was sent to Feishu.`);
  else console.log(dryRun ? 'Printed the Feishu card above instead of sending it (--dry-run).' : 'Posted a summary card with the run link to Feishu.');
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
