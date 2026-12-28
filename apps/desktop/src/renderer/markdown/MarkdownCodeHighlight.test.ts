import type { WorkerPoolManager } from '@pierre/diffs/worker';
import { createSSRApp, defineComponent, h, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../i18n';
import { assignCodeCacheKey, CACHEABLE_CODE_CHARS, MAIN_THREAD_CODE_CHARS, WORKER_IDLE_MS } from './lib/codeHighlightWorker';

interface Received {
  codeBlockOptions: { workerManager?: WorkerPoolManager };
}

const seen = vi.hoisted(() => ({ options: [] as unknown[], pools: [] as unknown[][] }));

vi.mock('markstream-vue', async importOriginal => ({
  ...(await importOriginal<typeof import('markstream-vue')>()),
  MarkdownRender: defineComponent({
    props: ['codeBlockOptions'],
    setup(props: Received) {
      seen.options.push(props.codeBlockOptions.workerManager);
      return () => h('div');
    },
  }),
}));
vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));
vi.mock('@pierre/diffs/worker', () => ({
  WorkerPoolManager: class {
    stats = { managerState: 'initialized', queuedTasks: 0, activeTasks: 0, workersFailed: false };
    working = true;
    report?: (stats: unknown) => void;
    fileCache = new Map<string, { id: number }>();
    constructor(...args: unknown[]) {
      seen.pools.push(args);
    }
    subscribeToStatChanges(report: (stats: unknown) => void) {
      this.report = report;
      report(this.stats);
    }
    getStats() {
      return this.stats;
    }
    isWorkingPool() {
      return this.working;
    }
    getFileResultCache(file: { cacheKey?: string | null }) {
      const key = file.cacheKey;
      if (!key) return undefined;
      const existing = this.fileCache.get(key);
      if (existing) return existing;
      const entry = { id: this.fileCache.size + 1 };
      this.fileCache.set(key, entry);
      return entry;
    }
    terminate() {
      this.working = false;
    }
    async initialize() {
      this.working = true;
    }
  },
}));

const code = (chars: number) => `\`\`\`ts\n${'x'.repeat(chars)}\n\`\`\``;

async function poolsFor(...messages: { text: string; streaming?: boolean }[]) {
  const { default: Markdown } = await import('./Markdown.vue');
  const app = createSSRApp({ render: () => messages.map(message => h(Markdown, message)) });
  app.use(createKimiI18n({ locale: 'en' }));
  await renderToString(app);
  return seen.options as (WorkerPoolManager | undefined)[];
}

beforeAll(async () => { await import('./Markdown.vue'); }, 60_000);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('Worker', vi.fn());
  seen.options.length = 0;
  seen.pools.length = 0;
});

afterEach(() => vi.useRealTimers());

it('keeps short code and unfinished replies on the main thread without starting a worker', async () => {
  const pools = await poolsFor(
    { text: 'No code here.' },
    { text: code(MAIN_THREAD_CODE_CHARS) },
    { text: code(MAIN_THREAD_CODE_CHARS + 1), streaming: true },
  );
  expect(pools).toEqual([undefined, undefined, undefined]);
  expect(seen.pools).toEqual([]);
});

it('shares one worker between settled messages with long code', async () => {
  const [first, second] = await poolsFor({ text: code(MAIN_THREAD_CODE_CHARS + 1) }, { text: code(5000) });
  expect(first).toBeDefined();
  expect(second).toBe(first);
  expect(seen.pools).toHaveLength(1);
  expect(seen.pools[0]![0]).toMatchObject({ poolSize: 1, mainThreadMaxCharacters: MAIN_THREAD_CODE_CHARS });
});

it('hands the pool over in a form that Vue does not make reactive or walk', async () => {
  const [pool] = await poolsFor({ text: code(5000) });
  expect(reactive({ pool }).pool).toBe(pool);
});

it('falls back to the main thread where workers are missing', async () => {
  vi.stubGlobal('Worker', undefined);
  expect(await poolsFor({ text: code(5000) })).toEqual([undefined]);
});

it('stops the worker once it has been idle and starts it again for the next long code', async () => {
  vi.useFakeTimers();
  const [pool] = await poolsFor({ text: code(5000) });
  const fake = pool as unknown as { stats: object; report: (stats: object) => void };
  const idle = fake.stats;
  const setStats = (stats: object) => { fake.stats = stats; fake.report(stats); };
  setStats({ ...idle, activeTasks: 1 });
  vi.advanceTimersByTime(WORKER_IDLE_MS * 2);
  expect(pool!.isWorkingPool()).toBe(true);
  setStats(idle);
  vi.advanceTimersByTime(WORKER_IDLE_MS);
  expect(pool!.isWorkingPool()).toBe(false);
  await poolsFor({ text: code(5000) });
  expect(pool!.isWorkingPool()).toBe(true);
  expect(seen.pools).toHaveLength(1);
});

