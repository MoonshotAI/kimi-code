import { expect, jest, mock, vi } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { compileScript, compileTemplate, parse, registerTS } from '@vue/compiler-sfc';

type UnknownRecord = Record<string, unknown>;

// Bun has no loader for Vue single-file components: an import of a `.vue`
// file resolves to the file path as a string, so a component renders as an
// unknown element instead of a component. Upstream runs these suites under
// Vitest, where @vitejs/plugin-vue compiles them. This plugin gives the Bun
// test runtime the same treatment, so the component suites actually run.
Bun.plugin({
  name: 'vue-sfc',
  setup(build) {
    build.onLoad({ filter: /\.vue$/ }, async (args) => {
      const source = await Bun.file(args.path).text();
      const id = createHash('sha256').update(args.path).digest('hex').slice(0, 8);
      const scopeId = `data-v-${id}`;
      const { descriptor, errors } = parse(source, { filename: args.path });
      if (errors.length > 0) {
        throw new Error(
          `Failed to parse ${args.path}: ${errors.map((error) => error.message).join('; ')}`,
        );
      }

      const scoped = descriptor.styles.some((style) => style.scoped);
      const parts: string[] = [];
      let bindings: Record<string, string> | undefined;
      if (descriptor.script !== null || descriptor.scriptSetup !== null) {
        const script = compileScript(descriptor, {
          id,
          inlineTemplate: false,
          genDefaultAs: '__sfc__',
          fs: {
            fileExists: (file) => existsSync(file),
            readFile: (file) => {
              try {
                return readFileSync(file, 'utf-8');
              } catch {
                return undefined;
              }
            },
          },
        });
        bindings = script.bindings;
        parts.push(script.content);
      } else {
        parts.push('const __sfc__ = {};');
      }
      if (descriptor.template !== null) {
        const template = compileTemplate({
          source: descriptor.template.content,
          filename: args.path,
          id,
          scoped,
          slotted: descriptor.slotted,
          compilerOptions: { bindingMetadata: bindings, scopeId: scoped ? scopeId : undefined },
        });
        if (template.errors.length > 0) {
          throw new Error(
            `Failed to compile the template of ${args.path}: ${template.errors
              .map((error) => (error instanceof Error ? error.message : String(error)))
              .join('; ')}`,
          );
        }
        parts.push(template.code);
        parts.push('__sfc__.render = render;');
      }
      if (scoped) parts.push(`__sfc__.__scopeId = ${JSON.stringify(scopeId)};`);
      parts.push('export default __sfc__;');
      return { contents: parts.join('\n'), loader: 'ts' };
    });
  },
});

registerTS(() => createRequire(import.meta.url)('typescript') as never);

