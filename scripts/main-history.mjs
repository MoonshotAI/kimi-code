export async function recentRuns({ get, repo, workflow, event, status, currentRunId, createdBefore, most }) {
  const filters = ['branch=main', `event=${event}`, `per_page=${most + 1}`];
  if (status !== undefined) filters.push(`status=${status}`);
  if (createdBefore !== undefined) filters.push(`created=${encodeURIComponent(`<${createdBefore}`)}`);
  const { workflow_runs: runs } = await get(`repos/${repo}/actions/workflows/${workflow}/runs?${filters.join('&')}`);
  return runs
    .filter(entry => String(entry.id) !== String(currentRunId))
    .slice(0, most)
    .map(entry => ({ id: entry.id, attempt: entry.run_attempt, sha: entry.head_sha, url: entry.html_url, event: entry.event, createdAt: entry.created_at }));
}

export async function commitsBetween({ get, repo, base, head }) {
  const { status, total_commits: total, commits } = await get(`repos/${repo}/compare/${base}...${head}`);
  return {
    status,
    total: total ?? commits.length,
    commits: commits.map(entry => ({ sha: entry.sha, subject: entry.commit.message.split('\n')[0] })),
  };
}
