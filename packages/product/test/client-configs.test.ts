import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  kimiRegionProfile,
  type KimiRegion,
} from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import { z } from 'zod';

import {
  ClientConfigClient,
  CLIENT_CONFIG_SCHEMAS,
  requestClientConfigs,
  resolveClientConfigsBaseUrl,
  type RegisteredClientConfigName,
} from '#/client-configs/node/index';
import { clientUpgradePolicySchema, isUpgradeRequired, resolveUpgradeMinimumVersion } from '#/client-configs/common/upgrade-policy';

let region: KimiRegion = 'mainland-cn';
let baseUrlOverride: string | undefined;
let cacheDir: string | undefined;

const client = new ClientConfigClient({
  region: () => region,
  baseUrlFor: (key) => resolveClientConfigsBaseUrl(kimiRegionProfile(key).baseUrl, baseUrlOverride),
  cacheDir: () => cacheDir,
});

const configSchema = z.object({
  version: z.literal(1),
  config: z.record(z.string(), z.object({ min_tokens_to_hint: z.number(), cache_duration: z.number() })),
});

const CONFIG = {
  version: 1,
  config: { k3: { min_tokens_to_hint: 200000, cache_duration: 600 } },
};

const ENVELOPE = { name: 'estimated_cache_duration', config: CONFIG };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.useRealTimers();
  client.reset();
  region = 'mainland-cn';
  baseUrlOverride = undefined;
  cacheDir = undefined;
});

describe('fetchClientConfig', () => {
  it('POSTs the config name and unwraps the envelope', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/client_configs'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'estimated_cache_duration' }),
      }),
    );
  });

  it('sends the bearer token when provided, anonymous otherwise', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      accessToken: 'tok',
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer tok' }),
      }),
    );

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.not.objectContaining({ authorization: expect.anything() }),
      }),
    );
  });

  it('returns undefined on non-OK responses', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse('no', 503));

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });

  it('tells a config that does not exist from a request that failed', async () => {
    const lookup = (status: number) =>
      client.lookup('estimated_cache_duration', configSchema, {
        fetchImpl: (async () => jsonResponse(ENVELOPE, status)) as typeof fetch,
      });

    await expect(lookup(200)).resolves.toEqual({ status: 'found', config: CONFIG });
    await expect(lookup(404)).resolves.toEqual({ status: 'missing' });
    await expect(lookup(503)).resolves.toEqual({ status: 'failed' });
  });

  it('returns undefined when the payload fails the caller schema', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ name: 'estimated_cache_duration', config: { version: 2, config: {} } }),
    );

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined when the envelope name does not match', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ name: 'some_other_config', config: CONFIG }),
    );

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined when fetch throws', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('offline');
    });

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });

  it('POSTs to a custom path when provided', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      path: '/resource_configs',
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/resource_configs'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'estimated_cache_duration' }),
      }),
    );
  });
});

describe('getClientConfig', () => {
  it('serves the in-process cache within a day', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();

    const first = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
    });
    const second = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now: now + 60_000,
      cacheFile: null,
    });

    expect(first).toEqual(CONFIG);
    expect(second).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refetches when the cache is older than a day', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();

    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
    });
    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now: now + 25 * 60 * 60 * 1000,
      cacheFile: null,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caches each config name independently', async () => {
    const other = { name: 'other_config', config: CONFIG };
    const fetchImpl = vi.fn(async (url: unknown, init?: { body?: string }) =>
      jsonResponse(init?.body?.includes('other') ? other : ENVELOPE),
    );
    const now = Date.now();

    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
    });
    const second = await client.get('other_config', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
    });

    expect(second).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('resolves to undefined when the refetch fails', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse('no', 500));

    await expect(
      client.get('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
        cacheFile: null,
      }),
    ).resolves.toBeUndefined();
  });

  it('partitions the cache by path', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();

    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
    });
    const second = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
      path: '/resource_configs',
    });

    expect(second).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('peeks a custom-path entry only when the path matches', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
      path: '/resource_configs',
    });

    expect(client.peek('estimated_cache_duration', configSchema, now, '/resource_configs')).toEqual(CONFIG);
    expect(client.peek('estimated_cache_duration', configSchema, now)).toBeUndefined();
  });
});

describe('peekClientConfig', () => {
  it('returns the cached config only while fresh', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: null,
    });

    expect(client.peek('estimated_cache_duration', configSchema, now + 60_000)).toEqual(CONFIG);
    expect(
      client.peek('estimated_cache_duration', configSchema, now + 25 * 60 * 60 * 1000),
    ).toBeUndefined();
  });

  it('returns undefined for a config that was never fetched', () => {
    expect(client.peek('estimated_cache_duration', configSchema)).toBeUndefined();
  });
});

