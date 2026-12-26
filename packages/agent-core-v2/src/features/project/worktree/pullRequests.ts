import { setTimeout as delay } from 'node:timers/promises';

import type { FsPullRequest, IGitService } from '#/app/git/git';

import type { ProjectWorktreeRecord, ThreadPullRequest } from '../projectWorktrees';
import type { LossReport } from './lossCheck';
import type { ProjectGit } from './projectGit';

const MAX_AGE_MS = 60_000;
/** For a decision, an answer from before the thread's last step is too old. */
const FRESH_MS = 5_000;
const PATIENCE_MS = 3_000;

interface Known {
  readonly pullRequest?: ThreadPullRequest;
  readonly at: number;
}

/** The pull requests of thread branches, as `gh` knows them. Without `gh` or GitHub nothing is known, which is no error. */
export class BranchPullRequests {
  private readonly known = new Map<string, Known>();
  private readonly reading = new Map<string, Promise<void>>();

  constructor(
    private readonly github: Pick<IGitService, 'pullRequestLookup'>,
    private readonly git: ProjectGit,
    private readonly onDidChange: (projectId: string) => void,
  ) {}

  /** Never waits for GitHub, unless a decision depends on the answer: then for a moment. */
  async of(record: ProjectWorktreeRecord, report: LossReport, wait: boolean): Promise<ThreadPullRequest | undefined> {
    const attached = report.registration?.branch;
    const branch = attached ?? record.branch;
    if (branch === undefined || branch === record.targetBranch) return undefined;
    const remoteName = await this.remoteNameOf(record, branch);
    if (remoteName === undefined) return undefined;
    const key = `${record.repoRoot}\0${branch}`;
    const known = this.known.get(key);
    const maxAgeMs = wait ? FRESH_MS : MAX_AGE_MS;
    if (known !== undefined && Date.now() - known.at < maxAgeMs) return known.pullRequest;
    const reading =
      this.reading.get(key) ??
      this.read(key, record, attached === undefined ? { branch: remoteName, maxAgeMs } : { maxAgeMs }).finally(() =>
        this.reading.delete(key),
      );
    this.reading.set(key, reading);
    if (wait) await Promise.race([reading, delay(PATIENCE_MS, undefined, { ref: false })]);
    return this.known.get(key)?.pullRequest;
  }

  private async read(
    key: string,
    record: ProjectWorktreeRecord,
    options: { readonly branch?: string; readonly maxAgeMs: number },
  ): Promise<void> {
    const cwd = options.branch === undefined ? record.path : record.repoRoot;
    const lookup = await this.github.pullRequestLookup(cwd, options).catch(() => undefined);
    const before = this.known.get(key)?.pullRequest;
    // While GitHub cannot be asked, what it last said still holds.
    const answered = lookup?.status === 'found' || lookup?.status === 'none';
    const pullRequest = answered ? toThreadPullRequest(lookup.pullRequest) : before;
    this.known.set(key, { ...(pullRequest === undefined ? {} : { pullRequest }), at: Date.now() });
    if (JSON.stringify(before) !== JSON.stringify(pullRequest)) this.onDidChange(record.projectId);
  }

  /** What the branch is called on the remote; undefined while it was never pushed, so there can be no pull request. */
  private async remoteNameOf(record: ProjectWorktreeRecord, branch: string): Promise<string | undefined> {
    const { repoRoot, targetBranch } = record;
    const upstream = (await this.git.line(['config', '--get', `branch.${branch}.merge`], repoRoot))?.replace(/^refs\/heads\//, '');
    if (upstream !== undefined && upstream !== targetBranch) return upstream;
    const pushed = await this.git.read(['for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`], repoRoot);
    return pushed.trim() === '' ? undefined : branch;
  }
}

function toThreadPullRequest(found: FsPullRequest | null): ThreadPullRequest | undefined {
  if (found === null) return undefined;
  return { number: found.number, url: found.url, state: found.state === 'draft' ? 'open' : found.state };
}
