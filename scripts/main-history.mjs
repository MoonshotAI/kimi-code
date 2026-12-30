export const SELF_TESTS_LEFT_OUT = 'Leave the driver self-tests to the nightly run';

export function ranSelfTests(jobs) {
  return !jobs.some(({ steps }) => steps?.some(({ name, conclusion }) => name === SELF_TESTS_LEFT_OUT && conclusion === 'success'));
}

export function isNightlyRun(run) {
  const hour = new Date(run.createdAt).getUTCHours();
  return hour >= 19 && hour < 23;
}

export async function recentRuns({ get, repo, workflow, event, status, currentRunId, createdBefore, most, match }) {
  const filters = ['branch=main', `event=${event}`, `per_page=${match === undefined ? most + 1 : 100}`];
  if (status !== undefined) filters.push(`status=${status}`);
  if (createdBefore !== undefined) filters.push(`created=${encodeURIComponent(`<${createdBefore}`)}`);
  const { workflow_runs: runs } = await get(`repos/${repo}/actions/workflows/${workflow}/runs?${filters.join('&')}`);
  return runs
    .filter(entry => String(entry.id) !== String(currentRunId))
    .map(entry => ({ id: entry.id, attempt: entry.run_attempt, sha: entry.head_sha, url: entry.html_url, event: entry.event, createdAt: entry.created_at, completed: entry.status === 'completed', conclusion: entry.conclusion }))
    .filter(run => match === undefined || match(run))
    .slice(0, most);
}

export async function commitsBetween({ get, repo, base, head }) {
  const { status, total_commits: total, commits } = await get(`repos/${repo}/compare/${base}...${head}`);
  return {
    status,
    total: total ?? commits.length,
    commits: commits.map(entry => ({ sha: entry.sha, subject: entry.commit.message.split('\n')[0], author: entry.author?.login ?? entry.commit.author?.name })),
  };
}

export async function newestMainArtifactRun({ get, repo, name }) {
  const { artifacts } = await get(`repos/${repo}/actions/artifacts?name=${name}&per_page=20`);
  return artifacts
    .filter(({ expired, workflow_run: run }) => !expired && run.head_branch === 'main' && run.head_repository_id === run.repository_id)
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0]?.workflow_run.id;
}
