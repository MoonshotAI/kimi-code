// @vitest-environment jsdom
import { createApp, h, inject, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { OpenInServiceKey } from '@moonshot-ai/app-client/contracts';
import { ResolveImageKey } from '@moonshot-ai/app-core/contracts';
import type { FileData } from '@moonshot-ai/app-core/client/types';
import FilePreview from '../src/FilePreview.vue';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: {
    props: ['openFile'],
    setup() {
      const resolveImage = inject(ResolveImageKey, async (src: string) => src);
      return { resolveImage };
    },
    template: `
      <div>
        <button class="nested-link" @click="openFile({ path: '~/rules.md' })">rules</button>
        <button class="kimi-file-img" @click="resolveImage('kimi-file://f_mcp_abc')">img</button>
        <button class="relative-img" @click="resolveImage('shots/a.png')">rel</button>
      </div>
    `,
  },
}));

vi.mock('@moonshot-ai/app-client/stores', () => ({ useWarningsStore: () => ({ pushWarning: () => {} }) }));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

function mount(
  path: string,
  openFile: (target: { path: string }) => void,
  resolveImage?: (src: string) => Promise<string>,
): HTMLElement {
  const file: FileData = { path, content: '[rules](~/rules.md)', encoding: 'utf-8', mime: 'text/markdown', isBinary: false, size: 18 };
  app = createApp({ render: () => h(FilePreview, { file, loading: false, openFile }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenInServiceKey, undefined);
  if (resolveImage) app.provide(ResolveImageKey, resolveImage);
  app.mount(host);
  return host;
}

it('passes a tilde link through without joining it to the preview directory', async () => {
  const openFile = vi.fn();
  const el = mount('/Users/test/docs/readme.md', openFile);

  el.querySelector<HTMLButtonElement>('.nested-link')!.click();

  await vi.waitFor(() => expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '~/rules.md' }));
});

it('passes kimi-file image urls through without joining them to the preview directory', async () => {
  const resolveImage = vi.fn(async (src: string) => src);
  const el = mount('/Users/test/docs/readme.md', vi.fn(), resolveImage);

  el.querySelector<HTMLButtonElement>('.kimi-file-img')!.click();
  el.querySelector<HTMLButtonElement>('.relative-img')!.click();

  await vi.waitFor(() => expect(resolveImage).toHaveBeenCalledTimes(2));
  expect(resolveImage).toHaveBeenNthCalledWith(1, 'kimi-file://f_mcp_abc');
  expect(resolveImage).toHaveBeenNthCalledWith(2, '/Users/test/docs/shots/a.png');
});
