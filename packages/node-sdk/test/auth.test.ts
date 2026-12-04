import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IConfigService, IOAuthService } from '@moonshot-ai/agent-core-v2';
import {
  applyManagedKimiCodeLogoutConfig,
  FileTokenStorage,
  KIMI_CODE_PROVIDER_NAME,
  KIMI_CODE_OAUTH_KEY,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
} from '@moonshot-ai/kimi-code-oauth';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KimiAuthFacade, type KimiAuthIdentityChange } from '#/auth';
import { ensureConfigFile } from '#/config/index';
import { SDKRpcClientV2 } from '#/sdk-rpc-client-v2';
import { engineAuthConfigStore } from '#/v2/auth-config-store';
import { TEST_IDENTITY } from './test-identity';

interface ToolkitStub {
  login: (...args: readonly unknown[]) => Promise<unknown>;
  logout: (...args: readonly unknown[]) => Promise<unknown>;
  switchWorkspace: (...args: readonly unknown[]) => Promise<unknown>;
}

describe('KimiAuthFacade identity notifications', () => {
  let homeDir: string;
  let configPath: string;
  let onIdentityChanged: ReturnType<typeof vi.fn<(change: KimiAuthIdentityChange) => void>>;
  let facade: KimiAuthFacade;
  let toolkit: ToolkitStub;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-facade-'));
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    onIdentityChanged = vi.fn<(change: KimiAuthIdentityChange) => void>();
    facade = new KimiAuthFacade({ homeDir, configPath, onIdentityChanged });
    toolkit = Reflect.get(facade, 'toolkit') as ToolkitStub;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('notifies after login provisions the managed config', async () => {
    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      (options as { onTokenGranted?: () => void }).onTokenGranted?.();
      return {
        providerName: KIMI_CODE_PROVIDER_NAME,
        ok: true,
        provision: {
          providerName: KIMI_CODE_PROVIDER_NAME,
          defaultModel: 'model',
          defaultThinking: false,
          models: [],
        },
      };
    });

    await facade.login();

    expect(onIdentityChanged).toHaveBeenNthCalledWith(1, {
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
    expect(onIdentityChanged).toHaveBeenNthCalledWith(2, {
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('clears the previous identity when login provisioning fails after token grant', async () => {
    vi.spyOn(toolkit, 'login').mockImplementation(async (_provider, options) => {
      (options as { onTokenGranted?: () => void }).onTokenGranted?.();
      throw new Error('config is read-only');
    });

    await expect(facade.login()).rejects.toThrow('config is read-only');
    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('keeps the previous identity when login fails before token grant', async () => {
    vi.spyOn(toolkit, 'login').mockRejectedValue(new Error('device authorization expired'));

    await expect(facade.login()).rejects.toThrow('device authorization expired');
    expect(onIdentityChanged).not.toHaveBeenCalled();
  });

  it('notifies after logout removes the managed token', async () => {
    vi.spyOn(toolkit, 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    await facade.logout();

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'logged_out',
    });
  });

  it('logs out with a config.toml hook on an event the engine accepts', async () => {
    const text = '[[hooks]]\nevent = "TurnStarted"\ncommand = "echo hi"\n';
    await writeFile(configPath, text, 'utf8');

    await facade.logout();

    expect(await readFile(configPath, 'utf8')).toBe(text);
  });

  it('notifies after switching the managed workspace', async () => {
    const target = { kind: 'personal' } as const;
    vi.spyOn(toolkit, 'switchWorkspace').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target,
    });

    await facade.switchWorkspace(target);

    expect(onIdentityChanged).toHaveBeenCalledExactlyOnceWith({
      providerName: KIMI_CODE_PROVIDER_NAME,
      kind: 'authenticated',
    });
  });

  it('forwards facade changes into the engine after reloading config', async () => {
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const clientToolkit = Reflect.get(client.auth, 'toolkit') as ToolkitStub;
    vi.spyOn(clientToolkit, 'login').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      provision: {
        providerName: KIMI_CODE_PROVIDER_NAME,
        defaultModel: 'model',
        defaultThinking: false,
        models: [],
      },
    });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await client.auth.login();

      await vi.waitFor(() => expect(changed).toHaveBeenCalledExactlyOnceWith({
        provider: KIMI_CODE_PROVIDER_NAME,
        kind: 'authenticated',
      }));
    } finally {
      await client.close();
    }
  });
});

