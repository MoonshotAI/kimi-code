// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../i18n';
import { HistoryStateKey, OpenMarkdownImageKey, type OpenMarkdownImage } from '../core/contracts';
import { retainImageObjectUrl } from '../core/lib';
import Markdown from './Markdown.vue';
import { createHistoryImageCache, HistoryImageCacheKey } from './lib/historyImages';

vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers() {} }));

const payload = 'QUJD'.repeat(524_288);
const png = 'data:image/png;base64,' + payload;

function fixture(source = png, body = '![One](one.png)\n\n<img src="one.png" alt="Two">') {
  CSSStyleSheet.prototype.replaceSync = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let index = 0;
  const create = vi.fn((blob: Blob) => 'blob:preview-' + blob.type + '-' + ++index);
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  const decode = vi.fn((data: string) => Uint8Array.from(Buffer.from(data, 'base64')));
  Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: decode });
  const open = vi.fn<OpenMarkdownImage>();
  const host = document.createElement('div');
  const cache = createHistoryImageCache();
  const visible = shallowRef(true);
  const text = shallowRef(body);
  const resolve = vi.fn(async () => source);
  const app = createApp({ render: () => visible.value ? h(Markdown, { text: text.value, stateKey: 'answer', resolveImage: resolve }) : null });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(HistoryStateKey, new Map());
  app.provide(HistoryImageCacheKey, cache);
  app.provide(OpenMarkdownImageKey, open);
  app.mount(host);
  unmount = () => app.unmount();
  const image = (name: string) => host.querySelector<HTMLImageElement>(`img[alt="${name}"]`);
  return { host, text, visible, open, resolve, create, revoke, image, decode };
}

const original = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  if (original) Object.defineProperty(Uint8Array, 'fromBase64', original);
  else Reflect.deleteProperty(Uint8Array, 'fromBase64');
  vi.unstubAllGlobals();
});

it('shares a short URL between Markdown and HTML and keeps the selected preview alive across history changes', async () => {
  const { image, open, visible, create, revoke, resolve } = fixture();
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  expect(image('Two')?.src).toBe(src);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![0]).toMatchObject({ type: 'image/png', size: 3 * payload.length / 4 });
  image('One')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ src, path: 'one.png' }));
  const close = retainImageObjectUrl(src);
  visible.value = false;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();
  close!();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(src);
  visible.value = true;
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  expect(image('One')?.src).not.toBe(src);
  expect(image('Two')?.src).toBe(image('One')?.src);
  expect(resolve).toHaveBeenCalledTimes(1);
  visible.value = false;
  await nextTick();
  expect(revoke).toHaveBeenCalledTimes(2);
});

it('releases the last displayed copy when a reply drops a local image', async () => {
  const { image, text, revoke } = fixture();
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  text.value = '![One](one.png)';
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();
  text.value = 'No screenshots left.';
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith(src));
});

it('keeps a bitmap within the inline limit as a data URL', async () => {
  const small = 'data:image/png;base64,' + payload.slice(0, -24);
  const { image, decode, create } = fixture(small);
  await vi.waitFor(() => expect(image('One')?.src === small).toBe(true));
  expect(decode).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it('still shows the original image if the browser cannot convert it', async () => {
  const { image, decode, create } = fixture(png, '![One](one.png)');
  decode.mockImplementation(() => { throw new SyntaxError('Cannot decode'); });
  await vi.waitFor(() => expect(image('One')?.src === png).toBe(true));
  expect(decode).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});

it.each(['![One](one.png)', '<img src="one.png" alt="One">'])('retains %s only while its code preview is open', async (source) => {
  const { host, decode, image, revoke } = fixture(png, '~~~md\n' + source + '\n~~~');
  const toggle = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.markdown-preview-toggle button')]
    .find(button => button.textContent?.trim() === name);
  await vi.waitFor(() => expect(toggle('Preview')).toBeDefined());
  expect(decode).not.toHaveBeenCalled();
  toggle('Preview')!.click();
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  toggle('Code')!.click();
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith(src));
});

it('keeps the original source when object URL creation is unavailable', async () => {
  const { image, create, revoke } = fixture(png, '![One](one.png)');
  create.mockImplementation(() => { throw new Error('Object URLs disabled'); });
  await vi.waitFor(() => expect(image('One')?.src === png).toBe(true));
  expect(create).toHaveBeenCalledOnce();
  expect(revoke).not.toHaveBeenCalled();
});
