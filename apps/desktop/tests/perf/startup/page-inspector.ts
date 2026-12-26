import { setTimeout as sleep } from 'node:timers/promises';

import { until } from '@moonshot-ai/testkit/fixtures';

export interface LongTask {
  readonly at: number;
  readonly ms: number;
}

export interface PageActivity {
  readonly longTasks: readonly LongTask[];
  readonly requests: readonly { path: string; at: number; sent: number; done: number }[];
}

export interface PageInspector {
  send<T>(method: string, params?: object): Promise<T>;
  close(): void;
}

const PORT = 9_333;
const ATTACH_MS = 30_000;
const RELOAD_AFTER_MS = 5_000;
const RELOAD_SETTLE_MS = 5_000;
const PROFILE_MS = 5_000;
const SAMPLING_INTERVAL_US = 200;
const COLLECT_LONG_TASKS = `globalThis.perfLongTasks ??= (() => {
  const seen = [];
  new PerformanceObserver((list) => {
    seen.push(...list.getEntries().map((entry) => ({ at: performance.timeOrigin + entry.startTime, ms: entry.duration })));
  }).observe({ type: 'longtask' });
  return seen;
})()`;
const READ_ACTIVITY = `({
  longTasks: globalThis.perfLongTasks ?? [],
  requests: performance.getEntriesByType('resource').filter((entry) => entry.name.includes('/api/')).map((entry) => ({
    path: new URL(entry.name).pathname,
    at: performance.timeOrigin + entry.startTime,
    sent: performance.timeOrigin + entry.requestStart,
    done: performance.timeOrigin + entry.responseEnd,
  })),
})`;

export const INSPECTED_ARGS = [`--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];

function isMainPage(url: string): boolean {
  if (!url.startsWith('app://renderer/')) return false;
  const { pathname } = new URL(url);
  return pathname === '/index.html' || !pathname.endsWith('.html');
}

interface Target {
  readonly type: string;
  readonly url: string;
  readonly webSocketDebuggerUrl: string;
}

async function listTargets(): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  return (await response.json()) as Target[];
}

async function pageSocketUrl(): Promise<string | undefined> {
  try {
    return (await listTargets()).find((target) => target.type === 'page' && isMainPage(target.url))?.webSocketDebuggerUrl;
  } catch {
    return undefined;
  }
}

export async function inspectPage(): Promise<PageInspector> {
  const url = await until('the app page to accept a debugger', pageSocketUrl, { timeoutMs: ATTACH_MS, intervalMs: 5 });
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('The app page refused the debugger')), { once: true });
  });
  const waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  let lastId = 0;
  socket.addEventListener('message', (event) => {
    const { id, result, error } = JSON.parse(String(event.data)) as { id?: number; result: never; error?: { message: string } };
    if (id === undefined) return;
    const call = waiting.get(id);
    waiting.delete(id);
    if (error === undefined) call?.resolve(result);
    else call?.reject(new Error(error.message));
  });
  socket.addEventListener('close', () => {
    for (const { reject } of waiting.values()) reject(new Error('The app page closed before it answered'));
    waiting.clear();
  });
  return {
    send: (method, params = {}) => new Promise((resolve, reject) => {
      lastId += 1;
      waiting.set(lastId, { resolve, reject });
      socket.send(JSON.stringify({ id: lastId, method, params }));
    }),
    close: () => socket.close(),
  };
}

export async function watchPageActivity(): Promise<() => Promise<PageActivity>> {
  const page = await inspectPage();
  await page.send('Page.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: COLLECT_LONG_TASKS });
  await page.send('Runtime.evaluate', { expression: COLLECT_LONG_TASKS });
  return async () => {
    const { result } = await page.send<{ result: { value: PageActivity } }>('Runtime.evaluate', {
      expression: READ_ACTIVITY, returnByValue: true,
    });
    page.close();
    return result.value;
  };
}

export interface FirstPageCheck {
  readonly missing: string;
  readonly reloaded: { readonly url: string; readonly mounted: boolean; readonly navigations: string[] };
}

const READ_PAGE = "({ url: location.href, mounted: (document.querySelector('#app')?.childElementCount ?? 0) > 0, navigations: performance.getEntriesByType('navigation').map((entry) => entry.type) })";

export async function checkFirstPage(): Promise<FirstPageCheck> {
  const page = await inspectPage();
  try {
    await sleep(RELOAD_AFTER_MS);
    const missing = await page.send<{ result: { value: string } }>('Runtime.evaluate', {
      expression: "import('/assets/gone.js').then(() => 'loaded', String)", awaitPromise: true, returnByValue: true,
    });
    await page.send('Page.reload');
    await sleep(RELOAD_SETTLE_MS);
    const { result } = await page.send<{ result: { value: FirstPageCheck['reloaded'] } }>('Runtime.evaluate', { expression: READ_PAGE, returnByValue: true });
    return { missing: missing.result.value, reloaded: result.value };
  } finally {
    page.close();
  }
}

export async function profilePage(): Promise<{ startedAt: number; url: string; pages: string[]; profile: object }> {
  const page = await inspectPage();
  try {
    const { result } = await page.send<{ result: { value: string } }>('Runtime.evaluate', { expression: 'location.href' });
    await page.send('Profiler.enable');
    await page.send('Profiler.setSamplingInterval', { interval: SAMPLING_INTERVAL_US });
    await page.send('Profiler.start');
    const startedAt = Date.now();
    await sleep(PROFILE_MS);
    const { profile } = await page.send<{ profile: object }>('Profiler.stop');
    return { startedAt, url: result.value, pages: (await listTargets()).map((target) => `${target.type} ${target.url}`), profile };
  } finally {
    page.close();
  }
}
