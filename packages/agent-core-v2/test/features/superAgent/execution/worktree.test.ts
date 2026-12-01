import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  GitWorktreeService,
  SUPERAGENT_OUTPUT_CAPTURE_CHARS,
  SuperAgentWorktreeError,
  spawnWorktreeSetup,
  worktreeBranchName,
  worktreeName,
  worktreePathOf,
  worktreeSetupEnv,
  worktreeSlug,
  type SuperAgentWorktreeCommandResult,
  type SuperAgentWorktreeRequest,
  type SuperAgentWorktreeSetupRequest,
  type SuperAgentWorktreeSetupResult,
} from '#/features/superAgent/execution/worktree';

const ROOT = '/repo';

function result(code: number, stdout = '', stderr = ''): SuperAgentWorktreeCommandResult {
  return { code, stdout, stderr };
}

type Handler = (args: readonly string[], cwd: string) => SuperAgentWorktreeCommandResult;

class FakeGit {
  readonly calls: (readonly string[])[] = [];
  handler: Handler = () => result(0);

  readonly run = (
    args: readonly string[],
    cwd: string,
  ): Promise<SuperAgentWorktreeCommandResult> => {
    this.calls.push(args);
    return Promise.resolve(this.handler(args, cwd));
  };

  subcommands(): readonly string[] {
    return this.calls.map((args) => args.slice(2, 4).join(' ').trim());
  }
}

function request(
  stateDir: string,
  overrides: Partial<SuperAgentWorktreeRequest> = {},
): SuperAgentWorktreeRequest {
  return { repoRoot: ROOT, stateDir, ticketId: 'ticket_1', title: 'Fix the parser', ...overrides };
}

describe('superagent worktree naming', () => {
  it('sanitizes a slug to lowercase alphanumerics and dashes', () => {
    expect(worktreeSlug('Ticket #12: Fix the parser!')).toBe('ticket-12-fix-the-parser');
    expect(worktreeSlug('---')).toBe('ticket');
    expect(worktreeSlug('A'.repeat(80))).toHaveLength(48);
  });

  it('combines the title slug with the ticket id', () => {
    const value = request('/state');
    expect(worktreeName(value)).toBe('fix-the-parser-ticket-1');
    expect(worktreeBranchName(value)).toBe('agent/fix-the-parser-ticket-1');
  });

  it('uses the ticket id alone when the title adds nothing', () => {
    expect(worktreeName(request('/state', { title: 'Ticket 1' }))).toBe('ticket-1');
    expect(worktreeName(request('/state', { title: undefined }))).toBe('ticket-1');
    expect(worktreeName(request('/state', { title: '   ' }))).toBe('ticket-1');
  });

  it('keeps the worktree inside the state directory', () => {
    expect(worktreePathOf(request('/state/ws-1'))).toBe(
      resolve('/state/ws-1', 'worktrees', 'fix-the-parser-ticket-1'),
    );
  });

  it('rejects an incomplete request', async () => {
    const git = new FakeGit();
    const service = new GitWorktreeService(git.run);
    await expect(service.ensure(request('', {}))).rejects.toMatchObject({
      code: 'superagent.worktree_invalid',
    });
    await expect(service.ensure(request('/state', { repoRoot: ' ' }))).rejects.toBeInstanceOf(
      SuperAgentWorktreeError,
    );
    await expect(service.ensure(request('/state', { ticketId: ' ' }))).rejects.toMatchObject({
      code: 'superagent.worktree_invalid',
    });
  });
});

