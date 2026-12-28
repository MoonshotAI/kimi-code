import type { SessionSummary } from '@moonshot-ai/kimi-code-sdk';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';

import { registerForkCommand, type ForkDeps } from '#/cli/sub/fork';

class ExitCalled extends Error {
  constructor(readonly code: number) {
    super(`exit ${String(code)}`);
  }
}

function summary(id: string, title?: string): SessionSummary {
  return { id, title, workDir: '/work', updatedAt: 1 } as unknown as SessionSummary;
}

function setup(overrides: Partial<ForkDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const deps = {
    listSessions: vi.fn<ForkDeps['listSessions']>(async () => [summary('ses-newest', 'Newest'), summary('ses-older')]),
    forkSession: vi.fn<ForkDeps['forkSession']>(async (id) => ({ id: `${id}-copy`, title: 'Fork: Newest' })),
    confirmPreviousSession: vi.fn<ForkDeps['confirmPreviousSession']>(async () => true),
    cwd: () => '/work',
    stdout: { write: (chunk: string) => out.push(chunk) > 0 },
    stderr: { write: (chunk: string) => err.push(chunk) > 0 },
    exit: (code: number): never => {
      throw new ExitCalled(code);
    },
    ...overrides,
  };
  const run = async (...args: string[]): Promise<number> => {
    const program = new Command().exitOverride();
    registerForkCommand(program, deps);
    try {
      await program.parseAsync(['node', 'kimi', 'fork', ...args]);
      return 0;
    } catch (error) {
      if (error instanceof ExitCalled) return error.code;
      throw error;
    }
  };
  return { deps, run, out: () => out.join(''), err: () => err.join('') };
}

describe('kimi fork', () => {
  it('copies the session the user names and prints the id of the copy', async () => {
    const { deps, run, out } = setup();

    expect(await run('ses-named')).toBe(0);

    expect(deps.forkSession).toHaveBeenCalledExactlyOnceWith('ses-named');
    expect(deps.confirmPreviousSession).not.toHaveBeenCalled();
    expect(out()).toMatch(/^Forked to ses-named-copy \("Fork: Newest"\) in \d+ms\n$/);
  });

  it.each([
    { from: 'the current directory', args: [], directory: '/work' },
    { from: 'the directory given with --cwd', args: ['--cwd', '/elsewhere'], directory: '/elsewhere' },
  ])('asks before copying the most recent session of $from', async ({ args, directory }) => {
    const { deps, run, out } = setup();

    expect(await run(...args)).toBe(0);

    expect(deps.listSessions).toHaveBeenCalledExactlyOnceWith(directory);
    expect(deps.confirmPreviousSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'ses-newest' }));
    expect(deps.forkSession).toHaveBeenCalledExactlyOnceWith('ses-newest');
    expect(out()).toContain('Forked to ses-newest-copy');
  });

  it('skips the question with --yes', async () => {
    const { deps, run } = setup();

    expect(await run('--yes')).toBe(0);

    expect(deps.confirmPreviousSession).not.toHaveBeenCalled();
    expect(deps.forkSession).toHaveBeenCalledExactlyOnceWith('ses-newest');
  });

  it('copies nothing when the user declines', async () => {
    const { deps, run, out } = setup({ confirmPreviousSession: async () => false });

    expect(await run()).toBe(0);

    expect(deps.forkSession).not.toHaveBeenCalled();
    expect(out()).toBe('Fork cancelled.\n');
  });

  it('fails when the directory has no session to copy', async () => {
    const { deps, run, err } = setup({ listSessions: async () => [] });

    expect(await run()).toBe(1);

    expect(deps.forkSession).not.toHaveBeenCalled();
    expect(err()).toBe('No previous session found to fork.\n');
  });

  it('reports why the copy failed and exits with an error', async () => {
    const { run, out, err } = setup({
      forkSession: async () => {
        throw new Error('session ses-gone does not exist');
      },
    });

    expect(await run('ses-gone')).toBe(1);

    expect(err()).toBe('session ses-gone does not exist\n');
    expect(out()).toBe('');
  });
});
