import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { closeSessionById, ISessionManager } from '@moonshot-ai/agent-core-v2';
import { removeDirectory, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, fakeModelConfig, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

describe('acp-server prompt prediction defaults', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;
  let model: FakeModel | undefined;

  afterEach(async () => {
    if (client !== undefined) {
      const current = client;
      client = undefined;
      await current.close();
    }
    if (model !== undefined) {
      const current = model;
      model = undefined;
      try {
        current.verify();
      } finally {
        await current.close();
      }
    }
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function flushModelRequests(): Promise<void> {
    const response = await fetch(`${model!.baseUrl}/models`);
    expect(response.ok).toBe(true);
  }

  async function boot(config?: Pick<KimiConfig, 'promptPrediction'>): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-prompt-prediction-'));
    model = createFakeModel();
    await model.listen();
    model.route(
      'prediction',
      (req) => (req.body as { response_format?: { json_schema?: { name?: string } } } | undefined)
        ?.response_format?.json_schema?.name === 'next_prompt_prediction',
    );
    await writeKimiConfig(homeDir, { ...fakeModelConfig(model, { type: 'openai' }), ...config });
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  it('sends only the main turn request by default', async () => {
    const c = await boot();
    model!.script(say('Hello! How can I help?'));
    const { sessionId } = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };

    await c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await flushModelRequests();

    await expect(c.server.klient.session(sessionId).predictNextPrompt({ predictionId: 'acp-default' })).resolves.toBeNull();
    expect(model!.requests('prediction')).toHaveLength(0);
    expect(model!.requests()).toHaveLength(1);
  });

  it('predicts once when [prompt_prediction] is explicitly enabled', async () => {
    const c = await boot({ promptPrediction: { enabled: true } });
    model!.script(say('Hello! How can I help?'));
    model!.lane('prediction').script(say(JSON.stringify({ show: 'yes', message: 'run the tests' })));
    model!.expectCacheBreak('prediction adds response_format header', { at: 'header' });
    const { sessionId } = (await c.send('session/new', { cwd: homeDir, mcpServers: [] })) as { sessionId: string };

    await c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await expect(c.server.klient.session(sessionId).predictNextPrompt({ predictionId: 'acp-opt-in' })).resolves.toBe('run the tests');
    await vi.waitFor(() => expect(model!.requests('prediction')).toHaveLength(1));
    expect(model!.requests()).toHaveLength(2);
  });

  it('stays off by default when loading a session created by the CLI', async () => {
    const c = await boot();
    const handle = await c.server.core.accessor.get(ISessionManager).create({
      workDir: homeDir!,
      clientKind: 'cli',
    });
    const sessionId = handle.id;
    await closeSessionById(c.server.core.accessor, sessionId);
    await c.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] });
    model!.script(say('Resumed hello!'));

    await c.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await flushModelRequests();

    await expect(c.server.klient.session(sessionId).predictNextPrompt({ predictionId: 'acp-loaded-cli' })).resolves.toBeNull();
    expect(model!.requests('prediction')).toHaveLength(0);
    expect(model!.requests()).toHaveLength(1);
  });
});
