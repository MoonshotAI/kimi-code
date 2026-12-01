import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { KimiRegion } from '@moonshot-ai/kimi-code-oauth';
import { z } from 'zod';

import { ClientConfigClient } from '#/client-configs/node/client-configs';
import {
  clientUpgradePolicySchema,
  isUpgradeRequired,
} from '#/client-configs/node/upgrade-policy';

let region: KimiRegion = 'mainland-cn';
let baseUrlOverride: string | undefined;
let cacheDir: string | undefined;

const client = new ClientConfigClient({
  region: () => region,
  baseUrlOverride: () => baseUrlOverride,
  cacheDir: () => cacheDir,
});

const configSchema = z.object({
  version: z.literal(1),
  config: z.record(
    z.string(),
    z.object({ min_tokens_to_hint: z.number(), cache_duration: z.number() }),
  ),
});

const CONFIG = {
  version: 1,
  config: { k3: { min_tokens_to_hint: 200000, cache_duration: 600 } },
} as const;

const ENVELOPE = { name: 'estimated_cache_duration', config: CONFIG };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  client.reset();
  region = 'mainland-cn';
  baseUrlOverride = undefined;
  cacheDir = undefined;
});

describe('fetchClientConfig', () => {
  it('releases the body of a rejected response instead of holding the socket until GC', async () => {
    let cancelled = 0;
    const response = {
      ok: false,
      status: 503,
      body: {
        cancel: () => {
          cancelled += 1;
          return Promise.resolve();
        },
      },
    } as unknown as Response;
    const fetchImpl = jest.fn(() => Promise.resolve(response));

    const result = await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
    });

    expect(result).toBeUndefined();
    expect(cancelled).toBe(1);
  });

  it('POSTs the config name and unwraps the envelope', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      accessToken: 'tok',
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer tok' }),
      }),
    );

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
    });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.not.objectContaining({ authorization: expect.anything() }),
      }),
    );
  });

  it('returns undefined on non-OK responses', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse('no', 503));

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
      }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined when the payload fails the caller schema', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse({ name: 'estimated_cache_duration', config: { version: 2, config: {} } }),
    );

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
      }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined when the envelope name does not match', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse({ name: 'some_other_config', config: CONFIG }),
    );

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
      }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined when fetch throws', async () => {
    const fetchImpl = jest.fn(async () => {
      throw new Error('offline');
    });

    await expect(
      client.fetch('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
      }),
    ).resolves.toBeUndefined();
  });

  it('POSTs to a custom path when provided', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();

    const first = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
    });
    const second = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now: now + 60_000,
      cacheFile: null,
    });

    expect(first).toEqual(CONFIG);
    expect(second).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refetches when the cache is older than a day', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();

    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
    });
    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now: now + 25 * 60 * 60 * 1000,
      cacheFile: null,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caches each config name independently', async () => {
    const other = { name: 'other_config', config: CONFIG };
    const fetchImpl = jest.fn(async (url: unknown, init?: { body?: string }) =>
      jsonResponse(init?.body?.includes('other') ? other : ENVELOPE),
    );
    const now = Date.now();

    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
    });
    const second = await client.get('other_config', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
    });

    expect(second).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('resolves to undefined when the refetch fails', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse('no', 500));

    await expect(
      client.get('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
        cacheFile: null,
      }),
    ).resolves.toBeUndefined();
  });

  it('partitions the cache by path', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();

    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
    });
    const second = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
      path: '/resource_configs',
    });

    expect(second).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('peeks a custom-path entry only when the path matches', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: null,
      path: '/resource_configs',
    });

    expect(client.peek('estimated_cache_duration', configSchema, now, '/resource_configs')).toEqual(
      CONFIG,
    );
    expect(client.peek('estimated_cache_duration', configSchema, now)).toBeUndefined();
  });
});

describe('peekClientConfig', () => {
  it('returns the cached config only while fresh', async () => {
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    const now = Date.now();
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now: now + 60_000,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.peek('estimated_cache_duration', configSchema, now + 60_000)).toEqual(CONFIG);
  });

  it('serves the disk entry after the in-process cache is dropped (restart)', async () => {
    const now = Date.now();
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: file,
    });

    client.reset();
    const offline = jest.fn(async (): Promise<Response> => {
      throw new Error('offline');
    });
    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: offline as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
    await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      now,
      cacheFile: file,
    });
    expect(
      client.peek('estimated_cache_duration', configSchema, now + 2 * 60 * 60 * 1000),
    ).toBeUndefined();
  });

  it('refetches and rewrites the file when the disk entry is stale', async () => {
    const now = Date.now();
    await writeFile(
      file,
      JSON.stringify({ version: 1, fetchedAt: now - 25 * 60 * 60 * 1000, config: CONFIG }),
    );
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      cacheFile: file,
    });

    expect(result).toEqual(CONFIG);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('still resolves when the cache file cannot be written', async () => {
    const blocker = join(dir, 'blocker');
    await writeFile(blocker, 'x');
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const result = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
      cacheFile: join(blocker, 'nested', 'config.json'),
    });

    expect(result).toEqual(CONFIG);
  });

  it('writes paths that sanitize alike to distinct cache files', async () => {
    const home = await mkdtemp(join(tmpdir(), 'client-configs-home-'));
    cacheDir = join(home, 'cache', 'client-configs');
    try {
      const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));
      const now = Date.now();

      await client.get('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
        now,
        path: '/client_configs',
      });
      await client.get('estimated_cache_duration', configSchema, {
        fetchImpl: fetchImpl as unknown as (
          input: string | URL | Request,
          init?: RequestInit,
        ) => Promise<Response>,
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
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    const data = await client.get('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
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

  it('keeps honoring the KIMI_CODE_BASE_URL override ahead of the profile', async () => {
    baseUrlOverride = 'https://env-api.example.com';
    const fetchImpl = jest.fn(async () => jsonResponse(ENVELOPE));

    await client.fetch('estimated_cache_duration', configSchema, {
      fetchImpl: fetchImpl as unknown as (
        input: string | URL | Request,
        init?: RequestInit,
      ) => Promise<Response>,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('https://env-api.example.com/client_configs'),
      expect.anything(),
    );
  });
});

describe('client upgrade policy', () => {
  it('parses each client minimum independently', () => {
    expect(
      clientUpgradePolicySchema.parse({
        cli_min_version: '0.6.0',
        desktop_min_version: 'invalid',
      }),
    ).toEqual({ cliMinVersion: '0.6.0', desktopMinVersion: null });
    expect(clientUpgradePolicySchema.parse(null)).toEqual({
      cliMinVersion: null,
      desktopMinVersion: null,
    });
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
    const fetchImpl = jest.fn(
      (_input: unknown, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );

    await expect(
      client.fetch('estimated_cache_duration', z.object({ version: z.number() }), {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 20,
      }),
    ).resolves.toBeUndefined();
  });
});
