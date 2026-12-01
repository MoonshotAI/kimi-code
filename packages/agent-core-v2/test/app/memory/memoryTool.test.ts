import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getLocale, setLocale } from '@moonshot-ai/kimi-i18n';
import { LockFile } from '@moonshot-ai/minidb';

import { legacyProjectIdFromCwd, projectIdFromCwd } from '#/app/memory/memoryPaths';
import { MemoryRepo } from '#/app/memory/memoryRepo';
import { MemoryTool, type MemoryToolInput } from '#/app/memory/tools/memoryTool';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import type { IHostProcessService } from '#/os/interface/hostProcess';

const logStub = { debug() {}, info() {}, warn() {}, error() {} } as never;

const previousLocale = getLocale();
beforeAll(() => setLocale('en'));
afterAll(() => setLocale(previousLocale));

async function run(tool: MemoryTool, args: MemoryToolInput) {
  const execution = await tool.resolveExecution(args);
  if (!('execute' in execution)) throw new Error('expected a runnable execution');
  return execution.execute({} as never);
}

async function makeTool(
  homeDir: string,
  flagOn: boolean,
  repo: MemoryRepo,
  options: { readonly lockWaitMs?: number } = {},
) {
  const puts: { path: string; sha?: string; intent?: string; appliesTo?: readonly string[] }[] = [];
  const entries = new Map<
    string,
    { sha?: string; intent?: string; appliesTo?: readonly string[] }
  >();
  const store = {
    list: async () => [...entries.keys()],
    get: async (path: string) => entries.get(path),
    put: async (entry: {
      path: string;
      sha?: string;
      intent?: string;
      appliesTo?: readonly string[];
    }) => {
      puts.push(entry);
      entries.set(entry.path, entry);
    },
    delete: async (path: string) => {
      entries.delete(path);
    },
    reconcile: async () => {},
  };
  const tool = new MemoryTool(
    store as never,
    { cwd: homeDir } as never,
    { agentId: 'main' } as never,
    { homeDir } as never,
    repo,
    { enabled: () => flagOn } as never,
    new HostProcessService() as unknown as IHostProcessService,
    logStub,
    options,
  );
  return { tool, puts };
}

function makeRepo(homeDir: string) {
  return new MemoryRepo(
    new HostProcessService() as unknown as IHostProcessService,
    { homeDir } as never,
    { debug() {}, warn() {}, error() {}, info() {} } as never,
  );
}

