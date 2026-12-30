import { access, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import type { LoadSessionResponse, SessionNotification } from '@agentclientprotocol/sdk';
import {
  ensureMainAgent,
  getLiveSessionById,
  IAgentLifecycleService,
  IAgentLoopService,
  ISessionManager,
  ISessionMediaStore,
} from '@moonshot-ai/agent-core-v2';
import { nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
import { agent, askUserQuestion, bash, batch, disconnect, held, paced, say, streamError, thinkSigned, withUsage, write, type ReplyStep } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
import { AcpSession } from '../src/session';
import { editorFixtures, type EditorFixtures, type SessionUpdate } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const T = { timeout: 30_000 };

const YOLO = { config: { defaultPermissionMode: 'yolo' } } as const;

function lastStatuses(updates: readonly SessionUpdate[]): Map<string, string | null | undefined> {
  const statuses = new Map<string, string | null | undefined>();
  for (const update of updates) {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') continue;
    statuses.set(update.toolCallId, update.status ?? statuses.get(update.toolCallId));
  }
  return statuses;
}

test('ends the running card and takes the open question back when the editor closes the session', T, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor({ capabilities: { elicitation: { form: {} } } });
  const session = await openSession();
  const asked = vi.fn(() => new Promise(() => {}));
  client.onRequest('elicitation/create', asked);
  model.script(askUserQuestion({ questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] }));
  const prompt = session.prompt('Ask me.');
  await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); });

  await client.send('session/close', { sessionId: session.id });

  expect(await prompt).toEqual({ stopReason: 'cancelled' });
  expect([...lastStatuses(session.updates()).values()]).toEqual(['failed']);
  await vi.waitFor(() => { expect(client.received.map((message) => message.method)).toContain('$/cancel_request'); });
});

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, checksum]);
}

