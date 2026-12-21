import { describe, expect, it } from 'vitest';

import {
  deriveSshFallbackRepoUrl,
  disambiguateGitTreeSegments,
  isHttpsGitFallbackEligibleError,
  parseLsRemoteHeadsAndTags,
} from '#/features/plugin/app/git-resolver';
import { resolveInstallSource } from '#/features/plugin/app/source';
import { normalizePluginSubpath } from '#/features/plugin/app/subpath';

describe('resolveInstallSource', () => {
  it('resolves absolute local paths', () => {
    expect(resolveInstallSource('/tmp/plugin')).toEqual({ kind: 'local-path', path: '/tmp/plugin' });
  });

  it('resolves zip urls and zip #subdir= anchors', () => {
    expect(resolveInstallSource('https://example.com/plugin.zip')).toEqual({
      kind: 'zip-url',
      path: 'https://example.com/plugin.zip',
    });
    expect(
      resolveInstallSource('https://artifacts.example.com/monorepo.zip#subdir=packages/acme-board/'),
    ).toEqual({
      kind: 'zip-url',
      path: 'https://artifacts.example.com/monorepo.zip',
      subpath: 'packages/acme-board',
    });
  });

  it('resolves github tree, release tag, and commit urls', () => {
    expect(resolveInstallSource('https://github.com/owner/repo/tree/release%231')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
      ref: { kind: 'branch', value: 'release#1' },
    });
    expect(resolveInstallSource('https://github.com/owner/repo/releases/tag/v1.2.3')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
      ref: { kind: 'tag', value: 'v1.2.3' },
    });
    expect(resolveInstallSource('https://github.com/owner/repo/commit/abc1234')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
      ref: { kind: 'sha', value: 'abc1234' },
    });
  });

  it('resolves github subdirectory tree urls and explicit fragment urls', () => {
    expect(
      resolveInstallSource('https://github.com/acme/plugins/tree/main/packages/acme-board'),
    ).toEqual({
      kind: 'git',
      repoUrl: 'https://github.com/acme/plugins.git',
      treeSegments: ['main', 'packages', 'acme-board'],
      github: { owner: 'acme', repo: 'plugins' },
    });
    expect(
      resolveInstallSource('https://github.com/acme/plugins.git#v1.2.0:packages/acme-board'),
    ).toEqual({
      kind: 'git',
      repoUrl: 'https://github.com/acme/plugins.git',
      ref: 'v1.2.0',
      subpath: 'packages/acme-board',
      github: { owner: 'acme', repo: 'plugins' },
    });
    expect(
      resolveInstallSource('https://github.com/acme/plugins#:packages/acme-board'),
    ).toEqual({
      kind: 'git',
      repoUrl: 'https://github.com/acme/plugins.git',
      subpath: 'packages/acme-board',
      github: { owner: 'acme', repo: 'plugins' },
    });
  });

  it.each([
    {
      input: 'https://git.example.com/acme/plugins/-/tree/main',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/acme/plugins.git',
        ref: 'main',
      },
    },
    {
      input: 'https://git.example.com/acme/platform/team/plugins/-/tree/main/packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/acme/platform/team/plugins.git',
        treeSegments: ['main', 'packages', 'acme-board'],
      },
    },
    {
      input: 'https://git.example.com/acme/plugins/-/tree/feat/slash-branch/packages/acme-board/',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/acme/plugins.git',
        treeSegments: ['feat', 'slash-branch', 'packages', 'acme-board'],
      },
    },
    {
      input: 'https://git.example.com/acme/single-plugin.git',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/acme/single-plugin.git',
      },
    },
    {
      input: 'https://git.example.com/acme/plugins.git#main:packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/acme/plugins.git',
        ref: 'main',
        subpath: 'packages/acme-board',
      },
    },
    {
      input: 'https://git.example.com/acme/plugins.git#:packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/acme/plugins.git',
        subpath: 'packages/acme-board',
      },
    },
    {
      input: 'ssh://git@git.example.com:2222/acme/plugins.git#main:packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: 'ssh://git@git.example.com:2222/acme/plugins.git',
        ref: 'main',
        subpath: 'packages/acme-board',
      },
    },
    {
      input: 'git@git.example.com:acme/plugins.git#v1.2.0:plugins/demo',
      expected: {
        kind: 'git',
        repoUrl: 'git@git.example.com:acme/plugins.git',
        ref: 'v1.2.0',
        subpath: 'plugins/demo',
      },
    },
    {
      input: 'file:///tmp/acme-plugins.git#main:packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: '/tmp/acme-plugins.git',
        ref: 'main',
        subpath: 'packages/acme-board',
      },
    },
  ])('resolves Git source $input', ({ input, expected }) => {
    expect(resolveInstallSource(input)).toEqual(expected);
  });

  it('rejects relative paths', () => {
    expect(() => resolveInstallSource('./plugin')).toThrow('absolute path');
  });

  it.each([
    'https://artifacts.example.com/monorepo.zip#subdir=',
    'https://artifacts.example.com/monorepo.zip#subdir=/etc/passwd',
    'https://artifacts.example.com/monorepo.zip#subdir=../secret',
    'https://artifacts.example.com/monorepo.zip#subdir=packages/../../secret',
    'https://artifacts.example.com/monorepo.zip#subdir=packages\\board',
    'https://artifacts.example.com/monorepo.zip#other=packages/board',
    'https://github.com/acme/plugins/tree/main/../secret',
    'https://github.com/acme/plugins/tree/main/%2e%2e/secret',
    'https://git.example.com/acme/plugins/-/tree/main/packages/../../secret',
    'https://git.example.com/acme/plugins/-/tree/main/packages%5cboard',
    'https://git.example.com/acme/plugins.git#main:../secret',
    'https://git.example.com/acme/plugins.git#main:/abs/path',
    'https://git.example.com/acme/plugins.git#main:',
    'https://git.example.com/acme/plugins.git#--upload-pack=evil:packages/board',
    'git@-oProxyCommand=evil:acme/plugins.git',
    'ssh://-oProxyCommand=evil/acme/plugins.git',
  ])('rejects unsafe or malformed source %s', (badSource) => {
    expect(() => resolveInstallSource(badSource)).toThrow();
  });
});

