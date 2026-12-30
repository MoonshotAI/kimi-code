import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';

import { deferred } from '@moonshot-ai/testkit/fixtures';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { IGitService, type GitChangeScope, type GitFileChange } from '#/app/git/git';
import { GitService } from '#/app/git/gitService';
import {
  findGitWorkTree,
  findNearestGitMarker,
  isDegradedLocation,
  locateCheckout,
  type CheckoutLocation,
} from '#/app/git/workTree';
import { toAbsoluteDir, type AbsoluteDir } from '#/_base/utils/workdir-slug';
import { ErrorCodes } from '#/errors';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { resolveProgramPath } from '#/environment/programPath';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { IProjectInstanceManager, type ProjectInstanceChange } from '#/project/projectInstance/projectInstanceManager';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';
import { Event } from '#/_base/event';
import type { Environment } from '#/environment/environment';
import { normalize } from 'pathe';

import {
  bareContainer,
  bareRepository,
  createLayoutLab,
  forgedCoreWorktree,
  forgedPointer,
  linkedWorktree,
  mainCheckout,
  separateGitDirCheckout,
  submodule,
  type LayoutLab,
} from './checkoutLayouts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .toString()
    .trim();
}

function commandLines(calls: ReadonlyArray<Parameters<HostProcessService['spawn']>>): string[] {
  return calls.map(([command, args = []]) => [basename(command).replace(/\.(?:exe|cmd)$/i, ''), ...args].join(' '));
}

