import { splitNul } from '#/features/worktree/app/worktreePorcelain';

import type { ProjectGit } from './projectGit';

export interface CommitQuery {
  readonly repoRoot: string;
  readonly head?: string;
  readonly branch?: string;
  readonly targetBranch: string;
  readonly baseCommit: string;
  readonly leftCommits?: readonly string[];
  readonly headLog?: string;
  readonly rescuedCommits?: readonly string[];
}

const MAX_COMPARED_COMMITS = 500;

export interface CommitCheck {
  readonly unmerged: number;
  readonly unmergedSinceLeft: number;
  readonly abandoned: readonly string[];
  readonly orphaned: number;
  readonly branchTip?: string;
  readonly branchMerged: boolean;
}

export async function checkCommits(git: ProjectGit, query: CommitQuery): Promise<CommitCheck> {
  const { repoRoot, head, branch, baseCommit } = query;
  const branchTip = branch === undefined ? undefined : await git.branchCommit(branch, repoRoot);
  const tips = [...new Set([head, branchTip].filter((tip) => tip !== undefined))];
  const targets = await targetCommits(git, query);
  const safe = [...targets];
  if (await heldElsewhere(git, repoRoot, baseCommit, branch)) safe.push(baseCommit);
  const pending: string[] = [];
  for (const tip of tips) {
    if (!(await reached(git, repoRoot, tip, targets, safe))) pending.push(tip);
  }
  const abandoned: string[] = [];
  for (const tip of await abandonedTips(git, query, tips)) {
    if (!(await reached(git, repoRoot, tip, targets, safe))) abandoned.push(tip);
  }
  const left: string[] = [];
  for (const commit of query.leftCommits ?? []) {
    if ((await git.commitOf(commit, repoRoot)) !== undefined) left.push(commit);
  }
  const orphaned =
    head === undefined || !pending.includes(head)
      ? 0
      : await count(git, repoRoot, [head, '--not', '--branches', '--tags', '--remotes']);
  return {
    unmerged: pending.length === 0 ? 0 : await countMissing(git, repoRoot, pending, safe),
    unmergedSinceLeft: pending.length === 0 ? 0 : await countMissing(git, repoRoot, pending, [...safe, ...left]),
    orphaned,
    abandoned,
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

async function abandonedTips(
  git: ProjectGit,
  { repoRoot, headLog, rescuedCommits = [] }: CommitQuery,
  tips: readonly string[],
): Promise<readonly string[]> {
  const found = new Set<string>();
  for (const line of (headLog ?? '').split('\n')) {
    const left = /^([0-9a-f]{40,64}) [0-9a-f]+ .*\tcheckout: moving from [0-9a-f]{40,64} to /.exec(line)?.[1];
    if (left !== undefined && !rescuedCommits.includes(left)) found.add(left);
  }
  const loose: string[] = [];
  for (const tip of found) {
    if ((await git.commitOf(tip, repoRoot)) === undefined) continue;
    const held = [...tips, '--branches', '--tags', '--remotes'];
    if ((await count(git, repoRoot, [tip, '--not', ...held])) > 0) loose.push(tip);
  }
  return loose;
}

async function reached(
  git: ProjectGit,
  repoRoot: string,
  tip: string,
  targets: readonly string[],
  safe: readonly string[],
): Promise<boolean> {
  const range = safe.length === 0 ? [tip] : [tip, '--not', ...safe];
  const missing = await count(git, repoRoot, range);
  if (missing === 0) return true;
  if (missing > MAX_COMPARED_COMMITS || !(await contentIsIn(git, repoRoot, tip, targets))) return false;
  const inTip = new Set(
    splitNul(await git.read(['ls-tree', '-r', '-z', '--format=%(objectname) %(path)', tip], repoRoot)),
  );
  const commits = (await git.read(['rev-list', '--parents', ...range], repoRoot)).split('\n').filter(Boolean);
  for (const line of commits) {
    const [commit = '', ...parents] = line.split(' ');
    const versions = await versionsMadeBy(git, repoRoot, commit, parents.length > 1);
    if (versions === undefined || versions.some((version) => !inTip.has(version))) return false;
  }
  return true;
}

async function versionsMadeBy(
  git: ProjectGit,
  repoRoot: string,
  commit: string,
  isMerge: boolean,
): Promise<readonly string[] | undefined> {
  const options = ['-r', '-z', '--root', '--no-commit-id', '--no-renames'];
  if (isMerge) {
    const own = await git.read(['diff-tree', ...options, '-c', '--name-only', commit], repoRoot);
    return own === '' ? [] : undefined;
  }
  const fields = splitNul(await git.read(['diff-tree', ...options, '--raw', commit], repoRoot));
  const versions: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const object = fields[i]!.split(' ')[3] ?? '';
    if (!/^0+$/.test(object)) versions.push(`${object} ${fields[i + 1]!}`);
  }
  return versions;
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
