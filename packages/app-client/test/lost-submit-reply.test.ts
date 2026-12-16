import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';

import { DaemonKimiWebApi } from '@moonshot-ai/app-core/api';
import { until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapProcess, type KapPromptItem } from '@moonshot-ai/testkit/kap';
import { bash, fakeModelConfig, held, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { initClientApi, resetClientApi } from '../src/client/api';
import { getEventConn, setEventConn } from '../src/stores/connection';
import { connectEventsIfNeeded, startKimiClient, useKimiWebClient } from '../src/client/useKimiWebClient';
import { sessionsStore } from '../src/stores/sessions';
import { warningsStore } from '../src/stores/warnings';
import { promptStore } from '../src/stores/prompt';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

async function start(testHome: TestHome, model: FakeModel): Promise<KapProcess> {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'yolo' });
  return KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
}

async function throughLostReply(
  server: KapProcess,
  sessionId: string,
  beforeLoss: (receipt: KapPromptItem) => Promise<void>,
  send: () => Promise<string>,
) {
  const submissions: { path: string; body: string }[] = [];
  const receipts: KapPromptItem[] = [];
  const errors: unknown[] = [];
  const forward = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      if (!req.url?.startsWith('/api/v1/')) throw new Error('Unexpected relay request.');
      const body = req.method === 'GET' ? undefined : await buffer(req);
      const submission = req.method === 'PUT' && req.url.startsWith(`/api/v1/sessions/${sessionId}/prompts/`);
      if (submission) submissions.push({ path: req.url, body: body!.toString() });
      const upstream = await fetch(server.origin + req.url, {
        method: req.method,
        headers: { ...req.headers, host: new URL(server.origin).host } as Record<string, string>,
        body,
      });
      const text = await upstream.text();
      if (submission) {
        const result = JSON.parse(text) as { code: number; data: KapPromptItem };
        if (result.code === 0) receipts.push(result.data);
        if (submissions.length === 1) {
          if (!upstream.ok || result.code !== 0) throw new Error(`The original submission failed with ${result.code}.`);
          await beforeLoss(result.data);
          if (res.headersSent || res.destroyed) throw new Error('Client connection changed before the controlled loss.');
          res.destroy();
          return;
        }
      }
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      res.end(text);
    } catch (error) {
      errors.push(error);
      res.destroy();
    }
  };
  const relay = createServer((req, res) => { void forward(req, res); });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const address = relay.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP relay.');
  const apiAt = (origin: string) => new DaemonKimiWebApi({
    origin,
    identity: { clientId: 'web_retry', clientName: 'Web', clientVersion: '1', clientUiMode: 'web' },
    credentialStore: { getToken: () => server.token },
  });
  const events = apiAt(server.origin);
  const api = apiAt(`http://127.0.0.1:${address.port}`);
  try {
    warningsStore().resetWarnings();
    initClientApi(events);
    connectEventsIfNeeded();
    initClientApi(api);
    sessionsStore().setSessions([await api.getSession(sessionId)]);
    sessionsStore().setActiveSessionId(sessionId);
    const outcome = await send();
    if (errors.length) throw errors[0];
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toEqual(submissions[0]);
    return { receipts, outcome, original: submissions[0]! };
  } finally {
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    promptStore().forgetPromptState(sessionId);
    getEventConn()?.close();
    setEventConn(null);
    resetClientApi();
    events.dispose();
    api.dispose();
    relay.closeAllConnections();
    await new Promise<void>(resolve => relay.close(() => resolve()));
  }
}