const repoRoot = join(import.meta.dirname, '../..');
const iconSpecifiers = new Set<string>();
function collectIcons(directory: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectIcons(path);
      continue;
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.vue')) continue;
    const source = readFileSync(path, 'utf8');
    for (const match of source.matchAll(/~icons\/[A-Za-z0-9_./?=&-]+/g)) {
      iconSpecifiers.add(match[0]);
    }
  }
}
collectIcons(join(repoRoot, 'packages'));
function rawIconSvg(specifier: string): string {
  const match = /^~icons\/([^/]+)\/([^?]+)\?raw$/.exec(specifier);
  if (match === null) return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const [, set, name] = match;
  if (set === 'kimi') {
    try {
      return readFileSync(join(repoRoot, 'packages/app-client/src/icons/kimi', `${name}.svg`), 'utf8');
    } catch {}
  }
  try {
    const iconSet = JSON.parse(
      readFileSync(join(repoRoot, 'node_modules/@iconify-json', set!, 'icons.json'), 'utf8'),
    ) as {
      readonly viewBox?: string;
      readonly icons?: Record<string, { readonly body?: string }>;
      readonly aliases?: Record<string, { readonly parent?: string }>;
    };
    const alias = iconSet.aliases?.[name!];
    const resolved = alias?.parent ?? name!;
    const body = iconSet.icons?.[resolved]?.body;
    if (body !== undefined) {
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${iconSet.viewBox ?? '0 0 24 24'}">${body}</svg>`;
    }
  } catch {}
  return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
}
for (const specifier of iconSpecifiers) {
  if (specifier.includes('?raw')) {
    await mock.module(specifier, () => ({ default: rawIconSvg(specifier) }));
  } else {
    await mock.module(specifier, async () => {
      const { defineComponent } = await import('vue');
      return { default: defineComponent({ name: 'TestkitIconStub', render: () => null }) };
    });
  }
}
for (const specifier of [
  'markstream-vue/workers/katexRenderer.worker?worker&type=module',
  'markstream-vue/workers/mermaidParser.worker?worker&type=module',
]) {
  await mock.module(specifier, () => ({ default: class TestkitWorker {} }));
}

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
const domWindow = dom.window as unknown as UnknownRecord;
const WINDOW_BOUND_KEYS: ReadonlySet<string> = new Set([
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'matchMedia',
]);
for (const key of [
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'sessionStorage',
  'Event',
  'CustomEvent',
  'EventTarget',
  'UIEvent',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'FocusEvent',
  'InputEvent',
  'DragEvent',
  'ClipboardEvent',
  'WheelEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'matchMedia',
  'innerWidth',
  'innerHeight',
  'outerWidth',
  'outerHeight',
  'scrollX',
  'scrollY',
  'devicePixelRatio',
] as const) {
  const value = domWindow[key];
  if (value === undefined) continue;
  try {
    Object.defineProperty(globalThis, key, {
      value:
        typeof value === 'function' && WINDOW_BOUND_KEYS.has(key)
          ? (value as (...args: unknown[]) => unknown).bind(domWindow)
          : value,
      configurable: true,
      writable: true,
    });
  } catch {}
}
for (const key of Object.getOwnPropertyNames(domWindow)) {
  if (key in globalThis) continue;
  const value = domWindow[key];
  if (typeof value !== 'function' && typeof value !== 'object') continue;
  try {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  } catch {}
}
(globalThis as UnknownRecord)['self'] = domWindow;



if ((globalThis as UnknownRecord)['matchMedia'] === undefined) {
  Object.defineProperty(globalThis, 'matchMedia', {
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
    configurable: true,
    writable: true,
  });
}
if (domWindow['matchMedia'] === undefined) {
  Object.defineProperty(domWindow, 'matchMedia', {
    value: (globalThis as UnknownRecord)['matchMedia'],
    configurable: true,
    writable: true,
  });
}

class TestkitObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}
for (const key of ['ResizeObserver', 'IntersectionObserver']) {
  if ((globalThis as UnknownRecord)[key] === undefined) {
    Object.defineProperty(globalThis, key, {
      value: TestkitObserverStub,
      configurable: true,
      writable: true,
    });
  }
}

const bunVi = vi as unknown as UnknownRecord;
const savedGlobals = new Map<string, { had: boolean; value: unknown }>();
const savedEnvs = new Map<string, string | undefined>();

function stubGlobal(name: string, value: unknown): void {
  if (!savedGlobals.has(name)) {
    savedGlobals.set(name, { had: name in globalThis, value: (globalThis as UnknownRecord)[name] });
  }
  (globalThis as UnknownRecord)[name] = value;
}

function unstubAllGlobals(): void {
  for (const [name, saved] of savedGlobals) {
    if (saved.had) (globalThis as UnknownRecord)[name] = saved.value;
    else delete (globalThis as UnknownRecord)[name];
  }
  savedGlobals.clear();
}

function stubEnv(name: string, value: string | undefined): void {
  if (!savedEnvs.has(name)) savedEnvs.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function unstubAllEnvs(): void {
  for (const [name, value] of savedEnvs) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedEnvs.clear();
}

// Bun's spyOn rejects accessor properties; Vitest spies on getters and
// setters. A component's computed property is read through its accessor, so
// the suites need the Vitest shape.
function accessorDescriptor(target: object, property: string): PropertyDescriptor | undefined {
  let current: object | null = target;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, property);
    if (descriptor !== undefined) return descriptor;
    current = Object.getPrototypeOf(current) as object | null;
  }
  return undefined;
}

// Bun's spyOn rejects accessor properties and cannot wrap some built-in
// methods, and a hand-rolled spy is not a Bun mock, so `expect(spy)` matchers
// reject it. Flattening the property to a data property and installing Bun's
// own spy keeps the spy a real mock; the original descriptor goes back when
// the spy is restored.
const bunSpyOn = bunVi['spyOn'] as (target: unknown, property: unknown, ...rest: unknown[]) => unknown;
const deferredRestores: Array<() => void> = [];

