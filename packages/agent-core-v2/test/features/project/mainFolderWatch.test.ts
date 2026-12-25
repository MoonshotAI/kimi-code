import { execFileSync } from 'node:child_process';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IEnvironmentService } from '#/app/environment/environment';
import { IGitService } from '#/app/git/git';
import { GitService } from '#/app/git/gitService';
import {
  ISessionMainFolderWatch,
  SessionMainFolderWatch,
} from '#/features/project/mainFolderWatch';
import { ISessionProjectService } from '#/features/project/projectSession';
import { IProjectStoreService } from '#/features/project/projectStore';
import type { KimiProjectMeta, ProjectThreadRecord } from '#/features/project/projectTypes';
import type { Environment } from '#/environment/environment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

describe('files changed in the main folder during a turn', () => {
  let folder: string;
  let disposables: DisposableStore;
  let watch: ISessionMainFolderWatch;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'kimi-main-folder-'));
    git('init', '-q');
    await writeFile(join(folder, 'a.ts'), 'a\n');
    await writeFile(join(folder, 'b.ts'), 'b\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'first');
    disposables = new DisposableStore();
    const environment = { process: new HostProcessService() } as unknown as Environment;
    watch = createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        reg.define(IHostFileSystem, HostFileSystem);
        reg.definePartialInstance(IEnvironmentService, {
          acquireWhenReady: async () => ({
            environment,
            track: (resource) => resource,
            dispose: () => {},
          }),
          inspect: () => environment,
          acquire: () => ({ environment, track: (resource) => resource, dispose: () => {} }),
        });
        reg.define(IGitService, GitService);
        reg.definePartialInstance(ISessionProjectService, { projectId: 'p' });
        reg.definePartialInstance(IProjectStoreService, {
          get: async () => ({ workspacePath: folder }) as KimiProjectMeta,
        });
        reg.definePartialInstance(ISessionWorkspaceContext, { workDir: folder });
        reg.definePartialInstance(ILogService, { debug: vi.fn(), warn: vi.fn() });
        reg.define(ISessionMainFolderWatch, SessionMainFolderWatch);
      },
    }).get(ISessionMainFolderWatch);
  });

  afterEach(async () => {
    disposables.dispose();
    await rm(folder, { recursive: true, force: true });
  });

  function git(...args: string[]): void {
    execFileSync('git', args, { cwd: folder, stdio: 'ignore' });
  }

  function thread(id: string, patch: Partial<ProjectThreadRecord> = {}): ProjectThreadRecord {
    return { id, title: id, brief: '', status: 'working', createdAt: 1, updatedAt: 1, ...patch };
  }

  const readOnly = thread('ro', { roleLimits: { access: { off: ['edit', 'commands'], servers: {}, newServers: true } } });
  const inWorktree = thread('wt', {
    workspace: { kind: 'worktree', worktreeId: 'w', path: '/w', baseRef: 'main', baseCommit: 'x', link: 'attached' },
  });
  const writable = thread('rw');

  it.each([readOnly, inWorktree])('names new and changed files ($id)', async (subject) => {
    await appendFile(join(folder, 'b.ts'), 'dirty before\n');
    await watch.turnStarted(subject);
    await writeFile(join(folder, 'a.ts'), 'changed\n');
    await appendFile(join(folder, 'b.ts'), 'and again\n');
    await writeFile(join(folder, 'new.ts'), 'new\n');
    expect((await watch.turnEnded(subject))?.files).toEqual(['a.ts', 'b.ts', 'new.ts']);
  });

  it('is silent when nothing changed, also if files were dirty before', async () => {
    await writeFile(join(folder, 'a.ts'), 'dirty\n');
    await watch.turnStarted(readOnly);
    expect(await watch.turnEnded(readOnly)).toBeUndefined();
  });

  it.each([
    ['started before', async (): Promise<void> => {
      await watch.turnStarted(writable);
      await watch.turnStarted(readOnly);
    }],
    ['started during the turn and already ended', async (): Promise<void> => {
      await watch.turnStarted(readOnly);
      await watch.turnStarted(writable);
      await watch.turnEnded(writable);
    }],
  ])('attributes changes to a main-folder thread that %s', async (_label, start) => {
    await start();
    await writeFile(join(folder, 'a.ts'), 'changed\n');
    expect(await watch.turnEnded(readOnly)).toBeUndefined();
  });

  it('does not report for a thread that may write there', async () => {
    await watch.turnStarted(writable);
    await writeFile(join(folder, 'a.ts'), 'changed\n');
    expect(await watch.turnEnded(writable)).toBeUndefined();
  });

  it('stays silent in a folder that is not a repository', async () => {
    await rm(join(folder, '.git'), { recursive: true });
    await watch.turnStarted(readOnly);
    await writeFile(join(folder, 'a.ts'), 'changed\n');
    expect(await watch.turnEnded(readOnly)).toBeUndefined();
  });
});