describe('normalizePluginSubpath and disambiguateGitTreeSegments', () => {
  it('normalizes valid relative subpaths and rejects traversal or backslashes', () => {
    expect(normalizePluginSubpath('packages/acme-board/')).toBe('packages/acme-board');
    expect(() => normalizePluginSubpath('')).toThrow();
    expect(() => normalizePluginSubpath('/abs')).toThrow();
    expect(() => normalizePluginSubpath('a/../b')).toThrow();
    expect(() => normalizePluginSubpath('a\\b')).toThrow();
  });

  it('matches the longest remote branch or peeled tag prefix when refs contain slashes', () => {
    const lsRemoteOutput = [
      '1111111111111111111111111111111111111111\trefs/heads/main',
      '2222222222222222222222222222222222222222\trefs/heads/feat/slash/v2',
      '3333333333333333333333333333333333333333\trefs/tags/release/1.0',
      '4444444444444444444444444444444444444444\trefs/tags/release/1.0^{}',
    ].join('\n');
    const refs = parseLsRemoteHeadsAndTags(lsRemoteOutput);

    expect(refs.tags.get('release/1.0')).toBe('4444444444444444444444444444444444444444');
    expect(
      disambiguateGitTreeSegments(
        refs,
        ['feat', 'slash', 'v2', 'packages', 'acme-board'],
        'https://git.example.com/acme/plugins.git',
      ),
    ).toEqual({
      ref: { kind: 'branch', value: 'feat/slash/v2' },
      subpath: 'packages/acme-board',
    });
    expect(
      disambiguateGitTreeSegments(
        refs,
        ['release', '1.0', 'plugins', 'demo'],
        'https://git.example.com/acme/plugins.git',
      ),
    ).toEqual({
      ref: { kind: 'tag', value: 'release/1.0' },
      subpath: 'plugins/demo',
    });
    expect(
      disambiguateGitTreeSegments(
        refs,
        ['abcdef1234567', 'packages', 'acme-board'],
        'https://git.example.com/acme/plugins.git',
      ),
    ).toEqual({
      ref: { kind: 'sha', value: 'abcdef1234567' },
      subpath: 'packages/acme-board',
    });
  });

  it('derives SSH fallback URLs strictly for clean HTTPS Git repository URLs', () => {
    expect(deriveSshFallbackRepoUrl('https://git.example.com/acme/plugins.git')).toBe(
      'git@git.example.com:acme/plugins.git',
    );
    expect(deriveSshFallbackRepoUrl('https://git.example.com/acme/platform/team/plugins')).toBe(
      'git@git.example.com:acme/platform/team/plugins.git',
    );
    expect(deriveSshFallbackRepoUrl('https://git.example.com:8443/acme/plugins.git')).toBe(
      'git@git.example.com:acme/plugins.git',
    );

    expect(deriveSshFallbackRepoUrl('http://git.example.com/acme/plugins.git')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('file:///tmp/acme/plugins.git')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('/tmp/acme/plugins.git')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('git@git.example.com:acme/plugins.git')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('ssh://git@git.example.com/acme/plugins.git')).toBeUndefined();
    expect(
      deriveSshFallbackRepoUrl('https://token:secret@git.example.com/acme/plugins.git'),
    ).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('https://git.example.com/')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('https://git.example.com/.git')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('https://git.example.com/-flag/plugins.git')).toBeUndefined();
  });

  it('classifies non-interactive HTTPS auth and SSO redirect failures without matching 404 or DNS errors', () => {
    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          "Git command failed (git ls-remote): fatal: could not read Username for 'https://git.example.com': terminal prompts disabled",
        ),
      ),
    ).toBe(true);
    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          "Git command failed (git ls-remote): fatal: Authentication failed for 'https://git.example.com/acme/plugins.git/'",
        ),
      ),
    ).toBe(true);
    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          'Git command failed (git ls-remote): fatal: unable to access https://git.example.com/acme/plugins.git/: The requested URL returned error: 302',
        ),
      ),
    ).toBe(true);
    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          'Git command failed (git ls-remote): fatal: unable to update url base from redirection:\n  asked for: https://git.example.com/acme/plugins.git/info/refs?service=git-upload-pack\n   redirect: https://git.example.com/users/sign_in',
        ),
      ),
    ).toBe(true);
    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          "Git command failed (git ls-remote): warning: redirecting to https://git.example.com/users/sign_in\nfatal: repository 'https://git.example.com/acme/plugins.git/' not valid: is this a git repository?",
        ),
      ),
    ).toBe(true);

    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          "Git command failed (git ls-remote): remote: Repository not found.\nfatal: repository 'https://git.example.com/acme/missing.git/' not found",
        ),
      ),
    ).toBe(false);
    expect(
      isHttpsGitFallbackEligibleError(
        new Error(
          "Git command failed (git ls-remote): fatal: unable to access 'https://git.example.com/acme/plugins.git/': Could not resolve host: git.example.com",
        ),
      ),
    ).toBe(false);
  });
});
