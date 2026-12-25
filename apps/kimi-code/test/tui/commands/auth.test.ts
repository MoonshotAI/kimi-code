import { stripVTControlCharacters } from 'node:util';

import { visibleWidth } from '@moonshot-ai/pi-tui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleLoginCommand } from '#/tui/commands/auth';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { setLocale } from '#/tui/i18n';

const ENTER = '\r';
const DOWN = '\u001B[B';
const ESC = '\u001B';
const API_KEY = 'YOUR_API_KEY';

interface Dialog {
  handleInput(data: string): void;
  render(width: number): string[];
}

const models = {
  data: [
    { id: 'kimi-k2', context_length: 131_072, supports_reasoning: false },
    { id: 'kimi-k3', context_length: 262_144, supports_reasoning: true },
    { id: 'embedding-1', context_length: 8_192 },
  ],
};

let fetchModels: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  fetchModels = vi.fn<typeof fetch>(async () => Response.json(models));
  vi.stubGlobal('fetch', fetchModels);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setLocale('en');
});

function setup(options: { config?: Record<string, unknown>; login?: () => Promise<void> } = {}) {
  let config: Record<string, unknown> = { providers: {}, models: {}, ...options.config };
  let dialog: Dialog | undefined;
  const messages: string[] = [];
  const modelsSeenByRefresh: unknown[] = [];
  const host = {
    state: { ui: {}, appState: { model: '', availableModels: {}, availableProviders: {} } },
    harness: {
      getConfig: vi.fn(async () => structuredClone(config)),
      setConfig: vi.fn(async (patch: Record<string, unknown>) => {
        config = { ...config, ...structuredClone(patch) };
      }),
      removeProvider: vi.fn(async (id: string) => {
        delete (config['providers'] as Record<string, unknown>)[id];
      }),
      auth: { status: async () => ({ providers: [] }), login: options.login },
    },
    authFlow: {
      waitForRevocationLogout: async () => {},
      refreshConfigAfterLogin: vi.fn(async () => {
        modelsSeenByRefresh.push(config['defaultModel']);
      }),
    },
    beginAuthBlock: () => () => {},
    mountEditorReplacement: (component: Dialog) => {
      dialog = component;
    },
    restoreEditor: () => {
      dialog = undefined;
    },
    showError: (message: string) => messages.push(`error: ${message}`),
    showStatus: (message: string) => messages.push(message),
    track: vi.fn(),
  };
  const answer = async (text: string, ...keys: string[]) => {
    await vi.waitFor(() => expect(dialog?.render(120).join('\n')).toContain(text));
    for (const key of keys) dialog!.handleInput(key);
  };
  return {
    answer,
    columnOf: (text: string) => {
      const rows = dialog!.render(120).map(stripVTControlCharacters);
      const row = rows.find((line) => line.includes(text))!;
      return visibleWidth(row.slice(0, row.indexOf(text)));
    },
    config: () => config,
    login: () => handleLoginCommand(host as unknown as SlashCommandHost),
    messages,
    modelsSeenByRefresh,
  };
}

describe('/login with an API key', () => {
  it.each([
    { name: 'a first key', before: {}, kept: {} },
    {
      name: 'a new key in place of the old one',
      before: {
        'moonshot-cn': { type: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', apiKey: 'OLD_API_KEY' },
        other: { type: 'openai', apiKey: 'OTHER_API_KEY' },
      },
      kept: { other: { type: 'openai', apiKey: 'OTHER_API_KEY' } },
    },
  ])('saves $name and starts using the picked model', async ({ before, kept }) => {
    const { answer, config, login, messages, modelsSeenByRefresh } = setup({
      config: { providers: before, defaultModel: 'other/model' },
    });

    const done = login();
    await answer('Select a platform', DOWN, DOWN, ENTER);
    await answer('platform.kimi.com', API_KEY, ENTER);
    await answer('kimi-k3', DOWN, ENTER);
    await done;

    const [url, init] = fetchModels.mock.calls[0]!;
    expect(url).toBe('https://api.moonshot.cn/v1/models');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${API_KEY}`);
    expect(config()).toMatchObject({
      defaultModel: 'moonshot-cn/kimi-k3',
      thinking: { enabled: true },
      models: {
        'moonshot-cn/kimi-k2': { provider: 'moonshot-cn', model: 'kimi-k2' },
        'moonshot-cn/kimi-k3': { provider: 'moonshot-cn', model: 'kimi-k3' },
      },
    });
    expect(config()['providers']).toEqual({
      ...kept,
      'moonshot-cn': { type: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', apiKey: API_KEY },
    });
    expect(modelsSeenByRefresh).toEqual(['moonshot-cn/kimi-k3']);
    expect(messages).toEqual([expect.stringContaining('kimi-k3')]);
  });

  it('says the key was refused and keeps the settings as they were', async () => {
    fetchModels.mockResolvedValue(Response.json({ error: { message: 'Invalid Authentication' } }, { status: 401 }));
    const before = { providers: { 'moonshot-cn': { type: 'kimi', apiKey: 'OLD_API_KEY' } }, models: {}, defaultModel: 'moonshot-cn/kimi-k2' };
    const { answer, config, login, messages } = setup({ config: before });

    const done = login();
    await answer('Select a platform', DOWN, DOWN, ENTER);
    await answer('platform.kimi.com', API_KEY, ENTER);
    await done;

    expect(messages).toEqual([
      'error: Failed to verify API key: Invalid Authentication',
      expect.stringContaining('please select "Kimi Code" instead'),
    ]);
    expect(config()).toEqual(before);
  });
});

it('starts the values below the Chinese key dialog title in one column', async () => {
  setLocale('zh');
  const { answer, columnOf, login } = setup();

  const done = login();
  await answer('选择平台', DOWN, DOWN, ENTER);
  await answer('保存到');
  expect(columnOf('~/.kimi-code/config.toml')).toBe(columnOf('https://api.moonshot.cn/v1'));
  await answer('保存到', ESC);
  await done;
});

it('says why signing in to a Kimi account failed', async () => {
  const { answer, login, messages, modelsSeenByRefresh } = setup({
    login: async () => {
      throw new Error('The account service is unavailable.');
    },
  });

  const done = login();
  await answer('Select a platform', ENTER);
  await done;

  expect(messages).toEqual(['error: Login failed: The account service is unavailable.']);
  expect(modelsSeenByRefresh).toEqual([]);
});
