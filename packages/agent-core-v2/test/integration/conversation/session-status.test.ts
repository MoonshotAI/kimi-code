import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';

import { nodeShellCommand, TIMEOUTS, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, askUserQuestion, bash, fakeModelConfig, finishWith, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { join } from 'pathe';
import { afterEach, expect, test as base, vi } from 'vitest';

import { bootstrap, drainSessionIndexMirror, drainSessionMetadataWrites, ensureMainAgentHandle, IAgentConversationUndoService, IAgentFullCompactionService, IAgentLifecycleService, IAgentLoopService, IAgentPermissionModeService, IAppendLogStore, interactions, ISessionActivityView, ISessionBtwService, ISessionIndex, ISessionManager, ISessionMetadata, type ISessionScopeHandle, logSeed, resolveLoggingConfig, type Scope, type SessionActivityState } from '#/index';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

type Session = ISessionScopeHandle;
type SavedState = { lastTurnReason?: string; readonly updatedAt: number };

const test = base.extend<ModelFixtures & HomeFixtures>({ ...modelFixtures(), ...homeFixtures() });
const WAIT = { timeout: TIMEOUTS.wait, interval: 5 };
const MINUTE = 60_000;
const NINE = Date.parse('2026-01-05T09:00:00Z');
const FAILED = finishWith('filtered', say('I cannot'));
let app: Scope | undefined;
let place: TestHome;
let sessions: ISessionManager;
let heard: Map<string, { last: string; lines: string[] }>;

/** Sets the clock to this many minutes past nine. Only the date is faked, so nothing waits for it. */
const clock = (minute: number) => vi.setSystemTime(NINE + minute * MINUTE);

const minuteOf = (time: number) => Math.floor((time - NINE) / MINUTE);

/** Starts the program over the same folders, as after a restart. */
function start(): void {
  const { dataDir, home, workspace } = place;
  app = bootstrap(
    { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
    logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
  ).app;
  sessions = app.accessor.get(ISessionManager);
  heard = new Map();
}

/** Quits in the order the real programs do, which finish what they are still writing. */
async function quit(): Promise<void> {
  const journals = app?.accessor.get(IAppendLogStore);
  await drainSessionMetadataWrites();
  app?.dispose();
  await app?.instantiation.disposeAsync();
  await journals?.drainRetirements();
  await drainSessionIndexMirror();
  await drainSessionMetadataWrites();
  app = undefined;
}

async function setUp(model: FakeModel, home: TestHome): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock(0);
  place = home;
  await model.listen();
  await writeKimiConfig(home.dataDir, {
    ...fakeModelConfig(model),
    hooks: [
      { event: 'UserPromptSubmit', matcher: 'forbidden', command: nodeShellCommand(`process.stderr.write('Not here.'); process.exit(2);`) },
      { event: 'UserPromptSubmit', matcher: 'slowly', command: nodeShellCommand(`require('node:fs').writeFileSync(${JSON.stringify(join(home.root, 'checking'))}, ''); setInterval(() => {}, 1000);`) },
    ],
  });
  start();
}

afterEach(async () => {
  await quit();
  vi.useRealTimers();
});

/** The status as the session list words it: on a turn, busy in the background or idle, what it waits for, and how the last turn ended. */
function worded({ busy, mainTurnActive, pendingInteraction, lastTurnReason }: SessionActivityState): string {
  const waits = pendingInteraction === 'none' ? [] : [`needs ${pendingInteraction}`];
  return [mainTurnActive ? 'turn' : busy ? 'background' : 'idle', ...waits, ...(lastTurnReason === undefined ? [] : [lastTurnReason])].join(', ');
}

const status = (session: Session) => worded(session.accessor.get(ISessionActivityView).state());
const reaches = (session: Session, expected: string) => expect.poll(() => status(session), WAIT).toBe(expected);

function watch(session: Session): Session {
  const log = { last: status(session), lines: [] as string[] };
  heard.set(session.id, log);
  session.accessor.get(ISessionActivityView).onDidChange(({ state }) => {
    log.lines.push(worded(state));
  });
  return session;
}

/** What clients were told since the last look. They hear of every change, and only of changes. */
function news(session: Session): string[] {
  const log = heard.get(session.id)!;
  const lines = log.lines.splice(0);
  const all = [log.last, ...lines];
  expect(all.at(-1)).toBe(status(session));
  expect(all.filter((line, index) => line === all[index - 1])).toEqual([]);
  log.last = all.at(-1)!;
  return lines;
}

const mainAgent = async (session: Session) => (await ensureMainAgentHandle(session, { binding: { profile: 'agent' } }))!.accessor;
const conversation = async (session: Session) => (await mainAgent(session)).get(IAgentLoopService);

async function create(sessionId: string, mode: 'manual' | 'yolo' = 'yolo'): Promise<Session> {
  const session = await sessions.create({ sessionId, workDir: place.workspace, mainAgentBinding: { profile: 'agent' } });
  (await mainAgent(session)).get(IAgentPermissionModeService).setMode(mode);
  return watch(session);
}

async function reopen(sessionId: string): Promise<Session> {
  const session = (await sessions.resume(sessionId))!;
  await mainAgent(session);
  return watch(session);
}

const send = async (session: Session, text: string) => (await conversation(session)).submit({ role: 'user', content: [{ type: 'text', text }] });

async function ask(session: Session, text: string): Promise<void> {
  await send(session, text);
  await (await conversation(session)).settled();
}

async function stop(session: Session): Promise<void> {
  const loop = await conversation(session);
  loop.cancel();
  await loop.settled();
}

const undo = async (session: Session) => (await mainAgent(session)).get(IAgentConversationUndoService).undo(1);

async function fileOf(sessionId: string, name: string): Promise<string> {
  const folder = join(place.dataDir, 'sessions');
  const files = (await readdir(folder, { recursive: true })).map((file) => join(folder, file));
  return files.find((file) => file.endsWith(`/${sessionId}/${name}`))!;
}

async function saved(sessionId: string): Promise<string> {
  const { lastTurnReason, updatedAt } = JSON.parse(await readFile(await fileOf(sessionId, 'state.json'), 'utf8')) as SavedState;
  return `${lastTurnReason ?? 'none'} at ${minuteOf(updatedAt)}`;
}

/** What the folder says about how the last turn ended, and the minute the session was last used. */
const keeps = (sessionId: string, expected: string) => expect.poll(() => saved(sessionId), WAIT).toBe(expected);

async function edit(sessionId: string, change: (state: SavedState) => void): Promise<void> {
  const file = await fileOf(sessionId, 'state.json');
  const state = JSON.parse(await readFile(file, 'utf8')) as SavedState;
  change(state);
  await writeFile(file, JSON.stringify(state));
}

/** How a session that nobody opened yet is listed. */
async function listed(sessionId: string): Promise<string> {
  const { lastTurnReason, updatedAt } = (await app!.accessor.get(ISessionIndex).get(sessionId))!;
  return `${lastTurnReason ?? 'none'} at ${minuteOf(updatedAt)}`;
}

const waiting = (session: Session) => interactions.findAll({ resolved: false, tags: { sessionId: session.id } });
const answer = (session: Session, kind: string, reply: Parameters<typeof interactions.respond>[1]) => interactions.respond(waiting(session).find((one) => one.kind === kind)!.id, reply);

/** A command that runs until the test creates the file. */
const until = (file: string) => nodeShellCommand(`
  const fs = require('node:fs');
  const timer = setInterval(() => { if (fs.existsSync(${JSON.stringify(file)})) { clearInterval(timer); console.log('ready'); } }, 5);`);

test('the session list shows a session at work and how its last turn ended', async ({ model, testHome }) => {
  await setUp(model, testHome);
  model.script(held('failing', FAILED, 1), held('long', say('Once upon a time.'), 1), say('Once.'), held('first', say('One.'), 1), held('second', say('Two.'), 1), held('second again', say('Two.'), 1), say('Three.'));
  const session = await create('talk');
  expect(status(session)).toBe('idle');

  clock(1);
  await send(session, 'Explain.');
  expect(status(session)).not.toBe('idle');
  await model.hold('failing').reached();
  expect(status(session)).toBe('turn');
  clock(2);
  model.hold('failing').release();
  await reaches(session, 'idle, failed');
  await keeps('talk', 'failed at 2');
  expect(news(session).slice(-2)).toEqual(['turn', 'idle, failed']);

  clock(3);
  await send(session, 'Tell me a story.');
  await model.hold('long').reached();
  expect(status(session)).toBe('turn');
  await keeps('talk', 'none at 3');
  clock(4);
  await stop(session);
  expect(news(session).slice(-2)).toEqual(['turn', 'idle, cancelled']);
  await keeps('talk', 'cancelled at 4');

  await ask(session, 'Something forbidden.');
  expect(status(session)).toBe('idle, cancelled');
  await send(session, 'Something slowly checked.');
  await expect.poll(() => existsSync(join(testHome.root, 'checking')), WAIT).toBe(true);
  expect(status(session)).toBe('background, cancelled');
  await stop(session);
  expect(status(session)).toBe('idle, cancelled');
  expect(news(session).join()).not.toContain('turn');
  await keeps('talk', 'cancelled at 4');

  clock(5);
  await ask(session, 'A short one.');
  expect(news(session).slice(-2)).toEqual(['turn', 'idle, completed']);
  await keeps('talk', 'completed at 5');

  await send(session, 'Count.');
  await send(session, 'Go on.');
  await model.hold('first').reached();
  news(session);
  model.hold('first').release();
  await model.hold('second').reached();
  expect(status(session)).toBe('turn');
  expect(news(session).join()).not.toMatch(/idle|background/);
  await stop(session);
  expect(status(session)).toBe('idle, cancelled');
  news(session);

  const loop = await conversation(session);
  const retried = loop.retry();
  await model.hold('second again').reached();
  expect(status(session)).toBe('turn');
  const { id } = await send(session, 'Never mind.');
  loop.cancel({ promptId: id });
  expect(status(session)).toBe('turn');
  await loop.steer([(await send(session, 'And three.')).id]);
  expect(status(session)).toBe('turn');
  model.hold('second again').release();
  await retried;
  await loop.settled();
  expect(news(session).slice(-2)).toEqual(['turn', 'idle, completed']);
});

test('the session list shows which session waits for an approval or an answer', async ({ model, testHome }) => {
  await setUp(model, testHome);
  const session = await create('asks', 'manual');
  const other = await create('other', 'manual');
  const question = askUserQuestion({ questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] });
  model.script(bash('touch made.txt'), question, say('Red it is.'), bash('touch again.txt'));

  await send(session, 'Make a file, then ask me.');
  await reaches(session, 'turn, needs approval');
  answer(session, 'approval', { decision: 'approved' });
  await reaches(session, 'turn, needs question');
  expect(news(session).slice(-4)).toEqual(['turn', 'turn, needs approval', 'turn', 'turn, needs question']);
  answer(session, 'question', { answers: { 'Which colour?': 'Red' } });
  await reaches(session, 'idle, completed');
  expect(news(session)).toEqual(['turn', 'idle, completed']);

  await send(session, 'Again.');
  await reaches(session, 'turn, needs approval');
  await stop(session);
  expect(status(session)).toBe('idle, cancelled');

  model.lane('subagent').script(bash('touch part.txt'), say('Made.'));
  model.script(subagent({ prompt: 'Make the part.', description: 'part', run_in_background: true }), question, say('Red it is.'), say('The part is there.'));
  await send(session, 'Get the part made and ask me meanwhile.');
  await expect.poll(() => waiting(session).map((one) => one.kind).toSorted(), WAIT).toEqual(['approval', 'question']);
  expect(status(session)).toBe('turn, needs approval');
  answer(session, 'approval', { decision: 'approved' });
  expect(status(session)).toBe('turn, needs question');
  answer(session, 'question', { answers: { 'Which colour?': 'Red' } });
  await reaches(session, 'idle, completed');
  expect(news(other)).toEqual([]);
});

