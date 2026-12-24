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
  readonly landedCommits?: readonly string[];
}

export interface CommitCheck {
  readonly unmerged: number;
  readonly unmergedSinceLeft: number;
  readonly landed: readonly string[];
  readonly abandoned: readonly string[];
  readonly orphaned: number;
  readonly branchTip?: string;
  readonly branchMerged: boolean;
}

export async function checkCommits(git: ProjectGit, query: CommitQuery): Promise<CommitCheck> {
  const { repoRoot, head, branch, baseCommit, landedCommits = [] } = query;
  const { branchTip, targets } = await readRefs(git, query);
  const tips = [...new Set([head, branchTip].filter((tip) => tip !== undefined))];
  const contained = new Set<string>();
  const outside: string[] = [];
  for (const tip of tips) {
    if (targets.includes(tip) || (await countMissing(git, repoRoot, [tip], targets)) === 0) contained.add(tip);
    else outside.push(tip);
  }
  const safe = [...targets];
  if (outside.length > 0 && (await heldElsewhere(git, repoRoot, baseCommit, branch))) safe.push(baseCommit);
  const landed: string[] = [];
  const pending: string[] = [];
  for (const tip of outside) {
    if (safe.length > targets.length && (await countMissing(git, repoRoot, [tip], safe)) === 0) contained.add(tip);
    else if (landedCommits.includes(tip) || (await changesNothing(git, repoRoot, tip, targets))) landed.push(tip);
    else pending.push(tip);
  }
  const left: string[] = [];
  if (pending.length > 0) {
    for (const commit of query.leftCommits ?? []) {
      if ((await git.commitOf(commit, repoRoot)) !== undefined) left.push(commit);
    }
  }
  const headIsHeld = head === undefined || head === branchTip || contained.has(head) || landedCommits.includes(head);
  return {
    unmerged: pending.length === 0 ? 0 : await countMissing(git, repoRoot, pending, safe),
    unmergedSinceLeft: pending.length === 0 ? 0 : await countMissing(git, repoRoot, pending, [...safe, ...left]),
    landed,
    orphaned: headIsHeld ? 0 : await count(git, repoRoot, [head, '--not', '--branches', '--tags', '--remotes']),
    abandoned: await abandonedTips(git, query, tips),
    ...(branchTip === undefined ? {} : { branchTip }),
    branchMerged: branchTip !== undefined && branch !== query.targetBranch && contained.has(branchTip),
  };
}

async function readRefs(
  git: ProjectGit,
  { repoRoot, branch, targetBranch }: CommitQuery,
): Promise<{ readonly branchTip?: string; readonly targets: readonly string[] }> {
  const local = `refs/heads/${targetBranch}`;
  const remote = `refs/remotes/origin/${targetBranch}`;
  const own = branch === undefined ? undefined : `refs/heads/${branch}`;
  const patterns = [...(own === undefined ? [] : [own]), ...(targetBranch === '' ? [] : [local, remote])];
  if (patterns.length === 0) return { targets: [] };
  const format = '--format=%(refname) %(objectname) %(upstream)';
  const refs = new Map<string, { readonly commit: string; readonly upstream: string }>();
  for (const line of (await git.read(['for-each-ref', format, ...patterns], repoRoot)).split('\n')) {
    const [name = '', commit = '', upstream = ''] = line.split(' ');
    if (name !== '') refs.set(name, { commit, upstream });
  }
  const branchTip = own === undefined ? undefined : refs.get(own)?.commit;
  const targets = targetBranch === '' ? [] : [refs.get(local)?.commit, refs.get(remote)?.commit];
  const upstream = refs.get(local)?.upstream ?? '';
  if (upstream.startsWith('refs/remotes/') && upstream !== remote) {
    targets.push(await git.commitOf(upstream, repoRoot));
  }
  return {
    ...(branchTip === undefined ? {} : { branchTip }),
    targets: [...new Set(targets.filter((commit) => commit !== undefined))],
  };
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
  { repoRoot, headLog, rescuedCommits = [], landedCommits = [] }: CommitQuery,
  tips: readonly string[],
): Promise<readonly string[]> {
  const settled = new Set([...rescuedCommits, ...landedCommits]);
  const found = new Set<string>();
  for (const line of (headLog ?? '').split('\n')) {
    const left = /^([0-9a-f]{40,64}) [0-9a-f]+ .*\tcheckout: moving from [0-9a-f]{40,64} to /.exec(line)?.[1];
    if (left !== undefined && !settled.has(left)) found.add(left);
  }
  const loose: string[] = [];
  for (const tip of found) {
    if ((await git.commitOf(tip, repoRoot)) === undefined) continue;
    const held = [...tips, '--branches', '--tags', '--remotes'];
    if ((await count(git, repoRoot, [tip, '--not', ...held])) > 0) loose.push(tip);
  }
  return loose;
}

async function changesNothing(
  git: ProjectGit,
  repoRoot: string,
  tip: string,
  targets: readonly string[],
): Promise<boolean> {
  for (const target of targets) {
    const merged = await git.run(['merge-tree', '--write-tree', target, tip], repoRoot);
    if (merged.exitCode !== 0) continue;
    const tree = await git.read(['rev-parse', `${target}^{tree}`], repoRoot);
    if (merged.stdout.split('\n')[0] === tree.trim()) return true;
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
