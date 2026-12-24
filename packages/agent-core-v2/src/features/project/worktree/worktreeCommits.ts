import type { ProjectGit } from './projectGit';

export interface CommitQuery {
  readonly repoRoot: string;
  readonly head?: string;
  readonly branch?: string;
  readonly targetBranch: string;
  readonly baseCommit: string;
}

export interface CommitCheck {
  readonly unmerged: number;
  readonly orphaned: number;
  readonly branchTip?: string;
  readonly branchMerged: boolean;
}

export async function checkCommits(git: ProjectGit, query: CommitQuery): Promise<CommitCheck> {
  const { repoRoot, head, branch, baseCommit } = query;
  const branchTip = branch === undefined ? undefined : await git.branchCommit(branch, repoRoot);
  const tips = [...new Set([head, branchTip].filter((tip) => tip !== undefined))];
  if (tips.length === 0) return { unmerged: 0, orphaned: 0, branchMerged: false };

  const targets = await targetCommits(git, query);
  const safe = [...targets];
  if (await heldElsewhere(git, repoRoot, baseCommit, branch)) safe.push(baseCommit);
  const pending: string[] = [];
  for (const tip of tips) {
    if ((await countMissing(git, repoRoot, [tip], safe)) === 0) continue;
    if (!(await contentIsIn(git, repoRoot, tip, targets))) pending.push(tip);
  }
  const orphaned =
    head === undefined || !pending.includes(head)
      ? 0
      : await count(git, repoRoot, [head, '--not', '--branches', '--tags', '--remotes']);
  return {
    unmerged: pending.length === 0 ? 0 : await countMissing(git, repoRoot, pending, safe),
    orphaned,
    ...(branchTip === undefined ? {} : { branchTip }),
    branchMerged: branchTip !== undefined && branch !== query.targetBranch && !pending.includes(branchTip),
  };
}

async function targetCommits(git: ProjectGit, query: CommitQuery): Promise<readonly string[]> {
  const { repoRoot, targetBranch } = query;
  if (targetBranch === '') return [];
  const commits: string[] = [];
  const local = await git.branchCommit(targetBranch, repoRoot);
  if (local !== undefined) commits.push(local);
  const upstream = await git.line(
    ['rev-parse', '--symbolic-full-name', '--verify', '--quiet', `${targetBranch}@{upstream}`],
    repoRoot,
  );
  if (upstream?.startsWith('refs/remotes/') === true) {
    const remote = await git.commitOf(upstream, repoRoot);
    if (remote !== undefined) commits.push(remote);
  }
  return commits;
}

async function heldElsewhere(
  git: ProjectGit,
  repoRoot: string,
  commit: string,
  exceptBranch: string | undefined,
): Promise<boolean> {
  if ((await git.commitOf(commit, repoRoot)) === undefined) return false;
  const refs = await git.read(
    ['for-each-ref', '--format=%(refname)', `--contains=${commit}`, 'refs/heads', 'refs/remotes', 'refs/tags'],
    repoRoot,
  );
  return refs.split('\n').some((ref) => ref !== '' && ref !== `refs/heads/${exceptBranch ?? ''}`);
}

async function contentIsIn(
  git: ProjectGit,
  repoRoot: string,
  tip: string,
  targets: readonly string[],
): Promise<boolean> {
  for (const target of targets) {
    const fork = await git.line(['merge-base', target, tip], repoRoot);
    if (fork === undefined) continue;
    const trees = (
      await git.read(['rev-parse', `${tip}^{tree}`, `${fork}^{tree}`, `${target}^{tree}`], repoRoot)
    ).split('\n');
    if (trees[0] === trees[1]) continue;
    const merged = await git.run(['merge-tree', '--write-tree', target, tip], repoRoot);
    if (merged.exitCode === 0 && merged.stdout.split('\n')[0] === trees[2]) return true;
  }
  return false;
}

function countMissing(
  git: ProjectGit,
  repoRoot: string,
  tips: readonly string[],
  safe: readonly string[],
): Promise<number> {
  return count(git, repoRoot, safe.length === 0 ? tips : [...tips, '--not', ...safe]);
}

async function count(git: ProjectGit, repoRoot: string, args: readonly string[]): Promise<number> {
  const value = Number.parseInt(await git.read(['rev-list', '--count', ...args], repoRoot), 10);
  if (!Number.isSafeInteger(value)) throw new Error('git rev-list gave no commit count');
  return value;
}
