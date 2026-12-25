import type { WorkerPoolManager } from '@pierre/diffs/worker';
import { createSSRApp, defineComponent, h, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../i18n';
import { MAIN_THREAD_CODE_CHARS } from './lib/codeHighlightWorker';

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
    languages = { nested: {} };
    constructor(...args: unknown[]) {
      seen.pools.push(args);
    }
  },
}));
vi.mock('@pierre/diffs/worker/worker-portable.js?worker', () => ({ default: class {} }));

const code = (chars: number) => `\`\`\`ts\n${'x'.repeat(chars)}\n\`\`\``;

async function poolsFor(...messages: { text: string; streaming?: boolean }[]) {
  const { default: Markdown } = await import('./Markdown.vue');
  const app = createSSRApp({ render: () => messages.map(message => h(Markdown, message)) });
  app.use(createKimiI18n({ locale: 'en' }));
  await renderToString(app);
  return seen.options as (WorkerPoolManager | undefined)[];
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('Worker', class {});
  seen.options.length = 0;
  seen.pools.length = 0;
});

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
