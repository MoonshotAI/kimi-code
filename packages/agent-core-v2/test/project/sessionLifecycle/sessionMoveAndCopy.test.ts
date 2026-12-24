import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { bashPathOf, createGitWorktree, removeDirectory, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, createFakeModel, fakeModelConfig, held, say, type FakeModel, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { join } from 'pathe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import '#/index';
import type { IAgentScopeHandle, ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { logSeed } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { IAgentLoopService } from '#/agent/loop/loop';
import { bootstrap } from '#/app/composition/bootstrap';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentCronService } from '#/features/cron/cronService';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

const SESSION_ID = 'session-moving';

describe('moving and copying a session', () => {
  let root: string;
  let homeDir: string;
  let main: string;
  let worktree: string;
  let model: FakeModel;
  let app: Scope | undefined;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'kimi-session-move-')));
    main = join(root, 'repo');
    worktree = join(root, 'worktrees/fix');
    await createGitWorktree({ main, worktree }, { files: { 'README.md': 'hello\n' } });
  });

  afterAll(async () => {
    await removeDirectory(root);
  });

  beforeEach(async () => {
    homeDir = await mkdtemp(join(root, 'home-'));
    model = createFakeModel();
    await model.listen();
    await writeKimiConfig(homeDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo' });
    startApp();
  });

  afterEach(async () => {
    await stopApp();
    model.verify();
    await model.close();
    await removeDirectory(join(worktree, '.kimi-code'));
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

  const sessions = () => app!.accessor.get(ISessionManager);

  function agentOf(session: ISessionScopeHandle, agentId = 'main'): IAgentScopeHandle {
    return session.accessor.get(IAgentLifecycleService).handleOf(agentId)!;
  }

  async function ask(session: ISessionScopeHandle, text: string, ...steps: ScriptedStep[]): Promise<void> {
    model.script(...steps);
    const loop = agentOf(session).accessor.get(IAgentLoopService);
    loop.submit({ role: 'user', content: [{ type: 'text', text }] });
    await loop.settled();
  }

  async function createSession(): Promise<ISessionScopeHandle> {
    return sessions().create({ workDir: main, sessionId: SESSION_ID, ensureMainAgent: true });
  }

  async function storedMeta(session: ISessionScopeHandle): Promise<SessionMeta> {
    return JSON.parse(await readFile(join(session.accessor.get(ISessionContext).sessionDir, 'state.json'), 'utf8')) as SessionMeta;
  }

  const lastToolOutput = (lane = 'main') => model.requests(lane).at(-1)!.view.messages.findLast((message) => message.role === 'tool')?.text?.trimEnd().split('\n').at(-1);
  const moveReminders = () => model.requests('main').at(-1)!.texts('user').filter((text) => text.includes('The current working directory has moved from'));

  async function expectAt(directory: string): Promise<ISessionScopeHandle> {
    const session = sessions().get(SESSION_ID)!;
    expect(session.accessor.get(ISessionContext).cwd).toBe(directory);
    expect((await storedMeta(session)).cwd).toBe(directory);
    expect((await app!.accessor.get(ISessionIndex).get(SESSION_ID))?.cwd).toBe(directory);
    const lines = (await readFile(join(homeDir, 'session_index.jsonl'), 'utf8')).trim().split('\n');
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({ sessionId: SESSION_ID, workDir: directory });
    return session;
  }

  it.each(['still open', 'closed'])('returns a session that was %s to its checkout when the new one has a broken local config, and moves it once that is fixed', async (state) => {
    const session = await createSession();
    model.lane('subagent').script(say('Seen.'), bash('pwd'), say('Seen again.'), bash('pwd'), say('Seen from the worktree.'));
    await ask(session, 'Look around.', subagent({ description: 'Look', prompt: 'Look around.' }), say('In the main checkout.'));
    const agentId = Object.keys((await storedMeta(session)).agents ?? {}).find((id) => id !== 'main')!;
    if (state === 'closed') await sessions().close(SESSION_ID);
    const localConfig = join(worktree, '.kimi-code/local.toml');
    await mkdir(join(worktree, '.kimi-code'));
    await writeFile(localConfig, '[workspace]\nadditional_dir = ["../shared"]\n');

    await expect(sessions().move({ sessionId: SESSION_ID, workDir: worktree })).rejects.toMatchObject({
      code: 'config.invalid',
      message: `workspace.additional_dir must exist and be a directory: ${join(root, 'worktrees/shared')}`,
    });

    const back = await expectAt(main);
    await ask(back, 'And now?', subagent({ description: 'Look', prompt: 'Print the directory.', resume: agentId }), bash('pwd'), say('Still there.'));
    expect(lastToolOutput('subagent')).toBe(bashPathOf(main));
    expect(lastToolOutput()).toBe(bashPathOf(main));
    expect(moveReminders()).toEqual([]);

    await writeFile(localConfig, '');
    await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    const moved = await expectAt(worktree);
    await ask(moved, 'And after the move?', subagent({ description: 'Look', prompt: 'Print it again.', resume: agentId }), bash('pwd'), say('Moved.'));
    expect(lastToolOutput('subagent')).toBe(bashPathOf(worktree));
    expect(lastToolOutput()).toBe(bashPathOf(worktree));
    expect(moveReminders()).toEqual([expect.stringContaining(`from \`${main}\` to \`${worktree}\``)]);
  });

  it('keeps the directories given to one session with it and its copies, and shares the ones given to the project', async () => {
    const own = join(root, 'own');
    const shared = join(root, 'shared-dir');
    await mkdir(own, { recursive: true });
    await mkdir(shared, { recursive: true });
    await writeFile(join(own, 'only-in-own.txt'), 'x');
    const dirsOf = (session: ISessionScopeHandle) => session.accessor.get(ISessionWorkspaceContext).additionalDirs;
    const found = async (session: ISessionScopeHandle) =>
      (await session.accessor.get(ISessionWorkdir).fs.search({ query: 'only-in-own', limit: 10, follow_gitignore: true })).items.length;
    const sibling = await sessions().create({ workDir: main, sessionId: 'session-sibling' });
    const inWorktree = await sessions().create({ workDir: worktree, sessionId: 'session-in-worktree' });

    const session = await sessions().create({
      workDir: main, sessionId: SESSION_ID, ensureMainAgent: true, additionalDirs: [shared], sessionAdditionalDirs: [own],
    });

    expect(dirsOf(session)).toEqual([shared, own]);
    expect(dirsOf(sibling)).toEqual([shared]);
    expect(await found(session)).toBe(1);
    expect(await found(sibling)).toBe(0);

    await ask(session, 'Hello.', say('Hello.'));
    await sessions().fork({ sourceSessionId: SESSION_ID, newSessionId: 'session-copy' });
    expect(dirsOf((await sessions().resume('session-copy'))!)).toEqual([shared, own]);

    await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    expect(dirsOf(sessions().get(SESSION_ID)!)).toEqual([shared, own]);
    expect(dirsOf(inWorktree)).toEqual([shared]);
  });

  it('forgets the directories of a session that could not be created', async () => {
    const own = join(root, 'own-of-failed');
    await mkdir(own);
    await sessions().create({ workDir: main, sessionId: 'session-sibling' });
    await expect(
      sessions().create({ workDir: main, sessionId: SESSION_ID, sessionAdditionalDirs: [own], mainAgentBinding: { profile: 'missing-agent' } }),
    ).rejects.toThrow();

    const retried = await createSession();

    expect(retried.accessor.get(ISessionWorkspaceContext).additionalDirs).toEqual([]);
  });

  it('tells the model about a move once, and only when the session ended up somewhere else', async () => {
    const session = await createSession();
    await ask(session, 'Hello.', say('Hello.'));
    const askAt = async (directory: string) => {
      await ask(await expectAt(directory), 'Where are we?', say('Here.'));
      return moveReminders().map((text) => /moved from `(.+?)` to `(.+?)`/.exec(text)!.slice(1));
    };
    const there = [main, worktree];
    const back = [worktree, main];

    expect(await sessions().move({ sessionId: SESSION_ID, workDir: main })).toBe(session);
    await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    await sessions().move({ sessionId: SESSION_ID, workDir: main });
    expect(await askAt(main)).toEqual([]);

    await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    expect(await askAt(worktree)).toEqual([there]);
    expect(await askAt(worktree)).toEqual([there]);

    await sessions().move({ sessionId: SESSION_ID, workDir: main });
    expect(await askAt(main)).toEqual([there, back]);
    await stopApp();
    startApp();
    await sessions().resume(SESSION_ID);
    expect(await askAt(main)).toEqual([there, back]);
  });

  it('brings back the instructions of the main checkout after the user edited those of the worktree', async () => {
    await writeFile(join(main, 'AGENTS.md'), 'Answer in French.\n');
    await writeFile(join(worktree, 'AGENTS.md'), 'Answer in French.\n');
    const session = await createSession();
    await ask(session, 'Hello.', say('Bonjour.'));

    await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    await ask(await expectAt(worktree), 'Where are we?', say('Ici.'));
    expect(moveReminders()).toEqual([expect.not.stringContaining('Answer in')]);
    await stopApp();
    await writeFile(join(worktree, 'AGENTS.md'), 'Answer in German.\n');
    startApp();
    await sessions().resume(SESSION_ID);
    await ask(await expectAt(worktree), 'And now?', say('Hier.'));
    expect(model.requests('main').at(-1)!.texts('user').filter((text) => text.includes('AGENTS.md'))).toEqual([
      expect.stringContaining(join(worktree, 'AGENTS.md')),
    ]);

    await sessions().move({ sessionId: SESSION_ID, workDir: main });
    await ask(await expectAt(main), 'And back home?', say('Ici.'));
    expect(moveReminders().at(-1)).toContain(`The instructions from \`${join(worktree, 'AGENTS.md')}\` no longer apply.`);
    expect(moveReminders().at(-1)).toContain('Answer in French.');
  });

  it('keeps the session where it is while a scheduled task or a compaction still belongs to the old checkout', async () => {
    const session = await createSession();
    const agent = agentOf(session).accessor;
    const compaction = agent.get(IAgentFullCompactionService);
    await ask(session, 'Remember this.', say('Noted.'));

    const cron = agent.get(IAgentCronService).addTask({ cron: '0 9 * * *', prompt: 'Check the build.' });
    await expect(sessions().move({ sessionId: SESSION_ID, workDir: worktree })).rejects.toMatchObject({
      code: 'turn.agent_busy',
      message: `Session "${SESSION_ID}" cannot be moved while scheduled cron tasks are active`,
    });
    agent.get(IAgentCronService).removeTasks([cron.id]);

    model.lane('compaction').script(held('summary', say('Summary so far.')));
    compaction.submitManual();
    await model.hold('summary').reached();
    await expect(sessions().move({ sessionId: SESSION_ID, workDir: worktree })).rejects.toMatchObject({ code: 'turn.agent_busy' });
    await expect(sessions().fork({ sourceSessionId: SESSION_ID, newSessionId: 'session-copy' })).rejects.toMatchObject({ code: 'session.fork_active_turn' });
    expect(await app!.accessor.get(ISessionIndex).get('session-copy')).toBeUndefined();
    model.hold('summary').release();
    await compaction.settled();

    await expectAt(main);
    await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    await ask(await expectAt(worktree), 'Where are we?', bash('pwd'), say('In the worktree.'));
    expect(lastToolOutput()).toBe(bashPathOf(worktree));
  });

  it('copies a closed session whose journal ends in damaged bytes, whole or up to a turn, and repairs the original', async () => {
    const session = await createSession();
    await ask(session, 'Remember 42.', say('Noted.'));
    await ask(session, 'Forget it.', say('Forgotten.'));
    await session.accessor.get(ISessionMetadata).setTitle('Numbers');
    const { sessionDir } = session.accessor.get(ISessionContext);
    await sessions().close(SESSION_ID);
    const journal = join(sessionDir, 'agents/main/wire.jsonl');
    const intact = await readFile(journal, 'utf8');
    const damaged = `${intact}${'\0'.repeat(16)}\n`;
    await writeFile(journal, damaged);

    const whole = await sessions().createChild({ sourceSessionId: SESSION_ID, newSessionId: 'session-whole' });
    const upToFirstTurn = await sessions().fork({ sourceSessionId: SESSION_ID, newSessionId: 'session-first-turn', turnIndex: 0 });
    expect([whole.title, upToFirstTurn.title]).toEqual(['Child: Numbers', 'Fork: Numbers']);
    expect(await readFile(journal, 'utf8')).toBe(intact);
    expect(await readFile(`${journal}.bak`, 'utf8')).toBe(damaged);

    const conversation = async (id: string) => {
      const copy = (await sessions().resume(id))!;
      await ask(copy, 'Which number?', say('42.'));
      return model.requests('main').at(-1)!.view.messages
        .filter((message) => message.role !== 'system' && !message.text.startsWith('<system-reminder>'))
        .map((message) => message.text);
    };
    expect(await conversation('session-first-turn')).toEqual(['Remember 42.', 'Noted.', 'Which number?']);
    expect(await conversation('session-whole')).toEqual(['Remember 42.', 'Noted.', 'Forget it.', 'Forgotten.', 'Which number?']);

    await expect(sessions().fork({ sourceSessionId: SESSION_ID, newSessionId: 'session-whole' })).rejects.toMatchObject({ code: 'session.already_exists' });
    expect((await app!.accessor.get(ISessionIndex).get('session-whole'))?.title).toBe('Child: Numbers');
  });
});