function largePng(side: number): string {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(Buffer.alloc(side * (side * 3 + 1), 7))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

test.for(['session/close', 'session/delete'])('cancels a message whose image is still being prepared on %s', T, async (method, { openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const { id: sessionId } = await openSession();
  const image = { type: 'image', data: largePng(1200), mimeType: 'image/png' };

  const prompt = client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Look.' }, image] });
  await client.send('session/list', {});
  await client.send(method, { sessionId });

  expect(await prompt).toEqual({ stopReason: 'cancelled' });
  expect(model.requests('main')).toEqual([]);
});

test.for(['its image is stored', 'it is handed to the agent'])('cancels a message when the session is gone before %s', T, async (step, { openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const { id: sessionId } = await openSession();
  const { accessor } = client.server.core;
  const session = getLiveSessionById(accessor, sessionId)!;
  const main = await ensureMainAgent(session);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const reached = vi.fn();
  if (step === 'its image is stored') {
    const store = session.accessor.get(ISessionMediaStore);
    const put = store.put.bind(store);
    vi.spyOn(store, 'put').mockImplementation(async (image) => {
      const url = await put(image);
      reached();
      await held;
      return url;
    });
  } else {
    const loop = session.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!.accessor.get(IAgentLoopService);
    const ready = loop.ready.bind(loop);
    vi.spyOn(loop, 'ready').mockImplementation(async () => {
      reached();
      await held;
      await ready();
    });
  }
  const image = { type: 'image', data: largePng(1), mimeType: 'image/png' };
  const prompt = client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Look.' }, image] });
  const answered = prompt.then(() => {}, () => {});
  await vi.waitFor(() => { expect(reached).toHaveBeenCalled(); });

  const manager = accessor.get(ISessionManager);
  const close = manager.close.bind(manager);
  const closed: Promise<void>[] = [];
  vi.spyOn(manager, 'close').mockImplementation(async (id) => {
    const done = close(id);
    closed.push(done);
    await done;
    await answered;
  });
  const closing = client.send('session/close', { sessionId });
  await client.send('session/list', {});
  await Promise.all(closed);
  release();

  expect(await prompt).toEqual({ stopReason: 'cancelled' });
  await closing;
  expect(model.requests('main')).toEqual([]);
});

test.for(['session/load', 'session/resume'])('closes a session whose %s is still running', T, async (method, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const { id: sessionId, prompt } = await openSession();
  model.script(say('Hi.'));
  await prompt('Hello.');
  await client.close();
  const reopened = await createTestClient({ homeDir: testHome.dataDir });
  onTestFinished(() => reopened.close());
  await reopened.send('initialize', { protocolVersion: 1, clientCapabilities: {} });

  const opened = reopened.send(method, { sessionId, cwd: testHome.workspace, mcpServers: [] });
  await reopened.send('session/close', { sessionId });

  await opened;
  await expect(reopened.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Again.' }] })).rejects.toThrow('Unknown sessionId');
});

test.for([
  ['allows', 'approve_once', 'completed'],
  ['refuses', 'reject', 'failed'],
] as const)('finishes the card of a sub agent call once the user %s it', T, async ([, optionId, status], { openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const cards: string[] = [];
  client.onRequest('session/request_permission', (params) => {
    cards.push((params as { toolCall: { toolCallId: string } }).toolCall.toolCallId);
    return { outcome: { outcome: 'selected', optionId } };
  });
  model.lane('subagent').script(bash('echo hi > hi.txt'), say('Tried.'));
  model.script(agent({ prompt: 'Write it.', description: 'Write a file' }), say('Done.'));

  await session.prompt('Delegate.');

  expect(cards).toHaveLength(1);
  expect(lastStatuses(session.updates()).get(cards[0]!)).toBe(status);
});

test('finishes the card of a sub agent call when the turn is cancelled while it runs', T, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const cards: string[] = [];
  client.onRequest('session/request_permission', (params) => {
    cards.push((params as { toolCall: { toolCallId: string } }).toolCall.toolCallId);
    setTimeout(session.cancel, 0);
    return { outcome: { outcome: 'selected', optionId: 'approve_once' } };
  });
  model.lane('subagent').script(bash('sleep 20'));
  model.script(agent({ prompt: 'Wait.', description: 'Wait' }));

  expect(await session.prompt('Delegate.')).toEqual({ stopReason: 'cancelled' });

  await vi.waitFor(() => { expect(lastStatuses(session.updates()).get(cards[0]!)).toBe('failed'); });
});

test.for(['session/load', 'session/resume'])('stops the running prompt before %s opens the session again', T, async (method, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  model.script(bash('sleep 20'));
  const prompt = session.prompt('Wait.');
  await vi.waitFor(() => { expect([...lastStatuses(session.updates()).values()]).toEqual(['in_progress']); });

  await client.send(method, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });

  expect(new Set(lastStatuses(session.updates()).values())).toEqual(new Set(['failed']));
  expect(await prompt).toEqual({ stopReason: 'cancelled' });
});

test('finishes the card of a call that a turn of the agent still runs when the session is loaded again', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  const [prepared, release] = [join(testHome.workspace, 'prepared'), join(testHome.workspace, 'release')];
  const waitFor = (path: string) => `until [ -e '${path}' ]; do sleep 0.05; done`;
  model.script(
    bash({ command: waitFor(prepared), run_in_background: true, description: 'Prepare' }),
    say('Started.'),
    bash(waitFor(release)),
    say('All done.'),
  );
  await session.prompt('Prepare.');
  await writeFile(prepared, '');
  await vi.waitFor(() => { expect([...lastStatuses(session.updates()).values()]).toEqual(['completed', 'in_progress']); }, T);
  const before = session.updates().length;

  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const reloaded = () => [...lastStatuses(session.updates().slice(before)).values()];
  expect(reloaded()).toEqual(['completed', 'in_progress']);
  await writeFile(release, '');

  await vi.waitFor(() => { expect(reloaded()).toEqual(['completed', 'completed']); }, T);
  await vi.waitFor(() => { expect(model.requests()).toHaveLength(4); }, T);
});

test('keeps a running card in progress when a compacted session is loaded while the next turn still runs', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  const [prepared, release] = [join(testHome.workspace, 'prepared'), join(testHome.workspace, 'release')];
  const waitFor = (path: string) => `until [ -e '${path}' ]; do sleep 0.05; done`;
  model.lane('compaction').script(say('Summary.'));
  model.script(
    bash({ command: waitFor(prepared), run_in_background: true, description: 'Prepare' }),
    say('Started.'),
    bash(waitFor(release)),
    say('All done.'),
  );
  await session.prompt('Prepare.');
  await session.prompt('/compact');
  await writeFile(prepared, '');
  await vi.waitFor(() => { expect([...lastStatuses(session.updates()).values()]).toEqual(['completed', 'in_progress']); }, T);
  const before = session.updates().length;

  await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const reloaded = () => [...lastStatuses(session.updates().slice(before)).values()];
  expect(reloaded()).toEqual(['in_progress']);
  await writeFile(release, '');

  await vi.waitFor(() => { expect(reloaded()).toEqual(['completed']); }, T);
  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('All done.'); }, T);
});

