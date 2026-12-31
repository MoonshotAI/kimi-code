import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapFrame } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<ScenarioFixtures>(scenarioFixtures());
const processTest = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('lets a second client approve a tool once and shows both clients the resolution', { timeout: 30_000 }, async ({ kap, model }) => {
  model.script(bash("printf 'approved\\n' >> approval-runs.txt; cat approval-runs.txt"), say('Approved and finished.'));
  const session = await kap.createSession();
  const clientA = await kap.connect();
  const clientB = await kap.connect();
  await Promise.all([clientA.subscribe(session.id), clientB.subscribe(session.id)]);

  const promptByA = await kap.prompt(session.id, 'Please run the approved command.', { permissionMode: 'manual' });
  const interaction = await kap.waitForInteraction(session.id);
  expect(interaction).toMatchObject({ kind: 'approval', tool_call_id: model.callId(0, 0), request: { tool_name: 'Bash' } });
  for (const client of [clientA, clientB]) {
    expect(await client.waitFor(frame => frame.type === 'interaction' && frame['session_id'] === session.id && frame['interaction_id'] === interaction.interaction_id && frame['status'] === 'pending')).toMatchObject({ kind: 'approval', tool_call_id: model.callId(0, 0) });
    await client.waitFor(frame => {
      const visibleSession = frame['session'] as { id?: string; pending_interaction?: string } | undefined;
      return frame.type === 'session' && visibleSession?.id === session.id && visibleSession.pending_interaction === 'approval';
    });
  }

  const answerByB = await kap.answer(session.id, interaction.interaction_id, { kind: 'approval', decision: 'approved' });
  expect(answerByB).toEqual({ outcome: 'approved', ended_at: expect.any(String) });
  expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
  for (const client of [clientA, clientB]) {
    expect(await client.waitFor(frame => frame.type === 'interaction' && frame['session_id'] === session.id && frame['interaction_id'] === interaction.interaction_id && frame['status'] === 'ended')).toMatchObject({ outcome: 'approved', response: { decision: 'approved' } });
    await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === session.id);
  }
  const turns = await kap.turns(session.id);
  expect(turns).toMatchObject([{ outcome: 'completed' }]);
  expect(turns[0]?.items[0]).toMatchObject({ type: 'user_message', prompt_ids: [promptByA.prompt_id] });
  expect(turns.flatMap(turn => turn.items).filter(item => item.type === 'tool_call')).toEqual([
    expect.objectContaining({ item_id: model.callId(0, 0), outcome: 'completed', output: 'approved\n' }),
  ]);
  expect(model.request(1).view.messages.filter(message => message.role === 'tool')).toEqual([
    expect.objectContaining({ callId: model.callId(0, 0), text: expect.stringMatching(/\napproved\n$/) }),
  ]);
  await expect(kap.answer(session.id, interaction.interaction_id, { kind: 'approval', decision: 'approved' })).rejects.toMatchObject({ name: 'KapEnvelopeError', code: 40902 });
  expect(await readFile(join(kap.home.workspace, 'approval-runs.txt'), 'utf8')).toBe('approved\n');
  expect(model.requests('main')).toHaveLength(2);
  expect(await kap.turns(session.id)).toEqual(turns);
  expect(clientA.turns(session.id)).toEqual(turns);
  expect(clientB.turns(session.id)).toEqual(turns);
});

test('reports the compaction start time to live and newly subscribed clients until compaction finishes', { timeout: 30_000 }, async ({ kap, model }) => {
  model.script(say('Ready to compact.'));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'Hello');
  await kap.waitIdle(session.id);

  const clientA = await kap.connect();
  await clientA.subscribe(session.id);
  const beforeCompact = clientA.mark();
  model.lane('compaction').script(held('compaction-summary', say('Summary: greeted.')));
  await kap.compact(session.id);
  await model.hold('compaction-summary').reached();
  const beforeRelease = clientA.mark();
  try {
    const liveFrame = await clientA.waitFor(
      (frame) => frame.type === 'agent' && frame['session_id'] === session.id && frame['compacting'] === true,
      { after: beforeCompact },
    );
    expect(liveFrame['compacting_started_at']).toEqual(expect.any(String));
    expect(Number.isFinite(Date.parse(liveFrame['compacting_started_at'] as string))).toBe(true);

    const clientB = await kap.connect();
    await clientB.subscribe(session.id);
    const snapshotFrame = await clientB.waitFor(
      (frame) => frame.type === 'agent' && frame['session_id'] === session.id && frame['compacting'] === true,
    );
    expect(snapshotFrame['compacting_started_at']).toBe(liveFrame['compacting_started_at']);
  } finally {
    model.hold('compaction-summary').release();
  }

  await kap.waitIdle(session.id);
  const idleFrame = await clientA.waitFor(
    (frame) => frame.type === 'agent' && frame['session_id'] === session.id && frame['compacting'] === false,
    { after: beforeRelease },
  );
  expect(idleFrame['compacting_started_at']).toBeUndefined();
});