test('one Web send automatically retries a lost reply after an append but before the answer finishes', { timeout: 90_000 }, async ({ model, testHome }) => {
  const server = await start(testHome, model);
  const stopClient = startKimiClient();
  try {
    const { id, workspace_id } = await server.createSession();
    const wire = join(testHome.dataDir, 'sessions', workspace_id, id, 'agents', 'main', 'wire.jsonl');
    const read = () => readFile(join(testHome.workspace, 'ledger.txt'), 'utf8');
    const prompt = 'Post the pending entry.';
    const client = useKimiWebClient();
    model.script(bash('echo booked >> ledger.txt; cat ledger.txt'), held('written', say('Unsent summary.')), say('One entry.'));
    const { receipts, outcome } = await throughLostReply(server, id, async receipt => {
      expect(receipt).toMatchObject({ accepted_as: 'turn', turn_id: expect.any(String) });
      const afterWrite = await model.hold('written').reached();
      expect(afterWrite.texts('tool')).toEqual([expect.stringMatching(/\nbooked\n$/)]);
      expect(await read()).toBe('booked\n');
      await until('the append result in the session journal', async () => (await readFile(wire, 'utf8')).split('\n').slice(0, -1).some(line => {
        const record = JSON.parse(line) as { event?: { type: string; toolCallId?: string } };
        return record.event?.type === 'tool.result' && record.event.toolCallId === model.callId(0, 0);
      }));
      await server.restart('crash');
      model.hold('written').release();
    }, () => client.sendPrompt(client.createPromptEnvelope({ text: prompt })));
    expect(outcome).toBe('ok');
    expect(receipts).toHaveLength(2);
    expect(receipts[1]).toEqual(receipts[0]);
    const socket = await server.connect();
    await socket.subscribe(id);
    const turns = socket.turns(id);
    expect(turns).toMatchObject([{ turn_id: receipts[0]!.turn_id, outcome: 'interrupted' }]);
    expect(turns[0]!.items.filter(item => item.type === 'user_message')).toMatchObject([{ text: prompt, prompt_ids: [receipts[0]!.prompt_id] }]);
    expect(turns[0]!.items.filter(item => item.type === 'tool_call')).toMatchObject([{ item_id: model.callId(0, 0), outcome: 'completed', output: 'booked\n' }]);
    expect(model.requests('main')).toHaveLength(2);
    await server.prompt(id, 'How many entries?');
    await server.waitIdle(id);
    expect(model.requests('main')).toHaveLength(3);
    expect(model.request(2).texts('tool')).toEqual(model.request(1).texts('tool'));
    expect(model.request(2).texts('assistant').join('')).not.toContain('Unsent summary.');
    expect(await read()).toBe('booked\n');
  } finally {
    stopClient();
    await server.close();
  }
});

test('a queued Web send with an unknown outcome is rejected for draft recovery and never silently resent', { timeout: 90_000 }, async ({ model, testHome }) => {
  const server = await start(testHome, model);
  const stopClient = startKimiClient();
  try {
    const { id, workspace_id } = await server.createSession();
    const wire = join(testHome.dataDir, 'sessions', workspace_id, id, 'agents', 'main', 'wire.jsonl');
    model.script(held('busy', say('Unfinished.')), say('Ready.'));
    await server.prompt(id, 'Hold the current turn.');
    await model.hold('busy').reached();
    await until('the running turn to reach the journal', async () => (await readFile(wire, 'utf8')).includes('Hold the current turn.'));
    const client = useKimiWebClient();
    const envelope = client.createPromptEnvelope({ text: 'Book the second entry.' });
    const { receipts, outcome, original } = await throughLostReply(server, id, async receipt => {
      expect(receipt).toMatchObject({ accepted_as: 'queue', status: 'queued' });
      expect((await server.prompts(id)).queued).toMatchObject([{ prompt_id: receipt.prompt_id }]);
      await expect(server.prompt(id, 'Different body.', { promptId: receipt.prompt_id })).rejects.toMatchObject({ code: 40927 });
      await server.restart('crash');
      model.hold('busy').release();
    }, () => client.sendPrompt(envelope, undefined, { forceQueue: true }));
    expect(receipts).toHaveLength(1);
    expect(outcome).toBe('rejected');
    expect(warningsStore().warnings).toContainEqual(expect.objectContaining({ message: 'warnings.promptOutcomeUnknown' }));
    await expect(server.rest.put(original.path, JSON.parse(original.body))).rejects.toMatchObject({
      code: 50001, body: { details: { reason: 'prompt_outcome_unknown' } },
    });
    expect(await server.prompts(id)).toEqual({ active: null, queued: [] });
    expect(await server.turns(id)).toMatchObject([{ outcome: 'interrupted' }]);
    expect(model.requests('main')).toHaveLength(1);
    await server.prompt(id, 'Continue with a new question.');
    await server.waitIdle(id);
    expect(model.requests('main')).toHaveLength(2);
    expect(model.request(1).texts('user').join(' ')).not.toContain(envelope.text);
  } finally {
    stopClient();
    await server.close();
  }
});
