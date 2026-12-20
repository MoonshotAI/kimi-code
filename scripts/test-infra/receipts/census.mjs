import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const workflows = { ci: 'ci.yml', e2e: 'e2e.yml', observer: 'test-receipts.yml' };

function page(repository, open, cursor) {
  const [owner, name] = repository.split('/');
  const range = open ? 'states: OPEN, orderBy: {field: CREATED_AT, direction: ASC}'
    : 'states: [CLOSED, MERGED], orderBy: {field: UPDATED_AT, direction: DESC}';
  const query = `query($owner: String!, $name: String!, $after: String) {
    repository(owner: $owner, name: $name) {
      defaultBranchRef { name }
      pullRequests(first: 100, after: $after, ${range}) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes {
          number state closedAt updatedAt isDraft baseRefName headRefOid
          commits(last: 1) { nodes { commit {
            oid checkSuites(last: 12) { pageInfo { hasPreviousPage } nodes {
              status conclusion workflowRun { event databaseId workflow { resourcePath } }
            } }
          } } }
        }
      }
    }
  }`;
  const args = ['api', 'graphql', '-f', 'owner=' + owner, '-f', 'name=' + name, '-f', 'query=' + query];
  if (cursor) args.push('-f', 'after=' + cursor);
  const result = JSON.parse(execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000, maxBuffer: 4 * 1024 * 1024 }));
  if (result.errors?.length) throw new Error('Partial query response');
  return result.data.repository;
}

function signals(row, repository, shared) {
  const commit = row.commits?.nodes?.[0]?.commit;
  const suites = commit?.checkSuites;
  const reason = shared ? 'shared-head' : !row.head || commit?.oid !== row.head ? 'head-mismatch'
    : !Array.isArray(suites?.nodes) || suites.nodes.some(s => !s || (s.workflowRun && !s.workflowRun.workflow?.resourcePath)) ? 'missing-suites' : null;
  const truncated = suites?.pageInfo?.hasPreviousPage !== false;
  const checks = {};
  for (const [kind, file] of Object.entries(workflows)) {
    const path = '/' + repository + '/actions/workflows/' + file;
    const runs = reason ? [] : suites.nodes.flatMap(suite => {
      const run = suite?.workflowRun;
      if (run?.event !== 'pull_request' || run.workflow?.resourcePath?.toLowerCase() !== path.toLowerCase()) return [];
      return [{ run: run.databaseId, status: suite.status, conclusion: suite.conclusion }];
    });
    checks[kind] = { runs, signal: runs.length ? 'seen' : reason || truncated ? 'unknown' : 'no-match' };
  }
  const { pr, state, draft, head, defaultBase, closedAt } = row;
  return { pr, state, draft, head, defaultBase, closedAt, reason, truncated, checks };
}

export function survey(repository, at = new Date(), read = page) {
  const since = new Date(at.getTime() - 48 * 3600_000).toISOString();
  const issues = new Set();
  const rows = new Map();
  let pages = 0;
  for (const open of [true, false]) {
    let cursor;
    let count;
    let seen = 0;
    for (;;) {
      if (pages >= 25) {
        issues.add('page-limit');
        break;
      }
      try {
        const { defaultBranchRef, pullRequests: prs } = read(repository, open, cursor);
        pages++;
        if (count !== undefined && count !== prs.totalCount) issues.add('changed-count');
        count = prs.totalCount;
        for (const pr of prs.nodes) {
          seen++;
          if (open !== (pr.state === 'OPEN') || (!open && !Number.isFinite(Date.parse(pr.closedAt)))) issues.add('invalid-state');
          if (!open && pr.closedAt && Date.parse(pr.closedAt) < Date.parse(since)) continue;
          if (!Number.isSafeInteger(pr.number) || !pr.number || rows.has(pr.number)) {
            issues.add('invalid-or-repeated-pr');
            continue;
          }
          rows.set(pr.number, { pr: pr.number, state: pr.state, draft: pr.isDraft, head: pr.headRefOid,
            defaultBase: pr.baseRefName === defaultBranchRef.name, closedAt: pr.closedAt, commits: pr.commits });
        }
        if (!prs.pageInfo.hasNextPage) {
          if (count !== seen) issues.add('incomplete-page');
          break;
        }
        if (!open && Date.parse(prs.nodes.at(-1).updatedAt) < Date.parse(since)) break;
        if (!prs.pageInfo.endCursor || cursor === prs.pageInfo.endCursor) {
          issues.add('invalid-cursor');
          break;
        }
        cursor = prs.pageInfo.endCursor;
      } catch {
        issues.add(open ? 'open-query-failed' : 'closed-query-failed');
        break;
      }
    }
  }
  const heads = Object.groupBy([...rows.values()], row => row.head);
  const entries = [...rows.values()].map(row => signals(row, repository, heads[row.head].length > 1));
  return { schema: 1, at: at.toISOString(), since, pages, issues: [...issues], entries };
}

export function overview(report) {
  const { entries, issues } = report;
  const lines = ['### PR 事件清点', '',
    '开放 PR 和最近 48 小时关闭或合入的 PR 共 ' + entries.length + ' 个。' + (issues.length ? '清单不完整，' + issues.join(', ') + '。' : ''),
    '只检查相同 head 最近 12 个检查套件。找到工作流不保证已取得回执，未找到也不能判作未运行。草稿和非主线目标都保留。', '',
    '| 工作流 | 找到 | 未找到 | 无法判断 |', '|---|---:|---:|---:|'];
  for (const [kind, name] of Object.entries(workflows)) {
    const stats = Object.groupBy(entries, r => r.checks[kind].signal);
    lines.push('| ' + [name, ...['seen', 'no-match', 'unknown'].map(s => stats[s]?.length ?? 0)].join(' | ') + ' |');
  }
  const gaps = entries.filter(r => r.checks.ci.signal === 'no-match' && r.checks.e2e.signal === 'no-match');
  if (gaps.length) lines.push('', '均未找到 CI 与 E2E 的 PR，最多列 10 个。' + gaps.slice(-10).map(r => '#' + r.pr).join('、'));
  return lines.join('\n') + '\n';
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const report = survey(process.env.GITHUB_REPOSITORY);
  writeFileSync(process.argv[2], JSON.stringify(report));
  const summary = overview(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  else console.log(summary);
  if (report.issues.length) process.exitCode = 1;
}
