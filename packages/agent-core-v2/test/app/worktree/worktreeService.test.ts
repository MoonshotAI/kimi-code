import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  cpSync,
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
import { join } from 'pathe';
import { PassThrough } from 'node:stream';

import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Error2 } from '#/_base/errors/errors';
import { encodeWorkDirKey, toAbsoluteDir } from '#/_base/utils/workdir-slug';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEnvironmentService } from '#/app/environment/environment';
import { ILogService } from '#/_base/log/log';
import { IFlagService } from '#/app/flag/flag';
import { locateCheckout } from '#/app/git/workTree';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex, type SessionSummary } from '#/app/sessionIndex/sessionIndex';
import { ISessionPresence, SESSION_PRESENCE_DIR } from '#/app/sessionPresence/sessionPresence';
import { SessionPresenceService } from '#/app/sessionPresence/sessionPresenceService';
import { projectPersistenceScope, sessionDirOf } from '#/project/sessionLifecycle/internal/addressing';
import {
  IWorktreeService,
  type CreateWorktreeInput,
  type CreatedWorktree,
  type RemoveWorktreeInput,
  type WorktreeCreateEvent,
} from '#/app/worktree/worktree';
import { generateWorktreeName, normalizeWorktreeName } from '#/app/worktree/worktreeName';
import { WorktreeService } from '#/app/worktree/worktreeService';
import type { Environment } from '#/environment/environment';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import { HostProcessService } from '#/os/backends/host/hostProcessService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IHostProcess } from '#/os/interface/hostProcess';

import { stubFlag } from '../flag/stubs';

const isWindows = process.platform === 'win32';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  appendFileSync(
    join(dir, '.git', 'config'),
    '[user]\n\temail = test@example.com\n\tname = Test\n[commit]\n\tgpgsign = false\n',
  );
}

function commitFile(dir: string, file: string, content: string): void {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), content);
  git(dir, 'add', '--', file);
  git(dir, 'commit', '-q', '-m', `add ${file}`);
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

function staged<T>(name: string, arrange: () => Promise<T>, body: (value: T) => Promise<void>): void {
  let value!: T;
  describe(name, () => {
    beforeEach(async () => {
      value = await arrange();
    });
    it(name, async () => {
      await body(value);
    });
  });
}

const real = (path: string): string => realpathSync.native(path).replaceAll('\\', '/');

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

const templateRoot = mkdtempSync(join(tmpdir(), 'worktree-template-'));
const templateRepo = join(templateRoot, 'repo');
initRepo(templateRepo);
commitFile(templateRepo, 'README.md', 'hello\n');