test('lets a second client stop a turn and continue with the interrupted prompt once', { timeout: 30_000 }, async ({ kap, model }) => {
  model.script(held('client-a-reply', say('Late answer.')), say('Client B continued.'));
  const session = await kap.createSession();
  const clientA = await kap.connect();
  const clientB = await kap.connect();
  await Promise.all([clientA.subscribe(session.id), clientB.subscribe(session.id)]);
  const textByA = 'Client A starts work that will be interrupted.';
  await kap.prompt(session.id, textByA);
  await model.hold('client-a-reply').reached();
  try {
    const cancelByB = await kap.cancel(session.id);
    expect(cancelByB).toEqual({ cancelled: true });
    expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('interrupted');
    for (const client of [clientA, clientB]) {
      expect(await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === session.id)).toMatchObject({ turn: { outcome: 'interrupted', end_reason: 'user_cancelled' } });
    }
    await model.waitForRequest(request => request.lane === 'main' && request.state === 'aborted');
  } finally {
    model.hold('client-a-reply').release();
  }

  const afterA = clientA.mark();
  const afterB = clientB.mark();
  const promptByB = await kap.prompt(session.id, 'Client B continues the work.');
  expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
  await Promise.all([
    clientA.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === session.id, { after: afterA }),
    clientB.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === session.id, { after: afterB }),
  ]);
  expect(model.request(1).texts('user').join('\n').split(textByA)).toHaveLength(2);
  const turns = await kap.turns(session.id);
  expect(turns).toMatchObject([
    { outcome: 'interrupted', items: [{ type: 'user_message', text: textByA }] },
    { outcome: 'completed', items: [{ type: 'user_message', prompt_ids: [promptByB.prompt_id] }, { type: 'assistant_message', text: 'Client B continued.' }] },
  ]);
  expect(clientA.turns(session.id)).toEqual(turns);
  expect(clientB.turns(session.id)).toEqual(turns);
});

test('keeps simultaneous prompts from two clients exactly once in a shared order', { timeout: 30_000 }, async ({ kap, model }) => {
  model.script(held('simultaneous-first-reply', say('First answer.')), say('Second answer.'));
  const session = await kap.createSession();
  const clientA = await kap.connect();
  const clientB = await kap.connect();
  await Promise.all([clientA.subscribe(session.id), clientB.subscribe(session.id)]);
  const textByA = 'A distinct prompt from client A.';
  const textByB = 'A distinct prompt from client B.';
  const [promptByA, promptByB] = await Promise.all([kap.prompt(session.id, textByA), kap.prompt(session.id, textByB)]);
  expect(promptByA.prompt_id).not.toBe(promptByB.prompt_id);
  await model.hold('simultaneous-first-reply').reached();
  model.hold('simultaneous-first-reply').release();
  expect((await kap.waitIdle(session.id)).last_turn_outcome).toBe('completed');
  const turns = await kap.turns(session.id);
  expect(turns).toMatchObject([{ outcome: 'completed' }, { outcome: 'completed' }]);
  const userItems = turns.flatMap(turn => turn.items).filter(item => item.type === 'user_message');
  expect(userItems).toHaveLength(2);
  expect(userItems.map(item => item['text']).toSorted()).toEqual([textByA, textByB].toSorted());
  for (const [prompt, text] of [[promptByA, textByA], [promptByB, textByB]] as const) {
    expect(userItems.filter(item => (item['prompt_ids'] as string[]).includes(prompt.prompt_id))).toEqual([
      expect.objectContaining({ text, prompt_ids: [prompt.prompt_id] }),
    ]);
  }
  const newUserTexts = model.requests('main').flatMap(request => request.userTextsSinceReply);
  expect(newUserTexts).toEqual(userItems.map(item => item['text']));
  expect(model.requests('main').at(-1)?.texts('user').join('\n').split(textByA)).toHaveLength(2);
  expect(model.requests('main').at(-1)?.texts('user').join('\n').split(textByB)).toHaveLength(2);
  for (const client of [clientA, clientB]) {
    await client.waitFor(frame => frame.type === 'turn.ended' && frame['session_id'] === session.id && (frame['turn'] as { turn_id?: string } | undefined)?.turn_id === turns.at(-1)?.turn_id);
    expect(client.turns(session.id)).toEqual(turns);
  }
});