describe('getClientConfig disk cache', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'client-configs-'));
    file = join(dir, 'estimated_cache_duration.json');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('serves a fresh disk entry without network and warms the in-process cache', async () => {
    const now = Date.now();
    await writeFile(file, JSON.stringify({ version: 1, fetchedAt: now, config: CONFIG }));
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now: now + 60_000,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.peek('estimated_cache_duration', configSchema, now + 60_000)).toEqual(CONFIG);
  });

  it('serves the disk entry after the in-process cache is dropped (restart)', async () => {
    const now = Date.now();
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: file,
    });

    client.reset();
    const offline = vi.fn(async (): Promise<Response> => {
      throw new Error('offline');
    });
    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: offline as typeof fetch,
      now: now + 60_000,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(offline).not.toHaveBeenCalled();
  });

  it('keeps the original fetch time when warming from disk (no TTL extension)', async () => {
    const now = Date.now();
    await writeFile(
      file,
      JSON.stringify({ version: 1, fetchedAt: now - 23 * 60 * 60 * 1000, config: CONFIG }),
    );
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: file,
    });
    expect(client.peek('estimated_cache_duration', configSchema, now + 2 * 60 * 60 * 1000)).toBeUndefined();
  });

  it('refetches and rewrites the file when the disk entry is stale', async () => {
    const now = Date.now();
    await writeFile(
      file,
      JSON.stringify({ version: 1, fetchedAt: now - 25 * 60 * 60 * 1000, config: CONFIG }),
    );
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      now,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const onDisk = JSON.parse(await readFile(file, 'utf-8')) as { fetchedAt: number };
    expect(onDisk.fetchedAt).toBe(now);
  });

  it('treats a malformed cache file as missing', async () => {
    await writeFile(file, 'not json');
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('ignores a disk entry whose payload fails the caller schema', async () => {
    await writeFile(
      file,
      JSON.stringify({ version: 1, fetchedAt: Date.now(), config: { version: 2 } }),
    );
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('still resolves when the cache file cannot be written', async () => {
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'x');
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      cacheFile: join(blocker, 'nested', 'config.json'),
    });

    expect(result).toEqual(CONFIG);
  });

  it('writes paths that sanitize alike to distinct cache files', async () => {
    const home = await mkdtemp(join(tmpdir(), 'client-configs-home-'));
    cacheDir = join(home, 'cache', 'client-configs');
    try {
      const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));
      const now = Date.now();

      await client.get('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
        now,
        path: '/client_configs',
      });
      await client.get('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as typeof fetch,
        now,
        path: '/client:configs',
      });

      const files = await readdir(join(home, 'cache', 'client-configs'));
      expect(files.length).toBe(2);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('region awareness', () => {
  beforeEach(() => {
    region = 'global';
  });

  it('fetches from the active region profile and partitions the cache by region', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    const data = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
      cacheFile: null,
    });

    expect(data).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('https://api.kimi.ai/coding/v1/client_configs'),
      expect.anything(),
    );
    expect(client.peek('estimated_cache_duration', configSchema)).toEqual(CONFIG);
    region = 'mainland-cn';
    expect(client.peek('estimated_cache_duration', configSchema)).toBeUndefined();
  });

  it('keeps the region read at the start of get() when the region switches mid-request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'client-configs-'));
    try {
      let current: KimiRegion = 'global';
      const switching = new ClientConfigClient({
        region: () => {
          const value = current;
          current = 'mainland-cn';
          return value;
        },
        baseUrlFor: (key) => kimiRegionProfile(key).baseUrl,
        cacheDir: () => dir,
      });
      const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

      await switching.get('estimated_cache_duration', configSchema, { fetchImpl: fetchImpl as typeof fetch });

      expect(fetchImpl).toHaveBeenCalledWith(
        expect.stringContaining('https://api.kimi.ai/coding/v1/client_configs'),
        expect.anything(),
      );
      expect(await readdir(dir)).toEqual([
        `${encodeURIComponent('global:/client_configs:estimated_cache_duration')}.json`,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps honoring the KIMI_CODE_BASE_URL override ahead of the profile', async () => {
    baseUrlOverride = 'https://env-api.example.com';
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('https://env-api.example.com/client_configs'),
      expect.anything(),
    );
  });

  it('falls back to the region profile when KIMI_CODE_BASE_URL is blank', async () => {
    baseUrlOverride = '   ';
    const fetchImpl = vi.fn(async () => jsonResponse(ENVELOPE));

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.kimi.ai/coding/v1/client_configs',
      expect.anything(),
    );
  });
});