test('keeps the cards of finished calls finished when the session is loaded while another call of the same step still runs', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  const [prepared, release] = [join(testHome.workspace, 'prepared'), join(testHome.workspace, 'release')];
  const waitFor = (path: string) => `until [ -e '${path}' ]; do sleep 0.05; done`;
  model.script(
    bash({ command: waitFor(prepared), run_in_background: true, description: 'Prepare' }),
    say('Started.'),
    batch(bash('echo quick'), bash('exit 3'), bash(waitFor(release))),
    say('All done.'),
  );
  await session.prompt('Prepare.');
  await writeFile(prepared, '');
  const whileRunning = ['completed', 'completed', 'failed', 'in_progress'];
  await vi.waitFor(() => { expect([...lastStatuses(session.updates()).values()]).toEqual(whileRunning); }, T);

  for (let load = 0; load < 2; load++) {
    const before = session.updates().length;
    await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
    expect([...lastStatuses(session.updates().slice(before)).values()]).toEqual(whileRunning);
  }
  const loaded = session.updates().length;
  await writeFile(release, '');

  await vi.waitFor(() => { expect([...lastStatuses(session.updates().slice(loaded)).values()]).toEqual(['completed']); }, T);
  await vi.waitFor(() => { expect(model.requests()).toHaveLength(4); }, T);
});

test.for(['session/resume', 'session/load'])('finishes the cards of calls the model repeated after a dropped connection when the editor sends %s meanwhile', T, async (reopen, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  const [prepared, release] = [join(testHome.workspace, 'prepared'), join(testHome.workspace, 'release')];
  const waitFor = (path: string) => `until [ -e '${path}' ]; do sleep 0.05; done`;
  const step = () => batch(bash('echo quick', { id: 'quick' }), bash(waitFor(release), { id: 'slow' }));
  model.script(
    bash({ command: waitFor(prepared), run_in_background: true, description: 'Prepare' }),
    say('Started.'),
    disconnect(paced(20, step())),
    step(),
    say('All done.'),
  );
  await session.prompt('Prepare.');
  await writeFile(prepared, '');
  await vi.waitFor(() => { expect([...lastStatuses(session.updates()).values()]).toEqual(['completed', 'completed', 'in_progress']); }, T);
  const before = reopen === 'session/load' ? session.updates().length : 0;
  const cards = () => [...lastStatuses(session.updates().slice(before)).values()];

  await client.send(reopen, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  expect(cards()).toEqual(['completed', 'completed', 'in_progress']);
  await writeFile(release, '');

  await vi.waitFor(() => { expect(model.requests()).toHaveLength(5); }, T);
  await vi.waitFor(() => { expect(cards()).toEqual(['completed', 'completed', 'completed']); }, T);
});

test('keeps one card for a call the model is still writing when the editor resumes the session', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  const prepared = join(testHome.workspace, 'prepared');
  model.script(
    bash({ command: `until [ -e '${prepared}' ]; do sleep 0.05; done`, run_in_background: true, description: 'Prepare' }),
    say('Started.'),
    paced(200, bash('echo this command is long enough to arrive in several pieces', { id: 'written' })),
    say('All done.'),
  );
  await session.prompt('Prepare.');
  await writeFile(prepared, '');
  await vi.waitFor(() => { expect(lastStatuses(session.updates()).size).toBe(2); }, T);
  expect([...lastStatuses(session.updates()).values()]).not.toEqual(['completed', 'completed']);

  await client.send('session/resume', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });

  await vi.waitFor(() => { expect(model.requests()).toHaveLength(4); }, T);
  await vi.waitFor(() => { expect([...lastStatuses(session.updates()).values()]).toEqual(['completed', 'completed']); }, T);
});

const COMPACTS = {
  modelOptions: { maxContextSize: 40_000 },
  config: { defaultPermissionMode: 'yolo', loopControl: { compaction_trigger_ratio: 0.7, compaction_max_attempts: 1 } },
} as const;

