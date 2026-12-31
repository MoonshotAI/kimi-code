import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  deriveSshFallbackRepoUrl,
  disambiguateGitTreeSegments,
  isHttpsGitFallbackEligibleError,
  parseLsRemoteHeadsAndTags,
} from '#/features/plugin/app/git-resolver';
import {
  isBareGitRepoCandidateUrl,
  resolveInstallSource,
} from '#/features/plugin/app/source';
import { normalizePluginSubpath } from '#/features/plugin/app/subpath';
import { ErrorCodes } from '#/errors';

describe('resolveInstallSource', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('resolves absolute local paths, server ~ home paths, and zip urls', () => {
    expect(resolveInstallSource('/tmp/plugin')).toEqual({ kind: 'local-path', path: '/tmp/plugin' });
    expect(resolveInstallSource('https://example.com/plugin.zip')).toEqual({
      kind: 'zip-url',
      path: 'https://example.com/plugin.zip',
    });
    const home = process.platform === 'win32' ? 'C:\\Users\\devbox' : '/Users/devbox';
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    expect(resolveInstallSource('~/my-plugin')).toEqual({
      kind: 'local-path',
      path: process.platform === 'win32' ? 'C:\\Users\\devbox\\my-plugin' : '/Users/devbox/my-plugin',
    });
    expect(resolveInstallSource('~')).toEqual({ kind: 'local-path', path: home });
  });

  it('resolves whole-repository github urls to the codeload path', () => {
    expect(resolveInstallSource('https://github.com/owner/repo')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
    });
    expect(resolveInstallSource('https://github.com/owner/repo.git')).toEqual({
      kind: 'github',
      owner: 'owner',
      repo: 'repo',
    });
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

  it.each([
    {
      input: 'https://github.com/acme/plugins/tree/main/packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: 'https://github.com/acme/plugins.git',
        treeSegments: ['main', 'packages', 'acme-board'],
      },
    },
    {
      input: 'https://github.com/acme/plugins.git#v1.2.0:packages/acme-board',
      expected: {
        kind: 'git',
        repoUrl: 'https://github.com/acme/plugins.git',
        ref: 'v1.2.0',
        subpath: 'packages/acme-board',
      },
    },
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
      input: 'https://git.example.com/team/extensions#main:plugins/foo',
      expected: {
        kind: 'git',
        repoUrl: 'https://git.example.com/team/extensions',
        ref: 'main',
        subpath: 'plugins/foo',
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
  ])('resolves Git source $input', ({ input, expected }) => {
    expect(resolveInstallSource(input)).toEqual(expected);
  });

  it('rejects relative paths and unsafe or malformed Git sources', () => {
    expect(() => resolveInstallSource('./plugin')).toThrow('absolute path');
    for (const badSource of [
      'https://github.com/acme/plugins/tree/main/../secret',
      'https://github.com/acme/plugins/tree/main/%2e%2e/secret',
      'https://git.example.com/acme/plugins/-/tree/main/packages/../../secret',
      'https://git.example.com/acme/plugins/-/tree/main/packages%5cboard',
      'https://git.example.com/acme/plugins.git#main:../secret',
      'https://git.example.com/acme/plugins.git#main:/abs/path',
      'https://git.example.com/acme/plugins.git#main:',
      'https://git.example.com/acme/plugins.git#:packages/board',
      'https://git.example.com/acme/plugins.git#--upload-pack=evil:packages/board',
      'git@-oProxyCommand=evil:acme/plugins.git',
      'ssh://-oProxyCommand=evil/acme/plugins.git',
    ]) {
      expect(() => resolveInstallSource(badSource)).toThrow();
    }
  });
});

describe('what a user is told about a plugin source that cannot be installed', () => {
  it.each([
    { source: '   ', message: 'Plugin source cannot be empty' },
    { source: 'plugins/demo', message: 'Plugin root must be an absolute path (got "plugins/demo")' },
    { source: 'ssh://git@[broken/acme/plugins.git', message: 'Invalid Git repository URL "ssh://git@[broken/acme/plugins.git"' },
    { source: 'ssh://git@git.example.com/', message: 'Invalid Git repository URL "ssh://git@git.example.com/"' },
    { source: 'git@git.example.com:-acme/plugins.git', message: 'Invalid SCP Git URL "git@git.example.com:-acme/plugins.git"' },
    { source: 'https://[broken/plugin.zip', message: 'Invalid plugin URL "https://[broken/plugin.zip"' },
    { source: 'https://-git.example.com/plugin.zip', message: 'Invalid plugin URL "https://-git.example.com/plugin.zip"' },
    { source: 'https://git.example.com/.git', message: 'Invalid Git repository URL "https://git.example.com/.git"' },
    { source: 'https://git.example.com/#main', message: 'Invalid Git repository URL "https://git.example.com/#main"' },
    {
      source: 'https://git.example.com/-/tree/main',
      message: 'Invalid Git tree URL "https://git.example.com/-/tree/main"',
    },
    {
      source: 'https://git.example.com/acme/plugins/-/tree/main#v2',
      message: 'Invalid Git tree URL "https://git.example.com/acme/plugins/-/tree/main#v2"',
    },
    {
      source: 'https://git.example.com/acme/plugins/-/tree/',
      message: 'Git tree URL "https://git.example.com/acme/plugins/-/tree/" must include a branch, tag, or commit ref',
    },
    {
      source: 'https://github.com/acme/plugins/tree',
      message: 'GitHub tree URL "https://github.com/acme/plugins/tree" must include a ref',
    },
    {
      source: 'https://github.com/acme/plugins/tree/main#v2:packages/board',
      message: 'GitHub URL "https://github.com/acme/plugins/tree/main#v2:packages/board" cannot combine a "/tree" path with a "#v2:packages/board" fragment',
    },
    {
      source: 'https://git.example.com/acme\\plugins.git',
      message: 'Invalid path separator in "https://git.example.com/acme\\plugins.git"',
    },
    {
      source: 'https://github.com/acme/plugins/tree/100%25%',
      message: 'Malformed percent-encoding in "https://github.com/acme/plugins/tree/100%25%"',
    },
    {
      source: 'https://git.example.com/acme/plugins.git#v1..v2',
      message: 'Invalid Git ref "v1..v2" in plugin source "https://git.example.com/acme/plugins.git#v1..v2"',
    },
  ])('refuses $source', ({ source, message }) => {
    expect(() => resolveInstallSource(source)).toThrow(
      expect.objectContaining({ code: ErrorCodes.VALIDATION_FAILED, message }),
    );
  });

  it('treats other pages of a GitHub repository as a plain download address', () => {
    const page = 'https://github.com/acme/plugins/releases/download/v1.0.0/board.zip';
    expect(resolveInstallSource(page)).toEqual({ kind: 'zip-url', path: page });
  });
});

