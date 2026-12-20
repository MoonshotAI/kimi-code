import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KIMI_CODE_PROVIDER_NAME, OAuthUnauthorizedError } from '@moonshot-ai/kimi-code-account';
import { createKimiServices, serviceError, type KimiServices } from '@moonshot-ai/testkit/services';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IOAuthService, type OAuthIdentityChange } from '#/features/auth/auth';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
  fetchBusinessSystemPrompt,
  parseBusinessSystemPromptResponse,
} from '#/app/businessSystemPrompt/businessSystemPrompt';
import { BusinessSystemPromptService } from '#/app/businessSystemPrompt/businessSystemPromptService';
import { IConfigService } from '#/app/config/config';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const BASE_URL = 'https://coding.example.test/coding/v1';
const OAUTH_HOST = 'https://oauth.example.test';

function config(prompt: string, enabled = true) {
  return { enabled, system_prompt: prompt };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('business system prompt response', () => {
  it('normalizes a valid prompt', () => {
    expect(parseBusinessSystemPromptResponse({
      name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
      config: { enabled: true, system_prompt: '  organization rule  ' },
    })).toEqual({ kind: 'success', value: 'organization rule' });
  });

  it.each([
    { enabled: false, system_prompt: 'disabled' },
    { enabled: true, system_prompt: ' \n\t ' },
  ])('treats disabled or blank config as a successful empty value (enabled=$enabled)', (config) => {
    expect(parseBusinessSystemPromptResponse({
      name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
      config,
    })).toEqual({ kind: 'success', value: undefined });
  });

  it.each([
    null,
    {},
    { name: 'other', config: { enabled: true, system_prompt: 'rule' } },
    { name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config: { enabled: 'yes', system_prompt: 'rule' } },
    { name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config: { enabled: true, system_prompt: 1 } },
    { name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config: { enabled: true, system_prompt: 'x'.repeat(3_001) } },
  ])('rejects malformed response %#', (value) => {
    expect(parseBusinessSystemPromptResponse(value)).toEqual({ kind: 'failure' });
  });

  it('posts OAuth identity and the exact config name', async () => {
    const services = createKimiServices({ accessToken: 'access-token' });
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, {
      enabled: true,
      system_prompt: 'rule',
    });

    await expect(fetchBusinessSystemPrompt({
      baseUrl: `${services.baseUrl}/`,
      accessToken: 'access-token',
      headers: { 'x-host': 'test' },
      fetchImpl: services.fetch,
    })).resolves.toEqual({ kind: 'success', value: 'rule' });

    const requests = services.requests('client-configs');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      authorization: 'Bearer access-token',
      json: { name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME },
      headers: expect.objectContaining({
        'content-type': 'application/json',
        'x-host': 'test',
      }),
    });
    services.verify();
  });

  it('fails after the five second timeout', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation((_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
    );
    try {
      const pending = fetchBusinessSystemPrompt({
        baseUrl: BASE_URL,
        accessToken: 'token',
        fetchImpl,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toEqual({ kind: 'failure' });
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('distinguishes transport and HTTP failures from an empty config', async () => {
    const services = createKimiServices();
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, serviceError(503));
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(services.fetch)
      .mockRejectedValueOnce(new Error('offline'));

    await expect(fetchBusinessSystemPrompt({
      baseUrl: BASE_URL,
      accessToken: 'token',
      fetchImpl,
    })).resolves.toEqual({ kind: 'failure' });
    await expect(fetchBusinessSystemPrompt({
      baseUrl: BASE_URL,
      accessToken: 'token',
      fetchImpl,
    })).resolves.toEqual({ kind: 'failure' });
  });
});

describe('BusinessSystemPromptService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let identityEvents: Emitter<OAuthIdentityChange>;
  let provider: ProviderConfig | undefined;
  let getAccessToken: ReturnType<typeof vi.fn<() => Promise<string>>>;
  let services: KimiServices;
  let fetchImpl: ReturnType<typeof vi.fn<typeof fetch>>;
  let warn: ReturnType<typeof vi.fn<(message: string, payload?: unknown) => void>>;

  beforeEach(() => {
    disposables = new DisposableStore();
    identityEvents = disposables.add(new Emitter<OAuthIdentityChange>());
    getAccessToken = vi.fn(async () => 'access-token');
    provider = {
      type: 'kimi',
      baseUrl: BASE_URL,
      oauth: { storage: 'file', key: 'business-prompt-test', oauthHost: OAUTH_HOST },
    };
    services = createKimiServices();
    fetchImpl = vi.fn(services.fetch);
    warn = vi.fn<(message: string, payload?: unknown) => void>();
    vi.stubGlobal('fetch', fetchImpl);
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IConfigService, { ready: Promise.resolve() });
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: (name) => name === KIMI_CODE_PROVIDER_NAME ? provider : undefined,
        });
        reg.definePartialInstance(IOAuthService, {
          onDidChangeIdentity: identityEvents.event,
          resolveTokenProvider: () => ({ getAccessToken }),
          getRegion: () => 'global',
        });
        reg.definePartialInstance(IBootstrapService, {
          clientIdentity: {
            productName: 'kimi-code-cli',
            version: 'test',
            platform: 'kimi_code_cli',
          },
          args: { requestHeaders: { 'x-host': 'test' } },
          getEnv: () => undefined,
        });
        reg.definePartialInstance(ILogService, { warn });
      },
    });
  });

  afterEach(async () => {
    disposables.dispose();
    await services.close();
    services.verify();
  });

  function createService(): BusinessSystemPromptService {
    return disposables.add(ix.createInstance(BusinessSystemPromptService));
  }

  it('waits for startup only, captures before refresh, and applies V2 to the next session', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    const startup = services.holdNext('client-configs');
    const background = services.holdNext('client-configs');
    const service = createService();
    let captureSettled = false;
    const firstCapture = service.captureForNewSession().then((value) => {
      captureSettled = true;
      return value;
    });

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect(captureSettled).toBe(false);
    await startup.reached();
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V2'));
    startup.release();
    await expect(firstCapture).resolves.toBe('V1');
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));

    await background.reached();
    background.release();
    await vi.waitFor(async () => {
      await expect(service.captureForNewSession()).resolves.toBe('V2');
    });
  });

  it('shares one background refresh across concurrent session captures', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    const service = createService();
    await service.startupReady;
    const background = services.holdNext('client-configs');
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V2'));

    await expect(Promise.all([
      service.captureForNewSession(),
      service.captureForNewSession(),
    ])).resolves.toEqual(['V1', 'V1']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    await background.reached();
    background.release();
    await vi.waitFor(async () => {
      await expect(service.captureForNewSession()).resolves.toBe('V2');
    });
  });

  it('settles startupReady with an empty value after startup failure', async () => {
    fetchImpl.mockRejectedValue(new Error('offline'));
    const service = createService();

    await expect(service.startupReady).resolves.toBeUndefined();
    await expect(service.captureForNewSession()).resolves.toBeUndefined();
  });

  it('bounds a hanging token lookup by the five second refresh timeout', async () => {
    vi.useFakeTimers();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('timed out', 'TimeoutError')), ms);
      return controller.signal;
    });
    try {
      getAccessToken.mockReturnValue(new Promise<string>(() => {}));
      const service = createService();
      let settled = false;
      const capture = service.captureForNewSession().then((value) => {
        settled = true;
        return value;
      });

      await vi.advanceTimersByTimeAsync(4_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(capture).resolves.toBeUndefined();
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
      vi.useRealTimers();
    }
  });

  it('stops waiting for a hanging token lookup when identity changes', async () => {
    const hanging = deferred<string>();
    getAccessToken.mockReturnValueOnce(hanging.promise);
    const service = createService();
    let startupSettled = false;
    void service.startupReady.then(() => {
      startupSettled = true;
    });
    await vi.waitFor(() => expect(getAccessToken).toHaveBeenCalledTimes(1));
    expect(startupSettled).toBe(false);

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });

    await expect(service.startupReady).resolves.toBeUndefined();
    expect(startupSettled).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps the committed value when a background refresh fails', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    const service = createService();
    await service.startupReady;
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, serviceError(503));

    await expect(service.captureForNewSession()).resolves.toBe('V1');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    await expect(service.captureForNewSession()).resolves.toBe('V1');
  });

  it('commits a successful empty background config for the next session', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    const service = createService();
    await service.startupReady;
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('', true));

    await expect(service.captureForNewSession()).resolves.toBe('V1');
    await vi.waitFor(async () => {
      await expect(service.captureForNewSession()).resolves.toBeUndefined();
    });
  });

  it('invalidates an old response when identity changes', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('old identity'));
    const service = createService();
    await service.startupReady;
    const stale = services.holdNext('client-configs');
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('stale value'));
    await expect(service.captureForNewSession()).resolves.toBe('old identity');
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));

    await stale.reached();
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('new identity'));
    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
    stale.release();

    await vi.waitFor(async () => {
      await expect(service.captureForNewSession()).resolves.toBe('new identity');
    });
  });

  it('clears immediately on logout', async () => {
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    const service = createService();
    await service.startupReady;

    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'logged_out' });

    await expect(service.captureForNewSession()).resolves.toBeUndefined();
  });

  it('does not fetch or warn without a managed OAuth provider', async () => {
    provider = undefined;
    const service = createService();

    await service.startupReady;
    await expect(service.captureForNewSession()).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('does not warn when logged out or re-login is required, but warns on real failures', async () => {
    getAccessToken.mockRejectedValue(
      new OAuthUnauthorizedError('No token for "managed:kimi-code". Run /login to authenticate.'),
    );
    const loggedOut = createService();
    await loggedOut.startupReady;
    await expect(loggedOut.captureForNewSession()).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    loggedOut.dispose();

    getAccessToken.mockRejectedValue(new Error('oauth endpoint unreachable'));
    const failing = createService();
    await failing.startupReady;
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('enables the startup request for the desktop host', async () => {
    const desktop = {
      _serviceBrand: undefined,
      clientIdentity: {
        productName: 'kimi-code-desktop',
        version: 'test',
        platform: 'kimi_code_desktop',
      },
      args: { requestHeaders: {} },
      getEnv: () => undefined,
    } as unknown as IBootstrapService;
    ix.stub(IBootstrapService, desktop);
    services.clientConfig(BUSINESS_SYSTEM_PROMPT_CONFIG_NAME, config('V1'));
    const service = createService();

    await service.startupReady;

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not enable managed requests for unrelated hosts', async () => {
    const unrelated = {
      _serviceBrand: undefined,
      clientIdentity: {
        productName: 'other-host',
        version: 'test',
        platform: 'other_platform',
      },
      args: { requestHeaders: {} },
      getEnv: () => undefined,
    } as unknown as IBootstrapService;
    ix.stub(IBootstrapService, unrelated);
    const service = createService();

    await service.startupReady;
    await expect(service.captureForNewSession()).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
