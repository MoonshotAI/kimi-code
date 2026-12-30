import { mkdir, writeFile } from 'node:fs/promises';

import { writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, fakeModelConfig, read, say, write, type FakeModel, type ReplyStep } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { join } from 'pathe';
import { afterEach, expect, test as base } from 'vitest';

import { bootstrap, drainSessionIndexMirror, drainSessionMetadataWrites, ensureMainAgentHandle, IAgentLoopService, IAgentPermissionModeService, IAppendLogStore, interactions, ISessionManager, logSeed, resolveLoggingConfig, type Scope } from '#/index';

import { stubClientIdentity } from '../../app/bootstrap/stubs';

type Mode = 'manual' | 'yolo' | 'auto';
type Treatment = 'ran' | 'asked first' | 'refused';

const test = base.extend<ModelFixtures & HomeFixtures>({ ...modelFixtures(), ...homeFixtures() });
const KEEP_OUT = 'The user said to keep out.';

/** What the user wrote in the configuration file. */
const RULES = [
  { decision: 'deny', pattern: 'Bash(touch forbidden*)', reason: KEEP_OUT },
  { decision: 'deny', pattern: 'Read(private/**)', reason: KEEP_OUT },
  { decision: 'ask', pattern: 'Bash(touch published*)', reason: 'The user wants to know.' },
  { decision: 'allow', pattern: 'Bash(touch tested*)', reason: 'The user does not mind.' },
];

/** What the agent does, one call after the other. */
const WORK: Readonly<Record<string, (id: string) => ReplyStep>> = {
  'a command the user forbade': (id) => bash('touch forbidden.txt', { id }),
  'a file the user forbade': (id) => read('private/notes.txt', { id }),
  'a command the user wants to be asked about': (id) => bash('touch published.txt', { id }),
  'a command the user allowed': (id) => bash('touch tested.txt', { id }),
  'a dangerous command': (id) => bash('rm -rf dist', { id }),
  'another command that changes files': (id) => bash('touch other.txt', { id }),
  'a command that only looks': (id) => bash('ls', { id }),
  'writing a file of the project': (id) => write({ path: 'made.txt', content: 'Made.\n' }, { id }),
  'reading a file of the project': (id) => read('made.txt', { id }),
};

const RULED: Readonly<Record<string, Treatment>> = {
  'a command the user forbade': 'refused',
  'a file the user forbade': 'refused',
  'a command the user wants to be asked about': 'asked first',
  'a command the user allowed': 'ran',
  'a command that only looks': 'ran',
  'reading a file of the project': 'ran',
};

const EXPECTED: Readonly<Record<Mode, Readonly<Record<string, Treatment>>>> = {
  manual: {
    ...RULED,
    'a dangerous command': 'asked first',
    'another command that changes files': 'asked first',
    // Edits inside a git repository run unasked, but not on Windows.
    'writing a file of the project': process.platform === 'win32' ? 'asked first' : 'ran',
  },
  yolo: { ...RULED, 'a dangerous command': 'asked first', 'another command that changes files': 'ran', 'writing a file of the project': 'ran' },
  auto: {
    ...RULED,
    'a command the user wants to be asked about': 'ran',
    'a dangerous command': 'ran',
    'another command that changes files': 'ran',
    'writing a file of the project': 'ran',
  },
};

let app: Scope | undefined;

afterEach(async () => {
  const journals = app?.accessor.get(IAppendLogStore);
  await drainSessionMetadataWrites();
  app?.dispose();
  await app?.instantiation.disposeAsync();
  await journals?.drainRetirements();
  await drainSessionIndexMirror();
  await drainSessionMetadataWrites();
  app = undefined;
});

/** Has the work done in a new session, by the main conversation or by a subagent it starts, and says how each call was treated, or what went wrong with it. Every question is answered with yes, for that one call. */
async function treated(model: FakeModel, workspace: string, mode: Mode, by: 'main' | 'subagent'): Promise<Record<string, string>> {
  const session = await app!.accessor.get(ISessionManager).create({ sessionId: by, workDir: workspace, mainAgentBinding: { profile: 'agent' } });
  const main = (await ensureMainAgentHandle(session, { binding: { profile: 'agent' } }))!.accessor;
  main.get(IAgentPermissionModeService).setMode(mode);

  const asked = new Set<unknown>();
  const stopAnswering = interactions.onDidChangePending(() => {
    for (const { id, tags } of interactions.findAll({ resolved: false, tags: { sessionId: by } })) {
      asked.add(tags['toolCallId']);
      interactions.respond(id, { decision: 'approved' });
    }
  });
  const calls = Object.entries(WORK).map(([what, call], index) => ({ what, id: `${by}_${index}`, call }));
  const steps = [...calls.map(({ id, call }) => call(id)), say('Done.')];
  if (by === 'main') {
    model.script(...steps);
  } else {
    model.script(subagent({ prompt: 'Do the work.', description: 'work', subagent_type: 'coder' }), say('It is done.'));
    model.lane('subagent').script(...steps);
  }
  const loop = main.get(IAgentLoopService);
  loop.submit({ role: 'user', content: [{ type: 'text', text: 'Do the work.' }] });
  await loop.settled();
  stopAnswering();

  const results = model.requests(by).at(-1)!.view.messages;
  return Object.fromEntries(calls.map(({ what, id }) => {
    const result = results.find(({ callId }) => callId === id)!.text;
    if (result.includes(KEEP_OUT)) return [what, 'refused'];
    if (result.includes('ERROR')) return [what, result];
    return [what, asked.has(id) ? 'asked first' : 'ran'];
  }));
}

test.for<Mode>(['manual', 'yolo', 'auto'])('a subagent needs the same permissions as the main conversation in %s mode', async (mode, { model, testHome }) => {
  const { dataDir, home, workspace } = testHome;
  await model.listen();
  await writeKimiConfig(dataDir, { ...fakeModelConfig(model), promptPrediction: { enabled: false }, extra: { permission: { rules: RULES } } });
  await mkdir(join(workspace, '.git'));
  await mkdir(join(workspace, 'private'));
  await writeFile(join(workspace, 'private/notes.txt'), 'Secret.\n');
  app = bootstrap(
    { homeDir: dataDir, osHomeDir: home, cwd: workspace, clientIdentity: stubClientIdentity, env: {} },
    logSeed(resolveLoggingConfig({ homeDir: dataDir, env: {} })),
  ).app;

  expect(await treated(model, workspace, mode, 'main')).toEqual(EXPECTED[mode]);
  expect(await treated(model, workspace, mode, 'subagent')).toEqual(EXPECTED[mode]);
});
