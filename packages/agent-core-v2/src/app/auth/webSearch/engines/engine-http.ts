import { isProxyConfigured, makeNoProxyMatcher, resolveNoProxy } from '#/_base/utils/proxy';
import { ProxyAgent, type Dispatcher } from '#/_base/utils/undici-npm';
import { IHostTimers } from '#/os/interface/hostTimers';

import { undiciFetch } from './engine-undici';
import { h3Fetch, h3OriginState, isBunRuntime, markH3Origin, scheduleH3Probe } from './http3';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const DEFAULT_TIMEOUT_MS = 15_000;

const SYSTEM_HOST_TIMERS: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export interface EngineRequestOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  method?: 'GET' | 'POST';
  body?: string;

  signal?: AbortSignal;

  manualRedirect?: boolean;

  timers?: IHostTimers;
}

export interface EngineHttpResponse {
  ok: boolean;
  status: number;
  statusText: string;
  text(): Promise<string>;
  stream(): ReadableStream<Uint8Array> | null;
  header(name: string): string | null;
}

let dispatcherCache: Dispatcher | undefined;

function dispatcherFor(url: string): Dispatcher | undefined {
  if (!isProxyConfigured(process.env)) return undefined;
  const proxyUrl =
    process.env['HTTPS_PROXY'] ??
    process.env['https_proxy'] ??
    process.env['HTTP_PROXY'] ??
    process.env['http_proxy'];
  if (proxyUrl === undefined || proxyUrl === '') return undefined;
  const noProxy = makeNoProxyMatcher(resolveNoProxy(process.env));
  const parsed = new URL(url);
  const port = parsed.port !== '' ? parsed.port : parsed.protocol === 'https:' ? '443' : '80';
  if (noProxy(parsed.hostname, port)) return undefined;
  dispatcherCache ??= new ProxyAgent(proxyUrl) as unknown as Dispatcher;
  return dispatcherCache;
}

function toEngineResponse(response: Response): EngineHttpResponse {
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    text: () => response.text(),
    stream: () => response.body,
    header: (name: string) => response.headers.get(name),
  };
}

async function bunH3EngineFetch(
  url: string,
  options: EngineRequestOptions,
  timeoutMs: number,
): Promise<EngineHttpResponse> {
  const response = await h3Fetch(url, {
    method: options.method ?? 'GET',
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...options.headers,
    },
    body: options.body,
    signal: options.signal,
    timeoutMs,
    timers: options.timers,
  });
  return toEngineResponse(response);
}

export async function engineFetch(
  url: string,
  options: EngineRequestOptions = {},
): Promise<EngineHttpResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timers = options.timers ?? SYSTEM_HOST_TIMERS;
  const origin = new URL(url).origin;
  const dispatcher = dispatcherFor(url);

  const h3Eligible = isBunRuntime() && process.env['KIMI_CODE_SEARCH_H3'] !== '0';
  if (h3Eligible && h3OriginState(origin) === 'ok') {
    try {
      return await bunH3EngineFetch(url, options, timeoutMs);
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      markH3Origin(origin, 'dead');
    }
  }

  const controller = new AbortController();
  const timer = timers.setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  const signal =
    options.signal !== undefined
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    timers.clearTimeout(timer);
  };

  try {
    const response = await undiciFetch(url, {
      method: options.method ?? 'GET',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...options.headers,
      },
      body: options.body,
      redirect: options.manualRedirect === true ? 'manual' : 'follow',
      signal,
      ...(dispatcher !== undefined ? { dispatcher } : {}),
    });

    if (
      h3Eligible &&
      h3OriginState(origin) === 'unknown' &&
      (options.method ?? 'GET') === 'GET' &&
      options.body === undefined &&
      (response.headers.get('alt-svc') ?? '').includes('h3')
    ) {
      markH3Origin(origin, 'ok');
    }
    if (h3Eligible && h3OriginState(origin) === 'unknown' && (options.method ?? 'GET') === 'GET') {
      scheduleH3Probe(origin, async () => {
        const probe = await bunH3EngineFetch(
          url,
          { method: 'GET', headers: options.headers, timeoutMs: 3000, timers: options.timers },
          3000,
        );
        return probe.ok;
      });
    }

    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      text: () => response.text().finally(release),
      stream: () => {
        const body = response.body as ReadableStream<Uint8Array> | null;
        if (body === null) {
          release();
          return null;
        }
        return body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            flush: () => release(),
          }),
        );
      },
      header: (name: string) => response.headers.get(name),
    };
  } catch (error) {
    release();
    throw error;
  }
}

export { DEFAULT_USER_AGENT };

export function debugLog(message: string): void {
  if ((process.env['OPEN_WEBSEARCH_DEBUG'] ?? '') !== '1') return;
  console.warn(message);
}
