import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { annotations } from './ci-annotations.mjs';
import { signature } from './ci-failures.mjs';

const REPO = 'MoonshotAI/kimi-code';
const CI_WORKFLOW = '.github/workflows/ci.yml';

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60000 });
}

function api(path) {
  return JSON.parse(gh(['api', `repos/${REPO}/${path}`]));
}

export function pickCiRun(runs, headSha) {
  return runs
    .filter(run => run.path === CI_WORKFLOW && run.head_sha === headSha)
    .toSorted((a, b) => b.id - a.id)[0];
}

export function pickMainRuns(runs, limit) {
  return runs
    .filter(run => run.path === CI_WORKFLOW && run.status === 'completed' && run.conclusion === 'failure')
    .toSorted((a, b) => b.id - a.id)
    .slice(0, limit);
}

function firstLine(message) {
  const line = (message ?? '')
    .replaceAll(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map(part => part.trim())
    .find(Boolean);
  if (!line) return null;
  return line.length > 200 ? `${line.slice(0, 197)}...` : line;
}

export function formatReport({ pr, run, rows, mainRows }) {
  const jobUrl = jobId => `https://github.com/${REPO}/actions/runs/${run.id}/job/${jobId}`;
  const head = `PR #${pr.number} · CI run ${run.id}（第 ${run.run_attempt} 次尝试）· ${run.html_url}`;
  if (run.status !== 'completed') return `${head}\nCI 还在运行中（${run.status}），跑完再看`;
  if (!rows.length) return `${head}\n没有失败的测试分片`;

  const mainSignatures = new Set((mainRows ?? []).map(signature).filter(Boolean));
  const compared = mainRows !== undefined;
  const jobs = [...Map.groupBy(rows, row => row.jobId).values()];
  const cases = rows.filter(row => row.title);
  const onMain = compared ? cases.filter(row => mainSignatures.has(signature(row))).length : 0;

  const lines = [head, `${jobs.length} 个失败分片，${cases.length} 条失败用例`];
  if (compared) {
    lines.push(`对照 main 最近失败运行：${onMain} 条在 main 上也失败，${cases.length - onMain} 条仅本 PR 出现`);
  }
  for (const items of jobs) {
    lines.push('', `${items[0].job}  ${jobUrl(items[0].jobId)}`);
    items.forEach((row, index) => {
      if (!row.title) {
        lines.push(`  ${index + 1}. （无失败注解，可能是进程崩溃或超时，请打开上面的作业日志）`);
        return;
      }
      const tag = compared ? (mainSignatures.has(signature(row)) ? '  [main 也失败]' : '  [仅本 PR]') : '';
      lines.push(`  ${index + 1}. ${row.title}${tag}`);
      const detail = firstLine(row.message);
      if (detail) lines.push(`     ${detail}`);
    });
  }
  return lines.join('\n');
}

export function collect(prNumber, mainRunLimit = 3) {
  const pr = JSON.parse(gh(['pr', 'view', String(prNumber), '-R', REPO, '--json', 'number,headRefOid,url']));
  const runs = api(`actions/runs?head_sha=${pr.headRefOid}&per_page=30`).workflow_runs ?? [];
  const run = pickCiRun(runs, pr.headRefOid);
  if (!run) throw new Error(`PR #${pr.number} 的提交 ${pr.headRefOid.slice(0, 10)} 还没有 CI 运行`);
  const rows = run.status === 'completed' ? annotations(String(run.id)) : [];
  let mainRows;
  if (run.status === 'completed' && rows.length && mainRunLimit > 0) {
    const candidates = api(`actions/runs?branch=main&event=push&status=completed&per_page=30`).workflow_runs ?? [];
    mainRows = pickMainRuns(candidates, mainRunLimit).flatMap(item => annotations(String(item.id)));
  }
  return { pr, run, rows, mainRows };
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2);
  const flag = args.indexOf('--main-runs');
  const mainRunLimit = flag === -1 ? 3 : Number(args[flag + 1]);
  const target = args.find((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--main-runs');
  const prNumber = /(?:^|\/pull\/)(\d+)$/.exec(target ?? '')?.[1];
  if (!prNumber || !Number.isSafeInteger(mainRunLimit) || mainRunLimit < 0) {
    console.error('Usage: node scripts/test-infra/pr-failures.mjs <PR号或PR链接> [--main-runs N]');
    process.exit(2);
  }
  const result = collect(prNumber, mainRunLimit);
  console.log(formatReport(result));
  process.exit(result.rows.length ? 1 : 0);
}