describe('KimiAuthFacade inside the harness', () => {
  let homeDir: string;
  let configPath: string;

  const managedBaseUrl = 'https://api.example.test/coding/v1';
  const oauthKey = resolveKimiCodeOAuthKey({ baseUrl: managedBaseUrl });
  const managedProvider = [
    `[providers."${KIMI_CODE_PROVIDER_NAME}"]`,
    'type = "kimi"',
    `base_url = "${managedBaseUrl}"`,
    `oauth = { storage = "file", key = "${oauthKey}" }`,
    '',
    '[models."kimi-code/kimi-for-coding"]',
    `provider = "${KIMI_CODE_PROVIDER_NAME}"`,
    'model = "kimi-for-coding"',
    'max_context_size = 262144',
    '',
  ];

  const gateway = [
    '[providers.gateway]',
    'type = "openai"',
    'base_url = "https://gateway.example.test/v1"',
    '',
    '[models.gateway-model]',
    'provider = "gateway"',
    'model = "gateway-model"',
    '',
  ];

  async function seedToken(key: string): Promise<void> {
    await new FileTokenStorage(join(homeDir, 'credentials')).save(
      resolveKimiTokenStorageName({ providerName: KIMI_CODE_PROVIDER_NAME, oauthKey: key }),
      {
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: 0,
        scope: '',
        tokenType: 'Bearer',
        expiresIn: 3600,
      },
    );
  }

  function stubManagedModels(): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) =>
        String(input).endsWith('/models')
          ? new Response(
              JSON.stringify({
                data: [{ id: 'kimi-for-coding', limit: { context: 262144 }, reasoning: { type: 'both' } }],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            )
          : new Response('not found', { status: 404 }),
      ),
    );
  }

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-auth-harness-'));
    configPath = join(homeDir, 'config.toml');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('signs out when config.toml has entries only the engine accepts', async () => {
    await writeFile(
      configPath,
      [
        'default_model = "kimi-code/kimi-for-coding"',
        '',
        ...managedProvider,
        '[providers.gateway]',
        'type = "my-gateway"',
        'base_url = "https://gateway.example.test/v1"',
        '',
        '[models.gateway-model]',
        'provider = "gateway"',
        'model = "gateway-model"',
        '',
      ].join('\n'),
      'utf8',
    );
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await client.auth.logout();

      expect(parseToml(await readFile(configPath, 'utf8'))).toEqual({
        providers: {
          gateway: { type: 'my-gateway', base_url: 'https://gateway.example.test/v1' },
        },
        models: { 'gateway-model': { provider: 'gateway', model: 'gateway-model' } },
      });
      expect(changed).toHaveBeenCalledWith({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    } finally {
      await client.close();
    }
  });

  it('refuses to sign out over a config.toml section the engine rejects', async () => {
    const text = [
      ...managedProvider,
      '[models.broken]',
      'provider = "gateway"',
      'model = "broken"',
      'max_context_size = "large"',
      '',
    ].join('\n');
    await writeFile(configPath, text, 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await expect(client.auth.logout()).rejects.toThrow(
        `Cannot change settings while ${configPath} is invalid`,
      );
      expect(await readFile(configPath, 'utf8')).toBe(text);
    } finally {
      await client.close();
    }
  });

  it('keeps a section another writer changed while signing out', async () => {
    await writeFile(configPath, [...managedProvider, ...gateway].join('\n'), 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const config = () => client.engineAccessor.get(IConfigService);
    const store = engineAuthConfigStore(configPath, config);
    try {
      const shape = await store.read();
      await config().replace('defaultModel', 'gateway-model');
      applyManagedKimiCodeLogoutConfig(shape);
      await store.write(shape);

      expect(parseToml(await readFile(configPath, 'utf8'))).toEqual({
        default_model: 'gateway-model',
        providers: { gateway: { type: 'openai', base_url: 'https://gateway.example.test/v1' } },
        models: { 'gateway-model': { provider: 'gateway', model: 'gateway-model' } },
      });
    } finally {
      await client.close();
    }
  });

  it('refuses to write a config key it does not manage', async () => {
    const text = managedProvider.join('\n');
    await writeFile(configPath, text, 'utf8');
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const store = engineAuthConfigStore(configPath, () => client.engineAccessor.get(IConfigService));
    try {
      const shape = await store.read();
      shape['hooks'] = [];

      await expect(store.write(shape)).rejects.toThrow('hooks');
      expect(await readFile(configPath, 'utf8')).toBe(text);
    } finally {
      await client.close();
    }
  });

  it('keeps the comments of a fresh config.toml when signing in', async () => {
    await ensureConfigFile(configPath);
    const header = await readFile(configPath, 'utf8');
    await seedToken(KIMI_CODE_OAUTH_KEY);
    stubManagedModels();
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    try {
      await client.auth.login();

      const text = await readFile(configPath, 'utf8');
      expect(text.startsWith(header)).toBe(true);
      expect(parseToml(text)).toMatchObject({ default_model: 'kimi-code/kimi-for-coding' });
    } finally {
      await client.close();
    }
  });

  it('signs in again when config.toml has entries only the engine accepts', async () => {
    await writeFile(
      configPath,
      [...managedProvider, ...gateway].join('\n'),
      'utf8',
    );
    await seedToken(oauthKey);
    stubManagedModels();
    const client = new SDKRpcClientV2({ homeDir, identity: TEST_IDENTITY });
    const changed = vi.fn();
    client.engineAccessor.get(IOAuthService).onDidChangeIdentity(changed);
    try {
      await expect(client.auth.login()).resolves.toMatchObject({
        ok: true,
        defaultModel: 'kimi-code/kimi-for-coding',
      });

      const config = parseToml(await readFile(configPath, 'utf8'));
      expect(config).toMatchObject({
        default_model: 'kimi-code/kimi-for-coding',
        providers: {
          [KIMI_CODE_PROVIDER_NAME]: { type: 'kimi', base_url: managedBaseUrl },
          gateway: { type: 'openai', base_url: 'https://gateway.example.test/v1' },
        },
        models: {
          'kimi-code/kimi-for-coding': { provider: KIMI_CODE_PROVIDER_NAME, max_context_size: 262144 },
          'gateway-model': { provider: 'gateway', model: 'gateway-model' },
        },
      });
      expect(config['models']).not.toHaveProperty(['gateway-model', 'max_context_size']);
      await vi.waitFor(() =>
        expect(changed).toHaveBeenCalledWith({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' }),
      );
    } finally {
      await client.close();
    }
  });
});
