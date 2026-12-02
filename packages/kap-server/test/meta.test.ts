import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IConfigService } from '@moonshot-ai/agent-core-v2';
import { resolveExperimentalSurface } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';
import { IFeatureManager } from '@moonshot-ai/agent-core-v2/app/feature/featureManager';
import { IFlagRegistry } from '@moonshot-ai/agent-core-v2/app/flag/flagRegistry';
import { getFeatureRecipes } from '@moonshot-ai/agent-core-v2/features/featureRegistry';

import { type RunningServer, startServer } from '../src/start';
import { authedFetch } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { setEnv, restoreEnvs } from './helpers/stubs';
import { removeTempHome } from './helpers/tempHome';

interface MetaBody {
  code: number;
  data: {
    experimental_flags?: Record<string, boolean>;
    experimental_beta?: {
      profile: string;
      enabled: boolean;
      source: string;
      env: string;
      config_value?: boolean;
    };
    experimental_features?: Array<{
      id: string;
      title: string;
      description: string;
      stage: string;
      effect_timing: string;
      env: string;
      enabled: boolean;
      active: boolean;
      source: string;
      config_value?: boolean;
    }>;
  };
}

describe('/api/v1/meta experimental_flags', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-meta-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
  });

  beforeEach(() => {
    setEnv('KIMI_CODE_EXPERIMENTAL_FLAG', '0');
    setEnv('KIMI_CODE_EXPERIMENTAL_NOTIFY_USER', undefined);
  });

  afterEach(async () => {
    restoreEnvs();
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeTempHome(home);
      home = undefined;
    }
  });

  async function boot(toml?: string): Promise<string> {
    await writeFile(join(home as string, 'config.toml'), toml ?? '', 'utf-8');
    await (server as RunningServer).core.accessor.get(IConfigService).reload();
    return `http://127.0.0.1:${(server as RunningServer).port}`;
  }

  async function getMetaFlags(base: string): Promise<Record<string, boolean>> {
    const res = await authedFetch(server as RunningServer, base, '/api/v1/meta');
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetaBody;
    expect(body.code).toBe(0);
    expect(body.data.experimental_flags).toBeDefined();
    return body.data.experimental_flags as Record<string, boolean>;
  }

  it('reports registered flags as off by default', async () => {
    const base = await boot();
    const flags = await getMetaFlags(base);
    expect(flags['notify_user']).toBe(false);
  });

  it('reports a config-enabled flag from the very first response', async () => {
    const base = await boot('[experimental]\nnotify_user = true\n');
    const flags = await getMetaFlags(base);
    expect(flags['notify_user']).toBe(true);
  });

  it('reports a flag enabled through the profile bucket', async () => {
    const base = await boot('[experimental.cli]\nnotify_user = true\n');
    const flags = await getMetaFlags(base);
    expect(flags['notify_user']).toBe(true);
  });

  it('reports the beta master switch and the per-flag feature states', async () => {
    const base = await boot('[experimental.cli]\nbeta = true\n');
    const res = await authedFetch(server as RunningServer, base, '/api/v1/meta');
    expect(res.status).toBe(200);
    const body = (await res.json()) as MetaBody;
    expect(body.data.experimental_beta).toMatchObject({
      profile: 'cli',
      enabled: true,
      source: 'config',
      config_value: true,
    });
    const feature = body.data.experimental_features?.find((f) => f.id === 'prompt_prediction');
    expect(feature).toMatchObject({
      stage: 'beta',
      effect_timing: 'immediate',
      enabled: true,
      source: 'beta-config',
    });
  });

  it('omits a flag that declares no stage for this surface', async () => {
    const base = await boot();
    const res = await authedFetch(server as RunningServer, base, '/api/v1/meta');
    const body = (await res.json()) as MetaBody;
    const ids = (body.data.experimental_features as Array<{ id: string }>).map((f) => f.id);
    expect(ids).not.toContain('context_inspector');
    expect(ids).not.toContain('session_mentions');
    expect(ids).not.toContain('sidebar_multi_tab');
  });

  it('exposes every registered flag that declares a stage for this surface', async () => {
    const base = await boot();
    const res = await authedFetch(server as RunningServer, base, '/api/v1/meta');
    const body = (await res.json()) as MetaBody;
    const registry = (server as RunningServer).core.accessor.get(IFlagRegistry);
    const surface = resolveExperimentalSurface(TEST_HOST_IDENTITY);
    const expected = registry
      .list()
      .filter((def) => def.stages[surface] !== undefined)
      .map((def) => def.id)
      .toSorted();
    expect(expected.length).toBeGreaterThan(0);
    const features = body.data.experimental_features as Array<{ id: string }>;
    expect(features.map((f) => f.id).toSorted()).toEqual(expected);
  });

  it('registers every flag the desktop Lab renders', () => {
    const registry = (server as RunningServer).core.accessor.get(IFlagRegistry);
    for (const id of [
      'context_inspector',
      'session_mentions',
      'sidebar_multi_tab',
      'notify_user',
      'prompt_prediction',
      'wait_for',
      'tower',
    ]) {
      expect(registry.get(id)).toBeDefined();
    }
  });

  it('reflects a flag enabled via its KIMI_CODE_EXPERIMENTAL_* env var', async () => {
    setEnv('KIMI_CODE_EXPERIMENTAL_NOTIFY_USER', '1');
    const base = await boot();
    const flags = await getMetaFlags(base);
    expect(flags['notify_user']).toBe(true);
  });

  it('flips live when the [experimental] config section is written via POST /config', async () => {
    const base = await boot();
    expect((await getMetaFlags(base))['notify_user']).toBe(false);

    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ experimental: { cli: { notify_user: true } } }),
    });
    expect(res.status).toBe(200);

    expect((await getMetaFlags(base))['notify_user']).toBe(true);
  });

  it('keeps an env-forced flag on when the config section disables it', async () => {
    setEnv('KIMI_CODE_EXPERIMENTAL_NOTIFY_USER', '1');
    const base = await boot();

    const res = await authedFetch(server as RunningServer, base, '/api/v1/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ experimental: { cli: { notify_user: false } } }),
    });
    expect(res.status).toBe(200);

    expect((await getMetaFlags(base))['notify_user']).toBe(true);
  });
});

