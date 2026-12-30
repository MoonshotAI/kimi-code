import { until, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { fakeModelConfig, held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { openInProcessEntry, waitIdle, type InProcessEntry, type KapEntry } from './support/entries';

const SESSION_OCCUPIED = 40931;

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test('lets an embedded host and a server process take turns on one session, freeing it when either one closes or is killed', { timeout: 120_000 }, async ({ testHome, model }) => {
  await model.listen();
  await writeKimiConfig(testHome.dataDir, { ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } });
  model.script(
    say('Embedded first answer.'),
    held('embedded-second', say('Embedded second answer.')),
    say('Server first answer.'),
    held('server-second', say('Server second answer.')),
    say('Embedded answer after the crash.'),
  );
  const firstText = 'The embedded host writes its first turn.';
  const secondText = 'The embedded host writes its second turn.';
  const serverText = 'The server continues the shared session.';
  const lostText = 'The server is killed during this turn.';
  const recoveredText = 'The embedded host continues after the crash.';
  const opened: InProcessEntry[] = [];
  const servers: KapProcess[] = [];
  try {
    const embedded = await openInProcessEntry(testHome, model);
    opened.push(embedded);
    const session = await embedded.createSession({ cwd: testHome.workspace });
    await embedded.submit(session.id, 'embedded-1', firstText);
    await waitIdle(embedded, session.id);
    await embedded.submit(session.id, 'embedded-2', secondText);
    await model.hold('embedded-second').reached();

    const server = await KapProcess.start({ home: testHome, env: { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined } });
    servers.push(server);
    expect(server.pid).not.toBe(process.pid);
    expect((await server.turns(session.id))[0]).toMatchObject({
      outcome: 'completed',
      items: [{ type: 'user_message', text: firstText }, { type: 'assistant_message', text: 'Embedded first answer.' }],
    });
    await expect(server.prompt(session.id, serverText)).rejects.toMatchObject({ name: 'KapEnvelopeError', code: SESSION_OCCUPIED });
    expect((await server.session(session.id))['session_access']).toMatchObject({ writable: false, holder: { pid: process.pid } });
    expect(model.requests('main')).toHaveLength(2);

    await embedded.close();
    model.hold('embedded-second').release();
    const promptByServer = await server.prompt(session.id, serverText);
    expect((await server.waitIdle(session.id)).last_turn_outcome).toBe('completed');
    const serverRequest = model.request(2);
    for (const text of [firstText, secondText, serverText]) expect(serverRequest.texts('user').join('\n').split(text)).toHaveLength(2);

    await server.prompt(session.id, lostText);
    await model.hold('server-second').reached();
    const again = await openInProcessEntry(testHome, model);
    opened.push(again);
    const refused = await again.submit(session.id, 'embedded-3', recoveredText).catch((error: unknown) => again.failure(error));
    expect(refused).toMatchObject({ code: SESSION_OCCUPIED });
    await server.crash();
    model.hold('server-second').release();

    await submitWhenUnoccupied(again, session.id, 'embedded-3', recoveredText);
    expect((await waitIdle(again, session.id)).last_turn_outcome).toBe('completed');
    const recovered = model.request(4);
    for (const text of [firstText, secondText, serverText, lostText, recoveredText]) expect(recovered.texts('user').join('\n').split(text)).toHaveLength(2);
    const turns = (await again.watch(session.id)).turns();
    expect(turns).toMatchObject([
      { outcome: 'completed', items: [{ text: firstText }, { text: 'Embedded first answer.' }] },
      { outcome: 'interrupted', end_reason: 'user_cancelled', items: [{ text: secondText }] },
      { outcome: 'completed', items: [{ text: serverText, prompt_ids: [promptByServer.prompt_id] }, { text: 'Server first answer.' }] },
      { outcome: 'interrupted', end_reason: 'aborted', items: [{ text: lostText }] },
      { outcome: 'completed', items: [{ text: recoveredText }, { text: 'Embedded answer after the crash.' }] },
    ]);
    expect(model.requests('main')).toHaveLength(5);
  } finally {
    model.hold('embedded-second').release();
    model.hold('server-second').release();
    await Promise.all(opened.map((entry) => entry.close()));
    await Promise.all(servers.map((server) => server.close()));
  }
});

async function submitWhenUnoccupied(entry: KapEntry, sessionId: string, promptId: string, text: string): Promise<void> {
  const result = await until('the session is free again and this prompt is accepted', async () => {
    try {
      await entry.submit(sessionId, promptId, text);
      return { accepted: true };
    } catch (error) {
      if (entry.failure(error)?.code === SESSION_OCCUPIED) return false;
      return { error };
    }
  });
  if ('error' in result) throw result.error;
}
