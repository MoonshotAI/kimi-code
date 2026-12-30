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
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly now?: number;
  readonly timeoutMs?: number;
  readonly cacheFile?: string | null;
}

export type ClientConfigLookup<T> =
  | { readonly status: 'found'; readonly config: T }
  | { readonly status: 'missing' }
  | { readonly status: 'failed' };

export type ClientConfigRequestFailure =
  | 'http_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_schema';

export type ClientConfigRequestResult =
  | { readonly ok: true; readonly configs: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly kind: ClientConfigRequestFailure; readonly status?: number };

interface CacheEntry<T = unknown> {
  readonly fetchedAt: number;
  readonly data: T;
}

const cacheFileEnvelopeSchema = z.object({
  version: z.literal(1),
  fetchedAt: z.number(),
  config: z.preprocess((value) => value, z.unknown()),
});

export function resolveClientConfigsBaseUrl(
  defaultBaseUrl: string,
  baseUrlOverride?: string,
): string {
  const trimmed = baseUrlOverride?.trim();
  const base = trimmed !== undefined && trimmed.length > 0 ? trimmed : defaultBaseUrl;
  return base.replace(/\/+$/, '');
}

export async function requestClientConfigs(
  baseUrl: string,
  names: readonly string[],
  options: Pick<ClientConfigFetchOptions, 'accessToken' | 'headers' | 'signal' | 'fetchImpl' | 'timeoutMs'> = {},
): Promise<ClientConfigRequestResult> {
  const unique = [...new Set(names)];
  if (unique.length === 0) return { ok: true, configs: {} };
  return postConfigs(baseUrl, CLIENT_CONFIGS_PATH, unique, options);
}

async function postConfigs(
  baseUrl: string,
  path: string,
  names: readonly string[],
  options: ClientConfigFetchOptions,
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
  if (!response.ok) return { ok: false, kind: 'http_error', status: response.status };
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
  if (batch) {
    const configs = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null));
    return { ok: true, configs };
  }
  const envelope = body as Record<string, unknown>;
  if (envelope['name'] !== names[0]) return { ok: true, configs: {} };
  return { ok: true, configs: { [names[0]!]: envelope['config'] } };
}

export class ClientConfigClient<R extends string = string> {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly pending = new Map<string, object>();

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

    const request = {};
    this.pending.set(key, request);
    const current = () => this.pending.get(key) === request && !options.signal?.aborted;
    try {
      const file = this.cacheFileFor(region, name, options);
      if (file !== undefined) {
        const diskHit = await readDiskCache(file, schema, now);
        if (diskHit !== undefined) {
          if (current()) this.cache.set(key, diskHit);
          return diskHit.data;
        }
      }
      const result = await this.requestLookup(region, name, schema, options);
      if (result.status !== 'found') return undefined;
      if (current()) {
        this.cache.set(key, { fetchedAt: now, data: result.config });
        if (file !== undefined) await writeDiskCache(file, result.config, now);
      }
      return result.config;
    } finally {
      if (this.pending.get(key) === request) this.pending.delete(key);
    }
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
    const result = await this.lookup(name, schema, options);
    return result.status === 'found' ? result.config : undefined;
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
      this.pending.clear();
      return;
    }
    const suffix = `:${path ?? CLIENT_CONFIGS_PATH}:${name}`;
    for (const key of this.cache.keys()) {
      if (key.endsWith(suffix)) this.cache.delete(key);
    }
    for (const key of this.pending.keys()) {
      if (key.endsWith(suffix)) this.pending.delete(key);
    }
  }

  private async requestLookup<S extends z.ZodType>(
    region: R,
    name: string,
    schema: S,
    options: ClientConfigFetchOptions,
  ): Promise<ClientConfigLookup<z.infer<S>>> {
    const response = await postConfigs(this.baseUrl(region), options.path ?? CLIENT_CONFIGS_PATH, [name], options);
    if (!response.ok) {
      return response.kind === 'http_error' && response.status === 404
        ? { status: 'missing' }
        : { status: 'failed' };
    }
    if (!Object.hasOwn(response.configs, name)) return { status: 'failed' };
    const parsed = schema.safeParse(response.configs[name]);
    return parsed.success
      ? { status: 'found', config: parsed.data as z.infer<S> }
      : { status: 'failed' };
  }

  private baseUrl(region: R): string {
    return this.environment.baseUrlFor(region).trim().replace(/\/+$/, '');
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

function isTimeout(error: unknown, timeout: AbortSignal): boolean {
  return timeout.aborted || (error instanceof Error && error.name === 'TimeoutError');
}

async function readDiskCache<S extends z.ZodType>(
  file: string,
  schema: S,
  now: number,
): Promise<CacheEntry<z.infer<S>> | undefined> {
  let envelope: z.infer<typeof cacheFileEnvelopeSchema> | undefined;
  try {
    const raw = await readFile(file, 'utf-8');
    envelope = cacheFileEnvelopeSchema.parse(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
  if (now - envelope.fetchedAt >= CONFIG_CACHE_TTL_MS) return undefined;
  const parsed = schema.safeParse(envelope.config);
  return parsed.success ? { fetchedAt: envelope.fetchedAt, data: parsed.data as z.infer<S> } : undefined;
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
