import { Session } from 'node:inspector/promises';
import type { Runtime } from 'node:inspector';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { inspect, types } from 'node:util';

const OBJECT_GROUP = 'kimi-node-repl';
const CAPTURE_KEY = Symbol.for('kimi.nodeRepl.capture');
const OUTPUT_LIMIT = 64_000;
const TEXT_LIMIT = 20_000;
const INSPECT_OPTIONS = { depth: 4, maxArrayLength: 100, maxStringLength: 10_000, breakLength: 100, colors: false };
const DYNAMIC_IMPORT_ERROR = 'A dynamic import callback was not specified';
const DYNAMIC_IMPORT_HINT = 'Dynamic import() is not available in this REPL. Use require() instead; it also loads ES modules.';

interface RunMessage {
  readonly type: 'run';
  readonly id: number;
  readonly code: string;
}

type RunOutcome = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string };

const browserEnabled = process.env['KIMI_NODE_REPL_BROWSER'] === '1';
delete process.env['KIMI_NODE_REPL_BROWSER'];
delete process.env['ELECTRON_RUN_AS_NODE'];
delete process.env['ELECTRON_NO_ATTACH_CONSOLE'];

const replRequire = createRequire(join(process.cwd(), '[repl]'));
Object.defineProperty(globalThis, 'require', { value: replRequire, writable: true, configurable: true });

let captured: unknown;
Object.defineProperty(globalThis, CAPTURE_KEY, {
  value: (value: unknown) => { captured = value; },
  enumerable: false,
});

const sent = { stdout: 0, stderr: 0 };
const dropped = { stdout: 0, stderr: 0 };

function chunkText(chunk: unknown, encoding: unknown): string {
  if (typeof chunk === 'string') return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString(typeof encoding === 'string' ? encoding as BufferEncoding : 'utf8');
  return String(chunk);
}

function forward(stream: 'stdout' | 'stderr', text: string): void {
  if (text.length === 0) return;
  const slice = text.slice(0, Math.max(0, OUTPUT_LIMIT - sent[stream]));
  dropped[stream] += text.length - slice.length;
  if (slice.length === 0) return;
  sent[stream] += slice.length;
  process.send?.({ type: 'output', stream, text: slice });
}

for (const stream of ['stdout', 'stderr'] as const) {
  const target = process[stream];
  target.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    forward(stream, chunkText(chunk, encoding));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') queueMicrotask(() => (done as () => void)());
    return true;
  }) as typeof target.write;
}

