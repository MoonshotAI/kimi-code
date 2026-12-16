import { DaemonKimiWebApi, type PromptSubmitResult } from '@moonshot-ai/app-core/api';
import { deferred, until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';
import { initClientApi, resetClientApi } from '../src/client/api';
import { connectEventsIfNeeded, startKimiClient, useKimiWebClient } from '../src/client/useKimiWebClient';
import { connectionStore, getEventConn, setEventConn } from '../src/stores/connection';
import { promptStore } from '../src/stores/prompt';
import { sessionsStore } from '../src/stores/sessions';
import { warningsStore } from '../src/stores/warnings';
import { networkError } from './daemonErrors';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('a queue snapshot from a dead connection cannot acknowledge a send when all replies are lost', { timeout: 60_000 }, async ({ model, testHome }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, fakeModelConfig(model, { type: 'openai' }));
  const options = { home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } };
  const server = await KapProcess.start(options);
  const api = new DaemonKimiWebApi({
    origin: server.origin,
    identity: { clientId: 'web_offline', clientName: 'Web', clientVersion: '1', clientUiMode: 'web' },
    credentialStore: { getToken: () => server.token },
  });
  const stop = startKimiClient();
  const release = deferred();
  let accepted: PromptSubmitResult | undefined;
  const send = api.submitPrompt.bind(api);
  const submissions = vi.spyOn(api, 'submitPrompt').mockImplementationOnce(async (sid, request) => {
    accepted = await send(sid, request);
    await release.promise;
    throw networkError();
  });
  try {
    const { id } = await server.createSession();
    model.script(held('busy', say('Unfinished.')));
    await server.prompt(id, 'Keep the turn running.');
    await model.hold('busy').reached();
    initClientApi(api);
    sessionsStore().setSessions([await api.getSession(id)]);
    sessionsStore().setActiveSessionId(id);
    connectEventsIfNeeded();
    getEventConn()!.subscribeConversation(id, 'main');
    await until('WebSocket connection', () => connectionStore().connected);
    const client = useKimiWebClient();
    const pending = client.sendPrompt(client.createPromptEnvelope({ text: 'Keep my queued draft.' }), undefined, { forceQueue: true });
    await until('the queued prompt in the Web client', () => client.queued.value.length === 1);
    const promptId = submissions.mock.calls[0]![1].promptId;
    expect(client.queued.value[0]!.id).toBe(promptId);
    expect(await until('the original receipt before disconnecting', () => accepted)).toMatchObject({ promptId, acceptedAs: 'queue' });
    expect(promptStore().serverHasQueuedPendingSubmissions(id)).toBe(true);
    expect((await server.prompts(id)).queued).toMatchObject([{ prompt_id: promptId }]);
    await server.crash();
    await until('WebSocket disconnection', () => !connectionStore().connected);
    expect(promptStore().serverHasQueuedPendingSubmissions(id)).toBe(false);
    release.resolve();
    const outcome = await pending;
    model.hold('busy').release();
    expect(outcome).toBe('rejected');
    expect(client.queued.value).toEqual([]);
    expect(warningsStore().warnings).toContainEqual(expect.objectContaining({ message: 'warnings.promptOutcomeUnknown' }));
    expect(submissions).toHaveBeenCalledTimes(3);
    expect(submissions.mock.calls[1]).toEqual(submissions.mock.calls[0]);
    expect(submissions.mock.calls[2]).toEqual(submissions.mock.calls[0]);
    const reopened = await KapProcess.start(options);
    try {
      expect(await reopened.prompts(id)).toEqual({ active: null, queued: [] });
      expect(model.requests('main')).toHaveLength(1);
    } finally {
      await reopened.close();
    }
  } finally {
    release.resolve();
    submissions.mockRestore();
    const sid = sessionsStore().activeSessionId;
    if (sid) promptStore().forgetPromptState(sid);
    warningsStore().resetWarnings();
    stop();
    getEventConn()?.close();
    setEventConn(null);
    sessionsStore().setActiveSessionId(undefined);
    sessionsStore().setSessions([]);
    resetClientApi();
    api.dispose();
    await server.close();
  }
});
