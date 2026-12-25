import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deferred, removeDirectory, startHttpFixture, writeKimiConfig, type Deferred, type HttpEndpoint } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';

const CURRENT = { id: 'current', upgrade: { model: 'next', migration_markdown: 'Use next' } };
const NEXT = { id: 'next' };
const ADDED = { id: 'added' };

interface ConfigOption {
  readonly id: string;
  readonly currentValue: string;
  readonly options: ReadonlyArray<{ readonly value: string }>;
}

function modelPicker(configOptions: readonly ConfigOption[]): { current: string; models: string[] } {
  const model = configOptions.find((option) => option.id === 'model')!;
  return { current: model.currentValue, models: model.options.map((option) => option.value) };
}

describe('model list refresh at startup', () => {
  let homeDir: string;
  let registry: HttpEndpoint;
  let client: TestClient | undefined;
  let requested: Deferred<void>;
  let reply: Deferred<{ status: number; models: ReadonlyArray<{ id: string }> }>;
  let requests: number;

  beforeEach(async () => {
    vi.stubEnv('KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START', '');
    homeDir = await mkdtemp(join(tmpdir(), 'acp-model-refresh-'));
    requested = deferred();
    reply = deferred();
    requests = 0;
    registry = await startHttpFixture((_request, response) => {
      requests += 1;
      requested.resolve();
      void reply.promise.then(({ status, models }) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          acme: {
            id: 'acme',
            name: 'Acme',
            api: 'http://127.0.0.1:9/v1',
            type: 'openai',
            models: Object.fromEntries(models.map((model) => [model.id, model])),
          },
        }));
      });
    });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await registry.close();
    await removeDirectory(homeDir);
  });

  async function boot(extra: Record<string, { refresh_on_start: boolean }> = {}): Promise<TestClient> {
    await writeKimiConfig(homeDir, {
      defaultModel: 'acme/current',
      providers: { acme: { type: 'openai', extra: { registry: 'reg' } } },
      models: {
        'acme/current': {
          provider: 'acme',
          model: 'current',
          maxContextSize: 131_072,
          extra: { upgrade: { model: 'acme/next', migration_markdown: 'Use next' } },
        },
        'acme/next': { provider: 'acme', model: 'next', maxContextSize: 131_072 },
      },
      extra: { provider_registries: { reg: { url: `${registry.origin}/api.json`, api_key: 'sk-test' } }, ...extra },
    });
    client = await createTestClient({ homeDir });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
    return client;
  }

  async function newSession(acp: TestClient): Promise<{ sessionId: string; configOptions: readonly ConfigOption[] }> {
    return (await acp.send('session/new', { cwd: homeDir, mcpServers: [] })) as {
      sessionId: string;
      configOptions: readonly ConfigOption[];
    };
  }

  async function pushedPicker(acp: TestClient): Promise<{ sessionId: string; current: string; models: string[] }> {
    const { params } = await acp.waitForSessionUpdate('config_option_update');
    const { sessionId, update } = params as { sessionId: string; update: { configOptions: readonly ConfigOption[] } };
    return { sessionId, ...modelPicker(update.configOptions) };
  }

  it('opens a session without waiting for the provider, then sends it the new model and saves it', async () => {
    const acp = await boot();
    await requested.promise;
    const session = await newSession(acp);
    expect(modelPicker(session.configOptions)).toEqual({ current: 'acme/current', models: ['acme/current', 'acme/next'] });

    reply.resolve({ status: 200, models: [CURRENT, NEXT, ADDED] });

    expect(await pushedPicker(acp)).toEqual({
      sessionId: session.sessionId,
      current: 'acme/current',
      models: ['acme/current', 'acme/next', 'acme/added'],
    });
    expect(await readFile(join(homeDir, 'config.toml'), 'utf8')).toContain('acme/added');
  });

  it('shows the replacement as selected when the provider drops the model a session uses', async () => {
    const acp = await boot();
    const session = await newSession(acp);

    reply.resolve({ status: 200, models: [NEXT] });

    expect(await pushedPicker(acp)).toEqual({ sessionId: session.sessionId, current: 'acme/next', models: ['acme/next'] });
  });

  it('holds the new list back until the client has the session it belongs to', async () => {
    const acp = await boot();
    const changed = new Promise<void>((resolve) => {
      acp.server.klient.events.on('kosong.changed', () => {
        resolve();
      });
    });
    const configOptions = AcpSession.prototype.configOptions;
    vi.spyOn(AcpSession.prototype, 'configOptions').mockImplementationOnce(async function (this: AcpSession) {
      const before = await configOptions.call(this);
      reply.resolve({ status: 200, models: [CURRENT, NEXT, ADDED] });
      await changed;
      await acp.send('session/list');
      return before;
    });

    const session = await newSession(acp);
    expect(modelPicker(session.configOptions).models).not.toContain('acme/added');

    expect((await pushedPicker(acp)).models).toContain('acme/added');
    const answered = acp.received.findIndex((message) => (message.result as { sessionId?: string } | undefined)?.sessionId === session.sessionId);
    const pushed = acp.received.findIndex((message) => JSON.stringify(message.params)?.includes('config_option_update'));
    expect(pushed).toBeGreaterThan(answered);
  });

  it('keeps the saved models when the provider cannot be reached', async () => {
    reply.resolve({ status: 500, models: [] });
    const acp = await boot();
    await requested.promise;

    const session = await newSession(acp);

    expect(modelPicker(session.configOptions)).toEqual({ current: 'acme/current', models: ['acme/current', 'acme/next'] });
  });

  it('closes while the provider has not answered', async () => {
    const acp = await boot();
    await requested.promise;

    await expect(acp.server.close()).resolves.toBeUndefined();
  });

  it('does not contact the provider when refresh on start is turned off', async () => {
    const acp = await boot({ model_catalog: { refresh_on_start: false } });
    await newSession(acp);

    expect(requests).toBe(0);
  });
});