function installFlattenedSpy(target: object, property: string, value: unknown): unknown {
  const ownDescriptor = Object.getOwnPropertyDescriptor(target, property);
  Object.defineProperty(target, property, {
    value,
    writable: true,
    configurable: true,
    enumerable: ownDescriptor?.enumerable ?? true,
  });
  const spy = bunSpyOn(target, property) as { mockRestore?: () => void };
  const restoreDescriptor = (): void => {
    if (ownDescriptor !== undefined) Object.defineProperty(target, property, ownDescriptor);
    else delete (target as Record<string, unknown>)[property];
  };
  const bunRestore = typeof spy.mockRestore === 'function' ? spy.mockRestore.bind(spy) : undefined;
  deferredRestores.push(restoreDescriptor);
  try {
    Object.defineProperty(spy, 'mockRestore', {
      value: (): void => {
        bunRestore?.();
        restoreDescriptor();
      },
      configurable: true,
      writable: true,
    });
  } catch {
    // Bun exposes mockRestore as a non-configurable property; the descriptor
    // then goes back on restoreAllMocks only.
  }
  return spy;
}

function spyOnAccessor(target: object, property: string): unknown {
  const descriptor = accessorDescriptor(target, property);
  if (descriptor === undefined) {
    throw new Error(`Cannot spy on property "${property}" because it is not defined`);
  }
  return installFlattenedSpy(target, property, descriptor.get?.call(target));
}

function spyOnMethod(target: object, property: string): unknown {
  return installFlattenedSpy(target, property, (target as Record<string, unknown>)[property]);
}

bunVi['spyOn'] = (target: unknown, property: unknown, ...rest: unknown[]): unknown => {
  if (typeof target === 'object' && target !== null && typeof property === 'string') {
    const descriptor = accessorDescriptor(target, property);
    if (descriptor !== undefined && (descriptor.get !== undefined || descriptor.set !== undefined)) {
      return spyOnAccessor(target, property);
    }
    const eventTarget = (globalThis as Record<string, unknown>)['EventTarget'];
    if (
      typeof eventTarget === 'function' &&
      target instanceof eventTarget &&
      typeof (target as Record<string, unknown>)[property] === 'function'
    ) {
      return spyOnMethod(target, property);
    }
  }
  return (bunSpyOn as (...args: unknown[]) => unknown)(target, property, ...rest);
};
const bunMockModule = bunVi['mock'] as (id: string, factory?: (...args: unknown[]) => unknown) => unknown;
bunVi['mock'] = (id: unknown, factory?: unknown): unknown => {
  if (typeof factory !== 'function') return bunMockModule(id as string, factory as never);
  const original = factory as (importOriginal: () => Promise<unknown>) => unknown;
  return bunMockModule(id as string, async () => original(() => import(id as string)));
};
const bunRestoreAllMocks = bunVi['restoreAllMocks'];
bunVi['restoreAllMocks'] = (): unknown => {
  const result = (bunRestoreAllMocks as () => unknown)();
  for (const restore of deferredRestores.splice(0).reverse()) restore();
  return result;
};

interface WaitOptions {
  readonly timeout?: number;
  readonly interval?: number;
}

async function waitFor<T>(callback: () => T | Promise<T>, options?: WaitOptions): Promise<T> {
  const timeout = options?.timeout ?? 1000;
  const interval = options?.interval ?? 50;
  const started = Date.now();
  for (;;) {
    try {
      return await callback();
    } catch (error) {
      if (Date.now() - started >= timeout) throw error;
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
  }
}

async function waitUntil(
  callback: () => unknown,
  options?: WaitOptions,
): Promise<void> {
  await waitFor(() => {
    if (!callback()) throw new Error('waitUntil condition was not met');
  }, options);
}

async function settleMicrotasks(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => process.nextTick(resolve));
  }
}

// Vitest advances the fake clock timer by timer and yields to the microtask
// queue in between, so a timer a promise continuation schedules still fires
// inside the requested window. One `advanceTimersByTime` call cannot do that:
// the continuation only runs after the synchronous advance, so the timer it
// schedules lands past the window and the chain stalls. Stepping keeps the
// continuation on the fake clock time its timer fired at.
const MAX_TIMER_STEPS = 500_000;

