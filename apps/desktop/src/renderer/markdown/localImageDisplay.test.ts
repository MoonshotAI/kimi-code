// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { createKimiI18n } from '../i18n';
import { HistoryStateKey, OpenMarkdownImageKey, type OpenMarkdownImage } from '../core/contracts';
import { createImageObjectUrl, releaseImageObjectUrl, retainImageObjectUrl } from '../core/lib';
import Markdown from './Markdown.vue';
import { createHistoryImageCache, HistoryImageCacheKey } from './lib/historyImages';

vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers() {} }));

const payload = 'QUJD'.repeat(524_288);
const png = 'data:image/png;base64,' + payload;

function fixture(
  source = png,
  body = '![One](one.png)\n\n<img src="one.png" alt="Two">',
  customResolve?: (src: string) => Promise<string>,
) {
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
  const resolve = vi.fn(customResolve ?? (async () => source));
  const app = createApp({ render: () => visible.value ? h(Markdown, { text: text.value, stateKey: 'answer', resolveImage: resolve }) : null });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(HistoryStateKey, new Map());
  app.provide(HistoryImageCacheKey, cache);
  app.provide(OpenMarkdownImageKey, open);
  app.mount(host);
  unmount = () => {
    cache.dispose?.();
    app.unmount();
  };
  const image = (name: string) => host.querySelector<HTMLImageElement>(`img[alt="${name}"]`);
  return { host, text, visible, open, resolve, create, revoke, image, decode, cache };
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

it('reuses a shared short URL across virtualized remounts and keeps an open preview alive across conversation dispose', async () => {
  const { image, open, visible, create, revoke, resolve, decode, cache } = fixture();
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  expect(image('Two')?.src).toBe(src);
  expect(create).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![0]).toMatchObject({ type: 'image/png', size: 3 * payload.length / 4 });
  image('One')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ src, path: 'one.png' }));

  visible.value = false;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();
  visible.value = true;
  await vi.waitFor(() => expect(image('One')?.src).toBe(src));
  expect(image('Two')?.src).toBe(src);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);

  const close = retainImageObjectUrl(src);
  visible.value = false;
  await nextTick();
  cache.dispose();
  expect(revoke).not.toHaveBeenCalled();
  close!();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(src);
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

it('keeps a mounted image readable after cache eviction and revokes it on unmount', async () => {
  const { image, visible, revoke, cache } = fixture(png, '![One](one.png)');
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;

  const otherA = createImageObjectUrl({ size: 35 * 1024 * 1024 } as Blob);
  const otherB = createImageObjectUrl({ size: 35 * 1024 * 1024 } as Blob);
  cache.set({}, 'other-a', new Map([['a.png', otherA]]));
  cache.set({}, 'other-b', new Map([['b.png', otherB]]));
  releaseImageObjectUrl(otherA);
  releaseImageObjectUrl(otherB);

  expect(revoke).not.toHaveBeenCalledWith(src);
  visible.value = false;
  await nextTick();
  expect(revoke).toHaveBeenCalledWith(src);
});

it('caches streamed blob URLs across remounts even after the producer releases them', async () => {
  const pending = deferred<string>();
  const { image, visible, resolve, revoke, cache } = fixture('', '![Big](big.png)', () => pending.promise);
  const streamed = createImageObjectUrl(new Blob([new Uint8Array(128)], { type: 'image/png' }));
  pending.resolve(streamed);

  await vi.waitFor(() => expect(image('Big')?.src).toBe(streamed));
  releaseImageObjectUrl(streamed);
  expect(revoke).not.toHaveBeenCalled();

  visible.value = false;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();

  visible.value = true;
  await vi.waitFor(() => expect(image('Big')?.src).toBe(streamed));
  expect(resolve).toHaveBeenCalledTimes(1);

  visible.value = false;
  await nextTick();
  cache.dispose();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(streamed);
});

it('recovers once when a cached blob image fails to load without looping forever', async () => {
  const { image, resolve, revoke } = fixture(png, '![One](one.png)');
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const firstSrc = image('One')!.src;
  expect(resolve).toHaveBeenCalledTimes(1);

  image('One')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(image('One')?.src && image('One')!.src !== firstSrc).toBe(true));
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledWith(firstSrc);

  image('One')!.dispatchEvent(new Event('error'));
  await nextTick();
  await Promise.resolve();
  expect(resolve).toHaveBeenCalledTimes(2);
});

it('reuses cached blob URLs when a reply grew after its image resolved', async () => {
  const { image, text, visible, resolve, decode } = fixture(png, '![One](one.png)');
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  text.value = '![One](one.png)\n\nAdditional streamed explanation.';
  await nextTick();

  visible.value = false;
  await nextTick();
  visible.value = true;
  await vi.waitFor(() => expect(image('One')?.src).toBe(src));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
});

it('does not create or leak a blob URL when resolution finishes after unmount', async () => {
  const pending = deferred<string>();
  const { visible, resolve, create, revoke } = fixture(png, '![One](one.png)', () => pending.promise);
  expect(resolve).toHaveBeenCalledTimes(1);

  visible.value = false;
  await nextTick();

  pending.resolve(png);
  await pending.promise;
  await nextTick();
  expect(create).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
});

it('does not revoke or re-decode an open preview image when sibling images resolve', async () => {
  const sibling = deferred<string>();
  const { host, image, create, decode, revoke } = fixture(
    png,
    '~~~md\n![One](one.png)\n~~~\n\n![Two](two.png)',
    (src) => src === 'one.png' ? Promise.resolve(png) : sibling.promise,
  );
  const toggle = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.markdown-preview-toggle button')]
    .find(button => button.textContent?.trim() === name);
  await vi.waitFor(() => expect(toggle('Preview')).toBeDefined());
  toggle('Preview')!.click();
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  expect(create).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(revoke).not.toHaveBeenCalled();

  const small = 'data:image/png;base64,Zm9v';
  sibling.resolve(small);
  await vi.waitFor(() => expect(image('Two')?.src).toBe(small));
  await nextTick();

  expect(image('One')?.src).toBe(src);
  expect(create).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(revoke).not.toHaveBeenCalled();
});

it('keeps the same blob URL without re-decoding while text streams after a displayed image', async () => {
  const { text, image, create, decode, revoke } = fixture(png, '![One](one.png)');
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;

  text.value += '\n\nMore streamed explanation.';
  await nextTick();
  text.value += '\n\nAnother streamed paragraph.';
  await nextTick();

  expect(image('One')?.src).toBe(src);
  expect(create).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(revoke).not.toHaveBeenCalled();
});

it('does not resurrect a grown turn blob URL into a cleared history cache on unmount', async () => {
  const { image, text, visible, resolve, revoke, cache } = fixture(png, '![One](one.png)');
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;

  text.value = '![One](one.png)\n\nGrown text before session switch.';
  await nextTick();
  cache.clear();
  visible.value = false;
  await nextTick();

  expect(revoke).toHaveBeenCalledExactlyOnceWith(src);
  visible.value = true;
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
});
