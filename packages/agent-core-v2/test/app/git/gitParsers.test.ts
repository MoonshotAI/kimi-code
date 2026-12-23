import { describe, expect, it } from 'vitest';

import { parseHeadBranch, parseNumstat, parsePorcelain, parsePullRequest } from '#/app/git/gitParsers';

const OID = '7ce1ba5f383d4c7ed9af00daa0447020c0032fb5';
const BLOB = '0f7bc766052a5a0ee28a393d51d2370f96d8ceb8';

function porcelain(...records: string[]): string {
  return records.map((record) => `${record}\0`).join('');
}

function ordinary(xy: string, path: string): string {
  return `1 ${xy} N... 100644 100644 100644 ${BLOB} ${BLOB} ${path}`;
}

function renamed(xy: string, path: string, from: string): string {
  return `2 ${xy} N... 100644 100644 100644 ${BLOB} ${BLOB} R100 ${path}\0${from}`;
}

function unmerged(xy: string, path: string): string {
  return `u ${xy} N... 100644 100644 100644 100644 ${BLOB} ${BLOB} ${BLOB} ${path}`;
}

describe('parsePorcelain', () => {
  it.each([
    {
      name: 'a branch ahead and behind its upstream',
      headers: [`# branch.oid ${OID}`, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -3'],
      expected: { branch: 'main', upstream: 'origin/main', ahead: 2, behind: 3, head: '7ce1ba5', detached: false },
    },
    {
      name: 'a branch whose upstream is gone',
      headers: [`# branch.oid ${OID}`, '# branch.head main', '# branch.upstream origin/main'],
      expected: { branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, head: '7ce1ba5', detached: false },
    },
    {
      name: 'a detached HEAD',
      headers: [`# branch.oid ${OID}`, '# branch.head (detached)'],
      expected: { branch: '', upstream: undefined, ahead: 0, behind: 0, head: '7ce1ba5', detached: true },
    },
    {
      name: 'a branch without commits',
      headers: ['# branch.oid (initial)', '# branch.head main'],
      expected: { branch: 'main', upstream: undefined, ahead: 0, behind: 0, head: undefined, detached: false },
    },
    {
      name: 'a branch without commits that tracks an upstream',
      headers: ['# branch.oid (initial)', '# branch.head main', '# branch.upstream origin/main'],
      expected: { branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, head: undefined, detached: false },
    },
  ])('reads the branch headers of $name', ({ headers, expected }) => {
    const { branch, upstream, ahead, behind, head, detached, entries } = parsePorcelain(porcelain(...headers), undefined);

    expect({ branch, upstream, ahead, behind, head, detached }).toEqual(expected);
    expect(entries).toEqual({});
  });

  it('classifies modified, untracked, renamed, deleted, added and conflicted entries', () => {
    const out = porcelain(
      '# branch.head dev',
      ordinary('.M', 'src/a.ts'),
      '? src/b.ts',
      renamed('R.', 'new.ts', 'old.ts'),
      ordinary('D.', 'src/c.ts'),
      ordinary('A.', 'src/d.ts'),
      unmerged('UU', 'src/e.ts'),
    );
    const result = parsePorcelain(out, undefined);
    expect(result.branch).toBe('dev');
    expect(result.entries).toEqual({
      'src/a.ts': 'modified',
      'src/b.ts': 'untracked',
      'new.ts': 'renamed',
      'src/c.ts': 'deleted',
      'src/d.ts': 'added',
      'src/e.ts': 'conflicted',
    });
  });

  it('applies the path filter when provided', () => {
    const out = porcelain('# branch.head main', ordinary('.M', 'src/a.ts'), ordinary('.M', 'src/b.ts'));
    const result = parsePorcelain(out, new Set(['src/a.ts']));
    expect(result.entries).toEqual({ 'src/a.ts': 'modified' });
  });

  it('strips the prefix of the selected directory', () => {
    const out = porcelain(ordinary('.M', 'sub/a.ts'), '? sub/new.ts');
    const result = parsePorcelain(out, undefined, 'sub/');
    expect(result.entries).toEqual({ 'a.ts': 'modified', 'new.ts': 'untracked' });
  });

  it.each([
    { name: 'non-ASCII', path: 'my-ai-workspace/output/2026-08-31-bilibili-BV175t86pEre-26.8.31-总能等到回踩的.md' },
    { name: 'space-separated', path: 'dir with space/a b.txt' },
  ])('keeps $name paths intact', ({ path }) => {
    const result = parsePorcelain(porcelain(ordinary('.M', path)), undefined);
    expect(result.entries).toEqual({ [path]: 'modified' });
  });

  it('uses the new path of a rename and skips the old one', () => {
    const out = porcelain(renamed('R.', 'dir/新名字.md', 'dir/旧名字.md'));
    const result = parsePorcelain(out, undefined);
    expect(result.entries).toEqual({ 'dir/新名字.md': 'renamed' });
  });
});

describe('parseHeadBranch', () => {
  it.each([
    { head: 'ref: refs/heads/main\n', branch: 'main' },
    { head: 'ref: refs/heads/feature/x\r\n', branch: 'feature/x' },
    { head: 'ref:refs/heads/main', branch: 'main' },
    { head: 'ref: refs/heads/feature/\u3000topic\n', branch: 'feature/\u3000topic' },
    { head: 'ref: refs/heads/topic\u00a0\n', branch: 'topic\u00a0' },
    { head: '3f786850e387550fdab836ed7e6dc881de23001b\n', branch: '' },
    { head: 'ref: refs/remotes/origin/main\n', branch: '' },
    { head: '', branch: '' },
  ])('reads $head as branch "$branch"', ({ head, branch }) => {
    expect(parseHeadBranch(head)).toBe(branch);
  });
});

describe('parseNumstat', () => {
  it('sums added and deleted lines across files', () => {
    const out = '10\t2\tsrc/a.ts\n3\t0\tsrc/b.ts\n';
    expect(parseNumstat(out)).toEqual({ additions: 13, deletions: 2 });
  });

  it('treats binary file markers as zero', () => {
    const out = '-\t-\timage.png\n5\t1\tsrc/a.ts\n';
    expect(parseNumstat(out)).toEqual({ additions: 5, deletions: 1 });
  });

  it('returns zeros for empty output', () => {
    expect(parseNumstat('')).toEqual({ additions: 0, deletions: 0 });
  });
});

describe('parsePullRequest', () => {
  it('normalizes a valid open PR', () => {
    const out = '{"number":12,"url":"https://github.com/acme/repo/pull/12","state":"OPEN"}';
    expect(parsePullRequest(out)).toEqual({
      number: 12,
      state: 'open',
      url: 'https://github.com/acme/repo/pull/12',
    });
  });

  it('normalizes an open draft PR', () => {
    const out = '{"number":13,"url":"https://github.com/acme/repo/pull/13","state":"OPEN","isDraft":true}';
    expect(parsePullRequest(out)).toEqual({
      number: 13,
      state: 'draft',
      url: 'https://github.com/acme/repo/pull/13',
    });
  });

  it('keeps an open PR when isDraft is false', () => {
    const out = '{"number":12,"url":"https://github.com/acme/repo/pull/12","state":"OPEN","isDraft":false}';
    expect(parsePullRequest(out)?.state).toBe('open');
  });

  it('returns null for malformed json', () => {
    expect(parsePullRequest('not json')).toBeNull();
  });

  it('returns null for a non-http url', () => {
    const out = '{"number":1,"url":"ftp://x/y","state":"open"}';
    expect(parsePullRequest(out)).toBeNull();
  });

  it('returns null for an unknown state', () => {
    const out = '{"number":1,"url":"https://x/y","state":"weird"}';
    expect(parsePullRequest(out)).toBeNull();
  });

  it('returns null when url contains control chars', () => {
    const out = '{"number":1,"url":"https://x/y\\u0000","state":"open"}';
    expect(parsePullRequest(out)).toBeNull();
  });
});