describe('memory tool audit loop', () => {
  describe('over a seeded memory repository', () => {
    let homeDir: string;
    let repo: MemoryRepo;
    let seedSha: string;

    beforeEach(async () => {
      homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
      repo = makeRepo(homeDir);
      const { mkdir, writeFile } = await import('node:fs/promises');
      const memoryDir = join(homeDir, 'memory');
      await mkdir(memoryDir, { recursive: true });
      await writeFile(join(memoryDir, 'seed.md'), '# seed\n', 'utf-8');
      await repo.commit('remember: seed');
      const [seed] = await repo.logCommits(1);
      seedSha = seed!.sha;
    });

    describe('after the first committed write', () => {
      let tool: MemoryTool;
      let puts: Awaited<ReturnType<typeof makeTool>>['puts'];
      let written: Awaited<ReturnType<typeof run>>;

      beforeEach(async () => {
        const made = await makeTool(homeDir, true, repo);
        tool = made.tool;
        puts = made.puts;
        written = await run(tool, {
          action: 'write',
          path: 'note.md',
          scope: 'global',
          content: `# note\n\nderived from ${seedSha}`,
        });
      });

      it('writes, commits, lists and reverts a memory', async () => {
        expect(written.isError).toBeFalsy();
        expect(written.output).toContain('commit:');

        const commits = await repo.logCommits(10);
        expect(commits.some((c) => c.message === 'remember: note')).toBe(true);
        const stored = puts.at(-1);
        expect(stored?.sha).toBe(commits.find((c) => c.message === 'remember: note')?.sha);
        expect(stored?.intent).toBe('note');

        const logged = await run(tool, { action: 'log' });
        expect(logged.output).toContain('remember: note');

        const target = commits.find((c) => c.message === 'remember: note');
        const reverted = await run(tool, { action: 'revert', sha: target!.sha });
        expect(reverted.isError).toBeFalsy();
        const after = await repo.logCommits(10);
        expect(after.some((c) => c.message.startsWith('Revert'))).toBe(true);
        expect(await readFile(join(homeDir, 'memory', 'note.md'), 'utf-8').catch(() => null)).toBeNull();
      });

      it('labels a new entry as remember and an overwrite as update', async () => {
        expect(written.isError).toBeFalsy();
        const revised = await run(tool, {
          action: 'write',
          path: 'note.md',
          scope: 'global',
          content: `# note\n\nderived from ${seedSha}\n\nrevised`,
        });
        expect(revised.isError).toBeFalsy();

        const commits = await repo.logCommits(10);
        expect(commits.some((c) => c.message === 'remember: note')).toBe(true);
        expect(commits.some((c) => c.message === 'update: note')).toBe(true);
      });
    });

    it('skips the commit and reports it when the write lock is held elsewhere', async () => {
      const { mkdir } = await import('node:fs/promises');
      const lockDir = join(homeDir, 'locks');
      await mkdir(lockDir, { recursive: true });
      const lock = new LockFile(join(lockDir, 'memory-write.lock'));
      expect(await lock.acquire()).toBe(true);

      const { tool } = await makeTool(homeDir, true, repo, { lockWaitMs: 0 });
      const result = await run(tool, {
        action: 'write',
        path: 'note.md',
        scope: 'global',
        content: `# note\n\nderived from ${seedSha}`,
      });

      lock.releaseSync();

      expect(result.isError).toBeFalsy();
      expect(result.output).toContain('NOT committed');
      const commits = await repo.logCommits(10);
      expect(commits.some((c) => c.message === 'remember: note')).toBe(false);
    });
  });

  it('refuses a write that references no existing git object', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    const { tool } = await makeTool(homeDir, true, makeRepo(homeDir));
    const result = await run(tool, {
      action: 'write',
      path: 'note.md',
      scope: 'global',
      content: '# note\n\nno reference here',
    });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('must reference an existing git commit sha');
  });

  it('keeps the pre-flag behaviour when the flag is off', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    const repo = makeRepo(homeDir);
    const { tool } = await makeTool(homeDir, false, repo);
    const result = await run(tool, {
      action: 'write',
      path: 'note.md',
      scope: 'global',
      content: '# note\n\nfree prose without any reference',
    });
    expect(result.isError).toBeFalsy();
    expect(result.output).not.toContain('commit:');
    expect(await repo.logCommits(5)).toHaveLength(0);
  });

  it('caps how many candidate references it resolves', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    let spawned = 0;
    const process = {
      spawn: async () => {
        spawned += 1;
        return {
          pid: 1,
          stdin: { end() {} },
          stdout: (async function* () {})(),
          wait: async () => 1,
        };
      },
    } as unknown as IHostProcessService;
    const store = {
      list: async () => [] as string[],
      get: async () => undefined,
      put: async () => {},
      delete: async () => {},
      reconcile: async () => {},
    };
    const tool = new MemoryTool(
      store as never,
      { cwd: homeDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      makeRepo(homeDir),
      { enabled: () => true } as never,
      process,
      logStub,
    );
    const content = Array.from(
      { length: 20 },
      (_, index) => `ref ${'a'.repeat(6)}${index.toString(16).padStart(2, '0')}`,
    ).join('\n');
    const result = await run(tool, { action: 'write', path: 'note.md', scope: 'global', content });
    expect(result.isError).toBe(true);
    expect(spawned).toBeLessThanOrEqual(16);
  });

  it('drains stderr while probing a git object reference', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-stderr-'));
    let stderrDrained = false;
    const process = {
      spawn: async () => ({
        pid: 1,
        exitCode: null,
        stdin: { end() {} },
        stdout: (async function* () {})(),
        stderr: (async function* () {
          yield Buffer.from('fatal: not a git object');
          stderrDrained = true;
        })(),
        wait: async () => {
          if (!stderrDrained) throw new Error('git cannot exit while its stderr pipe is full');
          return 1;
        },
        kill: async () => {},
        dispose: () => {},
      }),
    } as unknown as IHostProcessService;
    const store = {
      list: async () => [] as string[],
      get: async () => undefined,
      put: async () => {},
      delete: async () => {},
      reconcile: async () => {},
    };
    const tool = new MemoryTool(
      store as never,
      { cwd: homeDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      makeRepo(homeDir),
      { enabled: () => true } as never,
      process,
      logStub,
    );

    await run(tool, {
      action: 'write',
      path: 'note.md',
      scope: 'global',
      content: '# note\n\nderived from abc1234',
    });

    expect(stderrDrained).toBe(true);
  });

  it('deletes from the root it writes to, not one derived from the session directory', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    const repo = makeRepo(homeDir);
    const entry = {
      path: 'global/old-note.md',
      scope: 'global' as const,
      scopeId: '',
      type: 'note' as const,
      title: 'old',
      body: '# old',
      fingerprint: 'fp',
      updatedAt: 1,
    };
    const deleted: string[] = [];
    const store = {
      list: async () => [entry.path],
      get: async (p: string) => (p === entry.path ? entry : undefined),
      put: async () => {},
      delete: async (p: string) => {
        deleted.push(p);
      },
      reconcile: async () => {},
    };
    const tool = new MemoryTool(
      store as never,
      { cwd: homeDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      repo,
      { enabled: () => false } as never,
      new HostProcessService() as unknown as IHostProcessService,
      logStub,
    );
    const { mkdir, writeFile } = await import('node:fs/promises');
    const dir = join(homeDir, 'memory', 'global');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'old-note.md'), '# old', 'utf-8');

    const result = await run(tool, { action: 'delete', path: 'global/old-note.md' });

    expect(result.isError).toBeFalsy();
    expect(deleted).toEqual(['global/old-note.md']);
    expect(await readFile(join(dir, 'old-note.md'), 'utf-8').catch(() => null)).toBeNull();
    expect(await repo.logCommits(5)).toHaveLength(0);
  });

  it('moves a bucket written under the old path key onto the repository key', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    const projectDir = await mkdtemp(join(tmpdir(), 'memoryproject-'));
    await mkdir(join(projectDir, '.git'), { recursive: true });
    await writeFile(
      join(projectDir, '.git', 'config'),
      '[remote "origin"]\n\turl = git@example.com:team/repo.git\n',
      'utf-8',
    );
    const legacy = legacyProjectIdFromCwd(projectDir);
    const next = projectIdFromCwd(projectDir);
    expect(legacy).not.toBe(next);

    const legacyDir = join(homeDir, 'memory', 'projects', legacy);
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, 'note.md'), '# note', 'utf-8');

    let reconciled = 0;
    const store = {
      list: async () => [] as string[],
      get: async () => undefined,
      put: async () => {},
      delete: async () => {},
      reconcile: async () => {
        reconciled += 1;
      },
    };
    const tool = new MemoryTool(
      store as never,
      { cwd: projectDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      makeRepo(homeDir),
      { enabled: () => false } as never,
      new HostProcessService() as unknown as IHostProcessService,
      logStub,
    );

    await run(tool, { action: 'list' });

    expect(reconciled).toBe(1);
    expect(await readFile(join(homeDir, 'memory', 'projects', next, 'note.md'), 'utf-8')).toBe(
      '# note',
    );
    expect(await readFile(join(legacyDir, 'note.md'), 'utf-8').catch(() => null)).toBeNull();
  });

  it('commits the deletion as forget when the flag is on', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    const repo = makeRepo(homeDir);
    const entry = {
      path: 'global/note.md',
      scope: 'global' as const,
      scopeId: '',
      type: 'note' as const,
      title: 'note',
      body: '# note',
      fingerprint: 'fp',
      updatedAt: 1,
    };
    const deleted: string[] = [];
    const store = {
      list: async () => [entry.path],
      get: async (p: string) => (p === entry.path ? entry : undefined),
      put: async () => {},
      delete: async (p: string) => {
        deleted.push(p);
      },
      reconcile: async () => {},
    };
    const tool = new MemoryTool(
      store as never,
      { cwd: homeDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      repo,
      { enabled: () => true } as never,
      new HostProcessService() as unknown as IHostProcessService,
      logStub,
    );
    const { mkdir, writeFile } = await import('node:fs/promises');
    const dir = join(homeDir, 'memory', 'global');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'note.md'), '# note', 'utf-8');
    await repo.commit('remember: note');

    const result = await run(tool, { action: 'delete', path: 'global/note.md' });

    expect(result.isError).toBeFalsy();
    expect(deleted).toEqual(['global/note.md']);
    const commits = await repo.logCommits(5);
    expect(commits.some((c) => c.message === 'forget: note')).toBe(true);
  });

  it('reports a deletion that could not be committed', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-'));
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(homeDir, 'memory'), 'not a directory', 'utf-8');
    const entry = {
      path: 'global/note.md',
      scope: 'global' as const,
      scopeId: '',
      type: 'note' as const,
      title: 'note',
      body: '# note',
      fingerprint: 'fp',
      updatedAt: 1,
    };
    const store = {
      list: async () => [entry.path],
      get: async (p: string) => (p === entry.path ? entry : undefined),
      put: async () => {},
      delete: async () => {},
      reconcile: async () => {},
    };
    const tool = new MemoryTool(
      store as never,
      { cwd: homeDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      makeRepo(homeDir),
      { enabled: () => true } as never,
      new HostProcessService() as unknown as IHostProcessService,
      logStub,
    );

    const result = await run(tool, { action: 'delete', path: 'global/note.md' });

    expect(result.isError).toBeFalsy();
    expect(result.output).toContain('not committed');
  });
});

