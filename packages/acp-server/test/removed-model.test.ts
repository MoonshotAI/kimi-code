import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory, startHttpFixture, writeKimiConfig, type HttpEndpoint, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say as answer, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

interface SessionAnswer {
  readonly sessionId: string;
  readonly configOptions: ReadonlyArray<{ readonly id: string; readonly currentValue: string }>;
}

const REMOVED = 'acme/removed';
const REMAINING = 'acme/remaining';
const SWITCHED = `Model "${REMOVED}" is no longer available. This session now uses "${REMAINING}".`;

describe('when a provider registry removes a model without naming a replacement', () => {
  let homeDir: string;
  let registry: HttpEndpoint;
  let llm: FakeModel;
  let client: TestClient | undefined;
  let provider: string;
  let offered: string[];

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-removed-model-'));
    provider = 'acme';
    offered = ['removed', 'remaining'];
    llm = createFakeModel({ models: ['removed', 'remaining'] });
    await llm.listen();
    registry = await startHttpFixture((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        [provider]: {
          id: provider,
          name: provider,
          api: llm.baseUrl,
          type: 'openai',
          models: Object.fromEntries(offered.map((id) => [id, { id }])),
        },
      }));
    });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await registry.close();
    await llm.close();
    await removeDirectory(homeDir);
  });

  function model(providerId: string, name: string): NonNullable<KimiConfig['models']>[string] {
    return { provider: providerId, model: name, maxContextSize: 131_072 };
  }

  async function boot(config: Partial<KimiConfig> = {}, clientCapabilities: object = {}): Promise<TestClient> {
    await writeKimiConfig(homeDir, {
      defaultModel: REMOVED,
      providers: { acme: { type: 'openai', baseUrl: llm.baseUrl, extra: { registry: 'reg' } } },
      models: { [REMOVED]: model('acme', 'removed'), [REMAINING]: model('acme', 'remaining') },
      extra: {
        provider_registries: { reg: { url: `${registry.origin}/api.json`, api_key: 'sk-test' } },
        model_catalog: { refresh_on_start: false },
      },
      ...config,
    });
    return connect(clientCapabilities);
  }

  async function connect(clientCapabilities: object = {}): Promise<TestClient> {
    client = await createTestClient({ homeDir, disableAuth: false });
    await client.send('initialize', { protocolVersion: 1, clientCapabilities });
    return client;
  }

  async function removeModel(acp: TestClient): Promise<void> {
    offered = ['remaining'];
    const { failed } = await acp.server.klient.global.kosong.refreshProviders({ scope: 'all' });
    expect(failed).toEqual([]);
  }

  function open(acp: TestClient): Promise<SessionAnswer> {
    return acp.send('session/new', { cwd: homeDir, mcpServers: [] }) as Promise<SessionAnswer>;
  }

  function selected(answer: Pick<SessionAnswer, 'configOptions'>): string {
    return answer.configOptions.find((option) => option.id === 'model')!.currentValue;
  }

  function askedModels(): string[] {
    return llm.requests().map((request) => (JSON.parse(request.rawBody) as { model: string }).model);
  }

  function say(acp: TestClient, sessionId: string): Promise<unknown> {
    return acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  }

  it('opens a session on a remaining model instead of asking the user to sign in', async () => {
    const acp = await boot();
    await removeModel(acp);
    expect(await readFile(join(homeDir, 'config.toml'), 'utf8')).not.toContain('default_model');

    const session = await open(acp);

    expect(selected(session)).toBe(REMAINING);
    llm.script(answer('hello'));
    await expect(say(acp, session.sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('still asks the user to sign in when no remaining model has credentials', async () => {
    const acp = await boot({
      defaultModel: undefined,
      providers: { bare: { type: 'openai', baseUrl: llm.baseUrl } },
      models: { 'bare/one': model('bare', 'one') },
      extra: {},
    });

    await expect(open(acp)).rejects.toThrow('Authentication required');
  });

  it('still asks the user to sign in when the default model has no credentials but another provider does', async () => {
    const acp = await boot({
      defaultModel: 'bare/one',
      providers: {
        bare: { type: 'openai', baseUrl: llm.baseUrl },
        keyed: { type: 'openai', baseUrl: llm.baseUrl, apiKey: 'sk-test' },
      },
      models: { 'bare/one': model('bare', 'one'), 'keyed/two': model('keyed', 'two') },
      extra: {},
    });

    await expect(open(acp)).rejects.toThrow('Authentication required');
  });

  it('moves an open session to a remaining model, says so, and answers the next message', async () => {
    const acp = await boot();
    const session = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    const { params } = await acp.waitForSessionUpdate('config_option_update');
    expect(selected((params as { update: Pick<SessionAnswer, 'configOptions'> }).update)).toBe(REMAINING);
    expect(JSON.stringify(await acp.waitForSessionUpdate('agent_message_chunk'))).toContain(JSON.stringify(SWITCHED).slice(1, -1));
    llm.script(answer('hello'));
    await expect(say(acp, session.sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('reports the switch as a notice to editors that show notices', async () => {
    const acp = await boot({}, { session: { notices: {} } });
    await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    const { params } = await acp.waitForSessionUpdate('notice');
    expect((params as { update: object }).update).toMatchObject({ severity: 'warning', title: 'Model switched', description: SWITCHED });
  });

  it('moves a saved session to a remaining model when it is loaded after the removal', async () => {
    const before = await boot();
    const { sessionId } = await open(before);
    llm.script(answer('hello'));
    await say(before, sessionId);
    await before.close();
    const acp = await connect();
    await removeModel(acp);

    const loaded = (await acp.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    expect(selected(loaded)).toBe(REMAINING);
    llm.script(answer('hello again'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['removed', 'remaining']);
  });

  it('leaves an open session alone when only providers the user did not pick remain', async () => {
    const acp = await boot();
    const session = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    provider = 'other';
    await removeModel(acp);
    await acp.waitForSessionUpdate('config_option_update');

    await expect(say(acp, session.sessionId)).rejects.toThrow(`Model \\"${REMOVED}\\" is not configured`);
    expect(askedModels()).toEqual([]);
    expect(selected(await open(acp))).toBe('other/remaining');
  });
});