describe('GitService', () => {
  let repo: string;
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let service: IGitService;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'git-service-'));
    git(repo, 'init');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'config', 'commit.gpgsign', 'false');
    disposables = new DisposableStore();
    const process = new HostProcessService();
    const environment = { process } as unknown as Environment;
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IHostProcessService, HostProcessService);
        reg.define(IHostFileSystem, HostFileSystem);
        reg.definePartialInstance(IEnvironmentService, {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
          acquireWhenReady: async () => ({ environment, track: (resource) => resource, dispose: () => {} }),
        });
        reg.definePartialInstance(IProjectInstanceManager, {
          findContaining: () => ({ id: 'workspace-1' } as never),
          onDidChange: Event.None as Event<ProjectInstanceChange>,
        });
        reg.define(IGitService, GitService);
      },
    });
    service = ix.get(IGitService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    disposables.dispose();
    rmSync(repo, { recursive: true, force: true });
  });

  function commitAll(message: string): void {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-m', message);
  }

  describe('status', () => {
    it('reports a clean tree', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');

      const result = await service.status(repo);
      expect(typeof result.branch).toBe('string');
      expect(result.entries).toEqual({});
      expect(result.additions).toBe(0);
      expect(result.deletions).toBe(0);
      expect(result.pullRequest).toBeNull();
    }, 15000);

    it('skips the PR process when pull requests are excluded', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

      const result = await service.status(repo, { includePullRequest: false });

      expect(result.branch).not.toBe('');
      expect(result.pullRequest).toBeNull();
      expect(spawn.mock.calls.some(([command]) => basename(command) === 'gh')).toBe(false);
    });

    it('reads the repository root the same way whether or not the read is scoped to it', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
      writeFileSync(join(repo, 'new.txt'), 'fresh\n');
      const unscoped = await service.status(repo, { includePullRequest: false, includeUntracked: true });
      const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

      const scoped = await service.status(repo, { scopeToCwd: true, includePullRequest: false, includeUntracked: true });

      expect(scoped).toEqual(unscoped);
      expect(commandLines(spawn.mock.calls)).toEqual([
        'git status --porcelain=v2 --branch -z',
        'git diff-index -M --numstat HEAD --',
        'git ls-files --others --exclude-standard -z -- :/',
      ]);
    });

    it('reports a modified file with numstat', async () => {
      writeFileSync(join(repo, 'a.txt'), 'line1\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'line1\nline2\nline3\n');

      const result = await service.status(repo);
      expect(result.entries).toEqual({ 'a.txt': 'modified' });
      expect(result.additions).toBe(2);
      expect(result.deletions).toBe(0);
    });

    it('restricts entries to the path filter', async () => {
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      writeFileSync(join(repo, 'b.txt'), 'b\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'a2\n');
      writeFileSync(join(repo, 'b.txt'), 'b2\n');

      const result = await service.status(repo, { pathFilter: new Set(['a.txt']) });
      expect(result.entries).toEqual({ 'a.txt': 'modified' });
    });

    it('scopes entries and numstat to the selected cwd', async () => {
      mkdirSync(join(repo, 'a'), { recursive: true });
      mkdirSync(join(repo, 'b'), { recursive: true });
      writeFileSync(join(repo, 'a/file.txt'), 'one\n');
      writeFileSync(join(repo, 'a/other.txt'), 'one\n');
      writeFileSync(join(repo, 'b/file.txt'), 'one\n');
      commitAll('init');
      writeFileSync(join(repo, 'a/file.txt'), 'one\ntwo\n');
      writeFileSync(join(repo, 'a/other.txt'), 'one\ntwo\nthree\n');
      writeFileSync(join(repo, 'b/file.txt'), 'one\ntwo\nthree\n');

      const result = await service.status(join(repo, 'a'), {
        scopeToCwd: true,
        pathFilter: new Set(['file.txt']),
        includePullRequest: false,
      });

      expect(result.entries).toEqual({ 'file.txt': 'modified' });
      expect(result.additions).toBe(1);
      expect(result.deletions).toBe(0);
    });

    it('preserves a file named __proto__ in a selected cwd', async () => {
      mkdirSync(join(repo, 'sub'), { recursive: true });
      writeFileSync(join(repo, 'sub/__proto__'), 'one\n');
      commitAll('init');
      writeFileSync(join(repo, 'sub/__proto__'), 'one\ntwo\n');

      const result = await service.status(join(repo, 'sub'), {
        scopeToCwd: true,
        includePullRequest: false,
      });

      expect(Object.hasOwn(result.entries, '__proto__')).toBe(true);
      expect(JSON.stringify(result.entries)).toContain('"__proto__"');
    });

    it('preserves whitespace in the selected cwd prefix', async () => {
      mkdirSync(join(repo, ' lead'), { recursive: true });
      writeFileSync(join(repo, ' lead/file.txt'), 'one\n');
      commitAll('init');
      writeFileSync(join(repo, ' lead/file.txt'), 'one\ntwo\n');

      const result = await service.status(join(repo, ' lead'), {
        scopeToCwd: true,
        pathFilter: new Set(['file.txt']),
        includePullRequest: false,
      });

      expect(result.entries).toEqual({ 'file.txt': 'modified' });
    });

    it('reports a non-ASCII path without quoting', async () => {
      const name = 'output/2026-08-31-bilibili-BV175t86pEre-26.8.31-总能等到回踩的.md';
      mkdirSync(join(repo, 'output'), { recursive: true });
      writeFileSync(join(repo, name), 'line1\n');
      commitAll('init');
      writeFileSync(join(repo, name), 'line1\nline2\n');

      const result = await service.status(repo);
      expect(result.entries).toEqual({ [name]: 'modified' });
    });

    it('reports the new path of a non-ASCII rename', async () => {
      writeFileSync(join(repo, '旧名字.md'), 'line1\n');
      commitAll('init');
      git(repo, 'mv', '旧名字.md', '新名字.md');

      const result = await service.status(repo);
      expect(result.entries).toEqual({ '新名字.md': 'renamed' });
    });

    it('spawns git through its resolved PATH entry and never one inside the working directory', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

      await service.status(repo, { includePullRequest: false });
      expect(spawn.mock.calls.every(([command]) => isAbsolute(command))).toBe(true);

      const planted = join(repo, 'bin');
      mkdirSync(planted);
      writeFileSync(join(planted, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      vi.stubEnv('PATH', planted);
      spawn.mockClear();
      await expect(service.status(repo)).rejects.toMatchObject({ code: ErrorCodes.FS_GIT_UNAVAILABLE });
      expect(spawn).not.toHaveBeenCalled();
    });

    it.each([
      {
        where: 'a directory outside any repository',
        cwd: (): string => {
          const notRepo = mkdtempSync(join(tmpdir(), 'not-repo-'));
          onTestFinished(() => rmSync(notRepo, { recursive: true, force: true }));
          return notRepo;
        },
      },
      { where: 'the .git directory of a repository', cwd: (): string => join(repo, '.git') },
    ])('throws FS_GIT_UNAVAILABLE for $where', async ({ cwd }) => {
      await expect(service.status(cwd())).rejects.toMatchObject({
        code: ErrorCodes.FS_GIT_UNAVAILABLE,
        details: { reason: 'not_a_repository' },
      });
    });

    it.each([
      { broken: 'index', scopeToCwd: false },
      { broken: 'index', scopeToCwd: true },
      { broken: 'config', scopeToCwd: true },
    ])('says git failed when the $broken of a repository is broken (scopeToCwd $scopeToCwd)', async ({ broken, scopeToCwd }) => {
      mkdirSync(join(repo, 'sub'));
      writeFileSync(join(repo, 'sub', 'a.txt'), 'hello\n');
      commitAll('init');
      writeFileSync(join(repo, '.git', broken), '[broken');

      await expect(service.status(join(repo, 'sub'), { scopeToCwd })).rejects.toMatchObject({
        code: ErrorCodes.FS_GIT_UNAVAILABLE,
        details: { reason: 'git_failed' },
      });
    });

    it('reports the head commit, the upstream and a detached HEAD', async () => {
      const unborn = await service.status(repo, { includePullRequest: false });
      expect(unborn).toMatchObject({ detached: false });
      expect(unborn.head).toBeUndefined();
      expect(unborn.upstream).toBeUndefined();

      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      const branch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
      const head = git(repo, 'rev-parse', 'HEAD').slice(0, 7);
      await expect(service.status(repo, { includePullRequest: false })).resolves.toMatchObject({
        branch,
        head,
        detached: false,
      });

      git(repo, 'remote', 'add', 'origin', join(repo, 'nowhere.git'));
      git(repo, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
      git(repo, 'branch', `--set-upstream-to=origin/${branch}`);
      writeFileSync(join(repo, 'a.txt'), 'hello\nagain\n');
      commitAll('second');
      await expect(service.status(repo, { includePullRequest: false })).resolves.toMatchObject({
        branch,
        upstream: `origin/${branch}`,
        ahead: 1,
        detached: false,
      });

      git(repo, 'checkout', '-q', '--detach');
      const detached = await service.status(repo, { includePullRequest: false });
      expect(detached).toMatchObject({ branch: '', detached: true, head: git(repo, 'rev-parse', 'HEAD').slice(0, 7) });
      expect(detached.upstream).toBeUndefined();
    });

    it('counts the lines of untracked text files as additions when asked', async () => {
      writeFileSync(join(repo, 'a.txt'), 'line1\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'line1\nline2\n');
      mkdirSync(join(repo, 'fresh/deep'), { recursive: true });
      writeFileSync(join(repo, 'fresh/deep/three.txt'), 'one\ntwo\nthree\n');
      writeFileSync(join(repo, 'no-newline.txt'), 'one\ntwo');
      writeFileSync(join(repo, 'empty.txt'), '');
      writeFileSync(join(repo, 'binary.bin'), Buffer.from([0x89, 0x50, 0x00, 0x0a, 0x0a]));
      writeFileSync(join(repo, 'huge.txt'), 'x\n'.repeat(600_000));
      writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n');
      writeFileSync(join(repo, 'ignored.txt'), 'a\nb\nc\n');

      const tracked = await service.status(repo, { includePullRequest: false });
      expect(tracked.additions).toBe(1);

      const all = await service.status(repo, { includePullRequest: false, includeUntracked: true });
      expect(all.additions).toBe(1 + 3 + 2 + 1);
      expect(all.deletions).toBe(0);
      expect(all.stats_error).toBeUndefined();

      const scoped = await service.status(join(repo, 'fresh'), {
        scopeToCwd: true,
        includePullRequest: false,
        includeUntracked: true,
      });
      expect(scoped.additions).toBe(3);
      const filtered = await service.status(repo, {
        pathFilter: new Set(['no-newline.txt']),
        includePullRequest: false,
        includeUntracked: true,
      });
      expect(filtered.additions).toBe(2);
    });

    it('counts untracked files from a subdirectory and in a repository without commits', async () => {
      mkdirSync(join(repo, 'sub'), { recursive: true });
      writeFileSync(join(repo, 'top.txt'), 'one\ntwo\n');
      writeFileSync(join(repo, 'sub/in.txt'), 'one\n');

      const result = await service.status(join(repo, 'sub'), {
        includePullRequest: false,
        includeUntracked: true,
      });

      expect(result.additions).toBe(3);
      expect(result.stats_error).toBeUndefined();
    });

    it('returns the raw output instead of zeros when line counting fails', async () => {
      writeFileSync(join(repo, 'a.txt'), 'line1\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'line1\nline2\n');
      const realSpawn = HostProcessService.prototype.spawn;
      vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(function (
        this: HostProcessService,
        command,
        args,
        options,
      ) {
        const failing = args?.includes('--numstat') === true;
        return realSpawn.call(this, command, failing ? ['diff', '--no-such-option'] : args, options);
      });

      const result = await service.status(repo, { includePullRequest: false });

      expect(result.entries).toEqual({ 'a.txt': 'modified' });
      expect(result.additions).toBe(0);
      expect(result.stats_error).toMatch(/^git diff --numstat exited with code \d+: .*no-such-option/s);
    });
  });

  describe('pullRequest', () => {
    function installGh(stdout: string, stderr = '', exitCode = 0): void {
      const fakeBin = mkdtempSync(join(tmpdir(), 'fake-gh-'));
      const isWindows = process.platform === 'win32';
      const script = isWindows
        ? [
            '@echo off',
            ...(stdout === '' ? [] : [`echo ${stdout}`]),
            ...(stderr === '' ? [] : [`>&2 echo ${stderr}`]),
            `exit /b ${exitCode}`,
            '',
          ].join('\r\n')
        : [
            '#!/bin/sh',
            ...(stdout === '' ? [] : [`printf '%s\\n' '${stdout}'`]),
            ...(stderr === '' ? [] : [`printf '%s\\n' '${stderr}' >&2`]),
            `exit ${exitCode}`,
            '',
          ].join('\n');
      writeFileSync(join(fakeBin, isWindows ? 'gh.cmd' : 'gh'), script, { mode: 0o755 });
      vi.stubEnv('PATH', `${fakeBin}${delimiter}${process.env['PATH'] ?? ''}`);
      onTestFinished(() => {
        rmSync(fakeBin, { recursive: true, force: true });
      });
    }

    it('runs each command once when the file panel and the session info read the repository root together', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
      writeFileSync(join(repo, 'new.txt'), 'fresh\n');
      installGh('{"number":7,"url":"https://github.com/acme/repo/pull/7","state":"OPEN","isDraft":false}');
      const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

      const [panel, info] = await Promise.all([
        service.status(repo),
        service
          .status(repo, { scopeToCwd: true, includePullRequest: false, includeUntracked: true })
          .then(async (status) => ({ status, lookup: await service.pullRequestLookup(repo) })),
      ]);

      expect(commandLines(spawn.mock.calls).toSorted()).toEqual([
        'gh pr view --json number,url,state,isDraft',
        'git diff-index -M --numstat HEAD --',
        'git ls-files --others --exclude-standard -z -- :/',
        'git status --porcelain=v2 --branch -z',
      ]);
      expect(info.status.entries).toEqual(panel.entries);
      expect(info.status.additions).toBe(panel.additions + 1);
      expect(panel.pullRequest).toMatchObject({ number: 7 });
      expect(info.lookup).toMatchObject({ status: 'found', pullRequest: { number: 7 } });
    }, 15000);

    it('asks for the pull request of a named branch, and again when the answer is too old', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      git(repo, 'checkout', '-q', '--detach');
      installGh('{"number":7,"url":"https://github.com/acme/repo/pull/7","state":"OPEN","isDraft":false}');
      const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
      await expect(service.pullRequestLookup(repo, { branch: 'fix/login' })).resolves.toMatchObject({ pullRequest: { number: 7 } });
      await service.pullRequestLookup(repo, { branch: 'fix/login' });
      await service.pullRequestLookup(repo, { branch: 'fix/login', maxAgeMs: 0 });
      expect(commandLines(spawn.mock.calls)).toEqual(Array.from({ length: 2 }, () => 'gh pr view fix/login --json number,url,state,isDraft'));
    }, 15000);

    it('re-reads the pull request after a branch switch and skips gh on a detached HEAD', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      installGh('{"number":7,"url":"https://github.com/acme/repo/pull/7","state":"OPEN","isDraft":false}');
      const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
      const ghCalls = (): number => spawn.mock.calls.filter(([command]) => basename(command, '.cmd') === 'gh').length;

      await expect(service.pullRequest(repo)).resolves.toMatchObject({ number: 7 });
      await service.status(repo);
      expect(ghCalls()).toBe(1);

      git(repo, 'checkout', '-q', '-b', 'feature');
      await service.pullRequest(repo);
      expect(ghCalls()).toBe(2);

      git(repo, 'checkout', '-q', '--detach');
      await expect(service.pullRequest(repo)).resolves.toBeNull();
      await expect(service.status(repo)).resolves.toMatchObject({ branch: '', pullRequest: null });
      expect(ghCalls()).toBe(2);
    }, 15000);

    it('shows the pull request of the new branch when the branch changes while an earlier lookup still runs', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      installGh('');
      const firstBranch = git(repo, 'symbolic-ref', '--short', 'HEAD');
      const numbers: Record<string, number> = { [firstBranch]: 1, feature: 2 };
      const lookedUp: string[] = [];
      const release = deferred();
      const realSpawn = HostProcessService.prototype.spawn;
      vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (
        this: HostProcessService,
        command,
        args,
        options,
      ) {
        if (basename(command, '.cmd') !== 'gh') return realSpawn.call(this, command, args, options);
        const branch = git(repo, 'symbolic-ref', '--short', 'HEAD');
        lookedUp.push(branch);
        const number = numbers[branch];
        await release.promise;
        const pullRequest = JSON.stringify({
          number,
          url: `https://github.com/acme/repo/pull/${number}`,
          state: 'OPEN',
          isDraft: false,
        });
        return realSpawn.call(
          this,
          process.execPath,
          ['-e', `process.stdout.write(${JSON.stringify(pullRequest)})`],
          options,
        );
      });

      const before = service.pullRequestLookup(repo);
      await vi.waitFor(() => expect(lookedUp).toEqual([firstBranch]));
      git(repo, 'checkout', '-q', '-b', 'feature');
      const after = service.pullRequestLookup(repo);
      try {
        await vi.waitFor(() => expect(lookedUp).toEqual([firstBranch, 'feature']));
      } finally {
        release.resolve();
      }

      await expect(before).resolves.toMatchObject({ pullRequest: { number: 1 } });
      await expect(after).resolves.toMatchObject({ pullRequest: { number: 2 } });
      await expect(service.pullRequestLookup(repo)).resolves.toMatchObject({
        pullRequest: { number: 2 },
      });
    }, 15000);

    it.each([
      {
        name: 'a pull request',
        stdout: '{"number":7,"url":"https://github.com/acme/repo/pull/7","state":"OPEN","isDraft":true}',
        stderr: '',
        exitCode: 0,
        expected: {
          pullRequest: { number: 7, state: 'draft', url: 'https://github.com/acme/repo/pull/7' },
          status: 'found',
        },
      },
      {
        name: 'a branch without a pull request',
        stdout: '',
        stderr: 'no pull requests found for branch "main"',
        exitCode: 1,
        expected: { pullRequest: null, status: 'none' },
      },
      {
        name: 'a repository that is not on GitHub',
        stdout: '',
        stderr: 'none of the git remotes configured for this repository point to a known GitHub host',
        exitCode: 1,
        expected: { pullRequest: null, status: 'none' },
      },
      {
        name: 'a gh that is not signed in',
        stdout: '',
        stderr: 'To get started with GitHub CLI, please run:  gh auth login',
        exitCode: 4,
        expected: { pullRequest: null, status: 'unavailable' },
      },
      {
        name: 'a gh failure',
        stdout: '',
        stderr: 'HTTP 502: Bad Gateway',
        exitCode: 1,
        expected: {
          pullRequest: null,
          status: 'failed',
          error: 'gh pr view exited with code 1: HTTP 502: Bad Gateway',
        },
      },
      {
        name: 'unreadable gh output',
        stdout: 'not json',
        stderr: '',
        exitCode: 0,
        expected: { pullRequest: null, status: 'failed', error: 'not json' },
      },
    ])('classifies $name', async ({ stdout, stderr, exitCode, expected }) => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      installGh(stdout, stderr, exitCode);

      await expect(service.pullRequestLookup(repo)).resolves.toEqual(expected);
      const status = await service.status(repo);
      expect(status.pullRequest).toEqual(expected.pullRequest);
      expect(status.pull_request_status).toBe(expected.status);
      expect(status.pull_request_error).toBe('error' in expected ? expected.error : undefined);
    });

    it('stops a gh that does not answer and says that it timed out', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      installGh('');
      const realSpawn = HostProcessService.prototype.spawn;
      const started = deferred();
      const exited = deferred<number>();
      const kill = vi.fn(async () => {
        exited.resolve(1);
      });
      vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(async function (this: HostProcessService, program, args, options) {
        if (args?.[0] !== 'pr') return realSpawn.call(this, program, args, options);
        const [stdout, stderr] = [new PassThrough(), new PassThrough()];
        void exited.promise.then(() => {
          stdout.end();
          stderr.end();
        });
        started.resolve();
        return {
          _serviceBrand: undefined,
          pid: 1,
          exitCode: null,
          stdin: new PassThrough(),
          stdout,
          stderr,
          wait: () => exited.promise,
          kill,
          dispose: () => {},
        };
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      onTestFinished(() => { vi.useRealTimers(); });

      const lookup = service.pullRequestLookup(repo);
      await started.promise;
      expect(kill).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(lookup).resolves.toEqual({ pullRequest: null, status: 'failed', error: 'gh pr view timed out' });
      expect(kill).toHaveBeenCalledOnce();
    });

    it('reports an unavailable lookup when gh is not installed and none on a detached HEAD', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      const gitDir = mkdtempSync(join(tmpdir(), 'only-git-'));
      const realGit = resolveProgramPath('git', { cwd: repo });
      const isWindows = process.platform === 'win32';
      writeFileSync(
        join(gitDir, isWindows ? 'git.cmd' : 'git'),
        isWindows
          ? `@echo off\r\n"${realGit}" %*\r\nexit /b %errorlevel%\r\n`
          : `#!/bin/sh\nexec '${realGit}' "$@"\n`,
        { mode: 0o755 },
      );
      vi.stubEnv('PATH', gitDir);
      onTestFinished(() => {
        rmSync(gitDir, { recursive: true, force: true });
      });

      await expect(service.pullRequestLookup(repo)).resolves.toEqual({
        pullRequest: null,
        status: 'unavailable',
      });
      await expect(service.status(repo, { includePullRequest: false })).resolves.not.toHaveProperty(
        'pull_request_status',
      );
      execFileSync(realGit, ['checkout', '-q', '--detach'], { cwd: repo });
      await expect(service.pullRequestLookup(repo)).resolves.toEqual({ pullRequest: null, status: 'none' });
    });

    it('throws FS_GIT_UNAVAILABLE when not a repo', async () => {
      const notRepo = mkdtempSync(join(tmpdir(), 'not-repo-'));
      try {
        await expect(service.pullRequest(notRepo)).rejects.toMatchObject({
          code: ErrorCodes.FS_GIT_UNAVAILABLE,
        });
      } finally {
        rmSync(notRepo, { recursive: true, force: true });
      }
    });
  });

  describe('currentBranch', () => {
    function commitInit(): void {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
    }

    function linkInto(parent: string, target: string): string {
      const link = join(parent, 'alias');
      symlinkSync(target, link, 'junction');
      return link;
    }

    it.each([
      {
        where: 'a branch whose name holds a slash',
        setup: (): [string, string] => {
          commitInit();
          git(repo, 'checkout', '-q', '-b', 'feature/x');
          return [repo, 'feature/x'];
        },
      },
      {
        where: 'a subdirectory',
        setup: (): [string, string] => {
          commitInit();
          mkdirSync(join(repo, 'sub'));
          return [join(repo, 'sub'), git(repo, 'symbolic-ref', '--short', 'HEAD')];
        },
      },
      {
        where: 'a repository without commits',
        setup: (): [string, string] => [repo, git(repo, 'symbolic-ref', '--short', 'HEAD')],
      },
      {
        where: 'a detached HEAD',
        setup: (): [string, string] => {
          commitInit();
          git(repo, 'checkout', '-q', '--detach');
          return [repo, ''];
        },
      },
      {
        where: 'a linked worktree',
        setup: (): [string, string] => {
          commitInit();
          const parent = mkdtempSync(join(tmpdir(), 'git-service-worktree-'));
          onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
          const worktree = join(parent, 'wt');
          git(repo, 'worktree', 'add', '-q', '-b', 'wt-branch', worktree);
          return [worktree, 'wt-branch'];
        },
      },
      {
        where: 'a symlink to a subdirectory',
        setup: (): [string, string] => {
          commitInit();
          mkdirSync(join(repo, 'sub'));
          const parent = mkdtempSync(join(tmpdir(), 'git-service-link-'));
          onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
          return [linkInto(parent, join(repo, 'sub')), git(repo, 'symbolic-ref', '--short', 'HEAD')];
        },
      },
      {
        where: 'a symlink placed inside another repository',
        setup: (): [string, string] => {
          commitInit();
          mkdirSync(join(repo, 'sub'));
          const outer = mkdtempSync(join(tmpdir(), 'git-service-outer-'));
          onTestFinished(() => rmSync(outer, { recursive: true, force: true }));
          git(outer, 'init', '-q', '-b', 'outer-branch');
          return [linkInto(outer, join(repo, 'sub')), git(repo, 'symbolic-ref', '--short', 'HEAD')];
        },
      },
    ])('reads the branch of $where from HEAD the way git status reports it', async ({ setup }) => {
      const [cwd, expected] = setup();

      await expect(service.currentBranch(cwd)).resolves.toBe(expected);
    });

    it.each([
      {
        where: 'a directory outside any repository',
        cwd: (): string => {
          const outside = mkdtempSync(join(tmpdir(), 'git-service-outside-'));
          onTestFinished(() => rmSync(outside, { recursive: true, force: true }));
          return outside;
        },
      },
      { where: 'a missing directory inside the repository', cwd: (): string => join(repo, 'gone') },
    ])('reports no branch for $where', async ({ cwd }) => {
      await expect(service.currentBranch(cwd())).resolves.toBeNull();
    });
  });

  describe('commands that cannot start in a remote environment', () => {
    function remoteGitService(missing: ReadonlySet<string>): { readonly service: GitService; activeLeases(): number } {
      const host = new HostProcessService();
      const environment = {
        process: {
          spawn: (command: string, args: readonly string[], options: Parameters<HostProcessService['spawn']>[2]) =>
            missing.has(command)
              ? Promise.reject(Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }))
              : host.spawn(command, args, options),
        },
      } as unknown as Environment;
      let active = 0;
      const resolver = {
        acquire: () => {
          active += 1;
          let released = false;
          return {
            environment,
            track: <T>(resource: T): T => resource,
            dispose: () => {
              if (released) return;
              released = true;
              active -= 1;
            },
          };
        },
      } as unknown as EnvironmentResolver;
      return { service: new GitService(resolver, new HostFileSystem(), 'remote-box'), activeLeases: () => active };
    }

    it('releases the lease when gh is missing and still reports the status without a pull request', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      const remote = remoteGitService(new Set(['gh']));

      await expect(remote.service.status(repo)).resolves.toMatchObject({ pullRequest: null });
      expect(remote.activeLeases()).toBe(0);
    });

    it('releases the lease when git is missing and status reports git unavailable', async () => {
      const remote = remoteGitService(new Set(['git', 'gh']));

      await expect(remote.service.status(repo)).rejects.toMatchObject({
        code: ErrorCodes.FS_GIT_UNAVAILABLE,
        details: { reason: 'git_failed' },
      });
      expect(remote.activeLeases()).toBe(0);
    });

    it('reads the branch from HEAD without git and releases the lease when gh is missing', async () => {
      const remote = remoteGitService(new Set(['git', 'gh']));

      await expect(remote.service.pullRequestLookup(repo)).resolves.toEqual({ pullRequest: null, status: 'unavailable' });
      expect(remote.activeLeases()).toBe(0);
    });
  });

  describe('diff', () => {
    it('returns the unified diff for a tracked modified file', async () => {
      writeFileSync(join(repo, 'a.txt'), 'old\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'new\n');

      const result = await service.diff(repo, 'a.txt', join(repo, 'a.txt'));
      expect(result.path).toBe('a.txt');
      expect(result.diff).toContain('+new');
      expect(result.diff).toContain('-old');
      expect(result.truncated).toBe(false);
    });

    it('returns an all-added diff for an untracked file', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');
      writeFileSync(join(repo, 'b.txt'), 'brand new\n');

      const result = await service.diff(repo, 'b.txt', join(repo, 'b.txt'));
      expect(result.diff).toContain('+brand new');
    });

    it.each([
      { command: 'status', edited: true },
      { command: 'diff-index', edited: true },
      { command: 'rev-parse', edited: true },
      { command: 'diff', edited: false },
    ])('says what git answered when "git $command" fails instead of showing an empty diff', async ({ command, edited }) => {
      writeFileSync(join(repo, 'a.txt'), 'line1\n');
      commitAll('init');
      const file = edited ? 'a.txt' : 'new.txt';
      writeFileSync(join(repo, file), 'changed\n');
      const realSpawn = HostProcessService.prototype.spawn;
      vi.spyOn(HostProcessService.prototype, 'spawn').mockImplementation(function (this: HostProcessService, program, args, options) {
        return realSpawn.call(this, program, args?.[0] === command ? [command, '--no-such-option'] : args, options);
      });

      await expect(service.diff(repo, file, join(repo, file))).rejects.toMatchObject({
        code: ErrorCodes.FS_GIT_UNAVAILABLE,
        message: expect.stringMatching(/^git unavailable at .+: .+/s),
      });
    });

    it('throws FS_PATH_NOT_FOUND for a missing path', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      commitAll('init');

      await expect(
        service.diff(repo, 'missing.txt', join(repo, 'missing.txt')),
      ).rejects.toMatchObject({ code: ErrorCodes.FS_PATH_NOT_FOUND });
    });
  });

  describe('reads that run while the user works in the repository', () => {
    it.each([
      ['status of a tree whose files were only touched', false, (cwd: string) => service.status(cwd)],
      ['status of a tree with an edited file', true, (cwd: string) => service.status(cwd)],
      ['diff of an edited file', true, (cwd: string) => service.diff(cwd, 'a.txt', join(cwd, 'a.txt'))],
      ['diff of a file that was only touched', true, (cwd: string) => service.diff(cwd, 'b.txt', join(cwd, 'b.txt'))],
      ['detailed status with commits, refs and operation state', true, (cwd: string) => service.status(cwd, { includePullRequest: false, includeFileDetails: true, includeRepoOperation: true, commitLimit: 10, includeRefs: true })],
      ['scoped diff of an edited file', true, (cwd: string) => service.scopedDiff!(cwd, { scope: 'unstaged', relPath: 'a.txt', absPath: join(cwd, 'a.txt') })],
      ['scoped diff of a file that was only touched', true, (cwd: string) => service.scopedDiff!(cwd, { scope: 'uncommitted', relPath: 'b.txt', absPath: join(cwd, 'b.txt') })],
    ] as const)('%s leaves the index alone, so a git command the user runs at the same time cannot hit index.lock', async (_name, edit, read) => {
      vi.stubEnv('GIT_OPTIONAL_LOCKS', undefined);
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      writeFileSync(join(repo, 'b.txt'), 'same\n');
      commitAll('init');
      if (edit) writeFileSync(join(repo, 'a.txt'), 'hello\nworld\n');
      for (const name of ['a.txt', 'b.txt']) {
        utimesSync(join(repo, name), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
      }
      const index = readFileSync(join(repo, '.git', 'index'));

      await read(repo);

      expect(readFileSync(join(repo, '.git', 'index')).equals(index)).toBe(true);
    });

    it('counts the lines of a file edited, untouched and only touched the same way as git diff does', async () => {
      writeFileSync(join(repo, 'a.txt'), 'hello\n');
      writeFileSync(join(repo, 'b.txt'), 'same\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'hello\nworld\n');
      utimesSync(join(repo, 'b.txt'), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));

      const status = await service.status(repo);
      const diff = await service.diff(repo, 'a.txt', join(repo, 'a.txt'));

      expect(status.entries).toEqual({ 'a.txt': 'modified' });
      expect({ additions: status.additions, deletions: status.deletions }).toEqual({ additions: 1, deletions: 0 });
      expect(diff.diff).toBe(git(repo, 'diff', '--no-color', 'HEAD', '--', 'a.txt') + '\n');
    });

    it('counts a renamed and edited file once, the way git diff pairs renames', async () => {
      writeFileSync(join(repo, 'old.txt'), Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join(''));
      commitAll('init');
      git(repo, 'mv', 'old.txt', 'new.txt');
      writeFileSync(join(repo, 'new.txt'), `${readFileSync(join(repo, 'new.txt'), 'utf8')}line 20\n`);

      const status = await service.status(repo);

      expect({ additions: status.additions, deletions: status.deletions }).toEqual({ additions: 1, deletions: 0 });
    });
  });

  describe('read-only changes review queries', () => {
    it('splits staged and unstaged file states and line stats', async () => {
      writeFileSync(join(repo, 'both.txt'), 'one\ntwo\nthree\n');
      writeFileSync(join(repo, 'staged.txt'), 'keep\n');
      writeFileSync(join(repo, 'old name.txt'), 'a\nb\nc\nd\ne\n');
      commitAll('init');

      writeFileSync(join(repo, 'both.txt'), 'one\nTWO\nthree\n');
      writeFileSync(join(repo, 'staged.txt'), 'keep\nadded\n');
      git(repo, 'mv', 'old name.txt', 'new name.txt');
      git(repo, 'add', 'both.txt', 'staged.txt');
      writeFileSync(join(repo, 'both.txt'), 'one\nTWO\nthree\nfour\n');
      writeFileSync(join(repo, 'untracked.txt'), 'u1\nu2\n');

      const result = await service.status(repo, {
        includePullRequest: false,
        includeUntracked: true,
        includeFileDetails: true,
      });

      expect(result.entries).toEqual({
        'both.txt': 'modified',
        'new name.txt': 'renamed',
        'staged.txt': 'modified',
        'untracked.txt': 'untracked',
      });
      const byPath = new Map(result.files!.map((file) => [file.path, file]));
      expect(byPath.get('both.txt')).toEqual({
        path: 'both.txt',
        index_status: 'modified',
        worktree_status: 'modified',
        staged_stats: { additions: 1, deletions: 1 },
        unstaged_stats: { additions: 1, deletions: 0 },
        uncommitted_stats: { additions: 2, deletions: 1 },
      });
      expect(byPath.get('new name.txt')).toMatchObject({
        index_status: 'renamed',
        worktree_status: 'unchanged',
        renamed_from: 'old name.txt',
      });
      expect(byPath.get('staged.txt')).toMatchObject({
        index_status: 'modified',
        worktree_status: 'unchanged',
        staged_stats: { additions: 1, deletions: 0 },
      });
      expect(byPath.get('untracked.txt')).toEqual({
        path: 'untracked.txt',
        index_status: 'unchanged',
        worktree_status: 'untracked',
        unstaged_stats: { additions: 2, deletions: 0 },
      });
    });

    it('reports net uncommitted stats against HEAD separately from staged and unstaged stats', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'one\nTWO\n');
      git(repo, 'add', 'a.txt');
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');

      const result = await service.status(repo, { includePullRequest: false, includeFileDetails: true });
      expect(result.files?.[0]).toMatchObject({
        path: 'a.txt',
        staged_stats: { additions: 1, deletions: 1 },
        unstaged_stats: { additions: 1, deletions: 1 },
      });
      expect(result.files?.[0]?.uncommitted_stats).toBeUndefined();
      expect(result.additions).toBe(0);
      expect(result.deletions).toBe(0);

      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
      const edited = await service.status(repo, { includePullRequest: false, includeFileDetails: true });
      expect(edited.files?.[0]?.uncommitted_stats).toEqual({ additions: 1, deletions: 0 });
    });

    describe('staging combinations of one file', () => {
      const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);

      function edited(changes: Record<number, string>): string {
        return TEN.map((line, i) => `${changes[i + 1] ?? line}\n`).join('');
      }

      function changedLines(patch: string): string[] {
        return patch.split('\n').filter((line) => /^[+-](?![+-]{2} )/.test(line));
      }

      async function readStaging(path: string): Promise<{
        file: GitFileChange | undefined;
        uncommitted: string[];
        staged: string[];
        unstaged: string[];
      }> {
        const status = await service.status(repo, { includePullRequest: false, includeFileDetails: true, includeUntracked: true });
        const files = status.files!.filter((file) => file.path === path);
        expect(files).toHaveLength(1);
        const diffOf = async (scope: GitChangeScope): Promise<string[]> =>
          changedLines((await service.scopedDiff!(repo, {
            scope,
            relPath: path,
            absPath: join(repo, path),
            contextLines: 0,
            originalPath: files[0]!.renamed_from,
          })).diff);
        return { file: files[0], uncommitted: await diffOf('uncommitted'), staged: await diffOf('staged'), unstaged: await diffOf('unstaged') };
      }

      beforeEach(() => {
        writeFileSync(join(repo, 'a.txt'), edited({}));
        commitAll('init');
      });

      it('keeps a fully staged hunk out of the unstaged diff', async () => {
        writeFileSync(join(repo, 'a.txt'), edited({ 1: 'staged' }));
        git(repo, 'add', 'a.txt');
        const state = await readStaging('a.txt');
        expect(state.file).toMatchObject({ index_status: 'modified', worktree_status: 'unchanged' });
        expect(state).toMatchObject({ uncommitted: ['-line 1', '+staged'], staged: ['-line 1', '+staged'], unstaged: [] });
      });

      it('keeps a fully unstaged hunk out of the staged diff', async () => {
        writeFileSync(join(repo, 'a.txt'), edited({ 1: 'unstaged' }));
        const state = await readStaging('a.txt');
        expect(state.file).toMatchObject({ index_status: 'unchanged', worktree_status: 'modified' });
        expect(state).toMatchObject({ uncommitted: ['-line 1', '+unstaged'], staged: [], unstaged: ['-line 1', '+unstaged'] });
      });

      it('splits a hunk that mixes staged and unstaged lines', async () => {
        writeFileSync(join(repo, 'a.txt'), edited({ 4: 'staged' }));
        git(repo, 'add', 'a.txt');
        writeFileSync(join(repo, 'a.txt'), edited({ 4: 'staged', 6: 'unstaged' }));
        const state = await readStaging('a.txt');
        expect(state.file).toMatchObject({ index_status: 'modified', worktree_status: 'modified' });
        expect(state).toMatchObject({
          uncommitted: ['-line 4', '+staged', '-line 6', '+unstaged'],
          staged: ['-line 4', '+staged'],
          unstaged: ['-line 6', '+unstaged'],
        });
      });

      it('reports a staged line edited again in the worktree on both sides', async () => {
        writeFileSync(join(repo, 'a.txt'), edited({ 4: 'staged' }));
        git(repo, 'add', 'a.txt');
        writeFileSync(join(repo, 'a.txt'), edited({ 4: 'edited again' }));
        expect(await readStaging('a.txt')).toMatchObject({
          uncommitted: ['-line 4', '+edited again'],
          staged: ['-line 4', '+staged'],
          unstaged: ['-staged', '+edited again'],
        });
      });

      it('splits a partially staged new file', async () => {
        writeFileSync(join(repo, 'new.txt'), 'staged\n');
        git(repo, 'add', 'new.txt');
        writeFileSync(join(repo, 'new.txt'), 'staged\nunstaged\n');
        const state = await readStaging('new.txt');
        expect(state.file).toMatchObject({ index_status: 'added', worktree_status: 'modified' });
        expect(state).toMatchObject({ uncommitted: ['+staged', '+unstaged'], staged: ['+staged'], unstaged: ['+unstaged'] });
      });

      it('reports a staged deletion recreated in the worktree as one file compared with HEAD', async () => {
        git(repo, 'rm', '-q', 'a.txt');
        writeFileSync(join(repo, 'a.txt'), edited({ 4: 'recreated' }));
        const state = await readStaging('a.txt');
        expect(state.file).toEqual({
          path: 'a.txt',
          index_status: 'deleted',
          worktree_status: 'untracked',
          staged_stats: { additions: 0, deletions: 10 },
          unstaged_stats: { additions: 10, deletions: 0 },
          uncommitted_stats: { additions: 1, deletions: 1 },
        });
        expect(state.uncommitted).toEqual(['-line 4', '+recreated']);
        expect(state.staged).toHaveLength(10);
        expect(state.staged.every((line) => line.startsWith('-'))).toBe(true);
        expect(state.unstaged).toHaveLength(10);
        expect(state.unstaged.every((line) => line.startsWith('+'))).toBe(true);
      });

      it('keeps a staged rename apart from its unstaged content edits', async () => {
        git(repo, 'mv', 'a.txt', 'b.txt');
        writeFileSync(join(repo, 'b.txt'), edited({ 4: 'unstaged' }));
        const state = await readStaging('b.txt');
        expect(state.file).toMatchObject({ index_status: 'renamed', worktree_status: 'modified', renamed_from: 'a.txt' });
        expect(state).toMatchObject({ uncommitted: ['-line 4', '+unstaged'], staged: [], unstaged: ['-line 4', '+unstaged'] });
      });
    });

    it('scopes detailed file stats to the selected cwd', async () => {
      mkdirSync(join(repo, 'sub'), { recursive: true });
      writeFileSync(join(repo, 'sub/a.txt'), 'one\n');
      writeFileSync(join(repo, 'top.txt'), 'one\n');
      commitAll('init');
      writeFileSync(join(repo, 'sub/a.txt'), 'one\ntwo\n');
      writeFileSync(join(repo, 'top.txt'), 'one\ntwo\n');

      const result = await service.status(join(repo, 'sub'), {
        scopeToCwd: true,
        includePullRequest: false,
        includeFileDetails: true,
      });

      expect(result.files).toEqual([
        {
          path: 'a.txt',
          index_status: 'unchanged',
          worktree_status: 'modified',
          unstaged_stats: { additions: 1, deletions: 0 },
          uncommitted_stats: { additions: 1, deletions: 0 },
        },
      ]);
    });

    it.each([
      { kind: 'merge' as const, expectedOperation: { kind: 'merge' } },
      { kind: 'rebase' as const, expectedOperation: { kind: 'rebase', step: expect.any(Number), total: expect.any(Number) } },
    ])('reports an in-progress $kind and conflicted files', async ({ kind, expectedOperation }) => {
      writeFileSync(join(repo, 'a.txt'), 'base\n');
      commitAll('init');
      const baseBranch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
      git(repo, 'checkout', '-q', '-b', 'feature');
      writeFileSync(join(repo, 'a.txt'), 'feature\n');
      commitAll('feature edit');
      git(repo, 'checkout', '-q', baseBranch);
      writeFileSync(join(repo, 'a.txt'), 'main\n');
      commitAll('main edit');

      if (kind === 'merge') {
        try {
          git(repo, 'merge', '--no-ff', 'feature');
        } catch {
        }
      } else {
        git(repo, 'checkout', '-q', 'feature');
        try {
          git(repo, 'rebase', baseBranch);
        } catch {
        }
      }

      const result = await service.status(repo, {
        includePullRequest: false,
        includeFileDetails: true,
        includeRepoOperation: true,
      });

      expect(result.operation).toMatchObject(expectedOperation);
      expect(result.files?.find((file) => file.path === 'a.txt')).toMatchObject({
        index_status: 'conflicted',
        worktree_status: 'conflicted',
      });
      expect(result.entries['a.txt']).toBe('conflicted');
    });

    it('lists recent commits with local markers and repository refs', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      commitAll('init');
      const branch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
      git(repo, 'remote', 'add', 'origin', join(repo, 'nowhere.git'));
      git(repo, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
      git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${branch}`);
      git(repo, 'branch', `--set-upstream-to=origin/${branch}`);
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n');
      execFileSync('git', ['commit', '-qam', 'feat: subject', '-m', 'Body line 1\nBody line 2'], { cwd: repo });

      const result = await service.status(repo, {
        includePullRequest: false,
        commitLimit: 10,
        includeRefs: true,
      });

      expect(result.commits).toHaveLength(2);
      expect(result.commits![0]).toMatchObject({
        author: 'Test',
        email: 'test@example.com',
        subject: 'feat: subject',
        body: 'Body line 1\nBody line 2',
        local: true,
      });
      expect(result.commits![1]).toMatchObject({ subject: 'init', local: false });
      expect(result.default_branch).toBe(`origin/${branch}`);
      expect(result.refs?.map((ref) => ref.name).toSorted()).toEqual([branch, `origin/${branch}`].toSorted());
      expect(result.refs?.find((ref) => ref.name === branch)).toMatchObject({ kind: 'local', is_head: true, upstream: `origin/${branch}` });
    });

    it('returns the files and metadata of a normal, root and merge commit', async () => {
      writeFileSync(join(repo, 'root.txt'), 'root\n');
      commitAll('root commit');
      const rootSha = git(repo, 'rev-parse', 'HEAD');
      const baseBranch = git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');

      git(repo, 'checkout', '-q', '-b', 'feature');
      writeFileSync(join(repo, 'feat.txt'), 'feat\n');
      commitAll('feat commit');
      const featSha = git(repo, 'rev-parse', 'HEAD');

      git(repo, 'checkout', '-q', baseBranch);
      writeFileSync(join(repo, 'main.txt'), 'main\n');
      commitAll('main commit');
      git(repo, 'merge', '-q', '--no-ff', 'feature', '-m', 'merge feature');
      const mergeSha = git(repo, 'rev-parse', 'HEAD');

      const root = await service.revisionChanges!(repo, { scope: 'commit', ref: rootSha });
      expect(root.files).toMatchObject([{ path: 'root.txt', index_status: 'added', staged_stats: { additions: 1, deletions: 0 } }]);
      expect(root.commit?.parents).toEqual([]);

      const feat = await service.revisionChanges!(repo, { scope: 'commit', ref: featSha });
      expect(feat.files).toMatchObject([{ path: 'feat.txt', index_status: 'added' }]);
      expect(feat.commit?.parents).toEqual([rootSha]);

      const merge = await service.revisionChanges!(repo, { scope: 'commit', ref: mergeSha });
      expect(merge.files.map((file) => file.path)).toEqual(['feat.txt']);
    });

    it('diffs the current branch against the merge-base of a base ref, including uncommitted and untracked work', async () => {
      writeFileSync(join(repo, 'shared.txt'), 'one\ntwo\n');
      commitAll('init');
      git(repo, 'branch', 'base-branch');
      git(repo, 'checkout', '-q', '-b', 'feature');
      writeFileSync(join(repo, 'shared.txt'), 'one\nTWO\n');
      commitAll('feature change');
      writeFileSync(join(repo, 'shared.txt'), 'one\nTWO\nthree\n');
      writeFileSync(join(repo, 'fresh.txt'), 'new\n');

      const result = await service.revisionChanges!(repo, { scope: 'branch', base: 'base-branch' });
      expect(result.merge_base).toBe(git(repo, 'rev-parse', 'base-branch'));
      expect(result.files).toEqual([
        {
          path: 'shared.txt',
          index_status: 'modified',
          worktree_status: 'unchanged',
          staged_stats: { additions: 2, deletions: 1 },
        },
        { path: 'fresh.txt', index_status: 'unchanged', worktree_status: 'untracked', unstaged_stats: { additions: 1, deletions: 0 } },
      ]);
      expect(result.additions).toBe(3);
      expect(result.deletions).toBe(1);

      const diff = await service.scopedDiff!(repo, {
        scope: 'branch',
        base: 'base-branch',
        relPath: 'shared.txt',
        absPath: join(repo, 'shared.txt'),
      });
      expect(diff.diff).toContain('-two');
      expect(diff.diff).toContain('+TWO');
      expect(diff.diff).toContain('+three');
    });

    it('returns scoped diffs for unstaged, staged, uncommitted and commit scopes', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\ntwo\nthree\n');
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), 'one\nTWO\nthree\n');
      git(repo, 'add', 'a.txt');
      writeFileSync(join(repo, 'a.txt'), 'one\nTWO\nthree\nfour\n');
      writeFileSync(join(repo, 'new.txt'), 'hello\n');

      const abs = join(repo, 'a.txt');
      const staged = await service.scopedDiff!(repo, { scope: 'staged', relPath: 'a.txt', absPath: abs });
      expect(staged.diff).toContain('+TWO');
      expect(staged.diff).not.toContain('+four');

      const unstaged = await service.scopedDiff!(repo, { scope: 'unstaged', relPath: 'a.txt', absPath: abs });
      expect(unstaged.diff).toContain('+four');
      expect(unstaged.diff).not.toContain('-two');

      const uncommitted = await service.scopedDiff!(repo, { scope: 'uncommitted', relPath: 'a.txt', absPath: abs });
      expect(uncommitted.diff).toContain('-two');
      expect(uncommitted.diff).toContain('+TWO');
      expect(uncommitted.diff).toContain('+four');

      const untracked = await service.scopedDiff!(repo, { scope: 'unstaged', relPath: 'new.txt', absPath: join(repo, 'new.txt') });
      expect(untracked.diff).toContain('+hello');

      commitAll('second');
      const sha = git(repo, 'rev-parse', 'HEAD');
      const committed = await service.scopedDiff!(repo, { scope: 'commit', ref: sha, relPath: 'a.txt', absPath: abs });
      expect(committed.diff).toContain('+TWO');
      expect(committed.diff).toContain('+four');

      const rootSha = git(repo, 'rev-list', '--max-parents=0', 'HEAD');
      const rootDiff = await service.scopedDiff!(repo, { scope: 'commit', ref: rootSha, relPath: 'a.txt', absPath: abs });
      expect(rootDiff.diff).toContain('+one');
    });

    it('marks binary diffs and honours custom context line counts', async () => {
      writeFileSync(join(repo, 'a.txt'), Array.from({ length: 20 }, (_, i) => `line ${i}\n`).join(''));
      writeFileSync(join(repo, 'img.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      commitAll('init');
      writeFileSync(join(repo, 'a.txt'), Array.from({ length: 20 }, (_, i) => (i === 10 ? 'edited\n' : `line ${i}\n`)).join(''));
      writeFileSync(join(repo, 'img.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]));

      const zeroCtx = await service.scopedDiff!(repo, {
        scope: 'unstaged',
        relPath: 'a.txt',
        absPath: join(repo, 'a.txt'),
        contextLines: 0,
      });
      expect(zeroCtx.diff).toContain('@@ -11 +11 @@');
      expect(zeroCtx.diff).not.toContain('\n line 9\n');

      const bin = await service.scopedDiff!(repo, { scope: 'unstaged', relPath: 'img.bin', absPath: join(repo, 'img.bin') });
      expect(bin.binary).toBe(true);
    });

    it('expands untracked directories into individual files in detailed status and scoped diff', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      commitAll('init');
      mkdirSync(join(repo, 'fresh/deep'), { recursive: true });
      writeFileSync(join(repo, 'fresh/deep/new.txt'), 'hello\nworld\n');

      const status = await service.status(repo, { includePullRequest: false, includeFileDetails: true, includeUntracked: true });
      expect(status.files).toEqual([
        {
          path: 'fresh/deep/new.txt',
          index_status: 'unchanged',
          worktree_status: 'untracked',
          unstaged_stats: { additions: 2, deletions: 0 },
        },
      ]);

      const diff = await service.scopedDiff!(repo, {
        scope: 'uncommitted',
        relPath: 'fresh/deep/new.txt',
        absPath: join(repo, 'fresh/deep/new.txt'),
      });
      expect(diff.diff).toContain('+hello');
      expect(diff.diff).toContain('+world');
    });

    it('ignores touched-only files in branch changes while keeping mode changes and pure renames', async () => {
      writeFileSync(join(repo, 'touched.txt'), 'same\n');
      writeFileSync(join(repo, 'ren.txt'), 'a\nb\nc\nd\ne\n');
      commitAll('init');
      git(repo, 'branch', 'base-ref');
      git(repo, 'mv', 'ren.txt', 'renamed.txt');
      utimesSync(join(repo, 'touched.txt'), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));

      const result = await service.revisionChanges!(repo, { scope: 'branch', base: 'base-ref' });
      expect(result.files).toEqual([
        {
          path: 'renamed.txt',
          index_status: 'renamed',
          worktree_status: 'unchanged',
          renamed_from: 'ren.txt',
          staged_stats: { additions: 0, deletions: 0 },
        },
      ]);
    });

    it('normalizes untracked paths in branch changes when run from a subdirectory', async () => {
      mkdirSync(join(repo, 'sub'), { recursive: true });
      writeFileSync(join(repo, 'sub/tracked.txt'), 'one\n');
      commitAll('init');
      git(repo, 'branch', 'base-ref');
      writeFileSync(join(repo, 'sub/tracked.txt'), 'one\ntwo\n');
      mkdirSync(join(repo, 'sub/nested'), { recursive: true });
      writeFileSync(join(repo, 'sub/nested/new.txt'), 'new\n');

      const fromSubdir = await service.revisionChanges!(join(repo, 'sub'), { scope: 'branch', base: 'base-ref' });
      expect(fromSubdir.files.map((file) => file.path)).toEqual(['sub/tracked.txt', 'sub/nested/new.txt']);

      const scoped = await service.revisionChanges!(join(repo, 'sub'), { scope: 'branch', base: 'base-ref', scopeToCwd: true });
      expect(scoped.files.map((file) => file.path)).toEqual(['tracked.txt', 'nested/new.txt']);
      for (const result of [fromSubdir, scoped]) {
        expect(result.files[1]!.unstaged_stats).toEqual({ additions: 1, deletions: 0 });
        expect(result.additions).toBe(2);
      }
    });

    it('leaves the stats of an untracked file it cannot count empty in branch scope and still counts the others', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      commitAll('init');
      git(repo, 'branch', 'base-ref');
      writeFileSync(join(repo, 'huge.txt'), 'x\n'.repeat(600_000));
      writeFileSync(join(repo, 'small.txt'), 'one\ntwo\n');

      const result = await service.revisionChanges!(repo, { scope: 'branch', base: 'base-ref' });
      expect(result.files).toEqual([
        { path: 'huge.txt', index_status: 'unchanged', worktree_status: 'untracked' },
        { path: 'small.txt', index_status: 'unchanged', worktree_status: 'untracked', unstaged_stats: { additions: 2, deletions: 0 } },
      ]);
      expect(result).toMatchObject({ additions: 2, deletions: 0 });
    });

    it('keeps rename detection in scoped diffs by including the source path', async () => {
      writeFileSync(join(repo, 'old.txt'), 'a\nb\nc\nd\ne\n');
      commitAll('init');
      git(repo, 'mv', 'old.txt', 'new.txt');

      const staged = await service.scopedDiff!(repo, {
        scope: 'staged',
        relPath: 'new.txt',
        absPath: join(repo, 'new.txt'),
      });
      expect(staged.diff).toContain('rename from old.txt');
      expect(staged.diff).toContain('rename to new.txt');
      expect(staged.diff).not.toContain('new file mode');

      commitAll('rename commit');
      const sha = git(repo, 'rev-parse', 'HEAD');
      const committed = await service.scopedDiff!(repo, {
        scope: 'commit',
        ref: sha,
        relPath: 'new.txt',
        absPath: join(repo, 'new.txt'),
        originalPath: 'old.txt',
      });
      expect(committed.diff).toContain('rename from old.txt');
      expect(committed.diff).not.toContain('new file mode');
    });

    it('diffs a recreated untracked file against its merge-base contents in branch scope', async () => {
      writeFileSync(join(repo, 'gone.txt'), 'old content\nline2\n');
      commitAll('init');
      git(repo, 'branch', 'base-ref');
      git(repo, 'rm', '-q', 'gone.txt');
      commitAll('delete gone.txt');
      writeFileSync(join(repo, 'gone.txt'), 'recreated\n');

      const revision = await service.revisionChanges!(repo, { scope: 'branch', base: 'base-ref' });
      expect(revision.files).toMatchObject([
        { path: 'gone.txt', index_status: 'modified', staged_stats: { additions: 1, deletions: 2 } },
      ]);
      expect(revision).toMatchObject({ additions: 1, deletions: 2 });

      const diff = await service.scopedDiff!(repo, {
        scope: 'branch',
        base: 'base-ref',
        relPath: 'gone.txt',
        absPath: join(repo, 'gone.txt'),
      });
      expect(diff.diff).toContain(`diff --git a/gone.txt b/gone.txt`);
      expect(diff.diff).toContain('-old content');
      expect(diff.diff).toContain('+recreated');
    });

    it('reads staged stats and diffs before the first commit in a sha256 repository', async () => {
      const sha256Repo = mkdtempSync(join(tmpdir(), 'git-service-sha256-'));
      try {
        const probe = execFileSync('git', ['init', '-q', '--object-format=sha256', sha256Repo], { stdio: 'pipe' });
        expect(probe).toBeDefined();
        git(sha256Repo, 'config', 'user.email', 'test@example.com');
        git(sha256Repo, 'config', 'user.name', 'Test');
        git(sha256Repo, 'config', 'commit.gpgsign', 'false');
        writeFileSync(join(sha256Repo, 'a.txt'), 'first\n');

        const status = await service.status(sha256Repo, { includePullRequest: false, includeFileDetails: true });
        expect(status.files?.[0]).toMatchObject({ path: 'a.txt', worktree_status: 'untracked' });

        git(sha256Repo, 'add', 'a.txt');
        const stagedStatus = await service.status(sha256Repo, { includePullRequest: false, includeFileDetails: true });
        expect(stagedStatus.stats_error).toBeUndefined();
        expect(stagedStatus.files?.[0]).toMatchObject({
          path: 'a.txt',
          index_status: 'added',
          staged_stats: { additions: 1, deletions: 0 },
        });

        const diff = await service.scopedDiff!(sha256Repo, {
          scope: 'staged',
          relPath: 'a.txt',
          absPath: join(sha256Repo, 'a.txt'),
        });
        expect(diff.diff).toContain('+first');
      } finally {
        rmSync(sha256Repo, { recursive: true, force: true });
      }
    });

    it('treats a leading-dash ref as a revision name rather than a git option', async () => {
      writeFileSync(join(repo, 'a.txt'), 'one\n');
      commitAll('init');
      const marker = join(repo, 'injected.txt');

      await expect(
        service.revisionChanges!(repo, { scope: 'commit', ref: `--output=${marker}` }),
      ).rejects.toMatchObject({ code: ErrorCodes.FS_PATH_NOT_FOUND });
      expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
      await expect(
        service.scopedDiff!(repo, { scope: 'branch', base: '--no-such-flag', relPath: 'a.txt', absPath: join(repo, 'a.txt') }),
      ).rejects.toMatchObject({ code: ErrorCodes.FS_PATH_NOT_FOUND });
    });
  });

  describe('findWorkTree', () => {
    it('finds the repo root from a nested subdirectory', async () => {
      mkdirSync(join(repo, 'a', 'b'), { recursive: true });

      const result = await service.findWorkTree(join(repo, 'a', 'b'));

      expect(result).toEqual({
        root: normalize(repo),
        dotGitPath: normalize(join(repo, '.git')),
        controlDirPath: normalize(join(repo, '.git')),
      });
    });

    it('returns null when no ancestor holds a .git entry', async () => {
      const plain = mkdtempSync(join(tmpdir(), 'git-service-plain-'));
      try {
        await expect(service.findWorkTree(plain)).resolves.toBeNull();
      } finally {
        rmSync(plain, { recursive: true, force: true });
      }
    });

    it('resolves an absolute gitdir pointer in a .git file', async () => {
      const wt = mkdtempSync(join(tmpdir(), 'git-service-wt-'));
      try {
        const control = join(repo, '.git', 'worktrees', 'wt');
        writeFileSync(join(wt, '.git'), `gitdir: ${control}\n`);

        const result = await service.findWorkTree(wt);

        expect(result?.root).toBe(normalize(wt));
        expect(result?.dotGitPath).toBe(normalize(join(wt, '.git')));
        expect(result?.controlDirPath).toBe(normalize(control));
      } finally {
        rmSync(wt, { recursive: true, force: true });
      }
    });

    it('resolves a relative gitdir pointer against the marker parent', async () => {
      const wt = mkdtempSync(join(tmpdir(), 'git-service-wt-'));
      try {
        writeFileSync(join(wt, '.git'), 'gitdir: ../gitdir-target\n');

        const result = await service.findWorkTree(wt);

        expect(result?.controlDirPath).toBe(normalize(join(wt, '..', 'gitdir-target')));
      } finally {
        rmSync(wt, { recursive: true, force: true });
      }
    });

    it('parses a BOM-prefixed gitdir pointer', async () => {
      const wt = mkdtempSync(join(tmpdir(), 'git-service-wt-'));
      try {
        writeFileSync(join(wt, '.git'), '\uFEFFgitdir: ../target\n');

        const result = await service.findWorkTree(wt);

        expect(result?.controlDirPath).toBe(normalize(join(wt, '..', 'target')));
      } finally {
        rmSync(wt, { recursive: true, force: true });
      }
    });

    it('skips a .git file without a gitdir pointer and keeps walking up', async () => {
      const inner = join(repo, 'inner');
      mkdirSync(inner, { recursive: true });
      writeFileSync(join(inner, '.git'), 'not a pointer\n');

      const result = await service.findWorkTree(inner);

      expect(result?.root).toBe(normalize(repo));
    });

    it('returns null for a relative cwd', async () => {
      await expect(findGitWorkTree(new HostFileSystem(), 'some/relative/path')).resolves.toBeNull();
    });
  });
});

describe('findNearestGitMarker', () => {
  let base: string;
  const fs = new HostFileSystem();

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'git-marker-'));
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  function dir(...segments: string[]): string {
    const path = join(base, ...segments);
    mkdirSync(path, { recursive: true });
    return path;
  }

  it('returns undefined when no ancestor holds a .git entry', async () => {
    await expect(findNearestGitMarker(fs, dir('plain', 'nested'))).resolves.toBeUndefined();
  });

  it('reports a .git directory with HEAD from a nested directory', async () => {
    const repo = dir('repo');
    git(repo, 'init');

    await expect(findNearestGitMarker(fs, dir('repo', 'a', 'b'))).resolves.toEqual({
      kind: 'directory',
      root: normalize(repo),
      dotGitPath: normalize(join(repo, '.git')),
    });
  });

  it('reports a .git directory without HEAD as a directory marker', async () => {
    const repo = dir('repo');
    dir('repo', '.git');

    await expect(findNearestGitMarker(fs, repo)).resolves.toEqual({
      kind: 'directory',
      root: normalize(repo),
      dotGitPath: normalize(join(repo, '.git')),
    });
  });

  it.each([
    ['an absolute pointer', (target: string) => `gitdir: ${target}\n`],
    ['a relative pointer', () => 'gitdir: ../store/worktrees/wt\n'],
    ['a BOM-prefixed pointer', () => '\uFEFFgitdir: ../store/worktrees/wt\n'],
    ['a CRLF pointer', () => 'gitdir: ../store/worktrees/wt\r\n'],
  ])('resolves %s in a .git file', async (_label, content) => {
    const target = join(base, 'store', 'worktrees', 'wt');
    const wt = dir('wt');
    writeFileSync(join(wt, '.git'), content(target));

    await expect(findNearestGitMarker(fs, dir('wt', 'src'))).resolves.toEqual({
      kind: 'pointer',
      root: normalize(wt),
      dotGitPath: normalize(join(wt, '.git')),
      gitDir: normalize(target),
    });
  });

  it.each([
    ['without a gitdir line', 'not a pointer\n'],
    ['with an empty gitdir', 'gitdir:   \r\n'],
    ['that is empty', ''],
  ])('stops at a .git file %s and reports it invalid', async (_label, content) => {
    const outer = dir('outer');
    git(outer, 'init');
    const inner = dir('outer', 'inner');
    writeFileSync(join(inner, '.git'), content);

    await expect(findNearestGitMarker(fs, dir('outer', 'inner', 'src'))).resolves.toEqual({
      kind: 'invalid',
      root: normalize(inner),
      dotGitPath: normalize(join(inner, '.git')),
    });
  });

  it('stops at a dangling .git symlink and reports it invalid', async () => {
    const outer = dir('outer');
    git(outer, 'init');
    const inner = dir('outer', 'inner');
    symlinkSync(join(base, 'missing'), join(inner, '.git'));

    await expect(findNearestGitMarker(fs, inner)).resolves.toEqual({
      kind: 'invalid',
      root: normalize(inner),
      dotGitPath: normalize(join(inner, '.git')),
    });
  });

  it('prefers the nearest marker over an enclosing repository', async () => {
    const outer = dir('outer');
    git(outer, 'init');
    const nested = dir('outer', 'nested');
    writeFileSync(join(nested, '.git'), 'gitdir: ../.git/worktrees/nested\n');

    await expect(findNearestGitMarker(fs, dir('outer', 'nested', 'src'))).resolves.toMatchObject({
      kind: 'pointer',
      root: normalize(nested),
    });
  });
});

describe('locateCheckout', () => {
  const fs = new HostFileSystem();
  let lab: LayoutLab;

  beforeEach(() => {
    lab = createLayoutLab('locate-checkout-');
  });

  afterEach(() => {
    lab.dispose();
  });

  function locate(path: string): Promise<CheckoutLocation> {
    return locateCheckout(fs, toAbsoluteDir(path)!);
  }

  function real(path: string): string {
    return normalize(realpathSync(path));
  }

  function committedRepository(dir: string): string {
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'initial');
    return dir;
  }

  function grouped(
    checkoutRoot: string,
    mainDir: string,
    canonicalMainDir = real(mainDir),
  ): CheckoutLocation {
    return {
      kind: 'grouped',
      checkoutRoot: normalize(checkoutRoot) as AbsoluteDir,
      mainDir: normalize(mainDir) as AbsoluteDir,
      canonicalMainDir: canonicalMainDir as AbsoluteDir,
    };
  }

  it('leaves a directory outside any checkout on its own', async () => {
    await expect(locate(lab.dir('plain', 'nested'))).resolves.toEqual({ kind: 'own', reason: 'not-a-repo' });
  });

  it('groups a main checkout and its subdirectories under the literal checkout path', async () => {
    const main = mainCheckout(lab.dir('app'));

    await expect(locate(main)).resolves.toEqual(grouped(main, main));
    await expect(locate(lab.dir('app', 'src', 'lib'))).resolves.toEqual(grouped(main, main));
  });

  it.each([
    ['an absolute pointer', {}],
    ['a CRLF pointer', { lineEnding: '\r\n' as const }],
    ['a BOM-prefixed pointer', { bom: true }],
  ])('groups a linked worktree written with %s into its main checkout', async (_label, style) => {
    const main = mainCheckout(lab.dir('app'));
    const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'), style);

    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(main)));
    await expect(locate(lab.dir('app-fix', 'src'))).resolves.toEqual(grouped(worktree, real(main)));
  });

  it('keeps the literal main checkout path a relative worktree pointer leads to', async () => {
    const main = mainCheckout(lab.dir('app'));
    const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'), { relative: true });

    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, main));
  });

  it('groups a .bare container and its worktrees under the container', async () => {
    const container = lab.dir('layout');
    const bare = bareContainer(container);
    const worktree = linkedWorktree(bare, lab.dir('layout', 'feat'));

    await expect(locate(container)).resolves.toEqual(grouped(container, container));
    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(container)));
  });

  it('groups a worktree of an independent bare repository under the bare repository', async () => {
    const bare = bareRepository(lab.dir('repo.git'));
    const worktree = linkedWorktree(bare, lab.dir('repo-wt'));

    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(bare)));
  });

  it('treats a submodule as its own checkout and groups its worktrees under it', async () => {
    const superproject = mainCheckout(lab.dir('super'));
    const modules = submodule(superproject, 'sub');
    const checkout = `${superproject}/sub`;
    const worktree = linkedWorktree(modules, lab.dir('sub-wt'));

    await expect(locate(checkout)).resolves.toEqual(grouped(checkout, checkout));
    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(checkout)));
  });

  it('keeps grouping the worktrees of a bare repository after git sparse-checkout moved its settings to config.worktree', async () => {
    const source = committedRepository(lab.dir('source'));
    const bare = join(lab.base, 'app.git');
    git(lab.base, 'clone', '-q', '--bare', source, bare);
    const [worktree, sparse] = ['one', 'two'].map((name) => {
      git(bare, 'worktree', 'add', '-q', '-b', name, join(lab.base, name));
      return join(lab.base, name);
    }) as [string, string];

    git(sparse, 'sparse-checkout', 'init', '--cone');

    expect(readFileSync(join(bare, 'config.worktree'), 'utf8')).toContain('bare = true');
    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(bare)));
    await expect(locate(sparse)).resolves.toEqual(grouped(sparse, real(bare)));
  });

  it('keeps grouping the worktrees of a submodule after git sparse-checkout moved its settings to config.worktree', async () => {
    const source = committedRepository(lab.dir('source'));
    const superproject = committedRepository(lab.dir('super'));
    git(superproject, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'sub');
    const checkout = join(superproject, 'sub');
    const worktree = join(lab.base, 'sub-fix');
    git(checkout, 'worktree', 'add', '-q', '-b', 'fix', worktree);

    git(worktree, 'sparse-checkout', 'init', '--cone');

    expect(readFileSync(join(superproject, '.git', 'modules', 'sub', 'config.worktree'), 'utf8')).toContain('worktree = ../../../sub');
    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(checkout)));
  });

  it('leaves the worktrees of a submodule on their own when git quotes the path of the submodule in its config', async () => {
    const source = committedRepository(lab.dir('source'));
    const superproject = committedRepository(lab.dir('super'));
    git(superproject, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'a # b');
    const checkout = join(superproject, 'a # b');
    const worktree = join(lab.base, 'sub-fix');
    git(checkout, 'worktree', 'add', '-q', '-b', 'fix', worktree);

    expect(readFileSync(join(superproject, '.git', 'modules', 'a # b', 'config'), 'utf8')).toContain('worktree = "../../../a # b"');
    await expect(locate(worktree)).resolves.toMatchObject({ kind: 'rejected', reason: 'core-worktree-mismatch' });
  });

  it('lets the core.worktree of config.worktree override a stale one in the shared config, as git does', async () => {
    const superproject = mainCheckout(lab.dir('super'));
    const modules = submodule(superproject, 'sub');
    const checkout = `${superproject}/sub`;
    const worktree = linkedWorktree(modules, lab.dir('sub-wt'));
    writeFileSync(join(modules, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ../../../stale\n');
    writeFileSync(join(modules, 'config.worktree'), '[core]\n\tworktree = ../../../sub\n');

    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(checkout)));
  });

  it('groups a separate-git-dir checkout under itself and leaves its worktrees on their own', async () => {
    const checkout = lab.dir('sep');
    const gitDir = separateGitDirCheckout(checkout, lab.dir('gitdirs', 'sep.git'));
    const worktree = linkedWorktree(gitDir, lab.dir('sep-fix'));

    await expect(locate(checkout)).resolves.toEqual(grouped(checkout, checkout));
    await expect(locate(worktree)).resolves.toEqual({
      kind: 'own',
      reason: 'main-unknown',
      checkoutRoot: normalize(worktree),
    });
  });

  it('follows the checkout reached through a symlinked path', async () => {
    const main = mainCheckout(lab.dir('app'));
    const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'));
    const mainLink = `${lab.base}/app-link`;
    const worktreeLink = `${lab.base}/app-fix-link`;
    symlinkSync(main, mainLink, 'dir');
    symlinkSync(worktree, worktreeLink, 'dir');

    await expect(locate(mainLink)).resolves.toEqual(grouped(mainLink, mainLink, real(main)));
    await expect(locate(worktreeLink)).resolves.toEqual(grouped(worktreeLink, real(main)));
  });

  it('groups worktrees whose paths hold spaces and non-ASCII names', async () => {
    const main = mainCheckout(lab.dir('中文 目录', '项目'));
    const worktree = linkedWorktree(`${main}/.git`, lab.dir('中文 目录', '项目-修复'));

    await expect(locate(worktree)).resolves.toEqual(grouped(worktree, real(main)));
  });

  describe('forged pointers', () => {
    function trustedRepository(): string {
      const trusted = mainCheckout(lab.dir('trusted'));
      linkedWorktree(`${trusted}/.git`, lab.dir('trusted-fix'));
      submodule(trusted, 'sub');
      return trusted;
    }

    it.each([
      ['beside the trusted repository', ''],
      ['inside an ignored directory of the trusted repository', 'trusted/ignored/'],
    ])('rejects a borrowed worktree pointer %s', async (_label, prefix) => {
      const trusted = trustedRepository();
      const evil = forgedPointer(lab.dir(`${prefix}evil`), `${trusted}/.git/worktrees/trusted-fix`);

      await expect(locate(evil)).resolves.toEqual({
        kind: 'rejected',
        reason: 'backpointer-mismatch',
        checkoutRoot: normalize(evil),
      });
    });

    it.each([
      ['beside the trusted repository', ''],
      ['inside an ignored directory of the trusted repository', 'trusted/ignored/'],
    ])('keeps a borrowed submodule pointer %s on its own checkout', async (_label, prefix) => {
      const trusted = trustedRepository();
      const evil = forgedPointer(lab.dir(`${prefix}evil`), `${trusted}/.git/modules/sub`);

      await expect(locate(evil)).resolves.toEqual(grouped(evil, evil));
    });

    it.each([
      ['beside the trusted repository', ''],
      ['inside an ignored directory of the trusted repository', 'trusted/ignored/'],
    ])('rejects a forged core.worktree %s', async (_label, prefix) => {
      const trusted = trustedRepository();
      const worktree = forgedCoreWorktree(lab.dir(`${prefix}attacker`), trusted);

      await expect(locate(worktree)).resolves.toEqual({
        kind: 'rejected',
        reason: 'core-worktree-mismatch',
        checkoutRoot: normalize(worktree),
      });
    });

    it('rejects a forged core.worktree that only config.worktree declares', async () => {
      const trusted = trustedRepository();
      const attacker = lab.dir('attacker');
      const worktree = forgedCoreWorktree(attacker, trusted);
      renameSync(join(attacker, 'fake.git', 'config'), join(attacker, 'fake.git', 'config.worktree'));

      await expect(locate(worktree)).resolves.toEqual({
        kind: 'rejected',
        reason: 'core-worktree-mismatch',
        checkoutRoot: normalize(worktree),
      });
    });

    it('rejects worktree metadata whose registered path is not a .git entry', async () => {
      const main = mainCheckout(lab.dir('app'));
      const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'));
      writeFileSync(`${main}/.git/worktrees/app-fix/gitdir`, `${real(worktree)}/elsewhere\n`);

      await expect(locate(worktree)).resolves.toEqual({
        kind: 'rejected',
        reason: 'registered-path-not-dotgit',
        checkoutRoot: normalize(worktree),
      });
    });
  });

  describe('unreadable .git entries', () => {
    it('stops at an unparseable .git file instead of grouping into the enclosing repository', async () => {
      mainCheckout(lab.dir('outer'));
      const inner = lab.dir('outer', 'inner');
      writeFileSync(`${inner}/.git`, 'not a pointer\n');

      await expect(locate(lab.dir('outer', 'inner', 'src'))).resolves.toEqual({
        kind: 'own',
        reason: 'unreadable-dotgit',
        checkoutRoot: normalize(inner),
      });
    });

    it('stops at a .git directory without HEAD, which git does not recognize, instead of grouping under it', async () => {
      mainCheckout(lab.dir('outer'));
      const inner = lab.dir('outer', 'inner');
      mkdirSync(`${inner}/.git`);
      const own = { kind: 'own', reason: 'unreadable-dotgit', checkoutRoot: normalize(inner) };

      await expect(locate(inner)).resolves.toEqual(own);
      await expect(locate(lab.dir('outer', 'inner', 'src'))).resolves.toEqual(own);
    });

    it('keeps a .git directory whose HEAD is a dangling symlink as a checkout', async () => {
      const main = lab.dir('app');
      mkdirSync(`${main}/.git`);
      symlinkSync('refs/heads/main', `${main}/.git/HEAD`);

      await expect(locate(lab.dir('app', 'src'))).resolves.toEqual(grouped(main, main));
    });

    it('reports a pointer to a git directory without HEAD', async () => {
      const checkout = lab.dir('sep');
      const gitDir = separateGitDirCheckout(checkout, lab.dir('gitdirs', 'sep.git'));
      rmSync(`${gitDir}/HEAD`);

      await expect(locate(lab.dir('sep', 'src'))).resolves.toEqual({
        kind: 'own',
        reason: 'invalid-gitdir',
        checkoutRoot: normalize(checkout),
      });
    });

    it('rejects a .git pointer that is a symlink', async () => {
      const main = mainCheckout(lab.dir('app'));
      const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'));
      const link = lab.dir('linked-pointer');
      symlinkSync(`${worktree}/.git`, `${link}/.git`);

      await expect(locate(link)).resolves.toEqual({
        kind: 'own',
        reason: 'unreadable-dotgit',
        checkoutRoot: normalize(link),
      });
    });

    it('reports a pointer to a missing git directory', async () => {
      const worktree = lab.dir('app-fix');
      writeFileSync(`${worktree}/.git`, `gitdir: ${lab.base}/missing/.git/worktrees/app-fix\n`);

      await expect(locate(worktree)).resolves.toEqual({
        kind: 'own',
        reason: 'invalid-gitdir',
        checkoutRoot: normalize(worktree),
      });
    });

    it('reports worktree metadata without its commondir file', async () => {
      const main = mainCheckout(lab.dir('app'));
      const worktree = linkedWorktree(`${main}/.git`, lab.dir('app-fix'));
      rmSync(`${main}/.git/worktrees/app-fix/commondir`);

      await expect(locate(worktree)).resolves.toEqual({
        kind: 'own',
        reason: 'incomplete-worktree-metadata',
        checkoutRoot: normalize(worktree),
      });
    });
  });

  it('reads only the disk and ignores GIT_* variables of the process', async () => {
    const other = mainCheckout(lab.dir('other'));
    const plain = lab.dir('plain');
    vi.stubEnv('GIT_DIR', `${other}/.git`);
    vi.stubEnv('GIT_WORK_TREE', other);

    await expect(locate(plain)).resolves.toEqual({ kind: 'own', reason: 'not-a-repo' });
  });

  it('flags unreadable and rejected results as degraded and narrows them to a checkout root', () => {
    const checkoutRoot = '/repo' as AbsoluteDir;
    const results: readonly CheckoutLocation[] = [
      { kind: 'own', reason: 'not-a-repo' },
      { kind: 'own', reason: 'main-unknown', checkoutRoot },
      { kind: 'own', reason: 'unreadable-dotgit', checkoutRoot },
      { kind: 'own', reason: 'invalid-gitdir', checkoutRoot },
      { kind: 'own', reason: 'incomplete-worktree-metadata', checkoutRoot },
      { kind: 'rejected', reason: 'backpointer-mismatch', checkoutRoot },
      { kind: 'grouped', checkoutRoot, mainDir: checkoutRoot, canonicalMainDir: checkoutRoot },
    ];

    expect(results.map(isDegradedLocation)).toEqual([false, false, true, true, true, true, false]);
    const degraded = results.find(isDegradedLocation);
    expectTypeOf(degraded?.checkoutRoot).toEqualTypeOf<AbsoluteDir | undefined>();
  });
});

describe('GitService pullRequestDetails and mergeRequestDetails', () => {
  let cwd: string;
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let service: IGitService;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'git-pr-details-'));
    disposables = new DisposableStore();
    const process = new HostProcessService();
    const environment = { process } as unknown as Environment;
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IHostProcessService, HostProcessService);
        reg.define(IHostFileSystem, HostFileSystem);
        reg.definePartialInstance(IEnvironmentService, {
          _serviceBrand: undefined,
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
          acquireWhenReady: async () => ({ environment, track: (resource) => resource, dispose: () => {} }),
        });
        reg.define(IGitService, GitService);
      },
    });
    service = ix.get(IGitService);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    disposables.dispose();
    rmSync(cwd, { recursive: true, force: true });
  });

  function installCli(name: 'gh' | 'glab', stdout: string, stderr = '', exitCode = 0): void {
    const binDir = mkdtempSync(join(tmpdir(), `fake-${name}-`));
    writeFileSync(
      join(binDir, name),
      [
        '#!/bin/sh',
        ...(stdout === '' ? [] : [`printf '%s\\n' '${stdout}'`]),
        ...(stderr === '' ? [] : [`printf '%s\\n' '${stderr}' >&2`]),
        `exit ${exitCode}`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    vi.stubEnv('PATH', `${binDir}${delimiter}${process.env['PATH'] ?? ''}`);
    onTestFinished(() => rmSync(binDir, { recursive: true, force: true }));
  }

  it('queries a PR by full URL with title and draft state and preserves the existing pullRequestLookup argv', async () => {
    installCli('gh', '{"number":7,"url":"https://ghe.corp.test/acme/repo/pull/7","title":"Fix login","state":"OPEN","isDraft":true}');
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
    await expect(service.pullRequestDetails?.(cwd, 'https://ghe.corp.test/acme/repo/pull/7')).resolves.toEqual({
      status: 'found',
      pullRequest: {
        number: 7,
        url: 'https://ghe.corp.test/acme/repo/pull/7',
        title: 'Fix login',
        state: 'draft',
      },
    });
    expect(commandLines(spawn.mock.calls)).toEqual([
      'gh pr view https://ghe.corp.test/acme/repo/pull/7 --json number,url,title,state,isDraft',
    ]);

    await service.pullRequestLookup(cwd, { branch: 'fix/login' });
    expect(commandLines(spawn.mock.calls)[1]).toBe('gh pr view fix/login --json number,url,state,isDraft');
  });

  it('looks up the current branch PR without a selector for push reverse lookup and maps unavailable on exit 4', async () => {
    installCli('gh', '{"number":9,"url":"https://github.com/acme/repo/pull/9","title":"Push PR","state":"OPEN","isDraft":false}');
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');
    const found = await service.pullRequestDetails?.(cwd);
    expect(found).toMatchObject({ status: 'found', pullRequest: { number: 9, state: 'open', title: 'Push PR' } });
    expect(commandLines(spawn.mock.calls)).toEqual(['gh pr view --json number,url,title,state,isDraft']);

    installCli('gh', '', 'gh auth login required', 4);
    await expect(service.pullRequestDetails?.(cwd, 'https://github.com/acme/repo/pull/9')).resolves.toMatchObject({
      status: 'unavailable',
    });
  });

  it('queries a GitLab MR via glab with -R repo URL and maps opened/draft/merged/closed states', async () => {
    const mrUrl = 'https://gitlab.example.test/group/sub/proj/-/merge_requests/45';
    const repoUrl = 'https://gitlab.example.test/group/sub/proj';
    const beforeHost = process.env['GITLAB_HOST'];
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

    for (const [rawState, draft, expected] of [
      ['opened', false, 'open'],
      ['opened', true, 'draft'],
      ['merged', false, 'merged'],
      ['closed', false, 'closed'],
    ] as const) {
      installCli('glab', JSON.stringify({ iid: 45, state: rawState, draft, title: 'MR title', web_url: mrUrl }));
      await expect(service.mergeRequestDetails?.(cwd, mrUrl)).resolves.toEqual({
        status: 'found',
        pullRequest: { number: 45, url: mrUrl, title: 'MR title', state: expected },
      });
    }
    expect(commandLines(spawn.mock.calls)).toHaveLength(4);
    expect(commandLines(spawn.mock.calls)[0]).toBe(`glab mr view 45 -R ${repoUrl} --output json`);
    expect(process.env['GITLAB_HOST']).toBe(beforeHost);
  });

  it('classifies glab auth failures as unavailable without treating general errors as unavailable', async () => {
    const mrUrl = 'https://gitlab.com/group/proj/-/merge_requests/8';
    installCli('glab', '', 'HTTP 401: Unauthorized', 1);
    await expect(service.mergeRequestDetails?.(cwd, mrUrl)).resolves.toMatchObject({ status: 'unavailable' });

    installCli('glab', '', 'HTTP 502: Bad Gateway', 1);
    await expect(service.mergeRequestDetails?.(cwd, mrUrl)).resolves.toMatchObject({ status: 'failed' });
  });
});