test('lets a second client delete an active session without the aborted turn recreating it', { timeout: 30_000 }, async ({ kap, model }) => {
  model.script(held('deleted-reply', say('Late deleted answer.')), say('New session works.'));
  const session = await kap.createSession();
  const clientA = await kap.connect();
  const clientB = await kap.connect();
  await Promise.all([clientA.subscribe(session.id), clientB.subscribe(session.id)]);
  const sessionDirectory = join(kap.home.dataDir, 'sessions', session.workspace_id, session.id);
  await kap.prompt(session.id, 'Client A starts work before deletion.');
  await model.hold('deleted-reply').reached();
  expect(existsSync(sessionDirectory)).toBe(true);
  try {
    const deletionByB = await kap.rest.post(`/api/v1/sessions/${session.id}:delete`);
    expect(deletionByB).toEqual({ deleted: true });
    expect(await clientA.waitFor(frame => frame.type === 'session' && frame['change'] === 'deleted' && (frame['session'] as { id?: string } | undefined)?.id === session.id)).toMatchObject({ type: 'session', change: 'deleted', session: { id: session.id } });
    expect(existsSync(sessionDirectory)).toBe(false);
    await model.waitForRequest(request => request.index === 0 && request.state === 'aborted');
  } finally {
    model.hold('deleted-reply').release();
  }
  await expect(kap.session(session.id)).rejects.toMatchObject({ code: 40401 });
  const replacement = await kap.createSession();
  const promptByB = await kap.prompt(replacement.id, 'Client B starts a new session.');
  expect((await kap.waitIdle(replacement.id)).last_turn_outcome).toBe('completed');
  expect(await kap.turns(replacement.id)).toMatchObject([{ items: [
    { type: 'user_message', prompt_ids: [promptByB.prompt_id] }, { type: 'assistant_message', text: 'New session works.' },
  ] }]);
  expect(existsSync(sessionDirectory)).toBe(false);
});

