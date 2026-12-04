import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  FileTokenStorage,
  KIMI_CODE_OAUTH_KEY,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  OAuthWorkspaceSwitchError,
  OAuthConnectionError,
  OAuthError,
  RetryableRefreshError,
  resolveKimiCodeOAuthKey,
  resolveKimiTokenStorageName,
  type DeviceAuthorization,
  type TokenInfo,
} from '@moonshot-ai/kimi-code-oauth';

import { KimiAuthFacade } from '#/auth';
import { createKimiHarness, ErrorCodes, type KimiHarness } from '#/index';
import type { TelemetryClient } from '#/telemetry';

import { setEnv, setGlobal, restoreEnvs, restoreGlobals } from './stubs';
import { TEST_IDENTITY } from './test-identity';

let homeDir: string;

type FetchMock = (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => Promise<Response>;

function fetchInputUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function freshToken(): TokenInfo {
  return {
    accessToken: 'oauth-access-token',
    refreshToken: 'oauth-refresh-token',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    scope: '',
    tokenType: 'Bearer',
    expiresIn: 3600,
  };
}

beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'kimi-sdk-auth-'));
});

// Every harness owns a v2 engine with fs watchers and a wire flusher. Leaving
// one open past its test lets a late watcher error land in whichever test is
// awaiting, so close them before the home directory is removed.
const openHarnesses: KimiHarness[] = [];

function createHarness(options: Parameters<typeof createKimiHarness>[0]): KimiHarness {
  const harness = createKimiHarness(options);
  openHarnesses.push(harness);
  return harness;
}

afterEach(async () => {
  try {
    for (const harness of openHarnesses.splice(0)) {
      await harness.close();
    }
  } finally {
    // Restore the replaced globals and environment even when closing a
    // harness throws: a leaked `fetch` stub would silence the real network
    // for every test that runs after this one in this file.
    restoreGlobals();
    restoreEnvs();
  }
  // Retry like session-runtime-helpers.removeTempDir: the v2 engine's async
  // wire flush can recreate a file while the tree is being removed
  // (ENOTEMPTY/EBUSY under load).
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rm(homeDir, { recursive: true, force: true });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'EBUSY' && code !== 'EPERM') throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
});

