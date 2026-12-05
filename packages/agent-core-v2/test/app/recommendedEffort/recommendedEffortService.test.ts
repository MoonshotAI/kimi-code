import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-oauth';
import { createKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices, type TestInstantiationService } from '#/_base/di/test';
import { Emitter } from '#/_base/event';
import { IOAuthService, type OAuthIdentityChange } from '#/app/auth/auth';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import {
  parseRecommendedEffortResponse,
  readRecommendedEffortState,
  RECOMMENDED_EFFORT_CONFIG_NAME,
  RECOMMENDED_EFFORT_STATE_FILE_NAME,
  writeRecommendedEffortState,
} from '#/app/recommendedEffort/recommendedEffort';
import { RecommendedEffortService } from '#/app/recommendedEffort/recommendedEffortService';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

describe('parseRecommendedEffortResponse', () => {
  it('keeps only valid per-model entries from the client config envelope', () => {
    expect(
      parseRecommendedEffortResponse({
        name: RECOMMENDED_EFFORT_CONFIG_NAME,
        config: {
          valid: { version: 1, recommended_default_effort: 'max' },
          empty: {},
          'negative-version': { version: -1, recommended_default_effort: 'max' },
          'fractional-version': { version: 1.5, recommended_default_effort: 'max' },
          'non-string-effort': { version: 1, recommended_default_effort: 5 },
        },
      }),
    ).toEqual({ valid: { version: 1, recommended_default_effort: 'max' } });
  });

  it('rejects another config name or a non-object config', () => {
    expect(parseRecommendedEffortResponse({ name: 'other', config: {} })).toBeUndefined();
    expect(parseRecommendedEffortResponse({ name: RECOMMENDED_EFFORT_CONFIG_NAME, config: 'nope' })).toBeUndefined();
    expect(parseRecommendedEffortResponse(undefined)).toBeUndefined();
  });
});

describe('recommended effort state file', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kimi-recommended-effort-state-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('round-trips the applied versions and treats missing or corrupt files as empty', async () => {
    const file = join(dir, 'nested', RECOMMENDED_EFFORT_STATE_FILE_NAME);
    await expect(readRecommendedEffortState(file)).resolves.toEqual({});

    await writeRecommendedEffortState(file, { k3: { version: 2, applied_at: '2026-01-01T00:00:00.000Z' } });
    await expect(readRecommendedEffortState(file)).resolves.toEqual({
      k3: { version: 2, applied_at: '2026-01-01T00:00:00.000Z' },
    });

    await writeRecommendedEffortState(file, { k3: { version: -1, applied_at: 'x' } } as never);
    await expect(readRecommendedEffortState(file)).resolves.toEqual({});
  });
});

describe('RecommendedEffortService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let homeDir: string;
  let identityEvents: Emitter<OAuthIdentityChange>;
  let services: KimiServices;
  let setSection: ReturnType<typeof vi.fn<(domain: string, patch: unknown) => Promise<void>>>;
  let track2: ReturnType<typeof vi.fn<(event: string, properties?: unknown) => void>>;
  let sections: Record<string, unknown>;

  function setup(args: Record<string, unknown>, platform = 'kimi_code_cli'): void {
    ix = createServices(disposables, {
      additionalServices: (reg) => {
        reg.definePartialInstance(IConfigService, {
          ready: Promise.resolve(),
          get: <T>(domain: string) => sections[domain] as T,
          set: setSection,
        });
        reg.definePartialInstance(IProviderCatalogService, {
          ready: Promise.resolve(),
          getProviderConfig: (name) =>
            name === KIMI_CODE_PROVIDER_NAME
              ? { type: 'kimi', baseUrl: services.baseUrl, oauth: { storage: 'file', key: 'recommended-effort-test' } }
              : undefined,
        });
        reg.definePartialInstance(IOAuthService, {
          onDidChangeIdentity: identityEvents.event,
          resolveTokenProvider: () => ({ getAccessToken: async () => 'access-token' }),
          getRegion: () => 'global',
        });
        reg.definePartialInstance(IBootstrapService, {
          homeDir,
          clientIdentity: { productName: 'kimi-code', version: 'test', platform },
          args: { requestHeaders: { 'x-host': 'test' }, ...args },
          getEnv: () => undefined,
        });
        reg.definePartialInstance(ITelemetryService, { track2 });
      },
    });
  }

  function createService(): RecommendedEffortService {
    return disposables.add(ix.createInstance(RecommendedEffortService));
  }

  beforeEach(async () => {
    disposables = new DisposableStore();
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-recommended-effort-home-'));
    identityEvents = disposables.add(new Emitter<OAuthIdentityChange>());
    services = createKimiServices({ accessToken: 'access-token' });
    vi.stubGlobal('fetch', services.fetch);
    vi.stubEnv('KIMI_CODE_BASE_URL', services.baseUrl);
    setSection = vi.fn(async () => {});
    track2 = vi.fn();
    sections = {
      thinking: { effort: 'high' },
      defaultModel: 'main',
      models: {
        main: { provider: KIMI_CODE_PROVIDER_NAME, model: 'k3', supportEfforts: ['low', 'high', 'max'] },
      },
      providers: { [KIMI_CODE_PROVIDER_NAME]: { type: 'kimi', baseUrl: services.baseUrl } },
    };
  });

  afterEach(async () => {
    disposables.dispose();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('applies the recommendation on startup for an interactive host', async () => {
    services.clientConfig(RECOMMENDED_EFFORT_CONFIG_NAME, { k3: { version: 3, recommended_default_effort: 'max' } });
    setup({ uiCapabilities: ['update_panel'] });
    const service = createService();
    await service.startupReady;

    services.verify();
    expect(services.requests('client-configs')).toHaveLength(1);
    expect(setSection).toHaveBeenCalledWith('thinking', { effort: 'max' });
    expect(track2).toHaveBeenCalledWith('recommended_effort_applied', {
      model: 'k3',
      version: 3,
      effort: 'max',
      previous_effort: 'high',
    });
    const state = JSON.parse(await readFile(join(homeDir, RECOMMENDED_EFFORT_STATE_FILE_NAME), 'utf8')) as unknown;
    expect(state).toMatchObject({ k3: { version: 3 } });
  });

  it.each([
    ['a non-interactive run', { uiCapabilities: ['update_panel'], nonInteractive: true }, 'kimi_code_cli'],
    ['a host without a user interface', {}, 'kimi_code_cli'],
    ['another platform', { uiCapabilities: ['update_panel'] }, 'kimi_code_vscode'],
  ])('stays off for %s', async (_label, args, platform) => {
    setup(args, platform);
    const service = createService();
    await service.startupReady;
    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });

    expect(services.requests()).toHaveLength(0);
    expect(setSection).not.toHaveBeenCalled();
  });

  it('checks again after a Kimi login', async () => {
    services.clientConfig(RECOMMENDED_EFFORT_CONFIG_NAME, { k3: { version: 3, recommended_default_effort: 'max' } });
    setup({ uiCapabilities: ['update_panel'] });
    const service = createService();
    await service.startupReady;
    expect(services.requests('client-configs')).toHaveLength(1);

    services.clientConfig(RECOMMENDED_EFFORT_CONFIG_NAME, { k3: { version: 4, recommended_default_effort: 'low' } });
    identityEvents.fire({ provider: KIMI_CODE_PROVIDER_NAME, kind: 'authenticated' });

    await vi.waitFor(() => expect(setSection).toHaveBeenLastCalledWith('thinking', { effort: 'low' }));
    expect(services.requests('client-configs')).toHaveLength(2);
    services.verify();
  });
});
