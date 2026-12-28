import { execFileSync } from 'node:child_process';

function pages(path) {
  const response = execFileSync('gh', ['api', '--paginate', '--slurp', `repos/MoonshotAI/kimi-code/${path}`], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60000,
  });
  return JSON.parse(response);
}

export function annotations(runId, read = pages) {
  if (!/^[1-9]\d*$/.test(runId)) throw new Error('Expected a numeric workflow run ID');
  const [run] = read(`actions/runs/${runId}`);
  if (run.path !== '.github/workflows/ci.yml' || run.status !== 'completed') {
    throw new Error(`Expected a completed CI run: ${runId}`);
  }
  const rows = [];
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    const attempts = read(`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
    for (const job of attempts.flatMap(page => page.jobs)) {
      if (job.conclusion !== 'failure' || !/^test[ -(]/.test(job.name)) continue;
      const failures = read(`check-runs/${job.id}/annotations?per_page=100`).flat()
        .filter(a => a.annotation_level === 'failure' && a.path !== '.github');
      for (const annotation of failures.length ? failures : [null]) {
        rows.push({
          runId: run.id, attempt, latestAttempt: run.run_attempt, job: job.name, jobId: job.id,
          event: run.event, branch: run.head_branch, sha: run.head_sha,
          title: annotation?.title ?? null, message: annotation?.message ?? null,
          path: annotation?.path ?? null, line: annotation?.start_line ?? null,
        });
      }
    }
  }
  return rows;
}
