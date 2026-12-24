// @vitest-environment jsdom
import { createApp, h, nextTick, shallowRef, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../i18n';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { HistoryStateKey, OpenMarkdownImageKey, type OpenMarkdownImage } from '../core/contracts';
import { createImageObjectUrl, releaseImageObjectUrl, retainImageObjectUrl } from '../core/lib';
import Markdown from './Markdown.vue';
import { createHistoryImageCache, HistoryImageCacheKey } from './lib/historyImages';

vi.mock('./lib/markdownWorkers', () => ({ ensureMarkdownWorkers() {} }));

let app: App;
let host: HTMLElement;
beforeEach(() => {
  CSSStyleSheet.prototype.replaceSync = vi.fn();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  app.unmount();
  host.remove();
  vi.unstubAllGlobals();
});

it('keeps resolved image bytes out of the Markdown renderer and opens the selected local file', async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  const url = 'data:image/png;base64,' + 'AAAA'.repeat(4096);
  const open = vi.fn<OpenMarkdownImage>();
  const text = '![Before](before.png)\n\n![After](after.png)\n\nReview complete.';
  const resolveImage = (path: string) => (path === 'before.png' ? first : second).promise;
  const content = new Set<string>();
  app = createApp({ render: () => h(Markdown, { text, resolveImage }) });
  function observe(props: object) {
    if ('content' in props && typeof props.content === 'string' && props.content.includes('Review complete.')) {
      content.add(props.content);
    }
  }
  app.mixin({
    beforeMount() { observe(this.$props); },
    beforeUpdate() { observe(this.$props); },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(HistoryStateKey, new Map());
  app.provide(OpenMarkdownImageKey, open);
  app.mount(host);
  second.resolve(url);
  await vi.waitFor(() => expect(host.querySelector('img[alt="After"]')?.getAttribute('src')).toBe(url));
  first.resolve(url);
  await vi.waitFor(() => expect(host.querySelector('img[alt="Before"]')?.getAttribute('src')).toBe(url));
  const after = host.querySelector('img[alt="After"]')!;
  after.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect.soft(open.mock.calls[0]?.[0].path).toBe('after.png');
  expect.soft(content.size).toBe(1);
  expect([...content].some((value) => value.includes(url))).toBe(false);
});

it('does not let a late image result replace a newer local file at the same position', async () => {
  const pending = deferred<string>();
  const text = shallowRef('![Old](old.png)');
  const url = 'data:image/png;base64,YmFy';
  const resolveImage = (path: string) => path === 'old.png' ? pending.promise : Promise.resolve(url);
  app = createApp({ render: () => h(Markdown, { text: text.value, resolveImage }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  text.value = '![New](new.png)';
  await vi.waitFor(() => expect(host.querySelector('img[alt="New"]')?.getAttribute('src')).toBe(url));
  pending.resolve('data:image/png;base64,Zm9v');
  await pending.promise;
  await nextTick();
  expect(host.querySelector('img[alt="New"]')?.getAttribute('src')).toBe(url);
});

it('keeps an evicted image readable until both the thumbnail and its preview are gone', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, {
    createObjectURL: () => 'blob:local-preview',
    revokeObjectURL: revoke,
  }));
  const url = createImageObjectUrl(new Blob(['preview']));
  const visible = shallowRef(true);
  const resolveImage = async () => url;
  app = createApp({ render: () => visible.value ? h(Markdown, { text: '![Preview](image.png)', resolveImage }) : null });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await vi.waitFor(() => expect(host.querySelector('img')?.getAttribute('src')).toBe(url));

  releaseImageObjectUrl(url);
  expect(revoke).not.toHaveBeenCalled();
  const closePreview = retainImageObjectUrl(url);
  expect(closePreview).toBeDefined();
  visible.value = false;
  await nextTick();
  expect(revoke).not.toHaveBeenCalled();
  closePreview?.();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
  expect(retainImageObjectUrl(url)).toBeUndefined();
});

it('keeps the real source of a local Markdown and HTML image next to an external one', async () => {
  const open = vi.fn<OpenMarkdownImage>();
  const url = 'data:image/png;base64,Zm9v';
  const text = '![Local](docs/pic.png)\n\n<img src="docs/pic.png" alt="HTML" />\n\n![Remote](https://example.com/logo.png)';
  const resolveImage = vi.fn(async () => url);
  app = createApp({ render: () => h(Markdown, { text, resolveImage }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenMarkdownImageKey, open);
  app.mount(host);
  await vi.waitFor(() => {
    expect([...host.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
      url, url, 'https://example.com/logo.png',
    ]);
  });
  expect(resolveImage).toHaveBeenCalledExactlyOnceWith('docs/pic.png');
  host.querySelector('img')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ src: url, path: 'docs/pic.png' }));
});

it('shows large local images written as HTML and keeps their bytes out of the Markdown renderer', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:large', revokeObjectURL: revoke }));
  const large = createImageObjectUrl(new Blob(['large']));
  const small = 'data:image/png;base64,' + 'AAAA'.repeat(4096);
  const text = '<p align="center"><img src="large.png" alt="Large" width="200"></p>\n\nBefore <img src="small.png" alt="Small"> after';
  const visible = shallowRef(true);
  const content = new Set<string>();
  app = createApp({ render: () => visible.value ? h(Markdown, { text, resolveImage: async (path: string) => path === 'large.png' ? large : small }) : null });
  app.mixin({
    beforeUpdate() {
      if ('content' in this.$props && typeof this.$props.content === 'string') content.add(this.$props.content);
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const image = (alt: string) => host.querySelector(`img[alt="${alt}"]`);
  await vi.waitFor(() => {
    expect(image('Large')?.getAttribute('src')).toBe(large);
    expect(image('Small')?.getAttribute('src')).toBe(small);
  });
  expect(image('Large')?.getAttribute('width')).toBe('200');
  expect([...content].some((value) => value.includes(small))).toBe(false);

  releaseImageObjectUrl(large);
  expect(revoke).not.toHaveBeenCalled();
  visible.value = false;
  await nextTick();
  expect(revoke).toHaveBeenCalledExactlyOnceWith(large);
});

it('replaces an HTML image when the text or the file it points to changes', async () => {
  const text = shallowRef('<img src="a.png" alt="Shot">');
  const version = shallowRef('1');
  const url = (path: string) => `data:image/png;base64,${btoa(path + version.value)}`;
  const resolver = shallowRef(async (path: string) => url(path));
  app = createApp({ render: () => h(Markdown, { text: text.value, resolveImage: resolver.value }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const source = () => host.querySelector('img[alt="Shot"]')?.getAttribute('src');
  await vi.waitFor(() => expect(source()).toBe(url('a.png')));

  text.value = '<img src="b.png" alt="Shot">';
  await vi.waitFor(() => expect(source()).toBe(url('b.png')));

  version.value = '2';
  resolver.value = async (path) => url(path);
  await vi.waitFor(() => expect(source()).toBe(url('b.png')));
});

it('keeps a large HTML image readable when more text replaces its element', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:large', revokeObjectURL: revoke }));
  const large = createImageObjectUrl(new Blob(['large']));
  const text = shallowRef('<img src="large.png" alt="Large">');
  app = createApp({ render: () => h(Markdown, { text: text.value, resolveImage: async () => large }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const image = () => host.querySelector('img[alt="Large"]');
  await vi.waitFor(() => expect(image()?.getAttribute('src')).toBe(large));
  releaseImageObjectUrl(large);
  const first = image();

  text.value += '\nA line of text';
  await vi.waitFor(() => {
    expect(host.textContent).toContain('A line of text');
    expect(image()?.getAttribute('src')).toBe(large);
  });

  expect(image()).not.toBe(first);
  expect(revoke).not.toHaveBeenCalled();
  text.value = 'No image';
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith(large));
});

it('stops showing an HTML image as soon as the text points to another file', async () => {
  const pending = deferred<string>();
  const url = 'data:image/png;base64,Zm9v';
  const text = shallowRef('<img src="a.png" alt="Shot">');
  app = createApp({ render: () => h(Markdown, { text: text.value, resolveImage: (path: string) => path === 'a.png' ? Promise.resolve(url) : pending.promise }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const source = () => host.querySelector('img[alt="Shot"]')?.getAttribute('src');
  await vi.waitFor(() => expect(source()).toBe(url));

  text.value = '<img src="b.png" alt="Shot">';
  await vi.waitFor(() => expect(source()).not.toBe(url));

  pending.resolve('data:image/png;base64,YmFy');
  await vi.waitFor(() => expect(source()).toBe('data:image/png;base64,YmFy'));
});

it('shows an already loaded HTML image as soon as its message is mounted again', async () => {
  const url = 'data:image/png;base64,Zm9v';
  const history = new Map();
  const images = createHistoryImageCache();
  const mount = () => {
    app = createApp({ render: () => h(Markdown, { text: '<img src="a.png" alt="Shot">', resolveImage: async () => url }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(HistoryStateKey, history);
    app.provide(HistoryImageCacheKey, images);
    app.mount(host);
  };
  const source = () => host.querySelector('img[alt="Shot"]')?.getAttribute('src');
  mount();
  await vi.waitFor(() => expect(source()).toBe(url));
  app.unmount();

  mount();

  expect(source()).toBe(url);
});

it('keeps the working preview when another file is missing and retries it with a new resolver', async () => {
  const text = '![Cover](cover.png)\n\n![Details](details.png)';
  const cover = 'data:image/png;base64,Y292ZXI=';
  const details = 'data:image/png;base64,ZGV0YWlscw==';
  const open = vi.fn<OpenMarkdownImage>();
  const resolver = shallowRef(async (path: string) => path === 'cover.png' ? cover : path);
  app = createApp({ render: () => h(Markdown, { text, resolveImage: resolver.value }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenMarkdownImageKey, open);
  app.mount(host);
  const source = (alt: string) => host.querySelector(`img[alt="${alt}"]`)?.getAttribute('src');
  await vi.waitFor(() => expect(source('Cover')).toBe(cover));
  host.querySelector('img[alt="Cover"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ src: cover, path: 'cover.png' }));

  resolver.value = async (path) => path === 'cover.png' ? cover : details;
  await vi.waitFor(() => expect(source('Details')).toBe(details));
  expect(source('Cover')).toBe(cover);
});

it.each(['~/shot.png', '~\\shot.png'])('does not offer %s, which is in the home directory, as a file of the project', async (src) => {
  const open = vi.fn<OpenMarkdownImage>();
  const url = 'data:image/png;base64,Zm9v';
  app = createApp({ render: () => h(Markdown, { text: `![Shot](<${src}>)`, resolveImage: async () => url }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenMarkdownImageKey, open);
  app.mount(host);
  await vi.waitFor(() => expect(host.querySelector('img')?.getAttribute('src')).toBe(url));

  host.querySelector('img')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));

  expect(open.mock.calls.map(([payload]) => payload.path)).toEqual([undefined]);
});

it.each([
  { place: 'a code block', text: '```html\n<img src="logo.png">\n```', code: '<img src="logo.png">' },
  { place: 'a diff', text: '```diff\n+![Logo](logo.png)\n```', code: '![Logo](logo.png)' },
  { place: 'inline code', text: 'Add `<img src="logo.png">` to the page.', code: 'Add <img src="logo.png"> to the page.' },
])('shows the image address in $place as written', async ({ text, code }) => {
  const url = 'data:image/png;base64,Zm9v';
  const resolveImage = vi.fn(async () => url);
  app = createApp({ render: () => h(Markdown, { text: `${text}\n\n![Shot](shot.png)`, resolveImage }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  await vi.waitFor(() => expect(host.querySelector('img[alt="Shot"]')?.getAttribute('src')).toBe(url));

  expect(host.textContent).toContain(code);
  expect(resolveImage.mock.calls).toEqual([['shot.png']]);
});

it('shows local images in the preview of a Markdown code block and keeps its code as written', async () => {
  const url = 'data:image/png;base64,Zm9v';
  app = createApp({ render: () => h(Markdown, { text: '```md\n![Demo](demo.png)\n```', resolveImage: async () => url }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const toggle = await vi.waitFor(() => {
    const button = [...host.querySelectorAll<HTMLElement>('.markdown-preview-toggle button')].find((item) => item.textContent?.trim() === 'Preview');
    expect(button).toBeDefined();
    return button!;
  });
  expect(host.textContent).toContain('![Demo](demo.png)');

  toggle.click();

  await vi.waitFor(() => expect(host.querySelector('.markdown-code-preview img')?.getAttribute('src')).toBe(url));
});

it.each([
  { result: 'the image', url: 'data:image/png;base64,Zm9v' },
  { result: 'the original address of a missing file', url: 'demo.png' },
])('shows $result in a Markdown preview opened before the image was read', async ({ url }) => {
  const pending = deferred<string>();
  app = createApp({ render: () => h(Markdown, { text: '```md\n<img src="demo.png" alt="Demo">\n```', resolveImage: () => pending.promise }) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  const toggle = await vi.waitFor(() => {
    const button = [...host.querySelectorAll<HTMLElement>('.markdown-preview-toggle button')].find((item) => item.textContent?.trim() === 'Preview');
    expect(button).toBeDefined();
    return button!;
  });
  toggle.click();
  const image = () => host.querySelector('.markdown-code-preview img');
  await vi.waitFor(() => expect(image()).not.toBeNull());
  expect(image()?.getAttribute('src')).not.toBe(url);

  pending.resolve(url);

  await vi.waitFor(() => expect(image()?.getAttribute('src')).toBe(url));
});
