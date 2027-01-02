import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { removeDirectory, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS, fakeModelConfig } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';

const UNUSED_MODEL_ENDPOINT = { origin: 'http://localhost', baseUrl: 'http://localhost/v1' };
const ALT_MODEL_ID = 'testkit-alt';

interface ConfigOption {
  readonly id: string;
  readonly currentValue: string;
  readonly options?: ReadonlyArray<{ readonly value: string; readonly name?: string }>;
}

interface ModesState {
  readonly currentModeId: string;
  readonly availableModes: ReadonlyArray<{ readonly id: string }>;
}

interface NewSessionResult {
  readonly sessionId: string;
  readonly configOptions: readonly ConfigOption[];
  readonly modes?: ModesState;
}

describe('acp-server config surface', () => {
  let homeDir: string | undefined;
  let client: TestClient | undefined;

  afterEach(async (context) => {
    if (client !== undefined) {
      await context.expect.soft(client.waitForLoadCommands()).resolves.toBeUndefined();
      await client.close();
      client = undefined;
    }
    if (homeDir !== undefined) {
      await removeDirectory(homeDir);
      homeDir = undefined;
    }
  });

  async function boot(opts?: {
    fakeModel?: boolean;
    thinking?: boolean;
    supportEfforts?: readonly string[];
    defaultEffort?: string;
    defaultPlanMode?: boolean;
    altThinking?: boolean;
    altSupportEfforts?: readonly string[];
    altDefaultEffort?: string;
    thinkingToml?: string;
    providerType?: 'openai' | 'kimi';
  }): Promise<TestClient> {
    homeDir = await mkdtemp(join(tmpdir(), 'acp-config-'));
    if (opts?.fakeModel === true) {
      const main = fakeModelConfig(UNUSED_MODEL_ENDPOINT, {
        type: opts.providerType ?? 'openai',
        capabilities: opts?.thinking === true ? ['thinking'] : undefined,
        supportEfforts: opts?.supportEfforts,
        defaultEffort: opts?.defaultEffort,
      });
      const alt = fakeModelConfig(UNUSED_MODEL_ENDPOINT, {
        type: opts.providerType ?? 'openai',
        alias: ALT_MODEL_ID,
        providerAlias: FAKE_PROVIDER_DEFAULTS.alias,
        modelName: 'testkit-model-alt',
        capabilities: opts?.altThinking === true ? ['thinking'] : undefined,
        supportEfforts: opts?.altSupportEfforts,
        defaultEffort: opts?.altDefaultEffort,
      });
      await writeKimiConfig(homeDir, {
        ...main,
        defaultPlanMode: opts?.defaultPlanMode,
        models: { ...main.models, ...alt.models },
      });
      if (opts?.thinkingToml !== undefined) await appendFile(join(homeDir, 'config.toml'), `\n[thinking]\n${opts.thinkingToml}\n`);
    } else if (opts?.defaultPlanMode === true) {
      await writeFile(join(homeDir, 'config.toml'), 'default_plan_mode = true\n');
    }
    client = await createTestClient({ homeDir });
    await client.send('initialize', {
      protocolVersion: 1,
      clientCapabilities: opts?.defaultPlanMode === true ? { fs: { readTextFile: true } } : {},
    });
    return client;
  }

  async function newSession(): Promise<NewSessionResult> {
    return (await client!.send('session/new', {
      cwd: homeDir,
      mcpServers: [],
    })) as NewSessionResult;
  }

  it(
    'session/new advertises mode + model pickers (no thinking without a model)',
    async () => {
      await boot();
      const { configOptions } = await newSession();
      const ids = configOptions.map((o) => o.id);
      expect(ids).toContain('mode');
      expect(ids).toContain('model');
      expect(ids).not.toContain('thinking');
      const mode = configOptions.find((o) => o.id === 'mode')!;
      expect(mode.currentValue).toBe('default');
    },
    30_000,
  );

  it(
    'session/new advertises the first-class modes state',
    async () => {
      await boot();
      const { modes } = await newSession();
      expect(modes?.currentModeId).toBe('default');
      expect(modes?.availableModes.map((m) => m.id)).toEqual([
        'default',
        'plan',
        'auto',
        'yolo',
      ]);
    },
    30_000,
  );

  it('describes the approval policies in both ACP mode pickers', async () => {
    await boot();
    const { modes, configOptions } = await newSession();
    const auto = 'Run unattended, including sensitive operations, while honoring explicit deny rules.';
    const yolo = 'Approve routine operations automatically. Sensitive actions can still require confirmation.';

    expect(modes?.availableModes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'auto', description: auto }),
      expect.objectContaining({ id: 'yolo', description: yolo }),
    ]));
    expect(configOptions.find((option) => option.id === 'mode')?.options).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: 'auto', description: auto }),
      expect.objectContaining({ value: 'yolo', description: yolo }),
    ]));
  }, 30_000);

  it(
    'session/set_mode pushes current_mode_update alongside config_option_update',
    async () => {
      await boot();
      const { sessionId } = await newSession();
      const modeUpdatePromise = client!.waitForSessionUpdate('current_mode_update');
      const configUpdatePromise = client!.waitForSessionUpdate('config_option_update');
      await client!.send('session/set_mode', { sessionId, modeId: 'yolo' });

      const modeNotification = await modeUpdatePromise;
      const modeUpdate = (modeNotification.params as { update?: { currentModeId?: string } })
        .update;
      expect(modeUpdate?.currentModeId).toBe('yolo');

      const configNotification = await configUpdatePromise;
      const configUpdate = (
        configNotification.params as { update?: { configOptions?: readonly ConfigOption[] } }
      ).update;
      expect(configUpdate?.configOptions?.find((o) => o.id === 'mode')?.currentValue).toBe('yolo');
    },
    30_000,
  );

  it('reports the configured default plan mode on session creation and reload', async () => {
    const c = await boot({ defaultPlanMode: true });
    const { sessionId, modes, configOptions } = await newSession();
    expect(modes?.currentModeId).toBe('plan');
    expect(configOptions.find((option) => option.id === 'mode')?.currentValue).toBe('plan');
    await c.send('session/close', { sessionId });
    const restored = (await c.send('session/load', { sessionId, cwd: homeDir, mcpServers: [] })) as NewSessionResult;
    expect(restored.modes?.currentModeId).toBe('plan');
    expect(restored.configOptions.find((option) => option.id === 'mode')?.currentValue).toBe('plan');
    expect(c.received.filter(({ method }) => method === 'fs/read_text_file')).toEqual([]);
  }, 30_000);

  it('reports a persisted plan mode on session resume', async () => {
    const c = await boot();
    const { sessionId } = await newSession();
    await c.send('session/set_mode', { sessionId, modeId: 'plan' });
    await c.send('session/close', { sessionId });

    const restored = (await c.send('session/resume', { sessionId, cwd: homeDir, mcpServers: [] })) as NewSessionResult;
    expect(restored.modes?.currentModeId).toBe('plan');
    expect(restored.configOptions.find((option) => option.id === 'mode')?.currentValue).toBe('plan');
  }, 30_000);

  it('publishes only the final mode when explicitly switching from plan to YOLO', async () => {
    const c = await boot();
    const { sessionId } = await newSession();
    await c.send('session/set_mode', { sessionId, modeId: 'plan' });
    const start = c.sessionUpdates().length;
    await c.send('session/set_mode', { sessionId, modeId: 'yolo' });
    const updates = c.sessionUpdates().slice(start).map(({ params }) => (
      params as { update: { sessionUpdate: string; currentModeId?: string } }
    ).update);
    expect(updates.filter(({ sessionUpdate }) => sessionUpdate === 'current_mode_update')).toEqual([
      { sessionUpdate: 'current_mode_update', currentModeId: 'yolo' },
    ]);
  }, 30_000);

  it(
    'session/set_mode propagates plan errors without reporting a new mode',
    async () => {
      const session = Object.create(AcpSession.prototype) as AcpSession;
      const updates: unknown[] = [];
      const agent = {
        enterPlan: async () => {
          throw new Error('plan toggle failed');
        },
        setPermission: async () => {},
      };
      Object.assign(session as unknown as Record<string, unknown>, {
        agent,
        conn: { sessionUpdate: async (update: unknown) => updates.push(update) },
        sessionId: 'session-test',
        currentModeId: 'default',
        modeChangesInFlight: 0,
      });

      await expect(session.setMode('plan')).rejects.toThrow('plan toggle failed');
      expect((session as unknown as { currentModeId: string }).currentModeId).toBe('default');
      expect(updates).toEqual([]);
    },
    30_000,
  );

  it(
    'session/set_config_option mode also pushes current_mode_update',
    async () => {
      await boot();
      const { sessionId } = await newSession();
      const modeUpdatePromise = client!.waitForSessionUpdate('current_mode_update');
      await client!.send('session/set_config_option', {
        sessionId,
        configId: 'mode',
        value: 'plan',
      });
      const modeNotification = await modeUpdatePromise;
      const modeUpdate = (modeNotification.params as { update?: { currentModeId?: string } })
        .update;
      expect(modeUpdate?.currentModeId).toBe('plan');
    },
    30_000,
  );

  it(
    'session/set_config_option mode updates the returned snapshot',
    async () => {
      await boot();
      const { sessionId } = await newSession();
      const result = (await client!.send('session/set_config_option', {
        sessionId,
        configId: 'mode',
        value: 'yolo',
      })) as { configOptions: readonly ConfigOption[] };
      const mode = result.configOptions.find((o) => o.id === 'mode')!;
      expect(mode.currentValue).toBe('yolo');
    },
    30_000,
  );

  it(
    'session/set_config_option rejects an unknown modeId',
    async () => {
      await boot();
      const { sessionId } = await newSession();
      await expect(
        client!.send('session/set_config_option', {
          sessionId,
          configId: 'mode',
          value: 'bogus',
        }),
      ).rejects.toThrow();
    },
    30_000,
  );

  it(
    'session/set_config_option rejects an unknown configId',
    async () => {
      await boot();
      const { sessionId } = await newSession();
      await expect(
        client!.send('session/set_config_option', {
          sessionId,
          configId: 'nope',
          value: 'x',
        }),
      ).rejects.toThrow();
    },
    30_000,
  );

  it(
    'session/set_model switches the model and pushes config_option_update',
    async () => {
      await boot({ fakeModel: true });
      const { sessionId } = await newSession();
      const updatePromise = client!.waitForSessionUpdate('config_option_update');
      const result = await client!.send('session/set_model', {
        sessionId,
        modelId: ALT_MODEL_ID,
      });
      expect(result).toEqual({});
      await expect(
        client!.server.klient.session(sessionId).agent('main').getModel(),
      ).resolves.toBe(ALT_MODEL_ID);
      const notification = await updatePromise;
      const update = (
        notification.params as { update?: { configOptions?: readonly ConfigOption[] } }
      ).update;
      const model = update?.configOptions?.find((o) => o.id === 'model');
      expect(model?.currentValue).toBe(ALT_MODEL_ID);
    },
    30_000,
  );

  it(
    'session/set_model rejects malformed params',
    async () => {
      await boot({ fakeModel: true });
      const { sessionId } = await newSession();
      await expect(
        client!.send('session/set_model', { sessionId, modelId: 42 }),
      ).rejects.toThrow();
      await expect(
        client!.send('session/set_model', { sessionId: 'nope', modelId: ALT_MODEL_ID }),
      ).rejects.toThrow();
    },
    30_000,
  );

  it(
    'the merged "<id>,thinking" form sets the bare model and flips thinking on at its default effort',
    async () => {
      await boot({
        fakeModel: true,
        altThinking: true,
        altSupportEfforts: ['low', 'high'],
        altDefaultEffort: 'high',
      });
      const { sessionId } = await newSession();
      const agent = client!.server.klient.session(sessionId).agent('main');

      const result = await client!.send('session/set_model', {
        sessionId,
        modelId: `${ALT_MODEL_ID},thinking`,
      });
      expect(result).toEqual({});
      await expect(agent.getModel()).resolves.toBe(ALT_MODEL_ID);
      await expect(agent.getThinking()).resolves.toBe('high');

      const listed = (await client!.send('session/set_config_option', {
        sessionId,
        configId: 'model',
        value: `${ALT_MODEL_ID},thinking`,
      })) as { configOptions: readonly ConfigOption[] };
      expect(listed.configOptions.find((o) => o.id === 'model')?.currentValue).toBe(
        ALT_MODEL_ID,
      );
      await expect(agent.getModel()).resolves.toBe(ALT_MODEL_ID);
      await expect(agent.getThinking()).resolves.toBe('high');
    },
    30_000,
  );

  it(
    'a bare set_model id does not turn thinking off',
    async () => {
      await boot({ fakeModel: true, thinking: true, altThinking: true });
      const { sessionId } = await newSession();
      const agent = client!.server.klient.session(sessionId).agent('main');
      await expect(agent.getThinking()).resolves.not.toBe('off');

      await client!.send('session/set_model', { sessionId, modelId: ALT_MODEL_ID });
      await expect(agent.getModel()).resolves.toBe(ALT_MODEL_ID);
      await expect(agent.getThinking()).resolves.not.toBe('off');
    },
    30_000,
  );

  it.each([
    { name: 'its default effort', thinking: undefined, expected: 'high' },
    { name: 'the configured effort', thinking: 'effort = "low"', expected: 'low' },
    { name: 'thinking off when the user turned it off for new sessions', thinking: 'enabled = false', expected: 'off' },
  ])('starts a model picked in a session with $name, like a new session on that model', async ({ thinking, expected }) => {
    await boot({ fakeModel: true, altThinking: true, altSupportEfforts: ['low', 'medium', 'high'], altDefaultEffort: 'high', thinkingToml: thinking });
    const { sessionId } = await newSession();

    const { configOptions } = (await client!.send('session/set_config_option', { sessionId, configId: 'model', value: ALT_MODEL_ID })) as NewSessionResult;

    expect(configOptions.find((option) => option.id === 'thinking')?.currentValue).toBe(expected);
    await expect(client!.server.klient.session(sessionId).agent('main').getThinking()).resolves.toBe(expected);
  }, 30_000);

  it.each([
    { name: 'has no thinking', altThinking: false, altSupportEfforts: undefined, expected: 'off', listed: undefined },
    { name: 'does not support that effort', altThinking: true, altSupportEfforts: ['low', 'high'], expected: 'high', listed: 'high' },
  ])('switches from a Kimi model at the configured effort to one that $name', async ({ altThinking, altSupportEfforts, expected, listed }) => {
    await boot({
      fakeModel: true,
      providerType: 'kimi',
      thinking: true,
      supportEfforts: ['low', 'max'],
      defaultEffort: 'max',
      altThinking,
      altSupportEfforts,
      altDefaultEffort: altSupportEfforts?.at(-1),
      thinkingToml: 'effort = "max"',
    });
    const { sessionId } = await newSession();

    const { configOptions } = (await client!.send('session/set_config_option', { sessionId, configId: 'model', value: ALT_MODEL_ID })) as NewSessionResult;

    expect(configOptions.find((option) => option.id === 'model')?.currentValue).toBe(ALT_MODEL_ID);
    expect(configOptions.find((option) => option.id === 'thinking')?.currentValue).toBe(listed);
    await expect(client!.server.klient.session(sessionId).agent('main').getThinking()).resolves.toBe(expected);
  }, 30_000);

  it('gives a model its thinking back after a detour through a model without thinking, and keeps the level when the same model is picked again', async () => {
    await boot({ fakeModel: true, altThinking: true, altSupportEfforts: ['low', 'medium', 'high'], altDefaultEffort: 'high' });
    const { sessionId, configOptions } = await newSession();
    const plain = configOptions.find((option) => option.id === 'model')!.currentValue;
    const set = async (configId: string, value: string): Promise<string | undefined> => {
      const answer = (await client!.send('session/set_config_option', { sessionId, configId, value })) as NewSessionResult;
      return answer.configOptions.find((option) => option.id === 'thinking')?.currentValue;
    };

    expect(await set('model', ALT_MODEL_ID)).toBe('high');
    expect(await set('model', plain)).toBeUndefined();
    expect(await set('model', ALT_MODEL_ID)).toBe('high');
    expect(await set('thinking', 'low')).toBe('low');
    expect(await set('model', ALT_MODEL_ID)).toBe('low');
  }, 30_000);

  it(
    'session/new advertises the thinking toggle for a thinking-capable model',
    async () => {
      await boot({ fakeModel: true, thinking: true });
      const { configOptions } = await newSession();
      const thinking = configOptions.find((o) => o.id === 'thinking');
      expect(thinking?.currentValue).toBe('on');
    },
    30_000,
  );

  it(
    'session/new omits the thinking toggle for a non-thinking model',
    async () => {
      await boot({ fakeModel: true });
      const { configOptions } = await newSession();
      expect(configOptions.map((o) => o.id)).not.toContain('thinking');
    },
    30_000,
  );

  it(
    'session/set_config_option thinking takes effect and pushes config_option_update',
    async () => {
      await boot({ fakeModel: true, thinking: true });
      const { sessionId } = await newSession();
      const updatePromise = client!.waitForSessionUpdate('config_option_update');
      const result = (await client!.send('session/set_config_option', {
        sessionId,
        configId: 'thinking',
        value: 'off',
      })) as { configOptions: readonly ConfigOption[] };
      expect(result.configOptions.find((o) => o.id === 'thinking')?.currentValue).toBe('off');
      await expect(
        client!.server.klient.session(sessionId).agent('main').getThinking(),
      ).resolves.toBe('off');
      const notification = await updatePromise;
      const update = (
        notification.params as { update?: { configOptions?: readonly ConfigOption[] } }
      ).update;
      expect(update?.configOptions?.find((o) => o.id === 'thinking')?.currentValue).toBe('off');
    },
    30_000,
  );

  it(
    'session/set_config_option rejects an unknown thinking value',
    async () => {
      await boot({ fakeModel: true, thinking: true });
      const { sessionId } = await newSession();
      await expect(
        client!.send('session/set_config_option', {
          sessionId,
          configId: 'thinking',
          value: 'bogus',
        }),
      ).rejects.toThrow();
    },
    30_000,
  );

  it(
    'an effort-capable model advertises off + every declared effort',
    async () => {
      await boot({
        fakeModel: true,
        thinking: true,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      });
      const { configOptions } = await newSession();
      const thinking = configOptions.find((o) => o.id === 'thinking');
      expect(thinking?.options?.map((o) => o.value)).toEqual(['off', 'low', 'high']);
      expect(thinking?.currentValue).toBe('high');
    },
    30_000,
  );

  it(
    'setting a declared effort level takes effect and pushes config_option_update',
    async () => {
      await boot({
        fakeModel: true,
        thinking: true,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      });
      const { sessionId } = await newSession();
      const updatePromise = client!.waitForSessionUpdate('config_option_update');
      const result = (await client!.send('session/set_config_option', {
        sessionId,
        configId: 'thinking',
        value: 'low',
      })) as { configOptions: readonly ConfigOption[] };
      expect(result.configOptions.find((o) => o.id === 'thinking')?.currentValue).toBe('low');
      await expect(
        client!.server.klient.session(sessionId).agent('main').getThinking(),
      ).resolves.toBe('low');
      const notification = await updatePromise;
      const update = (
        notification.params as { update?: { configOptions?: readonly ConfigOption[] } }
      ).update;
      expect(update?.configOptions?.find((o) => o.id === 'thinking')?.currentValue).toBe('low');
    },
    30_000,
  );

  it(
    "an effort-capable model maps the legacy 'on' to its default effort",
    async () => {
      await boot({
        fakeModel: true,
        thinking: true,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      });
      const { sessionId } = await newSession();
      const result = (await client!.send('session/set_config_option', {
        sessionId,
        configId: 'thinking',
        value: 'on',
      })) as { configOptions: readonly ConfigOption[] };
      expect(result.configOptions.find((o) => o.id === 'thinking')?.currentValue).toBe('high');
      await expect(
        client!.server.klient.session(sessionId).agent('main').getThinking(),
      ).resolves.toBe('high');
    },
    30_000,
  );

  it(
    'an effort-capable model rejects an undeclared effort with invalid_params',
    async () => {
      await boot({
        fakeModel: true,
        thinking: true,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      });
      const { sessionId } = await newSession();
      await expect(
        client!.send('session/set_config_option', {
          sessionId,
          configId: 'thinking',
          value: 'banana',
        }),
      ).rejects.toThrow(/-32602/);
    },
    30_000,
  );

  it(
    'a Claude model on an Anthropic-typed provider advertises the thinking toggle via engine-derived capabilities',
    async () => {
      homeDir = await mkdtemp(join(tmpdir(), 'acp-config-'));
      await writeFile(
        join(homeDir, 'config.toml'),
        `defaultModel = "claude"

[providers.anthro]
type = "anthropic"
baseUrl = "http://localhost"
apiKey = "test-token"

[models.claude]
provider = "anthro"
name = "claude-sonnet-4-5"
maxContextSize = 200000
`,
        'utf8',
      );
      client = await createTestClient({ homeDir });
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const { configOptions } = await newSession();
      const thinking = configOptions.find((o) => o.id === 'thinking');
      expect(thinking).toBeDefined();
      expect(thinking?.options?.length).toBeGreaterThan(2);
      expect(thinking?.options?.some((o) => o.value === 'off')).toBe(true);
    },
    30_000,
  );

  it(
    'a $/cancel_request notification is accepted without error',
    async () => {
      await boot();
      await newSession();
      client!.notify('$/cancel_request', { id: 999_999 });
      const list = (await client!.send('session/list', {})) as { sessions: unknown[] };
      expect(list.sessions.length).toBeGreaterThan(0);
    },
    30_000,
  );
});
