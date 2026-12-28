// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { DaemonApiError, type KimiWebApi } from '../core/api';
import { createKimiI18n } from '../i18n';
import { HistoryStateKey, OpenMarkdownImageKey, type OpenMarkdownImage } from '../core/contracts';
import { createImageObjectUrl, releaseImageObjectUrl, retainImageObjectUrl } from '../core/lib';
import { initClientApi, resetClientApi } from '../client/client/api';
import { createFakeKimiWebApi } from '../client/testing/fakeKimiWebApi';
import { clearImageBlobCache, invalidateImageBlobsForSession, useWorkspaceFiles } from '../client/composables/useWorkspaceFiles';
import { sessionsStore } from '../client/stores/sessions';
import Markdown from './Markdown.vue';
import { createHistoryImageCache, HistoryImageCacheKey, tagImageResolver } from './lib/historyImages';
import { IMAGE_PLACEHOLDER } from './lib/imageSizes';
import { noteRevokedLocalImageBlobUrl } from './lib/localImageUrls';

vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers() {} }));

const payload = 'QUJD'.repeat(524_288);
const png = 'data:image/png;base64,' + payload;

function fixture(
  source = png,
  body = '![One](one.png)\n\n<img src="one.png" alt="Two">',
  customResolve?: (src: string) => Promise<string>,
  options?: { fromBase64?: boolean },
) {
  CSSStyleSheet.prototype.replaceSync = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let index = 0;
  const create = vi.fn((blob: Blob) => 'blob:preview-' + blob.type + '-' + ++index);
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  const decode = vi.fn((data: string) => Uint8Array.from(Buffer.from(data, 'base64')));
  if (options?.fromBase64 === false) Reflect.deleteProperty(Uint8Array, 'fromBase64');
  else Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: decode });
  const open = vi.fn<OpenMarkdownImage>();
  const host = document.createElement('div');
  const cache = createHistoryImageCache();
  const visible = shallowRef(true);
  const text = shallowRef(body);
  const resolve = vi.fn(customResolve ?? (async () => source));
  const resolveProp = shallowRef<(src: string) => Promise<string>>(resolve);
  const app = createApp({ render: () => visible.value ? h(Markdown, { text: text.value, stateKey: 'answer', resolveImage: resolveProp.value }) : null });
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
  return { host, text, visible, open, resolve, resolveProp, create, revoke, image, decode, cache };
}

const original = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64');
let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
  clearImageBlobCache();
  resetClientApi();
  sessionsStore().setSessions([]);
  sessionsStore().setActiveSessionId(undefined);
  if (original) Object.defineProperty(Uint8Array, 'fromBase64', original);
  else Reflect.deleteProperty(Uint8Array, 'fromBase64');
  vi.useRealTimers();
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

it('keeps all concurrently streamed >64 MiB images alive across LRU eviction during async handoff', async () => {
  const downloadResolvers = new Map<string, (blob: Blob) => void>();
  const apiMock = {
    readFile: vi.fn().mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' })),
    downloadSessionFile: vi.fn((_sid: string, path: string) => new Promise<Blob>((resolve) => {
      downloadResolvers.set(path, resolve);
    })),
  };
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
  sessionsStore().setSessions([{ id: 's-concurrent', cwd: '/repo' } as never]);
  sessionsStore().setActiveSessionId('s-concurrent');
  const { resolveImageUrl } = useWorkspaceFiles();

  const { image, visible, revoke, cache } = fixture(
    '',
    '![A](a.png)\n\n![B](b.png)\n\n![C](c.png)',
    (src) => resolveImageUrl(src),
  );
  await vi.waitFor(() => expect(downloadResolvers.size).toBe(3));

  const makeBigBlob = () => ({ size: 30 * 1024 * 1024, type: 'image/png' } as Blob);
  downloadResolvers.get('a.png')!(makeBigBlob());
  downloadResolvers.get('b.png')!(makeBigBlob());
  downloadResolvers.get('c.png')!(makeBigBlob());

  await vi.waitFor(() => {
    expect(image('A')?.src.startsWith('blob:')).toBe(true);
    expect(image('B')?.src.startsWith('blob:')).toBe(true);
    expect(image('C')?.src.startsWith('blob:')).toBe(true);
  });
  const urlA = image('A')!.src;
  const urlB = image('B')!.src;
  const urlC = image('C')!.src;

  clearImageBlobCache();
  const probeA = retainImageObjectUrl(urlA);
  expect(probeA).toBeTypeOf('function');
  probeA!();
  expect(revoke).not.toHaveBeenCalledWith(urlA);
  expect(revoke).not.toHaveBeenCalledWith(urlB);
  expect(revoke).not.toHaveBeenCalledWith(urlC);

  visible.value = false;
  await nextTick();
  cache.dispose();
  expect(revoke).toHaveBeenCalledWith(urlA);
  expect(revoke).toHaveBeenCalledWith(urlB);
  expect(revoke).toHaveBeenCalledWith(urlC);
});

