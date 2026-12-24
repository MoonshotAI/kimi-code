import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { IEnvironmentService } from '#/app/environment/environment';
import type { Environment } from '#/environment/environment';
import type { ProjectWorktreeRecord } from '#/features/project/projectWorktrees';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function write(root: string, file: string, content: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
}

export function commit(root: string, file: string, content: string, message = `change ${file}`): string {
  write(root, file, content);
  git(root, 'add', '--', file);
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

export function initRepo(root: string): void {
  mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
}

export interface TestRepo {
  readonly root: string;
  readonly home: string;
  readonly repo: string;
  dispose(): void;
}

export function createTestRepo(): TestRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'project-worktree-')));
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  mkdirSync(home);
  initRepo(repo);
  write(repo, '.gitignore', '.env\nlocal/\nnode_modules/\ndist/\n');
  git(repo, 'add', '.gitignore');
  commit(repo, 'README.md', 'hello\n', 'first');
  return { root, home, repo, dispose: () => rmSync(root, { recursive: true, force: true }) };
}

export function branches(repo: string): string[] {
  return git(repo, 'branch', '--format=%(refname:short)').split('\n').filter((name) => !name.startsWith('('));
}

export function registeredPaths(repo: string): string[] {
  return git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

export function localEnvironments(): IEnvironmentService {
  const environment = { process: new HostProcessService() } as unknown as Environment;
  const lease = { environment, track: <T>(resource: T): T => resource, dispose: () => {} };
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    inspect: () => environment,
    acquire: () => lease,
    acquireWhenReady: async () => lease,
  } as unknown as IEnvironmentService;
}

export function recordOf(
  repo: string,
  path: string,
  overrides: Partial<ProjectWorktreeRecord> = {},
): ProjectWorktreeRecord {
  return {
    id: 'wt-00000001',
    projectId: 'demo',
    path,
    repoRoot: repo,
    name: '1224-abcd',
    branch: 'kimi/1224-abcd',
    branchCreatedByApp: true,
    baseRef: 'main',
    baseCommit: git(repo, 'rev-parse', 'main'),
    targetBranch: 'main',
    state: 'in_use',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}