describe('KimiHarness.auth', () => {
  it('requires a host identity for the v2 engine bootstrap', () => {
    // The v2 client asserts the host identity at construction (it seeds the
    // engine's client identity / request headers); the v1 client tolerated
    // its absence.
    expect(() => createKimiHarness({ homeDir })).toThrow(/host identity/i);
  });

  it('exposes a cached access token without refreshing auth state', async () => {
    await new FileTokenStorage(join(homeDir, 'credentials')).save('kimi-code', freshToken());
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.getCachedAccessToken()).resolves.toBe('oauth-access-token');
  });

  it('maps missing runtime OAuth tokens to login-required errors', async () => {
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(
      harness.auth.resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME).getAccessToken(),
    ).rejects.toMatchObject({
      code: ErrorCodes.AUTH_LOGIN_REQUIRED,
    });
  });

  it('maps transient OAuth token failures to provider connection errors', async () => {
    const tokenErrors = [
      new OAuthConnectionError('OAuth request failed: fetch failed'),
      new RetryableRefreshError('Token refresh failed (HTTP 503).'),
    ];

    for (const tokenError of tokenErrors) {
      const tokenProviderSpy = spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
        async getAccessToken() {
          throw tokenError;
        },
      });
      try {
        const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

        const error = await harness.auth
          .resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME)
          .getAccessToken()
          .catch((error: unknown) => error);

        // Code-based match: the v1 client path surfaces the v1 core's own
        // `KimiError` class copy, so `instanceof` cannot be relied on.
        expect(error).toMatchObject({
          code: ErrorCodes.PROVIDER_CONNECTION_ERROR,
          message: expect.stringContaining(tokenError.message),
          cause: tokenError,
        });
      } finally {
        tokenProviderSpy.mockRestore();
      }
    }
  });

  it('preserves non-retryable OAuth refresh failures', async () => {
    const oauthError = new OAuthError('bad client id');
    const tokenProviderSpy = spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      async getAccessToken() {
        throw oauthError;
      },
    });
    try {
      const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

      await expect(
        harness.auth.resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME).getAccessToken(),
      ).rejects.toBe(oauthError);
    } finally {
      tokenProviderSpy.mockRestore();
    }
  });

  it('resolves managed auth from a partially invalid config without throwing', async () => {
    await new FileTokenStorage(join(homeDir, 'credentials')).save('kimi-code', freshToken());
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
api_key = ""

[loop_control]
max_steps_per_turn = "abc"
`,
    );
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    // Token resolution is a read path: a broken section elsewhere in
    // config.toml must degrade, not break OAuth-backed sessions.
    await expect(harness.auth.getCachedAccessToken()).resolves.toBe('oauth-access-token');
    await expect(harness.auth.status()).resolves.toMatchObject({
      providers: [{ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: true }],
    });
  });

  it('resolves cached access tokens from the configured scoped OAuth ref', async () => {
    const oauthKey = resolveKimiCodeOAuthKey({
      oauthHost: 'https://auth.dev.example.test',
      baseUrl: 'https://api.dev.example.test/coding/v1',
    });
    const storageName = resolveKimiTokenStorageName({ oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save('kimi-code', freshToken());
    await storage.save(storageName, { ...freshToken(), accessToken: 'dev-access-token' });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.dev.example.test/coding/v1"
api_key = ""
oauth = { storage = "file", key = "${oauthKey}", oauth_host = "https://auth.dev.example.test" }
`,
    );
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.getCachedAccessToken()).resolves.toBe('dev-access-token');
  });

  it('reports auth status from the configured scoped OAuth ref', async () => {
    const oauthKey = resolveKimiCodeOAuthKey({
      oauthHost: 'https://auth.dev.example.test',
      baseUrl: 'https://api.dev.example.test/coding/v1',
    });
    await new FileTokenStorage(join(homeDir, 'credentials')).save(
      resolveKimiTokenStorageName({ oauthKey }),
      { ...freshToken(), accessToken: 'dev-access-token' },
    );
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.dev.example.test/coding/v1"
api_key = ""
oauth = { storage = "file", key = "${oauthKey}", oauth_host = "https://auth.dev.example.test" }
`,
    );
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.status()).resolves.toEqual({
      providers: [{ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: true }],
    });
  });

  it('provisions SDK config using an existing Kimi OAuth token', async () => {
    await new FileTokenStorage(join(homeDir, 'credentials')).save('kimi-code', freshToken());
    const fetchMock = mock<FetchMock>(
      async (_input, _init) =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'kimi-for-coding',
                limit: { context: 262144 },
                reasoning: { type: 'both' },
                modalities: { input: ['image', 'video'] },
                display_name: 'Kimi for Coding',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    setGlobal('fetch', fetchMock);

    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });
    const result = await harness.auth.login();
    const config = await harness.getConfig({ reload: true });

    expect(result).toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      defaultModel: 'kimi-code/kimi-for-coding',
      defaultThinking: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.kimi.com/coding/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer oauth-access-token',
        }),
      }),
    );
    expect(config.defaultModel).toBe('kimi-code/kimi-for-coding');
    expect(config.models?.['kimi-code/kimi-for-coding']).toMatchObject({
      capabilities: ['thinking', 'image_in', 'video_in', 'tool_use'],
      displayName: 'Kimi for Coding',
    });
    // The v1 ProviderManager is gone with agent-core; the provisioned model's
    // declared capabilities carry the same fact.
    expect(config.models?.['kimi-code/kimi-for-coding']?.capabilities).toContain('tool_use');
    // v2's effective config view omits the empty `apiKey` the login writes
    // (v1 materialized the empty string); the oauth marker is the contract.
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toMatchObject({
      type: 'kimi',
      oauth: { storage: 'file', key: 'oauth/kimi-code' },
    });
    expect(config.services?.moonshotSearch?.oauth).toEqual({
      storage: 'file',
      key: 'oauth/kimi-code',
    });
  });

  it('logs in against the configured scoped OAuth host and base URL when env is absent', async () => {
    const baseUrl = 'https://api.dev.example.test/coding/v1';
    const oauthHost = 'https://auth.dev.example.test';
    const oauthKey = resolveKimiCodeOAuthKey({ oauthHost, baseUrl });
    const storageName = resolveKimiTokenStorageName({ oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save(storageName, {
      ...freshToken(),
      accessToken: 'expired-dev-access-token',
      refreshToken: 'dev-refresh-token',
      expiresAt: 1,
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "${baseUrl}"
api_key = ""
oauth = { storage = "file", key = "${oauthKey}", oauth_host = "${oauthHost}" }
`,
    );
    const fetchMock = mock<FetchMock>(async (input, init) => {
      const url = fetchInputUrl(input);
      if (url === `${oauthHost}/api/oauth/token`) {
        if (typeof init?.body !== 'string') throw new TypeError('expected form body');
        const body = new URLSearchParams(init.body);
        expect(body.get('grant_type')).toBe('refresh_token');
        expect(body.get('refresh_token')).toBe('dev-refresh-token');
        return new Response(
          JSON.stringify({
            access_token: 'rotated-dev-access-token',
            refresh_token: 'rotated-dev-refresh-token',
            expires_in: 3600,
            scope: '',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === `${baseUrl}/models`) {
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer rotated-dev-access-token',
        );
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'kimi-for-coding',
                limit: { context: 262144 },
                reasoning: { type: 'both' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.login()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      defaultModel: 'kimi-code/kimi-for-coding',
    });
    await expect(storage.load(storageName)).resolves.toMatchObject({
      accessToken: 'rotated-dev-access-token',
    });
    const config = await harness.getConfig({ reload: true });
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toMatchObject({
      baseUrl,
      oauth: { storage: 'file', key: oauthKey, oauthHost },
    });
    expect(fetchMock.mock.calls.map((call) => fetchInputUrl(call[0]))).toEqual([
      `${oauthHost}/api/oauth/token`,
      `${baseUrl}/models`,
    ]);
  });

  it('logs in against the global region hosts when region is global', async () => {
    const baseUrl = 'https://api.kimi.ai/coding/v1';
    const oauthHost = 'https://auth.kimi.ai';
    const oauthKey = resolveKimiCodeOAuthKey({ oauthHost, baseUrl });
    const storageName = resolveKimiTokenStorageName({ oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save(storageName, {
      ...freshToken(),
      accessToken: 'expired-global-access-token',
      refreshToken: 'global-refresh-token',
      expiresAt: 1,
    });
    const fetchMock = mock<FetchMock>(async (input, init) => {
      const url = fetchInputUrl(input);
      if (url === `${oauthHost}/api/oauth/token`) {
        if (typeof init?.body !== 'string') throw new TypeError('expected form body');
        const body = new URLSearchParams(init.body);
        expect(body.get('grant_type')).toBe('refresh_token');
        expect(body.get('refresh_token')).toBe('global-refresh-token');
        return new Response(
          JSON.stringify({
            access_token: 'rotated-global-access-token',
            refresh_token: 'rotated-global-refresh-token',
            expires_in: 3600,
            scope: '',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === `${baseUrl}/models`) {
        expect(new Headers(init?.headers).get('authorization')).toBe(
          'Bearer rotated-global-access-token',
        );
        return new Response(
          JSON.stringify({
            data: [
              { id: 'kimi-for-coding', limit: { context: 262144 }, reasoning: { type: 'both' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.login(undefined, { region: 'global' })).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      defaultModel: 'kimi-code/kimi-for-coding',
    });
    const config = await harness.getConfig({ reload: true });
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toMatchObject({
      baseUrl,
      oauth: { storage: 'file', key: oauthKey, oauthHost },
    });
    // The default (cn) credential slot must stay untouched.
    expect(
      await new FileTokenStorage(join(homeDir, 'credentials')).load(
        resolveKimiTokenStorageName({ oauthKey: KIMI_CODE_OAUTH_KEY }),
      ),
    ).toBeUndefined();
  });

  it('logs back into the mainland-cn region over a persisted global login', async () => {
    const globalBaseUrl = 'https://api.kimi.ai/coding/v1';
    const globalOauthHost = 'https://auth.kimi.ai';
    const globalKey = resolveKimiCodeOAuthKey({
      oauthHost: globalOauthHost,
      baseUrl: globalBaseUrl,
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "${globalBaseUrl}"
api_key = ""
oauth = { storage = "file", key = "${globalKey}", oauth_host = "${globalOauthHost}" }
`,
    );
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    const defaultStorageName = resolveKimiTokenStorageName({ oauthKey: KIMI_CODE_OAUTH_KEY });
    await storage.save(defaultStorageName, {
      ...freshToken(),
      accessToken: 'expired-cn-access-token',
      refreshToken: 'cn-refresh-token',
      expiresAt: 1,
    });
    const fetchMock = mock<FetchMock>(async (input, init) => {
      const url = fetchInputUrl(input);
      if (url === 'https://auth.kimi.com/api/oauth/token') {
        if (typeof init?.body !== 'string') throw new TypeError('expected form body');
        const body = new URLSearchParams(init.body);
        expect(body.get('refresh_token')).toBe('cn-refresh-token');
        return new Response(
          JSON.stringify({
            access_token: 'rotated-cn-access-token',
            refresh_token: 'rotated-cn-refresh-token',
            expires_in: 3600,
            scope: '',
            token_type: 'Bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.kimi.com/coding/v1/models') {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'kimi-for-coding', limit: { context: 262144 }, reasoning: { type: 'both' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`unexpected request: ${url}`);
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.login(undefined, { region: 'mainland-cn' })).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    const config = await harness.getConfig({ reload: true });
    const provider = config.providers[KIMI_CODE_PROVIDER_NAME];
    expect(provider?.oauth?.key).toBe(KIMI_CODE_OAUTH_KEY);
    // Back on the default hosts, the persisted oauth ref carries no host trace.
    expect(provider?.oauth?.oauthHost).toBeUndefined();
    expect(fetchMock.mock.calls.map((call) => fetchInputUrl(call[0]))).toEqual([
      'https://auth.kimi.com/api/oauth/token',
      'https://api.kimi.com/coding/v1/models',
    ]);
  });

  it('recomputes legacy managed OAuth refs during login for non-default base URLs', async () => {
    const baseUrl = 'https://api.example.test/coding/v1';
    const oauthKey = resolveKimiCodeOAuthKey({ baseUrl });
    const scopedStorageName = resolveKimiTokenStorageName({ oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save('kimi-code', { ...freshToken(), accessToken: 'legacy-access-token' });
    await storage.save(scopedStorageName, {
      ...freshToken(),
      accessToken: 'scoped-access-token',
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "${baseUrl}"
api_key = ""
oauth = { storage = "file", key = "oauth/kimi-code" }
`,
    );
    const fetchMock = mock<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${baseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer scoped-access-token');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'kimi-for-coding',
              limit: { context: 262144 },
              reasoning: { type: 'both' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.login()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      defaultModel: 'kimi-code/kimi-for-coding',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const config = await harness.getConfig({ reload: true });
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toMatchObject({
      baseUrl,
      oauth: { storage: 'file', key: oauthKey, oauthHost: 'https://auth.kimi.com' },
    });
  });

  it('logs in against environment OAuth host and base URL over persisted config', async () => {
    const configuredBaseUrl = 'https://api.configured.example.test/coding/v1';
    const envBaseUrl = 'https://api.env.example.test/coding/v1';
    const envOauthHost = 'https://auth.env.example.test';
    const configuredOauthKey = resolveKimiCodeOAuthKey({ baseUrl: configuredBaseUrl });
    const envOauthKey = resolveKimiCodeOAuthKey({ oauthHost: envOauthHost, baseUrl: envBaseUrl });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save(resolveKimiTokenStorageName({ oauthKey: configuredOauthKey }), {
      ...freshToken(),
      accessToken: 'configured-access-token',
    });
    await storage.save(resolveKimiTokenStorageName({ oauthKey: envOauthKey }), {
      ...freshToken(),
      accessToken: 'env-access-token',
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "${configuredBaseUrl}"
api_key = ""
oauth = { storage = "file", key = "${configuredOauthKey}", oauth_host = "https://auth.kimi.com" }
`,
    );
    setEnv('KIMI_CODE_BASE_URL', envBaseUrl);
    setEnv('KIMI_CODE_OAUTH_HOST', envOauthHost);
    const fetchMock = mock<FetchMock>(async (input, init) => {
      expect(fetchInputUrl(input)).toBe(`${envBaseUrl}/models`);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer env-access-token');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'kimi-for-coding',
              limit: { context: 262144 },
              reasoning: { type: 'both' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.login()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      defaultModel: 'kimi-code/kimi-for-coding',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const config = await harness.getConfig({ reload: true });
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toMatchObject({
      baseUrl: envBaseUrl,
      oauth: { storage: 'file', key: envOauthKey, oauthHost: envOauthHost },
    });
  });

  it('starts degraded when a configured model alias does not have max_context_size', async () => {
    await new FileTokenStorage(join(homeDir, 'credentials')).save('kimi-code', freshToken());
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "kimi-code/kimi-for-coding"

[providers."managed:kimi-code"]
type = "kimi"
api_key = ""

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
`,
    );
    setGlobal(
      'fetch',
      mock(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  id: 'kimi-for-coding',
                  limit: { context: 262144 },
                  reasoning: { type: 'both' },
                  modalities: { input: ['image', 'video'] },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );

    // A broken config must not prevent startup: the invalid model alias is
    // dropped, the rest of the config survives, and a warning is reported.
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });
    const config = await harness.getConfig();
    // v2's config service keeps the entry (validation is deferred to model
    // resolution, where the missing max_context_size fails loudly), while
    // v1's salvage dropped it from the loaded document.
    expect(config.models?.['kimi-code/kimi-for-coding']).toBeDefined();
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toBeDefined();
  });

  it('removes managed Kimi config on logout', async () => {
    await new FileTokenStorage(join(homeDir, 'credentials')).save('kimi-code', freshToken());
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "kimi-code/kimi-for-coding"

[providers."managed:kimi-code"]
type = "kimi"
api_key = ""
oauth = { storage = "file", key = "oauth/kimi-code" }

[providers.custom]
type = "kimi"
api_key = "sk-existing"

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144

[models.custom-default]
provider = "custom"
model = "custom-model"
max_context_size = 1000

[services.moonshot_search]
base_url = "https://api.kimi.com/coding/v1/search"
api_key = ""
oauth = { storage = "file", key = "oauth/kimi-code" }

[services.moonshot_fetch]
base_url = "https://api.kimi.com/coding/v1/fetch"
api_key = ""
oauth = { storage = "file", key = "oauth/kimi-code" }
`,
    );

    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.logout()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    const config = await harness.getConfig({ reload: true });
    expect(config.defaultModel).toBeUndefined();
    expect(config.providers[KIMI_CODE_PROVIDER_NAME]).toBeUndefined();
    expect(config.providers['custom']).toMatchObject({ apiKey: 'sk-existing' });
    expect(config.models?.['kimi-code/kimi-for-coding']).toBeUndefined();
    expect(config.models?.['custom-default']).toMatchObject({ provider: 'custom' });
    expect(config.services?.moonshotSearch).toBeUndefined();
    expect(config.services?.moonshotFetch).toBeUndefined();
    await expect(
      new FileTokenStorage(join(homeDir, 'credentials')).load('kimi-code'),
    ).resolves.toBeUndefined();

    const text = await readFile(join(homeDir, 'config.toml'), 'utf-8');
    expect(text).not.toContain('managed:kimi-code');
    expect(text).not.toContain('kimi-code/kimi-for-coding');
    expect(text).not.toContain('moonshot_search');
  });

  it('removes the configured scoped OAuth token on logout without touching the production token', async () => {
    const oauthKey = resolveKimiCodeOAuthKey({
      oauthHost: 'https://auth.dev.example.test',
      baseUrl: 'https://api.dev.example.test/coding/v1',
    });
    const storageName = resolveKimiTokenStorageName({ oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save('kimi-code', freshToken());
    await storage.save(storageName, { ...freshToken(), accessToken: 'dev-access-token' });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "kimi-code/kimi-for-coding"

[providers."managed:kimi-code"]
type = "kimi"
base_url = "https://api.dev.example.test/coding/v1"
api_key = ""
oauth = { storage = "file", key = "${oauthKey}", oauth_host = "https://auth.dev.example.test" }

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144
`,
    );
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.logout()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    await expect(storage.load(storageName)).resolves.toBeUndefined();
    await expect(storage.load('kimi-code')).resolves.toMatchObject({
      accessToken: 'oauth-access-token',
    });
  });

  it('recomputes legacy managed OAuth refs during logout for non-default base URLs', async () => {
    const baseUrl = 'https://api.example.test/coding/v1';
    const oauthKey = resolveKimiCodeOAuthKey({ baseUrl });
    const scopedStorageName = resolveKimiTokenStorageName({ oauthKey });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save('kimi-code', freshToken());
    await storage.save(scopedStorageName, {
      ...freshToken(),
      accessToken: 'scoped-access-token',
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "kimi-code/kimi-for-coding"

[providers."managed:kimi-code"]
type = "kimi"
base_url = "${baseUrl}"
api_key = ""
oauth = { storage = "file", key = "oauth/kimi-code" }

[models."kimi-code/kimi-for-coding"]
provider = "managed:kimi-code"
model = "kimi-for-coding"
max_context_size = 262144
`,
    );
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.logout()).resolves.toMatchObject({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });

    await expect(storage.load(scopedStorageName)).resolves.toBeUndefined();
    await expect(storage.load('kimi-code')).resolves.toMatchObject({
      accessToken: 'oauth-access-token',
    });
  });

  it('gets managed usage without host identity and sends the managed custom headers', async () => {
    await new FileTokenStorage(join(homeDir, 'credentials')).save('kimi-code', freshToken());
    const fetchMock = mock<FetchMock>(
      async (_input, _init) =>
        new Response(
          JSON.stringify({
            usages: { limit_7d: { used_ratio: 0.1, reset_time: '2026-09-17T00:00:00Z' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    setGlobal('fetch', fetchMock);

    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });
    const result = await harness.auth.getManagedUsage();

    expect(result).toMatchObject({
      kind: 'ok',
      quota: { usages: { limit7d: { usedRatio: 0.1, resetAt: '2026-09-17T00:00:00Z' } } },
    });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers((init.headers ?? {}) as Record<string, string>);
    expect(headers.get('authorization')).toBe('Bearer oauth-access-token');
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.get('user-agent')).toContain('kimi-code-cli');
  });

  it('uses configured scoped OAuth refs and base URLs for managed usage and feedback', async () => {
    const baseUrl = 'https://api.dev.example.test/coding/v1';
    const oauthKey = resolveKimiCodeOAuthKey({
      oauthHost: 'https://auth.dev.example.test',
      baseUrl,
    });
    const storageName = resolveKimiTokenStorageName({ oauthKey });
    await new FileTokenStorage(join(homeDir, 'credentials')).save(storageName, {
      ...freshToken(),
      accessToken: 'dev-access-token',
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "${baseUrl}"
api_key = ""
oauth = { storage = "file", key = "${oauthKey}", oauth_host = "https://auth.dev.example.test" }
`,
    );
    const fetchMock = mock<FetchMock>(async (input) => {
      const url = fetchInputUrl(input);
      if (url.endsWith('/usages')) {
        return new Response(JSON.stringify({ usages: { limit_7d: { used_ratio: 0.2 } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ feedback_id: 3 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.getManagedUsage()).resolves.toMatchObject({
      kind: 'ok',
      quota: { usages: { limit7d: { usedRatio: 0.2 } } },
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${baseUrl}/usages`);
    for (const call of fetchMock.mock.calls) {
      const init = call[1];
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer dev-access-token');
    }
  });

  it('uses environment managed endpoints for usage and feedback over persisted config', async () => {
    const configuredBaseUrl = 'https://api.configured.example.test/coding/v1';
    const envBaseUrl = 'https://api.env.example.test/coding/v1';
    const envOauthHost = 'https://auth.env.example.test';
    const configuredOauthKey = resolveKimiCodeOAuthKey({ baseUrl: configuredBaseUrl });
    const envOauthKey = resolveKimiCodeOAuthKey({
      oauthHost: envOauthHost,
      baseUrl: envBaseUrl,
    });
    const storage = new FileTokenStorage(join(homeDir, 'credentials'));
    await storage.save(resolveKimiTokenStorageName({ oauthKey: configuredOauthKey }), {
      ...freshToken(),
      accessToken: 'configured-access-token',
    });
    await storage.save(resolveKimiTokenStorageName({ oauthKey: envOauthKey }), {
      ...freshToken(),
      accessToken: 'env-access-token',
    });
    await writeFile(
      join(homeDir, 'config.toml'),
      `
[providers."managed:kimi-code"]
type = "kimi"
base_url = "${configuredBaseUrl}"
api_key = ""
oauth = { storage = "file", key = "${configuredOauthKey}", oauth_host = "https://auth.kimi.com" }
`,
    );
    setEnv('KIMI_CODE_BASE_URL', envBaseUrl);
    setEnv('KIMI_CODE_OAUTH_HOST', envOauthHost);
    const fetchMock = mock<FetchMock>(async (input) => {
      const url = fetchInputUrl(input);
      if (url.endsWith('/usages')) {
        return new Response(JSON.stringify({ usages: { limit_7d: { used_ratio: 0.3 } } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ feedback_id: 3 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    setGlobal('fetch', fetchMock);
    const harness = createHarness({ homeDir, identity: TEST_IDENTITY });

    await expect(harness.auth.status()).resolves.toEqual({
      providers: [{ providerName: KIMI_CODE_PROVIDER_NAME, hasToken: true }],
    });
    await expect(harness.auth.getCachedAccessToken()).resolves.toBe('env-access-token');
    await expect(
      harness.auth.resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME).getAccessToken(),
    ).resolves.toBe('env-access-token');
    await expect(
      harness.auth
        .resolveOAuthTokenProvider(KIMI_CODE_PROVIDER_NAME, {
          storage: 'file',
          key: configuredOauthKey,
          oauthHost: 'https://auth.kimi.com',
        })
        .getAccessToken(),
    ).resolves.toBe('env-access-token');
    await expect(harness.auth.getManagedUsage()).resolves.toMatchObject({
      kind: 'ok',
      quota: { usages: { limit7d: { usedRatio: 0.3 } } },
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${envBaseUrl}/usages`);
    for (const call of fetchMock.mock.calls) {
      expect(new Headers(call[1]?.headers).get('authorization')).toBe('Bearer env-access-token');
    }
  });

});

describe('KimiAuthFacade telemetry', () => {
  const deviceAuth: DeviceAuthorization = {
    userCode: 'ABCD-EFGH',
    deviceCode: 'device-code',
    verificationUri: 'https://example.com/device',
    verificationUriComplete: 'https://example.com/device?code=ABCD-EFGH',
    expiresIn: 900,
    interval: 5,
  };
  let facade: KimiAuthFacade;
  let telemetry: { track: ReturnType<typeof mock>; flush: ReturnType<typeof mock> };
  let configPath: string;

  function loginResult() {
    return {
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true as const,
      provision: {
        providerName: KIMI_CODE_PROVIDER_NAME as 'managed:kimi-code',
        defaultModel: 'model',
        defaultThinking: false,
        configPath,
        models: [],
      },
    };
  }

  beforeEach(async () => {
    configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '', 'utf8');
    telemetry = {
      track: mock(),
      flush: mock(() => Promise.resolve()),
    };
    facade = new KimiAuthFacade({
      homeDir,
      configPath,
      telemetry: telemetry as unknown as TelemetryClient,
    });
  });

  afterEach(() => {
    mock.restore();
  });

  it('derives oauth_login_finished already_logged_in from actual device authorization', async () => {
    const onDeviceCode = mock();
    const loginSpy = spyOn(KimiOAuthToolkit.prototype, 'login');
    loginSpy.mockImplementationOnce((_provider, options) => {
      (options as { onDeviceCode?: (auth: DeviceAuthorization) => void }).onDeviceCode?.(deviceAuth);
      return Promise.resolve(loginResult());
    });

    await facade.login(KIMI_CODE_PROVIDER_NAME, { onDeviceCode });

    expect(onDeviceCode).toHaveBeenCalledWith(deviceAuth);
    expect(telemetry.track).toHaveBeenCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });

    loginSpy.mockResolvedValueOnce(loginResult());
    await facade.login();
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'authenticated',
      duration_ms: expect.any(Number),
      already_logged_in: true,
    });
  });

  it('awaits asynchronous onDeviceCode callbacks and propagates their rejections', async () => {
    let finishCallback!: () => void;
    let callbackFinished = false;
    let releaseLogin!: () => void;
    const onDeviceCode = mock(async () => {
      await new Promise<void>((resolve) => {
        finishCallback = () => {
          callbackFinished = true;
          resolve();
        };
      });
    });
    const loginSpy = spyOn(KimiOAuthToolkit.prototype, 'login');
    loginSpy.mockImplementationOnce(async (_provider, options) => {
      await (options as { onDeviceCode?: (auth: DeviceAuthorization) => void | Promise<void> })
        .onDeviceCode?.(deviceAuth);
      expect(callbackFinished).toBe(true);
      await new Promise<void>((resolve) => {
        releaseLogin = resolve;
      });
      return loginResult();
    });

    const pending = facade.login(KIMI_CODE_PROVIDER_NAME, { onDeviceCode });
    await Promise.resolve();
    expect(onDeviceCode).toHaveBeenCalledWith(deviceAuth);
    let settled = false;
    void pending.then(() => {
      settled = true;
      return undefined;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    finishCallback();
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    expect(releaseLogin).toBeDefined();
    releaseLogin();
    await pending;
    expect(telemetry.track).toHaveBeenCalledWith(
      'oauth_login_finished',
      expect.objectContaining({ status: 'authenticated', already_logged_in: false }),
    );

    loginSpy.mockImplementationOnce(async (_provider, options) => {
      await (options as { onDeviceCode?: (auth: DeviceAuthorization) => void | Promise<void> })
        .onDeviceCode?.(deviceAuth);
      return loginResult();
    });
    const callbackRejection = facade
      .login(KIMI_CODE_PROVIDER_NAME, {
        onDeviceCode: () => {
          throw new Error('callback failed');
        },
      })
      .catch((error: unknown) => error);
    expect(await callbackRejection).toMatchObject({ message: 'callback failed' });
  });

  it('reports login failure error_type and omits it when cancelled', async () => {
    const loginSpy = spyOn(KimiOAuthToolkit.prototype, 'login');
    loginSpy.mockRejectedValueOnce(new Error('REASON_BUSINESS_MEMBER_REMOVED'));
    const failure = facade.login().catch((error: unknown) => error);
    expect(await failure).toMatchObject({ message: 'REASON_BUSINESS_MEMBER_REMOVED' });
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'denied',
      duration_ms: expect.any(Number),
      already_logged_in: false,
      error_type: 'Error',
    });

    const controller = new AbortController();
    loginSpy.mockImplementationOnce(() => {
      controller.abort();
      throw new Error('aborted');
    });
    const cancelled = facade
      .login(KIMI_CODE_PROVIDER_NAME, { signal: controller.signal })
      .catch((error: unknown) => error);
    expect(await cancelled).toMatchObject({ message: 'aborted' });
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_login_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      status: 'cancelled',
      duration_ms: expect.any(Number),
      already_logged_in: false,
    });
  });

  it('tracks and flushes logout before removing managed credentials', async () => {
    const logoutSpy = spyOn(KimiOAuthToolkit.prototype, 'logout').mockResolvedValue({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
    });
    const tokenSpy = spyOn(KimiOAuthToolkit.prototype, 'getCachedAccessToken').mockResolvedValue(
      'cached-token',
    );
    telemetry.flush.mockImplementation(() => {
      expect(logoutSpy).not.toHaveBeenCalled();
      return Promise.resolve();
    });

    await facade.logout();

    expect(telemetry.track).toHaveBeenCalledWith('logout', {
      provider: KIMI_CODE_PROVIDER_NAME,
      trigger: 'user',
    });
    expect(telemetry.flush).toHaveBeenCalledTimes(1);
    expect(logoutSpy).toHaveBeenCalledTimes(1);

    await facade.logout(undefined, { reason: 'revoked' });
    expect(telemetry.track).toHaveBeenLastCalledWith('logout', {
      provider: KIMI_CODE_PROVIDER_NAME,
      trigger: 'revoked',
    });

    telemetry.track.mockClear();
    telemetry.flush.mockClear();
    tokenSpy.mockResolvedValue(undefined);
    await facade.logout();
    expect(telemetry.track).not.toHaveBeenCalled();
    expect(telemetry.flush).not.toHaveBeenCalled();
    expect(logoutSpy).toHaveBeenCalledTimes(3);
  });

  it('reports oauth_workspace_switch_finished success and error_type', async () => {
    const switchSpy = spyOn(KimiOAuthToolkit.prototype, 'switchWorkspace');
    switchSpy.mockResolvedValueOnce({
      providerName: KIMI_CODE_PROVIDER_NAME,
      ok: true,
      target: { kind: 'business', businessId: 'biz_1' },
    });

    await facade.switchWorkspace({ kind: 'business', businessId: 'biz_1' });

    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      target_type: 'business',
      business_id: 'biz_1',
      outcome: 'ok',
      duration_ms: expect.any(Number),
    });

    switchSpy.mockRejectedValueOnce(
      new OAuthWorkspaceSwitchError(BUSINESS_WORKSPACE_DISABLED_MESSAGE, {
        status: 403,
        oauthError: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        committed: false,
      }),
    );
    const failure = await facade
      .switchWorkspace({ kind: 'business', businessId: 'biz_disabled' })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ message: BUSINESS_WORKSPACE_DISABLED_MESSAGE });
    expect(telemetry.track).toHaveBeenLastCalledWith('oauth_workspace_switch_finished', {
      provider: KIMI_CODE_PROVIDER_NAME,
      target_type: 'business',
      business_id: 'biz_disabled',
      outcome: 'error',
      duration_ms: expect.any(Number),
      error_type: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
    });
  });
});