describe('memory tool reference probes', () => {
  it('disposes every git process spawned to probe a commit reference', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'memorytool-probe-'));
    let spawned = 0;
    let disposed = 0;
    const probeProcess = {
      spawn: () => {
        spawned += 1;
        return Promise.resolve({
          pid: 1,
          exitCode: null,
          stdin: { end() {} },
          stdout: (async function* () {})(),
          stderr: (async function* () {})(),
          wait: () => Promise.resolve(1),
          kill: async () => {},
          dispose: () => {
            disposed += 1;
          },
        });
      },
    } as unknown as IHostProcessService;
    const tool = new MemoryTool(
      {
        list: () => Promise.resolve([]),
        get: () => Promise.resolve(),
        put: async () => {},
        delete: async () => {},
        reconcile: async () => {},
      } as never,
      { cwd: homeDir } as never,
      { agentId: 'main' } as never,
      { homeDir } as never,
      makeRepo(homeDir),
      { enabled: () => true } as never,
      probeProcess,
      logStub,
    );

    const result = await run(tool, {
      action: 'write',
      path: 'note.md',
      scope: 'global',
      content: 'derived from abcdef1',
    });

    expect(result.isError).toBe(true);
    expect(spawned).toBeGreaterThan(0);
    expect(disposed).toBe(spawned);
  });
});
