import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { z } from 'zod';

export const CLIENT_CONFIGS_PATH = '/client_configs';
export const RESOURCE_CONFIGS_PATH = '/resource_configs';

const CONFIG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

export interface ClientConfigEnvironment<R extends string = string> {
  readonly region: () => R;
  readonly baseUrlFor: (region: R) => string;
  readonly cacheDir: () => string | undefined;
}

export interface ClientConfigFetchOptions {
  readonly path?: string;
  readonly accessToken?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: number;
  readonly timeoutMs?: number;
  readonly cacheFile?: string | null;
}

export type ClientConfigLookup<T> =
  | { readonly status: 'found'; readonly config: T }
  | { readonly status: 'missing' }
  | { readonly status: 'failed' };

interface CacheEntry {
  readonly fetchedAt: number;
  readonly data: unknown;
}

const cacheFileEnvelopeSchema = z.object({
  version: z.literal(1),
  fetchedAt: z.number(),
  config: z.preprocess((value) => value, z.unknown()),
});

export class ClientConfigClient<R extends string = string> {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly environment: ClientConfigEnvironment<R>) {}

  region(): R {
    return this.environment.region();
  }

  async get<S extends z.ZodType>(
    name: string,
    schema: S,
    options: ClientConfigFetchOptions = {},
  ): Promise<z.infer<S> | undefined> {
    const now = options.now ?? Date.now();
    const region = this.region();
    const key = this.cacheKeyFor(region, name, options.path);
    const hit = this.cache.get(key);
    if (hit !== undefined && now - hit.fetchedAt < CONFIG_CACHE_TTL_MS) {
      return hit.data as z.infer<S>;
    }
    const file = this.cacheFileFor(region, name, options);
    if (file !== undefined) {
      const diskHit = await readDiskCache(file, schema, now);
      if (diskHit !== undefined) {
        this.cache.set(key, diskHit);
        return diskHit.data as z.infer<S>;
      }
    }
    const data = await this.request(region, name, schema, options);
    if (data === undefined) return undefined;
    this.cache.set(key, { fetchedAt: now, data });
    if (file !== undefined) await writeDiskCache(file, data, now);
    return data;
  }

  peek<S extends z.ZodType>(
    name: string,
    schema: S,
    now: number = Date.now(),
    path?: string,
  ): z.infer<S> | undefined {
    const hit = this.cache.get(this.cacheKeyFor(this.region(), name, path));
    if (hit === undefined || now - hit.fetchedAt >= CONFIG_CACHE_TTL_MS) return undefined;
    const parsed = schema.safeParse(hit.data);
    return parsed.success ? (parsed.data as z.infer<S>) : undefined;
  }

  fetch<S extends z.ZodType>(
    name: string,
    schema: S,
    options: ClientConfigFetchOptions = {},
  ): Promise<z.infer<S> | undefined> {
    return this.request(this.region(), name, schema, options);
  }

  lookup<S extends z.ZodType>(
    name: string,
    schema: S,
    options: ClientConfigFetchOptions = {},
  ): Promise<ClientConfigLookup<z.infer<S>>> {
    return this.requestLookup(this.region(), name, schema, options);
  }

  reset(name?: string, path?: string): void {
    if (name === undefined) {
      this.cache.clear();
    } else {
      this.cache.delete(this.cacheKeyFor(this.region(), name, path));
    }
  }

  private async request<S extends z.ZodType>(
    region: R,
    name: string,
    schema: S,
    options: ClientConfigFetchOptions,
  ): Promise<z.infer<S> | undefined> {
    const result = await this.requestLookup(region, name, schema, options);
    return result.status === 'found' ? result.config : undefined;
  }

  private async requestLookup<S extends z.ZodType>(
    region: R,
    name: string,
    schema: S,
    options: ClientConfigFetchOptions,
  ): Promise<ClientConfigLookup<z.infer<S>>> {
    const fetchFn = options.fetchImpl ?? fetch;
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
    };
    if (options.accessToken !== undefined) {
      headers['authorization'] = `Bearer ${options.accessToken}`;
    }
    try {
      const response = await fetchFn(
        `${this.baseUrl(region)}${options.path ?? CLIENT_CONFIGS_PATH}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ name }),
          signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
        },
      );
      if (response.status === 404) return { status: 'missing' };
      if (!response.ok) return { status: 'failed' };
      const body: unknown = await response.json();
      if (typeof body !== 'object' || body === null) return { status: 'failed' };
      const envelope = body as Record<string, unknown>;
      if (envelope['name'] !== name) return { status: 'failed' };
      const parsed = schema.safeParse(envelope['config']);
      return parsed.success
        ? { status: 'found', config: parsed.data as z.infer<S> }
        : { status: 'failed' };
    } catch {
      return { status: 'failed' };
    }
  }

  private baseUrl(region: R): string {
    return this.environment.baseUrlFor(region).replace(/\/+$/, '');
  }

  private cacheKeyFor(region: R, name: string, path: string | undefined): string {
    return `${region}:${path ?? CLIENT_CONFIGS_PATH}:${name}`;
  }

  private cacheFileFor(
    region: R,
    name: string,
    options: ClientConfigFetchOptions,
  ): string | undefined {
    if (options.cacheFile === null) return undefined;
    if (options.cacheFile !== undefined) return options.cacheFile;
    const dir = this.environment.cacheDir();
    if (dir === undefined) return undefined;
    return join(dir, `${encodeURIComponent(this.cacheKeyFor(region, name, options.path))}.json`);
  }
}

async function readDiskCache(
  file: string,
  schema: z.ZodType,
  now: number,
): Promise<CacheEntry | undefined> {
  let envelope: z.infer<typeof cacheFileEnvelopeSchema> | undefined;
  try {
    const raw = await readFile(file, 'utf-8');
    envelope = cacheFileEnvelopeSchema.parse(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
  if (now - envelope.fetchedAt >= CONFIG_CACHE_TTL_MS) return undefined;
  const parsed = schema.safeParse(envelope.config);
  return parsed.success ? { fetchedAt: envelope.fetchedAt, data: parsed.data } : undefined;
}

async function writeDiskCache(file: string, data: unknown, now: number): Promise<void> {
  const tmpPath = join(
    dirname(file),
    `.${basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  try {
    const parsed = cacheFileEnvelopeSchema.parse({ version: 1, fetchedAt: now, config: data });
    await mkdir(dirname(file), { recursive: true });
    await writeFile(tmpPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
    await rename(tmpPath, file);
  } catch {
    await unlink(tmpPath).catch(() => {});
  }
}
