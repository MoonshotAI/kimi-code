import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { z } from 'zod';

export const CLIENT_CONFIGS_PATH = '/client_configs';
export const RESOURCE_CONFIGS_PATH = '/resource_configs';

const CONFIG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

export type ClientConfigCachePolicy = 'none' | 'memory' | 'disk';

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

class RequestSlot {
  settled = false;
  dead = false;
  private value: unknown;
  private activeWaiters = 0;
  private readonly waiters = new Set<(value: unknown) => void>();
  private readonly deadListeners: (() => void)[] = [];

  wait(signal: AbortSignal | undefined): Promise<unknown> {
    if (signal?.aborted === true) {
      return Promise.resolve(undefined);
    }
    if (this.settled) {
      return Promise.resolve(this.value);
    }
    this.activeWaiters += 1;
    return new Promise<unknown>((resolve) => {
      let done = false;
      const onAbort = (): void => {
        if (done) return;
        done = true;
        this.waiters.delete(finish);
        resolve(undefined);
        this.activeWaiters -= 1;
        if (this.activeWaiters === 0 && !this.settled && !this.dead) {
          this.dead = true;
          const listeners = this.deadListeners.splice(0);
          for (const listener of listeners) {
            listener();
          }
        }
      };
      const finish = (val: unknown): void => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(val);
      };
      this.waiters.add(finish);
      if (signal !== undefined) {
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }
    });
  }

  onDead(listener: () => void): void {
    if (this.dead) {
      listener();
      return;
    }
    if (!this.settled) {
      this.deadListeners.push(listener);
    }
  }

  resolve(value: unknown): void {
    if (this.settled) return;
    this.settled = true;
    this.value = value;
    this.deadListeners.length = 0;
    const current = [...this.waiters];
    this.waiters.clear();
    for (const finish of current) {
      finish(value);
    }
  }
}

interface InFlightEntry {
  readonly key: string;
  readonly baseUrl: string;
  readonly accessToken: string | undefined;
  readonly headersKey: string;
  readonly fetchImpl: typeof fetch | undefined;
  mayUseDisk: boolean;
  readonly slot: RequestSlot;
}

interface PendingItem {
  readonly index: number;
  readonly query: ClientConfigQuery;
  readonly policy: ClientConfigCachePolicy;
  readonly file: string | undefined;
  readonly entry: InFlightEntry | undefined;
  readonly slot: RequestSlot;
}

interface PendingDiskItem extends PendingItem {
  readonly file: string;
  readonly entry: InFlightEntry;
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

type InternalRequestResult =
  | { readonly ok: true; readonly configs: Readonly<Record<string, unknown>>; readonly status: number }
  | { readonly ok: false; readonly kind: ClientConfigRequestFailure; readonly status?: number };

async function requestClientConfigsInternal(
  baseUrl: string,
  names: readonly string[],
  options: Pick<
    ClientConfigFetchOptions,
    'path' | 'accessToken' | 'headers' | 'signal' | 'fetchImpl' | 'timeoutMs'
  > = {},
): Promise<InternalRequestResult> {
  if (names.length === 0) return { ok: true, configs: {}, status: 200 };
  const path = options.path ?? CLIENT_CONFIGS_PATH;
  if (names.length > 1 && path !== CLIENT_CONFIGS_PATH) {
    const results = await Promise.all(
      names.map((name) => requestClientConfigsInternal(baseUrl, [name], options)),
    );
    const configs: Record<string, unknown> = {};
    for (const result of results) {
      if (!result.ok) return result;
      Object.assign(configs, result.configs);
    }
    return { ok: true, configs, status: 200 };
  }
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
    if (error instanceof SyntaxError) return { ok: false, kind: 'invalid_schema', status: response.status };
    return { ok: false, kind: isTimeout(error, timeout) ? 'timeout' : 'network_error' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, kind: 'invalid_schema', status: response.status };
  }
  if (batch) {
    const configs: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (value !== null) {
        configs[key] = value;
      }
    }
    return { ok: true, configs, status: response.status };
  }
  const envelope = body as Record<string, unknown>;
  if (envelope['name'] !== names[0]) return { ok: true, configs: {}, status: response.status };
  return { ok: true, configs: { [names[0]!]: envelope['config'] }, status: response.status };
}

export async function requestClientConfigs(
  baseUrl: string,
  names: readonly string[],
  options: Pick<
    ClientConfigFetchOptions,
    'path' | 'accessToken' | 'headers' | 'signal' | 'fetchImpl' | 'timeoutMs'
  > = {},
): Promise<ClientConfigRequestResult> {
  const result = await requestClientConfigsInternal(baseUrl, names, options);
  return result.ok ? { ok: true, configs: result.configs } : { ok: false, kind: result.kind };
}