it('keeps the worker when new code arrives just before the idle time ends', async () => {
  vi.useFakeTimers();
  const [pool] = await poolsFor({ text: code(5000) });
  Object.assign(pool!, { stats: { ...pool!.getStats(), activeTasks: 1 } });
  vi.advanceTimersByTime(WORKER_IDLE_MS * 2);
  expect(pool!.isWorkingPool()).toBe(true);
});

it('does not restart a worker that failed to start', async () => {
  const [pool] = await poolsFor({ text: code(5000) });
  Object.assign(pool!, { working: false, stats: { workersFailed: true } });
  await poolsFor({ text: code(5000) });
  expect(pool!.isWorkingPool()).toBe(false);
});

it('assigns a collision-free cacheKey to cacheable code files and leaves existing or oversized files untouched', () => {
  const a: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { name: 'code.ts', lang: 'ts', contents: 'const x = 1;' };
  const b: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { name: 'code.ts', lang: 'ts', contents: 'const x = 1;' };
  const c: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { name: 'code.js', lang: 'js', contents: 'const x = 1;' };
  assignCodeCacheKey(a);
  assignCodeCacheKey(b);
  assignCodeCacheKey(c);
  expect(a.cacheKey).toBeDefined();
  expect(a.cacheKey).toBe(b.cacheKey);
  expect(a.cacheKey).not.toBe(c.cacheKey);

  const preset: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { name: 'code.ts', lang: 'ts', contents: 'const x = 1;', cacheKey: 'custom' };
  assignCodeCacheKey(preset);
  expect(preset.cacheKey).toBe('custom');

  const huge: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { name: 'code.ts', lang: 'ts', contents: 'x'.repeat(CACHEABLE_CODE_CHARS + 1) };
  assignCodeCacheKey(huge);
  expect(huge.cacheKey).toBeUndefined();
});

it('keeps generated cacheKey non-enumerable and reactive to spread clones and in-place mutations', () => {
  const file: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { name: 'code.txt', lang: 'txt', contents: 'const x = 1;' };
  assignCodeCacheKey(file);
  const initialKey = file.cacheKey;
  expect(initialKey).toBeDefined();
  expect(Object.keys(file)).not.toContain('cacheKey');

  const relanguaged: { name?: string; lang?: string; contents?: string; cacheKey?: string } = { ...file, lang: 'ts' };
  expect(relanguaged.cacheKey).toBeUndefined();
  assignCodeCacheKey(relanguaged);
  expect(relanguaged.cacheKey).toBeDefined();
  expect(relanguaged.cacheKey).not.toBe(initialKey);

  file.contents = 'const x = 2;';
  expect(file.cacheKey).toBeDefined();
  expect(file.cacheKey).not.toBe(initialKey);

  file.contents = 'x'.repeat(CACHEABLE_CODE_CHARS + 1);
  expect(file.cacheKey).toBeUndefined();

  file.cacheKey = 'explicit-override';
  expect(file.cacheKey).toBe('explicit-override');
});

it('patches WorkerPoolManager.getFileResultCache to populate cacheKey for cacheable files', async () => {
  const [pool] = await poolsFor({ text: code(5000) });
  expect(pool).toBeDefined();
  const getCache = pool!.getFileResultCache as unknown as (
    file: { name?: string; lang?: string; contents?: string; cacheKey?: string | null },
  ) => { id: number } | undefined;

  const first: { name?: string; lang?: string; contents?: string; cacheKey?: string | null } = {
    name: 'snippet.ts',
    lang: 'ts',
    contents: 'const answer = 42;',
  };
  const second: { name?: string; lang?: string; contents?: string; cacheKey?: string | null } = {
    name: 'snippet.ts',
    lang: 'ts',
    contents: 'const answer = 42;',
  };
  const entryA = getCache(first);
  const entryB = getCache(second);
  expect(first.cacheKey).toBeDefined();
  expect(second.cacheKey).toBe(first.cacheKey);
  expect(entryA).toBeDefined();
  expect(entryB).toBe(entryA);

  const oversized: { name?: string; lang?: string; contents?: string; cacheKey?: string | null } = {
    name: 'big.ts',
    lang: 'ts',
    contents: 'x'.repeat(CACHEABLE_CODE_CHARS + 1),
  };
  expect(getCache(oversized)).toBeUndefined();
  expect(oversized.cacheKey).toBeUndefined();

  const manual: { name?: string; lang?: string; contents?: string; cacheKey?: string | null } = {
    name: 'manual.ts',
    lang: 'ts',
    contents: 'const z = 1;',
    cacheKey: 'manual-key',
  };
  expect(getCache(manual)).toBeDefined();
  expect(manual.cacheKey).toBe('manual-key');
});
