import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { button, githubClient, heading, plain, readResults, send, triageRequest, triageUser } from './e2e-nightly-notify.mjs';
import { card, caseLines } from './main-status.mjs';

const TEST_FILE = /\.(?:test|e2e|integration)\.tsx?$/;
const SNAPSHOT = /^(.+)\/__snapshots__\/([^/]+)\.snap$/;
const NOT_IN_VITEST = ['tests/e2e/', 'tests/scenarios/nightly/', 'packages/pi-tui/', 'packages/testkit/test-fixtures/'];
const CMD_EXE_LIMIT = 8191;
const ROOM_FOR_OPTIONS = 691;
export const LONGEST_COMMAND = CMD_EXE_LIMIT - ROOM_FOR_OPTIONS;
const MOST_COMMITS = 10;

export function changedTests(changed, exists = existsSync) {
  const files = changed.map(path => path.replace(SNAPSHOT, '$1/$2'));
  return [...new Set(files)].filter(path => TEST_FILE.test(path) && !NOT_IN_VITEST.some(dir => path.startsWith(dir)) && exists(path)).toSorted((a, b) => a.localeCompare(b));
}

export function selection(tests) {
  const command = tests.join(' ');
  if (tests.length === 0) return { tests: '', summary: 'No unit test file changed.' };
  if (command.length > LONGEST_COMMAND || tests.some(path => /[\s"'$`&|<>^%()]/.test(path))) {
    return { tests: '', summary: `${tests.length} test files changed, but their paths do not fit one Windows command. The nightly run covers them.` };
  }
  return { tests: command, summary: `${tests.length} changed test file(s) run on Windows:\n\n${tests.map(path => `- \`${path}\``).join('\n')}` };
}

export function failureCard({ results, commits, runUrl, triage }) {
  const cases = caseLines(results);
  const elements = [heading('没通过的用例'), plain(cases.length > 0 ? cases : ['没有读到具体的失败，可能在开始跑测试之前就停了，请看运行页里的日志'])];
  if (commits.length > 0) {
    const lines = commits.slice(-MOST_COMMITS).map(({ sha, subject, author }) => `· ${sha.slice(0, 9)} ${subject}（${author}）`);
    elements.push(heading('这次合入的提交'), plain(lines));
  }
  elements.push({ tag: 'hr' }, { tag: 'action', actions: [button('查看这次运行', runUrl, 'primary')] });
  if (triage !== undefined) elements.push(triageRequest(triage, runUrl));
  return card('red', '刚合入的测试在 Windows 上没通过', elements);
}

function select(base) {
  const changed = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const { tests, summary } = selection(changedTests(changed));
  console.log(summary);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tests=${tests}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}

async function notify({ base, results, dryRun }) {
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_SHA: head, GITHUB_RUN_ID: runId, GITHUB_SERVER_URL: server, FEISHU_E2E_WEBHOOK: webhook, FEISHU_E2E_SECRET: secret, FEISHU_E2E_TRIAGE_USER: triageName } = process.env;
  if (!dryRun && !(webhook && secret && triageName)) throw new Error('Missing FEISHU_E2E_WEBHOOK, FEISHU_E2E_SECRET or FEISHU_E2E_TRIAGE_USER');
  const { commits } = await githubClient({ token, repo, apiUrl: process.env.GITHUB_API_URL }).commitsBetween(base, head).catch(error => {
    console.warn(`Could not list the commits of this push: ${error.message}`);
    return { commits: [] };
  });
  const message = failureCard({ results: readResults(results), commits, runUrl: `${server}/${repo}/actions/runs/${runId}`, triage: triageName ? triageUser(triageName) : undefined });
  if (dryRun) console.log(JSON.stringify(message, null, 2));
  else await send({ webhook, secret, card: message });
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { base: { type: 'string' }, results: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
  if (!values.base) throw new Error('Missing --base');
  if (positionals[0] === 'select') select(values.base);
  else if (positionals[0] === 'notify' && values.results) await notify({ base: values.base, results: values.results, dryRun: values['dry-run'] });
  else throw new Error('Use select --base <sha>, or notify --base <sha> --results <dir>');
}

if (process.argv[1] !== undefined && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) await main();
