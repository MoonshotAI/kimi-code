// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { OpenInServiceKey, OpenWithDefaultAppKey } from '../../../src/renderer/client/contracts';
import type { FileData } from '../../../src/renderer/core/client/types';
import FilePreview from '../../../src/renderer/features/FilePreview.vue';

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { template: '<div />' },
}));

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

function binaryFile(path: string): FileData {
  return { path, content: '', encoding: 'base64', mime: 'application/octet-stream', isBinary: true, size: 684_032 };
}

function mount(file: FileData | null, openWithDefaultApp?: (path: string) => Promise<boolean>, extra: { error?: string; displayPath?: string } = {}) {
  app = createApp({ render: () => h(FilePreview, { file, loading: false, ...extra }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenInServiceKey, undefined);
  if (openWithDefaultApp !== undefined) app.provide(OpenWithDefaultAppKey, openWithDefaultApp);
  app.mount(host);
  return host;
}

describe('binary document preview actions', () => {
  it('opens an Office document with the system default app using the complete path', async () => {
    const path = '/Users/example/Downloads/test documents/测试文档.docx';
    const openWithDefaultApp = vi.fn(async () => true);
    const el = mount(binaryFile(path), openWithDefaultApp);
    const button = [...el.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent?.includes('Open in default app'));
    expect(button).toBeDefined();
    button!.click();
    await vi.waitFor(() => expect(openWithDefaultApp).toHaveBeenCalledExactlyOnceWith(path));
  });

  it('keeps the default-app action when an Office file is too large to preview', async () => {
    const path = '/work/large report.docx';
    const openWithDefaultApp = vi.fn(async () => true);
    const el = mount(null, openWithDefaultApp, { error: 'File is too large to preview', displayPath: path });
    const button = [...el.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent?.includes('Open in default app'));
    expect(button).toBeDefined();
    button!.click();
    await vi.waitFor(() => expect(openWithDefaultApp).toHaveBeenCalledExactlyOnceWith(path));
  });

  it.each(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'])('offers the default-app action for .%s documents', (extension) => {
    const el = mount(binaryFile(`/work/report.${extension}`), vi.fn(async () => true));
    expect(el.textContent).toContain('Open in default app');
  });

  it('does not offer the action for other binary files', () => {
    expect(mount(binaryFile('/work/archive.bin'), vi.fn(async () => true)).textContent).not.toContain('Open in default app');
  });

  it('does not offer the action without desktop support', () => {
    expect(mount(binaryFile('/work/report.docx')).textContent).not.toContain('Open in default app');
  });

  const openWithAppGuidance = /open (it )?(in|with) (the default|another) app/i;

  it.each([
    ['without desktop support', '/work/report.docx', undefined],
    ['for files the default app action does not cover', '/work/archive.bin', vi.fn(async () => true)],
  ])('does not tell the user to open the file with an app %s', (_case, path, openWithDefaultApp) => {
    const el = mount(binaryFile(path), openWithDefaultApp);
    expect(el.textContent).not.toMatch(openWithAppGuidance);
  });
});

describe('unsupported image preview', () => {
  function imageFile(path: string): FileData {
    return { path, content: 'AAAA', encoding: 'base64', mime: 'image/heic', isBinary: true, size: 2048 };
  }

  it('replaces an image the browser cannot decode with a message, and shows the next image again', async () => {
    const file = ref<FileData>(imageFile('/work/photo.heic'));
    app = createApp({ render: () => h(FilePreview, { file: file.value, loading: false }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(OpenInServiceKey, undefined);
    app.mount(host);

    host.querySelector('img')!.dispatchEvent(new Event('error'));
    await nextTick();
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain("This file format can't be previewed yet");

    file.value = { ...imageFile('/work/next.png'), mime: 'image/png' };
    await nextTick();
    expect(host.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
  });
});

describe('FilePreview mobile word wrap default', () => {
  const originalUA = window.navigator.userAgent;
  afterEach(() => {
    Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: originalUA });
  });

  it('wraps source lines by default on phones and allows turning wrap off', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    const file: FileData = { path: '/work/sample.ts', content: 'const value = "some long text";\n', encoding: 'utf-8', mime: 'text/plain', isBinary: false, size: 28 };
    const el = mount(file);
    await nextTick();

    expect(el.querySelector('.fp-code .hl-code')?.classList.contains('wrap')).toBe(true);
    el.querySelector<HTMLButtonElement>('button[aria-label="Disable word wrap"]')!.click();
    await nextTick();
    expect(el.querySelector('.fp-code .hl-code')?.classList.contains('wrap')).toBe(false);
  });
});
