import { afterEach, describe, expect, it, mock } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { planResume, sessionLocationTags } from '#/tui/utils/session-location';

const roots: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-session-location-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('planResume', () => {
  it('stays here when the session workdir is the current one', async () => {
    const dir = tempRoot();
    const plan = await planResume(
      { resolveWorkLocation: mock() },
      { workDir: dir, projectWorkDir: dir },
      { workDir: dir, projectRoot: dir, isGitRepo: true },
    );
    expect(plan).toEqual({ kind: 'here', missing: false });
  });

  it('reports a missing current workdir without switching', async () => {
    const dir = tempRoot();
    const plan = await planResume(
      { resolveWorkLocation: mock() },
      { workDir: join(dir, 'gone'), projectWorkDir: dir },
      { workDir: join(dir, 'gone'), projectRoot: dir, isGitRepo: true },
    );
    expect(plan).toEqual({ kind: 'here', missing: true });
  });

  it('refuses to switch to a session from another project', async () => {
    const dir = tempRoot();
    const other = join(dir, 'other');
    mkdirSync(other);
    const plan = await planResume(
      { resolveWorkLocation: mock() },
      { workDir: other, projectWorkDir: join(dir, 'elsewhere') },
      { workDir: join(dir, 'launch'), projectRoot: join(dir, 'launch'), isGitRepo: true },
    );
    expect(plan).toEqual({ kind: 'other-project' });
  });

  it('switches inside the same project and resolves the worktree', async () => {
    const dir = tempRoot();
    const worktreePath = join(dir, 'worktrees', 'fix-login');
    mkdirSync(join(dir, 'worktrees'));
    mkdirSync(worktreePath);
    const resolveWorkLocation = mock(() =>
      Promise.resolve({
      cwd: worktreePath,
      projectRoot: dir,
      isGitRepo: true,
      worktree: { root: worktreePath, name: 'fix-login', repoRoot: dir },
    }));

    const plan = await planResume(
      { resolveWorkLocation },
      { workDir: worktreePath, projectWorkDir: dir },
      { workDir: dir, projectRoot: dir, isGitRepo: true },
    );

    expect(resolveWorkLocation).toHaveBeenCalledWith(worktreePath);
    expect(plan).toEqual({
      kind: 'switch',
      missing: false,
      location: {
        cwd: worktreePath,
        projectRoot: dir,
        isGitRepo: true,
        worktree: { root: worktreePath, name: 'fix-login', repoRoot: dir },
      },
    });
  });

  it('still switches to a missing worktree with a fallback location', async () => {
    const dir = tempRoot();
    const worktreePath = join(dir, 'worktrees', 'gone');
    const plan = await planResume(
      { resolveWorkLocation: mock() },
      { workDir: worktreePath, projectWorkDir: dir },
      { workDir: dir, projectRoot: dir, isGitRepo: true },
    );

    expect(plan).toEqual({
      kind: 'switch',
      missing: true,
      location: { cwd: worktreePath, projectRoot: dir, isGitRepo: true },
    });
  });
});

describe('sessionLocationTags', () => {
  it('tags existing directories with their worktree and missing ones as missing', async () => {
    const dir = tempRoot();
    const worktreePath = join(dir, 'worktrees', 'fix-login');
    mkdirSync(join(dir, 'worktrees'));
    mkdirSync(worktreePath);
    const resolveWorkLocation = mock((path: string) =>
      Promise.resolve({
        cwd: path,
        projectRoot: dir,
        isGitRepo: true,
        worktree: { root: worktreePath, name: 'fix-login', repoRoot: dir },
      }),
    );

    const tags = await sessionLocationTags(
      { resolveWorkLocation },
      [
        { workDir: worktreePath },
        { workDir: join(dir, 'gone') },
        { workDir: worktreePath },
      ],
    );

    expect(tags.get(worktreePath)).toEqual({ worktree: 'fix-login', missing: false });
    expect(tags.get(join(dir, 'gone'))).toEqual({ missing: true });
    expect(resolveWorkLocation).toHaveBeenCalledTimes(1);
  });

  it('stops probing when the caller cancels', async () => {
    const dir = tempRoot();
    const resolveWorkLocation = mock((path: string) =>
      Promise.resolve({ cwd: path, projectRoot: dir, isGitRepo: true }),
    );
    const tags = await sessionLocationTags(
      { resolveWorkLocation },
      [{ workDir: dir }],
      { isCancelled: () => true },
    );
    expect(tags.size).toBe(0);
    expect(resolveWorkLocation).not.toHaveBeenCalled();
  });
});
