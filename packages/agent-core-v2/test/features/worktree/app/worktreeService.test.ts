import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Error2 } from '#/_base/errors/errors';
import { currentProcessLiveness } from '#/_base/utils/processLiveness';
import { encodeWorkDirKey, toAbsoluteDir } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { ILogService } from '#/_base/log/log';
import { locateCheckout } from '#/app/git/workTree';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { ISessionPresence, SESSION_PRESENCE_DIR } from '#/app/sessionPresence/sessionPresence';
import { SessionPresenceService } from '#/app/sessionPresence/sessionPresenceService';
import type { TelemetryProperties } from '#/app/telemetry/context';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { projectPersistenceScope, sessionDirOf } from '#/project/sessionLifecycle/internal/addressing';
import {
  IWorktreeService,
  type CreateWorktreeInput,
  type CreatedWorktree,
  type RemoveWorktreeInput,
  type WorktreeCreateEvent,
} from '#/features/worktree/app/worktree';
import { generateWorktreeName, normalizeWorktreeName } from '#/features/worktree/app/worktreeName';
import { WorktreeService } from '#/features/worktree/app/worktreeService';
import type { Environment } from '#/environment/environment';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';

const isWindows = process.platform === 'win32';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
}

function commitFile(dir: string, file: string, content: string): string {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), content);
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-q', '-m', `add ${file}`);
  return git(dir, 'rev-parse', 'HEAD');
}

