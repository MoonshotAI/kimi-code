import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';

import { nodeShellCommand, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, call, fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { join, normalize } from 'pathe';
import { afterEach, expect, test as base, vi } from 'vitest';

import { bootstrap, ensureMainAgentHandle, IAgentFullCompactionService, IAgentLoopService, IConfigService, IProjectService, ISessionManager, type ISessionScopeHandle, logSeed, resolveLoggingConfig, type Scope } from '#/index';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

type Note = Readonly<Record<string, unknown>>;

const test = base.extend<ModelFixtures & HomeFixtures>({ ...modelFixtures(), ...homeFixtures() });
const WAIT = { timeout: 5_000, interval: 5 };
const ID = 'session_1';
let app: Scope | undefined;
let notesDir: string;

function start({ dataDir, home, workspace }: TestHome): ISessionManager {
  app = bootstrap(
    { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
    logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
  ).app;
  return app.accessor.get(ISessionManager);
}

async function quit(): Promise<void> {
  app?.dispose();
  await app?.instantiation.disposeAsync();
  app = undefined;
}

afterEach(async () => {
  await quit();
  vi.useRealTimers();
});

/** A script that notes what it was told and then answers. */
function hook(event: string, answer = '', matcher = '') {
  const command = nodeShellCommand(`
    let text = '';
    process.stdin.on('data', (chunk) => { text += chunk; }).on('end', () => {
      const fs = require('node:fs');
      const input = JSON.parse(text);
      const note = (facts) => {
        const file = ${JSON.stringify(notesDir)} + '/' + Date.now() + '-' + process.pid;
        fs.writeFileSync(file, JSON.stringify({ ...input, ran_in: process.cwd(), ...facts }));
        fs.renameSync(file, file + '.json');
      };
      const add = (additionalContext) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext } }));
      ${answer === '' ? 'note();' : answer}
    });`);
  return { event, matcher, command };
}

const written = async () => (await readdir(notesDir)).filter((name) => name.endsWith('.json')).toSorted();

/** What the scripts were told, once this many have written it down. Scripts that nothing waits for may finish in any order. */
async function notes(count: number): Promise<Note[]> {
  await expect.poll(async () => (await written()).length, WAIT).toBe(count);
  return Promise.all((await written()).map(async (name) => {
    const note = JSON.parse(await readFile(join(notesDir, name), 'utf8')) as { readonly cwd: string; readonly ran_in: string };
    return { ...note, cwd: normalize(note.cwd), ran_in: normalize(note.ran_in) };
  }));
}

/** What every script of a session is told. */
const told = (event: string, cwd: string) => ({ hook_event_name: event, session_id: ID, client_type: 'test_platform', cwd, ran_in: cwd });

const mainAgent = async (session: ISessionScopeHandle | undefined) => (await ensureMainAgentHandle(session!, { binding: { profile: 'agent' } }))!.accessor;
const conversation = async (session: ISessionScopeHandle | undefined) => (await mainAgent(session)).get(IAgentLoopService);

async function ask(session: ISessionScopeHandle | undefined, text: string): Promise<void> {
  const loop = await conversation(session);
  void loop.submit({ role: 'user', content: [{ type: 'text', text }] });
  await loop.settled();
}

test('scripts hear when a session starts, comes back and ends, and the first message waits for what they add', async ({ model, testHome }) => {
  const { root, dataDir } = testHome;
  const workspace = normalize(testHome.workspace);
  notesDir = join(root, 'notes');
  await mkdir(notesDir);
  await model.listen();
  await writeKimiConfig(dataDir, {
    ...fakeModelConfig(model),
    promptPrediction: { enabled: false },
    hooks: [
      hook('SessionStart', `
        note();
        const wait = () => { if (fs.existsSync(${JSON.stringify(root)} + '/go')) add('The deploy freeze ends today.'); else setTimeout(wait, 5); };
        wait();`, '^startup$'),
      hook('SessionStart', `note(); add('Welcome back.');`, '^(?!startup$)'),
      hook('SessionEnd', '', '^exit$'), hook('SessionEnd', `note({ rule: 'not exit' });`, '^(?!exit$)'),
      hook('TurnStarted'),
      hook('Stop', `note({ answered: fs.readFileSync(input.transcript_path, 'utf8').includes(input.response_text) });`),
    ],
  });
  model.script(say('Hello.'), say('Still here.'), say('Back again.'), say('Someone else.'));
  let sessions = start(testHome);

  const creating = sessions.create({ sessionId: ID, workDir: workspace, mainAgentBinding: { profile: 'agent' } });
  await notes(1);
  const first = ask(sessions.get(ID), 'Hi.');
  await notes(2);
  expect(model.requests()).toHaveLength(0);
  await writeFile(join(root, 'go'), '');
  await Promise.all([creating, first]);
  await notes(3);
  expect(await sessions.closeIfIdle(ID, 0)).toBe(true);
  const reopened = await sessions.resume(ID);
  expect(await written()).toHaveLength(3);
  await ask(reopened, 'Still there?');
  await notes(5);
  await sessions.close(ID);
  expect(await written()).toHaveLength(6);
  await quit();

  sessions = start(testHome);
  const resumed = await sessions.resume(ID);
  await ask(resumed, 'And now?');
  await notes(9);
  const added = (text: string) => `<hook_result hook_event="SessionStart">\n${text}\n</hook_result>`;
  const seen = () => model.requests('main').map((request) => request.texts('user').filter((text) => text.includes('hook_result')));
  const freeze = added('The deploy freeze ends today.');
  expect(seen()).toEqual([[freeze], [freeze], [freeze, added('Welcome back.')]]);
  const hidden = { attributes: { origin: { kind: 'injection', variant: 'session_start_hook' } } };
  expect((await conversation(resumed)).messages().filter(({ content }) => JSON.stringify(content).includes('hook_result'))).toMatchObject([hidden, hidden]);
  await sessions.archive(ID);

  const title = { session_title: 'Hi.' };
  const opened = (source: string) => ({ ...told('SessionStart', workspace), source, model: 'testkit', profile: 'agent' });
  const turn = (id: number, prompt: string) => ({ ...told('TurnStarted', workspace), ...title, agent_id: 'main', turn_id: id, origin_kind: 'user', prompt });
  const stop = (id: number, answer: string) => expect.objectContaining({ ...told('Stop', workspace), ...title, turn_id: id, response_text: answer, answered: true });
  expect(await notes(10)).toEqual(expect.arrayContaining([
    opened('startup'), turn(0, 'Hi.'), stop(0, 'Hello.'), turn(1, 'Still there?'), stop(1, 'Still here.'), { ...told('SessionEnd', workspace), ...title, reason: 'exit' },
    { ...opened('resume'), ...title }, turn(2, 'And now?'), stop(2, 'Back again.'), { ...told('SessionEnd', workspace), ...title, reason: 'archive', rule: 'not exit' },
  ]));

  await ask(await sessions.create({ workDir: workspace }), 'Anyone here?');
  await notes(13);
  expect(seen().at(-1)).toEqual([freeze]);
});

test('after the project moves to another folder, scripts run there', async ({ model, testHome }) => {
  const { root, workspace, dataDir } = testHome;
  const other = join(normalize(root), 'other');
  notesDir = join(root, 'notes');
  await Promise.all([mkdir(notesDir), mkdir(other)]);
  await writeFile(join(other, 'plan.md'), 'Ship it.');
  await model.listen();
  const events = ['UserPromptSubmit', 'TurnStarted', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Stop', 'PreCompact', 'PostCompact', 'SessionEnd'];
  await writeKimiConfig(dataDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false }, hooks: events.map((event) => hook(event)) });
  const sessions = start(testHome);
  const projects = app!.accessor.get(IProjectService);
  const project = await projects.create({ root: workspace, additionalDirs: [other] });
  const session = await sessions.create({ sessionId: ID, workspaceId: project.id, workDir: workspace, mainAgentBinding: { profile: 'agent' } });
  await projects.setPrimary(project.id, other);
  await expect.poll(async () => (await sessions.status(ID))?.cwd, WAIT).toBe(other);

  model.script(call('Read', { path: join(other, 'plan.md') }), subagent({ description: 'Review', prompt: 'Review the plan.' }), say('The plan is fine.'));
  model.lane('subagent').script(say('It is fine.'));
  model.lane('compaction').script(say('They reviewed the plan.'));
  await ask(session, 'Read the plan.');
  await notes(11);
  (await mainAgent(session)).get(IAgentFullCompactionService).submitManual();
  await notes(13);
  await sessions.close(ID);
  const all = await notes(14);
  expect(new Set(all.map((note) => note['hook_event_name']))).toEqual(new Set(events));
  expect(all.map((note) => [note['cwd'], note['ran_in']])).toEqual(all.map(() => [other, other]));
});

test('a heartbeat script hears from an open session every minute for as long as it is configured', async ({ model, testHome }) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  notesDir = join(testHome.root, 'notes');
  await mkdir(notesDir);
  await model.listen();
  const beat = hook('SessionHeartbeat');
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false }, hooks: [hook('Interrupt')] });
  model.script(say('Hello.'), say('Hello again.'), say('Goodbye.'));
  const sessions = start(testHome);
  const use = (...hooks: readonly object[]) => app!.accessor.get(IConfigService).replace('hooks', hooks);
  const session = await sessions.create({ sessionId: ID, workDir: testHome.workspace, mainAgentBinding: { profile: 'agent' } });
  vi.advanceTimersByTime(60_000);

  await use(hook('TurnStarted'), beat);
  await ask(session, 'Hi.');
  await notes(1);
  vi.advanceTimersByTime(60_000);
  await notes(2);
  vi.advanceTimersByTime(60_000);
  await notes(3);

  await use(hook('Stop'));
  await ask(session, 'Hi again.');
  await notes(4);
  vi.advanceTimersByTime(120_000);
  const saved = [{ ...hook('TurnStarted', '', '^user$'), timeout: 60 }, beat];
  await use(...saved);
  await ask(session, 'Bye.');
  await notes(5);
  vi.advanceTimersByTime(60_000);
  await notes(6);

  expect(await sessions.closeIfIdle(ID, 0)).toBe(true);
  vi.advanceTimersByTime(60_000);
  await sessions.resume(ID);
  vi.advanceTimersByTime(60_000);
  const all = await notes(7);
  const beats = all.filter((note) => note['hook_event_name'] === 'SessionHeartbeat');
  expect(beats[0]).toEqual({ ...told('SessionHeartbeat', normalize(testHome.workspace)), session_title: 'Hi.', uptime_ms: expect.any(Number) });
  expect(beats.map((note) => Math.floor(Number(note['uptime_ms']) / 60_000))).toEqual([2, 3, 6, 1]);
  expect(all.map((note) => note['hook_event_name']).filter((event) => event !== 'SessionHeartbeat')).toEqual(['TurnStarted', 'Stop', 'TurnStarted']);

  await quit();
  start(testHome);
  await app!.accessor.get(IConfigService).ready;
  expect(app!.accessor.get(IConfigService).get('hooks')).toEqual(saved);
});
