// @vitest-environment jsdom
import { createApp, h, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { OpenInServiceKey } from '../../../src/renderer/client/contracts';
import type { FileData } from '../../../src/renderer/core/client/types';
import { OpenMarkdownImageKey, type OpenMarkdownImage } from '../../../src/renderer/core/contracts';
import FilePreview from '../../../src/renderer/features/FilePreview.vue';

vi.mock('../../../src/renderer/markdown', async () => {
  const { inject } = await import('vue');
  const { OpenMarkdownImageKey } = await import('../../../src/renderer/core/contracts');
  return {
    Markdown: {
      props: ['text', 'resolveMentionPath', 'openFile'],
      setup: () => ({ openImage: inject(OpenMarkdownImageKey, undefined) }),
      template:
        '<button class="nested-link" @click="openFile({ path: \'~/rules.md\' })">rules</button>' +
        '<button class="nested-windows-link" @click="openFile({ path: \'~\\\\rules.md\' })">rules</button>' +
        '<button class="nested-image" @click="openImage({ src: \'data:image/png;base64,\', path: \'images/chart.png\' })">chart</button>',
    },
  };
});

vi.mock('../../../src/renderer/client/stores', () => ({ useWarningsStore: () => ({ pushWarning: () => {} }) }));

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

function mount(path: string, openFile: (target: { path: string }) => void, openImage: OpenMarkdownImage = () => {}): HTMLElement {
  const file: FileData = { path, content: '[rules](~/rules.md)', encoding: 'utf-8', mime: 'text/markdown', isBinary: false, size: 18 };
  app = createApp({ render: () => h(FilePreview, { file, loading: false, openFile }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenInServiceKey, undefined);
  app.provide(OpenMarkdownImageKey, openImage);
  app.mount(host);
  return host;
}

it.each([
  ['.nested-link', '~/rules.md'],
  ['.nested-windows-link', '~\\rules.md'],
])('passes the home link of %s through without joining it to the preview directory', async (link, path) => {
  const openFile = vi.fn();
  const el = mount('/Users/test/docs/readme.md', openFile);

  el.querySelector<HTMLButtonElement>(link)!.click();

  await vi.waitFor(() => expect(openFile).toHaveBeenCalledExactlyOnceWith({ path }));
});

it('opens a relative image from the folder of the previewed file', () => {
  const openImage = vi.fn();
  const el = mount('/Users/test/docs/readme.md', vi.fn(), openImage);

  el.querySelector<HTMLButtonElement>('.nested-image')!.click();

  expect(openImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: '/Users/test/docs/images/chart.png' }));
});