describe('Git tree disambiguation and HTTPS-to-SSH fallback helpers', () => {
  it('normalizes relative subpaths and matches longest remote branch, peeled tag, or 40-char SHA', () => {
    expect(normalizePluginSubpath('packages/acme-board/')).toBe('packages/acme-board');
    expect(() => normalizePluginSubpath('')).toThrow();
    expect(() => normalizePluginSubpath('/abs')).toThrow();
    expect(() => normalizePluginSubpath('a/../b')).toThrow();
    expect(() => normalizePluginSubpath('a\\b')).toThrow();

    const fullSha = 'abcdef1234567890abcdef1234567890abcdef12';
    const refs = parseLsRemoteHeadsAndTags(
      [
        '1111111111111111111111111111111111111111\trefs/heads/main',
        '2222222222222222222222222222222222222222\trefs/heads/feat/slash/v2',
        '3333333333333333333333333333333333333333\trefs/tags/release/1.0',
        '4444444444444444444444444444444444444444\trefs/tags/release/1.0^{}',
      ].join('\n'),
    );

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
        [fullSha, 'packages', 'acme-board'],
        'https://git.example.com/acme/plugins.git',
      ),
    ).toEqual({
      ref: { kind: 'sha', value: fullSha },
      subpath: 'packages/acme-board',
    });
    expect(
      disambiguateGitTreeSegments(
        refs,
        ['22222222', 'packages', 'acme-board'],
        'https://git.example.com/acme/plugins.git',
      ),
    ).toEqual({
      ref: { kind: 'sha', value: '2222222222222222222222222222222222222222' },
      subpath: 'packages/acme-board',
    });
    expect(
      disambiguateGitTreeSegments(
        refs,
        ['deadbeef', 'packages', 'acme-board'],
        'https://git.example.com/acme/plugins.git',
      ),
    ).toEqual({
      ref: { kind: 'sha', value: 'deadbeef' },
      subpath: 'packages/acme-board',
    });
  });

  it('derives SSH fallback URLs strictly for clean HTTPS URLs and classifies auth/SSO errors', () => {
    expect(deriveSshFallbackRepoUrl('https://git.example.com/acme/platform/team/plugins')).toBe(
      'git@git.example.com:acme/platform/team/plugins.git',
    );
    expect(deriveSshFallbackRepoUrl('http://git.example.com/acme/plugins.git')).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('git@git.example.com:acme/plugins.git')).toBeUndefined();
    expect(
      deriveSshFallbackRepoUrl('https://token:secret@git.example.com/acme/plugins.git'),
    ).toBeUndefined();
    expect(deriveSshFallbackRepoUrl('https://git.example.com/-flag/plugins.git')).toBeUndefined();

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
          'Git command failed (git ls-remote): fatal: unable to update url base from redirection:\n  asked for: https://git.example.com/acme/plugins.git/info/refs?service=git-upload-pack\n   redirect: https://git.example.com/users/sign_in',
        ),
      ),
    ).toBe(true);
    expect(
      isHttpsGitFallbackEligibleError(
        new Error("fatal: repository 'https://git.example.com/acme/missing.git/' not found"),
      ),
    ).toBe(false);
  });

  it('identifies bare self-hosted Git repository candidate URLs without matching .zip or query URLs', () => {
    expect(isBareGitRepoCandidateUrl('https://git.example.com/team/my-plugin')).toBe(true);
    expect(isBareGitRepoCandidateUrl('https://git.example.com/group/subgroup/extensions')).toBe(true);
    expect(isBareGitRepoCandidateUrl('https://artifacts.example.com/releases/plugin.zip')).toBe(false);
    expect(isBareGitRepoCandidateUrl('https://artifacts.example.com/download?id=plugin')).toBe(false);
    expect(isBareGitRepoCandidateUrl('https://github.com/acme/plugins')).toBe(false);
    expect(isBareGitRepoCandidateUrl('https://git.example.com/single-segment')).toBe(false);
  });
});
