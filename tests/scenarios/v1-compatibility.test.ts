import { ONE_PIXEL_PNG_BASE64, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { KapClient, KapEnvelopeError, WaitTimeoutError, type KapPromptItem, type KapSession } from '@moonshot-ai/testkit/kap';
import { held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';
import { withoutThinkingTime } from './support/turns';
import { v1Fixture, type V1Case } from './support/v1';

const test = base.extend<ScenarioFixtures & { v1: V1Case }>({
  ...scenarioFixtures({ config: { defaultPermissionMode: 'manual' } }),
  v1: v1Fixture,
});

function send(kap: KapClient, id: string, text: string) {
  return kap.rest.post<KapPromptItem>(`/api/v1/sessions/${id}/prompts`, {
    content: [{ type: 'text', text }],
  });
}

test('reading a missing session reports the session error code', async ({ v1 }) => {
  const { kap } = v1;
  await expect(kap.session('sess_does_not_exist_xxxxxxxx')).rejects.toMatchObject({
    name: 'KapEnvelopeError', code: 40401, body: { data: null },
  });
});

test('a client opens the WebSocket without an application handshake', async ({ v1 }) => {
  const { kap } = v1;
  const socket = await kap.connect();
  expect(socket.isClosed).toBe(false);
  await socket.close();
  expect(socket.isClosed).toBe(true);
});

test('subscribing by id returns the requested session snapshot', async ({ v1 }) => {
  const { kap } = v1;
  const session = await kap.createSession();
  const socket = await kap.connect();
  await socket.subscribe(session.id);
  expect(socket.conversation(session.id)).toContainEqual(
    expect.objectContaining({ type: 'turns', turns: [], session_id: session.id }),
  );
});

test('an unmatched wait times out without closing the connection', async ({ v1 }) => {
  const { kap } = v1;
  const socket = await kap.connect();
  await expect(socket.waitFor(frame => frame.type === 'event.does.not.exist', { timeoutMs: 100 }))
    .rejects.toBeInstanceOf(WaitTimeoutError);
  const session = await kap.createSession();
  await socket.subscribe(session.id);
});

test('a session created with metadata.cwd returns its directory on GET', async ({ v1 }) => {
  const { kap, workspace } = v1;
  const session = await kap.createSession({ metadata: { cwd: workspace } });
  expect(session.id).toBeTruthy();
  expect(await kap.session(session.id)).toMatchObject({ id: session.id, cwd: slashPathOf(workspace) });
});

test('a fork preserves the directory and merges parent and child metadata', async ({ v1 }) => {
  const { kap, workspace } = v1;
  const source = await kap.createSession({
    title: 'Source session', metadata: { cwd: workspace, source: true },
  });
  const fork = await kap.fork(source.id, { metadata: { child: true } });
  expect(fork.id).not.toBe(source.id);
  const inherited = {
    id: fork.id, cwd: slashPathOf(workspace), title: 'Fork: Source session',
    metadata: { source: true, child: true },
  };
  expect(fork).toMatchObject(inherited);
  expect(await kap.session(fork.id)).toMatchObject(inherited);
});

test('compact rejects empty history and publishes a summary after an exchange', async ({ v1 }) => {
  const { kap, model } = v1;
  const empty = await kap.createSession();
  await expect(kap.compact(empty.id, '  focus on decisions  ')).rejects.toMatchObject({
    code: 40910, body: { data: null },
  });
  const { id } = await kap.createSession();
  const socket = await kap.connect();
  await socket.subscribe(id);
  model?.script(say('OK'));
  model?.lane('compaction').script(say('The code word is BLUE.'));
  await send(kap, id, 'Remember BLUE. Reply OK.');
  expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
  expect(await kap.turns(id)).toHaveLength(1);
  const after = socket.mark();
  await kap.compact(id, 'Preserve the code word.');
  await socket.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === id &&
    (frame['turn'] as { kind?: string })?.kind === 'system', { after, timeoutMs: v1.turnTimeoutMs });
  await kap.waitIdle(id);
  expect((await kap.turns(id)).flatMap(turn => turn.items)).toContainEqual(
    expect.objectContaining({ type: 'system', kind: 'compaction', summary: expect.stringMatching(model ? /BLUE/ : /\S/) }),
  );
});

test('undo removes only the second prompt and returns its turn id', async ({ v1 }) => {
  const { kap, model } = v1;
  const { id } = await kap.createSession();
  const socket = await kap.connect();
  await socket.subscribe(id);
  model?.script(say('First reply.'), say('Second reply.'));
  for (const prompt of ['KEEP', 'UNDO-ME']) {
    await send(kap, id, prompt);
    expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
  }
  const before = await kap.turns(id);
  expect(before).toHaveLength(2);
  expect(before[1]?.items).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'UNDO-ME' }));
  const removed = before[1]!.turn_id;
  expect((await kap.undo(id, removed)).removed_turn_ids).toEqual([removed]);
  const after = await kap.turns(id);
  expect(withoutThinkingTime(after)).toEqual(withoutThinkingTime([before[0]!]));
  expect(after[0]?.items).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'KEEP' }));
});