async function startAgentTurn({ openEditor, model, testHome }: HomeFixtures & ModelFixtures & EditorFixtures, options: Parameters<EditorFixtures['openEditor']>[0], ...steps: readonly ReplyStep[]) {
  const { client, openSession } = await openEditor(options);
  const session = await openSession();
  const prepared = join(testHome.workspace, 'prepared');
  model.script(bash({ command: `until [ -e '${prepared}' ]; do sleep 0.05; done`, run_in_background: true, description: 'Prepare' }, { id: 'prepare' }), say('Started.'), ...steps);
  await session.prompt('Prepare.');
  await writeFile(prepared, '');
  const reopen = (method: 'session/resume' | 'session/load') => client.send(method, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  const finished = () => vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('All done.'); }, T);
  const cancel = () => client.notify('session/cancel', { sessionId: session.id });
  const cardsAfter = (seen: number, id: string) => session.updates().slice(seen).filter((update) => 'toolCallId' in update && update.toolCallId === id);
  return { session, reopen, finished, cancel, cardsAfter };
}

test('ends the card of a dropped call the model does not repeat after the editor resumed the session', T, async ({ openEditor, model, testHome }) => {
  const { session, reopen, finished } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    disconnect(paced(5, bash('echo first attempt', { id: 'dropped' }))),
    held('retry', bash('echo second attempt', { id: 'retried' })),
    say('All done.'));
  await model.hold('retry').reached();

  await reopen('session/resume');
  model.hold('retry').release();
  await finished();

  expect([...lastStatuses(session.updates())]).toEqual([['0:prepare', 'completed'], ['1:dropped', 'failed'], ['1:retried', 'completed']]);
});

test.for([['once', 1], ['twice', 2]] as const)('ends the card of a call that is cut off after the editor resumed the session %s', T, async ([, times], { openEditor, model, testHome }) => {
  const { session, reopen, finished, cardsAfter } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    held('writing', disconnect(paced(5, bash('echo first attempt', { id: 'dropped' }))), 2),
    bash('echo second attempt', { id: 'retried' }),
    say('All done.'));
  await vi.waitFor(() => { expect(lastStatuses(session.updates()).has('1:dropped')).toBe(true); }, T);

  for (let time = 0; time < times; time += 1) await reopen('session/resume');
  const seen = session.updates().length;
  model.hold('writing').release();
  await finished();

  expect(cardsAfter(seen, '1:dropped')[0]).toMatchObject({ sessionUpdate: 'tool_call', title: 'Bash', kind: 'execute' });

  expect([...lastStatuses(session.updates())]).toEqual([['0:prepare', 'completed'], ['1:dropped', 'failed'], ['1:retried', 'completed']]);
});

test.for([
  ['is still being written', (step: ReplyStep) => [held('open', paced(5, step), 1)]],
  ['is written again after a dropped connection', (step: ReplyStep) => [disconnect(paced(5, step)), held('open', step)]],
] as const)('creates the card again when the editor resumes the session while the call %s', T, async ([, steps], { openEditor, model, testHome }) => {
  const { session, reopen, finished } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    ...steps(bash('echo a command that arrives in several pieces', { id: 'written' })),
    say('All done.'));
  await model.hold('open').reached();
  await vi.waitFor(() => { expect(lastStatuses(session.updates()).has('1:written')).toBe(true); }, T);

  await reopen('session/resume');
  const before = session.updates().length;
  model.hold('open').release();
  await finished();

  const cards = session.updates().slice(before).filter((update) => 'toolCallId' in update && update.toolCallId === '1:written');
  expect(cards[0]).toMatchObject({ sessionUpdate: 'tool_call', title: 'Bash' });
  expect([...lastStatuses(session.updates())]).toEqual([['0:prepare', 'completed'], ['1:written', 'completed']]);
});

test.for([
  ['session/resume', 'repeats the id of the dropped call', []],
  ['session/load', 'uses the id of a dropped call again in the next step', [bash('echo second attempt', { id: 'retried' })]],
] as const)('names the card after the new tool when a request after %s %s', T, async ([method, , between], { openEditor, model, testHome }) => {
  const { session, reopen, finished, cardsAfter } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    disconnect(paced(5, bash('echo first attempt', { id: 'dropped' }))),
    ...between,
    held('other tool', write({ path: 'notes.txt', content: 'notes' }, { id: 'dropped' })),
    say('All done.'));
  await model.hold('other tool').reached();

  await reopen(method);
  const seen = session.updates().length;
  model.hold('other tool').release();
  await finished();

  expect(cardsAfter(seen, '1:dropped')[0]).toMatchObject({ sessionUpdate: 'tool_call', title: 'Write', kind: 'edit' });
});