test('the session list shows a session as busy while commands, subagents and side questions run on', async ({ model, testHome }) => {
  await setUp(model, testHome);
  const session = await create('busy');
  const go = (name: string) => writeFile(join(testHome.root, name), '');
  const background = (name: string) => bash({ command: until(join(testHome.root, name)), description: name, run_in_background: true });
  model.script(background('one'), background('two'), say('Both are running.'), held('one done', say('The first is done.'), 1), held('two done', say('Both are done.'), 1));

  clock(1);
  await ask(session, 'Start both.');
  expect(status(session)).toBe('background, completed');
  clock(60);
  expect(await sessions.closeIfIdle('busy', 30 * MINUTE)).toBe(false);
  news(session);
  await go('one');
  await model.hold('one done').reached();
  expect(status(session)).toBe('turn');
  model.hold('one done').release();
  await reaches(session, 'background, completed');
  await go('two');
  await model.hold('two done').reached();
  model.hold('two done').release();
  await reaches(session, 'idle, completed');

  model.lane('subagent').script(FAILED, held('part', FAILED, 1), held('side answer', say('It is noon.'), 1));
  model.script(subagent({ prompt: 'Do the first part.', description: 'first' }), subagent({ prompt: 'Do the second part.', description: 'second', run_in_background: true }), say('One failed, one is running.'), held('part done', say('That failed too.'), 1), FAILED);
  await ask(session, 'Split the work.');
  await model.hold('part').reached();
  expect(status(session)).toBe('background, completed');
  model.hold('part').release();
  await model.hold('part done').reached();
  model.hold('part done').release();
  await reaches(session, 'idle, completed');
  expect(news(session).join()).not.toContain('failed');

  const aside = session.accessor.get(ISessionBtwService);
  const side = await aside.start();
  session.accessor.get(IAgentLifecycleService).handleOf(side)!.accessor.get(IAgentLoopService).submit({ role: 'user', content: [{ type: 'text', text: 'What time is it?' }] });
  await model.hold('side answer').reached();
  expect(status(session)).toBe('background, completed');
  await aside.close(side);
  expect(status(session)).toBe('idle, completed');
  expect(news(session).join()).not.toMatch(/turn|cancelled/);

  clock(61);
  await ask(session, 'And tomorrow?');
  await keeps('busy', 'failed at 61');
  clock(90);
  expect(await sessions.closeIfIdle('busy', 30 * MINUTE)).toBe(false);
  clock(92);
  expect(await sessions.closeIfIdle('busy', 30 * MINUTE)).toBe(true);
});