export async function fetchClientConfigs<const Q extends readonly ClientConfigQuery[]>(
  baseUrl: string,
  queries: Q,
  options: Pick<
    ClientConfigFetchOptions,
    'path' | 'accessToken' | 'headers' | 'signal' | 'fetchImpl' | 'timeoutMs'
  > = {},
): Promise<ClientConfigFetchResult<Q>> {
  if (queries.length === 0) {
    return { ok: true, values: [] as unknown as ClientConfigValues<Q> };
  }
  const names = [...new Set(queries.map((query) => query.name))];
  const response = await requestClientConfigs(baseUrl, names, options);
  if (!response.ok) return { ok: false, kind: response.kind };
  const values = queries.map((query) => {
    const raw = response.configs[query.name];
    if (raw === undefined) return undefined;
    const parsed = query.schema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  });
  return { ok: true, values: values as ClientConfigValues<Q> };
}

export class ClientConfigClient<R extends string = string> {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(private readonly environment: ClientConfigEnvironment<R>) {}

  region(): R {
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
    if (options.signal?.aborted === true || queries.length === 0) {
      return Array.from({ length: queries.length }) as ClientConfigValues<Q>;
    }
    const now = options.now ?? Date.now();
    const region = this.region();
    const baseUrl = this.baseUrl(region);
    const headersKey = normalizeHeaders(options.headers);
    const results: unknown[] = Array.from({ length: queries.length });
    const waiterPromises: Promise<void>[] = [];
    const diskItems: PendingDiskItem[] = [];
    const networkItems: PendingItem[] = [];

    for (const [index, query] of queries.entries()) {
      const policy = query.cache ?? 'disk';
      if (policy === 'none') {
        const slot = new RequestSlot();
        waiterPromises.push(
          slot.wait(options.signal).then((value) => {
            results[index] = value;
          }),
        );
        networkItems.push({
          index,
          query,
          policy: 'none',
          file: undefined,
          entry: undefined,
          slot,
        });
        continue;
      }

      const key = this.cacheKeyFor(region, query.name, options.path);
      const flight = this.inFlight.get(key);
      if (
        canReuseInFlight(
          flight,
          baseUrl,
          options.accessToken,
          headersKey,
          options.fetchImpl,
          query.refresh === true,
        )
      ) {
        waiterPromises.push(
          flight.slot.wait(options.signal).then((value) => {
            results[index] = value;
          }),
        );
        continue;
      }

      if (query.refresh !== true) {
        const hit = this.cache.get(key);
        if (hit !== undefined && now - hit.fetchedAt < CONFIG_CACHE_TTL_MS) {
          results[index] = hit.data;
          continue;
        }
      } else {
        this.cache.delete(key);
      }

      const file = policy === 'disk' ? this.cacheFileFor(region, query.name, options) : undefined;
      const shouldReadDisk = policy === 'disk' && query.refresh !== true && file !== undefined;
      const slot = new RequestSlot();
      const entry: InFlightEntry = {
        key,
        baseUrl,
        accessToken: options.accessToken,
        headersKey,
        fetchImpl: options.fetchImpl,
        mayUseDisk: shouldReadDisk,
        slot,
      };
      slot.onDead(() => {
        if (this.inFlight.get(key) === entry) {
          this.inFlight.delete(key);
        }
      });
      this.inFlight.set(key, entry);
      waiterPromises.push(
        slot.wait(options.signal).then((value) => {
          results[index] = value;
        }),
      );

      if (shouldReadDisk) {
        diskItems.push({
          index,
          query,
          policy: 'disk',
          file,
          entry,
          slot,
        });
      } else {
        networkItems.push({
          index,
          query,
          policy,
          file,
          entry,
          slot,
        });
      }
    }

    if (diskItems.length > 0 || networkItems.length > 0) {
      void this.resolvePendingItems(baseUrl, now, options, diskItems, networkItems);
    }

    await Promise.all(waiterPromises);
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

  async lookup<S extends z.ZodType>(
    name: string,
    schema: S,
    options: ClientConfigFetchOptions = {},
  ): Promise<ClientConfigLookup<z.infer<S>>> {
    const response = await requestClientConfigsInternal(this.baseUrl(this.region()), [name], {
      path: options.path,
      accessToken: options.accessToken,
      headers: options.headers,
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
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

  reset(name?: string, path?: string): void {
    if (name === undefined) {
      this.cache.clear();
      this.inFlight.clear();
      return;
    }
    const suffix = `:${path ?? CLIENT_CONFIGS_PATH}:${name}`;
    for (const key of this.cache.keys()) {
      if (key.endsWith(suffix)) this.cache.delete(key);
    }
    for (const key of this.inFlight.keys()) {
      if (key.endsWith(suffix)) this.inFlight.delete(key);
    }
  }

  private settleItem(item: PendingItem, value: unknown): void {
    if (item.entry !== undefined && this.inFlight.get(item.entry.key) === item.entry) {
      this.inFlight.delete(item.entry.key);
    }
    item.slot.resolve(value);
  }

  private async resolvePendingItems(
    baseUrl: string,
    now: number,
    options: ClientConfigFetchOptions,
    diskItems: readonly PendingDiskItem[],
    networkItems: PendingItem[],
  ): Promise<void> {
    try {
      if (diskItems.length > 0) {
        const diskHits = await Promise.all(
          diskItems.map((item) => readDiskCache(item.file, item.query.schema, now)),
        );
        for (const [position, item] of diskItems.entries()) {
          const diskHit = diskHits[position];
          if (diskHit !== undefined) {
            if (!item.slot.dead && this.inFlight.get(item.entry.key) === item.entry) {
              this.cache.set(item.entry.key, diskHit);
            }
            this.settleItem(item, item.slot.dead ? undefined : diskHit.data);
          } else if (!item.slot.dead) {
            item.entry.mayUseDisk = false;
            networkItems.push(item);
          } else {
            this.settleItem(item, undefined);
          }
        }
      }

      const unsettledNetworkItems: PendingItem[] = [];
      for (const item of networkItems) {
        if (item.slot.dead) {
          this.settleItem(item, undefined);
        } else {
          unsettledNetworkItems.push(item);
        }
      }
      if (unsettledNetworkItems.length === 0) return;
      const liveNetworkItems = unsettledNetworkItems.toSorted((a, b) => a.index - b.index);

      const batchController = new AbortController();
      const maybeAbortBatch = (): void => {
        if (!batchController.signal.aborted && liveNetworkItems.every((item) => item.slot.dead)) {
          batchController.abort();
        }
      };
      for (const item of liveNetworkItems) {
        item.slot.onDead(maybeAbortBatch);
      }
      maybeAbortBatch();
      if (batchController.signal.aborted) {
        for (const item of liveNetworkItems) this.settleItem(item, undefined);
        return;
      }

      const response = await fetchClientConfigs(
        baseUrl,
        liveNetworkItems.map((item) => item.query),
        {
          path: options.path,
          accessToken: options.accessToken,
          headers: options.headers,
          signal: batchController.signal,
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
        },
      );
      if (!response.ok || batchController.signal.aborted) {
        for (const item of liveNetworkItems) this.settleItem(item, undefined);
        return;
      }

      await Promise.all(
        liveNetworkItems.map(async (item, position) => {
          const value: unknown = response.values[position];
          try {
            if (
              item.policy !== 'none' &&
              value !== undefined &&
              !item.slot.dead &&
              item.entry !== undefined &&
              this.inFlight.get(item.entry.key) === item.entry
            ) {
              if (item.policy === 'disk' && item.file !== undefined) {
                await writeDiskCache(item.file, value, now);
              }
              if (!item.slot.dead && this.inFlight.get(item.entry.key) === item.entry) {
                this.cache.set(item.entry.key, { fetchedAt: now, data: value });
              }
            }
          } finally {
            this.settleItem(item, item.slot.dead ? undefined : value);
          }
        }),
      );
    } catch {
      for (const item of [...diskItems, ...networkItems]) {
        if (!item.slot.settled) this.settleItem(item, undefined);
      }
    }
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

function canReuseInFlight(
  flight: InFlightEntry | undefined,
  baseUrl: string,
  accessToken: string | undefined,
  headersKey: string,
  fetchImpl: typeof fetch | undefined,
  refresh: boolean,
): flight is InFlightEntry {
  if (flight === undefined) return false;
  if (flight.slot.dead || flight.slot.settled) return false;
  if (flight.baseUrl !== baseUrl) return false;
  if (flight.accessToken !== accessToken) return false;
  if (flight.headersKey !== headersKey) return false;
  if (flight.fetchImpl !== fetchImpl) return false;
  if (refresh && flight.mayUseDisk) return false;
  return true;
}

function normalizeHeaders(headers: Readonly<Record<string, string>> | undefined): string {
  if (headers === undefined) return '';
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === 'accept' || lower === 'content-type') continue;
    map.set(lower, value);
  }
  if (map.size === 0) return '';
  const sorted = [...map.entries()].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(sorted);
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
