import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { createGitWorktree, removeDirectory, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, fakeModelConfig, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { join } from 'pathe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import '#/index';
import type { ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { IAgentLoopService } from '#/agent/loop/loop';
import { bootstrap } from '#/app/composition/bootstrap';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { ISessionLockService, sessionOccupiedError } from '#/persistence/interface/sessionLock';
import { ISessionAdditionalDirs } from '#/session/additionalDirs/additionalDirs';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

const OPEN = 'session-open';
const SIBLING = 'session-sibling';
const COPY = 'session-copy';

describe('additional directories of a session', () => {
  let root: string;
  let homeDir: string;
  let main: string;
  let worktree: string;
  let docs: string;
  let notes: string;
  let model: FakeModel;
  let app: Scope | undefined;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'kimi-session-dirs-')));
    main = join(root, 'repo');
    worktree = join(root, 'worktrees/fix');
    await createGitWorktree({ main, worktree }, { files: { 'README.md': 'hello\n' } });
  });

  afterAll(async () => {
    await removeDirectory(root);
  });

  beforeEach(async () => {
    homeDir = await mkdtemp(join(root, 'home-'));
    docs = join(homeDir, 'extra/docs');
    notes = join(homeDir, 'extra/notes');
    await mkdir(docs, { recursive: true });
    await mkdir(notes, { recursive: true });
    await writeFile(join(docs, 'only-in-docs.txt'), 'x');
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } });
    startApp();
  });

  afterEach(async () => {
    await stopApp();
    model.verify();
    await model.close();
  });

  function startApp(): void {
    app = bootstrap(
      { homeDir, clientIdentity: stubClientIdentity, env: { ...process.env }, args: { clientKind: 'cli' } },
      logSeed({
        level: 'off',
        globalLogPath: join(homeDir, 'logs/kimi-code.log'),
        globalMaxBytes: 1024 * 1024,
        globalFiles: 1,
        sessionMaxBytes: 1024 * 1024,
        sessionFiles: 1,
      }),
    ).app;
  }

  async function stopApp(): Promise<void> {
    if (app === undefined) return;
    app.dispose();
    await app.instantiation.disposeAsync();
    app = undefined;
    await drainAppendLogRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainSessionMetadataWrites();
    await drainLogCloses();
  }

  async function restartApp(): Promise<void> {
    await stopApp();
    startApp();
  }

  const sessions = () => app!.accessor.get(ISessionManager);
  const open = (sessionId: string, additionalDirs?: readonly string[], workDir = main) =>
    sessions().create({ workDir, sessionId, additionalDirs });
  const own = (session: ISessionScopeHandle) => session.accessor.get(ISessionAdditionalDirs);
  const dirsOf = (session: ISessionScopeHandle | undefined) =>
    session!.accessor.get(ISessionWorkspaceContext).additionalDirs;
  const listed = async (sessionId: string) =>
    (await app!.accessor.get(ISessionIndex).get(sessionId))?.additionalDirs;
  const found = async (session: ISessionScopeHandle) =>
    (await session.accessor.get(ISessionWorkdir).fs.search({ query: 'only-in-docs', limit: 10, follow_gitignore: true }))
      .items.length;

  async function ask(session: ISessionScopeHandle, text: string): Promise<void> {
    model.script(say('Done.'));
    const loop = session.accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentLoopService);
    void loop.submit({ role: 'user', content: [{ type: 'text', text }] });
    await loop.settled();
  }

  it('opens a directory to the session it was given to and to no other session of the project', async () => {
    const before = await open(SIBLING);
    const session = await open(OPEN, [docs]);
    const after = await open('session-after');

    expect(dirsOf(session)).toEqual([docs]);
    expect(await found(session)).toBe(1);
    for (const other of [before, after]) {
      expect(dirsOf(other)).toEqual([]);
      expect(await found(other)).toBe(0);
    }
  });

  it('opens a directory added midway to that session at once, and tells only its model', async () => {
    const session = await sessions().create({ workDir: main, sessionId: OPEN, ensureMainAgent: true });
    const sibling = await sessions().create({ workDir: main, sessionId: SIBLING, ensureMainAgent: true });
    await ask(session, 'Hello.');
    await ask(sibling, 'Hello.');

    expect(await own(session).add({ path: docs, persist: false })).toEqual({ additionalDirs: [docs], persisted: false });

    expect(dirsOf(session)).toEqual([docs]);
    expect(dirsOf(sibling)).toEqual([]);
    expect(await found(session)).toBe(1);
    expect(await found(sibling)).toBe(0);
    await ask(session, 'Which directories?');
    const reminders = model.requests('main').at(-1)!.remindersSinceReply.join('\n');
    expect(reminders).toContain('Project directory configuration changed.');
    expect(reminders).toContain(docs);
    expect(reminders).not.toContain('# Environment');
    await ask(sibling, 'Which directories?');
    expect(model.requests('main').at(-1)!.remindersSinceReply.join('\n')).not.toContain(docs);
  });

  it('shares a remembered directory with the project without saving it to the session', async () => {
    const session = await open(OPEN);
    const sibling = await open(SIBLING);

    expect(await own(session).add({ path: docs })).toEqual({ additionalDirs: [docs], persisted: true });

    expect(own(session).dirs).toEqual([]);
    expect(dirsOf(session)).toEqual([docs]);
    expect(dirsOf(sibling)).toEqual([docs]);
    expect(await listed(OPEN)).toBeUndefined();

    await restartApp();
    expect(dirsOf(await sessions().resume(SIBLING))).toEqual([docs]);
    expect(dirsOf(await open(COPY))).toEqual([docs]);
  });

  it('resumes a session saved before directories were recorded, with none of its own', async () => {
    const session = await open(OPEN);
    const statePath = join(session.accessor.get(ISessionContext).sessionDir, 'state.json');
    expect(JSON.parse(await readFile(statePath, 'utf8'))).not.toHaveProperty('additionalDirs');
    await restartApp();

    const resumed = (await sessions().resume(OPEN))!;
    expect(dirsOf(resumed)).toEqual([]);
    expect(own(resumed).missingWarning).toBeUndefined();
    await own(resumed).add({ path: docs, persist: false });
    expect(await listed(OPEN)).toEqual([docs]);
  });

  it('loads the saved directories on resume and adds the ones asked for', async () => {
    const session = await open(OPEN, [docs]);
    await own(session).add({ path: notes, persist: false });
    await open(SIBLING, [docs]);
    await restartApp();

    expect(await listed(OPEN)).toEqual([docs, notes]);
    expect(dirsOf(await sessions().resume(OPEN))).toEqual([docs, notes]);
    expect(dirsOf(await sessions().resume(SIBLING, { additionalDirs: [notes] }))).toEqual([docs, notes]);

    await restartApp();
    expect(dirsOf(await sessions().resume(SIBLING))).toEqual([docs, notes]);
  });

  it('opens a session whose saved directory is gone, says so, and loads the directory once it is back', async () => {
    await open(OPEN, [docs, notes]);
    await restartApp();
    await rm(docs, { recursive: true });

    const session = (await sessions().resume(OPEN))!;
    expect(dirsOf(session)).toEqual([notes]);
    expect(own(session).missing).toEqual([docs]);
    expect(own(session).missingWarning?.message).toContain(docs);
    expect(await listed(OPEN)).toEqual([docs, notes]);

    await restartApp();
    await mkdir(docs);
    const resumed = (await sessions().resume(OPEN))!;
    expect(dirsOf(resumed)).toEqual([docs, notes]);
    expect(own(resumed).missingWarning).toBeUndefined();
  });

  it('refuses a requested directory that does not exist and leaves the session as it was', async () => {
    const missing = join(homeDir, 'missing');
    await expect(open(SIBLING, [missing])).rejects.toMatchObject({ code: 'config.invalid' });
    expect(await listed(SIBLING)).toBeUndefined();

    const session = await open(OPEN, [docs]);
    await expect(own(session).add({ path: missing, persist: false })).rejects.toMatchObject({ code: 'config.invalid' });
    await expect(
      sessions().resume(OPEN, { additionalDirs: [missing], additionalDirsMode: 'replace' }),
    ).rejects.toMatchObject({ code: 'config.invalid' });
    expect(dirsOf(session)).toEqual([docs]);
    expect(await listed(OPEN)).toEqual([docs]);
  });

  it.each(['closed', 'still open'])('replaces the directories of a session that is %s when the client sends the whole list', async (state) => {
    await open(OPEN, [docs]);
    const reopen = async (additionalDirs?: readonly string[]) => {
      if (state === 'closed') await sessions().close(OPEN);
      return dirsOf(await sessions().resume(OPEN, { additionalDirs, additionalDirsMode: 'replace' }));
    };

    expect(await reopen([notes])).toEqual([notes]);
    expect(await listed(OPEN)).toEqual([notes]);

    expect(await reopen()).toEqual([]);
    expect(await listed(OPEN)).toEqual([notes]);

    await sessions().close(OPEN);
    expect(dirsOf(await sessions().resume(OPEN))).toEqual([notes]);
  });

  it('applies the list of a resume that arrives while the session is still opening', async () => {
    await open(OPEN, [docs]);
    await sessions().close(OPEN);

    const [, second] = await Promise.all([
      sessions().resume(OPEN),
      sessions().resume(OPEN, { additionalDirs: [notes], additionalDirsMode: 'replace' }),
    ]);

    expect(dirsOf(second)).toEqual([notes]);
  });

  it('opens a session that another client holds with the directories asked for, and saves them once the session is free', async () => {
    await open(OPEN, [docs]);
    await restartApp();
    const locks = app!.accessor.get(ISessionLockService);
    const hold = vi.spyOn(locks, 'hold').mockImplementation((sessionId) => {
      throw sessionOccupiedError(sessionId);
    });

    const session = await sessions().resume(OPEN, { additionalDirs: [notes] });
    expect(dirsOf(session)).toEqual([docs, notes]);
    expect(await listed(OPEN)).toEqual([docs]);

    hold.mockRestore();
    locks.hold(OPEN);
    await vi.waitFor(async () => { expect(await listed(OPEN)).toEqual([docs, notes]); });
  });

  it('copies the directories to a fork, then keeps the two sessions apart', async () => {
    const session = await open(OPEN, [docs]);
    await sessions().fork({ sourceSessionId: OPEN, newSessionId: COPY });
    expect(await listed(COPY)).toEqual([docs]);
    const copy = (await sessions().resume(COPY))!;
    expect(dirsOf(copy)).toEqual([docs]);

    await own(copy).add({ path: notes, persist: false });
    expect(dirsOf(session)).toEqual([docs]);
    expect(await listed(OPEN)).toEqual([docs]);
  });

  it('gives a fork the list it was asked for instead of the source directories', async () => {
    await open(OPEN, [docs]);
    const forkWith = async (newSessionId: string, additionalDirs: readonly string[]) => {
      await sessions().fork({ sourceSessionId: OPEN, newSessionId, additionalDirs });
      return dirsOf(await sessions().resume(newSessionId));
    };

    expect(await forkWith('fork-other', [notes])).toEqual([notes]);
    expect(await forkWith('fork-none', [])).toEqual([]);
    await expect(forkWith('fork-missing', [join(homeDir, 'missing')])).rejects.toMatchObject({ code: 'config.invalid' });
    expect(await app!.accessor.get(ISessionIndex).get('fork-missing')).toBeUndefined();
  });

  it('carries the directories along when the session moves to a worktree', async () => {
    const inWorktree = await open(SIBLING, undefined, worktree);
    await sessions().create({ workDir: main, sessionId: OPEN, ensureMainAgent: true, additionalDirs: [docs] });

    const moved = await sessions().move({ sessionId: OPEN, workDir: worktree });

    expect(dirsOf(moved)).toEqual([docs]);
    expect(await listed(OPEN)).toEqual([docs]);
    expect(dirsOf(inWorktree)).toEqual([]);
  });

  it('leaves the skills of a session-only directory out of every session', async () => {
    const skill = join(docs, '.kimi-code/skills/from-docs');
    await mkdir(skill, { recursive: true });
    await writeFile(join(skill, 'SKILL.md'), '---\nname: from-docs\ndescription: From docs\n---\nBody\n');

    const session = await open(OPEN, [docs]);
    const catalog = session.accessor.get(ISessionSkillCatalog);
    await catalog.ready;

    expect(catalog.catalog.getSkill('from-docs')).toBeUndefined();
  });

  it('ignores a damaged list in the saved session', async () => {
    const session = await open(OPEN, [docs]);
    const statePath = join(session.accessor.get(ISessionContext).sessionDir, 'state.json');
    await stopApp();
    const state = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
    await writeFile(statePath, JSON.stringify({ ...state, additionalDirs: [42, docs, ''] }));
    startApp();

    expect(dirsOf(await sessions().resume(OPEN))).toEqual([docs]);
  });
});