test('the session list shows a session as busy until a requested compaction is over', async ({ model, testHome }) => {
  await setUp(model, testHome);
  const session = await create('long');
  const compaction = (await mainAgent(session)).get(IAgentFullCompactionService);
  const compactAfter = async (reply: string, text: string) => {
    await send(session, text);
    await model.hold(reply).reached();
    compaction.submitManual();
    news(session);
    model.hold(reply).release();
  };
  model.script(held('long answer', say('It began like this.'), 1), held('short answer', say('It ended.'), 1), say('Welcome back.'));
  model.lane('compaction').script(held('summary', say('They talked.'), 1), held('dropped summary', say('They talked more.'), 1), held('last summary', say('They said goodbye.'), 1));

  await compactAfter('long answer', 'Tell me everything.');
  await model.hold('summary').reached();
  expect(status(session)).toBe('background, completed');
  model.hold('summary').release();
  await reaches(session, 'idle, completed');
  expect(news(session)).toEqual(['background, completed', 'idle, completed']);

  await compactAfter('short answer', 'And the end?');
  await model.hold('dropped summary').reached();
  expect(status(session)).toBe('background, completed');
  compaction.cancel();
  await reaches(session, 'idle, completed');
  await compaction.settled();

  compaction.submitManual();
  await model.hold('last summary').reached();
  await send(session, 'I am back.');
  expect(status(session)).toBe('background, completed');
  news(session);
  model.hold('last summary').release();
  await reaches(session, 'idle, completed');
  expect(news(session)).toContain('turn');
});