describe('client upgrade policy', () => {
  it('parses each client minimum independently', () => {
    expect(clientUpgradePolicySchema.parse({
      cli_min_version: '0.6.0',
      desktop_min_version: 'invalid',
    })).toEqual({ cliMinVersion: '0.6.0', desktopMinVersion: null, channels: {} });
    expect(clientUpgradePolicySchema.parse(null)).toEqual({ cliMinVersion: null, desktopMinVersion: null, channels: {} });
  });

  it('parses per-channel minimums and resolves stable without falling back to global', () => {
    const policy = clientUpgradePolicySchema.parse({
      cli_min_version: '0.9.0',
      desktop_min_version: '1.9.0',
      channels: {
        stable: { cli_min_version: '0.6.0', desktop_min_version: 'invalid' },
        broken: 'not-a-table',
      },
    });
    expect(policy.channels['stable']).toEqual({ cliMinVersion: '0.6.0', desktopMinVersion: null });
    expect(policy.channels['broken']).toBeUndefined();
    expect(resolveUpgradeMinimumVersion(policy, 'cli', 'latest')).toBe('0.9.0');
    expect(resolveUpgradeMinimumVersion(policy, 'cli', 'canary')).toBe('0.9.0');
    expect(resolveUpgradeMinimumVersion(policy, 'desktop', 'latest')).toBe('1.9.0');
    expect(resolveUpgradeMinimumVersion(policy, 'cli', 'stable')).toBe('0.6.0');
    expect(resolveUpgradeMinimumVersion(policy, 'desktop', 'stable')).toBeNull();
    const withoutStable = clientUpgradePolicySchema.parse({ cli_min_version: '0.9.0' });
    expect(resolveUpgradeMinimumVersion(withoutStable, 'cli', 'stable')).toBeNull();
  });

  it('requires upgrade only below a valid minimum using semver ordering', () => {
    expect(isUpgradeRequired('0.5.0', '0.6.0')).toBe(true);
    expect(isUpgradeRequired('0.6.0', '0.6.0')).toBe(false);
    expect(isUpgradeRequired('0.7.0', '0.6.0')).toBe(false);
    expect(isUpgradeRequired('1.4.0-canary.1', '1.4.0')).toBe(true);
    expect(isUpgradeRequired('invalid', '0.6.0')).toBe(false);
    expect(isUpgradeRequired('0.5.0', null)).toBe(false);
  });
});


describe('client config fetch timeout', () => {
  it('honors a caller-provided timeout', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const fetchImpl = vi.fn(async (_input: unknown, init?: { signal?: AbortSignal }) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
      });
    });
    try {
      const result = client.fetch('estimated_cache_duration', z.object({ version: z.number() }), {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 2_000,
      });

      expect(timeout).toHaveBeenCalledExactlyOnceWith(2_000);
      deadline.abort(new DOMException('timed out', 'TimeoutError'));
      await expect(result).resolves.toBeUndefined();
    } finally {
      timeout.mockRestore();
    }
  });

  it('uses a five second timeout by default', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: vi.fn(async () => jsonResponse(ENVELOPE)),
      });
      expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('requestClientConfigs', () => {
  it('deduplicates names and drops unconfigured entries before parsing', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ a: CONFIG, b: null }));
    const result = await requestClientConfigs('https://example.com', ['a', 'b', 'a'], {
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toEqual({ ok: true, configs: { a: CONFIG } });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      'https://example.com/client_configs/batch',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ names: ['a', 'b'] }) }),
    );
  });

  it('does not let a reset or a newer fetch be overwritten by a late response', async () => {
    let resolve!: (response: Response) => void;
    const fetchImpl = () => new Promise<Response>((done) => { resolve = done; });
    const pending = client.get(ENVELOPE.name, configSchema, { fetchImpl });
    client.reset(ENVELOPE.name);
    resolve(jsonResponse(ENVELOPE));
    await pending;
    expect(client.peek(ENVELOPE.name, configSchema)).toBeUndefined();

    const earlier = client.get(ENVELOPE.name, configSchema, { fetchImpl });
    const newer = { version: 1, config: {} };
    await client.get(ENVELOPE.name, configSchema, {
      fetchImpl: async () => jsonResponse({ name: ENVELOPE.name, config: newer }),
    });
    resolve(jsonResponse(ENVELOPE));
    await earlier;
    expect(client.peek(ENVELOPE.name, configSchema)).toEqual(newer);
  });

  it('does not cache responses whose caller aborted', async () => {
    const controller = new AbortController();
    await client.get(ENVELOPE.name, configSchema, {
      signal: controller.signal,
      fetchImpl: async () => {
        controller.abort();
        return jsonResponse(ENVELOPE);
      },
    });
    expect(client.peek(ENVELOPE.name, configSchema)).toBeUndefined();
  });

  it('forwards custom headers alongside the bearer token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ a: 1, b: 2 }));
    const result = await requestClientConfigs('https://example.com/coding/v1/', ['a', 'b'], {
      accessToken: 'tok',
      headers: { 'x-client': 'cli' },
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result).toEqual({ ok: true, configs: { a: 1, b: 2 } });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://example.com/coding/v1/client_configs/batch',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-client': 'cli', authorization: 'Bearer tok' }),
      }),
    );
  });

  it('classifies transport and payload failures', async () => {
    const cases: [() => Promise<Response>, string][] = [
      [async () => jsonResponse('no', 503), 'http_error'],
      [async () => jsonResponse('not-an-object'), 'invalid_schema'],
      [async () => { throw new Error('offline'); }, 'network_error'],
      [async () => { throw new DOMException('slow', 'TimeoutError'); }, 'timeout'],
    ];
    for (const [impl, kind] of cases) {
      await expect(
        requestClientConfigs('https://example.com', ['a'], { fetchImpl: impl as typeof fetch }),
      ).resolves.toMatchObject({ ok: false, kind });
    }
  });
});

