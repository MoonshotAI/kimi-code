// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';

vi.mock('markstream-vue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('markstream-vue')>()),
  enableKatex: () => {},
  enableMermaid: () => {},
}));
vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers: () => {} }));

import Markdown from './Markdown.vue';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.unstubAllGlobals();
});

it('keeps a pending image queued by a newer resolver when an older resolve settles', async () => {
  const calls: string[] = [];
  let settleFirst: (url: string) => void = () => {};
  const first = (src: string): Promise<string> => {
    calls.push(`first:${src}`);
    return new Promise<string>((resolve) => {
      settleFirst = resolve;
    });
  };
  const second = (src: string): Promise<string> => {
    calls.push(`second:${src}`);
    return new Promise<string>(() => {});
  };
  const text = ref('![shot](./shot.png)');
  const resolveImage = ref(first);

  app = createApp({ render: () => h(Markdown, { text: text.value, resolveImage: resolveImage.value }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await nextTick();
  expect(calls).toEqual(['first:./shot.png']);

  resolveImage.value = second;
  await nextTick();
  expect(calls).toEqual(['first:./shot.png', 'second:./shot.png']);

  settleFirst('blob:first');
  for (let round = 0; round < 6; round += 1) await nextTick();

  text.value = '![shot](./shot.png)\n';
  await nextTick();
  expect(calls).toEqual(['first:./shot.png', 'second:./shot.png']);
});
