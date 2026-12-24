import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { z } from 'zod';

import { KIMI_REGION_PROFILES, type KimiRegion } from './region';

export const CLIENT_CONFIGS_PATH = '/client_configs';
export const RESOURCE_CONFIGS_PATH = '/resource_configs';

const CONFIG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

export type ClientConfigCachePolicy = 'none' | 'memory' | 'disk';

export interface ClientConfigEnvironment {
  readonly region: () => KimiRegion;
  readonly baseUrlOverride: () => string | undefined;
  readonly cacheDir: () => string | undefined;
}

export interface ClientConfigFetchOptions {
  readonly path?: string;
  readonly accessToken?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly now?: number;
  readonly timeoutMs?: number;
  readonly cacheFile?: string | null;
}

export interface ClientConfigQuery<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly schema: S;
  readonly cache?: ClientConfigCachePolicy;
}

export type ClientConfigValues<Q extends readonly ClientConfigQuery[]> = {
  -readonly [K in keyof Q]: Q[K] extends ClientConfigQuery<infer S> ? z.infer<S> | undefined : never;
};

export type ClientConfigRequestFailure =
  | 'http_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_schema';

export type ClientConfigRequestResult =
  | { readonly ok: true; readonly configs: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly kind: ClientConfigRequestFailure };

interface CacheEntry {
  readonly fetchedAt: number;
  readonly data: unknown;
}

const cacheFileEnvelopeSchema = z.object({
  version: z.literal(1),
  fetchedAt: z.number(),
  config: z.unknown(),
});

export async function requestClientConfigs(
  baseUrl: string,
  names: readonly string[],
  options: Pick<
    ClientConfigFetchOptions,
    'path' | 'accessToken' | 'headers' | 'signal' | 'fetchImpl' | 'timeoutMs'
  > = {},
): Promise<ClientConfigRequestResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    ...options.headers,
    accept: 'application/json',
    'content-type': 'application/json',
  };
  if (options.accessToken !== undefined) {
    headers['authorization'] = `Bearer ${options.accessToken}`;
  }
  const batch = names.length > 1;
  const path = options.path ?? CLIENT_CONFIGS_PATH;
  const timeout = AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS);
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout]);
  let response: Response;
  try {
    response = await fetchFn(
      `${baseUrl.replace(/\/+$/, '')}${batch ? `${path}/batch` : path}`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(batch ? { names } : { name: names[0] }),
        signal,
      },
    );
  } catch (error) {
    return { ok: false, kind: isTimeout(error, timeout) ? 'timeout' : 'network_error' };
  }
  if (!response.ok) return { ok: false, kind: 'http_error' };
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return { ok: false, kind: 'invalid_schema' };
    return { ok: false, kind: isTimeout(error, timeout) ? 'timeout' : 'network_error' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, kind: 'invalid_schema' };
  }
  if (batch) return { ok: true, configs: body as Record<string, unknown> };
  const envelope = body as Record<string, unknown>;
  if (envelope['name'] !== names[0]) return { ok: true, configs: {} };
  return { ok: true, configs: { [names[0]!]: envelope['config'] } };
}

export class ClientConfigClient {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly environment: ClientConfigEnvironment) {}

  region(): KimiRegion {
    return this.environment.region();
  }

  async get<S extends z.ZodType>(
    name: string,
    schema: S,
    options: ClientConfigFetchOptions = {},
  ): Promise<z.infer<S> | undefined> {
    const [value] = await this.getMany([{ name, schema, cache: 'disk' }], options);
    return value;
  }

  async getMany<const Q extends readonly ClientConfigQuery[]>(
    queries: Q,
    options: ClientConfigFetchOptions = {},
  ): Promise<ClientConfigValues<Q>> {
    const now = options.now ?? Date.now();
    const region = this.region();
    const results: unknown[] = Array.from({ length: queries.length });
    const misses: number[] = [];

    for (const [index, query] of queries.entries()) {
      const policy = query.cache ?? 'disk';
      if (policy === 'none') {
        misses.push(index);
        continue;
      }
      const key = this.cacheKeyFor(region, query.name, options.path);
      const hit = this.cache.get(key);
      if (hit !== undefined && now - hit.fetchedAt < CONFIG_CACHE_TTL_MS) {
        results[index] = hit.data;
        continue;
      }
      const file = policy === 'disk' ? this.cacheFileFor(region, query.name, options) : undefined;
      const diskHit = file === undefined ? undefined : await readDiskCache(file, query.schema, now);
      if (diskHit !== undefined) {
        this.cache.set(key, diskHit);
        results[index] = diskHit.data;
        continue;
      }
      misses.push(index);
    }

    if (misses.length === 0) return results as ClientConfigValues<Q>;

    const response = await requestClientConfigs(
      this.baseUrl(region),
      misses.map((index) => queries[index]!.name),
      options,
    );
    if (!response.ok || options.signal?.aborted === true) return results as ClientConfigValues<Q>;

    for (const index of misses) {
      const query = queries[index]!;
      const raw = response.configs[query.name];
      if (raw === undefined) continue;
      const parsed = query.schema.safeParse(raw);
      if (!parsed.success) continue;
      results[index] = parsed.data;
      const policy = query.cache ?? 'disk';
      if (policy === 'none') continue;
      this.cache.set(this.cacheKeyFor(region, query.name, options.path), {
        fetchedAt: now,
        data: parsed.data,
      });
      if (policy === 'disk') {
        const file = this.cacheFileFor(region, query.name, options);
        if (file !== undefined) await writeDiskCache(file, parsed.data, now);
      }
    }
    return results as ClientConfigValues<Q>;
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

  async fetch<S extends z.ZodType>(
    name: string,
    schema: S,
    options: ClientConfigFetchOptions = {},
  ): Promise<z.infer<S> | undefined> {
    const [value] = await this.getMany([{ name, schema, cache: 'none' }], options);
    return value;
  }

  reset(name?: string, path?: string): void {
    if (name === undefined) {
      this.cache.clear();
    } else {
      this.cache.delete(this.cacheKeyFor(this.region(), name, path));
    }
  }

  private baseUrl(region: KimiRegion): string {
    const base =
      this.environment.baseUrlOverride() ?? KIMI_REGION_PROFILES[region].baseUrl;
    return base.replace(/\/+$/, '');
  }

  private cacheKeyFor(region: KimiRegion, name: string, path: string | undefined): string {
    return `${region}:${path ?? CLIENT_CONFIGS_PATH}:${name}`;
  }

  private cacheFileFor(
    region: KimiRegion,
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

function isTimeout(error: unknown, timeout: AbortSignal): boolean {
  return timeout.aborted || (error instanceof Error && error.name === 'TimeoutError');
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
