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
  readonly refresh?: boolean;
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

export type ClientConfigFetchResult<Q extends readonly ClientConfigQuery[]> =
  | { readonly ok: true; readonly values: ClientConfigValues<Q> }
  | { readonly ok: false; readonly kind: ClientConfigRequestFailure };

interface CacheEntry {
  readonly fetchedAt: number;
  readonly data: unknown;
}

interface InFlightEntry {
  readonly accessToken: string | undefined;
  readonly fetchImpl: typeof fetch | undefined;
  readonly promise: Promise<unknown>;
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

export async function fetchClientConfigs<const Q extends readonly ClientConfigQuery[]>(
  baseUrl: string,
  queries: Q,
  options: Pick<
    ClientConfigFetchOptions,
    'path' | 'accessToken' | 'headers' | 'signal' | 'fetchImpl' | 'timeoutMs'
  > = {},
): Promise<ClientConfigFetchResult<Q>> {
  const response = await requestClientConfigs(
    baseUrl,
    queries.map((query) => query.name),
    options,
  );
  if (!response.ok) return response;
  const values = queries.map((query) => {
    const raw = response.configs[query.name];
    if (raw === undefined) return undefined;
    const parsed = query.schema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  });
  return { ok: true, values: values as ClientConfigValues<Q> };
}

export class ClientConfigClient {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();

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
    const pending: Promise<unknown>[] = [];
    const toFetch: number[] = [];

    for (const [index, query] of queries.entries()) {
      const policy = query.cache ?? 'disk';
      if (policy === 'none') {
        toFetch.push(index);
        continue;
      }
      const key = this.cacheKeyFor(region, query.name, options.path);
      const flight = this.inFlight.get(key);
      if (
        flight !== undefined &&
        flight.accessToken === options.accessToken &&
        flight.fetchImpl === options.fetchImpl
      ) {
        pending.push(
          flight.promise.then((value) => {
            results[index] = value;
          }),
        );
        continue;
      }
      if (query.refresh === true) {
        toFetch.push(index);
        continue;
      }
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
      toFetch.push(index);
    }

    if (toFetch.length > 0) {
      const flights: (InFlightEntry | undefined)[] = toFetch.map(() => undefined);
      const values = fetchClientConfigs(
        this.baseUrl(region),
        toFetch.map((index) => queries[index]!),
        options,
      ).then(async (response) => {
        if (!response.ok || options.signal?.aborted === true) {
          return toFetch.map(() => undefined);
        }
        return Promise.all(
          toFetch.map(async (index, position) => {
            const query = queries[index]!;
            const policy = query.cache ?? 'disk';
            const value: unknown = response.values[position];
            const key = this.cacheKeyFor(region, query.name, options.path);
            if (
              policy === 'none' ||
              value === undefined ||
              this.inFlight.get(key) !== flights[position]
            ) {
              return value;
            }
            this.cache.set(key, { fetchedAt: now, data: value });
            if (policy === 'disk') {
              const file = this.cacheFileFor(region, query.name, options);
              if (file !== undefined) await writeDiskCache(file, value, now);
            }
            return value;
          }),
        );
      });
      for (const [position, index] of toFetch.entries()) {
        const query = queries[index]!;
        const promise = values.then((resolved) => {
          results[index] = resolved[position];
        });
        if ((query.cache ?? 'disk') === 'none') {
          pending.push(promise);
          continue;
        }
        const key = this.cacheKeyFor(region, query.name, options.path);
        if (query.refresh === true) this.cache.delete(key);
        const entry: InFlightEntry = {
          accessToken: options.accessToken,
          fetchImpl: options.fetchImpl,
          promise: values.then((resolved) => resolved[position]),
        };
        flights[position] = entry;
        this.inFlight.set(key, entry);
        pending.push(
          promise.finally(() => {
            if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
          }),
        );
      }
    }

    await Promise.all(pending);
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
      this.inFlight.clear();
    } else {
      const key = this.cacheKeyFor(this.region(), name, path);
      this.cache.delete(key);
      this.inFlight.delete(key);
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
