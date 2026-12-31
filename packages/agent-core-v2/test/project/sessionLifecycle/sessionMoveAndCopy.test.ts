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
import { ISessionMcpService } from '#/features/mcp/session/sessionMcpService';
import { drainAppendLogRetirements } from '#/persistence/backends/node-fs/appendLogStore';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import { ISessionAdditionalDirs } from '#/session/additionalDirs/additionalDirs';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMetadata, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';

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
    await writeKimiConfig(homeDir, { ...fakeModelConfig(model), defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } });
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
    void loop.submit({ role: 'user', content: [{ type: 'text', text }] });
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

  it('moves a session with the caller MCP servers it was last opened with', async () => {
    const server = (name: string) => ({ [name]: { transport: 'http' as const, url: `http://127.0.0.1:1/${name}` } });
    const session = await createSession();
    await sessions().resume(SESSION_ID, { mcpServers: server('first') });
    await sessions().resume(SESSION_ID, { mcpServers: server('second') });
    await sessions().resume(SESSION_ID);
    expect(session.accessor.get(ISessionMcpService).callerServers).toEqual(server('second'));

    const moved = await sessions().move({ sessionId: SESSION_ID, workDir: worktree });

    expect(moved).not.toBe(session);
    expect(moved.accessor.get(ISessionMcpService).callerServers).toEqual(server('second'));
  });

  it('resumes the conversation after a local directory disappears without carrying it to another checkout', async () => {
    const config = join(worktree, '.kimi-code/local.toml');
    const text = '[workspace]\nadditional_dir = ["shared"]\n';
    const shared = join(worktree, 'shared');
    await mkdir(join(worktree, '.kimi-code'));
    await mkdir(shared);
    await writeFile(config, text);
    await createSession();
    const moved = await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    await ask(moved, 'Remember 42.', say('Noted.'));
    await stopApp();
    await removeDirectory(shared);
    startApp();

    const resumed = (await sessions().resume(SESSION_ID))!;
    expect(resumed.accessor.get(ISessionAdditionalDirs).missingWarning?.details).toEqual({
      project_paths: [shared], session_paths: [],
    });
    await ask(resumed, 'Which number?', say('42.'));
    expect(model.requests('main').at(-1)!.view.messages.map((message) => message.text))
      .toEqual(expect.arrayContaining(['Remember 42.', 'Noted.', 'Which number?']));
    expect(await readFile(config, 'utf8')).toBe(text);

    const back = await sessions().move({ sessionId: SESSION_ID, workDir: main });
    expect((await storedMeta(back)).additionalDirs ?? []).toEqual([]);
  });

  it.each(['still open', 'closed'])('returns a session that was %s to its checkout when the new one has a broken local config, and moves it once that is fixed', async (state) => {
    const session = await createSession();
    model.lane('subagent').script(say('Seen.'), bash('pwd'), say('Seen again.'), bash('pwd'), say('Seen from the worktree.'));
    await ask(session, 'Look around.', subagent({ description: 'Look', prompt: 'Look around.' }), say('In the main checkout.'));
    const agentId = Object.keys((await storedMeta(session)).agents ?? {}).find((id) => id !== 'main')!;
    if (state === 'closed') await sessions().close(SESSION_ID);
    const localConfig = join(worktree, '.kimi-code/local.toml');
    await mkdir(join(worktree, '.kimi-code'));
    await writeFile(localConfig, '[workspace]\nadditional_dir = 1\n');

    await expect(sessions().move({ sessionId: SESSION_ID, workDir: worktree })).rejects.toMatchObject({
      code: 'config.invalid',
      message: 'workspace.additional_dir must be an array of strings',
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
    expect(model.requests('main').at(-1)!.texts('user').filter((text) => text.includes('AGENTS.md'))).toContainEqual(
      expect.stringContaining(join(worktree, 'AGENTS.md')),
    );

    await sessions().move({ sessionId: SESSION_ID, workDir: main });
    await ask(await expectAt(main), 'And back home?', say('Ici.'));
    const userTexts = model.requests('main').at(-1)!.texts('user');
    expect(userTexts.some((text) => text.includes(join(main, 'AGENTS.md')) && text.includes('Answer in French'))).toBe(true);
  });

  it('tells the model which AGENTS.md to read and which to disregard on returning to the main checkout', async () => {
    const mainFile = join(main, 'AGENTS.md');
    const worktreeFile = join(worktree, 'AGENTS.md');
    await writeFile(mainFile, 'Answer in French.\n');
    await writeFile(worktreeFile, 'Answer in French.\n');
    await ask(await createSession(), 'Hello.', say('Bonjour.'));
    const moved = await sessions().move({ sessionId: SESSION_ID, workDir: worktree });
    await ask(moved, 'Continue here.', say('Bien.'));

    await sessions().close(SESSION_ID);
    await writeFile(worktreeFile, 'Answer in German.\n');
    await ask((await sessions().resume(SESSION_ID))!, 'Continue after the edit.', say('Gut.'));
    const instructionUpdates = () => model.requests('main').at(-1)!.remindersSinceReply
      .flatMap((text) => text.split('\n\n'))
      .map((section) => section.split('\n'))
      .filter(([heading]) => heading?.includes('AGENTS.md'));
    expect(instructionUpdates()).toEqual([[expect.stringMatching(/changed.*Read/), `- ${worktreeFile}`]]);

    const back = await sessions().move({ sessionId: SESSION_ID, workDir: main });
    await ask(back, 'Back home?', say('Oui.'));
    const returned = instructionUpdates();
    expect(returned).toHaveLength(2);
    expect(returned).toContainEqual([expect.stringMatching(/now apply.*Read/), `- ${mainFile}`]);
    expect(returned).toContainEqual([expect.stringContaining('no longer applicable'), `- ${worktreeFile}`]);

    await ask(back, 'Anything else?', say('Non.'));
    expect(instructionUpdates()).toEqual([]);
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