describe('GitWorktreeService', () => {
  const roots: string[] = [];

  afterEach(async () => {
    while (roots.length > 0) {
      const dir = roots.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  async function tempState(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'superagent-worktree-'));
    roots.push(dir);
    return dir;
  }

  it('creates a branch and a worktree from HEAD', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    git.handler = (args) => (args.includes('rev-parse') ? result(1) : result(0));
    const service = new GitWorktreeService(git.run);
    const ref = await service.ensure(request(stateDir));
    expect(ref).toEqual({
      path: join(stateDir, 'worktrees', 'fix-the-parser-ticket-1'),
      branch: 'agent/fix-the-parser-ticket-1',
      created: true,
    });
    expect(git.calls).toContainEqual([
      '-C',
      ROOT,
      'worktree',
      'add',
      '-b',
      'agent/fix-the-parser-ticket-1',
      join(stateDir, 'worktrees', 'fix-the-parser-ticket-1'),
      'HEAD',
    ]);
  });

  it('checks out an existing branch without creating it again', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    const service = new GitWorktreeService(git.run);
    await service.ensure(request(stateDir));
    expect(git.calls).toContainEqual([
      '-C',
      ROOT,
      'worktree',
      'add',
      join(stateDir, 'worktrees', 'fix-the-parser-ticket-1'),
      'agent/fix-the-parser-ticket-1',
    ]);
    expect(git.calls.some((args) => args.includes('-b'))).toBe(false);
  });

  it('reuses a linked worktree that already exists on disk', async () => {
    const stateDir = await tempState();
    const path = join(stateDir, 'worktrees', 'fix-the-parser-ticket-1');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, '.git'), 'gitdir: /repo/.git/worktrees/x\n', 'utf8');
    const git = new FakeGit();
    const service = new GitWorktreeService(git.run);
    const ref = await service.ensure(request(stateDir));
    expect(ref.created).toBe(false);
    expect(ref.path).toBe(path);
    expect(git.calls).toHaveLength(0);
  });

  it('reuses a registered worktree whose checkout is gone', async () => {
    const stateDir = await tempState();
    const path = join(stateDir, 'worktrees', 'fix-the-parser-ticket-1');
    const git = new FakeGit();
    git.handler = (args) =>
      args.includes('list') ? result(0, `worktree ${path}\nHEAD abc\n`) : result(1);
    const service = new GitWorktreeService(git.run);
    const ref = await service.ensure(request(stateDir));
    expect(ref.created).toBe(false);
    expect(git.calls.some((args) => args.includes('add'))).toBe(false);
  });

  it('prunes and retries once when the add fails', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    let adds = 0;
    git.handler = (args) => {
      if (args.includes('rev-parse')) return result(1);
      if (args.includes('add')) {
        adds += 1;
        return adds === 1 ? result(128, '', 'fatal: already registered') : result(0);
      }
      return result(0);
    };
    const service = new GitWorktreeService(git.run);
    const ref = await service.ensure(request(stateDir));
    expect(ref.created).toBe(true);
    expect(git.subcommands()).toContain('worktree prune');
    expect(adds).toBe(2);
  });

  it('reports the git failure after the retry', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    git.handler = (args) => {
      if (args.includes('rev-parse')) return result(1);
      if (args.includes('add')) return result(128, '', 'fatal: not a git repository');
      return result(0);
    };
    const service = new GitWorktreeService(git.run);
    await expect(service.ensure(request(stateDir))).rejects.toThrow('fatal: not a git repository');
    await expect(service.ensure(request(stateDir))).rejects.toMatchObject({
      code: 'superagent.worktree_failed',
    });
  });

  it('refuses a plain checkout inside the worktree directory', async () => {
    const stateDir = await tempState();
    const path = join(stateDir, 'worktrees', 'fix-the-parser-ticket-1');
    await mkdir(join(path, '.git'), { recursive: true });
    const service = new GitWorktreeService(new FakeGit().run);
    await expect(service.ensure(request(stateDir))).rejects.toThrow('is a checkout');
  });

  it('wraps a runner failure', async () => {
    const stateDir = await tempState();
    const service = new GitWorktreeService(() => Promise.reject(new Error('spawn ENOENT')));
    await expect(service.ensure(request(stateDir))).rejects.toMatchObject({
      code: 'superagent.worktree_failed',
    });
  });
});

describe('GitWorktreeService setup', () => {
  const roots: string[] = [];

  afterEach(async () => {
    while (roots.length > 0) {
      const dir = roots.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  async function tempState(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'superagent-worktree-setup-'));
    roots.push(dir);
    return dir;
  }

  function recordingSetup(): {
    readonly calls: SuperAgentWorktreeSetupRequest[];
    readonly run: (req: SuperAgentWorktreeSetupRequest) => Promise<SuperAgentWorktreeSetupResult>;
  } {
    const calls: SuperAgentWorktreeSetupRequest[] = [];
    return {
      calls,
      run: (req) => {
        calls.push(req);
        return Promise.resolve({ code: 0, stdout: '', stderr: '' });
      },
    };
  }

  it('runs the repository setup script after creating a worktree', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    const setup = recordingSetup();
    const service = new GitWorktreeService(git.run, { setup: setup.run });

    const ref = await service.ensure(request(stateDir));

    expect(setup.calls).toHaveLength(1);
    expect(setup.calls[0]?.worktreePath).toBe(ref.path);
    expect(setup.calls[0]?.repoRoot).toBe(ROOT);
    expect(setup.calls[0]?.stateDir).toBe(stateDir);
    expect(setup.calls[0]?.script).toBe(join(ROOT, '.kimi-code', 'worktree-setup.sh'));
  });

  it('honours a configured setup script', async () => {
    const stateDir = await tempState();
    const setup = recordingSetup();
    const service = new GitWorktreeService(new FakeGit().run, {
      setup: setup.run,
      setupScript: 'scripts/setup.sh',
    });

    await service.ensure(request(stateDir));

    expect(setup.calls[0]?.script).toBe(join(ROOT, 'scripts', 'setup.sh'));
  });

  it('does not run the setup script for a worktree that already exists', async () => {
    const stateDir = await tempState();
    const path = join(stateDir, 'worktrees', 'fix-the-parser-ticket-1');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, '.git'), 'gitdir: /repo/.git/worktrees/x\n', 'utf8');
    const setup = recordingSetup();
    const service = new GitWorktreeService(new FakeGit().run, { setup: setup.run });

    await service.ensure(request(stateDir));

    expect(setup.calls).toHaveLength(0);
  });

  it('fails the worktree when the setup script fails', async () => {
    const stateDir = await tempState();
    const service = new GitWorktreeService(new FakeGit().run, {
      setup: () => Promise.resolve({ code: 1, stdout: '', stderr: 'bun install failed' }),
    });

    await expect(service.ensure(request(stateDir))).rejects.toThrow('bun install failed');
  });
});