test('the session list shows an idle session as busy while a requested compaction runs and keeps it loaded', async ({ model, testHome }) => {
  await setUp(model, testHome);
  const session = await create('idle-compact');
  const compaction = (await mainAgent(session)).get(IAgentFullCompactionService);
  model.script(say('First answer.'));
  model.lane('compaction').script(held('idle summary', say('They talked.'), 1));

  await ask(session, 'Hello.');
  await reaches(session, 'idle, completed');
  news(session);

  clock(60);
  compaction.submitManual();
  await model.hold('idle summary').reached();
  expect(status(session)).toBe('background, completed');
  expect(await sessions.closeIfIdle('idle-compact', 30 * MINUTE)).toBe(false);

  model.hold('idle summary').release();
  await reaches(session, 'idle, completed');
  await compaction.settled();
  expect(news(session)).toEqual(['background, completed', 'idle, completed']);
});

test('undoing a turn takes its outcome off the session list', async ({ model, testHome }) => {
  await setUp(model, testHome);
  model.script(say('Hello.'), FAILED, say('Fine.'), say('Never read.'));
  await ask(await create('undone'), 'Hi.');
  clock(1);
  await ask(sessions.get('undone')!, 'Do it.');
  await keeps('undone', 'failed at 1');
  news(sessions.get('undone')!);
  await undo(sessions.get('undone')!);
  expect(news(sessions.get('undone')!)).toEqual(['idle']);
  await keeps('undone', 'none at 1');

  await quit();
  start();
  expect(await listed('undone')).toBe('none at 1');
  const session = await reopen('undone');
  expect(status(session)).toBe('idle');
  model.expectCacheBreak('the failed turn was undone');
  clock(2);
  await ask(session, 'How are you?');
  await sessions.close('undone');

  // The program was killed just after the next message was sent.
  const wire = await fileOf('undone', 'agents/main/wire.jsonl');
  const before = (await readFile(wire, 'utf8')).length;
  await ask(await reopen('undone'), 'Good.');
  await quit();
  const written = await readFile(wire, 'utf8');
  await writeFile(wire, written.slice(0, written.lastIndexOf('\n', written.indexOf('"type":"step.begin"', before)) + 1));
  await edit('undone', (state) => { state.lastTurnReason = 'completed'; });
  start();
  const again = await reopen('undone');
  expect(status(again)).toBe('idle, completed');
  await undo(again);
  expect(status(again)).toBe('idle, completed');
  await again.accessor.get(ISessionMetadata).setTitle('Greetings');
  expect(await saved('undone')).toBe('completed at 2');
});