it('retries a revoked blob URL without rendering it or consuming error-recovery retries', async () => {
  let attempt = 0;
  let deadUrl = '';
  let liveUrl = '';
  let recoveredUrl = '';
  const { image, resolve } = fixture('', '![Shot](shot.png)', async () => {
    attempt += 1;
    if (attempt === 1) {
      deadUrl = createImageObjectUrl(new Blob(['dead'], { type: 'image/png' }), () => noteRevokedLocalImageBlobUrl(deadUrl));
      releaseImageObjectUrl(deadUrl);
      return deadUrl;
    }
    if (attempt === 2) {
      liveUrl = createImageObjectUrl(new Blob(['live'], { type: 'image/png' }));
      return liveUrl;
    }
    recoveredUrl = createImageObjectUrl(new Blob(['recovered'], { type: 'image/png' }));
    return recoveredUrl;
  });

  await vi.waitFor(() => expect(image('Shot')?.src).toBe(liveUrl));
  expect(image('Shot')?.src).not.toBe(deadUrl);
  expect(resolve).toHaveBeenCalledTimes(2);

  image('Shot')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(image('Shot')?.src).toBe(recoveredUrl));
  expect(resolve).toHaveBeenCalledTimes(3);
  releaseImageObjectUrl(liveUrl);
  releaseImageObjectUrl(recoveredUrl);
});

it('invalidates the workspace blob cache when recovering a broken streamed image', async () => {
  let downloads = 0;
  const apiMock = {
    readFile: vi.fn().mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' })),
    downloadSessionFile: vi.fn(async () => new Blob([`v${++downloads}`], { type: 'image/png' })),
  };
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
  sessionsStore().setSessions([{ id: 's-recover', cwd: '/repo' } as never]);
  sessionsStore().setActiveSessionId('s-recover');
  const { resolveImageUrl } = useWorkspaceFiles();

  const { image, revoke } = fixture('', '![Streamed](streamed.png)', (src) => resolveImageUrl(src));
  await vi.waitFor(() => expect(image('Streamed')?.src.startsWith('blob:')).toBe(true));
  const firstSrc = image('Streamed')!.src;
  expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(1);

  image('Streamed')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(image('Streamed')?.src && image('Streamed')!.src !== firstSrc).toBe(true));
  expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledWith(firstSrc);
});

it('recovers a broken HTML image once and revokes its blob URL on terminal error', async () => {
  const { image, resolve, revoke } = fixture(png, '<img src="one.png" alt="HtmlShot">');
  await vi.waitFor(() => expect(image('HtmlShot')?.src.startsWith('blob:')).toBe(true));
  const firstSrc = image('HtmlShot')!.src;
  expect(resolve).toHaveBeenCalledTimes(1);

  image('HtmlShot')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(image('HtmlShot')?.src && image('HtmlShot')!.src !== firstSrc).toBe(true));
  const secondSrc = image('HtmlShot')!.src;
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledWith(firstSrc);

  image('HtmlShot')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith(secondSrc));
  expect(resolve).toHaveBeenCalledTimes(2);
});

it('evicts corrupt large images on terminal error so remounting does not re-decode them', async () => {
  const { image, visible, resolve, resolveProp, decode, create, revoke } = fixture(png, '![Bad](bad.png)');
  await vi.waitFor(() => expect(image('Bad')?.src.startsWith('blob:')).toBe(true));
  const firstSrc = image('Bad')!.src;
  expect(decode).toHaveBeenCalledTimes(1);

  image('Bad')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(image('Bad')?.src && image('Bad')!.src !== firstSrc).toBe(true));
  const secondSrc = image('Bad')!.src;
  expect(decode).toHaveBeenCalledTimes(2);
  expect(revoke).toHaveBeenCalledWith(firstSrc);

  image('Bad')!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith(secondSrc));
  await vi.waitFor(() => expect(image('Bad')?.getAttribute('src')).toBe('bad.png'));
  expect(image('Bad')?.getAttribute('src')).not.toContain(IMAGE_PLACEHOLDER);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledTimes(2);

  visible.value = false;
  await nextTick();
  visible.value = true;
  await vi.waitFor(() => expect(image('Bad')?.getAttribute('src')).toBe('bad.png'));
  expect(image('Bad')?.getAttribute('src')).not.toContain(IMAGE_PLACEHOLDER);
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledTimes(2);

  const fixedResolve = vi.fn(async () => png);
  resolveProp.value = tagImageResolver(fixedResolve, 'fixed-token');
  await vi.waitFor(() => expect(image('Bad')?.src.startsWith('blob:')).toBe(true));
  expect(fixedResolve).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(3);
});

