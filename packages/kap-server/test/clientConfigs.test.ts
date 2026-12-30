import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serviceError, startKimiServices, type KimiServices } from '@moonshot-ai/testkit/services';
import { IOAuthService } from '@moonshot-ai/agent-core-v2';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { KIMI_CODE_PROVIDER_NAME, resolveKimiCodeOAuthRef } from '@moonshot-ai/kimi-code-account';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EFFORT_SWITCH_CONFIG_NAME,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
} from '../src/services/clientConfigs';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
  request_id: string;
}

describe('server-v2 GET /api/v1/client-configs/{name}', () => {
  let server: RunningServer | undefined;
  let cloud: KimiServices;
  let home: string | undefined;
  let base: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-client-configs-'));
    cloud = await startKimiServices();
  });

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    await cloud.close();
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  async function boot(env: NodeJS.ProcessEnv = { KIMI_CODE_BASE_URL: cloud.baseUrl }): Promise<void> {
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      env: { ...process.env, ...env },
    });
    base = `http://127.0.0.1:${server.port}`;
  }

  async function postClientConfigs(
    name: string,
  ): Promise<Envelope<{ name: string; config: unknown }>> {
    const res = await fetch(`${base}/api/v1/client-configs/${encodeURIComponent(name)}`, {
      method: 'GET',
      headers: authHeaders(server as RunningServer),
    } as never);
    expect(res.status).toBe(200);
    return (await res.json()) as Envelope<{ name: string; config: unknown }>;
  }

  it('preserves session type and warning inside the ok envelope', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, {
      enable: true,
      rules: [
        {
          session_type: 'new',
          from: 'a',
          to: 'b',
          hint: { en: 'hi' },
          warning: { en: 'warning', zh: '警告' },
        },
      ],
    });
    await boot();
    const body = await postClientConfigs(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
    expect(body.code).toBe(0);
    expect(body.msg).toBe('success');
    expect(typeof body.request_id).toBe('string');
    expect(body.data).toEqual({
      name: MODEL_SWITCH_CONFIRM_CONFIG_NAME,
      config: {
        enable: true,
        rules: [
          {
            session_type: 'new',
            from: 'a',
            to: 'b',
            hint: { en: 'hi' },
            warning: { en: 'warning', zh: '警告' },
          },
        ],
      },
    });
    cloud.verify();
  });

  it('preserves effort descriptions and confirm rules inside the ok envelope', async () => {
    const config = {
      descriptions: {
        enable: true,
        items: {
          low: { en: 'Light reasoning.', zh: '轻量思考。' },
          high: { en: 'Deeper reasoning.', zh: '深入思考。' },
          max: { en: 'Maximum reasoning.', zh: '最大思考强度。' },
        },
      },
      confirm: {
        enable: true,
        rules: [
          {
            from: 'low',
            to: 'high',
            session_type: 'old',
            model_id: 'k2',
            hint: { en: 'Switch effort?', zh: '切换思考强度？' },
            warning: { en: 'Cache may be lost.', zh: '缓存可能失效。' },
          },
        ],
      },
    };
    cloud.clientConfig(EFFORT_SWITCH_CONFIG_NAME, config);
    await boot();

    const body = await postClientConfigs(EFFORT_SWITCH_CONFIG_NAME);

    expect(body.code).toBe(0);
    expect(body.data).toEqual({ name: EFFORT_SWITCH_CONFIG_NAME, config });
    cloud.verify();
  });

  it('fetches the cloud on every request, so config changes are picked up immediately', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, {
      enable: true,
      rules: [{ session_type: 'old', from: 'a', to: 'b' }],
    });
    await boot();
    const first = await postClientConfigs(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
    expect(first.data.config).toEqual({ enable: true, rules: [{ session_type: 'old', from: 'a', to: 'b' }] });

    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, {
      enable: true,
      rules: [{ session_type: 'old', from: ['a', 'c'], to: 'b' }],
    });
    const second = await postClientConfigs(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
    expect(second.data.config).toEqual({ enable: true, rules: [{ session_type: 'old', from: ['a', 'c'], to: 'b' }] });
    expect(cloud.requests('client-configs')).toHaveLength(2);
    cloud.verify();
  });

  it('returns null config for an unregistered name', async () => {
    await boot();
    const body = await postClientConfigs('no_such_config');
    expect(body.code).toBe(0);
    expect(body.data).toEqual({ name: 'no_such_config', config: null });
    expect(cloud.requests()).toHaveLength(0);
    cloud.verify();
  });

  it('serves the versioned feedback_form with ordered bilingual reply reasons and falls back for invalid updates', async () => {
    const name = 'feedback_form';
    const first = { id: 'incorrect_or_incomplete', label: { en: 'Incorrect or incomplete result', zh: '结果不正确或不完整' } };
    const second = { id: 'other', label: { en: 'Other', zh: '其他' } };
    const positive = [{ id: 'solved_problem', label: { en: 'Solved my problem', zh: '解决了我的问题' } }];
    const form = (negative: unknown[]) => ({ version: 1, reply_reasons: { negative, positive } });
    cloud.clientConfig(name, form([first, second]));
    await boot();
    expect((await postClientConfigs(name)).data).toEqual({ name, config: form([first, second]) });
    expect(cloud.requests('client-configs').map((request) => request.json)).toEqual([{ name }]);

    for (const reasons of [[first, first], [{ id: 'broken', label: { zh: '缺译文' } }]]) {
      cloud.clientConfig(name, form(reasons));
      expect((await postClientConfigs(name)).data).toEqual({ name, config: null });
    }
    cloud.clientConfig(name, form([]));
    expect((await postClientConfigs(name)).data).toEqual({ name, config: form([]) });
    cloud.verify();
  });

  it('preserves the HTTPS feedback guide for each configured language independently', async () => {
    const name = 'feedback_form';
    const reason = { id: 'other', label: { en: 'Other', zh: '其他' } };
    const form = { version: 1, reply_reasons: { negative: [reason], positive: [] } };
    const en = 'https://example.com/en/feedback';
    const zh = 'https://example.com/zh/feedback';
    await boot();
    for (const [configured, expected] of [
      [{ en, zh }, { en, zh }],
      [{ en, zh: '/relative' }, { en }],
      [{ en: 'http://example.com/feedback', zh }, { zh }],
      [{ zh }, { zh }],
    ]) {
      cloud.clientConfig(name, { ...form, learn_more_url: configured });
      expect((await postClientConfigs(name)).data).toEqual({ name, config: { ...form, learn_more_url: expected } });
    }
    cloud.clientConfig(name, { ...form, learn_more_url: 'invalid' });
    expect((await postClientConfigs(name)).data).toEqual({ name, config: form });
    cloud.verify();
  });

  it('returns null config when the cloud fetch keeps failing', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, serviceError(500));
    await boot();
    const body = await postClientConfigs(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
    expect(body.code).toBe(0);
    expect(body.data).toEqual({ name: MODEL_SWITCH_CONFIRM_CONFIG_NAME, config: null });
    cloud.verify();
  });

  it('strips trailing slashes from KIMI_CODE_BASE_URL', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, { enable: true, rules: [] });
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      env: { ...process.env, KIMI_CODE_BASE_URL: `${cloud.baseUrl}//` },
    });
    base = `http://127.0.0.1:${server.port}`;

    const body = await postClientConfigs(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
    expect(body.data).toEqual({ name: MODEL_SWITCH_CONFIRM_CONFIG_NAME, config: { enable: true, rules: [] } });
    cloud.verify();
  });

  async function postBatch(names: string[]): Promise<Envelope<{ configs: Record<string, unknown> }>> {
    const res = await fetch(`${base}/api/v1/client-configs/batch`, {
      method: 'POST',
      headers: { ...authHeaders(server as RunningServer), 'content-type': 'application/json' },
      body: JSON.stringify({ names }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Envelope<{ configs: Record<string, unknown> }>;
  }

  it('POST /client-configs/batch fetches several registered configs in one cloud request', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, {
      enable: true,
      rules: [{ session_type: 'old', from: 'a', to: 'b' }],
    });
    cloud.clientConfig(EFFORT_SWITCH_CONFIG_NAME, {
      descriptions: { enable: true, items: { high: { en: 'Deep' } } },
      confirm: { enable: false, rules: [] },
    });
    await boot();

    const body = await postBatch([MODEL_SWITCH_CONFIRM_CONFIG_NAME, EFFORT_SWITCH_CONFIG_NAME, 'nope']);

    expect(body.code).toBe(0);
    expect(body.data).toEqual({
      configs: {
        [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: {
          enable: true,
          rules: [{ session_type: 'old', from: 'a', to: 'b' }],
        },
        [EFFORT_SWITCH_CONFIG_NAME]: {
          descriptions: { enable: true, items: { high: { en: 'Deep' } } },
          confirm: { enable: false, rules: [] },
        },
        nope: null,
      },
    });
    expect(cloud.requests('client-configs').map((request) => request.json)).toEqual([
      { names: [MODEL_SWITCH_CONFIRM_CONFIG_NAME, EFFORT_SWITCH_CONFIG_NAME] },
    ]);
    cloud.verify();
  });

  it('POST /client-configs/batch skips the cloud when no name is registered', async () => {
    await boot();
    const body = await postBatch(['nope']);
    expect(body.data).toEqual({ configs: { nope: null } });
    expect(cloud.requests()).toHaveLength(0);
    cloud.verify();
  });

  it('POST /client-configs/batch returns null for unconfigured registered names, matching GET /client-configs/{name}', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, { enable: true, rules: [] });
    await boot();

    const single = await postClientConfigs(EFFORT_SWITCH_CONFIG_NAME);
    const batch = await postBatch([MODEL_SWITCH_CONFIRM_CONFIG_NAME, EFFORT_SWITCH_CONFIG_NAME]);

    expect(single.data).toEqual({ name: EFFORT_SWITCH_CONFIG_NAME, config: null });
    expect(batch.data).toEqual({
      configs: {
        [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: { enable: true, rules: [] },
        [EFFORT_SWITCH_CONFIG_NAME]: null,
      },
    });
    cloud.verify();
  });

  it('uses the saved provider URL and its OAuth token without an environment override', async ({ onTestFinished }) => {
    const oauth = resolveKimiCodeOAuthRef({ baseUrl: cloud.baseUrl });
    await writeFile(join(home!, 'config.toml'), `
[providers."${KIMI_CODE_PROVIDER_NAME}"]
type = "kimi"
base_url = "${cloud.baseUrl}"
oauth = { storage = "file", key = "${oauth.key}" }
`);
    await boot({});
    const auth = server!.core.accessor.get(IOAuthService);
    const spy = vi.spyOn(auth, 'resolveTokenProvider').mockReturnValue({
      getAccessToken: async () => 'saved-provider-token',
    });
    onTestFinished(() => spy.mockRestore());

    await postBatch([MODEL_SWITCH_CONFIRM_CONFIG_NAME, EFFORT_SWITCH_CONFIG_NAME]);
    expect(spy).toHaveBeenCalledWith(KIMI_CODE_PROVIDER_NAME, oauth);
    expect(cloud.requests('client-configs')[0]?.headers['authorization']).toBe('Bearer saved-provider-token');
    cloud.verify();
  });

  it('forwards the managed OAuth bearer token when signed in', async () => {
    cloud.clientConfig(MODEL_SWITCH_CONFIRM_CONFIG_NAME, { enable: true, rules: [] });
    await boot();
    const providers = server!.core.accessor.get(IProviderCatalogService);
    const providerSpy = vi.spyOn(providers, 'getProviderConfig').mockImplementation((name) =>
      name === KIMI_CODE_PROVIDER_NAME
        ? { type: 'kimi', apiKey: '', oauth: { storage: 'file', key: 'oauth/kimi-code' } }
        : undefined,
    );
    const oauth = server!.core.accessor.get(IOAuthService);
    const spy = vi.spyOn(oauth, 'resolveTokenProvider').mockReturnValue({
      getAccessToken: async () => 'desktop-oauth-token',
    });
    try {
      await postClientConfigs(MODEL_SWITCH_CONFIRM_CONFIG_NAME);
      expect(cloud.requests('client-configs')[0]?.headers['authorization']).toBe(
        'Bearer desktop-oauth-token',
      );
    } finally {
      spy.mockRestore();
      providerSpy.mockRestore();
    }
    cloud.verify();
  });
});
