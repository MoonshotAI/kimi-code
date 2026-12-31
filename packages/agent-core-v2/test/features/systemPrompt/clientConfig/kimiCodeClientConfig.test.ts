import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  KIMI_CODE_PROVIDER_NAME,
  KimiOAuthToolkit,
  OAuthUnauthorizedError,
  resolveKimiCodeRuntimeAuth,
  resolveKimiTokenStorageName,
  type TokenInfo,
  type TokenStorage,
} from '@moonshot-ai/kimi-code-account';
import { createKimiServices, serviceError, type KimiServices } from '@moonshot-ai/testkit/services';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
  type KimiCodeClientConfigOptions,
} from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import { KimiCodeClientConfigService } from '#/features/systemPrompt/clientConfig/kimiCodeClientConfigService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IOAuthService, IOAuthToolkit, type OAuthIdentityChange } from '#/features/auth/auth';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const NAME = 'test_config';

const options: KimiCodeClientConfigOptions<string | undefined> = {
  name: NAME,
  schema: z.string().transform((value) => (value.length > 0 ? value : undefined)),
};

const BUSINESS_WORKSPACES = {
  workspaces: [
    {
      type: 'business',
      current: true,
      business: { id: 'biz-1', name: 'Acme', status: 'STATUS_ACTIVE' },
      roles: [],
    },
  ],
};

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode(claims)}.signature`;
}

function host(platform: string): IBootstrapService {
  return {
    _serviceBrand: undefined,
    clientIdentity: { productName: platform, version: 'test', platform },
    args: { requestHeaders: { 'x-host': 'test' } },
    getEnv: () => undefined,
  } as unknown as IBootstrapService;
}

describe('KimiCodeClientConfigService', () => {
  let services: KimiServices;
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let identityEvents: Emitter<OAuthIdentityChange>;
  let provider: ProviderConfig | undefined;
  let getAccessToken: ReturnType<typeof vi.fn<() => Promise<string>>>;
  let warn: ReturnType<typeof vi.fn<(message: string, payload?: unknown) => void>>;
  let telemetry: { event: string; properties: unknown }[];
  let homeDir: string;
  let tokens: Map<string, TokenInfo>;

  beforeEach(() => {
    services = createKimiServices();
    vi.stubGlobal('fetch', services.fetch);
    disposables = new DisposableStore();
    identityEvents = disposables.add(new Emitter<OAuthIdentityChange>());
    getAccessToken = vi.fn(async () => 'access-token');
    provider = {
      type: 'kimi',
      baseUrl: services.baseUrl,
      oauth: { storage: 'file', key: 'client-config-test' },
    };
    warn = vi.fn<(message: string, payload?: unknown) => void>();
    telemetry = [];
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-client-config-'));
    tokens = new Map();
    const storage: TokenStorage = {
      load: async (name) => tokens.get(name),
      save: async (name, token) => {
        tokens.set(name, token);
      },
      remove: async (name) => {
        tokens.delete(name);
      },
      list: async () => [...tokens.keys()],
    };
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.define(IKimiCodeClientConfigService, KimiCodeClientConfigService);
        reg.definePartialInstance(IConfigService, { ready: Promise.resolve() });
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: (name) => (name === KIMI_CODE_PROVIDER_NAME ? provider : undefined),
        });
        reg.definePartialInstance(IOAuthService, {
          onDidChangeIdentity: identityEvents.event,
          resolveTokenProvider: () => ({ getAccessToken }),
          getRegion: () => 'global',
        });
        reg.defineInstance(
          IOAuthToolkit,
          new KimiOAuthToolkit({ homeDir, storage }) as unknown as IOAuthToolkit,
        );
        reg.defineInstance(IBootstrapService, host('kimi_code_cli'));
        reg.definePartialInstance(ILogService, { warn });
        reg.definePartialInstance(ITelemetryService, {
          track2: ((event: string, properties?: unknown) => {
            telemetry.push({ event, properties });
          }) as ITelemetryService['track2'],
        });
      },
    });
  });

  afterEach(async () => {
    disposables.dispose();
    vi.unstubAllGlobals();
    await services.close();
    rmSync(homeDir, { recursive: true, force: true });
  });

  function create(
    overrides: Partial<KimiCodeClientConfigOptions<string | undefined>> = {},
  ): KimiCodeClientConfig<string | undefined> {
    return disposables.add(ix.get(IKimiCodeClientConfigService).track({ ...options, ...overrides }));
  }

  function refreshes(): unknown[] {
    return telemetry
      .filter((entry) => entry.event === 'client_config_refresh')
      .map((entry) => entry.properties);
  }

  it('posts the config name with the OAuth token and host headers', async () => {
    services.clientConfig(NAME, 'V1');
    const config = create();

    await expect(config.get()).resolves.toBe('V1');

    expect(services.requests('client-configs')[0]).toMatchObject({
      method: 'POST',
      authorization: 'Bearer access-token',
      json: { name: NAME },
      headers: expect.objectContaining({ 'content-type': 'application/json', 'x-host': 'test' }),
    });
    expect(refreshes()[0]).toMatchObject({ name: NAME, outcome: 'success' });
  });

  it('batches ready configs and still refreshes each on its own schedule', async () => {
    services.clientConfig('model_system_prompt', 'prompt');
    services.clientConfig('secondary_model', 'pool');
    const prompt = create({ name: 'model_system_prompt', minRefreshIntervalMs: 5 * 60_000 });
    const pool = create({ name: 'secondary_model' });
    await Promise.all([prompt.ready, pool.ready]);

    expect(services.requests('client-configs')).toMatchObject([{
      path: expect.stringMatching(/\/batch$/),
      authorization: 'Bearer access-token',
      headers: expect.objectContaining({ 'x-host': 'test' }),
      json: { names: ['model_system_prompt', 'secondary_model'] },
    }]);
    expect(prompt.peek()?.config).toBe('prompt');
    expect(pool.peek()?.config).toBe('pool');

    services.clientConfig('secondary_model', 'updated');
    prompt.refreshInBackground();
    pool.refreshInBackground();
    await vi.waitFor(() => expect(pool.peek()?.config).toBe('updated'));
    expect(services.requests('client-configs').map((request) => request.json)).toEqual([
      { names: ['model_system_prompt', 'secondary_model'] },
      { name: 'secondary_model' },
    ]);
  });

  it('uses one single-config request for two readers of the same name', async () => {
    services.clientConfig(NAME, 'V1');
    const first = create();
    const second = create();
    await Promise.all([first.ready, second.ready]);

    expect(services.requests('client-configs')).toMatchObject([{ json: { name: NAME } }]);
    expect(first.peek()?.config).toBe('V1');
    expect(second.peek()?.config).toBe('V1');
  });

  it('keeps good values when a sibling is absent or malformed in a batch', async () => {
    services.clientConfig('valid', 'V1');
    services.clientConfig('malformed', 42);
    const valid = create({ name: 'valid' });
    const missing = create({ name: 'missing' });
    const malformed = create({ name: 'malformed' });
    await Promise.all([valid.ready, missing.ready, malformed.ready]);

    expect(services.requests('client-configs')).toHaveLength(1);
    expect(valid.peek()?.config).toBe('V1');
    expect(missing.peek()).toBeUndefined();
    expect(malformed.peek()).toBeUndefined();
    expect(refreshes()).toEqual([
      { name: 'valid', outcome: 'success', duration_ms: expect.any(Number) },
      { name: 'missing', outcome: 'missing', duration_ms: expect.any(Number) },
      { name: 'malformed', outcome: 'invalid_schema', duration_ms: expect.any(Number) },
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    services.clientConfig('valid', null);
    services.clientConfig('missing', 'published');
    valid.refreshInBackground();
    missing.refreshInBackground();
    await vi.waitFor(() => expect(missing.peek()?.config).toBe('published'));
    expect(valid.peek()?.config).toBe('V1');
    expect(services.requests('client-configs')).toHaveLength(2);
  });

  it('reports a failed batch per config without retrying a server error as individual requests', async () => {
    services.clientConfig(NAME, serviceError(503));
    const first = create();
    const second = create({ name: 'other' });
    await Promise.all([first.ready, second.ready]);

    expect(services.requests('client-configs')).toHaveLength(1);
    expect(refreshes()).toMatchObject([
      { name: NAME, outcome: 'http_error', status: 503 },
      { name: 'other', outcome: 'http_error', status: 503 },
    ]);
  });

  it.each([404, 405, 501])('uses single requests when the batch endpoint returns %i', async (status) => {
    services.clientConfig(NAME, serviceError(status));
    services.clientConfig('other', 'V1');
    const first = create();
    const second = create({ name: 'other' });
    await Promise.all([first.ready, second.ready]);

    expect(services.requests('client-configs').map((request) => request.json)).toEqual([
      { names: [NAME, 'other'] },
      { name: NAME },
      { name: 'other' },
    ]);
    expect(second.peek()?.config).toBe('V1');
    expect(refreshes()).toContainEqual(expect.objectContaining({ name: NAME, outcome: 'http_error', status }));
  });

  it('does not mix requests with different access tokens', async () => {
    getAccessToken.mockResolvedValueOnce('first-token').mockResolvedValueOnce('second-token');
    const first = create();
    const second = create({ name: 'other' });
    await Promise.all([first.ready, second.ready]);
    expect(services.requests('client-configs')).toMatchObject([
      { authorization: 'Bearer first-token', json: { name: NAME } },
      { authorization: 'Bearer second-token', json: { name: 'other' } },
    ]);
  });

  it('lets a disposed reader leave a batch without cancelling its sibling', async () => {
    services.clientConfig('other', 'V1');
    const hold = services.holdNext('client-configs');
    const first = create();
    const second = create({ name: 'other' });
    await hold.reached();
    first.dispose();
    await first.ready;
    hold.release();
    await second.ready;

    expect(services.requests('client-configs')).toHaveLength(1);
    expect(second.peek()?.config).toBe('V1');
    expect(refreshes()).toMatchObject([{ name: 'other', outcome: 'success' }]);
  });

  it('discards the previous batch on login and refetches both names for the new identity', async () => {
    const fetchRequest = vi.fn(services.fetch);
    vi.stubGlobal('fetch', fetchRequest);
    services.clientConfig(NAME, 'old');
    const hold = services.holdNext('client-configs');
    const first = create();
    const second = create({ name: 'other' });
    await hold.reached();
    getAccessToken.mockResolvedValue('new-token');
    services.clientConfig(NAME, 'new');
    services.clientConfig('other', 'sibling');
    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });
    await Promise.all([first.ready, second.ready]);
    expect(fetchRequest.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(first.peek()?.config).toBe('new'));
    hold.release();

    expect(second.peek()?.config).toBe('sibling');
    expect(services.requests('client-configs')).toMatchObject([
      { authorization: 'Bearer access-token', json: { names: [NAME, 'other'] } },
      { authorization: 'Bearer new-token', json: { names: [NAME, 'other'] } },
    ]);
    expect(refreshes()).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps independent timeouts for readers sharing a batch', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    try {
      services.clientConfig('other', 'V1');
      const hold = services.holdNext('client-configs');
      const first = create();
      const second = create({ name: 'other' });
      await hold.reached();
      deadline.abort(new DOMException('timed out', 'TimeoutError'));
      await first.ready;
      expect(refreshes()).toMatchObject([{ name: NAME, outcome: 'timeout' }]);
      hold.release();
      await second.ready;
      expect(second.peek()?.config).toBe('V1');
      expect(services.requests('client-configs')).toHaveLength(1);
    } finally {
      timeout.mockRestore();
    }
  });

  it('notifies onDidChange and serves peek snapshots without triggering background network fetches', async () => {
    services.clientConfig(NAME, 'V1');
    const startup = services.holdNext('client-configs');
    const config = create();
    const changes: Array<string | undefined> = [];
    disposables.add(
      config.onDidChange(() => {
        changes.push(config.peek()?.config);
      }),
    );

    expect(config.peek()).toBeUndefined();
    await startup.reached();
    startup.release();
    await config.ready;

    expect(config.peek()?.config).toBe('V1');
    expect(config.peek()?.config).toBe('V1');
    expect(changes).toEqual(['V1']);
    expect(services.requests('client-configs')).toHaveLength(1);

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    expect(config.peek()).toBeUndefined();
    expect(changes).toEqual(['V1', undefined]);
  });

  it('bounds background retries after a missing config and refreshes immediately on login', async () => {
    vi.useFakeTimers();
    try {
      services.clientConfig(NAME, serviceError(404));
      const config = create({ minRefreshIntervalMs: 60_000 });
      await config.ready;
      config.refreshInBackground();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(getAccessToken).toHaveBeenCalledTimes(1);

      services.clientConfig(NAME, 'V1');
      await vi.advanceTimersByTimeAsync(1);
      config.refreshInBackground();
      await vi.waitFor(() => expect(config.peek()?.config).toBe('V1'));
      config.refreshInBackground();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(getAccessToken).toHaveBeenCalledTimes(2);

      services.clientConfig(NAME, 'V2');
      identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });
      await vi.waitFor(() => expect(config.peek()?.config).toBe('V2'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('signals identity changes even when the initial fetch failed', async () => {
    services.clientConfig(NAME, serviceError(503));
    const config = create();
    await config.ready;
    const changed = vi.fn();
    disposables.add(config.onDidChange(changed));
    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('includes the authenticated account userId and cached businessId in snapshot identityKey', async () => {
    ix.stub(IBootstrapService, { ...host('kimi_code_cli'), homeDir } as unknown as IBootstrapService);
    services.clientConfig(NAME, 'V1');
    getAccessToken.mockResolvedValue(jwt({ user_id: 'user-a' }));
    const configA = create();
    await configA.ready;
    const keyA = configA.peek()?.identityKey;
    expect(keyA).toBeDefined();
    configA.dispose();

    services.clientConfig(NAME, 'V1');
    getAccessToken.mockResolvedValue(jwt({ user_id: 'user-b' }));
    const configB = create();
    await configB.ready;
    const keyB = configB.peek()?.identityKey;
    expect(keyB).toBeDefined();
    expect(keyB).not.toBe(keyA);
  });

  it('waits for the startup fetch only, then serves the held value while refreshing in the background', async () => {
    services.clientConfig(NAME, 'V1');
    const startup = services.holdNext('client-configs');
    const config = create();
    let firstSettled = false;
    const first = config.get().then((value) => {
      firstSettled = true;
      return value;
    });

    await startup.reached();
    expect(firstSettled).toBe(false);
    services.clientConfig(NAME, 'V2');
    const background = services.holdNext('client-configs');
    startup.release();
    await expect(first).resolves.toBe('V1');

    await background.reached();
    await expect(config.get()).resolves.toBe('V1');
    background.release();
    await vi.waitFor(async () => {
      await expect(config.get()).resolves.toBe('V2');
    });
  });

  it('shares one background refresh across concurrent reads', async () => {
    services.clientConfig(NAME, 'V1');
    const startup = services.holdNext('client-configs');
    const background = services.holdNext('client-configs');
    const config = create();
    startup.release();
    await config.get();
    await background.reached();

    await expect(Promise.all([config.get(), config.get()])).resolves.toEqual(['V1', 'V1']);
    expect(services.requests('client-configs')).toHaveLength(2);
    background.release();
  });

  it('keeps the held value when a background refresh fails, and reports why', async () => {
    services.clientConfig(NAME, 'V1');
    const startup = services.holdNext('client-configs');
    const config = create();
    const first = config.get();
    await startup.reached();
    services.clientConfig(NAME, serviceError(503));
    startup.release();

    await expect(first).resolves.toBe('V1');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    await expect(config.get()).resolves.toBe('V1');
    expect(refreshes()[1]).toMatchObject({ name: NAME, outcome: 'http_error' });
  });

  it('commits a successful background value that parses to undefined', async () => {
    services.clientConfig(NAME, 'V1');
    const startup = services.holdNext('client-configs');
    const config = create();
    const first = config.get();
    await startup.reached();
    services.clientConfig(NAME, '');
    startup.release();

    await expect(first).resolves.toBe('V1');
    await vi.waitFor(async () => {
      await expect(config.get()).resolves.toBeUndefined();
    });
  });

  it.each([
    ['http_error', serviceError(404), 404],
    ['http_error', serviceError(500), 500],
    ['invalid_schema', 42, undefined],
  ] as const)(
    'serves nothing and reports %s when the startup fetch fails',
    async (outcome, reply, status) => {
      services.clientConfig(NAME, reply);
      const config = create();

      await expect(config.get()).resolves.toBeUndefined();
      expect(refreshes()[0]).toEqual({
        name: NAME,
        outcome,
        ...(status === undefined ? {} : { status }),
        duration_ms: expect.any(Number),
      });
      expect(warn).toHaveBeenCalled();
    },
  );

  it('bounds a hanging token lookup by the five second refresh timeout', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      getAccessToken.mockReturnValue(new Promise<string>(() => {}));
      const config = create();
      let settled = false;
      const read = config.get().then((value) => {
        settled = true;
        return value;
      });

      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(read).resolves.toBeUndefined();
      expect(services.requests('client-configs')).toHaveLength(0);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('stops waiting for a hanging token lookup on Kimi Code logout', async () => {
    getAccessToken
      .mockReturnValueOnce(new Promise<string>(() => {}))
      .mockRejectedValue(new OAuthUnauthorizedError('logged out'));
    const config = create();
    const read = config.get();
    await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(1));

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });

    await expect(read).resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('aborts the fetch of the previous identity on a Kimi Code login without reporting it', async () => {
    services.clientConfig(NAME, 'old identity');
    const startup = services.holdNext('client-configs');
    const background = services.holdNext('client-configs');
    const config = create();
    startup.release();
    await expect(config.get()).resolves.toBe('old identity');
    await background.reached();
    services.clientConfig(NAME, 'new identity');

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });

    await vi.waitFor(async () => {
      await expect(config.get()).resolves.toBe('new identity');
    });
    expect(warn).not.toHaveBeenCalled();
    expect(refreshes()).not.toContainEqual(expect.objectContaining({ outcome: 'network_error' }));
  });

  it('clears immediately on Kimi Code logout and ignores other providers', async () => {
    services.clientConfig(NAME, 'V1');
    const config = create();
    await config.get();

    identityEvents.fire({ provider: 'other-provider', kind: 'logged_out' });
    await expect(config.get()).resolves.toBe('V1');

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });
    await expect(config.get()).resolves.toBeUndefined();
  });

  it('drops the held value and fetches again when the configured identity changes', async () => {
    services.clientConfig(NAME, 'first');
    const config = create();
    await expect(config.get()).resolves.toBe('first');

    services.clientConfig(NAME, 'second');
    provider = { ...provider!, baseUrl: `${services.origin}/other/v1` };

    await expect(config.get()).resolves.toBeUndefined();
    await vi.waitFor(async () => {
      await expect(config.get()).resolves.toBe('second');
    });
    expect(services.requests('client-configs').at(-1)?.path).toMatch(/^\/other\/v1\//);
  });

  it('aborts an in-flight fetch for a previous configured identity and does not commit stale results', async () => {
    services.clientConfig(NAME, serviceError(503));
    const startup = services.holdNext('client-configs');
    const stale = services.holdNext('client-configs');
    const config = create();
    const first = config.get();
    await startup.reached();
    services.clientConfig(NAME, 'stale');
    startup.release();
    await expect(first).resolves.toBeUndefined();
    await stale.reached();

    services.clientConfig(NAME, 'fresh');
    provider = { ...provider!, baseUrl: `${services.origin}/other/v1` };
    await expect(config.get()).resolves.toBeUndefined();
    stale.release();

    await vi.waitFor(async () => {
      await expect(config.get()).resolves.toBe('fresh');
    });
    expect(services.requests('client-configs').at(-1)?.path).toMatch(/^\/other\/v1\//);
  });

  it('reports body read timeout as timeout instead of invalid_schema', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
      })),
    );
    const config = create();

    await expect(config.get()).resolves.toBeUndefined();
    expect(refreshes()[0]).toMatchObject({ name: NAME, outcome: 'timeout' });
  });

  it('neither fetches nor warns without a managed OAuth provider', async () => {
    provider = undefined;
    const config = create();

    await expect(config.get()).resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('neither fetches nor warns when logged out or re-login is required', async () => {
    getAccessToken.mockRejectedValue(
      new OAuthUnauthorizedError('No token for "managed:kimi-code". Run /login to authenticate.'),
    );
    const config = create();

    await expect(config.get()).resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns when the token lookup fails for another reason', async () => {
    getAccessToken
      .mockRejectedValueOnce(new Error('oauth endpoint unreachable'))
      .mockRejectedValue(new OAuthUnauthorizedError('logged out'));
    const config = create();

    await expect(config.get()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('client config refresh failed', {
      name: NAME,
      reason: 'oauth endpoint unreachable',
    });
  });

  it('neither fetches nor serves while the enabled check is false', async () => {
    services.clientConfig(NAME, 'V1');
    let enabled = false;
    const config = create({ enabled: () => enabled });

    await expect(config.get()).resolves.toBeUndefined();
    expect(services.requests('client-configs')).toHaveLength(0);

    enabled = true;
    await expect(config.get()).resolves.toBeUndefined();
    await vi.waitFor(async () => {
      await expect(config.get()).resolves.toBe('V1');
    });
  });

  it('fetches for the desktop host', async () => {
    ix.stub(IBootstrapService, host('kimi_code_desktop'));
    services.clientConfig(NAME, 'V1');
    const config = create();

    await expect(config.get()).resolves.toBe('V1');
  });

  it.each(['kimi_code_sdk', 'other_platform'])('neither fetches nor serves for the %s host', async (platform) => {
    ix.stub(IBootstrapService, host(platform));
    services.clientConfig(NAME, 'V1');
    const config = create();

    await expect(config.get()).resolves.toBeUndefined();
    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });
    expect(services.requests('client-configs')).toHaveLength(0);
  });

  describe('workspace: business', () => {
    function signInWorkspace(userId: string): void {
      const accessToken = jwt({ user_id: userId });
      const { oauthRef } = resolveKimiCodeRuntimeAuth({
        configuredBaseUrl: provider?.baseUrl,
        configuredOAuthRef: provider?.oauth,
        env: {},
      });
      tokens.set(resolveKimiTokenStorageName({ oauthKey: oauthRef.key }), {
        accessToken,
        refreshToken: `refresh-${userId}`,
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        scope: '',
        tokenType: 'Bearer',
        expiresIn: 3600,
      });
      getAccessToken.mockResolvedValue(accessToken);
    }

    it('sends ready configs without waiting for business workspace eligibility', async () => {
      signInWorkspace('u_business');
      services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
      const workspace = services.holdNext('workspaces');
      const business = create({ name: 'business_system_prompt', workspace: 'business' });
      const prompt = create({ name: 'model_system_prompt' });
      const pool = create({ name: 'secondary_model' });
      await workspace.reached();
      await Promise.all([prompt.ready, pool.ready]);
      expect(services.requests('client-configs')).toMatchObject([
        { json: { names: ['model_system_prompt', 'secondary_model'] } },
      ]);
      workspace.release();
      await business.ready;
      expect(services.requests('client-configs')[1]?.json).toEqual({ name: 'business_system_prompt' });
    });

    it('looks up an uncached personal workspace once and never fetches the config', async () => {
      signInWorkspace('u_personal');
      services.clientConfig(NAME, 'V1');
      const first = create({ workspace: 'business' });

      await expect(first.get()).resolves.toBeUndefined();
      await expect(first.get()).resolves.toBeUndefined();
      const second = create({ workspace: 'business' });
      await expect(second.get()).resolves.toBeUndefined();

      expect(services.requests('workspaces')).toHaveLength(1);
      expect(services.requests('client-configs')).toHaveLength(0);
      expect(refreshes()).toHaveLength(0);
      expect(warn).not.toHaveBeenCalled();
    });

    it('fetches for a business workspace and reuses the cached workspace lookup on later refreshes', async () => {
      signInWorkspace('u_business');
      services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
      services.clientConfig(NAME, 'V1');
      const config = create({ workspace: 'business' });

      await expect(config.get()).resolves.toBe('V1');
      expect(services.requests('workspaces')).toHaveLength(1);
      expect(services.requests('client-configs')).toHaveLength(1);

      services.clientConfig(NAME, 'V2');
      await vi.waitFor(async () => {
        await expect(config.get()).resolves.toBe('V2');
      });
      expect(services.requests('workspaces')).toHaveLength(1);
    });

    it('serves nothing without fetching or warning when the workspace lookup fails', async () => {
      signInWorkspace('u_unreachable');
      services.accountReply('workspaces', { status: 503, text: 'unavailable' });
      services.clientConfig(NAME, 'V1');
      const config = create({ workspace: 'business' });

      await expect(config.get()).resolves.toBeUndefined();
      expect(services.requests('workspaces')).toHaveLength(1);
      expect(services.requests('client-configs')).toHaveLength(0);
      expect(warn).not.toHaveBeenCalled();
    });

    it('drops the held value and stops fetching after switching to a personal workspace', async () => {
      signInWorkspace('u_business');
      services.accountReply('workspaces', { status: 200, body: BUSINESS_WORKSPACES });
      services.clientConfig(NAME, 'V1');
      const config = create({ workspace: 'business' });
      await expect(config.get()).resolves.toBe('V1');

      signInWorkspace('u_personal');
      identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });

      await vi.waitFor(() => expect(services.requests('workspaces')).toHaveLength(2));
      await expect(config.get()).resolves.toBeUndefined();
      expect(services.requests('client-configs')).toHaveLength(1);
    });
  });
});