function clip(text: string): string {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}… [${text.length - TEXT_LIMIT} more characters]` : text;
}

function cleanStack(text: string): string {
  const lines = text.split('\n');
  const cut = lines.findIndex((line) => /^\s*at .*\bnode:inspector\b/.test(line));
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n');
}

function formatThrown(value: unknown): string {
  if (!types.isNativeError(value)) return clip(`Uncaught ${inspect(value, INSPECT_OPTIONS)}`);
  const text = cleanStack(inspect(value, INSPECT_OPTIONS));
  return clip(value.message.includes(DYNAMIC_IMPORT_ERROR) ? `${text}\n${DYNAMIC_IMPORT_HINT}` : text);
}

process.on('uncaughtException', (error) => forward('stderr', `Uncaught exception: ${formatThrown(error)}\n`));
process.on('unhandledRejection', (reason) => forward('stderr', `Unhandled promise rejection: ${formatThrown(reason)}\n`));
process.on('disconnect', () => process.exit(0));

const session = new Session();
session.connect();

async function valueOf(remote: Runtime.RemoteObject): Promise<{ readonly value: unknown }> {
  if (remote.objectId !== undefined) {
    captured = undefined;
    await session.post('Runtime.callFunctionOn', {
      objectId: remote.objectId,
      functionDeclaration: 'function () { "use strict"; globalThis[Symbol.for("kimi.nodeRepl.capture")](this); }',
      objectGroup: OBJECT_GROUP,
    });
    const value = captured;
    captured = undefined;
    return { value };
  }
  if (remote.unserializableValue !== undefined) {
    const raw = remote.unserializableValue;
    return { value: remote.type === 'bigint' ? BigInt(raw.slice(0, -1)) : Number(raw) };
  }
  return { value: remote.value };
}

async function run(code: string): Promise<RunOutcome> {
  try {
    const params: Runtime.EvaluateParameterType & { readonly replMode: boolean } = {
      expression: code,
      replMode: true,
      awaitPromise: true,
      objectGroup: OBJECT_GROUP,
    };
    const evaluated = await session.post('Runtime.evaluate', params);
    if (evaluated.exceptionDetails !== undefined) {
      return { ok: false, error: formatThrown((await valueOf(evaluated.exceptionDetails.exception ?? evaluated.result)).value) };
    }
    return { ok: true, value: clip(inspect((await valueOf(evaluated.result)).value, INSPECT_OPTIONS)) };
  } catch (error) {
    return { ok: false, error: formatThrown(error) };
  } finally {
    await session.post('Runtime.releaseObjectGroup', { objectGroup: OBJECT_GROUP }).catch(() => undefined);
  }
}

function isRunMessage(message: unknown): message is RunMessage {
  if (typeof message !== 'object' || message === null) return false;
  const record = message as Record<string, unknown>;
  return record['type'] === 'run' && typeof record['id'] === 'number' && typeof record['code'] === 'string';
}

type EventHandler = (params: unknown) => void;

interface BrowserCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly frames: string;
}

class BrowserError extends Error {
  readonly code: string;

  constructor(code: string, message: string, frames: string) {
    super(message);
    this.code = code;
    this.name = 'BrowserError';
    this.stack = `BrowserError [${code}]: ${message}${frames}`;
  }
}

let browserSequence = 0;
const browserCalls = new Map<number, BrowserCall>();
const browserHandlers = new Map<string, Map<string, Set<EventHandler>>>();

function browserCall(op: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const trace: { stack?: string } = {};
  Error.captureStackTrace(trace, browserCall);
  const frames = (trace.stack ?? '').split('\n').slice(1).filter((line) => !/^\s*at (?:async )?(?:BrowserTab\.|Object\.(?:tabs|open) )/.test(line)).map((line) => `\n${line}`).join('');
  return new Promise((resolve, reject) => {
    const id = ++browserSequence;
    browserCalls.set(id, { resolve, reject, frames });
    try {
      process.send?.({ type: 'browser', id, op, ...args });
    } catch (error) {
      browserCalls.delete(id);
      reject(new BrowserError('BROWSER_UNAVAILABLE', error instanceof Error ? error.message : String(error), frames));
    }
  });
}

function handlersFor(tabId: string, method: string): Set<EventHandler> | undefined {
  return browserHandlers.get(tabId)?.get(method);
}

class BrowserTab {
  readonly id: string;
  declare url?: string;
  declare title?: string;
  declare loading?: boolean;
  declare active?: boolean;
  declare visible?: boolean;
  declare error?: string;
  declare pendingDialogs?: unknown;

  constructor(info: unknown) {
    const record = (typeof info === 'object' && info !== null ? info : {}) as Record<string, unknown>;
    this.id = String(record['id']);
    this.update(record);
  }

  update(info: unknown): this {
    if (typeof info !== 'object' || info === null) return this;
    const { id: _id, ...fields } = info as Record<string, unknown>;
    delete this.pendingDialogs;
    Object.assign(this, fields);
    return this;
  }

  send(method: string, params?: Record<string, unknown>): Promise<unknown> {
    return browserCall('send', { tabId: this.id, method, params });
  }

  async on(method: string, handler: EventHandler): Promise<() => Promise<void>> {
    if (typeof handler !== 'function') throw new TypeError('handler must be a function');
    let methods = browserHandlers.get(this.id);
    if (methods === undefined) {
      methods = new Map();
      browserHandlers.set(this.id, methods);
    }
    let handlers = methods.get(method);
    if (handlers === undefined) {
      handlers = new Set();
      methods.set(method, handlers);
    }
    handlers.add(handler);
    try {
      await browserCall('subscribe', { tabId: this.id, method });
    } catch (error) {
      handlers.delete(handler);
      if (handlers.size === 0) methods.delete(method);
      throw error;
    }
    return () => this.off(method, handler);
  }

  async off(method: string, handler: EventHandler): Promise<void> {
    const handlers = handlersFor(this.id, method);
    if (handlers === undefined || !handlers.delete(handler) || handlers.size > 0) return;
    browserHandlers.get(this.id)?.delete(method);
    await browserCall('unsubscribe', { tabId: this.id, method });
  }

  once(method: string, timeoutMs = 30_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const handler: EventHandler = (params) => {
        clearTimeout(timer);
        void this.off(method, handler).catch(() => undefined);
        resolve(params);
      };
      timer = setTimeout(() => {
        void this.off(method, handler).catch(() => undefined);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${method}`));
      }, timeoutMs);
      this.on(method, handler).catch((error: unknown) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  async navigate(url: string): Promise<this> {
    return this.update(await browserCall('navigate', { tabId: this.id, url }));
  }

  async waitForLoad(state: 'committed' | 'dom_ready' | 'complete' = 'complete', timeoutMs?: number): Promise<this> {
    return this.update(await browserCall('waitForLoad', { tabId: this.id, state, timeoutMs }));
  }

  async activate(): Promise<this> {
    return this.update(await browserCall('activate', { tabId: this.id }));
  }

  async release(): Promise<void> {
    await browserCall('release', { tabId: this.id });
  }

  async close(): Promise<void> {
    await browserCall('close', { tabId: this.id });
    browserHandlers.delete(this.id);
  }
}