describe('client config registry', () => {
  async function fetchRegistered(name: 'model_switch_confirm' | 'effort_switch_confirm', config: unknown) {
    const fetchImpl = vi.fn(async () => jsonResponse({ name, config }));
    return client.fetch(name, CLIENT_CONFIG_SCHEMAS[name], { fetchImpl: fetchImpl as typeof fetch });
  }

  it('drops malformed model_switch_confirm rules and falls back to disabled', async () => {
    await expect(
      fetchRegistered('model_switch_confirm', {
        enable: 'yes',
        rules: [
          { session_type: 'old', from: 'a' },
          { session_type: 'old', from: 'a', to: 'b' },
          { session_type: 'old', from: ['a', 'c'], to: ['d'] },
          { session_type: 'old', from: [], to: 'g' },
          { session_type: 'old', from: ['a', 1], to: 'c' },
          'junk',
        ],
      }),
    ).resolves.toEqual({
      enable: false,
      rules: [
        { session_type: 'old', from: 'a', to: 'b' },
        { session_type: 'old', from: ['a', 'c'], to: ['d'] },
      ],
    });
    await expect(fetchRegistered('model_switch_confirm', 42)).resolves.toEqual({ enable: false, rules: [] });
  });

  it('turns effort_switch_confirm off when the cloud sends something other than settings', async () => {
    for (const reply of ['soon', null, 7]) {
      await expect(fetchRegistered('effort_switch_confirm', reply)).resolves.toEqual({
        descriptions: { enable: false, items: {} },
        confirm: { enable: false, rules: [] },
      });
    }
  });

  it('keeps every registered schema idempotent across kap-server and desktop reparsing', () => {
    const samples: Record<RegisteredClientConfigName, unknown> = {
      model_switch_confirm: {
        enable: true,
        rules: [{ session_type: 'old', from: 'k2', to: ['k3'], hint: { en: 'hi' } }],
      },
      effort_switch_confirm: {
        descriptions: { enable: true, items: { high: { en: 'Deep', zh: '深入' } } },
        confirm: { enable: true, rules: [{ session_type: 'all', from: 'low', to: 'high' }] },
      },
      recommended_effort: {
        k3: { version: 2, recommended_default_effort: 'high' },
      },
      estimated_cache_duration: CONFIG,
      client_upgrade_policy: {
        cli_min_version: '0.9.0',
        desktop_min_version: '1.4.0',
        channels: { stable: { cli_min_version: '0.8.0', desktop_min_version: '1.2.0' } },
      },
    };

    for (const [name, sample] of Object.entries(samples) as [RegisteredClientConfigName, unknown][]) {
      const schema = CLIENT_CONFIG_SCHEMAS[name];
      const once = schema.parse(sample);
      const twice = schema.parse(once);
      expect(twice).toEqual(once);
    }
  });
});
