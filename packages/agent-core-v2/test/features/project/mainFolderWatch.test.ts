import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
import { readShellPaths } from '#/features/project/shellPaths';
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
    await writeFile(join(folder, 'c.ts'), 'c\n');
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

  function commit(...args: string[]): void {
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'more', ...args);
  }

  function thread(id: string, patch: Partial<ProjectThreadRecord> = {}): ProjectThreadRecord {
    return { id, title: id, brief: '', status: 'working', createdAt: 1, updatedAt: 1, ...patch };
  }

  const readOnly = thread('ro', { roleLimits: { access: { off: ['edit', 'commands'], servers: {}, newServers: true } } });
  const inWorktree = thread('wt', {
    workspace: { kind: 'worktree', worktreeId: 'w', path: '/w', baseRef: 'main', baseCommit: 'x', link: 'attached' },
  });
  const writable = thread('rw');

  const otherWorktree = thread('wt2', { workspace: { ...inWorktree.workspace!, path: '/w2' } as ProjectThreadRecord['workspace'] });
  const at = (file: string): string => join(folder, file);
  let calls = 0;

  /** Runs `work` as a call of the thread: a file tool that writes `target`, or a command. */
  async function during(
    subject: ProjectThreadRecord,
    call: { readonly target: string } | { readonly command: string },
    work: () => Promise<unknown>,
  ): Promise<void> {
    const id = `call-${String((calls += 1))}`;
    const cwd = subject.workspace?.kind === 'worktree' ? subject.workspace.path : folder;
    await watch.callStarted(subject, id, {
      writes: 'target' in call ? [call.target] : [],
      readings: 'command' in call ? [readShellPaths(call.command, { cwd, osHomeDir: '/home', env: {} })] : [],
    });
    await work();
    watch.callEnded(id);
  }

  const filesOf = async (subject: ProjectThreadRecord) => (await watch.turnEnded(subject))?.files;

  it.each([readOnly, inWorktree])('names what a file tool of the thread wrote ($id)', async (subject) => {
    await appendFile(at('b.ts'), 'dirty before\n');
    watch.turnStarted(subject);
    await during(subject, { target: at('b.ts') }, () => appendFile(at('b.ts'), 'and again\n'));
    await during(subject, { target: at('new/file.ts') }, async () => {
      await mkdir(at('new'));
      await writeFile(at('new/file.ts'), 'new\n');
      await writeFile(at('a.ts'), 'of the user\n');
    });
    expect(await filesOf(subject)).toEqual(['b.ts', 'new/file.ts']);
    expect(await filesOf(subject)).toBeUndefined();
  });

  it('names what changed while a command of the thread worked in the main folder', async () => {
    watch.turnStarted(inWorktree);
    await during(inWorktree, { command: `cd "${folder}" && make` }, () => writeFile(at('a.ts'), 'made\n'));
    await during(inWorktree, { command: `python3 -c "open('${folder}/b.ts', 'w')"` }, () => writeFile(at('b.ts'), ''));
    await during(inWorktree, { command: `rm "${folder}/c.ts"` }, () => rm(at('c.ts')));
    expect(await filesOf(inWorktree)).toEqual(['a.ts', 'b.ts', 'c.ts']);
  });

  it('names what a command that still runs has changed when the turn ends', async () => {
    watch.turnStarted(inWorktree);
    await watch.callStarted(inWorktree, 'background', {
      writes: [],
      readings: [readShellPaths(`cd "${folder}" && make`, { cwd: '/w', osHomeDir: '/home', env: {} })],
    });
    await writeFile(at('a.ts'), 'made\n');
    expect(await filesOf(inWorktree)).toEqual(['a.ts']);
    expect(await filesOf(inWorktree)).toBeUndefined();
  });

  it('does not blame a thread for what the user edits, also while its own commands run elsewhere', async () => {
    watch.turnStarted(inWorktree);
    await writeFile(at('a.ts'), 'of the user\n');
    await during(inWorktree, { command: 'pnpm test' }, () => writeFile(at('b.ts'), 'of the user\n'));
    expect(await filesOf(inWorktree)).toBeUndefined();
  });

  it('does not blame a thread for a commit of the user\'s changes or a merge, also while its command works there', async () => {
    await writeFile(at('a.ts'), 'of the user\n');
    await mkdir(at('new'));
    await writeFile(at('new/one.ts'), 'of the user\n');
    await writeFile(at('new/two.ts'), 'of the user\n');
    watch.turnStarted(inWorktree);
    await during(inWorktree, { command: `cd "${folder}" && make` }, async () => {
      git('add', '--intent-to-add', '--', 'new/one.ts');
      commit('--only', '--', 'a.ts', 'new/one.ts');
      git('switch', '-qc', 'other');
      await writeFile(at('a.ts'), 'of another thread\n');
      commit('-a');
    });
    expect(await filesOf(inWorktree)).toBeUndefined();
  });

  it('still names a file that the thread wrote and someone committed afterwards', async () => {
    await writeFile(at('a.ts'), 'of the user\n');
    watch.turnStarted(inWorktree);
    await during(inWorktree, { command: `echo x > "${folder}/a.ts"; make` }, async () => {
      await writeFile(at('a.ts'), 'x\n');
      commit('-a');
    });
    expect(await filesOf(inWorktree)).toEqual(['a.ts']);
  });

  it('while two threads reach the main folder at once, names only what each says it writes', async () => {
    watch.turnStarted(inWorktree);
    watch.turnStarted(otherWorktree);
    await during(inWorktree, { command: `cd "${folder}" && make` }, () =>
      during(otherWorktree, { command: `echo x > "${folder}/a.ts"` }, () => writeFile(at('a.ts'), 'x\n')),
    );
    expect(await filesOf(inWorktree)).toBeUndefined();
    expect(await filesOf(otherWorktree)).toEqual(['a.ts']);
  });

  it.each(['before', 'during'])('attributes changes to a main-folder thread that started %s the command', async (when) => {
    watch.turnStarted(inWorktree);
    if (when === 'before') watch.turnStarted(writable);
    await during(inWorktree, { command: `cd "${folder}" && make` }, async () => {
      if (when === 'during') watch.turnStarted(writable);
      await writeFile(at('a.ts'), 'changed\n');
    });
    expect(await filesOf(inWorktree)).toBeUndefined();
  });

  it('knows the worktree of a thread from the main folder around it', async () => {
    const inside = thread('in', { workspace: { ...inWorktree.workspace!, path: at('trees/one') } as ProjectThreadRecord['workspace'] });
    watch.turnStarted(inside);
    await during(inside, { command: `make -f "${at('trees/one/Makefile')}"` }, () => writeFile(at('a.ts'), 'of the user\n'));
    expect(await filesOf(inside)).toBeUndefined();
    await during(inside, { command: 'cd ../.. && make' }, () => writeFile(at('b.ts'), 'made\n'));
    expect(await filesOf(inside)).toEqual(['b.ts']);
  });

  it('does not report for a thread that may write there', async () => {
    watch.turnStarted(writable);
    await during(writable, { target: at('a.ts') }, () => writeFile(at('a.ts'), 'changed\n'));
    expect(await filesOf(writable)).toBeUndefined();
  });

  it('stays silent in a folder that is not a repository', async () => {
    await rm(at('.git'), { recursive: true });
    watch.turnStarted(inWorktree);
    await during(inWorktree, { target: at('a.ts') }, () => writeFile(at('a.ts'), 'changed\n'));
    expect(await filesOf(inWorktree)).toBeUndefined();
  });
});
