import { createKimiServices, serviceError, startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ClientConfigClient, requestClientConfigs, RESOURCE_CONFIGS_PATH } from '#/client-configs/node/index';
import { NpsSubmissionStatusClient } from '#/session-rating/node/index';

const ACCESS_TOKEN = 'contract-token';

const CACHE_DURATION = { version: 1, config: { k3: { min_tokens_to_hint: 200000, cache_duration: 600 } } };

const cacheDurationSchema = z.object({
  version: z.literal(1),
  config: z.record(z.string(), z.object({ min_tokens_to_hint: z.number(), cache_duration: z.number() })),
});

const surveySchema = z.object({ enable: z.boolean() });

const opened: KimiServices[] = [];

afterEach(async () => {
  await Promise.all(opened.splice(0).map((services) => services.close()));
});

function clientFor(services: KimiServices): ClientConfigClient {
  return new ClientConfigClient<string>({ region: () => 'mainland-cn', baseUrlFor: () => services.baseUrl, cacheDir: () => undefined });
}

describe.each([
  { transport: 'in process', open: async () => createKimiServices({ accessToken: ACCESS_TOKEN }), viaFetch: (services: KimiServices) => services.fetch },
  { transport: 'over HTTP', open: () => startKimiServices({ accessToken: ACCESS_TOKEN }), viaFetch: () => fetch },
])('the testkit Kimi services answer the real config client $transport', ({ open, viaFetch }) => {
  async function start(): Promise<{ services: KimiServices; client: ClientConfigClient; fetchImpl: typeof fetch }> {
    const services = await open();
    opened.push(services);
    return { services, client: clientFor(services), fetchImpl: viaFetch(services) };
  }

  it('client configs by name, with unscripted names left to the 404 default', async () => {
    const { services, client, fetchImpl } = await start();
    services.clientConfig('survey_popup', { enable: true });

    expect(await client.fetch('survey_popup', surveySchema, { accessToken: ACCESS_TOKEN, fetchImpl })).toEqual({ enable: true });
    expect(await client.fetch('model_switch_confirm', surveySchema, { accessToken: ACCESS_TOKEN, fetchImpl })).toBeUndefined();

    expect(services.requests('client-configs').map((request) => request.json)).toEqual([{ name: 'survey_popup' }, { name: 'model_switch_confirm' }]);
    expect(services.requests('client-configs')[0]?.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    services.verify();
  });

  it('client configs in one batch, with unscripted names answered as null', async () => {
    const { services, fetchImpl } = await start();
    services.clientConfig('survey_popup', { enable: true });
    services.clientConfig('estimated_cache_duration', CACHE_DURATION);

    const result = await requestClientConfigs(
      services.baseUrl,
      ['survey_popup', 'estimated_cache_duration', 'model_switch_confirm'],
      { accessToken: ACCESS_TOKEN, fetchImpl },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.kind);
    const { survey_popup: survey, estimated_cache_duration: cacheDuration, model_switch_confirm: missing } = result.configs;
    expect(services.requests('client-configs')[0]?.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(survey).toEqual({ enable: true });
    expect(cacheDuration).toEqual(CACHE_DURATION);
    expect(missing).toBeUndefined();
    expect(services.requests('client-configs').map((request) => request.json)).toEqual([
      { names: ['survey_popup', 'estimated_cache_duration', 'model_switch_confirm'] },
    ]);
    services.verify();
  });

  it('resource configs on their own path', async () => {
    const { services, client, fetchImpl } = await start();
    services.resourceConfig('estimated_cache_duration', CACHE_DURATION);

    const config = await client.fetch('estimated_cache_duration', cacheDurationSchema, { path: RESOURCE_CONFIGS_PATH, accessToken: ACCESS_TOKEN, fetchImpl });
    const sameNameAsClientConfig = await client.fetch('estimated_cache_duration', cacheDurationSchema, { accessToken: ACCESS_TOKEN, fetchImpl });

    expect(config).toEqual(CACHE_DURATION);
    expect(sameNameAsClientConfig).toBeUndefined();
    expect(services.requests().map((request) => request.endpoint)).toEqual(['resource-configs', 'client-configs']);
    services.verify();
  });

  it('a scripted service error, which the client treats as no config', async () => {
    const { services, client, fetchImpl } = await start();
    services.clientConfig('survey_popup', serviceError(503, 'config service unavailable'));

    expect(await client.fetch('survey_popup', surveySchema, { accessToken: ACCESS_TOKEN, fetchImpl })).toBeUndefined();

    expect(services.requests('client-configs')).toHaveLength(1);
    services.verify();
  });

  it('NPS submission status queries with bearer auth and service error fallback', async () => {
    const { services, fetchImpl } = await start();
    const statusClient = new NpsSubmissionStatusClient({
      baseUrl: () => services.baseUrl,
      fetchImpl,
      throttleMs: 0,
    });
    services.npsSubmissionStatus('nps_2027_q1', { submitted: false });
    services.npsSubmissionStatus('nps_2027_q2', serviceError(502, 'bad gateway'));

    expect(await statusClient.check('nps_2027_q1', ACCESS_TOKEN)).toEqual({
      activity_id: 'nps_2027_q1',
      submitted: false,
    });
    expect(await statusClient.check('nps_2027_q2', ACCESS_TOKEN)).toBeUndefined();
    expect(services.requests('nps-submission-status').map((req) => req.authorization)).toEqual([
      `Bearer ${ACCESS_TOKEN}`,
      `Bearer ${ACCESS_TOKEN}`,
    ]);
    services.verify();
  });
});