it('reloads a previously broken image across ConversationPane session remounts with shared historyState', async () => {
  CSSStyleSheet.prototype.replaceSync = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let seq = 0;
  const create = vi.fn((blob: Blob) => 'blob:session-' + blob.type + '-' + ++seq);
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
  const decode = vi.fn((data: string) => Uint8Array.from(Buffer.from(data, 'base64')));
  Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: decode });

  const sharedHistoryState = new Map<string, unknown>();
  const resolve = vi.fn(async () => png);
  const host = document.createElement('div');
  const firstCache = createHistoryImageCache();
  const firstApp = createApp({ render: () => h(Markdown, { text: '![Bad](bad.png)', stateKey: 'answer', resolveImage: resolve }) });
  firstApp.use(createKimiI18n({ locale: 'en' }));
  firstApp.provide(HistoryStateKey, sharedHistoryState);
  firstApp.provide(HistoryImageCacheKey, firstCache);
  firstApp.mount(host);
  unmount = () => {
    firstCache.dispose();
    firstApp.unmount();
  };

  const img = () => host.querySelector<HTMLImageElement>('img[alt="Bad"]');
  await vi.waitFor(() => expect(img()?.src.startsWith('blob:')).toBe(true));
  const firstSrc = img()!.src;
  img()!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(img()?.src && img()!.src !== firstSrc).toBe(true));
  const secondSrc = img()!.src;
  img()!.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith(secondSrc));
  expect(resolve).toHaveBeenCalledTimes(2);

  firstApp.unmount();
  firstCache.dispose();

  const secondCache = createHistoryImageCache();
  const secondApp = createApp({ render: () => h(Markdown, { text: '![Bad](bad.png)', stateKey: 'answer', resolveImage: resolve }) });
  secondApp.use(createKimiI18n({ locale: 'en' }));
  secondApp.provide(HistoryStateKey, sharedHistoryState);
  secondApp.provide(HistoryImageCacheKey, secondCache);
  secondApp.mount(host);
  unmount = () => {
    secondCache.dispose();
    secondApp.unmount();
  };

  await vi.waitFor(() => expect(img()?.src.startsWith('blob:')).toBe(true));
  expect(resolve).toHaveBeenCalledTimes(3);
  expect(decode).toHaveBeenCalledTimes(3);
});

it('delivers the refreshed blob to a non-rotating Markdown view when refresh invalidates an in-flight stream', async () => {
  let finishStale!: (blob: Blob) => void;
  const apiMock = {
    readFile: vi.fn().mockRejectedValue(new DaemonApiError({ code: 41302, msg: 'too large', requestId: 'r1' })),
    downloadSessionFile: vi.fn()
      .mockImplementationOnce(() => new Promise<Blob>((resolve) => { finishStale = resolve; }))
      .mockResolvedValueOnce(new Blob(['fresh'], { type: 'image/png' })),
  };
  initClientApi(createFakeKimiWebApi(apiMock as unknown as KimiWebApi));
  sessionsStore().setSessions([{ id: 's-refresh', cwd: '/repo' } as never]);
  sessionsStore().setActiveSessionId('s-refresh');
  const { resolveImageUrl } = useWorkspaceFiles();

  const { image } = fixture('', '![Chart](chart.png)', (src) => resolveImageUrl(src));
  await vi.waitFor(() => expect(finishStale).toBeTypeOf('function'));

  invalidateImageBlobsForSession('s-refresh', { reason: 'refresh' });
  finishStale(new Blob(['stale'], { type: 'image/png' }));

  await vi.waitFor(() => expect(image('Chart')?.src.startsWith('blob:')).toBe(true));
  expect(apiMock.downloadSessionFile).toHaveBeenCalledTimes(2);
});

it('misses history image cache on remount when the resolver token rotates offscreen', async () => {
  const resolveV1 = vi.fn(async () => png);
  const resolveV2 = vi.fn(async () => 'data:image/png;base64,Zm9v');
  const { image, visible, resolveProp, revoke } = fixture(png, '![Shot](shot.png)', tagImageResolver(resolveV1, 'turn-v1'));
  await vi.waitFor(() => expect(image('Shot')?.src.startsWith('blob:')).toBe(true));
  const firstSrc = image('Shot')!.src;
  expect(resolveV1).toHaveBeenCalledTimes(1);

  visible.value = false;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();

  resolveProp.value = tagImageResolver(resolveV2, 'turn-v2');
  visible.value = true;
  await vi.waitFor(() => expect(image('Shot')?.src).toBe('data:image/png;base64,Zm9v'));
  expect(resolveV2).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith(firstSrc);
});

it('materializes a preview-only image in place once streaming adds it to the message body', async () => {
  const { text, visible, image, resolve, decode, create, revoke } = fixture(png, '~~~md\n![One](one.png)\n~~~');
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
  expect(decode).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();

  text.value = '~~~md\n![One](one.png)\n~~~\n\n![One](one.png)';
  await vi.waitFor(() => expect(image('One')?.src.startsWith('blob:')).toBe(true));
  const src = image('One')!.src;
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);

  visible.value = false;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();
  visible.value = true;
  await vi.waitFor(() => expect(image('One')?.src).toBe(src));
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledTimes(1);
});

it('falls back to the original data URL when Uint8Array.fromBase64 is unavailable', async () => {
  const { image, create, revoke } = fixture(png, '![One](one.png)', undefined, { fromBase64: false });
  await vi.waitFor(() => expect(image('One')?.src).toBe(png));
  expect(create).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
});
