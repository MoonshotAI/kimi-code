import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  environmentGitRunner,
  ProjectClones,
  type GitInvocation,
  type GitRunner,
} from '#/features/project/clone/projectCloneService';

import { createTestRepo, git, localEnvironments, type TestRepo } from '../worktree/gitRepo';

describe('project clones', () => {
  let env: TestRepo;
  let parent: string;
  let recordsDir: string;
  let source: string;
  const realGit = environmentGitRunner(localEnvironments());

  beforeEach(() => {
    env = createTestRepo();
    git(env.repo, 'branch', 'next');
    parent = join(env.root, 'Developer');
    recordsDir = join(env.home, 'project-clones');
    mkdirSync(parent);
    source = pathToFileURL(env.repo).href;
  });

  afterEach(() => env.dispose());

  function clones(runGit: GitRunner = realGit, extra: Partial<ConstructorParameters<typeof ProjectClones>[0]> = {}): ProjectClones {
    return new ProjectClones({ recordsDir, workDir: env.home, runGit, allowFileProtocol: true, ...extra });
  }

  /** Leaves only the folders a person would see, and no records. */
  function leftovers(): { folders: string[]; records: string[] } {
    return {
      folders: readdirSync(parent),
      records: existsSync(recordsDir) ? readdirSync(recordsDir) : [],
    };
  }

  it('checks an address, then clones into a new folder and leaves nothing else', async () => {
    const service = clones();
    const check = await service.check({ address: source, parent });
    expect(check).toMatchObject({
      status: 'found',
      defaultBranch: 'main',
      branch: 'main',
      branches: ['main', 'next'],
      target: { parent, name: 'repo', path: join(parent, 'repo'), renamed: false },
    });

    const started = await service.start({ address: source, parent, branch: 'next' });
    expect(started).toMatchObject({ status: 'cloning', path: join(parent, 'repo') });
    const done = await service.settled(started.id);
    expect(done).toMatchObject({ status: 'done', percent: 100, path: join(parent, 'repo'), branch: 'next' });
    expect(git(join(parent, 'repo'), 'branch', '--show-current')).toBe('next');
    expect(readFileSync(join(parent, 'repo', 'README.md'), 'utf8')).toBe('hello\n');
    expect(leftovers()).toEqual({ folders: ['repo'], records: [] });
  });

  it('uses the next free name when the name is taken, and offers a folder that already is this repository', async () => {
    mkdirSync(join(parent, 'repo'));
    writeFileSync(join(parent, 'repo', 'notes.txt'), 'mine');
    const service = clones();
    expect((await service.check({ address: source, parent })).target).toMatchObject({ name: 'repo-2', renamed: true });
    const first = await service.settled((await service.start({ address: source, parent })).id);
    expect(first.path).toBe(join(parent, 'repo-2'));
    expect(readFileSync(join(parent, 'repo', 'notes.txt'), 'utf8')).toBe('mine');

    const again = await service.check({ address: source, parent: env.home, knownFolders: [join(parent, 'repo'), first.path] });
    expect(again.existingFolder).toBe(first.path);
  });

  it('cancels: stops git and removes the unfinished copy', async () => {
    let began!: () => void;
    const running = new Promise<void>((resolve) => {
      began = resolve;
    });
    const slow: GitRunner = async (invocation) => {
      if (invocation.args.includes('clone')) {
        const target = invocation.args.at(-1)!;
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, 'half'), 'x');
        invocation.onOutput?.('Receiving objects:  31% (31/100), 1.00 MiB | 1 MiB/s\r');
        began();
        await new Promise<void>((resolve) => invocation.signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { exitCode: -1, stdout: '', stderr: '' };
      }
      return realGit(invocation);
    };
    const service = clones(slow);
    const started = await service.start({ address: source, parent });
    await running;
    expect(service.get(started.id)).toMatchObject({ status: 'cloning', phase: 'downloading', receivedBytes: 1024 ** 2 });
    expect(leftovers().records).toHaveLength(1);
    expect(await service.cancel(started.id)).toMatchObject({ status: 'cancelled' });
    expect(leftovers()).toEqual({ folders: [], records: [] });
  });

  it('cancels a clone nobody asks about any more', async () => {
    let now = 1_000;
    let began!: () => void;
    const running = new Promise<void>((resolve) => {
      began = resolve;
    });
    const slow: GitRunner = async (invocation) => {
      if (!invocation.args.includes('clone')) return realGit(invocation);
      began();
      await new Promise<void>((resolve) => invocation.signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { exitCode: -1, stdout: '', stderr: '' };
    };
    const service = clones(slow, { now: () => now, abandonAfterMs: 60_000 });
    const started = await service.start({ address: source, parent });
    await running;
    now += 30_000;
    service.get(started.id);
    now += 59_000;
    service.sweep();
    expect(service.get(started.id).status).toBe('cloning');
    now += 61_000;
    service.sweep();
    expect(await service.settled(started.id)).toMatchObject({ status: 'cancelled' });
    expect(leftovers()).toEqual({ folders: [], records: [] });
  });

  it.each([
    ["fatal: unable to access 'https://x/': Could not resolve host: x", 'offline'],
    ['error: unable to write file a: No space left on device\nfatal: cannot create', 'disk_full'],
    ['remote: Repository not found.\nfatal: repository not found', 'access'],
  ])('fails plainly and removes the partial copy: %s', async (stderr, reason) => {
    const failing: GitRunner = async (invocation) => {
      if (!invocation.args.includes('clone')) return realGit(invocation);
      const target = invocation.args.at(-1)!;
      mkdirSync(join(target, '.git'), { recursive: true });
      return { exitCode: 128, stdout: '', stderr };
    };
    const service = clones(failing);
    const done = await service.settled((await service.start({ address: source, parent })).id);
    expect(done).toMatchObject({ status: 'failed', failure: { reason } });
    expect(leftovers()).toEqual({ folders: [], records: [] });
  });

  it('says why an address cannot be opened, with the sign-in command', async () => {
    const denied: GitRunner = async (invocation) =>
      invocation.args.includes('ls-remote')
        ? { exitCode: 128, stdout: '', stderr: 'remote: Repository not found.\nfatal: repository not found' }
        : realGit(invocation);
    const check = await clones(denied).check({ address: 'octocat/Hello-World', parent });
    expect(check).toMatchObject({
      status: 'failed',
      repository: { host: 'github.com', path: 'octocat/Hello-World' },
      failure: { reason: 'access', command: 'gh auth login' },
      target: { name: 'Hello-World' },
    });
  });

  it('runs git without a shell, with only the allowed transports and no prompts', async () => {
    const seen: GitInvocation[] = [];
    const record: GitRunner = async (invocation) => {
      seen.push(invocation);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const service = new ProjectClones({ recordsDir, workDir: env.home, runGit: record });
    expect(await service.check({ address: source, parent })).toEqual({ status: 'invalid', branches: [] });
    expect(await service.check({ address: 'ext::sh -c touch% /tmp/x', parent })).toEqual({ status: 'invalid', branches: [] });
    await expect(service.start({ address: '-uevil/name', parent })).rejects.toThrow(/address/);
    await expect(service.start({ address: 'octocat/Hello-World', parent, branch: '--upload-pack=x' })).rejects.toThrow(/branch/);
    expect(seen).toEqual([]);

    await service.check({ address: 'octocat/Hello-World', parent });
    const lsRemote = seen.find((invocation) => invocation.args.includes('ls-remote'))!;
    const at = lsRemote.args.indexOf('--');
    expect(lsRemote.args[at + 1]).toBe('https://github.com/octocat/Hello-World.git');
    expect(lsRemote.env).toMatchObject({
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      LC_ALL: 'C',
      GIT_ALLOW_PROTOCOL: 'https:http:ssh:git',
    });
  });

  it('after a crash removes only unfinished copies it can identify', async () => {
    mkdirSync(recordsDir, { recursive: true });
    const ours = join(parent, '.repo.cloning-aaaaaaaa');
    const notOurs = join(parent, '.other.cloning-bbbbbbbb');
    mkdirSync(join(ours, 'repo'), { recursive: true });
    writeFileSync(join(ours, '.tower-clone'), 'aaaaaaaa-1');
    mkdirSync(notOurs);
    writeFileSync(join(notOurs, 'keep'), 'x');
    const dead = { pid: 2 ** 22 + 7, hostname: undefined, startedAt: 1 };
    writeFileSync(join(recordsDir, 'aaaaaaaa-1.json'), JSON.stringify({ id: 'aaaaaaaa-1', temp: ours, path: join(parent, 'repo'), ...dead }));
    writeFileSync(join(recordsDir, 'bbbbbbbb-1.json'), JSON.stringify({ id: 'bbbbbbbb-1', temp: notOurs, path: join(parent, 'other'), ...dead }));

    await clones().recover();
    expect(leftovers()).toEqual({ folders: ['.other.cloning-bbbbbbbb'], records: [] });
  });
});