describe('/api/v1/meta web_title', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;

  afterEach(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeTempHome(home);
      home = undefined;
    }
  });

  async function bootWithWebTitle(
    webTitle?: string,
  ): Promise<{ base: string; body: { data: { web_title?: string } } }> {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-meta-title-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
      webTitle,
    });
    const base = `http://127.0.0.1:${server.port}`;
    const res = await authedFetch(server, base, '/api/v1/meta');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { web_title?: string } };
    expect(body.code).toBe(0);
    return { base, body };
  }

  it('surfaces the boot-time webTitle as web_title', async () => {
    const { body } = await bootWithWebTitle('My Dev Box');
    expect(body.data.web_title).toBe('My Dev Box');
  });

  it('omits web_title when no webTitle was passed', async () => {
    const { body } = await bootWithWebTitle();
    expect(body.data.web_title).toBeUndefined();
  });
});

describe('/api/v1/meta features', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;

  interface FeatureWire {
    name: string;
    state: string;
    meta: Record<string, unknown>;
  }

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-v2-meta-features-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await removeTempHome(home);
      home = undefined;
    }
  });

  async function boot(): Promise<string> {
    return `http://127.0.0.1:${(server as RunningServer).port}`;
  }

  async function getMetaFeatures(base: string): Promise<FeatureWire[]> {
    const res = await authedFetch(server as RunningServer, base, '/api/v1/meta');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { features?: FeatureWire[] } };
    expect(body.code).toBe(0);
    expect(body.data.features).toBeDefined();
    return body.data.features as FeatureWire[];
  }

  it('lists every registered built-in feature as Active with an empty meta', async () => {
    const base = await boot();
    const features = await getMetaFeatures(base);
    const expected = getFeatureRecipes()
      .flatMap((recipe) => (recipe.name === undefined ? [] : [recipe.name]))
      .sort();
    expect(features.map((feature) => feature.name).sort()).toEqual(expected);
    for (const feature of features) {
      expect(feature.state).toBe('Active');
      expect(feature.meta).toEqual({});
    }
  });

  it('drops a feature from the response after it is unprovided at runtime', async () => {
    const base = await boot();
    const before = await getMetaFeatures(base);
    expect(before.some((feature) => feature.name === 'plan')).toBe(true);

    await (server as RunningServer).core.accessor.get(IFeatureManager).unprovideUnit('plan');

    const after = await getMetaFeatures(base);
    expect(after.some((feature) => feature.name === 'plan')).toBe(false);
    expect(after).toHaveLength(before.length - 1);
  });

  it('surfaces hostIdentity.productName as product on /api/v1/meta', async () => {
    const base = await boot();
    const res = await authedFetch(server as RunningServer, base, '/api/v1/meta');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { product?: string } };
    expect(body.code).toBe(0);
    expect(body.data.product).toBe(TEST_HOST_IDENTITY.productName);
  });
});
