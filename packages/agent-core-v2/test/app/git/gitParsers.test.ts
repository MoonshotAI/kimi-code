import { describe, expect, it } from 'vitest';

import { parseHeadBranch, parseNumstat, parsePorcelain, parsePullRequest } from '#/app/git/gitParsers';

describe('parsePorcelain', () => {
  it('parses branch header and ahead/behind', () => {
    const out = '## main...origin/main [ahead 2, behind 3]\0';
    const result = parsePorcelain(out, undefined);
    expect(result.branch).toBe('main');
    expect(result.ahead).toBe(2);
    expect(result.behind).toBe(3);
    expect(result.entries).toEqual({});
  });

  it('classifies modified, untracked, renamed, and deleted entries', () => {
    const out = ['## dev', ' M src/a.ts', '?? src/b.ts', 'R  new.ts', 'old.ts', 'D  src/c.ts', ''].join(
      '\0',
    );
    const result = parsePorcelain(out, undefined);
    expect(result.branch).toBe('dev');
    expect(result.entries).toEqual({
      'src/a.ts': 'modified',
      'src/b.ts': 'untracked',
      'new.ts': 'renamed',
      'src/c.ts': 'deleted',
    });
  });

  it('applies the path filter when provided', () => {
    const out = '## main\0 M src/a.ts\0 M src/b.ts\0';
    const result = parsePorcelain(out, new Set(['src/a.ts']));
    expect(result.entries).toEqual({ 'src/a.ts': 'modified' });
  });

  it('keeps non-ASCII paths intact', () => {
    const path = 'my-ai-workspace/output/2026-08-31-bilibili-BV175t86pEre-26.8.31-总能等到回踩的.md';
    const out = ` M ${path}\0`;
    const result = parsePorcelain(out, undefined);
    expect(result.entries).toEqual({ [path]: 'modified' });
  });

  it('uses the new path of a rename and skips the old one', () => {
    const out = 'R  dir/新名字.md\0dir/旧名字.md\0';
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