test('leaves the card of a finished command alone when a later request is cut off after the editor resumed the session', T, async ({ openEditor, model, testHome }) => {
  const release = join(testHome.workspace, 'release');
  const { session, reopen, finished } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    bash(`until [ -e '${release}' ]; do sleep 0.05; done`, { id: 'running' }),
    disconnect(paced(5, bash('echo first attempt', { id: 'dropped' }))),
    say('All done.'));
  await vi.waitFor(() => { expect(session.updates()).toContainEqual(expect.objectContaining({ toolCallId: '1:running', title: expect.stringContaining('Running') as string })); }, T);

  await reopen('session/resume');
  await writeFile(release, '');
  await finished();

  expect([...lastStatuses(session.updates())]).toEqual([['0:prepare', 'completed'], ['1:running', 'completed'], ['1:dropped', 'failed']]);
});

test('ends the card of a running command when the user stops it after the editor resumed the session', T, async ({ openEditor, model, testHome }) => {
  const { session, reopen, cancel, cardsAfter } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    bash('until false; do sleep 0.05; done', { id: 'endless' }));
  await vi.waitFor(() => { expect(session.updates()).toContainEqual(expect.objectContaining({ toolCallId: '1:endless', title: expect.stringContaining('Running') as string })); }, T);

  await reopen('session/resume');
  const seen = session.updates().length;
  cancel();

  await vi.waitFor(() => { expect(lastStatuses(session.updates()).get('1:endless')).toBe('failed'); }, T);
  expect(cardsAfter(seen, '1:endless')).toEqual([expect.objectContaining({ sessionUpdate: 'tool_call', status: 'failed', title: expect.stringContaining('Running') as string, kind: 'execute' })]);
});

test('ends the card of a command that moves to the background after the editor resumed the session', T, async ({ openEditor, model, testHome }) => {
  const release = join(testHome.workspace, 'release');
  const { session, reopen, finished, cardsAfter } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    bash({ command: `until [ -e '${release}' ]; do sleep 0.05; done`, timeout: 2 }, { id: 'moved' }),
    say('All done.'), say('Later.'));
  await vi.waitFor(() => { expect(session.updates()).toContainEqual(expect.objectContaining({ toolCallId: '1:moved', title: expect.stringContaining('Running') as string })); }, T);

  await reopen('session/resume');
  const seen = session.updates().length;
  await finished();
  expect(lastStatuses(session.updates()).get('1:moved')).toBe('in_progress');
  await writeFile(release, '');

  await vi.waitFor(() => { expect(lastStatuses(session.updates()).get('1:moved')).toBe('completed'); }, T);
  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('Later.'); }, T);
  expect(cardsAfter(seen, '1:moved')[0]).toMatchObject({ sessionUpdate: 'tool_call', title: expect.stringContaining('Running') as string });
});

test('gives a later call its own card when it reuses the id of a repeated call', T, async ({ openEditor, model, testHome }) => {
  model.lane('compaction').script(say('Summary.'));
  const { session, reopen, finished } = await startAgentTurn({ openEditor, model, testHome }, COMPACTS,
    disconnect(paced(5, bash('echo first', { id: 'reused' }))),
    held('retry', withUsage({ input: 30_000, output: 10 }, bash('echo first', { id: 'reused' }))),
    bash('echo second', { id: 'reused' }),
    say('All done.'));
  await model.hold('retry').reached();

  await reopen('session/resume');
  model.hold('retry').release();
  await finished();

  expect([...lastStatuses(session.updates())]).toEqual([['0:prepare', 'completed'], ['1:reused', 'completed'], ['1:reused__2', 'completed']]);
});