function handleBrowserMessage(record: Record<string, unknown>): boolean {
  if (record['type'] === 'browser-reply' && typeof record['id'] === 'number') {
    const call = browserCalls.get(record['id']);
    if (call === undefined) return true;
    browserCalls.delete(record['id']);
    if (record['ok'] === true) call.resolve(record['value']);
    else call.reject(new BrowserError(
      typeof record['code'] === 'string' ? record['code'] : 'INTERNAL_ERROR',
      typeof record['message'] === 'string' ? record['message'] : 'The browser operation failed.',
      call.frames,
    ));
    return true;
  }
  if (record['type'] === 'browser-event' && typeof record['tabId'] === 'string' && typeof record['method'] === 'string') {
    for (const handler of handlersFor(record['tabId'], record['method']) ?? []) {
      try { handler(record['params']); }
      catch (error) { forward('stderr', `Browser event handler for ${record['method']} threw: ${formatThrown(error)}\n`); }
    }
    return true;
  }
  return false;
}

if (browserEnabled) {
  const browser = Object.freeze({
    tabs: async () => ((await browserCall('tabs')) as unknown[]).map((info) => new BrowserTab(info)),
    open: async (url?: string) => new BrowserTab(await browserCall('open', url === undefined ? {} : { url })),
    tab: (id: string) => new BrowserTab({ id }),
  });
  Object.defineProperty(globalThis, 'browser', { value: browser, writable: true, configurable: true });
}

let queue: Promise<void> = Promise.resolve();

process.on('message', (message: unknown) => {
  if (typeof message === 'object' && message !== null && handleBrowserMessage(message as Record<string, unknown>)) return;
  if (!isRunMessage(message)) return;
  queue = queue.then(async () => {
    sent.stdout = sent.stderr = dropped.stdout = dropped.stderr = 0;
    const outcome = await run(message.code);
    process.send?.({ type: 'result', id: message.id, ...outcome, dropped: { ...dropped } });
  });
});
