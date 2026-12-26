import { held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base } from 'vitest';

import { editorFixtures, type EditorFixtures } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

describe('requests an editor sends without waiting for the answers', { timeout: 30_000 }, () => {
  test('starts a new prompt after the cancel that was sent before it', async ({ openEditor, model }) => {
    model.script(held('answer', say('Too long.')), say('Short.'));
    const { client, openSession } = await openEditor();
    const session = await openSession();
    const long = session.prompt('Explain everything.');
    await model.hold('answer').reached();

    const short = client.inOneWrite(() => {
      session.cancel();
      return session.prompt('Just the summary.');
    });

    expect(await long).toMatchObject({ stopReason: 'cancelled' });
    expect(await short).toMatchObject({ stopReason: 'end_turn' });
    expect(session.shownTexts()).toEqual(['Short.']);
  });

  test('cancels the prompt that was sent just before the cancel', async ({ openEditor }) => {
    const { client, openSession } = await openEditor();
    const session = await openSession();

    const prompt = client.inOneWrite(() => {
      const answer = session.prompt('Never mind.');
      session.cancel();
      return answer;
    });

    expect(await prompt).toMatchObject({ stopReason: 'cancelled' });
    expect(session.shownTexts()).toEqual([]);
  });

  test('cancels the prompt of a session that is closed right after it', async ({ openEditor }) => {
    const { client, openSession } = await openEditor();
    const session = await openSession();

    const [prompt, closed] = client.inOneWrite(() => [
      session.prompt('Never mind.'),
      client.send('session/close', { sessionId: session.id }),
    ]);

    expect(await prompt).toMatchObject({ stopReason: 'cancelled' });
    expect(await closed).toEqual({});
  });

  test.for(['session/load', 'session/resume'])('keeps a closed session open after %s', async (reopen, { openEditor, model, testHome }) => {
    model.script(say('Open again.'));
    const { client, openSession } = await openEditor();
    const session = await openSession();

    const [closed, reopened] = client.inOneWrite(() => [
      client.send('session/close', { sessionId: session.id }),
      client.send(reopen, { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] }),
    ]);

    expect(await closed).toEqual({});
    expect(await reopened).toHaveProperty('configOptions');
    expect(await session.prompt('Are you there?')).toMatchObject({ stopReason: 'end_turn' });
  });

  test.for(['session/load', 'session/resume'])('answers %s before it deletes the session', async (open, { openEditor, testHome }) => {
    const { client, openSession } = await openEditor();
    const session = await openSession();
    const params = { sessionId: session.id, cwd: testHome.workspace, mcpServers: [] };

    const [opened, deleted] = client.inOneWrite(() => [
      client.send(open, params),
      client.send('session/delete', { sessionId: session.id }),
    ]);

    expect(await opened).toHaveProperty('configOptions');
    expect(await deleted).toEqual({});
    await expect(client.send(open, params)).rejects.toThrow('Unknown sessionId');
  });
});