test('image prompts reject missing and text files and allow aborting a PNG prompt', async ({ v1 }) => {
  const { kap, model } = v1;
  const { id } = await kap.createSession();
  const files: string[] = [];
  const upload = async (name: string, data: Uint8Array, type: string) => {
    const file = await kap.uploadFile(name, data, type);
    files.push(file.id);
    expect(file).toMatchObject({ size: data.byteLength, media_type: type });
    return file.id;
  };
  const path = `/api/v1/sessions/${id}/prompts`;
  const image = (file: string) => kap.rest.post<KapPromptItem>(path, {
    content: [{ type: 'text', text: 'Describe this.' }, { type: 'image', source: { kind: 'file', file_id: file } }],
  });
  try {
    await expect(image('file_missing_e2e')).rejects.toMatchObject({ code: 40407 });
    const text = await upload('note.txt', Buffer.from('not an image'), 'text/plain');
    await expect(image(text)).rejects.toMatchObject({ code: 40001 });
    expect(await kap.turns(id)).toEqual([]);
    const png = await upload('tiny.png', Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'), 'image/png');
    model?.script(held('reading', say('Unused.')));
    const receipt = await image(png);
    expect(receipt.prompt_id).toBeTruthy();
    await model?.hold('reading').reached();
    try {
      const outcome = await kap.rest.post(`${path}/${receipt.prompt_id}:abort`).catch((error: unknown) => {
        if (!model && error instanceof KapEnvelopeError && error.code === 40402) return { alreadyFinished: true };
        throw error;
      });
      expect([{ aborted: true }, { alreadyFinished: true }]).toContainEqual(outcome);
      await model?.waitForRequest(request => request.lane === 'main' && request.state === 'aborted');
      expect((await kap.waitIdle(id)).activity).toBe('idle');
    } finally {
      model?.hold('reading').release();
    }
  } finally {
    await Promise.all(files.map(file => kap.deleteFile(file)));
  }
});

test('a fresh client can list the original session and read its exact turns', async ({ v1 }) => {
  const { kap, model } = v1;
  const { id } = await kap.createSession();
  const socket = await kap.connect();
  await socket.subscribe(id);
  model?.script(say('A specific answer.'));
  await send(kap, id, 'Read back the greeting.');
  expect((await kap.waitIdle(id)).last_turn_outcome).toBe('completed');
  await socket.close();
  const fresh = new KapClient({ origin: () => kap.origin, token: () => kap.token });
  fresh.trace = kap.trace;
  const sessions = await fresh.rest.get<{ items: KapSession[] }>('/api/v1/sessions', { page_size: 20 });
  expect(sessions.items.map(s => s.id)).toContain(id);
  const turns = await fresh.turns(id);
  expect(turns).toHaveLength(1);
  expect(turns[0]?.items).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'Read back the greeting.' }));
  expect(turns[0]?.items).toContainEqual(expect.objectContaining({ type: 'assistant_message', text: expect.stringMatching(model ? /^A specific answer\.$/ : /\S/) }));
});

test('a prompt changes session activity from idle to turn and back to idle', async ({ v1 }) => {
  const { kap, model } = v1;
  const session = await kap.createSession();
  expect(session.activity).toBe('idle');
  const socket = await kap.connect();
  await socket.subscribe(session.id);
  model?.script(held('busy', say('OK')));
  const mark = socket.mark();
  await send(kap, session.id, 'Reply OK.');
  await model?.hold('busy').reached();
  try {
    const { activity, last_turn_outcome } = await kap.session(session.id);
    const running = { activity: 'turn', last_turn_outcome: undefined };
    const completed = { activity: 'idle', last_turn_outcome: 'completed' };
    expect(model ? [running] : [running, completed]).toContainEqual({ activity, last_turn_outcome });
  } finally {
    model?.hold('busy').release();
  }
  const ended = await socket.waitFor(
    frame => frame.type === 'turn.ended' && frame['session_id'] === session.id && frame['agent_id'] === 'main',
    { after: mark, timeoutMs: v1.turnTimeoutMs },
  );
  const started = socket.frames.slice(mark, socket.frames.indexOf(ended)).find(frame =>
    frame.type === 'turn.started' && frame['session_id'] === session.id && frame['agent_id'] === 'main',
  );
  const turn = ended['turn'] as { turn_id: string };
  expect(turn).toMatchObject({ turn_id: expect.stringMatching(/\S/), kind: 'agent', status: 'ended', outcome: 'completed' });
  expect(started?.['turn']).toMatchObject({ turn_id: turn.turn_id, kind: 'agent', status: 'running' });
  expect((await kap.waitIdle(session.id)).activity).toBe('idle');
  expect((await kap.session(session.id)).activity).toBe('idle');
});