async function advanceTimersByTimeAsync(milliseconds: number): Promise<typeof vi> {
  const target = jest.now() + milliseconds;
  for (let step = 0; step < MAX_TIMER_STEPS; step += 1) {
    await settleMicrotasks();
    const now = jest.now();
    if (now >= target) return vi;
    const remaining = target - now;
    if (jest.getTimerCount() === 0) {
      jest.advanceTimersByTime(remaining);
      continue;
    }
    jest.advanceTimersByTime(Math.min(1, remaining));
  }
  throw new Error(`advanceTimersByTimeAsync(${milliseconds}) did not settle within ${MAX_TIMER_STEPS} steps`);
}

async function runAllTimersAsync(): Promise<typeof vi> {
  for (let step = 0; step < MAX_TIMER_STEPS; step += 1) {
    if (jest.getTimerCount() === 0) break;
    jest.runOnlyPendingTimers();
    await settleMicrotasks();
  }
  return vi;
}

async function runOnlyPendingTimersAsync(): Promise<typeof vi> {
  jest.runOnlyPendingTimers();
  await settleMicrotasks();
  return vi;
}

Object.assign(bunVi, {
  stubGlobal,
  unstubAllGlobals,
  stubEnv,
  unstubAllEnvs,
  setSystemTime: (time?: number | Date) =>
    time === undefined ? jest.setSystemTime() : jest.setSystemTime(time),
  mocked: <T>(value: T): T => value,
  hoisted: <T>(factory: () => T): T => factory(),
  importActual: <T>(specifier: string): Promise<T> => import(specifier) as Promise<T>,
  doMock: bunVi['mock'],
  advanceTimersByTimeAsync,
  runAllTimersAsync,
  runOnlyPendingTimersAsync,
  waitFor,
  waitUntil,
});

function describeArgs(args: readonly unknown[]): string {
  return args.map((arg) => Bun.inspect(arg, { colors: false, depth: 4 })).join(', ');
}

function callArguments(received: unknown): unknown[][] | undefined {
  const mock = (received as { mock?: { calls?: unknown[][] } } | null)?.mock;
  return Array.isArray(mock?.calls) ? mock.calls : undefined;
}

expect.extend({
  toHaveBeenCalledExactlyOnceWith(received: unknown, ...expected: unknown[]) {
    const calls = callArguments(received);
    if (calls === undefined) {
      return { pass: false, message: () => 'expected a mock or spy function' };
    }
    const wanted = describeArgs(expected);
    if (calls.length !== 1) {
      return {
        pass: false,
        message: () =>
          `expected the mock to be called exactly once with ${wanted}, but it was called ${calls.length} time(s)`,
      };
    }
    let matched = true;
    try {
      expect(received).toHaveBeenCalledWith(...expected);
    } catch {
      matched = false;
    }
    return {
      pass: matched,
      message: () =>
        matched
          ? `expected the mock not to have been called with ${wanted}`
          : `expected the mock to be called with ${wanted}, but it was called with ${describeArgs(calls[0] ?? [])}`,
    };
  },
  toHaveBeenCalledBefore(received: unknown, other: unknown) {
    const calls = callArguments(received);
    const otherCalls = callArguments(other);
    if (calls === undefined || otherCalls === undefined) {
      return { pass: false, message: () => 'expected two mock or spy functions' };
    }
    const own = (received as { mock?: { calls?: unknown[]; invocationCallOrder?: number[] } }).mock;
    const rival = (other as { mock?: { calls?: unknown[]; invocationCallOrder?: number[] } }).mock;
    const first = calls.length > 0;
    const rivalFirst = otherCalls.length > 0;
    if (!first || !rivalFirst) {
      return {
        pass: false,
        message: () =>
          `expected both mocks to have been called, but ${
            first ? 'the second' : 'the first'
          } was never called`,
      };
    }
    const ownOrder = own?.invocationCallOrder?.[0];
    const rivalOrder = rival?.invocationCallOrder?.[0];
    if (ownOrder === undefined || rivalOrder === undefined) {
      return {
        pass: false,
        message: () => 'expected both mocks to record an invocation call order',
      };
    }
    return {
      pass: ownOrder < rivalOrder,
      message: () =>
        ownOrder < rivalOrder
          ? 'expected the mock not to have been called before the other mock'
          : 'expected the mock to have been called before the other mock',
    };
  },
});