processTest('lets two processes observe lock changes, surface stale conflicts, and take turns writing via takeover', { timeout: 120_000 }, async ({ testHome, model }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...{ ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'yolo' }, promptPrediction: { enabled: false } });
  model.script(say('P1 first answer.'), held('p1-second-reply', say('P1 second answer.')), say('P2 answer.'), say('P1 reloaded answer.'));
  const servers: KapProcess[] = [];
  const accessChanged = (sessionId: string, writable: boolean) => (frame: KapFrame) =>
    frame.type === 'event.session.access_changed' && frame['session_id'] === sessionId && frame['writable'] === writable;
  try {
    const p1 = await KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
    servers.push(p1);
    const session = await p1.createSession();
    const p1Socket = await p1.connect();
    await p1Socket.subscribe(session.id);
    const firstText = 'P1 writes its first turn.';
    const secondText = 'P1 writes its second turn.';
    const p2Text = 'P2 continues the shared session.';
    const finalText = 'P1 continues after P2.';
    await p1.prompt(session.id, firstText);
    await p1.waitIdle(session.id);

    const p2 = await KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
    servers.push(p2);
    expect(p2.pid).not.toBe(p1.pid);
    const p2Socket = await p2.connect();
    await p2Socket.subscribe(session.id);
    expect((await p2.turns(session.id))[0]).toMatchObject({
      outcome: 'completed', items: [{ type: 'user_message', text: firstText }, { type: 'assistant_message', text: 'P1 first answer.' }],
    });

    const p2Mark = p2Socket.mark();
    await p1.prompt(session.id, secondText);
    await model.hold('p1-second-reply').reached();
    expect(await p2Socket.waitFor(accessChanged(session.id, false), { after: p2Mark })).toMatchObject({ reason: 'acquired', writable: false });
    expect((await p2.session(session.id))['session_access']).toMatchObject({ writable: false });

    await p2Socket.subscribe(session.id);
    await expect(p2.prompt(session.id, p2Text)).rejects.toMatchObject({ name: 'KapEnvelopeError', code: 40931 });
    expect(model.requests('main')).toHaveLength(2);

    model.hold('p1-second-reply').release();
    expect((await p1.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    expect(await p2Socket.waitFor(accessChanged(session.id, true), { after: p2Mark })).toMatchObject({ reason: 'released', writable: true });

    await expect(p2.prompt(session.id, p2Text)).rejects.toMatchObject({ name: 'KapEnvelopeError', code: 40932 });
    expect(model.requests('main')).toHaveLength(2);

    const p1Mark = p1Socket.mark();
    expect(await p2.rest.post(`/api/v1/sessions/${session.id}:takeover`, { mode: 'graceful' })).toEqual({ taken_over: true, status: 'accepted' });
    const promptByP2 = await p2.prompt(session.id, p2Text);
    expect((await p2.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    const p2Request = model.request(2);
    for (const text of [firstText, secondText, p2Text]) expect(p2Request.texts('user').join('\n').split(text)).toHaveLength(2);
    expect(p2Request.view.messages.slice(0, model.request(1).view.messages.length)).toEqual(model.request(1).view.messages);
    expect(p2Request.view.messages.slice(model.request(1).view.messages.length).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'assistant', text: 'P1 second answer.' },
      { role: 'user', text: p2Text },
    ]);

    expect(await p1Socket.waitFor(accessChanged(session.id, false), { after: p1Mark })).toMatchObject({ reason: 'acquired', writable: false });
    await expect(p1.prompt(session.id, finalText)).rejects.toMatchObject({ name: 'KapEnvelopeError', code: 40931 });
    expect(await p1Socket.waitFor(accessChanged(session.id, true), { after: p1Mark })).toMatchObject({ reason: 'released', writable: true });
    await expect(p1.prompt(session.id, finalText)).rejects.toMatchObject({ name: 'KapEnvelopeError', code: 40932 });
    expect(model.requests('main')).toHaveLength(3);

    expect(await p1.rest.post(`/api/v1/sessions/${session.id}:takeover`, { mode: 'graceful' })).toEqual({ taken_over: true, status: 'accepted' });
    const promptByP1 = await p1.prompt(session.id, finalText);
    expect((await p1.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    const reloaded = model.request(3);
    for (const text of [firstText, secondText, p2Text, finalText]) expect(reloaded.texts('user').join('\n').split(text)).toHaveLength(2);
    expect(reloaded.view.messages.slice(0, p2Request.view.messages.length)).toEqual(p2Request.view.messages);
    expect(reloaded.view.messages.slice(p2Request.view.messages.length).map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'assistant', text: 'P2 answer.' },
      { role: 'user', text: finalText },
    ]);
    const turns = await p1.turns(session.id);
    expect(turns).toMatchObject([
      { outcome: 'completed', items: [{ text: firstText }, { text: 'P1 first answer.' }] },
      { outcome: 'completed', items: [{ text: secondText }, { text: 'P1 second answer.' }] },
      { outcome: 'completed', items: [{ text: p2Text, prompt_ids: [promptByP2.prompt_id] }, { text: 'P2 answer.' }] },
      { outcome: 'completed', items: [{ text: finalText, prompt_ids: [promptByP1.prompt_id] }, { text: 'P1 reloaded answer.' }] },
    ]);
    expect(model.requests('main')).toHaveLength(4);
    await p2.restart();
    expect(await p2.turns(session.id)).toEqual(turns);
  } finally {
    model.hold('p1-second-reply').release();
    await Promise.all(servers.map(server => server.close()));
  }
});
