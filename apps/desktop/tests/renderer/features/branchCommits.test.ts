import { describe, expect, it } from 'vitest';
import type { GitCommitSummary, GitRefSummary, GitRevisionChanges } from '../../../src/renderer/core/api';
import { countBranchCommits } from '../../../src/renderer/features/changes/branchCommits';

const commit = (sha: string, ...parents: string[]): GitCommitSummary => ({
  sha, shortSha: sha, parents, author: '', email: '', date: '', subject: sha, body: '', local: false,
});
const ref = (name: string, sha: string): GitRefSummary => ({ name, fullName: name, kind: 'local', sha });
const revision = (base: string, mergeBase: string): GitRevisionChanges => ({ files: [], additions: 0, deletions: 0, base, mergeBase });

describe('countBranchCommits', () => {
  it('counts commits since the base without needing an upstream', () => {
    const status = { commits: [commit('c', 'b'), commit('b', 'a'), commit('a')], refs: [ref('main', 'a')] };
    expect(countBranchCommits(status, 'main', null)).toEqual({ count: 2, more: false });
    expect(countBranchCommits({ ...status, refs: [ref('main', 'c')] }, 'main', null)).toEqual({ count: 0, more: false });
  });

  it('leaves out commits that came from a merge of the base', () => {
    const commits = [commit('m', 'b', 'x'), commit('x', 'w'), commit('b', 'a'), commit('w', 'a'), commit('a')];
    expect(countBranchCommits({ commits, refs: [ref('main', 'x')] }, 'main', revision('main', 'x'))).toEqual({ count: 2, more: false });
  });

  it('uses the merge base when the base moved on, and claims nothing before it is known', () => {
    const status = { commits: [commit('b', 'a'), commit('a')], refs: [ref('main', 'z')] };
    expect(countBranchCommits(status, 'main', null)).toBeNull();
    expect(countBranchCommits(status, 'main', revision('other', 'a'))).toBeNull();
    expect(countBranchCommits(status, 'main', revision('main', 'a'))).toEqual({ count: 1, more: false });
    expect(countBranchCommits({ commits: [], refs: status.refs }, 'main', null)).toBeNull();
  });

  it('says there are more when the listed commits do not reach the base', () => {
    const commits = [commit('c', 'b'), commit('b', 'a')];
    expect(countBranchCommits({ commits, refs: [] }, 'main', revision('main', 'z'))).toEqual({ count: 2, more: true });
  });
});