describe('spawnWorktreeSetup', () => {
  const roots: string[] = [];

  afterEach(async () => {
    while (roots.length > 0) {
      const dir = roots.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  async function scriptFile(source: string): Promise<{ dir: string; script: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'superagent-setup-spawn-'));
    roots.push(dir);
    const script = join(dir, 'setup.js');
    await writeFile(script, source, 'utf8');
    return { dir, script };
  }

  it('kills a setup script that outlives its timeout and fails permanently', async () => {
    const { dir, script } = await scriptFile('setTimeout(() => {}, 60_000);\n');
    const request: SuperAgentWorktreeSetupRequest = {
      repoRoot: ROOT,
      stateDir: dir,
      worktreePath: dir,
      script,
      timeoutMs: 150,
    };

    const failure = await spawnWorktreeSetup(process.execPath, request, {}).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(SuperAgentWorktreeError);
    expect((failure as SuperAgentWorktreeError).code).toBe('superagent.worktree_timeout');
    expect((failure as SuperAgentWorktreeError).permanent).toBe(true);
  });

  it('caps the captured setup output', async () => {
    const { dir, script } = await scriptFile(
      `process.stdout.write('x'.repeat(${String(SUPERAGENT_OUTPUT_CAPTURE_CHARS * 3)}));\n`,
    );
    const request: SuperAgentWorktreeSetupRequest = {
      repoRoot: ROOT,
      stateDir: dir,
      worktreePath: dir,
      script,
      timeoutMs: 10_000,
    };

    const result = await spawnWorktreeSetup(process.execPath, request, {});

    expect(result.code).toBe(0);
    expect(result.stdout).toHaveLength(SUPERAGENT_OUTPUT_CAPTURE_CHARS);
    expect(result.stderr).toBe('');
  });
});

describe('worktreeSetupEnv', () => {
  it('keeps the setup script away from the shared git hooks directory', () => {
    const env = worktreeSetupEnv({
      repoRoot: ROOT,
      stateDir: '/state/ws-1',
      worktreePath: '/state/ws-1/worktrees/fix-the-parser-ticket-1',
      script: join(ROOT, '.kimi-code', 'worktree-setup.sh'),
    });

    const count = Number(env['GIT_CONFIG_COUNT']);
    expect(count).toBeGreaterThan(0);
    const index = count - 1;
    expect(env[`GIT_CONFIG_KEY_${index}`]).toBe('core.hooksPath');
    const hooksPath = env[`GIT_CONFIG_VALUE_${index}`] ?? '';
    expect(hooksPath).not.toContain(join(ROOT, '.git'));
    expect(hooksPath.startsWith(resolve('/state/ws-1'))).toBe(true);
  });

  it('keeps an existing git config overlay intact', () => {
    const env = worktreeSetupEnv(
      {
        repoRoot: ROOT,
        stateDir: '/state/ws-1',
        worktreePath: '/state/ws-1/worktrees/fix-the-parser-ticket-1',
        script: 'setup.sh',
      },
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'worker' },
    );

    expect(env['GIT_CONFIG_KEY_0']).toBe('user.name');
    expect(env['GIT_CONFIG_VALUE_0']).toBe('worker');
    expect(env['GIT_CONFIG_KEY_1']).toBe('core.hooksPath');
    expect(env['GIT_CONFIG_COUNT']).toBe('2');
  });

  it('tells the script where the source and the worktree are', () => {
    const env = worktreeSetupEnv({
      repoRoot: ROOT,
      stateDir: '/state/ws-1',
      worktreePath: '/state/ws-1/worktrees/fix-the-parser-ticket-1',
      script: 'setup.sh',
    });

    expect(env['KIMI_CODE_WORKTREE_SOURCE_DIR']).toBe(ROOT);
    expect(env['KIMI_CODE_WORKTREE_DIR']).toBe('/state/ws-1/worktrees/fix-the-parser-ticket-1');
  });
});

