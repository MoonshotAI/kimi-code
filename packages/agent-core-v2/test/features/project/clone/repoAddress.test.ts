import { describe, expect, it } from 'vitest';

import {
  branchFromTree,
  classifyGitFailure,
  CloneProgress,
  lastGitError,
  parseRepoAddress,
  readRemoteRefs,
  repoKey,
  signInCommand,
} from '#/features/project/clone/repoAddress';

describe('repository addresses', () => {
  it.each([
    ['octocat/Hello-World', 'https://github.com/octocat/Hello-World.git', 'github.com', 'octocat/Hello-World', 'Hello-World'],
    ['https://github.com/atlas-labs/atlas-reader', 'https://github.com/atlas-labs/atlas-reader.git', 'github.com', 'atlas-labs/atlas-reader', 'atlas-reader'],
    ['https://github.com/atlas-labs/atlas-reader.git', 'https://github.com/atlas-labs/atlas-reader.git', 'github.com', 'atlas-labs/atlas-reader', 'atlas-reader'],
    ['github.com/atlas-labs/atlas-reader/pulls', 'https://github.com/atlas-labs/atlas-reader.git', 'github.com', 'atlas-labs/atlas-reader', 'atlas-reader'],
    ['git@github.com:atlas-labs/atlas-reader.git', 'git@github.com:atlas-labs/atlas-reader.git', 'github.com', 'atlas-labs/atlas-reader', 'atlas-reader'],
    ['ssh://git@git.example.com:2222/team/atlas-reader.git', 'ssh://git@git.example.com:2222/team/atlas-reader.git', 'git.example.com', 'team/atlas-reader', 'atlas-reader'],
    ['https://gitlab.com/group/sub/atlas-reader', 'https://gitlab.com/group/sub/atlas-reader.git', 'gitlab.com', 'group/sub/atlas-reader', 'atlas-reader'],
    ['https://git.example.com/atlas-reader.git', 'https://git.example.com/atlas-reader.git', 'git.example.com', 'atlas-reader', 'atlas-reader'],
  ])('reads %s', (raw, url, host, path, name) => {
    expect(parseRepoAddress(raw)).toMatchObject({ url, host, path, name });
  });

  it('reads a whole pasted git clone command, with its branch', () => {
    expect(parseRepoAddress('git clone https://github.com/atlas-labs/atlas-reader.git')).toMatchObject({
      path: 'atlas-labs/atlas-reader',
    });
    expect(parseRepoAddress('$ git clone --depth 1 -b next git@github.com:atlas-labs/atlas-reader.git reader')).toMatchObject({
      path: 'atlas-labs/atlas-reader',
      branch: 'next',
    });
  });

  it('picks the branch of a GitHub or GitLab tree page', () => {
    expect(parseRepoAddress('https://github.com/atlas-labs/atlas-reader/tree/feature/sync')).toMatchObject({
      path: 'atlas-labs/atlas-reader',
      branch: 'feature/sync',
      url: 'https://github.com/atlas-labs/atlas-reader.git',
    });
    expect(parseRepoAddress('https://gitlab.com/group/atlas-reader/-/tree/main')).toMatchObject({
      path: 'group/atlas-reader',
      branch: 'main',
    });
    expect(branchFromTree('feature/sync/src/app', ['main', 'feature/sync'])).toBe('feature/sync');
    expect(branchFromTree('gone', ['main'])).toBeUndefined();
  });

  it.each([
    ['hello'],
    ['not an address'],
    ['-uhello/world'],
    ['--upload-pack=touch /tmp/x'],
    ['ext::sh -c touch% /tmp/pwned'],
    ['file:///Users/someone/repo'],
    ['ftp://example.com/repo.git'],
    ['https://github.com/only-owner'],
    ['git clone'],
  ])('refuses %s', (raw) => {
    expect(parseRepoAddress(raw)).toBeUndefined();
  });

  it('accepts file:// only when a test allows it', () => {
    expect(parseRepoAddress('file:///tmp/source/repo', { allowFile: true })).toMatchObject({ transport: 'file', name: 'repo' });
  });

  it('never shows a user name or password', () => {
    const address = parseRepoAddress('https://someone:s3cret@git.example.com/team/atlas-reader.git');
    expect(address?.url).toContain('someone:s3cret@');
    expect(address?.shown).toBe('https://git.example.com/team/atlas-reader.git');
    expect(parseRepoAddress('ssh://someone@git.example.com/team/atlas-reader.git')?.shown).toBe(
      'ssh://git.example.com/team/atlas-reader.git',
    );
    expect(lastGitError("fatal: unable to access 'https://someone:s3cret@git.example.com/x.git/': boom")).toBe(
      "unable to access 'https://git.example.com/x.git/': boom",
    );
  });

  it('gives the same key however the repository is written', () => {
    const https = parseRepoAddress('https://github.com/Atlas-Labs/atlas-reader')!;
    const ssh = parseRepoAddress('git@github.com:atlas-labs/atlas-reader.git')!;
    expect(repoKey(https)).toBe(repoKey(ssh));
  });

  it('names the sign-in command', () => {
    expect(signInCommand(parseRepoAddress('octocat/Hello-World')!)).toBe('gh auth login');
    expect(signInCommand(parseRepoAddress('git@git.example.com:team/a.git')!)).toBe('ssh -T git@git.example.com');
    expect(signInCommand(parseRepoAddress('https://git.example.com/team/a.git')!)).toBeUndefined();
  });
});

describe('what git says', () => {
  it('reads ls-remote with the default branch first', () => {
    const refs = readRemoteRefs(
      [
        'ref: refs/heads/master\tHEAD',
        `${'7'.repeat(40)}\tHEAD`,
        `${'a'.repeat(40)}\trefs/heads/test`,
        `${'7'.repeat(40)}\trefs/heads/master`,
      ].join('\n'),
    );
    expect(refs).toEqual({ defaultBranch: 'master', branches: ['master', 'test'] });
  });

  it.each([
    ['remote: Repository not found.\nfatal: repository \'https://github.com/a/b.git/\' not found', 'access'],
    ['fatal: could not read Username for \'https://github.com\': terminal prompts disabled', 'access'],
    ['git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'access'],
    ["fatal: unable to access 'https://x.example/a.git/': Could not resolve host: x.example", 'offline'],
    ['fatal: early EOF\nfatal: fetch-pack: invalid index-pack output', 'connection_lost'],
    ['error: unable to write file x: No space left on device', 'disk_full'],
    ['warning: Could not find remote branch nope to clone.\nfatal: Remote branch nope not found in upstream origin', 'branch_missing'],
    ['fatal: something new', 'failed'],
  ])('sorts %j', (stderr, reason) => {
    expect(classifyGitFailure(stderr)).toBe(reason);
  });

  it('follows clone progress: download to 80 %, then writing', () => {
    const progress = new CloneProgress();
    expect(progress.current).toEqual({ phase: 'connecting', percent: 0 });
    progress.push('Cloning into \'x\'...\nremote: Enumerating objects: 13, done.\nReceiving objects:  50% (5/10), 31.70 MiB | 2.00 MiB/s\r');
    expect(progress.current).toEqual({ phase: 'downloading', percent: 40, receivedBytes: Math.round(31.7 * 1024 ** 2) });
    progress.push('Receiving objects: 100% (10/10), 40.00 MiB | 2.00 MiB/s, done.\nResolving deltas: 100% (4/4), done.\nUpdating files:  50% (1/2)\r');
    expect(progress.current).toMatchObject({ phase: 'writing', percent: 95 });
  });
});