const templateSuper = join(templateRoot, 'super');
initRepo(templateSuper);
commitFile(templateSuper, 'README.md', 'super\n');
git(templateSuper, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', templateRepo, 'sub');

const subFixtureRoot = mkdtempSync(join(tmpdir(), 'worktree-subfixture-'));
const subFixtureRepo = join(subFixtureRoot, 'repo');
const subFixturePlain = join(subFixtureRoot, 'wt-plain');
const subFixtureSub = join(subFixtureRoot, 'wt-sub');
{
  const source = join(subFixtureRoot, 'source');
  initRepo(source);
  commitFile(source, 'lib.txt', 'v1\n');
  initRepo(subFixtureRepo);
  commitFile(subFixtureRepo, 'README.md', 'hello\n');
  git(subFixtureRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'vendor/lib');
  git(subFixtureRepo, 'commit', '-q', '-m', 'add submodule');
  git(subFixtureRepo, 'worktree', 'add', '-q', '--detach', subFixturePlain, 'HEAD');
  git(subFixtureRepo, 'worktree', 'add', '-q', '--detach', subFixtureSub, 'HEAD');
  git(subFixtureSub, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q');
}
const subFixtureTemplate = mkdtempSync(join(tmpdir(), 'worktree-subtemplate-'));
cpSync(subFixtureRoot, subFixtureTemplate, { recursive: true });

afterAll(() => {
  rmSync(templateRoot, { recursive: true, force: true });
  rmSync(subFixtureRoot, { recursive: true, force: true });
  rmSync(subFixtureTemplate, { recursive: true, force: true });
});

describe('WorktreeService', () => {
  let root: string;
  let home: string;
  let repo: string;
  let realRepo: string;
  let flagEnabled: boolean;
  let disposables: DisposableStore;
  let service: IWorktreeService;
  let presence: ISessionPresence;
  let indexed: SessionSummary[];
  let peekImplicitError: Error | undefined;
  let hostShellPath: string | undefined;
  let shellPathBridge: { toShellPath: (p: string) => string; fromShellPath: (p: string) => string } | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'worktree-service-'));
    root = real(root).replaceAll('\\', '/');
    home = join(root, 'home');
    repo = join(root, 'repo');
    cpSync(templateRepo, repo, { recursive: true });
    realRepo = real(repo).replaceAll('\\', '/');
    flagEnabled = true;
    indexed = [];
    peekImplicitError = undefined;
    hostShellPath = undefined;
    shellPathBridge = undefined;

    disposables = new DisposableStore();
    const processService = new HostProcessService();
    const environment = {
      get host() {
        return hostShellPath === undefined ? undefined : { shellPath: hostShellPath };
      },
      get shellPathBridge() {
        return shellPathBridge;
      },
      process: processService,
    } as unknown as Environment;
    const lease = { environment, track: <T>(resource: T): T => resource, dispose: () => {} };
    const hostFs = new HostFileSystem();
    const ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.defineInstance(IHostFileSystem, hostFs);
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
          acquireWhenReady: () => Promise.resolve(lease),
        });
        reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
        reg.definePartialInstance(ISessionIndex, { listRecent: () => Promise.resolve({ items: indexed }) });
        reg.definePartialInstance(ILogService, { warn: () => {} });
        reg.define(ISessionPresence, SessionPresenceService);
        reg.defineInstance(IFlagService, stubFlag((id) => id === 'worktree' && flagEnabled));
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
    return join(root, 'home', 'worktrees', encodeWorkDirKey(realRepo));
  }

  function create(input: Partial<CreateWorktreeInput> = {}): Promise<CreatedWorktree> {
    return service.create({ cwd: repo, ...input });
  }

  describe('create', () => {
    staged(
      'creates a detached checkout of the source HEAD without a new branch',
      async () => {
        const events: WorktreeCreateEvent[] = [];
        const head = git(repo, 'rev-parse', 'HEAD');
        const created = await service.create({ cwd: repo, name: 'fix-login' }, { onEvent: (event) => events.push(event) });
        return { events, head, created };
      },
      ({ events, head, created }) => {
        const path = join(kimiDir(), 'fix-login');
        expect(created.worktree).toEqual({
          path,
          name: 'fix-login',
          head,
          branch: undefined,
          missing: false,
          managed: true,
        });
        expect(created.repoRoot).toBe(realRepo);
        expect(created.sourceRoot).toBe(realRepo);
        expect(created.cwd).toBe(path);
        expect(created.cwdFallback).toBe(false);
        expect(created.sourceDirty).toBe(false);
        expect(created.setupScript).toBeUndefined();
        expect(git(path, 'rev-parse', 'HEAD')).toBe(head);
        expect(() => git(path, 'symbolic-ref', '-q', 'HEAD')).toThrow();
        expect(branches(repo)).toEqual(['main']);
        expect(registeredPaths(repo)).toEqual([realRepo, path]);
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
        expect(events[planned]).toEqual({ type: 'planned', name: 'fix-login', path, head });
        expect(events[planned - 1]).toEqual({ type: 'step', step: 'check', status: 'finished' });
        expect(events[planned + 1]).toEqual({ type: 'step', step: 'add', status: 'started' });
        return Promise.resolve();
      },
    );

    it('reports the generated name before creating the checkout', async () => {
      const events: WorktreeCreateEvent[] = [];

      const created = await service.create({ cwd: repo }, { onEvent: (event) => events.push(event) });

      expect(events.filter((event) => event.type === 'planned')).toEqual([
        { type: 'planned', name: created.worktree.name, path: created.worktree.path, head: created.worktree.head! },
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

      expect(created.worktree.path).toBe(join(kimiDir(), 'main'));
      expect(git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    });

    it('reports an unknown base', async () => {
      const error = await failure(create({ name: 'x', base: 'no-such-ref' }));
      expect(error.code).toBe('worktree.base_not_found');
    });

    staged(
      'refuses a name already used by a directory or a registration',
      async () => {
        const first = await create({ name: 'dup' });
        writeFileSync(join(first.worktree.path, 'work.txt'), 'keep me\n');
        return first;
      },
      async (first) => {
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
      },
    );

    it('rejects an invalid name before touching the disk', async () => {
      const error = await failure(create({ name: 'feat/login' }));
      expect(error.code).toBe('worktree.invalid_name');
      expect(error.details?.['reason']).toBe('slash');
      expect(existsSync(join(home, 'worktrees'))).toBe(false);
    });

    it('is refused while the flag is off', async () => {
      flagEnabled = false;
      const error = await failure(create({ name: 'off' }));
      expect(error.code).toBe('worktree.disabled');
      expect(error.message).toContain('KIMI_CODE_EXPERIMENTAL_WORKTREE');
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
      describe('creates, lists, and removes worktrees from a bare repository linked worktree', () => {
        let realBare: string;
        let linked: string;
        let created: CreatedWorktree;
        let listing: Awaited<ReturnType<IWorktreeService['list']>>;
        let check: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;

        beforeEach(() => {
          const bare = join(root, 'bare.git');
          git(root, 'clone', '-q', '--bare', repo, bare);
          realBare = real(bare);
        });

        beforeEach(async () => {
          linked = join(root, 'bare-linked');
          git(realBare, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
          created = await service.create({ cwd: linked, name: 'from-bare' });
        });

        beforeEach(async () => {
          listing = await service.list(created.worktree.path);
          check = await service.inspectRemoval({
            repoRoot: realBare,
            path: created.worktree.path,
            deleteBranch: false,
          });
        });

        it('creates, lists, and removes worktrees from a bare repository linked worktree', async () => {
          expect(created.repoRoot).toBe(realBare);
          expect(created.sourceRoot).toBe(real(linked));
          expect(listing.repoRoot).toBe(realBare);
          expect(listing.currentCheckoutRoot).toBe(created.worktree.path);
          expect(listing.bare).toBe(true);
          expect(listing.repoBranch).toBeUndefined();
          expect(listing.repoHead).toBeUndefined();
          expect(listing.worktrees.map(({ name, managed }) => ({ name, managed }))).toEqual([
            { name: 'from-bare', managed: true },
            { name: 'bare-linked', managed: false },
          ]);
          expect(check.uncommittedFiles).toBe(0);

          await service.remove({
            repoRoot: realBare,
            path: created.worktree.path,
            deleteBranch: false,
            discard: { uncommittedFiles: 0, uniqueCommits: 0 },
          });
          expect(existsSync(created.worktree.path)).toBe(false);
        });
      });

      describe('creates, lists, and removes worktrees from a git submodule', () => {
        let sub: string;
        let realSub: string;
        let created: CreatedWorktree;
        let listing: Awaited<ReturnType<IWorktreeService['list']>>;

        beforeEach(() => {
          cpSync(templateSuper, join(root, 'super'), { recursive: true });
          sub = join(root, 'super', 'sub');
          realSub = real(sub);
        });

        beforeEach(async () => {
          created = await service.create({ cwd: sub, name: 'sub-wt' });
        });

        beforeEach(async () => {
          listing = await service.list(created.worktree.path);
        });

        beforeEach(async () => {
          await service.remove({
            repoRoot: realSub,
            path: created.worktree.path,
            deleteBranch: false,
            discard: { uncommittedFiles: 0, uniqueCommits: 0 },
          });
        });

        it('creates, lists, and removes worktrees from a git submodule', () => {
          expect(created.repoRoot).toBe(realSub);
          expect(created.sourceRoot).toBe(realSub);
          expect(listing.repoRoot).toBe(realSub);
          expect(listing.bare).toBe(false);
          expect(listing.worktrees.map((worktree) => worktree.name)).toEqual(['sub-wt']);
          expect(existsSync(created.worktree.path)).toBe(false);
        });
      });

      staged(
        'creates, lists, and removes worktrees from a separate-git-dir checkout with core.worktree',
        async () => {
          const separateGit = join(root, 'separate.git');
          const separateCheckout = join(root, 'separate-checkout');
          git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', separateGit, separateCheckout);
          appendFileSync(
            join(separateGit, 'config'),
            '[user]\n\temail = test@example.com\n\tname = Test\n[commit]\n\tgpgsign = false\n',
          );
          git(separateCheckout, 'config', 'core.worktree', real(separateCheckout));
          commitFile(separateCheckout, 'README.md', 'separate\n');
          const realSeparate = real(separateCheckout);
          const created = await service.create({ cwd: separateCheckout, name: 'sep-wt' });
          return { realSeparate, created };
        },
        async ({ realSeparate, created }) => {
          expect(created.repoRoot).toBe(realSeparate);

          const listing = await service.list(created.worktree.path);
          expect(listing.repoRoot).toBe(realSeparate);
          expect(listing.bare).toBe(false);
          expect(listing.worktrees.map((worktree) => worktree.name)).toEqual(['sep-wt']);

          await service.remove({
            repoRoot: realSeparate,
            path: created.worktree.path,
            deleteBranch: false,
            discard: { uncommittedFiles: 0, uniqueCommits: 0 },
          });
          expect(existsSync(created.worktree.path)).toBe(false);
        },
      );
    });

    staged(
      'maps the starting subdirectory into the worktree and falls back to the root',
      () => {
        commitFile(repo, 'packages/foo/index.ts', 'export {};\n');
        mkdirSync(join(repo, 'scratch', 'deep'), { recursive: true });
        commitFile(repo, '..cache/data.txt', 'ok\n');
        return Promise.resolve();
      },
      async () => {
        const mapped = await create({ name: 'mapped', cwd: join(repo, 'packages', 'foo') });
        expect(mapped.cwd).toBe(join(mapped.worktree.path, 'packages', 'foo'));
        expect(mapped.cwdFallback).toBe(false);

        const fallback = await create({ name: 'fallback', cwd: join(repo, 'scratch', 'deep') });
        expect(fallback.cwd).toBe(fallback.worktree.path);
        expect(fallback.cwdFallback).toBe(true);

        const dotdot = await create({ name: 'dotdot', cwd: join(repo, '..cache') });
        expect(dotdot.cwd).toBe(join(dotdot.worktree.path, '..cache'));
        expect(dotdot.cwdFallback).toBe(false);
      },
    );

    it.skipIf(isWindows)('copies ignored files listed in .worktreeinclude and nothing else', async () => {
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
      expect(statSync(join(wt, '.env')).mode & 0o777).toBe(0o640);
      expect(readFileSync(join(wt, 'config', 'app.local'), 'utf8')).toBe('local\n');
      expect(existsSync(join(wt, 'linked.env'))).toBe(false);
      expect(existsSync(join(wt, 'loose.txt'))).toBe(false);
      expect(readFileSync(join(created.worktree.path, 'tracked.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe('committed\n');
    });

    staged(
      'reports uncommitted source changes without carrying them over',
      () => {
        commitFile(repo, 'tracked.txt', 'committed\n');
        writeFileSync(join(repo, 'tracked.txt'), 'edited\n');
        writeFileSync(join(repo, 'new.txt'), 'new\n');
        return Promise.resolve();
      },
      async () => {
        const before = git(repo, 'status', '--porcelain');

        const created = await create({ name: 'dirty' });

        expect(created.sourceDirty).toBe(true);
        expect(git(repo, 'status', '--porcelain')).toBe(before);
        expect(readFileSync(join(created.worktree.path, 'tracked.txt'), 'utf8').replaceAll('\r\n', '\n')).toBe(
          'committed\n',
        );
        expect(existsSync(join(created.worktree.path, 'new.txt'))).toBe(false);
      },
    );

    it('prefers the setup script checked out in the new worktree without running it', async () => {
      commitFile(repo, '.kimi-code/worktree-setup.sh', 'touch ran\n');

      const created = await create({ name: 'scripted-committed' });

      expect(created.setupScript).toBe(join(created.worktree.path, '.kimi-code', 'worktree-setup.sh'));
      expect(existsSync(join(created.worktree.path, 'ran'))).toBe(false);
    });

    it('falls back to the source checkout setup script when the new worktree does not have one', async () => {
      mkdirSync(join(repo, '.kimi-code'));
      writeFileSync(join(repo, '.kimi-code', 'worktree-setup.sh'), 'touch ran\n');

      const created = await create({ name: 'scripted' });

      expect(created.setupScript).toBe(join(realRepo, '.kimi-code', 'worktree-setup.sh'));
      expect(existsSync(join(created.worktree.path, 'ran'))).toBe(false);
    });

    it('creates the requested branch', async () => {
      const created = await create({ name: 'desk', branch: 'desk-branch' });

      expect(created.worktree.branch).toBe('desk-branch');
      expect(git(created.worktree.path, 'symbolic-ref', '--short', 'HEAD')).toBe('desk-branch');
      expect(branches(repo)).toEqual(['desk-branch', 'main']);
    });

    it.skipIf(isWindows)('runs post-checkout hooks with HEAD attached to the requested branch', async () => {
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

    it.skipIf(isWindows)('cleans up the directory, registration and new branch when git fails', async () => {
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
      expect(registeredPaths(repo)).toEqual([realRepo]);
      expect(branches(repo)).toEqual(['main']);
    });

    it.skipIf(isWindows)('keeps an existing branch when git refuses to recreate it', async () => {
      git(repo, 'branch', 'taken');

      const error = await failure(create({ name: 'reuse', branch: 'taken' }));

      expect(error.code).toBe('worktree.git_failed');
      expect(branches(repo)).toEqual(['main', 'taken']);
      expect(existsSync(join(kimiDir(), 'reuse'))).toBe(false);
    });

    it.skipIf(isWindows)('kills a running git on cancel and leaves nothing behind', async () => {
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
      expect(registeredPaths(repo)).toEqual([realRepo]);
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
      expect(registeredPaths(repo)).toEqual([realRepo]);
    });

    it('cancels before git runs when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();

      const error = await failure(service.create({ cwd: repo, name: 'early' }, { signal: controller.signal }));

      expect(error.code).toBe('worktree.cancelled');
      expect(registeredPaths(repo)).toEqual([realRepo]);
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

      expect(listing.repoRoot).toBe(realRepo);
      expect(listing.currentCheckoutRoot).toBe(realRepo);
      expect(listing.bare).toBe(false);
      expect(listing.repoBranch).toBe('main');
      expect(listing.repoHead).toBe(alpha.worktree.head);
      expect(listing.worktrees).toEqual([
        { ...alpha.worktree, branch: 'alpha-branch' },
        { ...beta.worktree, missing: true },
        {
          path: real(external),
          name: 'aaa-user-worktree',
          head: alpha.worktree.head,
          branch: undefined,
          missing: false,
          managed: false,
        },
      ]);

      const fromExternal = await service.list(external);
      expect(fromExternal.currentCheckoutRoot).toBe(real(external));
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
      expect(created.worktree.path).toBe(join(kimiDir(), 'shared-name'));
    });

    it('lists the same worktrees from inside a Kimi worktree', async () => {
      const created = await create({ name: 'inside' });

      const listing = await service.list(created.worktree.path);

      expect(listing.repoRoot).toBe(realRepo);
      expect(listing.currentCheckoutRoot).toBe(created.worktree.path);
      expect(listing.worktrees.map((worktree) => worktree.name)).toEqual(['inside']);
    });

    it.skipIf(isWindows)('resolves symlinked paths to the realpath git records', async () => {
      const link = join(root, 'repo-link');
      symlinkSync(repo, link);
      const created = await service.create({ cwd: link, name: 'via-link' });

      expect(created.worktree.path).toBe(join(kimiDir(), 'via-link'));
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
        expect(created.worktree.path).toBe(join(real(home), 'worktrees', encodeWorkDirKey(privateRepo), 'tmp'));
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
        repoRoot: realRepo,
        checkoutRoot: realRepo,
        relativePath: '',
        kind: 'main',
        bare: false,
      });
      expect(await service.resolveCheckout(join(repo, 'packages', 'foo'))).toEqual({
        repoRoot: realRepo,
        checkoutRoot: realRepo,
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
        repoRoot: realRepo,
        checkoutRoot: created.worktree.path,
        relativePath: 'packages/foo',
        kind: 'managed',
        bare: false,
      });
      expect(await service.resolveCheckout(userWorktree)).toEqual({
        repoRoot: realRepo,
        checkoutRoot: real(userWorktree),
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
        repoRoot: real(bare),
        checkoutRoot: real(linked),
        relativePath: '',
        kind: 'linked',
        bare: true,
      });
    });
  });

  describe('locate', () => {
    it.skipIf(process.platform === 'win32')('identifies a Kimi worktree along with its project root', async () => {
      commitFile(repo, 'packages/foo/index.ts', 'export {};\n');
      const created = await create({ name: 'located' });
      mkdirSync(join(created.worktree.path, 'scratch'));
      const link = join(root, 'located-link');
      symlinkSync(created.worktree.path, link);
      const worktree = { root: created.worktree.path, name: 'located', repoRoot: realRepo };

      expect(await service.locate(join(created.worktree.path, 'packages', 'foo'))).toEqual({
        cwd: join(created.worktree.path, 'packages', 'foo'),
        projectRoot: realRepo,
        isGitRepo: true,
        worktree,
      });
      expect(await service.locate(join(created.worktree.path, 'scratch'))).toEqual({
        cwd: join(created.worktree.path, 'scratch'),
        projectRoot: realRepo,
        isGitRepo: true,
        worktree,
      });
      expect(await service.locate(`${link}/packages/foo/`)).toEqual({
        cwd: join(created.worktree.path, 'packages', 'foo'),
        projectRoot: realRepo,
        isGitRepo: true,
        worktree,
      });
    });

    it('omits worktree metadata outside Kimi worktrees or while the flag is off', async () => {
      const created = await create({ name: 'flagged' });
      const plain = join(root, 'plain');
      mkdirSync(plain);

      expect(await service.locate(repo)).toEqual({ cwd: repo, projectRoot: realRepo, isGitRepo: true });
      expect(await service.locate(plain)).toEqual({ cwd: plain, projectRoot: plain, isGitRepo: false });
      flagEnabled = false;
      expect(await service.locate(created.worktree.path)).toEqual({
        cwd: created.worktree.path,
        projectRoot: realRepo,
        isGitRepo: true,
      });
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
      expect(registeredPaths(repo)).toEqual([realRepo]);
    });

    it.skipIf(isWindows)('ignores copied ignored files when counting uncommitted work', async () => {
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

    staged(
      'refuses to drop uncommitted files unless told to',
      async () => {
        commitFile(repo, 'tracked.txt', 'committed\n');
        const created = await create({ name: 'edited' });
        const wt = created.worktree.path;
        writeFileSync(join(wt, 'tracked.txt'), 'edited\n');
        mkdirSync(join(wt, 'notes'));
        writeFileSync(join(wt, 'notes', 'a.md'), 'a\n');
        writeFileSync(join(wt, 'notes', 'b.md'), 'b\n');
        git(wt, 'mv', 'README.md', 'README.txt');
        return wt;
      },
      async (wt) => {
        expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).uncommittedFiles).toBe(4);
        const refused = await failure(service.remove(removal(wt)));
        expect(refused.code).toBe('worktree.has_uncommitted');
        expect(readFileSync(join(wt, 'tracked.txt'), 'utf8')).toBe('edited\n');

        await service.remove(removal(wt, { discard: { uncommittedFiles: 4, uniqueCommits: 0 } }));
        expect(existsSync(wt)).toBe(false);
        expect(registeredPaths(repo)).toEqual([realRepo]);
      },
    );

    describe('refuses to discard files or commits that appeared after the caller looked', () => {
      let wt: string;
      let agreed: { uncommittedFiles: number; uniqueCommits: number };
      let refusedUncommitted: Error2;
      let secondContent: string;
      let refusedCommits: Error2;

      beforeEach(async () => {
        const created = await create({ name: 'racy' });
        wt = created.worktree.path;
        commitFile(wt, 'one.txt', 'one\n');
        writeFileSync(join(wt, 'first.txt'), 'first\n');
        const seen = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
        agreed = { uncommittedFiles: seen.uncommittedFiles, uniqueCommits: seen.uniqueCommits };
      });

      beforeEach(async () => {
        writeFileSync(join(wt, 'second.txt'), 'second\n');
        refusedUncommitted = await failure(service.remove(removal(wt, { discard: agreed })));
        secondContent = readFileSync(join(wt, 'second.txt'), 'utf8');
        rmSync(join(wt, 'second.txt'));
        commitFile(wt, 'two.txt', 'two\n');
      });

      beforeEach(async () => {
        refusedCommits = await failure(service.remove(removal(wt, { discard: agreed })));
      });

      it('refuses to discard files or commits that appeared after the caller looked', async () => {
        expect(agreed).toEqual({ uncommittedFiles: 1, uniqueCommits: 1 });
        expect(refusedUncommitted.code).toBe('worktree.has_uncommitted');
        expect(secondContent).toBe('second\n');
        expect(refusedCommits.code).toBe('worktree.has_unique_commits');
        expect(existsSync(join(wt, 'two.txt'))).toBe(true);

        await service.remove(removal(wt, { discard: 'all' }));
        expect(existsSync(wt)).toBe(false);
      });
    });

    describe('counts edits that skip-worktree or assume-unchanged hide from git status', () => {
      const files = ['skipped.txt', 'assumed.txt', 'assumed-deleted.txt', 'assumed-dir.txt', 'untouched.txt', 'sparse.txt'];
      let wt: string;

      beforeEach(async () => {
        const created = await create({ name: 'hidden-edits' });
        wt = created.worktree.path;
        for (const file of files) writeFileSync(join(wt, file), 'committed\n');
        git(wt, 'add', '--', ...files);
        git(wt, 'commit', '-q', '-m', 'add hidden-edit fixtures');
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
      });

      let seen: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;
      let refused: Error2;

      beforeEach(async () => {
        expect(git(wt, 'status', '--porcelain')).toBe('');
        seen = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
        refused = await failure(service.remove(removal(wt)));
      });

      it('counts edits that skip-worktree or assume-unchanged hide from git status', async () => {
        const expectedCount = isWindows ? 4 : 5;
        expect(seen.uncommittedFiles).toBe(expectedCount);
        expect(refused.code).toBe('worktree.has_uncommitted');
        expect(readFileSync(join(wt, 'skipped.txt'), 'utf8')).toBe('local edit\n');

        await service.remove(removal(wt, { discard: { uncommittedFiles: expectedCount, uniqueCommits: 0 } }));
        expect(existsSync(wt)).toBe(false);
      });
    });

    it('refuses removal while the worktree flag is off', async () => {
      const created = await create({ name: 'flag-off-remove' });
      flagEnabled = false;

      const error = await failure(service.remove(removal(created.worktree.path)));
      expect(error.code).toBe('worktree.disabled');
      expect(existsSync(created.worktree.path)).toBe(true);
    });

    staged(
      'rejects non-finite or negative discard thresholds instead of bypassing removal guards',
      async () => {
        const created = await create({ name: 'nan-discard' });
        const wt = created.worktree.path;
        writeFileSync(join(wt, 'dirty.txt'), 'dirty\n');
        return wt;
      },
      async (wt) => {
        for (const bad of [
          { uncommittedFiles: Number.NaN, uniqueCommits: 0 },
          { uncommittedFiles: 0, uniqueCommits: Number.NaN },
          { uncommittedFiles: Number.POSITIVE_INFINITY, uniqueCommits: 0 },
          { uncommittedFiles: -1, uniqueCommits: 0 },
        ]) {
          await expect(service.remove(removal(wt, { discard: bad }))).rejects.toThrow(/discard/i);
          expect(existsSync(wt)).toBe(true);
        }
      },
    );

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

    staged(
      'counts commits that only a detached worktree holds',
      async () => {
        const created = await create({ name: 'detached-work' });
        const wt = created.worktree.path;
        commitFile(wt, 'work.txt', 'work\n');
        return {
          wt,
          tip: git(wt, 'rev-parse', 'HEAD'),
          before: await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false }),
          refused: await failure(service.remove(removal(wt))),
        };
      },
      async ({ wt, tip, before, refused }) => {
        expect(before.uniqueCommits).toBe(1);
        expect(refused.code).toBe('worktree.has_unique_commits');

        git(repo, 'branch', 'keep', tip);
        expect((await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })).uniqueCommits).toBe(0);
        await service.remove(removal(wt));
        expect(existsSync(wt)).toBe(false);
      },
    );

    describe('counts unpushed, unmerged branch commits only when the branch goes too', () => {
      let wt: string;

      beforeEach(async () => {
        const created = await create({ name: 'topic-work' });
        wt = created.worktree.path;
        git(wt, 'switch', '-q', '-c', 'topic');
        commitFile(wt, 'topic.txt', 'topic\n');
      });

      let withBranch: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;
      let withoutBranch: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;
      let refused: Error2;

      beforeEach(async () => {
        withBranch = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: true });
        withoutBranch = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
        refused = await failure(service.remove(removal(wt, { deleteBranch: true })));
      });

      it('counts unpushed, unmerged branch commits only when the branch goes too', async () => {
        expect(withBranch).toMatchObject({ branch: 'topic', uniqueCommits: 1 });
        expect(withoutBranch.uniqueCommits).toBe(0);
        expect(refused.code).toBe('worktree.has_unique_commits');
        expect(branches(repo)).toContain('topic');

        await service.remove(removal(wt, { deleteBranch: true, discard: { uncommittedFiles: 0, uniqueCommits: 1 } }));
        expect(existsSync(wt)).toBe(false);
        expect(branches(repo)).toEqual(['main']);
      });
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

      expect(registeredPaths(repo)).toEqual([realRepo]);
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

    it('inspects and removes external linked worktrees of the repository', async () => {
      const userWorktree = join(root, 'user-worktree');
      git(repo, 'worktree', 'add', '-q', '-b', 'user-branch', userWorktree, 'HEAD');
      const realUserWorktree = real(userWorktree);
      writeFileSync(join(userWorktree, 'draft.txt'), 'draft\n');

      const check = await service.inspectRemoval({
        repoRoot: realRepo,
        path: userWorktree,
        deleteBranch: true,
      });
      expect(check).toMatchObject({
        path: realUserWorktree,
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
      expect(registeredPaths(repo)).toEqual([realRepo]);
    });

    it.skipIf(isWindows)('ignores a managed worktree path replaced by a symlink to a sibling worktree', async () => {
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

    describe('detects initialized git submodules and requires force to remove the worktree', () => {
      let beforeInit: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;
      let check: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;
      let refused: Error2;

      beforeEach(() => {
        rmSync(subFixtureRoot, { recursive: true, force: true });
        cpSync(subFixtureTemplate, subFixtureRoot, { recursive: true });
        repo = subFixtureRepo;
        realRepo = real(subFixtureRepo);
      });

      beforeEach(async () => {
        beforeInit = await service.inspectRemoval({
          repoRoot: realRepo,
          path: subFixturePlain,
          deleteBranch: false,
        });
        check = await service.inspectRemoval({ repoRoot: realRepo, path: subFixtureSub, deleteBranch: false });
      });

      beforeEach(async () => {
        refused = await failure(service.remove(removal(subFixtureSub, { discard: 'all' })));
      });

      it('detects initialized git submodules and requires force to remove the worktree', async () => {
        expect(beforeInit.hasSubmodules).toBeUndefined();
        expect(check.hasSubmodules).toBe(true);
        expect(refused.code).toBe('worktree.git_failed');
        expect(refused.details?.['stderr']).toContain('submodules');
        expect(existsSync(subFixtureSub)).toBe(true);

        await service.remove({ ...removal(subFixtureSub), force: true });
        expect(existsSync(subFixtureSub)).toBe(false);
        expect(registeredPaths(repo)).toEqual([realRepo, real(subFixturePlain)]);
      });
    });

    describe('detects locked worktrees (including unavailable removable-drive paths) and requires force to remove them', () => {
      let wt: string;
      let check: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;
      let refused: Error2;
      let existedBefore: boolean;
      let listedMissing: Awaited<ReturnType<IWorktreeService['list']>>;
      let checkMissing: Awaited<ReturnType<IWorktreeService['inspectRemoval']>>;

      beforeEach(async () => {
        const created = await create({ name: 'locked-wt' });
        wt = created.worktree.path;
        git(repo, 'worktree', 'lock', '--reason', 'on external drive', wt);
      });

      beforeEach(async () => {
        check = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
        refused = await failure(service.remove(removal(wt, { discard: 'all' })));
        existedBefore = existsSync(wt);
      });

      beforeEach(async () => {
        rmSync(wt, { recursive: true, force: true });
        listedMissing = await service.list(repo);
        checkMissing = await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false });
      });

      it('detects locked worktrees (including unavailable removable-drive paths) and requires force to remove them', async () => {
        expect(check.locked).toBe(true);
        expect(check.missing).toBe(false);
        expect(refused.code).toBe('worktree.git_failed');
        expect(refused.details?.['stderr']).toContain('locked');
        expect(existedBefore).toBe(true);
        expect(listedMissing.worktrees.find((item) => item.name === 'locked-wt')?.missing).toBe(true);
        expect(checkMissing.locked).toBe(true);
        expect(checkMissing.missing).toBe(true);

        await service.remove({ ...removal(wt), force: true });
        expect(registeredPaths(repo)).toEqual([realRepo]);
      });
    });
  });

  describe('runSetupScript', () => {
    function writeScript(body: string): void {
      mkdirSync(join(repo, '.kimi-code'), { recursive: true });
      writeFileSync(join(repo, '.kimi-code', 'worktree-setup.sh'), body);
    }

    it.skipIf(isWindows)('runs in the worktree root with both directories in the environment', async () => {
      writeScript('echo "source=$KIMI_CODE_WORKTREE_SOURCE_DIR"\necho "dir=$KIMI_CODE_WORKTREE_DIR"\necho "pwd=$(pwd -P)"\necho oops >&2\nexit 3\n');
      const created = await create({ name: 'setup' });
      let output = '';

      const result = await service.runSetupScript(
        { worktreePath: created.worktree.path, sourceRoot: created.sourceRoot },
        { onOutput: (text) => (output += text) },
      );

      expect(result.exitCode).toBe(3);
      expect(output).toContain(`source=${realRepo}\n`);
      expect(output).toContain(`dir=${created.worktree.path}\n`);
      expect(output).toContain(`pwd=${created.worktree.path}\n`);
      expect(output).toContain('oops\n');
    });

    it.skipIf(isWindows)('runs the setup script from the new worktree when checked out there', async () => {
      const initial = git(repo, 'rev-parse', 'HEAD');
      commitFile(repo, '.kimi-code/worktree-setup.sh', 'echo "variant=committed"\necho "self=$0"\n');
      writeScript('echo "variant=local-uncommitted"\necho "self=$0"\n');

      const fromHead = await create({ name: 'from-head' });
      let headOutput = '';
      const headResult = await service.runSetupScript(
        { worktreePath: fromHead.worktree.path, sourceRoot: fromHead.sourceRoot },
        { onOutput: (text) => (headOutput += text) },
      );

      expect(headResult.exitCode).toBe(0);
      expect(headOutput).toContain('variant=committed\n');
      expect(headOutput).toContain(`self=${join(fromHead.worktree.path, '.kimi-code', 'worktree-setup.sh')}\n`);

      const fromOlder = await create({ name: 'from-older', base: initial });
      let olderOutput = '';
      const olderResult = await service.runSetupScript(
        { worktreePath: fromOlder.worktree.path, sourceRoot: fromOlder.sourceRoot },
        { onOutput: (text) => (olderOutput += text) },
      );

      expect(olderResult.exitCode).toBe(0);
      expect(olderOutput).toContain('variant=local-uncommitted\n');
      expect(olderOutput).toContain(`self=${join(realRepo, '.kimi-code', 'worktree-setup.sh')}\n`);
    });

    it.skipIf(isWindows)('uses the local environment shellPath and shellPathBridge when available', async () => {
      commitFile(repo, '.kimi-code/worktree-setup.sh', 'echo "unused"\n');
      const fakeShell = join(root, 'fake-bash.sh');
      writeFileSync(fakeShell, '#!/bin/sh\necho "runner=host-shell"\necho "arg=$1"\n');
      chmodSync(fakeShell, 0o755);
      hostShellPath = fakeShell;
      shellPathBridge = {
        toShellPath: (nativePath) => `/bridged${nativePath}`,
        fromShellPath: (shellPath) => shellPath,
      };

      const created = await create({ name: 'host-shell' });
      let output = '';
      const result = await service.runSetupScript(
        { worktreePath: created.worktree.path, sourceRoot: created.sourceRoot },
        { onOutput: (text) => (output += text) },
      );

      expect(result.exitCode).toBe(0);
      expect(output).toContain('runner=host-shell\n');
      expect(output).toContain(`arg=/bridged${join(created.worktree.path, '.kimi-code', 'worktree-setup.sh')}\n`);
    });

    it.skipIf(isWindows)('returns once the script exits even if a background child holds its output', async () => {
      writeScript('sleep 5 &\necho done\n');
      const created = await create({ name: 'background-setup' });
      const started = Date.now();

      const result = await service.runSetupScript({ worktreePath: created.worktree.path, sourceRoot: created.sourceRoot });

      expect(result.exitCode).toBe(0);
      expect(Date.now() - started).toBeLessThan(4_000);
    });

    it.skipIf(isWindows)('kills the script on cancel', async () => {
      writeScript('echo started\nsleep 30\n');
      const created = await create({ name: 'slow-setup' });
      const controller = new AbortController();
      const started = Date.now();

      const error = await failure(
        service.runSetupScript(
          { worktreePath: created.worktree.path, sourceRoot: created.sourceRoot },
          {
            signal: controller.signal,
            onOutput: () => {
              controller.abort();
            },
          },
        ),
      );

      expect(error.code).toBe('worktree.cancelled');
      expect(Date.now() - started).toBeLessThan(10_000);
    });

    it('refuses runSetupScript while the worktree flag is off', async () => {
      writeScript('echo ran\n');
      const created = await create({ name: 'flag-off-setup' });
      flagEnabled = false;

      const error = await failure(
        service.runSetupScript({ worktreePath: created.worktree.path, sourceRoot: created.sourceRoot }),
      );
      expect(error.code).toBe('worktree.disabled');
    });

    it.skipIf(isWindows)('keeps draining output when onOutput throws', async () => {
      writeScript('head -c 200000 /dev/zero | tr "\\0" "a"\n');
      const created = await create({ name: 'noisy-callback' });

      const result = await service.runSetupScript(
        { worktreePath: created.worktree.path, sourceRoot: created.sourceRoot },
        {
          onOutput: () => {
            throw new Error('listener failed');
          },
        },
      );
      expect(result.exitCode).toBe(0);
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
      indexed.push({ id, workspaceId: 'wd_project', cwd, createdAt: 0, updatedAt: 0, archived: false });
      return sessionDirOf(home, projectPersistenceScope('sessions', 'wd_project'), id);
    }

    function removal(path: string): Parameters<IWorktreeService['remove']>[0] {
      return { repoRoot: realRepo, path, deleteBranch: false, discard: { uncommittedFiles: 0, uniqueCommits: 0 } };
    }

    staged(
      'reports open and closed sessions and refuses removal while another session is open',
      async () => {
        const created = await create({ name: 'busy' });
        const wt = created.worktree.path;
        const open = presence.markOpen(indexSession('open-here', join(wt, 'packages')));
        indexSession('closed-here', wt);
        indexSession('in-source', realRepo);
        indexed.push({ id: 'remote', workspaceId: 'wd_project', cwd: wt, environmentId: 'sandbox', createdAt: 0, updatedAt: 0, archived: false });
        const inspect = { repoRoot: realRepo, path: wt, deleteBranch: false };
        return {
          wt,
          open,
          seen: await service.inspectRemoval(inspect),
          excluded: await service.inspectRemoval({ ...inspect, excludeSessionId: 'open-here' }),
        };
      },
      async ({ wt, open, seen, excluded }) => {
        expect(seen).toMatchObject({ openSessionIds: ['open-here'], closedSessionCount: 1 });
        expect(excluded).toMatchObject({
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
      },
    );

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
      expect(JSON.parse(readFileSync(join(markers, written[0]!), 'utf8'))).toMatchObject({
        version: 1,
        pid: process.pid,
        hostname: hostname(),
      });
      first.dispose();
      expect(readdirSync(markers)).toHaveLength(1);
      second.dispose();
      second.dispose();
      expect(readdirSync(markers)).toEqual([]);
    });

    staged(
      'keeps a worktree busy when another client holds a live marker for the excluded session',
      async () => {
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
        return { wt, own, seen: await service.inspectRemoval(inspect) };
      },
      async ({ wt, own, seen }) => {
        expect(seen).toMatchObject({ openSessionIds: ['shared'] });
        expect((await failure(service.remove({ ...removal(wt), excludeSessionId: 'shared' }))).code).toBe('worktree.in_use');
        expect(existsSync(wt)).toBe(true);
        own.dispose();
      },
    );

    staged(
      'persists presence markers even when the worktree flag is off so another flag-enabled client sees the open session',
      async () => {
        const created = await create({ name: 'flag-off-open' });
        const wt = created.worktree.path;
        const sessionDir = indexSession('early', wt);
        const markers = join(sessionDir, SESSION_PRESENCE_DIR);

        flagEnabled = false;
        const open = presence.markOpen(sessionDir);
        const written = readdirSync(markers);
        flagEnabled = true;
        return {
          wt,
          open,
          markers,
          written,
          seen: await service.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false }),
          refused: await failure(service.remove(removal(wt))),
        };
      },
      async ({ wt, open, markers, written, seen, refused }) => {
        expect(written).toHaveLength(1);
        expect(seen).toMatchObject({ openSessionIds: ['early'], closedSessionCount: 0 });
        expect(refused.code).toBe('worktree.in_use');

        open.dispose();
        expect(readdirSync(markers)).toEqual([]);
        await service.remove(removal(wt));
        expect(existsSync(wt)).toBe(false);
      },
    );
  });

  describe('process stream and cancellation edge cases', () => {
    function buildCustomProcessService(customProcess: Pick<HostProcessService, 'spawn'>): {
      readonly service: IWorktreeService;
      readonly dispose: () => void;
    } {
      const localDisposables = new DisposableStore();
      const env = { process: customProcess } as unknown as Environment;
      const lease = { environment: env, track: <U>(resource: U): U => resource, dispose: () => {} };
      const hostFs = new HostFileSystem();
      const ix = createServices(localDisposables, {
        additionalServices: (reg) => {
          reg.defineInstance(IHostFileSystem, hostFs);
          reg.definePartialInstance(IProjectService, {
            peekImplicit: (dir: string) => Promise.resolve({ id: encodeWorkDirKey(dir), root: dir }),
          });
          reg.definePartialInstance(IEnvironmentService, {
            _serviceBrand: undefined,
            ready: Promise.resolve(),
            inspect: () => env,
            acquire: () => lease,
            acquireWhenReady: () => Promise.resolve(lease),
          });
          reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
          reg.definePartialInstance(ISessionIndex, { listRecent: () => Promise.resolve({ items: [] }) });
          reg.definePartialInstance(ILogService, { warn: () => {} });
          reg.define(ISessionPresence, SessionPresenceService);
          reg.defineInstance(IFlagService, stubFlag(true));
          reg.define(IWorktreeService, WorktreeService);
        },
      });
      return { service: ix.get(IWorktreeService), dispose: () =>{  localDisposables.dispose(); } };
    }

    function withCustomProcess<T>(
      customProcess: Pick<HostProcessService, 'spawn'>,
      run: (customService: IWorktreeService) => Promise<T>,
    ): Promise<T> {
      const built = buildCustomProcessService(customProcess);
      return run(built.service).finally(() => {
        built.dispose();
      });
    }

    function hangingStdoutProcess(
      realProcess: HostProcessService,
      markWritten: () => void,
    ): Pick<HostProcessService, 'spawn'> {
      return {
        spawn: async (command, args, options) => {
          const proc = await realProcess.spawn(command, args, options);
          if (args?.[0] !== 'status') return proc;
          const hangingStdout = new PassThrough();
          const chunks: Buffer[] = [];
          proc.stdout.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          proc.stdout.on('end', () => {
            for (const chunk of chunks) hangingStdout.write(chunk);
            markWritten();
          });
          return {
            ...proc,
            stdin: proc.stdin,
            stdout: hangingStdout,
            stderr: proc.stderr,
            wait: () => proc.wait(),
            kill: (sig?: NodeJS.Signals) => proc.kill(sig),
            dispose: () => {
              hangingStdout.destroy();
              return proc.dispose();
            },
          };
        },
      };
    }

    function failingRemoveProcess(
      realProcess: HostProcessService,
      controller: AbortController,
    ): Pick<HostProcessService, 'spawn'> {
      return {
        spawn: async (command, args, options) => {
          if (args?.[0] === 'worktree' && args[1] === 'remove') {
            const stdout = new PassThrough();
            const stderr = new PassThrough();
            stdout.end();
            stderr.end('fatal: could not remove worktree\n');
            return {
              pid: 0,
              exitCode: 1,
              stdin: new PassThrough(),
              stdout,
              stderr,
              wait: () => Promise.resolve(1),
              kill: async () => {},
              dispose: () => {
                stdout.destroy();
                stderr.destroy();
              },
            } as unknown as IHostProcess;
          }
          const proc = await realProcess.spawn(command, args, options);
          if (args?.[0] !== 'ls-files') return proc;
          return {
            ...proc,
            get exitCode(): number | null {
              return proc.exitCode;
            },
            stdin: proc.stdin,
            stdout: proc.stdout,
            stderr: proc.stderr,
            wait: async () => {
              const code = await proc.wait();
              controller.abort();
              return code;
            },
            kill: (sig?: NodeJS.Signals) => proc.kill(sig),
            dispose: () => proc.dispose(),
          };
        },
      };
    }

    it('waits for complete captured git stdout beyond OUTPUT_GRACE_MS before trusting removal counts', async () => {
      const created = await create({ name: 'slow-stdout' });
      const wt = created.worktree.path;
      const realProcess = new HostProcessService();
      let markScheduled!: () => void;
      const scheduled = new Promise<void>((resolve) => {
        markScheduled = resolve;
      });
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
            markScheduled();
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
      jest.useFakeTimers();
      try {
        const pending = withCustomProcess(delayedProcess, (customService) =>
          customService.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false }),
        );
        await scheduled;
        await jest.advanceTimersByTime(1_200);
        const check = await pending;
        expect(check.uncommittedFiles).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('gives up on an output stream that never closes instead of waiting out the git timeout', async () => {
      const created = await create({ name: 'hanging-stdout' });
      const wt = created.worktree.path;
      const realProcess = new HostProcessService();
      let markWritten!: () => void;
      const written = new Promise<void>((resolve) => {
        markWritten = resolve;
      });
      const hangingProcess = hangingStdoutProcess(realProcess, markWritten);

      const pending = withCustomProcess(hangingProcess, (customService) =>
        customService
          .inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false })
          .then(
            () => undefined,
            (error: unknown) => error,
          ),
      );
      await written;
      const outcome = await Promise.race([
        pending,
        Bun.sleep(4_000).then(() => 'still-waiting' as const),
      ]);

      expect(outcome).not.toBe('still-waiting');
      expect((outcome as Error2).message).toContain('output stream did not close within 1s');
    }, 30_000);

    it('reports a cleanup failure when an added worktree cannot be deregistered', async () => {
      writeFileSync(join(repo, '.worktreeinclude'), 'node_modules\n');
      const realProcess = new HostProcessService();
      const controller = new AbortController();
      const failingRemove = failingRemoveProcess(realProcess, controller);

      const error = await withCustomProcess(failingRemove, (customService) =>
        failure(
          customService.create(
            { cwd: repo, name: 'cleanup-failure' },
            { signal: controller.signal },
          ),
        ),
      );

      expect(error.code).toBe('worktree.cancelled');
      expect(error.message).toContain(
        'Cleaning up after the failed worktree creation also failed',
      );
      expect(String(error.details?.['cleanupError'])).toContain('could not deregister');
    }, 30_000);

    describe('rolls back a newly created branch when cancellation races update-ref completion', () => {
      let controller: AbortController;
      let custom: ReturnType<typeof buildCustomProcessService>;
      let error: Error2;

      beforeEach(() => {
        controller = new AbortController();
        const realProcess = new HostProcessService();
        const racingProcess: Pick<HostProcessService, 'spawn'> = {
          spawn: async (command, args, options) => {
            const proc = await realProcess.spawn(command, args, options);
            if (args?.[0] !== 'update-ref' || args[1] !== 'refs/heads/raced-branch') return proc;
            return {
              ...proc,
              get exitCode(): number | null {
                return proc.exitCode;
              },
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
        custom = buildCustomProcessService(racingProcess);
      });

      beforeEach(async () => {
        error = await failure(
          custom.service.create({ cwd: repo, name: 'raced', branch: 'raced-branch' }, { signal: controller.signal }),
        );
      });

      afterEach(() => {
        custom.dispose();
      });

      it('rolls back a newly created branch when cancellation races update-ref completion', () => {
        expect(error.code).toBe('worktree.cancelled');
        expect(branches(repo)).toEqual(['main']);
        expect(existsSync(join(kimiDir(), 'raced'))).toBe(false);
      });
    });
  });

  describe('cleanup failures and unusual index paths', () => {
    function scriptedProcess(
      respond: (stdin: string) => {
        readonly exitCode: number;
        readonly stdout: string;
        readonly stderr: string;
      },
    ): IHostProcess {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const chunks: string[] = [];
      let exitCode = 0;
      let settle!: () => void;
      const finished = new Promise<void>((resolve) => {
        settle = resolve;
      });
      stdin.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      });
      stdin.on('end', () => {
        const result = respond(chunks.join(''));
        exitCode = result.exitCode;
        if (result.stdout !== '') stdout.write(result.stdout);
        if (result.stderr !== '') stderr.write(result.stderr);
        stdout.end();
        stderr.end();
        settle();
      });
      return {
        _serviceBrand: undefined,
        pid: process.pid,
        exitCode: null,
        stdin,
        stdout,
        stderr,
        wait: async () => {
          await finished;
          return exitCode;
        },
        kill: async () => {},
        dispose: () => {},
      };
    }

    function withCustomHost<T>(
      overrides: {
        readonly fs?: IHostFileSystem;
        readonly process?: Pick<HostProcessService, 'spawn'>;
      },
      run: (customService: IWorktreeService) => Promise<T>,
    ): Promise<T> {
      const localDisposables = new DisposableStore();
      const environment = {
        process: overrides.process ?? new HostProcessService(),
      } as unknown as Environment;
      const lease = { environment, track: <U>(resource: U): U => resource, dispose: () => {} };
      const ix = createServices(localDisposables, {
        additionalServices: (reg) => {
          reg.defineInstance(IHostFileSystem, overrides.fs ?? new HostFileSystem());
          reg.definePartialInstance(IProjectService, {
            peekImplicit: (dir: string) => Promise.resolve({ id: encodeWorkDirKey(dir), root: dir }),
          });
          reg.definePartialInstance(IEnvironmentService, {
            _serviceBrand: undefined,
            ready: Promise.resolve(),
            inspect: () => environment,
            acquire: () => lease,
            acquireWhenReady: () => Promise.resolve(lease),
          });
          reg.definePartialInstance(IBootstrapService, { homeDir: home, scope: () => 'sessions' });
          reg.definePartialInstance(ISessionIndex, { listRecent: () => Promise.resolve({ items: [] }) });
          reg.definePartialInstance(ILogService, { warn: () => {} });
          reg.define(ISessionPresence, SessionPresenceService);
          reg.defineInstance(IFlagService, stubFlag(true));
          reg.define(IWorktreeService, WorktreeService);
        },
      });
      return run(ix.get(IWorktreeService)).finally(() => {
        localDisposables.dispose();
      });
    }

    it('reports a cleanup failure instead of swallowing it', async () => {
      const realFs = new HostFileSystem();
      const failingFs = Object.create(realFs) as IHostFileSystem;
      failingFs.remove = () => Promise.reject(new Error('device busy'));
      const controller = new AbortController();

      const error = await withCustomHost({ fs: failingFs }, (customService) =>
        failure(
          customService.create(
            { cwd: repo, name: 'cleanup-fails' },
            {
              signal: controller.signal,
              onEvent: (event) => {
                if (event.type === 'step' && event.step === 'add' && event.status === 'finished') {
                  controller.abort();
                }
              },
            },
          ),
        ),
      );

      expect(error.code).toBe('worktree.cancelled');
      expect(error.message).toContain('device busy');
      expect(error.details?.['cleanupError']).toContain('device busy');
    });

    it('counts a hidden index entry whose path contains a newline instead of failing the check', async () => {
      const created = await create({ name: 'newline-hidden' });
      const wt = created.worktree.path;
      commitFile(wt, 'plain.txt', 'committed\n');
      git(wt, 'update-index', '--assume-unchanged', 'plain.txt');
      const object = git(wt, 'rev-parse', 'HEAD:plain.txt');
      const newlinePath = 'we\nird.txt';
      const listed = `h 100644 ${object} 0\tplain.txt\0h 100644 ${object} 0\t${newlinePath}\0`;

      const realFs = new HostFileSystem();
      const fs = Object.create(realFs) as IHostFileSystem;
      fs.lstat = (path: string) =>
        Promise.resolve(
          path.endsWith(newlinePath)
            ? { isFile: true, isDirectory: false, isSymbolicLink: false, size: 1 }
            : realFs.lstat(path),
        );

      const realProcess = new HostProcessService();
      const fakeProcess: Pick<HostProcessService, 'spawn'> = {
        spawn: (command, args, options) => {
          const cwd = options?.cwd ?? '';
          if (args?.[0] === 'ls-files') {
            return Promise.resolve(scriptedProcess(() => ({ exitCode: 0, stdout: listed, stderr: '' })));
          }
          if (args?.[0] === 'hash-object' && args.includes('--stdin-paths')) {
            return Promise.resolve(
              scriptedProcess((stdin) => {
                const lines = stdin.split('\n').filter((line) => line !== '');
                const missing = lines.find((line) => !existsSync(join(cwd, line)));
                if (missing !== undefined) {
                  return {
                    exitCode: 128,
                    stdout: '',
                    stderr: `fatal: could not open '${missing}' for reading: No such file or directory`,
                  };
                }
                return {
                  exitCode: 0,
                  stdout: `${lines.map(() => object).join('\n')}\n`,
                  stderr: '',
                };
              }),
            );
          }
          if (args?.[0] === 'hash-object') {
            return Promise.resolve(scriptedProcess(() => ({ exitCode: 0, stdout: `${object}\n`, stderr: '' })));
          }
          return Promise.resolve(realProcess.spawn(command, args, options));
        },
      };

      const check = await withCustomHost({ fs, process: fakeProcess }, (customService) =>
        customService.inspectRemoval({ repoRoot: realRepo, path: wt, deleteBranch: false }),
      );

      expect(check.uncommittedFiles).toBe(0);
    });
  });
});