test('creates the card of a repeated call again when the editor loads the session meanwhile', T, async ({ openEditor, model, testHome }) => {
  const { session, reopen, finished } = await startAgentTurn({ openEditor, model, testHome }, YOLO,
    disconnect(paced(5, bash('echo first', { id: 'repeated' }))),
    held('retry', bash('echo first', { id: 'repeated' })),
    say('All done.'));
  await model.hold('retry').reached();
  const before = session.updates().length;
  const cards = () => session.updates().slice(before).filter((update) => 'toolCallId' in update && update.toolCallId === '1:repeated');
  const { replayHistory } = AcpSession.prototype;
  const replay = vi.spyOn(AcpSession.prototype, 'replayHistory').mockImplementation(async function (this: AcpSession, cwd) {
    model.hold('retry').release();
    await vi.waitFor(() => { expect(cards()).not.toEqual([]); }, T);
    await replayHistory.call(this, cwd);
  });
  onTestFinished(() => { replay.mockRestore(); });

  await reopen('session/load');
  await finished();

  expect(cards()[0]).toMatchObject({ sessionUpdate: 'tool_call' });
  expect(lastStatuses(cards()).get('1:repeated')).toBe('completed');
});

test('keeps the card of a background command open when a later model request is retried', T, async ({ openEditor, model, testHome }) => {
  const { openSession } = await openEditor(YOLO);
  const session = await openSession();
  const release = join(testHome.workspace, 'release');
  model.script(
    bash({ command: `until [ -e '${release}' ]; do sleep 0.05; done`, run_in_background: true, description: 'Wait' }, { id: 'waiting' }),
    disconnect(paced(5, bash('echo first attempt', { id: 'dropped' }))),
    say('Started.'),
    say('It ended.'),
  );
  await session.prompt('Wait in the background.');
  expect([...lastStatuses(session.updates())]).toEqual([['0:waiting', 'in_progress'], ['0:dropped', 'failed']]);

  await writeFile(release, '');

  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('It ended.'); }, T);
  expect(lastStatuses(session.updates()).get('0:waiting')).toBe('completed');
});

test('ends the card of a call cut off by a full context before the turn goes on', T, async ({ openEditor, model }) => {
  model.lane('compaction').script(say('Summary.'));
  model.script(
    bash('echo one', { id: 'done' }),
    streamError(paced(5, bash('echo two', { id: 'cut' })), { status: 400, message: "This model's maximum context length is 40000 tokens", code: 'context_length_exceeded' }),
    bash('echo three', { id: 'next' }),
    say('All done.'),
  );
  const { openSession } = await openEditor(COMPACTS);
  const session = await openSession();

  expect(await session.prompt('Go.')).toEqual({ stopReason: 'end_turn' });

  expect([...lastStatuses(session.updates())]).toEqual([['0:done', 'completed'], ['0:cut', 'failed'], ['0:next', 'completed']]);
});

test.for(['session/resume', 'session/load'])('leaves no card of a background command open when the command ends after %s', T, async (reopen, { openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor(YOLO);
  const session = await openSession();
  const release = join(testHome.workspace, 'release');
  model.script(
    bash({ command: `until [ -e '${release}' ]; do sleep 0.05; done`, run_in_background: true, description: 'Wait' }),
    say('Started.'),
    say('It ended.'),
  );
  await session.prompt('Wait in the background.');
  const before = reopen === 'session/load' ? session.updates().length : 0;

  await client.send(reopen, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] });
  await writeFile(release, '');

  await vi.waitFor(() => { expect(session.shownTexts().at(-1)).toBe('It ended.'); }, T);
  expect([...lastStatuses(session.updates().slice(before)).values()]).toEqual(['completed']);
});

test('forks the finished conversation while a hook still checks the message just sent', T, async ({ openEditor, model, testHome }) => {
  const [hold, checking] = [join(testHome.workspace, 'hold'), join(testHome.workspace, 'checking')];
  const command = nodeShellCommand(`
    const { existsSync, writeFileSync } = require('node:fs');
    if (existsSync(${JSON.stringify(hold)})) {
      writeFileSync(${JSON.stringify(checking)}, '');
      setInterval(() => { if (!existsSync(${JSON.stringify(hold)})) process.exit(0); }, 20);
    }
  `);
  const { client, openSession } = await openEditor({ config: { hooks: [{ event: 'UserPromptSubmit', command }] } });
  const session = await openSession();
  model.script(say('Blue it is.'), say('Red it is.'));
  await session.prompt('My colour is blue.');
  await writeFile(hold, '');
  const prompt = session.prompt('Make it red.');
  await vi.waitFor(() => access(checking), T);

  const { sessionId } = (await client.send('session/fork', { sessionId: session.id, cwd: testHome.workspace })) as { sessionId: string };
  await rm(hold);
  expect(await prompt).toEqual({ stopReason: 'end_turn' });

  await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
  const forked = client.sessionUpdates()
    .map((message) => message.params as SessionNotification)
    .filter((update) => update.sessionId === sessionId)
    .flatMap(({ update }) => ((update.sessionUpdate === 'user_message_chunk' || update.sessionUpdate === 'agent_message_chunk') && update.content.type === 'text' ? [update.content.text] : []));
  expect(forked).toEqual(['My colour is blue.', 'Blue it is.']);
});