describe('GitWorktreeService cleanup', () => {
  const roots: string[] = [];

  afterEach(async () => {
    while (roots.length > 0) {
      const dir = roots.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  });

  async function tempState(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'superagent-worktree-clean-'));
    roots.push(dir);
    return dir;
  }

  async function linkedCheckout(stateDir: string): Promise<string> {
    const path = join(stateDir, 'worktrees', 'fix-the-parser-ticket-1');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, '.git'), 'gitdir: /repo/.git/worktrees/x\n', 'utf8');
    return path;
  }

  function cleanupRequest(
    stateDir: string,
    ended = true,
  ): SuperAgentWorktreeRequest & { readonly ended: boolean } {
    return { ...request(stateDir), ended };
  }

  it('leaves a worktree whose ticket has not ended', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    const service = new GitWorktreeService(git.run);

    const cleanupResult = await service.cleanup(cleanupRequest(stateDir, false));

    expect(cleanupResult.removed).toBe(false);
    expect(cleanupResult.reason).toBe('not-ended');
    expect(git.calls).toHaveLength(0);
  });

  it('leaves a dirty worktree untouched', async () => {
    const stateDir = await tempState();
    await linkedCheckout(stateDir);
    const git = new FakeGit();
    git.handler = (args) => (args.includes('status') ? result(0, ' M src/parser.ts\n') : result(0));
    const service = new GitWorktreeService(git.run);

    const cleanupResult = await service.cleanup(cleanupRequest(stateDir));

    expect(cleanupResult.removed).toBe(false);
    expect(cleanupResult.reason).toBe('dirty');
    expect(git.calls.some((args) => args.includes('remove'))).toBe(false);
  });

  it('leaves a worktree that has commits beyond its base', async () => {
    const stateDir = await tempState();
    await linkedCheckout(stateDir);
    const git = new FakeGit();
    git.handler = (args) => {
      if (args.includes('status')) return result(0);
      if (args.includes('rev-list')) return result(0, '2\n');
      return result(0);
    };
    const service = new GitWorktreeService(git.run);

    const cleanupResult = await service.cleanup(cleanupRequest(stateDir));

    expect(cleanupResult.removed).toBe(false);
    expect(cleanupResult.reason).toBe('unique-commits');
    expect(git.calls.some((args) => args.includes('remove'))).toBe(false);
  });

  it('removes a clean worktree without unique commits', async () => {
    const stateDir = await tempState();
    const path = await linkedCheckout(stateDir);
    const git = new FakeGit();
    git.handler = (args) => {
      if (args.includes('status')) return result(0);
      if (args.includes('rev-list')) return result(0, '0\n');
      return result(0);
    };
    const service = new GitWorktreeService(git.run);

    const cleanupResult = await service.cleanup(cleanupRequest(stateDir));

    expect(cleanupResult).toEqual({
      path,
      branch: 'agent/fix-the-parser-ticket-1',
      removed: true,
      reason: 'removed',
    });
    expect(git.calls).toContainEqual(['-C', ROOT, 'worktree', 'remove', path]);
  });

  it('skips a worktree that is not on disk', async () => {
    const stateDir = await tempState();
    const git = new FakeGit();
    const service = new GitWorktreeService(git.run);

    const cleanupResult = await service.cleanup(cleanupRequest(stateDir));

    expect(cleanupResult.removed).toBe(false);
    expect(cleanupResult.reason).toBe('missing');
    expect(git.calls).toHaveLength(0);
  });

  it('reports a git failure and leaves the worktree in place', async () => {
    const stateDir = await tempState();
    await linkedCheckout(stateDir);
    const git = new FakeGit();
    git.handler = (args) =>
      args.includes('status') ? result(128, '', 'fatal: not a git repository') : result(0);
    const service = new GitWorktreeService(git.run);

    const cleanupResult = await service.cleanup(cleanupRequest(stateDir));

    expect(cleanupResult.removed).toBe(false);
    expect(cleanupResult.reason).toBe('failed');
    expect(cleanupResult.detail).toContain('fatal: not a git repository');
    expect(git.calls.some((args) => args.includes('remove'))).toBe(false);
  });

  it('cleans a batch one worktree at a time', async () => {
    const stateDir = await tempState();
    await linkedCheckout(stateDir);
    const git = new FakeGit();
    git.handler = (args) => {
      if (args.includes('status')) return result(0);
      if (args.includes('rev-list')) return result(0, '0\n');
      return result(0);
    };
    const service = new GitWorktreeService(git.run);

    const results = await service.cleanupWorktrees([
      cleanupRequest(stateDir),
      { ...cleanupRequest(stateDir, false), ticketId: 'ticket_2' },
    ]);

    expect(results.map((entry) => entry.reason)).toEqual(['removed', 'not-ended']);
  });
});
