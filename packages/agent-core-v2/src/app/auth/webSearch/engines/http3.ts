import { isProxyConfigured } from '#/_base/utils/proxy';
import { IHostTimers } from '#/os/interface/hostTimers';

const ORIGIN_STATE = new Map<string, 'unknown' | 'ok' | 'dead'>();
const PROBING = new Set<string>();

const SYSTEM_HOST_TIMERS: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

export type H3OriginState = 'unknown' | 'ok' | 'dead';

export function h3OriginState(origin: string): H3OriginState {
  return ORIGIN_STATE.get(origin) ?? 'unknown';
}

export function markH3Origin(origin: string, state: 'ok' | 'dead'): void {
  ORIGIN_STATE.set(origin, state);
}

export function resetH3States(): void {
  ORIGIN_STATE.clear();
  PROBING.clear();
}

export function isBunRuntime(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';
}

export function h3Disabled(env: Record<string, string | undefined>): boolean {
  return env['KIMI_CODE_SEARCH_H3'] === '0';
}

export function scheduleH3Probe(origin: string, attempt: () => Promise<boolean>): void {
  if (!isBunRuntime()) return;
  if ((process.env['KIMI_CODE_SEARCH_H3'] ?? '') === '0') return;
  if (h3OriginState(origin) !== 'unknown') return;
  if (PROBING.has(origin)) return;
  PROBING.add(origin);
  void attempt()
    .then((ok) => markH3Origin(origin, ok ? 'ok' : 'dead'))
    .catch(() => markH3Origin(origin, 'dead'))
    .finally(() => {
      PROBING.delete(origin);
    });
}

export interface H3FetchInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  timers?: IHostTimers;
}

export async function h3Fetch(url: string, init: H3FetchInit): Promise<Response> {
  const timers = init.timers ?? SYSTEM_HOST_TIMERS;
  const controller = new AbortController();
  const timeoutMs = init.timeoutMs;
  const timer =
    timeoutMs !== undefined && timeoutMs > 0
      ? timers.setTimeout(() => controller.abort(), timeoutMs)
      : undefined;
  const signals = init.signal ? [controller.signal, init.signal] : [controller.signal];
  const routeDirectly = isProxyConfigured(process.env);
  try {
    const requestInit = {
      method: init.method ?? 'GET',
      headers: init.headers,
      body: init.body,
      signal: AbortSignal.any(signals),
      protocol: 'http3',
      ...(routeDirectly ? { proxy: false } : {}),
    } as RequestInit;
    return await fetch(url, requestInit);
  } finally {
    if (timer !== undefined) timers.clearTimeout(timer);
  }
}