function registeredPaths(repo: string): string[] {
  return git(repo, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

function branches(repo: string): string[] {
  return git(repo, 'branch', '--format=%(refname:short)').split('\n').filter((name) => name !== '');
}

async function failure(promise: Promise<unknown>): Promise<Error2> {
  const outcome = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(outcome instanceof Error2)) throw new Error(`expected an Error2 rejection, got ${String(outcome)}`);
  return outcome;
}

describe('worktree names', () => {
  it('generates <MMDD>-<4 random characters> from the local date', () => {
    const name = generateWorktreeName(new Date(2026, 0, 5, 23, 59));
    expect(name).toMatch(/^0105-[a-z0-9]{4}$/);
  });

  it('lowercases a valid name and keeps it otherwise unchanged', () => {
    expect(normalizeWorktreeName('Fix_Login-1')).toBe('fix_login-1');
    expect(normalizeWorktreeName('  release-1.2 ')).toBe('release-1.2');
    expect(normalizeWorktreeName('config')).toBe('config');
    expect(normalizeWorktreeName('com10')).toBe('com10');
  });

  it.each([
    ['feat/login', 'slash'],
    ['feat\\login', 'slash'],
    ['a b', 'chars'],
    ['中文', 'chars'],
    ['-a', 'edge'],
    ['a.', 'edge'],
    ['a..b', 'dots'],
    ['a'.repeat(65), 'length'],
    ['con', 'reserved'],
    ['NUL', 'reserved'],
    ['aux', 'reserved'],
    ['prn', 'reserved'],
    ['com1', 'reserved'],
    ['lpt9', 'reserved'],
    ['con.txt', 'reserved'],
  ])('rejects %j with reason %s', (input, reason) => {
    let thrown: unknown;
    try {
      normalizeWorktreeName(input);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error2);
    expect((thrown as Error2).code).toBe('worktree.invalid_name');
    expect((thrown as Error2).details?.['reason']).toBe(reason);
  });

  it('explains that -w names the directory, not the branch', () => {
    expect(() => normalizeWorktreeName('feat/login')).toThrow(/not a branch/);
  });
});

describe('WorktreeService', () => {
  let root: string;
  let home: string;
  let repo: string;
  let realRepo: string;
  let disposables: DisposableStore;
  let service: IWorktreeService;
  let presence: ISessionPresence;
  let indexed: SessionSummary[];
  let peekImplicitError: Error | undefined;
  let telemetryRecords: { event: string; properties: Record<string, unknown> }[];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'worktree-service-'));
    home = join(root, 'home');
    repo = join(root, 'repo');
    initRepo(repo);
    commitFile(repo, 'README.md', 'hello\n');
    realRepo = realpathSync(repo);
    indexed = [];
    peekImplicitError = undefined;
    telemetryRecords = [];
    const telemetry: ITelemetryService = {
      ...noopTelemetryService,
      track2: (event, properties) => {
        telemetryRecords.push({ event, properties: { ...(properties as TelemetryProperties | undefined) } });
      },
    };

    disposables = new DisposableStore();
    const processService = new HostProcessService();
    const environment = {
      process: processService,
    } as unknown as Environment;
    const lease = { environment, track: <T>(resource: T): T => resource, dispose: () => {} };
    const hostFs = new HostFileSystem();
    const ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IHostFileSystem, hostFs);
        reg.defineInstance(ITelemetryService, telemetry);
        reg.definePartialInstance(IProjectService, {
          peekImplicit: async (dir: string) => {
            if (peekImplicitError !== undefined) throw peekImplicitError;
            const abs = toAbsoluteDir(dir);
            const located = abs === undefined ? undefined : await locateCheckout(hostFs, abs);
            const projectRoot = located?.kind === 'grouped' ? located.canonicalMainDir : dir;
            return { id: encodeWorkDirKey(projectRoot), root: projectRoot };
          },
        });
        reg.definePartialInstance(IEnvironmentService, {
          _serviceBrand: undefined,
          ready: Promise.resolve(),
          inspect: () => environment,
          acquire: () => lease,
          acquireWhenReady: async () => lease,
        });
        reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
        reg.definePartialInstance(ISessionIndex, { listRecent: async () => ({ items: indexed }) });
        reg.definePartialInstance(ILogService, { warn: () => {} });
        reg.define(ISessionPresence, SessionPresenceService);
        reg.define(IWorktreeService, WorktreeService);
      },
    });
    service = ix.get(IWorktreeService);
    presence = ix.get(ISessionPresence);
  });

  afterEach(() => {
    disposables.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  function kimiDir(): string {
    return join(realpathSync(root), 'home', 'worktrees', encodeWorkDirKey(realRepo));
  }

  function create(input: Partial<CreateWorktreeInput> = {}): Promise<CreatedWorktree> {
    return service.create({ cwd: repo, ...input });
  }

  describe('worktrees of a project', () => {
    function writeProject(id: string, worktrees: readonly Record<string, unknown>[] | string): void {
      const dir = join(home, 'projects', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'project.json'), JSON.stringify({ id, name: 'Demo', workspacePath: realRepo }));
      const content = typeof worktrees === 'string' ? worktrees : JSON.stringify({ version: 1, worktrees });
      writeFileSync(join(dir, 'worktrees.json'), content);
    }

    function removal(path: string, ownerProjectId?: string): Promise<unknown> {
      return service.remove({
        repoRoot: realRepo,
        path,
        deleteBranch: false,
        discard: 'all',
        force: true,
        ...(ownerProjectId === undefined ? {} : { ownerProjectId }),
      });
    }

    it('refuses to remove one, even by force, unless the project itself asks', async () => {
      const { worktree } = await create({ name: 'owned' });
      writeProject('demo', [{ id: 'wt-1', path: worktree.path, repoRoot: realRepo, state: 'in_use' }]);

      const refused = await failure(removal(worktree.path));
      expect(refused.code).toBe('project.worktree_owned');
      expect(refused.details).toMatchObject({ projectId: 'demo', projectName: 'Demo' });
      expect((await failure(removal(worktree.path, 'other'))).code).toBe('project.worktree_owned');
      expect(existsSync(worktree.path)).toBe(true);

      await removal(worktree.path, 'demo');
      expect(existsSync(worktree.path)).toBe(false);
    });

    it('refuses every worktree of a repository whose project file cannot be read', async () => {
      const { worktree } = await create({ name: 'unknown' });
      writeProject('demo', '{ broken');
      expect((await failure(removal(worktree.path))).code).toBe('project.worktree_owned');
      expect(existsSync(worktree.path)).toBe(true);
    });

    it('removes ordinary worktrees and leftovers of a deleted project', async () => {
      const ordinary = await create({ name: 'ordinary' });
      const leftover = await create({ name: 'leftover' });
      writeProject('demo', []);
      mkdirSync(join(home, 'projects', '.deleted'), { recursive: true });
      writeFileSync(
        join(home, 'projects', '.deleted', 'gone-worktrees.json'),
        JSON.stringify({
          version: 1,
          worktrees: [{ id: 'wt-2', path: leftover.worktree.path, repoRoot: realRepo, state: 'kept' }],
        }),
      );
      await removal(ordinary.worktree.path);
      await removal(leftover.worktree.path);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });
  });

  it('creates a worktree in a folder of its own choice', async () => {
    const dir = join(realpathSync(root), 'custom', 'place');
    const created = await create({ name: 'elsewhere', dir });
    expect(created.worktree).toMatchObject({ path: slashPathOf(join(dir, 'elsewhere')), managed: false });
    expect(registeredPaths(repo)).toContain(slashPathOf(join(dir, 'elsewhere')));
  });

  describe('create', () => {
    it('creates a detached checkout of the source HEAD without a new branch', async () => {
      const events: WorktreeCreateEvent[] = [];
      const head = git(repo, 'rev-parse', 'HEAD');

      const created = await service.create({ cwd: repo, name: 'fix-login' }, { onEvent: (event) => events.push(event) });

      const path = join(kimiDir(), 'fix-login');
      expect(created.worktree).toEqual({
        path: slashPathOf(path),
        name: 'fix-login',
        head,
        branch: undefined,
        missing: false,
        managed: true,
      });
      expect(created.repoRoot).toBe(slashPathOf(realRepo));
      expect(created.sourceRoot).toBe(slashPathOf(realRepo));
      expect(created.cwd).toBe(slashPathOf(path));
      expect(created.cwdFallback).toBe(false);
      expect(created.sourceDirty).toBe(false);
      expect(git(path, 'rev-parse', 'HEAD')).toBe(head);
      expect(() => git(path, 'symbolic-ref', '-q', 'HEAD')).toThrow();
      expect(branches(repo)).toEqual(['main']);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo), slashPathOf(path)]);
      expect(events.filter((event) => event.type === 'step')).toEqual(
        (['check', 'add', 'include'] as const).flatMap((step) => [
          { type: 'step', step, status: 'started' },
          { type: 'step', step, status: 'finished' },
        ]),
      );
      expect(
        events.some((event) => event.type === 'output' && event.step === 'add' && event.text.includes('HEAD is now at')),
      ).toBe(true);
      const planned = events.findIndex((event) => event.type === 'planned');
      expect(events[planned]).toEqual({ type: 'planned', name: 'fix-login', path: slashPathOf(path), head });
      expect(events[planned - 1]).toEqual({ type: 'step', step: 'check', status: 'finished' });
      expect(events[planned + 1]).toEqual({ type: 'step', step: 'add', status: 'started' });
    });

    it('reports the generated name before creating the checkout', async () => {
      const events: WorktreeCreateEvent[] = [];

      const created = await service.create({ cwd: repo }, { onEvent: (event) => events.push(event) });

      expect(events.filter((event) => event.type === 'planned')).toEqual([
        { type: 'planned', name: created.worktree.name, path: created.worktree.path, head: created.worktree.head },
      ]);
    });

    it('generates a name when none is given', async () => {
      const blank = await create({ name: '  ' });
      const omitted = await create();

      for (const created of [blank, omitted]) {
        expect(created.worktree.name).toMatch(/^\d{4}-[a-z0-9]{4}$/);
        expect(existsSync(created.worktree.path)).toBe(true);
      }
      expect(blank.worktree.name).not.toBe(omitted.worktree.name);
    });

    it('starts from a tag passed as base', async () => {
      const tagged = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'tag', 'v1');
      commitFile(repo, 'later.txt', 'later\n');

      const created = await create({ name: 'from-tag', base: 'v1' });

      expect(git(created.worktree.path, 'rev-parse', 'HEAD')).toBe(tagged);
      expect(existsSync(join(created.worktree.path, 'later.txt'))).toBe(false);
    });

    it('accepts the name of the branch checked out in the main checkout', async () => {
      const created = await create({ name: 'main' });

      expect(created.worktree.path).toBe(slashPathOf(join(kimiDir(), 'main')));
      expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    });

    it('reports an unknown base', async () => {
      const error = await failure(create({ name: 'x', base: 'no-such-ref' }));
      expect(error.code).toBe('worktree.base_not_found');
    });

    it('refuses a name already used by a directory or a registration', async () => {
      const first = await create({ name: 'dup' });
      writeFileSync(join(first.worktree.path, 'work.txt'), 'keep me\n');

      const again = await failure(create({ name: 'DUP' }));
      expect(again.code).toBe('worktree.already_exists');
      expect(again.details?.['path']).toBe(first.worktree.path);
      expect(readFileSync(join(first.worktree.path, 'work.txt'), 'utf8')).toBe('keep me\n');

      const gone = await create({ name: 'gone' });
      rmSync(gone.worktree.path, { recursive: true, force: true });
      const stale = await failure(create({ name: 'gone' }));
      expect(stale.code).toBe('worktree.already_exists');
      expect(stale.details?.['path']).toBe(gone.worktree.path);
      expect(registeredPaths(repo)).toContain(gone.worktree.path);
      expect(existsSync(gone.worktree.path)).toBe(false);
    });

    it('rejects an invalid name before touching the disk', async () => {
      const error = await failure(create({ name: 'feat/login' }));
      expect(error.code).toBe('worktree.invalid_name');
      expect(error.details?.['reason']).toBe('slash');
      expect(existsSync(join(home, 'worktrees'))).toBe(false);
    });

    describe('refuses sources without a usable repository', () => {
      it('outside git', async () => {
        const plain = join(root, 'plain');
        mkdirSync(plain);
        expect((await failure(service.create({ cwd: plain }))).code).toBe('worktree.not_git_repo');
        expect(existsSync(join(home, 'worktrees'))).toBe(false);
      });

      it('in a repository without commits', async () => {
        const empty = join(root, 'empty');
        initRepo(empty);
        expect((await failure(service.create({ cwd: empty }))).code).toBe('worktree.no_commits');
        expect(existsSync(join(home, 'worktrees'))).toBe(false);
      });

      it('in a bare repository root', async () => {
        const bare = join(root, 'bare.git');
        git(root, 'clone', '-q', '--bare', repo, bare);

        expect((await failure(service.create({ cwd: bare }))).code).toBe('worktree.not_git_repo');
        expect(existsSync(join(home, 'worktrees'))).toBe(false);
      });

      it('propagates git_failed when git worktree list fails inside a repository', async () => {
        writeFileSync(join(repo, '.git', 'config'), '[broken\n');

        const error = await failure(service.list(repo));
        expect(error.code).toBe('worktree.git_failed');
      });
    });

    describe('supports additional git repository layouts', () => {
      it('creates, lists, and removes worktrees from a bare repository linked worktree', async () => {
        const bare = join(root, 'bare.git');
        git(root, 'clone', '-q', '--bare', repo, bare);
        const realBare = realpathSync(bare);
        const linked = join(root, 'bare-linked');
        git(bare, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');

        const created = await service.create({ cwd: linked, name: 'from-bare' });
        expect(created.repoRoot).toBe(slashPathOf(realBare));
        expect(created.sourceRoot).toBe(slashPathOf(realpathSync(linked)));

        const listing = await service.list(created.worktree.path);
        expect(listing.repoRoot).toBe(slashPathOf(realBare));
        expect(listing.currentCheckoutRoot).toBe(created.worktree.path);
        expect(listing.bare).toBe(true);
        expect(listing.repoBranch).toBeUndefined();
        expect(listing.repoHead).toBeUndefined();
        expect(listing.worktrees.map(({ name, managed }) => ({ name, managed }))).toEqual([
          { name: 'from-bare', managed: true },
          { name: 'bare-linked', managed: false },
        ]);

        const check = await service.inspectRemoval({ repoRoot: realBare, path: created.worktree.path, deleteBranch: false });
        expect(check.uncommittedFiles).toBe(0);
        await service.remove({
          repoRoot: realBare,
          path: created.worktree.path,
          deleteBranch: false,
          discard: { uncommittedFiles: 0, uniqueCommits: 0 },
        });
        expect(existsSync(created.worktree.path)).toBe(false);
      });

      it('creates, lists, and removes worktrees from a git submodule', async () => {
        const superproject = join(root, 'super');
        initRepo(superproject);
        commitFile(superproject, 'README.md', 'super\n');
        git(superproject, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', repo, 'sub');
        const sub = join(superproject, 'sub');
        const realSub = realpathSync(sub);

        const created = await service.create({ cwd: sub, name: 'sub-wt' });
        expect(created.repoRoot).toBe(slashPathOf(realSub));
        expect(created.sourceRoot).toBe(slashPathOf(realSub));

        const listing = await service.list(created.worktree.path);
        expect(listing.repoRoot).toBe(slashPathOf(realSub));
        expect(listing.bare).toBe(false);
        expect(listing.worktrees.map((worktree) => worktree.name)).toEqual(['sub-wt']);

        await service.remove({
          repoRoot: realSub,
          path: created.worktree.path,
          deleteBranch: false,
          discard: { uncommittedFiles: 0, uniqueCommits: 0 },
        });
        expect(existsSync(created.worktree.path)).toBe(false);
      });

      it('creates, lists, and removes worktrees from a separate-git-dir checkout with core.worktree', async () => {
        const separateGit = join(root, 'separate.git');
        const separateCheckout = join(root, 'separate-checkout');
        git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', separateGit, separateCheckout);
        git(separateCheckout, 'config', 'user.email', 'test@example.com');
        git(separateCheckout, 'config', 'user.name', 'Test');
        git(separateCheckout, 'config', 'commit.gpgsign', 'false');
        git(separateCheckout, 'config', 'core.worktree', realpathSync(separateCheckout));
        commitFile(separateCheckout, 'README.md', 'separate\n');
        const realSeparate = realpathSync(separateCheckout);

        const created = await service.create({ cwd: separateCheckout, name: 'sep-wt' });
        expect(created.repoRoot).toBe(slashPathOf(realSeparate));

        const listing = await service.list(created.worktree.path);
        expect(listing.repoRoot).toBe(slashPathOf(realSeparate));
        expect(listing.bare).toBe(false);
        expect(listing.worktrees.map((worktree) => worktree.name)).toEqual(['sep-wt']);

        await service.remove({
          repoRoot: realSeparate,
          path: created.worktree.path,
          deleteBranch: false,
          discard: { uncommittedFiles: 0, uniqueCommits: 0 },
        });
        expect(existsSync(created.worktree.path)).toBe(false);
      });
    });

    it('maps the starting subdirectory into the worktree and falls back to the root', async () => {
      commitFile(repo, 'packages/foo/index.ts', 'export {};\n');
      mkdirSync(join(repo, 'scratch', 'deep'), { recursive: true });

      const mapped = await create({ name: 'mapped', cwd: join(repo, 'packages', 'foo') });
      expect(mapped.cwd).toBe(slashPathOf(join(mapped.worktree.path, 'packages', 'foo')));
      expect(mapped.cwdFallback).toBe(false);

      const fallback = await create({ name: 'fallback', cwd: join(repo, 'scratch', 'deep') });
      expect(fallback.cwd).toBe(fallback.worktree.path);
      expect(fallback.cwdFallback).toBe(true);

      commitFile(repo, '..cache/data.txt', 'ok\n');
      const dotdot = await create({ name: 'dotdot', cwd: join(repo, '..cache') });
      expect(dotdot.cwd).toBe(slashPathOf(join(dotdot.worktree.path, '..cache')));
      expect(dotdot.cwdFallback).toBe(false);
    });

    it('copies ignored files listed in .worktreeinclude and nothing else', async () => {
      commitFile(repo, '.gitignore', '.env\nconfig/*.local\nlinked.env\n');
      commitFile(repo, 'tracked.txt', 'committed\n');
      writeFileSync(join(repo, '.worktreeinclude'), '# local secrets\n.env\nconfig/*.local\nlinked.env\ntracked.txt\nloose.txt\n');
      writeFileSync(join(repo, '.env'), 'SECRET=1\n');
      chmodSync(join(repo, '.env'), 0o640);
      mkdirSync(join(repo, 'config'));
      writeFileSync(join(repo, 'config', 'app.local'), 'local\n');
      symlinkSync('.env', join(repo, 'linked.env'));
      writeFileSync(join(repo, 'tracked.txt'), 'edited in source\n');
      writeFileSync(join(repo, 'loose.txt'), 'untracked, not ignored\n');

      const created = await create({ name: 'with-env' });

      const wt = created.worktree.path;
      expect(created.copiedFiles.toSorted()).toEqual(['.env', 'config/app.local']);
      expect(readFileSync(join(wt, '.env'), 'utf8')).toBe('SECRET=1\n');
      expect(statSync(join(wt, '.env')).mode & 0o777).toBe(isWindows ? 0o666 : 0o640);
      expect(readFileSync(join(wt, 'config', 'app.local'), 'utf8')).toBe('local\n');
      expect(existsSync(join(wt, 'linked.env'))).toBe(false);
      expect(existsSync(join(wt, 'loose.txt'))).toBe(false);
      expect(readFileSync(join(wt, 'tracked.txt'), 'utf8')).toBe('committed\n');
    });

    it('reports uncommitted source changes without carrying them over', async () => {
      commitFile(repo, 'tracked.txt', 'committed\n');
      writeFileSync(join(repo, 'tracked.txt'), 'edited\n');
      writeFileSync(join(repo, 'new.txt'), 'new\n');
      const before = git(repo, 'status', '--porcelain');

      const created = await create({ name: 'dirty' });

      expect(created.sourceDirty).toBe(true);
      expect(git(repo, 'status', '--porcelain')).toBe(before);
      expect(readFileSync(join(created.worktree.path, 'tracked.txt'), 'utf8')).toBe('committed\n');
      expect(existsSync(join(created.worktree.path, 'new.txt'))).toBe(false);
    });

    it('does not execute .kimi-code/worktree-setup.sh while still copying .worktreeinclude files', async () => {
      commitFile(repo, '.gitignore', '.env\n');
      commitFile(repo, '.kimi-code/worktree-setup.sh', 'touch ran-committed\n');
      writeFileSync(join(repo, '.worktreeinclude'), '.env\n');
      writeFileSync(join(repo, '.env'), 'SECRET=1\n');

      const fromCommitted = await create({ name: 'ignores-committed-script' });
      expect(fromCommitted.copiedFiles).toEqual(['.env']);
      expect(readFileSync(join(fromCommitted.worktree.path, '.env'), 'utf8')).toBe('SECRET=1\n');
      expect(existsSync(join(fromCommitted.worktree.path, 'ran-committed'))).toBe(false);

      const beforeScript = git(repo, 'rev-parse', 'HEAD~1');
      writeFileSync(join(repo, '.kimi-code', 'worktree-setup.sh'), 'touch ran-uncommitted\n');
      const fromUncommitted = await create({ name: 'ignores-uncommitted-script', base: beforeScript });
      expect(fromUncommitted.copiedFiles).toEqual(['.env']);
      expect(readFileSync(join(fromUncommitted.worktree.path, '.env'), 'utf8')).toBe('SECRET=1\n');
      expect(existsSync(join(fromUncommitted.worktree.path, 'ran-uncommitted'))).toBe(false);
    });

    it('creates the requested branch', async () => {
      const created = await create({ name: 'desk', branch: 'desk-branch' });

      expect(created.worktree.branch).toBe('desk-branch');
      expect(git(created.worktree.path, 'symbolic-ref', '--short', 'HEAD')).toBe('desk-branch');
      expect(branches(repo)).toEqual(['desk-branch', 'main']);
    });

    it('runs post-checkout hooks with HEAD attached to the requested branch', async () => {
      const hook = join(repo, '.git', 'hooks', 'post-checkout');
      writeFileSync(hook, '#!/bin/sh\ngit symbolic-ref -q HEAD > "$PWD/.hook-head"\n');
      chmodSync(hook, 0o755);

      const created = await create({ name: 'hooked', branch: 'feat-hooked' });

      expect(readFileSync(join(created.worktree.path, '.hook-head'), 'utf8').trim()).toBe('refs/heads/feat-hooked');
    });

    it('reports sourceDirty when status.showUntrackedFiles is no and an untracked file exists', async () => {
      git(repo, 'config', 'status.showUntrackedFiles', 'no');
      writeFileSync(join(repo, 'untracked.txt'), 'draft\n');

      const created = await create({ name: 'dirty-untracked' });

      expect(created.sourceDirty).toBe(true);
    });

    it('cleans up the directory, registration and new branch when git fails', async () => {
      const hook = join(repo, '.git', 'hooks', 'post-checkout');
      writeFileSync(hook, '#!/bin/sh\necho hook refused >&2\nexit 3\n');
      chmodSync(hook, 0o755);
      const outputs: string[] = [];

      const error = await failure(
        service.create(
          { cwd: repo, name: 'broken', branch: 'broken-branch' },
          { onEvent: (event) => event.type === 'output' && outputs.push(event.text) },
        ),
      );

      expect(error.code).toBe('worktree.git_failed');
      expect(error.details?.['stderr']).toContain('hook refused');
      expect(outputs.join('')).toContain('hook refused');
      expect(existsSync(join(kimiDir(), 'broken'))).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it('reports ready setup with copied file counts and no path, branch, or file names', async () => {
      commitFile(repo, '.gitignore', '.env.secret\n');
      commitFile(repo, '.worktreeinclude', '.env.secret\n');
      writeFileSync(join(repo, '.env.secret'), 'TOKEN=secret-token-value\n');

      await create({ name: 'secret-wt-name', branch: 'feat-secret-branch' });

      expect(telemetryRecords).toHaveLength(1);
      expect(telemetryRecords[0]).toMatchObject({
        event: 'worktree_setup_finished',
        properties: {
          purpose: 'create',
          outcome: 'ready',
          head_mode: 'branch',
          has_include_file: true,
          included_files_count: 1,
        },
      });
      expect(telemetryRecords[0]!.properties['duration_ms']).toBeGreaterThanOrEqual(0);
      const serialized = JSON.stringify(telemetryRecords);
      for (const forbidden of ['secret-wt-name', 'feat-secret-branch', '.env.secret', 'secret-token-value', realRepo, root]) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    it('reports detached head mode when no branch is requested', async () => {
      await create({ name: 'detached-wt' });

      expect(telemetryRecords).toEqual([
        expect.objectContaining({
          event: 'worktree_setup_finished',
          properties: expect.objectContaining({
            purpose: 'create',
            outcome: 'ready',
            head_mode: 'detached',
            has_include_file: false,
            included_files_count: 0,
          }),
        }),
      ]);
    });

    it('reports preflight failures with a bounded core error code and no ref names', async () => {
      await failure(create({ name: 'bad-base', base: 'missing-secret-ref' }));

      expect(telemetryRecords).toEqual([
        expect.objectContaining({
          event: 'worktree_setup_finished',
          properties: expect.objectContaining({
            purpose: 'create',
            outcome: 'failed',
            failed_step: 'create',
            failure_kind: 'create_failed',
            core_error_code: 'worktree.base_not_found',
          }),
        }),
      ]);
      expect(JSON.stringify(telemetryRecords)).not.toContain('missing-secret-ref');
    });

    it('classifies ENOSPC stderr as disk_full without recording stderr text', async () => {
      const hook = join(repo, '.git', 'hooks', 'post-checkout');
      writeFileSync(hook, '#!/bin/sh\necho "fatal: No space left on device in /secret/disk-path" >&2\nexit 3\n');
      chmodSync(hook, 0o755);

      await failure(create({ name: 'full-disk', branch: 'full-disk-branch' }));

      expect(telemetryRecords).toEqual([
        expect.objectContaining({
          event: 'worktree_setup_finished',
          properties: expect.objectContaining({
            purpose: 'create',
            outcome: 'failed',
            failed_step: 'create',
            failure_kind: 'disk_full',
            core_error_code: 'worktree.git_failed',
          }),
        }),
      ]);
      const serialized = JSON.stringify(telemetryRecords);
      expect(serialized).not.toContain('/secret/disk-path');
      expect(serialized).not.toContain('No space left on device');
    });

    it('reports cancelled setup as stopped without failure classification', async () => {
      const controller = new AbortController();
      controller.abort();

      await failure(service.create({ cwd: repo, name: 'cancelled' }, { signal: controller.signal }));

      expect(telemetryRecords).toEqual([
        expect.objectContaining({
          event: 'worktree_setup_finished',
          properties: expect.objectContaining({
            purpose: 'create',
            outcome: 'stopped',
            core_error_code: 'worktree.cancelled',
          }),
        }),
      ]);
      expect(telemetryRecords[0]!.properties).not.toHaveProperty('failure_kind');
      expect(telemetryRecords[0]!.properties).not.toHaveProperty('failed_step');
    });

    it('keeps an existing branch when git refuses to recreate it', async () => {
      git(repo, 'branch', 'taken');

      const error = await failure(create({ name: 'reuse', branch: 'taken' }));

      expect(error.code).toBe('worktree.git_failed');
      expect(branches(repo)).toEqual(['main', 'taken']);
      expect(existsSync(join(kimiDir(), 'reuse'))).toBe(false);
    });

    it('kills a running git on cancel and leaves nothing behind', async () => {
      const hook = join(repo, '.git', 'hooks', 'post-checkout');
      writeFileSync(hook, '#!/bin/sh\nsleep 30\n');
      chmodSync(hook, 0o755);
      const controller = new AbortController();
      const started = Date.now();

      const error = await failure(
        service.create(
          { cwd: repo, name: 'cancelled', branch: 'cancelled-branch' },
          {
            signal: controller.signal,
            onEvent: (event) => {
              if (event.type === 'output') controller.abort();
            },
          },
        ),
      );

      expect(error.code).toBe('worktree.cancelled');
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(existsSync(join(kimiDir(), 'cancelled'))).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it('leaves no registration behind when git cannot remove the half-written worktree', async () => {
      const hook = join(repo, '.git', 'hooks', 'post-checkout');
      writeFileSync(hook, '#!/bin/sh\nrm -f .git\nexit 1\n');
      chmodSync(hook, 0o755);

      const error = await failure(create({ name: 'broken', branch: 'broken-branch' }));

      expect(error.code).toBe('worktree.git_failed');
      expect(existsSync(join(kimiDir(), 'broken'))).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it('leaves no registration behind when git leaves the half-written worktree locked', async () => {
      const hook = join(repo, '.git', 'hooks', 'post-checkout');
      writeFileSync(
        hook,
        '#!/bin/sh\nadmin=$(git rev-parse --git-dir)\nprintf initializing > "$admin/locked"\nrm -f "$admin/HEAD"\nexit 1\n',
      );
      chmodSync(hook, 0o755);

      const error = await failure(create({ name: 'broken', branch: 'broken-branch' }));

      expect(error.code).toBe('worktree.git_failed');
      expect(existsSync(join(kimiDir(), 'broken'))).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it('honors a cancel that lands after git worktree add finished', async () => {
      const controller = new AbortController();

      const error = await failure(
        service.create(
          { cwd: repo, name: 'late' },
          {
            signal: controller.signal,
            onEvent: (event) => {
              if (event.type === 'step' && event.step === 'add' && event.status === 'finished') controller.abort();
            },
          },
        ),
      );

      expect(error.code).toBe('worktree.cancelled');
      expect(existsSync(join(kimiDir(), 'late'))).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });

    it('cancels before git runs when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();

      const error = await failure(service.create({ cwd: repo, name: 'early' }, { signal: controller.signal }));

      expect(error.code).toBe('worktree.cancelled');
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });
  });

  describe('list', () => {
    it('lists managed Kimi worktrees before external linked worktrees, sorted by name, and marks missing ones', async () => {
      const beta = await create({ name: 'beta' });
      const alpha = await create({ name: 'alpha', branch: 'alpha-branch' });
      const external = join(root, 'aaa-user-worktree');
      git(repo, 'worktree', 'add', '-q', '--detach', external, 'HEAD');
      rmSync(beta.worktree.path, { recursive: true, force: true });

      const listing = await service.list(join(repo));

      expect(listing.repoRoot).toBe(slashPathOf(realRepo));
      expect(listing.currentCheckoutRoot).toBe(slashPathOf(realRepo));
      expect(listing.bare).toBe(false);
      expect(listing.repoBranch).toBe('main');
      expect(listing.repoHead).toBe(alpha.worktree.head);
      expect(listing.worktrees).toEqual([
        { ...alpha.worktree, branch: 'alpha-branch' },
        { ...beta.worktree, missing: true },
        {
          path: slashPathOf(realpathSync(external)),
          name: 'aaa-user-worktree',
          head: alpha.worktree.head,
          branch: undefined,
          missing: false,
          managed: false,
        },
      ]);

      const fromExternal = await service.list(external);
      expect(fromExternal.currentCheckoutRoot).toBe(slashPathOf(realpathSync(external)));
      expect(fromExternal.repoBranch).toBe('main');
      expect(fromExternal.repoHead).toBe(alpha.worktree.head);
      expect(fromExternal.worktrees).toEqual(listing.worktrees);
    });

    it('reports the main checkout head when detached and branch when unborn', async () => {
      const head = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'checkout', '-q', '--detach', 'HEAD');

      const detached = await service.list(repo);
      expect(detached.repoBranch).toBeUndefined();
      expect(detached.repoHead).toBe(head);

      const unbornRepo = join(root, 'unborn');
      initRepo(unbornRepo);
      const unborn = await service.list(unbornRepo);
      expect(unborn.repoBranch).toBe('main');
      expect(unborn.repoHead).toBeUndefined();
    });

    it('allows creating a managed worktree with the same name as an external linked worktree', async () => {
      const external = join(root, 'shared-name');
      git(repo, 'worktree', 'add', '-q', '--detach', external, 'HEAD');

      const created = await create({ name: 'shared-name' });
      expect(created.worktree.managed).toBe(true);
      expect(created.worktree.path).toBe(slashPathOf(join(kimiDir(), 'shared-name')));
    });

    it('lists the same worktrees from inside a Kimi worktree', async () => {
      const created = await create({ name: 'inside' });

      const listing = await service.list(created.worktree.path);

      expect(listing.repoRoot).toBe(slashPathOf(realRepo));
      expect(listing.currentCheckoutRoot).toBe(created.worktree.path);
      expect(listing.worktrees.map((worktree) => worktree.name)).toEqual(['inside']);
    });

    it('resolves symlinked paths to the realpath git records', async () => {
      const link = join(root, 'repo-link');
      symlinkSync(repo, link, isWindows ? 'junction' : undefined);
      const created = await service.create({ cwd: link, name: 'via-link' });

      expect(created.worktree.path).toBe(slashPathOf(join(kimiDir(), 'via-link')));
      expect(await service.list(link)).toEqual(await service.list(repo));
    });

    it.skipIf(process.platform !== 'darwin')('treats /tmp and /private/tmp as the same repository', async () => {
      const tmpRoot = mkdtempSync('/tmp/worktree-service-');
      try {
        const tmpRepo = join(tmpRoot, 'repo');
        initRepo(tmpRepo);
        commitFile(tmpRepo, 'README.md', 'hello\n');
        const created = await service.create({ cwd: tmpRepo, name: 'tmp' });
        const privateRepo = join('/private', tmpRepo);

        expect(created.repoRoot).toBe(privateRepo);
        expect(created.worktree.path).toBe(join(realpathSync(home), 'worktrees', encodeWorkDirKey(privateRepo), 'tmp'));
        expect(service.worktreesDir(created.repoRoot)).toBe(join(home, 'worktrees', encodeWorkDirKey(privateRepo)));
        expect(await service.list(tmpRepo)).toEqual(await service.list(privateRepo));
        expect((await service.list(tmpRepo)).worktrees.map((worktree) => worktree.path)).toEqual([created.worktree.path]);
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true });
      }
    });

    it('fails outside git', async () => {
      const plain = join(root, 'plain');
      mkdirSync(plain);
      expect((await failure(service.list(plain))).code).toBe('worktree.not_git_repo');
    });
  });

  describe('resolveCheckout', () => {
    it('resolves the main checkout and its subdirectories', async () => {
      commitFile(repo, 'packages/foo/index.ts', 'export {};\n');

      expect(await service.resolveCheckout(repo)).toEqual({
        repoRoot: slashPathOf(realRepo),
        checkoutRoot: slashPathOf(realRepo),
        relativePath: '',
        kind: 'main',
        bare: false,
      });
      expect(await service.resolveCheckout(join(repo, 'packages', 'foo'))).toEqual({
        repoRoot: slashPathOf(realRepo),
        checkoutRoot: slashPathOf(realRepo),
        relativePath: 'packages/foo',
        kind: 'main',
        bare: false,
      });
    });

    it('recognizes Kimi worktrees and user-made linked worktrees', async () => {
      commitFile(repo, 'packages/foo/index.ts', 'export {};\n');
      const created = await create({ name: 'resolved' });
      const userWorktree = join(root, 'user-worktree');
      git(repo, 'worktree', 'add', '-q', '--detach', userWorktree, 'HEAD');

      expect(await service.resolveCheckout(join(created.worktree.path, 'packages', 'foo'))).toEqual({
        repoRoot: slashPathOf(realRepo),
        checkoutRoot: created.worktree.path,
        relativePath: 'packages/foo',
        kind: 'managed',
        bare: false,
      });
      expect(await service.resolveCheckout(userWorktree)).toEqual({
        repoRoot: slashPathOf(realRepo),
        checkoutRoot: slashPathOf(realpathSync(userWorktree)),
        relativePath: '',
        kind: 'linked',
        bare: false,
      });
    });

    it('returns undefined outside git and at a bare root, and resolves a bare linked worktree', async () => {
      const plain = join(root, 'plain');
      mkdirSync(plain);
      const bare = join(root, 'bare.git');
      git(root, 'clone', '-q', '--bare', repo, bare);
      const linked = join(root, 'bare-linked');
      git(bare, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');

      expect(await service.resolveCheckout(plain)).toBeUndefined();
      expect(await service.resolveCheckout(bare)).toBeUndefined();
      expect(await service.resolveCheckout(linked)).toEqual({
        repoRoot: slashPathOf(realpathSync(bare)),
        checkoutRoot: slashPathOf(realpathSync(linked)),
        relativePath: '',
        kind: 'linked',
        bare: true,
      });
    });
  });

  describe('locate', () => {
    it('identifies a Kimi worktree along with its project root', async () => {
      commitFile(repo, 'packages/foo/index.ts', 'export {};\n');
      const created = await create({ name: 'located' });
      mkdirSync(join(created.worktree.path, 'scratch'));
      const link = join(root, 'located-link');
      symlinkSync(created.worktree.path, link);
      const worktree = { root: created.worktree.path, name: 'located', repoRoot: slashPathOf(realRepo) };

      expect(await service.locate(join(created.worktree.path, 'packages', 'foo'))).toEqual({
        cwd: slashPathOf(join(created.worktree.path, 'packages', 'foo')),
        projectRoot: slashPathOf(realRepo),
        isGitRepo: true,
        worktree,
      });
      expect(await service.locate(join(created.worktree.path, 'scratch'))).toEqual({
        cwd: slashPathOf(join(created.worktree.path, 'scratch')),
        projectRoot: slashPathOf(realRepo),
        isGitRepo: true,
        worktree,
      });
      expect(await service.locate(`${link}/packages/foo/`)).toEqual({
        cwd: slashPathOf(join(created.worktree.path, 'packages', 'foo')),
        projectRoot: slashPathOf(realRepo),
        isGitRepo: true,
        worktree,
      });
    });

    it('omits worktree metadata outside Kimi worktrees', async () => {
      const plain = join(root, 'plain');
      mkdirSync(plain);

      expect(await service.locate(repo)).toEqual({ cwd: repo, projectRoot: slashPathOf(realRepo), isGitRepo: true });
      expect(await service.locate(plain)).toEqual({ cwd: plain, projectRoot: plain, isGitRepo: false });
    });

    it('propagates project catalog lookup failures instead of falling back to cwd', async () => {
      peekImplicitError = new Error('catalog corrupted');
      await expect(service.locate(repo)).rejects.toThrow('catalog corrupted');
    });
  });

  describe('inspectRemoval and remove', () => {
    function removal(path: string, overrides: { deleteBranch?: boolean; discard?: RemoveWorktreeInput['discard'] } = {}) {
      return {
        repoRoot: realRepo,
        path,
        deleteBranch: overrides.deleteBranch ?? false,
        discard: overrides.discard ?? { uncommittedFiles: 0, uniqueCommits: 0 },
      };
    }

    it('removes a clean detached worktree', async () => {
      const created = await create({ name: 'clean' });

      expect(await service.inspectRemoval({ repoRoot: realRepo, path: created.worktree.path, deleteBranch: false })).toEqual({
        path: created.worktree.path,
        missing: false,
        branch: undefined,
        uncommittedFiles: 0,
        uniqueCommits: 0,
        openSessionIds: [],
        closedSessionCount: 0,
      });
      await service.remove(removal(created.worktree.path));

      expect(existsSync(created.worktree.path)).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });

    it('ignores copied ignored files when counting uncommitted work', async () => {
      commitFile(repo, '.gitignore', '.env\n');
      writeFileSync(join(repo, '.worktreeinclude'), '.env\n');
      writeFileSync(join(repo, '.env'), 'SECRET=1\n');
      const created = await create({ name: 'ignored-only' });
      expect(created.copiedFiles).toEqual(['.env']);

      const check = await service.inspectRemoval({ repoRoot: realRepo, path: created.worktree.path, deleteBranch: false });
      expect(check.uncommittedFiles).toBe(0);
      await service.remove(removal(created.worktree.path));
      expect(existsSync(created.worktree.path)).toBe(false);
    });

    it('refuses to drop uncommitted files unless told to', async () => {
      commitFile(repo, 'tracked.txt', 'committed\n');
      const created = await create({ name: 'edited' });
      const wt = created.worktree.path;
      writeFileSync(join(wt, 'tracked.txt'), 'edited\n');
      mkdirSync(join(wt, 'notes'));
      writeFileSync(join(wt, 'notes', 'a.md'), 'a\n');
      writeFileSync(join(wt, 'notes', 'b.md'), 'b\n');
      git(wt, 'mv', 'README.md', 'README.txt');

      expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).uncommittedFiles).toBe(4);
      const refused = await failure(service.remove(removal(wt)));
      expect(refused.code).toBe('worktree.has_uncommitted');
      expect(readFileSync(join(wt, 'tracked.txt'), 'utf8')).toBe('edited\n');

      await service.remove(removal(wt, { discard: { uncommittedFiles: 4, uniqueCommits: 0 } }));
      expect(existsSync(wt)).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });

    it('refuses to discard files or commits that appeared after the caller looked', async () => {
      const created = await create({ name: 'racy' });
      const wt = created.worktree.path;
      commitFile(wt, 'one.txt', 'one\n');
      writeFileSync(join(wt, 'first.txt'), 'first\n');
      const seen = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
      const agreed = { uncommittedFiles: seen.uncommittedFiles, uniqueCommits: seen.uniqueCommits };
      expect(agreed).toEqual({ uncommittedFiles: 1, uniqueCommits: 1 });

      writeFileSync(join(wt, 'second.txt'), 'second\n');
      expect((await failure(service.remove(removal(wt, { discard: agreed })))).code).toBe('worktree.has_uncommitted');
      expect(readFileSync(join(wt, 'second.txt'), 'utf8')).toBe('second\n');

      rmSync(join(wt, 'second.txt'));
      commitFile(wt, 'two.txt', 'two\n');
      expect((await failure(service.remove(removal(wt, { discard: agreed })))).code).toBe('worktree.has_unique_commits');
      expect(existsSync(join(wt, 'two.txt'))).toBe(true);

      await service.remove(removal(wt, { discard: 'all' }));
      expect(existsSync(wt)).toBe(false);
    });

    it('counts edits that skip-worktree or assume-unchanged hide from git status', async () => {
      const created = await create({ name: 'hidden-edits' });
      const wt = created.worktree.path;
      for (const file of ['skipped.txt', 'assumed.txt', 'assumed-deleted.txt', 'assumed-dir.txt', 'untouched.txt', 'sparse.txt']) {
        commitFile(wt, file, 'committed\n');
      }
      if (!isWindows) {
        symlinkSync('target-a', join(wt, 'assumed-link'));
        git(wt, 'add', 'assumed-link');
        git(wt, 'commit', '-q', '-m', 'add assumed-link');
      }
      git(repo, 'branch', 'keep', git(wt, 'rev-parse', 'HEAD'));
      git(wt, 'update-index', '--skip-worktree', 'skipped.txt', 'sparse.txt');
      git(
        wt,
        'update-index',
        '--assume-unchanged',
        'assumed.txt',
        'assumed-deleted.txt',
        'assumed-dir.txt',
        'untouched.txt',
        ...(isWindows ? [] : ['assumed-link']),
      );
      writeFileSync(join(wt, 'skipped.txt'), 'local edit\n');
      writeFileSync(join(wt, 'assumed.txt'), 'local edit\n');
      rmSync(join(wt, 'assumed-deleted.txt'));
      rmSync(join(wt, 'assumed-dir.txt'));
      mkdirSync(join(wt, 'assumed-dir.txt'));
      rmSync(join(wt, 'sparse.txt'));
      if (!isWindows) {
        rmSync(join(wt, 'assumed-link'));
        symlinkSync('target-b', join(wt, 'assumed-link'));
      }
      expect(git(wt, 'status', '--porcelain')).toBe('');

      const expectedCount = isWindows ? 4 : 5;
      const seen = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
      expect(seen.uncommittedFiles).toBe(expectedCount);
      expect((await failure(service.remove(removal(wt)))).code).toBe('worktree.has_uncommitted');
      expect(readFileSync(join(wt, 'skipped.txt'), 'utf8')).toBe('local edit\n');

      await service.remove(removal(wt, { discard: { uncommittedFiles: expectedCount, uniqueCommits: 0 } }));
      expect(existsSync(wt)).toBe(false);
    });

    it('rejects non-finite or negative discard thresholds instead of bypassing removal guards', async () => {
      const created = await create({ name: 'nan-discard' });
      const wt = created.worktree.path;
      writeFileSync(join(wt, 'dirty.txt'), 'dirty\n');

      for (const bad of [
        { uncommittedFiles: Number.NaN, uniqueCommits: 0 },
        { uncommittedFiles: 0, uniqueCommits: Number.NaN },
        { uncommittedFiles: Number.POSITIVE_INFINITY, uniqueCommits: 0 },
        { uncommittedFiles: -1, uniqueCommits: 0 },
      ]) {
        await expect(service.remove(removal(wt, { discard: bad }))).rejects.toThrow(/discard/i);
        expect(existsSync(wt)).toBe(true);
      }
    });

    it('keeps a branch created concurrently by another process when worktree add fails', async () => {
      const racingTip = git(repo, 'rev-parse', 'HEAD');
      const error = await failure(
        service.create(
          { cwd: repo, name: 'branch-race', branch: 'raced-branch' },
          {
            onEvent: (event) => {
              if (event.type === 'step' && event.step === 'check' && event.status === 'finished') {
                git(repo, 'branch', 'raced-branch', racingTip);
              }
            },
          },
        ),
      );
      expect(error.code).toBe('worktree.git_failed');
      expect(branches(repo)).toContain('raced-branch');
      expect(git(repo, 'rev-parse', 'refs/heads/raced-branch')).toBe(racingTip);
    });

    it('counts commits that only a detached worktree holds', async () => {
      const created = await create({ name: 'detached-work' });
      const wt = created.worktree.path;
      commitFile(wt, 'work.txt', 'work\n');

      expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).uniqueCommits).toBe(1);
      expect((await failure(service.remove(removal(wt)))).code).toBe('worktree.has_unique_commits');

      git(repo, 'branch', 'keep', git(wt, 'rev-parse', 'HEAD'));
      expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).uniqueCommits).toBe(0);
      await service.remove(removal(wt));
      expect(existsSync(wt)).toBe(false);
    });

    it('counts unpushed, unmerged branch commits only when the branch goes too', async () => {
      const created = await create({ name: 'topic-work' });
      const wt = created.worktree.path;
      git(wt, 'switch', '-q', '-c', 'topic');
      commitFile(wt, 'topic.txt', 'topic\n');

      expect(await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: true })).toMatchObject({
        branch: 'topic',
        uniqueCommits: 1,
      });
      expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).uniqueCommits).toBe(0);
      expect((await failure(service.remove(removal(wt, { deleteBranch: true })))).code).toBe('worktree.has_unique_commits');
      expect(branches(repo)).toContain('topic');

      await service.remove(removal(wt, { deleteBranch: true, discard: { uncommittedFiles: 0, uniqueCommits: 1 } }));
      expect(existsSync(wt)).toBe(false);
      expect(branches(repo)).toEqual(['main']);
    });

    it('does not count branch commits merged into another branch', async () => {
      const created = await create({ name: 'merged-work' });
      const wt = created.worktree.path;
      git(wt, 'switch', '-q', '-c', 'merged');
      commitFile(wt, 'merged.txt', 'merged\n');
      git(repo, 'merge', '-q', '--ff-only', 'merged');

      expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: true })).uniqueCommits).toBe(0);
    });

    it('clears the registration of a worktree whose directory is gone', async () => {
      const created = await create({ name: 'vanished', branch: 'vanished-branch' });
      rmSync(created.worktree.path, { recursive: true, force: true });

      expect(
        await service.inspectRemoval({ repoRoot: realRepo, path: created.worktree.path, deleteBranch: true }),
      ).toEqual({
        path: created.worktree.path,
        missing: true,
        branch: 'vanished-branch',
        uncommittedFiles: 0,
        uniqueCommits: 0,
        openSessionIds: [],
        closedSessionCount: 0,
      });
      await service.remove(removal(created.worktree.path, { deleteBranch: true }));

      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it('reports the git error and keeps the branch when git refuses', async () => {
      const created = await create({ name: 'locked', branch: 'locked-branch' });
      git(repo, 'worktree', 'lock', created.worktree.path);

      const error = await failure(service.remove(removal(created.worktree.path, { deleteBranch: true })));

      expect(error.code).toBe('worktree.git_failed');
      expect(error.details?.['stderr']).toContain('locked');
      expect(existsSync(created.worktree.path)).toBe(true);
      expect(branches(repo)).toContain('locked-branch');
    });

    it.skipIf(isWindows)('finishes a removal when the worktree folder itself is briefly undeletable', async () => {
      const created = await create({ name: 'held-folder', branch: 'held-folder-branch' });
      const wt = created.worktree.path;
      writeFileSync(join(wt, 'notes.md'), 'uncommitted\n');
      const parent = kimiDir();
      chmodSync(parent, 0o555);
      onTestFinished(() => {
        if (existsSync(parent)) chmodSync(parent, 0o755);
      });

      const pending = service.remove({ ...removal(wt, { deleteBranch: true, discard: 'all' }), force: true });
      await expect.poll(() => existsSync(join(wt, '.git'))).toBe(false);
      chmodSync(parent, 0o755);
      await pending;

      expect(existsSync(wt)).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it.runIf(isWindows)('removes a worktree that another process briefly uses as its working directory', async () => {
      const created = await create({ name: 'in-use', branch: 'in-use-branch' });
      const wt = created.worktree.path;
      writeFileSync(join(wt, 'notes.md'), 'uncommitted\n');
      const holder = spawn(
        process.execPath,
        [
          '-e',
          "const fs = require('node:fs'); const gone = setInterval(() => { if (!fs.existsSync('.git')) { clearInterval(gone); setTimeout(() => process.exit(0), 1000); } }, 10); setTimeout(() => process.exit(1), 30000);",
        ],
        { cwd: wt, stdio: 'ignore' },
      );
      const exited = new Promise<void>((resolve) => holder.once('exit', () => resolve()));
      onTestFinished(() => exited);
      await new Promise((resolve, reject) => {
        holder.once('spawn', resolve);
        holder.once('error', reject);
      });

      await service.remove({ ...removal(wt, { deleteBranch: true, discard: 'all' }), force: true });

      expect(existsSync(wt)).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      expect(branches(repo)).toEqual(['main']);
    });

    it('leaves a worktree folder alone when git refuses before deleting anything', async () => {
      const nested = join(repo, 'nested-worktree');
      git(repo, 'worktree', 'add', '-q', '--detach', nested, 'HEAD');
      git(repo, 'worktree', 'lock', nested);
      rmSync(join(nested, '.git'));
      writeFileSync(join(nested, 'draft.txt'), 'draft\n');
      const unregistered = join(root, 'unregistered-git');
      git(repo, 'worktree', 'add', '-q', '--detach', unregistered, 'HEAD');
      rmSync(join(unregistered, '.git'));
      writeFileSync(join(unregistered, 'draft.txt'), 'draft\n');

      const locked = await failure(service.remove(removal(nested, { discard: 'all' })));
      const prunable = await failure(service.remove({ ...removal(unregistered, { discard: 'all' }), force: true }));

      expect([locked.code, prunable.code]).toEqual(['worktree.git_failed', 'worktree.git_failed']);
      expect(readFileSync(join(nested, 'draft.txt'), 'utf8')).toBe('draft\n');
      expect(readFileSync(join(unregistered, 'draft.txt'), 'utf8')).toBe('draft\n');
    });

    it('keeps the files of a managed worktree whose .git file was gone before removal', async () => {
      const created = await create({ name: 'lost-git-file' });
      const wt = created.worktree.path;
      rmSync(join(wt, '.git'));
      writeFileSync(join(wt, 'notes.md'), 'uncommitted\n');

      const error = await failure(service.remove(removal(wt)));

      expect(error.code).toBe('worktree.git_failed');
      expect(readFileSync(join(wt, 'notes.md'), 'utf8')).toBe('uncommitted\n');
      expect(readFileSync(join(wt, 'README.md'), 'utf8')).toBe('hello\n');
    });

    it('inspects and removes external linked worktrees of the repository', async () => {
      const userWorktree = join(root, 'user-worktree');
      git(repo, 'worktree', 'add', '-q', '-b', 'user-branch', userWorktree, 'HEAD');
      const realUserWorktree = realpathSync(userWorktree);
      writeFileSync(join(userWorktree, 'draft.txt'), 'draft\n');

      const check = await service.inspectRemoval({
        repoRoot: realRepo,
        path: userWorktree,
        deleteBranch: true,
      });
      expect(check).toMatchObject({
        path: slashPathOf(realUserWorktree),
        missing: false,
        branch: 'user-branch',
        uncommittedFiles: 1,
        uniqueCommits: 0,
      });
      expect((await failure(service.remove(removal(userWorktree, { deleteBranch: true })))).code).toBe(
        'worktree.has_uncommitted',
      );

      await service.remove(
        removal(userWorktree, { deleteBranch: true, discard: { uncommittedFiles: 1, uniqueCommits: 0 } }),
      );
      expect(existsSync(userWorktree)).toBe(false);
      expect(branches(repo)).toEqual(['main']);
    });

    it('rejects paths that are not linked worktrees of the repository', async () => {
      const otherRepo = join(root, 'other-repo');
      initRepo(otherRepo);
      commitFile(otherRepo, 'README.md', 'other\n');
      const otherWorktree = join(root, 'other-worktree');
      git(otherRepo, 'worktree', 'add', '-q', '--detach', otherWorktree, 'HEAD');

      for (const path of [otherWorktree, repo, join(kimiDir(), 'never-created')]) {
        const error = await failure(service.inspectRemoval({ repoRoot: realRepo, path, deleteBranch: false }));
        expect(error.code).toBe('worktree.not_found');
      }
    });

    it('inspects and removes a worktree checked out on an unborn orphan branch', async () => {
      const created = await create({ name: 'orphan-wt' });
      const wt = created.worktree.path;
      git(wt, 'switch', '-q', '--orphan', 'orphan');

      expect(await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: true })).toMatchObject({
        path: wt,
        missing: false,
        branch: 'orphan',
        uncommittedFiles: 0,
        uniqueCommits: 0,
      });

      await service.remove(removal(wt, { deleteBranch: true }));
      expect(existsSync(wt)).toBe(false);
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });

    it('ignores a managed worktree path replaced by a symlink to a sibling worktree', async () => {
      const first = await create({ name: 'first-wt', branch: 'branch-a' });
      const second = await create({ name: 'second-wt', branch: 'branch-b' });
      rmSync(first.worktree.path, { recursive: true, force: true });
      symlinkSync(second.worktree.path, first.worktree.path);

      const listed = await service.list(repo);
      expect(listed.worktrees.map((worktree) => worktree.name)).toEqual(['second-wt']);

      const refused = await failure(service.remove(removal(`${first.worktree.path}/`, { deleteBranch: true })));
      expect(refused.code).toBe('worktree.not_found');
      expect(existsSync(second.worktree.path)).toBe(true);
      expect(branches(repo)).toContain('branch-a');
      expect(branches(repo)).toContain('branch-b');

      await service.remove(removal(second.worktree.path, { deleteBranch: true }));
      expect(existsSync(second.worktree.path)).toBe(false);
      expect(branches(repo)).toContain('branch-a');
      expect(branches(repo)).not.toContain('branch-b');
    });

    it('detects initialized git submodules and requires force to remove the worktree', async () => {
      const subSource = mkdtempSync(join(tmpdir(), 'kimi-sub-source-'));
      try {
        git(subSource, 'init', '-q');
        git(subSource, 'config', 'user.email', 'test@example.com');
        git(subSource, 'config', 'user.name', 'Test');
        git(subSource, 'config', 'commit.gpgsign', 'false');
        commitFile(subSource, 'lib.txt', 'v1\n');

        git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subSource, 'vendor/lib');
        git(repo, 'commit', '-q', '-m', 'add submodule');

        const created = await create({ name: 'with-sub' });
        const wt = created.worktree.path;
        const beforeInit = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
        expect(beforeInit.hasSubmodules).toBeUndefined();

        git(wt, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q');

        const check = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
        expect(check.hasSubmodules).toBe(true);

        const refused = await failure(service.remove(removal(wt, { discard: 'all' })));
        expect(refused.code).toBe('worktree.git_failed');
        expect(refused.details?.['stderr']).toContain('submodules');
        expect(existsSync(wt)).toBe(true);

        await service.remove({ ...removal(wt), force: true });
        expect(existsSync(wt)).toBe(false);
        expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
      } finally {
        rmSync(subSource, { recursive: true, force: true });
      }
    });

    it('detects locked worktrees (including unavailable removable-drive paths) and requires force to remove them', async () => {
      const created = await create({ name: 'locked-wt' });
      const wt = created.worktree.path;
      git(repo, 'worktree', 'lock', '--reason', 'on external drive', wt);

      const check = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
      expect(check.locked).toBe(true);
      expect(check.missing).toBe(false);

      const refused = await failure(service.remove(removal(wt, { discard: 'all' })));
      expect(refused.code).toBe('worktree.git_failed');
      expect(refused.details?.['stderr']).toContain('locked');
      expect(existsSync(wt)).toBe(true);

      rmSync(wt, { recursive: true, force: true });
      const listedMissing = await service.list(repo);
      expect(listedMissing.worktrees.find((item) => item.name === 'locked-wt')?.missing).toBe(true);

      const checkMissing = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
      expect(checkMissing.locked).toBe(true);
      expect(checkMissing.missing).toBe(true);

      await service.remove({ ...removal(wt), force: true });
      expect(registeredPaths(repo)).toEqual([slashPathOf(realRepo)]);
    });
  });

  it('keeps every created worktree under the per-repository directory', async () => {
    await create({ name: 'one' });
    await create({ name: 'two' });

    expect(readdirSync(join(home, 'worktrees'))).toEqual([encodeWorkDirKey(realRepo)]);
    expect(readdirSync(kimiDir()).toSorted()).toEqual(['one', 'two']);
  });

  describe('sessions in the worktree', () => {
    function indexSession(id: string, cwd: string): string {
      indexed.push({ id, projectId: 'wd_project', cwd, createdAt: 0, updatedAt: 0, archived: false });
      return sessionDirOf(home, projectPersistenceScope('sessions', 'wd_project'), id);
    }

    function removal(path: string): Parameters<IWorktreeService['remove']>[0] {
      return { repoRoot: realRepo, path, deleteBranch: false, discard: { uncommittedFiles: 0, uniqueCommits: 0 } };
    }

    it('reports open and closed sessions and refuses removal while another session is open', async () => {
      const created = await create({ name: 'busy' });
      const wt = created.worktree.path;
      const open = presence.markOpen(indexSession('open-here', join(wt, 'packages')));
      indexSession('closed-here', wt);
      indexSession('in-source', realRepo);
      indexed.push({ id: 'remote', projectId: 'wd_project', cwd: wt, environmentId: 'sandbox', createdAt: 0, updatedAt: 0, archived: false });
      const inspect = { repoRoot: realRepo, path: wt, deleteBranch: false };

      expect(await service.inspectRemoval(inspect)).toMatchObject({ openSessionIds: ['open-here'], closedSessionCount: 1 });
      expect(await service.inspectRemoval({ ...inspect, excludeSessionId: 'open-here' })).toMatchObject({
        openSessionIds: [],
        closedSessionCount: 1,
      });
      const refused = await failure(service.remove(removal(wt)));
      expect(refused.code).toBe('worktree.in_use');
      expect(refused.details).toEqual({ path: wt, openSessionIds: ['open-here'] });
      expect(existsSync(wt)).toBe(true);

      await service.remove({ ...removal(wt), excludeSessionId: 'open-here' });
      expect(existsSync(wt)).toBe(false);
      open.dispose();
    });

    it('does not count worktrees removed together as keeping commits alive', async () => {
      const first = (await create({ name: 'together-a' })).worktree.path;
      const second = (await create({ name: 'together-b' })).worktree.path;
      const shared = commitFile(first, 'shared.txt', 'shared\n');
      git(second, 'checkout', '-q', '--detach', shared);
      const inspect = { repoRoot: realRepo, path: first, deleteBranch: true };

      expect(await service.inspectRemoval(inspect)).toMatchObject({ uniqueCommits: 0 });
      expect(await service.inspectRemoval({ ...inspect, removedTogether: [second] })).toMatchObject({ uniqueCommits: 1 });

      git(first, 'switch', '-q', '-c', 'together-a');
      git(second, 'switch', '-q', '-c', 'together-b');
      expect(await service.inspectRemoval(inspect)).toMatchObject({ uniqueCommits: 0 });
      expect(await service.inspectRemoval({ ...inspect, removedTogether: [second] })).toMatchObject({ uniqueCommits: 1 });
      expect(
        await service.inspectRemoval({ ...inspect, deleteBranch: false, removedTogether: [second] }),
      ).toMatchObject({ uniqueCommits: 0 });
    });

    it('leaves out every listed session when several are excluded', async () => {
      const created = await create({ name: 'several' });
      const wt = created.worktree.path;
      const first = presence.markOpen(indexSession('first', wt));
      const second = presence.markOpen(indexSession('second', join(wt, 'src')));
      const third = presence.markOpen(indexSession('third', wt));
      const inspect = { repoRoot: realRepo, path: wt, deleteBranch: false };

      expect(
        await service.inspectRemoval({ ...inspect, excludeSessionId: 'first', excludeSessionIds: ['second'] }),
      ).toMatchObject({ openSessionIds: ['third'] });
      await service.remove({ ...removal(wt), excludeSessionIds: ['first', 'second', 'third'] });
      expect(existsSync(wt)).toBe(false);
      for (const marker of [first, second, third]) marker.dispose();
    });

    it('counts a session whose marker was left by a dead process as closed', async () => {
      const created = await create({ name: 'crashed' });
      const markers = join(indexSession('crashed', created.worktree.path), SESSION_PRESENCE_DIR);
      const exited = spawnSync(process.execPath, ['-e', '']);
      mkdirSync(markers, { recursive: true });
      writeFileSync(
        join(markers, `${exited.pid}-stale.json`),
        JSON.stringify({ version: 1, pid: exited.pid, hostname: hostname(), startedAt: Date.now() }),
      );

      expect(
        await service.inspectRemoval({ repoRoot: realRepo, path: created.worktree.path, deleteBranch: false }),
      ).toMatchObject({ openSessionIds: [], closedSessionCount: 1 });
      expect(readdirSync(markers)).toEqual([]);
      await service.remove(removal(created.worktree.path));
      expect(existsSync(created.worktree.path)).toBe(false);
    });

    it('counts a session whose marker pid was reused as closed', async () => {
      const created = await create({ name: 'reused-pid' });
      const markers = join(indexSession('reused-pid', created.worktree.path), SESSION_PRESENCE_DIR);
      const reused = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: 'ignore',
      });
      try {
        await new Promise<void>((resolve) => reused.once('spawn', () => resolve()));
        mkdirSync(markers, { recursive: true });
        writeFileSync(
          join(markers, `${reused.pid}-stale.json`),
          JSON.stringify({
            version: 1,
            pid: reused.pid,
            hostname: hostname(),
            startedAt: Date.now() - 60_000,
            liveness: 'kimi-code-live-0-00000000000000000000000000000000',
          }),
        );

        expect(
          await service.inspectRemoval({
            repoRoot: realRepo,
            path: created.worktree.path,
            deleteBranch: false,
          }),
        ).toMatchObject({ openSessionIds: [], closedSessionCount: 1 });
        expect(readdirSync(markers)).toEqual([]);
      } finally {
        reused.kill('SIGKILL');
      }
    });

    it('counts a session opened in this process as open even when its marker cannot be written', async () => {
      const created = await create({ name: 'unmarked' });
      const sessionDir = indexSession('unmarked', created.worktree.path);
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(join(sessionDir, SESSION_PRESENCE_DIR), '');
      const inspect = { repoRoot: realRepo, path: created.worktree.path, deleteBranch: false };

      const open = presence.markOpen(sessionDir);
      expect(await service.inspectRemoval(inspect)).toMatchObject({ openSessionIds: ['unmarked'], closedSessionCount: 0 });
      expect((await failure(service.remove(removal(created.worktree.path)))).code).toBe('worktree.in_use');
      open.dispose();
      open.dispose();
      expect(await service.inspectRemoval(inspect)).toMatchObject({ openSessionIds: [], closedSessionCount: 1 });
    });

    it('keeps one marker per open and deletes each on close', () => {
      const sessionDir = indexSession('twice', realRepo);
      const markers = join(sessionDir, SESSION_PRESENCE_DIR);
      const first = presence.markOpen(sessionDir);
      const second = presence.markOpen(sessionDir);

      const written = readdirSync(markers);
      expect(written).toHaveLength(2);
      const parsedMarker = JSON.parse(readFileSync(join(markers, written[0]!), 'utf8')) as {
        version: number;
        pid: number;
        hostname: string;
        liveness?: string;
      };
      expect(parsedMarker).toMatchObject({
        version: 1,
        pid: process.pid,
        hostname: hostname(),
      });
      expect(parsedMarker.liveness).toBe(currentProcessLiveness());
      first.dispose();
      expect(readdirSync(markers)).toHaveLength(1);
      second.dispose();
      second.dispose();
      expect(readdirSync(markers)).toEqual([]);
    });

    it('keeps a worktree busy when another client holds a live marker for the excluded session', async () => {
      const created = await create({ name: 'shared-session' });
      const wt = created.worktree.path;
      const sessionDir = indexSession('shared', wt);
      const own = presence.markOpen(sessionDir);
      const markers = join(sessionDir, SESSION_PRESENCE_DIR);
      writeFileSync(
        join(markers, `${process.pid}-other-client.json`),
        JSON.stringify({ version: 1, pid: process.pid, hostname: hostname(), startedAt: Math.round(performance.timeOrigin) }),
      );
      const inspect = { repoRoot: realRepo, path: wt, deleteBranch: false, excludeSessionId: 'shared' };

      expect(await service.inspectRemoval(inspect)).toMatchObject({ openSessionIds: ['shared'] });
      expect((await failure(service.remove({ ...removal(wt), excludeSessionId: 'shared' }))).code).toBe('worktree.in_use');
      expect(existsSync(wt)).toBe(true);
      own.dispose();
    });

    it('persists presence markers on disk so inspectRemoval and remove see the open session', async () => {
      const created = await create({ name: 'open-marker' });
      const wt = created.worktree.path;
      const sessionDir = indexSession('early', wt);
      const markers = join(sessionDir, SESSION_PRESENCE_DIR);

      const open = presence.markOpen(sessionDir);
      expect(readdirSync(markers)).toHaveLength(1);

      expect(await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).toMatchObject({
        openSessionIds: ['early'],
        closedSessionCount: 0,
      });
      expect((await failure(service.remove(removal(wt)))).code).toBe('worktree.in_use');

      open.dispose();
      expect(readdirSync(markers)).toEqual([]);
      await service.remove(removal(wt));
      expect(existsSync(wt)).toBe(false);
    });
  });

  describe('process stream and cancellation edge cases', () => {
    function withCustomProcess<T>(
      customProcess: Pick<HostProcessService, 'spawn'>,
      run: (customService: IWorktreeService) => Promise<T>,
    ): Promise<T> {
      const localDisposables = new DisposableStore();
      const env = { process: customProcess } as unknown as Environment;
      const lease = { environment: env, track: <U>(resource: U): U => resource, dispose: () => {} };
      const hostFs = new HostFileSystem();
      const ix = createServices(localDisposables, {
        additionalServices: (reg) => {
          reg.defineInstance(IHostFileSystem, hostFs);
          reg.defineInstance(ITelemetryService, noopTelemetryService);
          reg.definePartialInstance(IProjectService, {
            peekImplicit: async (dir: string) => ({ id: encodeWorkDirKey(dir), root: dir }),
          });
          reg.definePartialInstance(IEnvironmentService, {
            _serviceBrand: undefined,
            ready: Promise.resolve(),
            inspect: () => env,
            acquire: () => lease,
            acquireWhenReady: async () => lease,
          });
          reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
          reg.definePartialInstance(ISessionIndex, { listRecent: async () => ({ items: [] }) });
          reg.definePartialInstance(ILogService, { warn: () => {} });
          reg.define(ISessionPresence, SessionPresenceService);
          reg.define(IWorktreeService, WorktreeService);
        },
      });
      return run(ix.get(IWorktreeService)).finally(() => {
        localDisposables.dispose();
      });
    }

    it('waits for complete captured git stdout beyond OUTPUT_GRACE_MS before trusting removal counts', async () => {
      const created = await create({ name: 'slow-stdout' });
      const wt = created.worktree.path;
      const realProcess = new HostProcessService();
      const delayedProcess: Pick<HostProcessService, 'spawn'> = {
        spawn: async (command, args, options) => {
          const proc = await realProcess.spawn(command, args, options);
          if (args?.[0] !== 'status') return proc;
          const delayedStdout = new PassThrough();
          const chunks: Buffer[] = [];
          proc.stdout.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          proc.stdout.on('end', () => {
            setTimeout(() => {
              for (const chunk of chunks) delayedStdout.write(chunk);
              delayedStdout.write('?? slow-untracked.txt\0');
              delayedStdout.end();
            }, 1_150);
          });
          return {
            ...proc,
            stdin: proc.stdin,
            stdout: delayedStdout,
            stderr: proc.stderr,
            wait: () => proc.wait(),
            kill: (sig?: NodeJS.Signals) => proc.kill(sig),
            dispose: () => {
              delayedStdout.destroy();
              return proc.dispose();
            },
          };
        },
      };
      const check = await withCustomProcess(delayedProcess, (customService) =>
        customService.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false }),
      );
      expect(check.uncommittedFiles).toBe(1);
    });

    it('rolls back a newly created branch when cancellation races update-ref completion', async () => {
      const controller = new AbortController();
      const realProcess = new HostProcessService();
      const racingProcess: Pick<HostProcessService, 'spawn'> = {
        spawn: async (command, args, options) => {
          const proc = await realProcess.spawn(command, args, options);
          if (args?.[0] !== 'update-ref' || args[1] !== 'refs/heads/raced-branch') return proc;
          return {
            ...proc,
            stdin: proc.stdin,
            stdout: proc.stdout,
            stderr: proc.stderr,
            wait: async () => {
              const code = await proc.wait();
              controller.abort();
              await new Promise((resolvePromise) => {
                setTimeout(resolvePromise, 20);
              });
              return code;
            },
            kill: (sig?: NodeJS.Signals) => proc.kill(sig),
            dispose: () => proc.dispose(),
          };
        },
      };
      const error = await withCustomProcess(racingProcess, (customService) =>
        failure(customService.create({ cwd: repo, name: 'raced', branch: 'raced-branch' }, { signal: controller.signal })),
      );
      expect(error.code).toBe('worktree.cancelled');
      expect(branches(repo)).toEqual(['main']);
      expect(existsSync(join(kimiDir(), 'raced'))).toBe(false);
    });
  });
});
