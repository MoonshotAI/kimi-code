import type { GitRevisionChanges, GitStatusEntry } from '@moonshot-ai/app-core/api';

export interface BranchCommits {
  count: number;
  more: boolean;
}

export function countBranchCommits(
  status: Pick<GitStatusEntry, 'commits' | 'refs'> | null,
  base: string | undefined,
  revision: GitRevisionChanges | null,
): BranchCommits | null {
  const commits = status?.commits;
  const head = commits?.[0];
  if (!commits || !head || base === undefined) return null;
  const parentsOf = new Map(commits.map((commit) => [commit.sha, commit.parents]));
  const mergeBase = revision?.base === base ? revision.mergeBase : undefined;
  const baseSha = mergeBase ?? status.refs?.find((ref) => ref.name === base)?.sha;
  if (baseSha === undefined || (mergeBase === undefined && !parentsOf.has(baseSha))) return null;

  const walk = (from: string, skip: ReadonlySet<string>): { seen: Set<string>; open: boolean } => {
    const seen = new Set<string>();
    const queue = [from];
    let open = false;
    for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
      if (seen.has(sha) || skip.has(sha)) continue;
      const parents = parentsOf.get(sha);
      if (parents === undefined) {
        open = true;
        continue;
      }
      seen.add(sha);
      queue.push(...parents);
    }
    return { seen, open };
  };
  const onBase = walk(baseSha, new Set()).seen.add(baseSha);
  const { seen, open } = walk(head.sha, onBase);
  return { count: seen.size, more: open };
}

export function formatCommitCount({ count, more }: BranchCommits, t: (key: string, named: Record<string, unknown>) => string): string {
  if (more) return t('diff.commitsCountMore', { number: count });
  return t(count === 1 ? 'diff.commitsCountOne' : 'diff.commitsCountOther', { number: count });
}
