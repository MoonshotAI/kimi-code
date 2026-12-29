import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { useFileWatching } from '@moonshot-ai/testkit/vitest/preset';
import { removeDirectory, startHttpFixture, writeKimiConfig, type HttpEndpoint, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, held, say as answer, type FakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestClient, type TestClient } from './_helpers/acpClient';

useFileWatching();

interface SessionAnswer {
  readonly sessionId: string;
  readonly configOptions: ReadonlyArray<{ readonly id: string } & Picker>;
}

interface Picker {
  readonly currentValue: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly name: string }>;
}

const REMOVED = 'acme/removed';
const REMAINING = 'acme/remaining';
const EXTERNAL_CHANGE = { timeout: 4_000 };
const UNAVAILABLE = `Model "${REMOVED}" is no longer available. Choose another model to continue.`;
const REPLACED = 'Model "removed" is no longer offered by its provider. This session now uses "remaining", the replacement the provider chose.';
const NO_DEFAULT = 'No default model is available. Choose a model to continue.';

describe('when a provider registry removes a model', () => {
  let homeDir: string;
  let registry: HttpEndpoint;
  let llm: FakeModel;
  let client: TestClient | undefined;
  let provider: string;
  let offered: string[];
  let replacement: string | undefined;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-removed-model-'));
    provider = 'acme';
    offered = ['removed', 'remaining'];
    replacement = undefined;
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
          models: Object.fromEntries(offered.map((id) => [id, {
            id,
            ...(id === 'removed' && replacement !== undefined ? { upgrade: { model: replacement, migration_markdown: '' } } : {}),
          }])),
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

  function registryProvider(): NonNullable<KimiConfig['providers']> {
    return { acme: { type: 'openai', baseUrl: llm.baseUrl, extra: { registry: 'reg' } } };
  }

  function registryModels(): NonNullable<KimiConfig['models']> {
    return { [REMOVED]: model('acme', 'removed'), [REMAINING]: model('acme', 'remaining') };
  }

  async function boot(config: Partial<KimiConfig> = {}, clientCapabilities: object = {}): Promise<TestClient> {
    await writeConfig(config);
    return connect(clientCapabilities);
  }

  async function writeConfig(config: Partial<KimiConfig>): Promise<void> {
    await writeKimiConfig(homeDir,{ ...{
      defaultModel: REMOVED,
      providers: registryProvider(),
      models: registryModels(),
      extra: {
        provider_registries: { reg: { url: `${registry.origin}/api.json`, api_key: 'sk-test' } },
        model_catalog: { refresh_on_start: false },
      },
      ...config,
    }, promptPrediction: { enabled: false } });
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

  async function nameReplacement(acp: TestClient): Promise<void> {
    replacement = 'remaining';
    await acp.server.klient.global.kosong.refreshProviders({ scope: 'all' });
  }

  function open(acp: TestClient): Promise<SessionAnswer> {
    return acp.send('session/new', { cwd: homeDir, mcpServers: [] }) as Promise<SessionAnswer>;
  }

  function picker({ configOptions }: Pick<SessionAnswer, 'configOptions'>): Picker {
    const { currentValue, options } = configOptions.find((option) => option.id === 'model')!;
    return { currentValue, options };
  }

  async function pushedPicker(acp: TestClient): Promise<Picker> {
    const { params } = await acp.waitForSessionUpdate('config_option_update');
    return picker((params as { update: Pick<SessionAnswer, 'configOptions'> }).update);
  }

  async function warning(acp: TestClient): Promise<string> {
    const { params } = await acp.waitForSessionUpdate('agent_message_chunk');
    return (params as { update: { content: { text: string } } }).update.content.text.trim();
  }

  function warnings(acp: TestClient): number {
    return JSON.stringify(acp.sessionUpdates()).split('to continue.').length - 1;
  }

  async function pick(acp: TestClient, sessionId: string, modelId: string): Promise<Picker> {
    return picker((await acp.send('session/set_config_option', { sessionId, configId: 'model', value: modelId })) as SessionAnswer);
  }

  const removedPicker = {
    currentValue: REMOVED,
    options: [{ value: REMOVED, name: `${REMOVED} (unavailable)` }, { value: REMAINING, name: 'remaining' }],
  };
  const remainingPicker = { currentValue: REMAINING, options: [{ value: REMAINING, name: 'remaining' }] };

  function askedModels(): string[] {
    return llm.requests().map((request) => (JSON.parse(request.rawBody) as { model: string }).model);
  }

  function say(acp: TestClient, sessionId: string): Promise<unknown> {
    return acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] });
  }

  it('opens a session without a model and asks the user to choose one, not to sign in', async () => {
    const acp = await boot();
    await removeModel(acp);
    expect(await readFile(join(homeDir, 'config.toml'), 'utf8')).not.toContain('default_model');

    const session = await open(acp);

    expect(picker(session)).toEqual({
      currentValue: '',
      options: [{ value: '', name: 'Choose a model' }, { value: REMAINING, name: 'remaining' }],
    });
    expect(await warning(acp)).toBe(`Warning: ${NO_DEFAULT}`);
    await expect(say(acp, session.sessionId)).rejects.toThrow(NO_DEFAULT);
    expect(askedModels()).toEqual([]);

    expect(await pick(acp, session.sessionId, REMAINING)).toEqual(remainingPicker);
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

  it('keeps an open session on the removed model, says so, and works once the user picks another', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    expect(await pushedPicker(acp)).toEqual(removedPicker);
    expect(await warning(acp)).toBe(`Warning: ${UNAVAILABLE}`);
    await expect(say(acp, sessionId)).rejects.toThrow(JSON.stringify(UNAVAILABLE).slice(1, -1));
    expect(askedModels()).toEqual([]);
    expect(warnings(acp)).toBe(1);

    expect(await pick(acp, sessionId, REMAINING)).toEqual(remainingPicker);
    llm.script(answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
  });

  it('does not use an available default model for a session that was on another model', async () => {
    const acp = await boot({ defaultModel: REMAINING });
    const { sessionId } = await open(acp);
    await pick(acp, sessionId, REMOVED);

    await removeModel(acp);

    expect(await warning(acp)).toBe(`Warning: ${UNAVAILABLE}`);
    await expect(say(acp, sessionId)).rejects.toThrow('is no longer available');
    expect(askedModels()).toEqual([]);
  });

  it('warns with a notice in editors that show notices', async () => {
    const acp = await boot({}, { session: { notices: {} } });
    await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    const { params } = await acp.waitForSessionUpdate('notice');
    expect((params as { update: object }).update).toMatchObject({ severity: 'warning', title: 'Model unavailable', description: UNAVAILABLE });
  });

  it('says that the model is gone when a saved session is loaded', async () => {
    const before = await boot();
    const { sessionId } = await open(before);
    llm.script(answer('hello'));
    await say(before, sessionId);
    await before.close();
    const acp = await connect();
    await removeModel(acp);

    const loaded = (await acp.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] })) as SessionAnswer;

    expect(picker(loaded)).toEqual(removedPicker);
    await vi.waitFor(() => {
      expect(warnings(acp)).toBe(1);
    }, EXTERNAL_CHANGE);
    await expect(say(acp, sessionId)).rejects.toThrow('is no longer available');
    expect(askedModels()).toEqual(['removed']);
  });

  it('notices a removal made by another program, and the model coming back', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await writeConfig({ defaultModel: undefined, models: { [REMAINING]: model('acme', 'remaining') } });
    expect(await warning(acp)).toBe(`Warning: ${UNAVAILABLE}`);

    const updates = acp.sessionUpdates().length;
    await writeConfig({});
    await vi.waitFor(() => {
      expect(JSON.stringify(acp.sessionUpdates().slice(updates))).toContain('config_option_update');
    }, EXTERNAL_CHANGE);
    expect(warnings(acp)).toBe(1);
    llm.script(answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['removed']);
  });

  it('waits for the running answer to end before it warns as text', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();

    await removeModel(acp);
    await pushedPicker(acp);
    await acp.send('session/list');
    expect(warnings(acp)).toBe(0);

    llm.hold('answer').release();
    await expect(answered).resolves.toMatchObject({ stopReason: 'end_turn' });
    const updates = JSON.stringify(acp.sessionUpdates());
    expect(updates.indexOf('is no longer available')).toBeGreaterThan(updates.indexOf('hello'));
  });

  it('does not warn about a removed model the user has already replaced', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();
    await removeModel(acp);
    await pushedPicker(acp);

    await pick(acp, sessionId, REMAINING);
    llm.hold('answer').release();
    await answered;

    expect(warnings(acp)).toBe(0);
  });

  it('offers models that are added after the removal', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    await writeConfig({ defaultModel: undefined, models: {} });
    expect(await warning(acp)).toBe(
      `Warning: Model "${REMOVED}" is no longer available, and there are no other models. Sign in or add a provider to continue.`,
    );

    await writeConfig({ defaultModel: undefined, models: { [REMAINING]: model('acme', 'remaining') } });

    await vi.waitFor(() => {
      const pushed = acp.sessionUpdates().at(-1)?.params as { update: SessionAnswer };
      expect(picker(pushed.update)).toEqual(removedPicker);
    }, EXTERNAL_CHANGE);
    expect(warnings(acp)).toBe(1);
    await expect(say(acp, sessionId)).rejects.toThrow('Choose another model to continue.');
  });

  it('explains why /compact cannot run', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    llm.script(answer('hello'));
    await say(acp, sessionId);
    await removeModel(acp);
    await acp.waitForSessionUpdate('config_option_update');

    await acp.send('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact' }] });

    expect(JSON.stringify(acp.sessionUpdates())).toContain('Compaction failed: Model');
    expect(JSON.stringify(acp.sessionUpdates())).not.toContain('is not configured');
  });

  it('warns once when a session is loaded again while it is answering', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();
    await removeModel(acp);
    await pushedPicker(acp);

    await acp.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] });
    await answered;
    await vi.waitFor(() => {
      expect(warnings(acp)).toBeGreaterThan(0);
    }, EXTERNAL_CHANGE);
    await acp.send('session/list');

    expect(warnings(acp)).toBe(1);
  });

  it('says which model a session moved to when the provider names a replacement', async () => {
    const acp = await boot();
    await nameReplacement(acp);
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    expect(await pushedPicker(acp)).toEqual(remainingPicker);
    expect(await warning(acp)).toBe(`Warning: ${REPLACED}`);
    llm.script(answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(askedModels()).toEqual(['remaining']);
    expect(JSON.stringify(acp.sessionUpdates()).split('is no longer').length - 1).toBe(1);
  });

  it('moves to the replacement without waiting for the other registries', async () => {
    let ask = (): void => {};
    let release = (): void => {};
    const asked = new Promise<void>((resolve) => { ask = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    let hold = false;
    const slow = await startHttpFixture((_request, response) => {
      if (hold) ask();
      void (hold ? released : Promise.resolve()).then(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ other: { id: 'other', name: 'other', api: llm.baseUrl, type: 'openai', models: { one: { id: 'one' } } } }));
      });
    });
    try {
      const acp = await boot({
        providers: { ...registryProvider(), other: { type: 'openai', baseUrl: llm.baseUrl, extra: { registry: 'slow' } } },
        models: { ...registryModels(), 'other/one': model('other', 'one') },
        extra: {
          provider_registries: {
            reg: { url: `${registry.origin}/api.json`, api_key: 'sk-test' },
            slow: { url: `${slow.origin}/api.json`, api_key: 'sk-test' },
          },
          model_catalog: { refresh_on_start: false },
        },
      });
      await nameReplacement(acp);
      const { sessionId } = await open(acp);
      await acp.waitForSessionUpdate('available_commands_update');

      hold = true;
      const removed = removeModel(acp);
      await asked;
      llm.script(answer('hello'));
      await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
      expect(askedModels()).toEqual(['remaining']);

      const replacements = () => JSON.stringify(acp.sessionUpdates()).split('the replacement the provider chose').length - 1;
      await vi.waitFor(() => {
        expect(replacements()).toBe(1);
      }, EXTERNAL_CHANGE);
      expect(await pushedPicker(acp)).toMatchObject({ currentValue: REMAINING });

      release();
      await removed;
      llm.script(answer('hello again'));
      await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
      expect(replacements()).toBe(1);
      expect(warnings(acp)).toBe(0);
    } finally {
      release();
      await slow.close();
    }
  });

  it('shows the replacement as a notice in editors that show notices', async () => {
    const acp = await boot({}, { session: { notices: {} } });
    await nameReplacement(acp);
    await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');

    await removeModel(acp);

    const { params } = await acp.waitForSessionUpdate('notice');
    expect((params as { update: object }).update).toMatchObject({ severity: 'warning', title: 'Model replaced', description: REPLACED });
  });

  it('waits for the running answer to end before it reports the replacement as text', async () => {
    const acp = await boot();
    await nameReplacement(acp);
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();

    await removeModel(acp);
    await pushedPicker(acp);
    await acp.send('session/list');
    expect(JSON.stringify(acp.sessionUpdates())).not.toContain('is no longer');

    llm.hold('answer').release();
    await expect(answered).resolves.toMatchObject({ stopReason: 'end_turn' });
    const updates = JSON.stringify(acp.sessionUpdates());
    expect(updates.indexOf('is no longer offered')).toBeGreaterThan(updates.indexOf('hello'));
  });

  it('still reports the replacement when the session is loaded again while it is answering', async () => {
    const acp = await boot();
    await nameReplacement(acp);
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    llm.script(held('answer', answer('hello')));
    const answered = say(acp, sessionId);
    await llm.hold('answer').reached();
    await removeModel(acp);
    await pushedPicker(acp);

    await acp.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] });
    await answered;
    await vi.waitFor(() => {
      expect(JSON.stringify(acp.sessionUpdates())).toContain('is no longer offered');
    }, EXTERNAL_CHANGE);
    await acp.send('session/list');

    expect(JSON.stringify(acp.sessionUpdates()).split('is no longer').length - 1).toBe(1);
  });

  it('does not report a replacement to a session that was on another model', async () => {
    const acp = await boot();
    await nameReplacement(acp);
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    await pick(acp, sessionId, REMAINING);

    await removeModel(acp);

    llm.script(answer('hello'));
    await expect(say(acp, sessionId)).resolves.toMatchObject({ stopReason: 'end_turn' });
    expect(JSON.stringify(acp.sessionUpdates())).not.toContain('is no longer');
  });

  it('rejects picking the unavailable model again', async () => {
    const acp = await boot();
    const { sessionId } = await open(acp);
    await acp.waitForSessionUpdate('available_commands_update');
    await removeModel(acp);

    await expect(pick(acp, sessionId, REMOVED)).rejects.toThrow('Unknown modelId');
    await expect(pick(acp, sessionId, '')).rejects.toThrow('Unknown modelId');
  });
});