test('a reopened session is listed with how its last turn ended, without counting as just used', async ({ model, testHome }) => {
  await setUp(model, testHome);
  const ids = ['failed', 'stopped', 'cut off', 'older', 'older failed', 'killed', 'refused', 'only refused'];
  model.script(FAILED, held('stopped', say('A long story.'), 1), held('cut off', say('A long story.'), 1), say('Done.'), FAILED, say('Done.'), say('Done.'), say('Done.'));
  const [failed, stopped, cutOff, older, olderFailed, killed, refused, onlyRefused] = await Promise.all(ids.map((id) => create(id)));
  await ask(failed!, 'Do it.');
  await send(stopped!, 'Tell me.');
  await model.hold('stopped').reached();
  await stop(stopped!);
  await send(cutOff!, 'Tell me.');
  await model.hold('cut off').reached();
  await sessions.close('cut off');
  await ask(older!, 'Do it.');
  await ask(olderFailed!, 'Do it.');
  await ask(killed!, 'Do it.');
  await ask(killed!, 'Do more.');
  await ask(refused!, 'Do it.');
  await ask(refused!, 'Something forbidden.');
  expect(status(refused!)).toBe('idle, completed');
  await ask(onlyRefused!, 'Something forbidden.');
  expect(status(onlyRefused!)).toBe('idle');
  await quit();

  // Versions before the outcome was kept did not write it, and a killed program can leave one for a turn that has no end.
  for (const id of ['older', 'older failed']) await edit(id, (state) => { delete state.lastTurnReason; });
  const wire = await fileOf('killed', 'agents/main/wire.jsonl');
  const written = await readFile(wire, 'utf8');
  await writeFile(wire, written.slice(0, written.lastIndexOf('\n', written.lastIndexOf('"type":"turn.ended"')) + 1));

  clock(10);
  start();
  expect(await Promise.all(ids.map(listed))).toEqual(['failed at 0', 'cancelled at 0', 'none at 0', 'none at 0', 'none at 0', 'completed at 0', 'completed at 0', 'none at 0']);
  const opened = await Promise.all(ids.map(reopen));
  expect(opened.map(status)).toEqual(['idle, failed', 'idle, cancelled', 'idle, cancelled', 'idle, completed', 'idle, failed', 'idle', 'idle, completed', 'idle']);
  await keeps('older', 'completed at 0');
  await keeps('older failed', 'failed at 0');
  await keeps('cut off', 'cancelled at 0');
  await keeps('killed', 'none at 0');
  await quit();
  expect(await Promise.all(ids.map(saved))).toEqual(['failed at 0', 'cancelled at 0', 'cancelled at 0', 'completed at 0', 'failed at 0', 'none at 0', 'completed at 0', 'none at 0']);
});

test('an outcome that could not be saved does not keep the next one from being saved', async ({ model, testHome }) => {
  await setUp(model, testHome);
  model.script(FAILED, say('Done.'));
  const session = await create('full disk');
  const file = await fileOf('full disk', 'state.json');
  await rename(file, `${file}.aside`);
  await mkdir(file);
  await ask(session, 'Do it.');
  expect(status(session)).toBe('idle, failed');
  await expect(session.accessor.get(ISessionMetadata).setTitle('Errands')).rejects.toThrow();
  await rmdir(file);
  await rename(`${file}.aside`, file);
  clock(1);
  await ask(session, 'Do it again.');
  await keeps('full disk', 'completed at 1');
});

test('a session whose model was missing at first is listed like any other once it works', async ({ model, testHome }) => {
  await setUp(model, testHome);
  model.script(say('Hello.'));
  const session = await sessions.create({ sessionId: 'late', workDir: testHome.workspace });
  await expect(ensureMainAgentHandle(session, { binding: { profile: 'agent', model: 'missing' } })).rejects.toThrow('missing');
  watch(session);
  await ask(session, 'Hi.');
  expect(status(session)).toBe('idle, completed');
  await keeps('late', 'completed at 0');
});
