import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { kimiCliEnv, kimiServiceStubs, RELEASED_ANSWER, RELEASED_PROMPT, RELEASED_WORKSPACE, RICH_FINAL_ANSWER, RICH_FIRST_PROMPT, solidPng, TestProcess, TIMEOUTS, until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapTurn } from '@moonshot-ai/testkit/kap';
import { agent, batch, bash, call, edit, fakeModelConfig, httpError, read, say, todoList, updateGoal, write, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { contextOf, type ContextMessage } from './released-corpus';

type RichStep = { readonly prompt: string; readonly exitCode: number } | { readonly compact: true };

export const RICH_STEPS: readonly RichStep[] = [
  { prompt: RICH_FIRST_PROMPT, exitCode: 0 },
  { compact: true },
  { prompt: 'Write a note, check the workspace, edit the note and track the work.', exitCode: 0 },
  { prompt: 'Try the provider again.', exitCode: 1 },
  { prompt: 'Ask a helper to summarise the note.', exitCode: 0 },
  { prompt: '/goal Review the note.', exitCode: 0 },
];

const SUBAGENT_PROMPT = 'Summarise notes.txt.';
const COMPACTION_INSTRUCTION = 'You are about to run out of context.';

const WEB_ADDRESS = /(http:\/\/[^/\s]+)\/#token=([\w-]+)/;

export interface CapturedSession {
  readonly workspaceKey: string;
  readonly id: string;
}

export function writerEnv(work: TestHome): { readonly TZ: string; readonly TMPDIR: string } {
  return { TZ: 'UTC', TMPDIR: join(work.root, 'tmp') };
}

async function onlyEntry(dir: string, matches: (name: string) => boolean): Promise<string> {
  const names = (await readdir(dir)).filter(matches);
  if (names.length !== 1) throw new Error(`Expected exactly one matching entry in ${dir}, found ${names.length}: ${names.join(', ')}`);
  return names[0]!;
}

function scriptRichSession(model: FakeModel): void {
  model.route('released-subagent', (request) => request.metadata?.agentRole === 'subagent' || request.firstUserText === SUBAGENT_PROMPT)
    .script(say('The note has one edited line.'));
  model.route('released-compaction', (request) => request.metadata?.stepReason === 'compact' || request.userTextsSinceReply.some((text) => text.includes(COMPACTION_INSTRUCTION)))
    .script(say('Summary: a.log was read.'));
  model.script(
    read('a.log'),
    say('Read the log.'),
    batch(write({ path: 'notes.txt', content: 'first line\n' }), bash('ls')),
    edit({ path: 'notes.txt', old_string: 'first line', new_string: 'edited line' }),
    todoList([{ title: 'Write the note', status: 'done' }, { title: 'Check the workspace', status: 'done' }]),
    say('The note is written and edited.'),
    httpError(401, { message: 'invalid test credentials' }),
    agent({ prompt: SUBAGENT_PROMPT, description: 'Summarise the note' }),
    say('The helper says the note has one edited line.'),
    batch(say('Reviewing the note.'), updateGoal('complete')),
    say(RICH_FINAL_ANSWER),
  );
}

async function runPrint(spec: string, entry: string, work: TestHome, workspace: string, args: readonly string[], exitCode: number, env?: Readonly<Record<string, string | undefined>>): Promise<void> {
  const cli = TestProcess.start({
    label: `${spec} ${args.join(' ')}`,
    command: { entry },
    args,
    cwd: workspace,
    env: kimiCliEnv(work, { ...writerEnv(work), ...env }),
    logDir: work.root,
    fetchStubs: kimiServiceStubs(),
  });
  const timer = setTimeout(() => void cli.forceKill(), TIMEOUTS.server);
  const exit = await cli.closed.finally(() => clearTimeout(timer));
  const blocked = await cli.networkViolations();
  if (blocked.length > 0) throw new Error(`${spec} tried to reach non-loopback addresses: ${blocked.join(', ')}`);
  if (exit.code !== exitCode) throw new Error(`${spec} exited with ${String(exit.code)} instead of ${exitCode}\n${cli.describe()}`);
}

export async function wireTypes(work: TestHome, session: CapturedSession): Promise<string[]> {
  const wire = await readFile(join(work.dataDir, 'sessions', session.workspaceKey, session.id, 'agents', 'main', 'wire.jsonl'), 'utf8');
  return wire.trimEnd().split('\n').map((line) => (JSON.parse(line) as { type: string }).type);
}

async function compactThroughKap(entry: string, work: TestHome, session: CapturedSession, env?: Readonly<Record<string, string | undefined>>): Promise<void> {
  const server = await KapProcess.start({ home: work, command: { entry }, env: { ...writerEnv(work), ...env } });
  try {
    await server.compact(session.id);
    await until('the writer completes the manual compaction', async () => (await wireTypes(work, session)).includes('full_compaction.complete'));
  } finally {
    await server.close();
  }
}

function messageKey(message: ContextMessage): string {
  if (message.role === 'tool') return `tool ${message.callId ?? ''}`;
  if (message.calls !== undefined) return `${message.role} calls ${message.calls.map((call) => call.id).toSorted().join(' ')}`;
  return `${message.role} ${message.text}`;
}

export function firstSentForms(requests: readonly ModelRequest[]): ContextMessage[] {
  const firstSent = new Map<string, ContextMessage>();
  for (const request of requests) {
    for (const message of contextOf(request.view.messages)) if (!firstSent.has(messageKey(message))) firstSent.set(messageKey(message), message);
  }
  return contextOf(requests.at(-1)!.view.messages).map((message) => firstSent.get(messageKey(message))!);
}

export function describeStep(step: RichStep): string {
  return 'compact' in step
    ? '- `POST /api/v1/sessions/{id}:compact` on its own KAP server (`kimi web`), waiting until the compaction completed'
    : `- \`kimi -S {id} -p '${step.prompt}'\` (exit code ${step.exitCode})`;
}

interface ReleasedWriterOptions {
  readonly spec: string;
  readonly entry: string;
  readonly work: TestHome;
  readonly model: FakeModel;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

async function prepareReleasedWriter(work: TestHome, model: FakeModel, workspace: string): Promise<void> {
  await model.listen();
  await writeKimiConfig(work.dataDir, fakeModelConfig(model, { type: 'openai' }));
  await mkdir(workspace, { recursive: true });
  await mkdir(writerEnv(work).TMPDIR);
}

export async function writeInteractiveSession({ spec, entry, work, model, env }: ReleasedWriterOptions): Promise<{ session: CapturedSession; workspace: string }> {
  const workspace = work.workspace;
  await prepareReleasedWriter(work, model, workspace);
  model.script(say(RELEASED_ANSWER));
  const server = await KapProcess.start({ home: work, command: { entry }, env: { ...writerEnv(work), ...env } });
  let id: string;
  try {
    const session = await server.createSession({ cwd: workspace, title: RELEASED_PROMPT });
    id = session.id;
    await server.prompt(id, RELEASED_PROMPT);
    const settled = await server.waitIdle(id);
    if (settled.last_turn_outcome !== 'completed') throw new Error(`${spec} did not complete the interactive turn`);
    await server.rest.post(`/api/v1/sessions/${id}/profile`, { title: RELEASED_PROMPT });
  } finally {
    await server.close();
  }
  model.verify();
  const workspaceKey = await onlyEntry(join(work.dataDir, 'sessions'), name => name.startsWith('wd_'));
  const state = JSON.parse(await readFile(join(work.dataDir, 'sessions', workspaceKey, id, 'state.json'), 'utf8')) as { title?: string; lastPrompt?: string };
  if (state.title !== RELEASED_PROMPT || state.lastPrompt !== RELEASED_PROMPT) throw new Error(`${spec} did not persist the session title and last prompt`);
  return { session: { workspaceKey, id }, workspace };
}

async function withWebServer(spec: string, entry: string, work: TestHome, env: Readonly<Record<string, string | undefined>> | undefined, use: (post: (path: string, body: unknown) => Promise<unknown>) => Promise<void>): Promise<void> {
  const server = TestProcess.start({
    label: `the web server of ${spec}`,
    command: { entry },
    args: ['web', '--no-open', '--port', '0'],
    cwd: work.workspace,
    env: kimiCliEnv(work, { ...writerEnv(work), NO_COLOR: '1', ...env }),
    logDir: work.root,
    fetchStubs: kimiServiceStubs(),
  });
  try {
    const line = await server.waitForLine((text) => WEB_ADDRESS.test(text), { description: 'its address' });
    const [, origin, token] = WEB_ADDRESS.exec(line)!;
    const post = async (path: string, body: unknown): Promise<unknown> => {
      const response = await fetch(`${origin}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const text = await response.text();
      const reply = JSON.parse(text) as { readonly code: number; readonly data: unknown };
      if (!response.ok || reply.code !== 0) throw new Error(`${spec} answered ${path} with ${response.status}: ${text}`);
      return reply.data;
    };
    await use(post);
    await post('/api/v1/shutdown', {});
    await server.closed;
  } finally {
    await server.forceKill();
  }
  const blocked = await server.networkViolations();
  if (blocked.length > 0) throw new Error(`${spec} tried to reach non-loopback addresses: ${blocked.join(', ')}`);
}

export async function writeToolSession({ spec, entry, work, model, env }: ReleasedWriterOptions): Promise<{ session: CapturedSession; workspace: string }> {
  const workspace = work.workspace;
  await prepareReleasedWriter(work, model, workspace);
  const config = fakeModelConfig(model, { type: 'openai', capabilities: ['tool_use', 'image_in'] });
  await writeKimiConfig(work.dataDir, config);
  await writeFile(join(workspace, 'square.png'), solidPng(1200, 900, [30, 30, 200, 255]));
  model.script(call('TodoList', {}, { rawArguments: '' }), call('ReadMediaFile', { path: 'square.png' }), say(RELEASED_ANSWER));
  let written: CapturedSession | undefined;
  const stateOf = async (session: CapturedSession): Promise<{ title?: string; lastPrompt?: string; lastTurnReason?: string }> =>
    JSON.parse(await readFile(join(work.dataDir, 'sessions', session.workspaceKey, session.id, 'state.json'), 'utf8')) as { title?: string; lastPrompt?: string; lastTurnReason?: string };
  await withWebServer(spec, entry, work, env, async (post) => {
    const { id } = await post('/api/v1/sessions', { metadata: { cwd: workspace } }) as { readonly id: string };
    await post(`/api/v1/sessions/${id}/prompts`, { content: [{ type: 'text', text: RELEASED_PROMPT }], model: config.defaultModel });
    const session = { workspaceKey: await onlyEntry(join(work.dataDir, 'sessions'), (name) => name.startsWith('wd_')), id };
    await until(`${spec} completes the turn`, async () => (await stateOf(session)).lastTurnReason !== undefined);
    await post(`/api/v1/sessions/${id}/profile`, { title: RELEASED_PROMPT });
    written = session;
  });
  if (written === undefined) throw new Error(`${spec} wrote no session`);
  model.verify();
  const state = await stateOf(written);
  if (state.lastTurnReason !== 'completed') throw new Error(`${spec} ended the turn with ${String(state.lastTurnReason)}`);
  if (state.title !== RELEASED_PROMPT || state.lastPrompt !== RELEASED_PROMPT) throw new Error(`${spec} did not persist the session title and last prompt`);
  return { session: written, workspace };
}

export async function writeRichSession({ spec, entry, work, model, env }: ReleasedWriterOptions): Promise<{ session: CapturedSession; workspace: string }> {
  const workspace = join(work.root, RELEASED_WORKSPACE);
  await prepareReleasedWriter(work, model, workspace);
  scriptRichSession(model);
  await writeFile(join(workspace, 'a.log'), `${Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n')}\n`);

  const sessions = join(work.dataDir, 'sessions');
  let session: CapturedSession | undefined;
  for (const step of RICH_STEPS) {
    if ('compact' in step) {
      if (session === undefined) throw new Error('The rich recipe compacts before any session exists');
      await compactThroughKap(entry, work, session, env);
      continue;
    }
    await runPrint(spec, entry, work, workspace, [...(session === undefined ? [] : ['-S', session.id]), '-p', step.prompt], step.exitCode, env);
    if (session === undefined) {
      const workspaceKey = await onlyEntry(sessions, (name) => name.startsWith(`wd_${RELEASED_WORKSPACE}_`));
      session = { workspaceKey, id: await onlyEntry(join(sessions, workspaceKey), (name) => name.startsWith('session_')) };
    }
  }
  if (session === undefined) throw new Error(`${spec} did not write a session`);
  model.verify();
  if (model.requests('released-subagent').length !== 1) throw new Error(`${spec} sent ${model.requests('released-subagent').length} subagent requests instead of one`);
  const applied = (await wireTypes(work, session)).filter((type) => type === 'context.apply_compaction').length;
  if (applied !== 1) throw new Error(`${spec} applied ${applied} compactions instead of one`);

  return { session, workspace };
}

export async function writerTurns(entry: string, work: TestHome, session: CapturedSession, env?: Readonly<Record<string, string | undefined>>): Promise<KapTurn[]> {
  const server = await KapProcess.start({ home: work, command: { entry }, env: { ...writerEnv(work), ...env } });
  try {
    return await server.turns(session.id);
  } finally {
    await server.close();
  }
}