test('does not fork a working session into an empty one when its history file is gone', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Blue it is.'));
  await session.prompt('My colour is blue.');
  model.script(held('answer', say('Red it is.')));
  const prompt = session.prompt('Make it red.');
  await model.hold('answer').reached();
  const fork = () => client.send('session/fork', { sessionId: session.id, cwd: testHome.workspace });
  // The request can reach the model before its records reach the disk, and a write after the deletion would bring the
  // file back. A fork first writes out everything recorded so far.
  await fork();
  const sessions = join(testHome.dataDir, 'sessions');
  const projects = (await readdir(sessions)).filter((name) => !name.startsWith('.'));
  const histories = await Promise.all(projects.map(async (project) => {
    const history = join(sessions, project, session.id, 'agents', 'main', 'wire.jsonl');
    return access(history).then(() => history, () => undefined);
  }));
  await rm(histories.find((history) => history !== undefined)!);

  await expect(fork()).rejects.toThrow('history file is missing or empty');
  model.hold('answer').release();
  expect(await prompt).toEqual({ stopReason: 'end_turn' });
});

test('does not find a session that is being deleted', T, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Hi.'));
  await session.prompt('Hello.');

  const deleted = client.send('session/delete', { sessionId: session.id });

  await expect(session.prompt('Again.')).rejects.toThrow('Unknown sessionId');
  await expect(client.send('session/set_mode', { sessionId: session.id, modeId: 'plan' })).rejects.toThrow('Unknown sessionId');
  await deleted;
});

test('reports the context usage of a forked session', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Hi.'));
  await session.prompt('Hello.');

  const { sessionId } = (await client.send('session/fork', { sessionId: session.id, cwd: testHome.workspace })) as { sessionId: string };

  await vi.waitFor(() => {
    const updates = client.sessionUpdates().map((message) => message.params as SessionNotification);
    expect(updates.filter((update) => update.sessionId === sessionId).map((update) => update.update.sessionUpdate)).toContain('usage_update');
  });
});

test('sends no empty chunks for signed thinking', T, async ({ openEditor, model }) => {
  const { openSession } = await openEditor({ modelOptions: { type: 'anthropic', capabilities: ['thinking'] } });
  const session = await openSession();
  model.script(thinkSigned('Let me see.', 'signature', say('Hi.')));

  await session.prompt('Hello.');

  const texts = session.updates().flatMap((update) =>
    (update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'agent_message_chunk') && update.content.type === 'text' ? [update.content.text] : [],
  );
  expect(texts.join('')).toBe('Let me see.Hi.');
  expect(texts).not.toContain('');
});

test.for([
  ['plan', 'default'],
  ['plan', 'auto'],
  ['plan', 'default', 'plan'],
])('ends in the last mode when the editor switches quickly through %s, %s', T, async (modes, { openEditor }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();

  await Promise.all(modes.map((modeId) => client.send('session/set_mode', { sessionId: session.id, modeId })));

  const shown = session.updates().flatMap((update) => (update.sessionUpdate === 'current_mode_update' ? [update.currentModeId] : []));
  expect(shown.at(-1)).toBe(modes.at(-1));
});

test('cancels a prompt whose cancellation arrives together with it', T, async ({ openEditor }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();

  const prompt = session.prompt('Never mind.');
  client.cancelRequest('session/prompt');

  expect(await prompt).toEqual({ stopReason: 'cancelled' });
});

test('updates the context usage when the user switches the model', T, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(say('Hi.'));
  await session.prompt('Hello.');
  const { configOptions } = (await client.send('session/load', { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] })) as LoadSessionResponse;
  const value = configOptions?.find(({ id }) => id === 'model')?.currentValue;
  const usageUpdates = () => session.updates().filter(({ sessionUpdate }) => sessionUpdate === 'usage_update').length;
  const before = usageUpdates();

  await client.send('session/set_config_option', { sessionId: session.id, configId: 'model', value });

  await vi.waitFor(() => { expect(usageUpdates()).toBeGreaterThan(before); });
});
