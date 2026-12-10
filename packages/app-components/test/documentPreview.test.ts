// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { OpenWithDefaultAppKey } from '@moonshot-ai/app-client/contracts';
import type { FileData } from '@moonshot-ai/app-core/client/types';
import FilePreview from '../src/FilePreview.vue';
import { textOf, within } from './helpers/dom';

const runtime = vi.hoisted(() => ({
  deferredLoads: false,
  metadataReady: false,
  localWorkspace: true,
  pushWarning: vi.fn(),
  mounts: [] as Array<{
    fileName?: string;
    file?: unknown;
    pluginName?: string;
    toolbar?: { search?: boolean; print?: boolean };
    destroy: ReturnType<typeof vi.fn>;
    load: () => void;
    fail: (error: Error) => void;
  }>,
}));

vi.mock('@open-file-viewer/core', () => {
  const plugin = (name: string, tag?: 'audio' | 'video' | 'img') => ({
    name,
    match: () => true,
    render: (context: { viewport: HTMLElement }) => {
      if (tag !== undefined) {
        const media = document.createElement(tag);
        media.setAttribute('src', 'blob:https://example.test/preview');
        if (runtime.metadataReady && media instanceof HTMLMediaElement) Object.defineProperty(media, 'readyState', { value: 1 });
        media.addEventListener('error', () => {
          const download = document.createElement('a');
          download.href = 'https://example.test/unauthenticated-download';
          download.textContent = 'PLUGIN_FALLBACK_DOWNLOAD';
          context.viewport.append(download);
        });
        context.viewport.append(media);
      }
      return { destroy() {} };
    },
  });
  return {
    officePlugin: () => plugin('office'),
    pdfPlugin: () => plugin('pdf'),
    imagePlugin: () => plugin('image', 'img'),
    audioPlugin: () => plugin('audio', 'audio'),
    videoPlugin: () => plugin('video', 'video'),
    createViewer: (options: {
      container: HTMLElement;
      fileName?: string;
      file?: unknown;
      plugins: Array<{ name: string; render: (ctx: { viewport: HTMLElement }) => { destroy(): void } | Promise<{ destroy(): void }> }>;
      toolbar?: { search?: boolean; print?: boolean };
      onLoad?: () => void;
      onError?: (error: Error) => void;
    }) => {
      const controls = document.createElement('div');
      controls.textContent = 'VIEWER_CONTROLS';
      const viewport = document.createElement('div');
      viewport.textContent = `Rendered ${options.fileName}`;
      options.container.append(controls, viewport);
      const instance = Promise.resolve(options.plugins[0]!.render({ viewport }));
      const destroy = vi.fn(() => {
        void instance.then((value) => value.destroy());
        options.container.replaceChildren();
      });
      runtime.mounts.push({
        fileName: options.fileName,
        file: options.file,
        pluginName: options.plugins[0]!.name,
        toolbar: options.toolbar,
        destroy,
        load: () => options.onLoad?.(),
        fail: (error) => options.onError?.(error),
      });
      if (!runtime.deferredLoads) options.onLoad?.();
      return { destroy, resize() {} };
    },
  };
});

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: { props: ['text'], setup: (props: { text: string }) => () => h('div', props.text) } }));
vi.mock('@moonshot-ai/app-client/stores', () => ({
  workspacesStore: () => ({ isLocalWorkspace: runtime.localWorkspace }),
  useWarningsStore: () => ({ pushWarning: runtime.pushWarning }),
}));

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  runtime.mounts.length = 0;
  runtime.deferredLoads = false;
  runtime.metadataReady = false;
  runtime.localWorkspace = true;
  runtime.pushWarning.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  app?.unmount();
  app = null;
  await nextTick();
  host.remove();
  vi.restoreAllMocks();
});

function previewText(): string {
  return `${host.textContent ?? ''}${host.querySelector('.document-preview-boundary')?.shadowRoot?.textContent ?? ''}`;
}

function mount(options: {
  file: FileData;
  documentBlob?: Blob;
  mediaUrl?: string;
  active?: boolean;
  line?: number;
  refreshError?: string;
  openNative?: (path: string) => Promise<boolean>;
  downloadFile?: () => Promise<Blob | null>;
}) {
  const props = reactive({ ...options, loading: false });
  app = createApp({ render: () => h(FilePreview, props) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(OpenWithDefaultAppKey, options.openNative);
  app.mount(host);
  return props;
}

function documentFile(path: string): FileData {
  return { path, content: '', encoding: 'base64', isBinary: true, size: 3, mime: 'application/octet-stream' };
}

const csvContent = 'name,note\r\nexample,"first\r\nsecond"\r\nlast,value';

function csvFile(): FileData {
  return {
    path: 'records.csv',
    content: csvContent,
    encoding: 'utf-8',
    isBinary: false,
    mime: 'text/csv',
    size: csvContent.length,
  };
}

describe('unified document preview', () => {
  it('keeps an inline Markdown preview even when its label has a document extension', () => {
    mount({
      file: { path: 'plan.docx', content: '# Proposed plan', encoding: 'utf-8', mime: 'text/markdown', isBinary: false, size: 15 },
    });

    expect(previewText()).toContain('# Proposed plan');
    expect(previewText()).not.toContain('Unable to preview');
    expect(runtime.mounts).toHaveLength(0);
  });

  it('does not send a remote workspace path to the local default application', async () => {
    runtime.localWorkspace = false;
    const openNative = vi.fn(async () => true);
    const downloadFile = vi.fn(async () => new Blob(['remote document']));
    mount({ file: documentFile('/remote/report.pdf'), documentBlob: new Blob(['pdf']), openNative, downloadFile });
    await vi.waitFor(() => expect(previewText()).toContain('Rendered report.pdf'));

    expect(previewText()).not.toContain('Open in default app');
    expect(host.querySelector('button[aria-label="Download"]')).not.toBeNull();
    expect(openNative).not.toHaveBeenCalled();
  });

  it('renders an Office document inside the file panel and keeps the native open action', async () => {
    const openNative = vi.fn(async () => true);
    const blob = new Blob(['doc']);
    mount({ file: documentFile('report.docx'), documentBlob: blob, openNative });

    await vi.waitFor(() => expect(previewText()).toContain('Rendered report.docx'));
    expect(runtime.mounts[0]!.file).toBe(blob);
    expect(runtime.mounts[0]!.toolbar).toMatchObject({ search: false, print: false });
    const button = [...host.querySelectorAll('button')].find((el) => el.textContent?.includes('Open in default app'));
    expect(button).toBeDefined();
    button!.click();
    await vi.waitFor(() => expect(openNative).toHaveBeenCalledWith('report.docx'));
  });

  it('previews PDFs with the unified viewer by default', async () => {
    const blob = new Blob(['pdf'], { type: 'application/pdf' });
    mount({ file: { ...documentFile('report.pdf'), mime: 'application/pdf' }, documentBlob: blob });
    await vi.waitFor(() => expect(previewText()).toContain('Rendered report.pdf'));

    expect(runtime.mounts[0]).toMatchObject({ file: blob, pluginName: 'pdf' });
    expect(host.querySelector('iframe')).toBeNull();
  });

  it('uses the image plugin and its unified toolbar by default', async () => {
    const blob = new Blob(['image'], { type: 'image/png' });
    mount({ file: { ...documentFile('photo.png'), mime: 'image/png' }, documentBlob: blob });
    await vi.waitFor(() => expect(host.querySelector('img')).not.toBeNull());

    expect(runtime.mounts[0]).toMatchObject({ file: blob, pluginName: 'image', toolbar: { zoom: true, rotate: true } });
    expect(within(host).queryByRole('tab', { name: 'Actual' })).toBeNull();
    expect(host.querySelector('[data-quote-display-lines]')).toBeNull();
  });

  it('switches from an image preview to audio playback and releases the image viewer', async () => {
    const props = mount({ file: { ...documentFile('photo.png'), mime: 'image/png' }, documentBlob: new Blob(['image']) });
    await vi.waitFor(() => expect(host.querySelector('img')).not.toBeNull());
    const imageViewer = runtime.mounts[0]!;

    props.file = documentFile('recording.mp3');
    props.mediaUrl = '/api/v1/media-stream/example';
    await vi.waitFor(() => expect(host.querySelector('audio')).not.toBeNull());

    expect(imageViewer.destroy).toHaveBeenCalledOnce();
    expect(host.querySelector('img')).toBeNull();
    expect(runtime.mounts[1]).toMatchObject({ file: props.mediaUrl, pluginName: 'audio' });
  });

  it.each([
    ['recording.mp3', 'audio'],
    ['movie.mp4', 'video'],
  ] as const)('plays %s through its media URL and keeps position when its tab becomes inactive', async (path, tag) => {
    const mediaUrl = '/api/v1/media-stream/example';
    const props = mount({ file: documentFile(path), mediaUrl, active: true });
    await vi.waitFor(() => expect(host.querySelector(tag)).not.toBeNull());
    const media = host.querySelector<HTMLMediaElement>(tag)!;
    expect(runtime.mounts[0]).toMatchObject({ file: mediaUrl, pluginName: tag });
    expect(media.getAttribute('controlslist')).toBe('nodownload');
    expect(within(host).getByRole('status', { name: 'Loading…' })).toBeTruthy();

    media.dispatchEvent(new Event('loadedmetadata'));
    await nextTick();
    expect(within(host).queryByRole('status', { name: 'Loading…' })).toBeNull();
    media.currentTime = 42;
    props.active = false;
    await nextTick();
    expect(media.pause).toHaveBeenCalled();
    props.active = true;
    await nextTick();
    expect(host.querySelector(tag)).toBe(media);
    expect(media.currentTime).toBe(42);
    expect(runtime.mounts).toHaveLength(1);

    app?.unmount();
    app = null;
    await nextTick();
    expect(media.hasAttribute('src')).toBe(false);
    expect(media.load).toHaveBeenCalled();
    expect(runtime.mounts[0]!.destroy).toHaveBeenCalledOnce();
  });

  it('prevents playback from an inactive preview without rebuilding the player', async () => {
    mount({ file: documentFile('recording.mp3'), mediaUrl: '/api/v1/media-stream/example', active: false });
    await vi.waitFor(() => expect(host.querySelector('audio')).not.toBeNull());
    const media = host.querySelector('audio')!;
    vi.mocked(media.pause).mockClear();
    media.dispatchEvent(new Event('play'));
    expect(media.pause).toHaveBeenCalledOnce();
    expect(runtime.mounts).toHaveLength(1);
  });

  it('recognizes metadata already loaded before the media plugin finishes mounting', async () => {
    runtime.metadataReady = true;
    mount({ file: documentFile('movie.mp4'), mediaUrl: '/api/v1/media-stream/example' });
    await vi.waitFor(() => expect(host.querySelector('video')).not.toBeNull());
    expect(within(host).queryByRole('status', { name: 'Loading…' })).toBeNull();
  });

  it.each([
    ['recording.mp3', 'audio', 'Unable to play this file'],
    ['movie.mp4', 'video', 'Unable to play this file'],
    ['photo.png', 'img', 'Unable to preview this image'],
  ] as const)('localizes %s failures and retains only the authorized original download', async (path, tag, message) => {
    const downloadFile = vi.fn(async () => new Blob(['original']));
    mount({ file: documentFile(path), mediaUrl: '/api/v1/media-stream/example', downloadFile });
    await vi.waitFor(() => expect(host.querySelector(tag)).not.toBeNull());
    host.querySelector(tag)!.dispatchEvent(new Event('error'));
    await nextTick();

    expect(within(host).getByRole('alert').textContent).toContain(message);
    expect(within(host).getByRole('button', { name: 'Download' })).toBeTruthy();
    expect(previewText()).not.toContain('PLUGIN_FALLBACK_DOWNLOAD');
    expect(host.querySelector('a[href="https://example.test/unauthenticated-download"]')).toBeNull();
  });

  it('destroys the document instance when switching to a plain text file', async () => {
    const props = mount({ file: documentFile('report.xlsx'), documentBlob: new Blob(['sheet']) });
    await vi.waitFor(() => expect(previewText()).toContain('Rendered report.xlsx'));
    const instance = runtime.mounts[0]!;

    props.file = { path: 'report.txt', content: 'Plain text report', encoding: 'utf-8', isBinary: false, size: 17, mime: 'text/plain' };
    await nextTick();

    expect(instance.destroy).toHaveBeenCalledOnce();
    expect(previewText()).toContain('Plain text report');
  });

  it('cleans up each preview and ignores callbacks from the previous file', async () => {
    runtime.deferredLoads = true;
    const props = mount({ file: documentFile('old.docx'), documentBlob: new Blob(['old']) });
    await vi.waitFor(() => expect(previewText()).toContain('Rendered old.docx'));
    const previous = runtime.mounts[0]!;

    props.file = documentFile('current.pdf');
    props.documentBlob = new Blob(['current']);
    await vi.waitFor(() => expect(previewText()).toContain('Rendered current.pdf'));
    const current = runtime.mounts[1]!;
    expect(previous.destroy).toHaveBeenCalledOnce();

    previous.load();
    previous.fail(new Error('The previous file did not load'));
    await nextTick();

    expect(within(host).getByRole('status', { name: 'Loading…' })).toBeTruthy();
    expect(within(host).queryByRole('alert')).toBeNull();
    expect(previewText()).not.toContain('Rendered old.docx');

    current.load();
    await nextTick();
    expect(within(host).queryByRole('status', { name: 'Loading…' })).toBeNull();
    expect(previewText()).toContain('Rendered current.pdf');

    app?.unmount();
    app = null;
    expect(current.destroy).toHaveBeenCalledOnce();
  });

  it('downloads the complete original with its original name after switching files', async () => {
    const original = new Blob(['the complete contents of the first document']);
    const download = Promise.withResolvers<Blob>();
    const downloadFile = vi.fn(() => download.promise);
    const blobUrl = 'blob:https://example.test/original';
    const createObjectURL = vi.fn(() => blobUrl);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    });
    const saved: Array<{ filename: string; url: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ filename: this.download, url: this.href });
    });
    const props = mount({
      file: documentFile('reports/first.docx'),
      documentBlob: new Blob(['preview']),
      downloadFile,
    });
    const button = within(host).getByRole('button', { name: 'Download' }) as HTMLButtonElement;

    button.click();
    await nextTick();
    expect(downloadFile).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);

    props.file = documentFile('reports/second.docx');
    props.documentBlob = new Blob(['another preview']);
    await vi.waitFor(() => expect(previewText()).toContain('Rendered second.docx'));
    download.resolve(original);

    await vi.waitFor(() => expect(saved).toEqual([{ filename: 'first.docx', url: blobUrl }]));
    expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(original);
    await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith(blobUrl));
    expect(button.disabled).toBe(false);
  });

  it('reports a failed download and makes the action available again', async () => {
    const download = Promise.withResolvers<Blob>();
    mount({
      file: documentFile('report.docx'),
      documentBlob: new Blob(['preview']),
      downloadFile: () => download.promise,
    });
    const button = within(host).getByRole('button', { name: 'Download' }) as HTMLButtonElement;

    button.click();
    download.reject(new Error('The file is unavailable'));
    await vi.waitFor(() => expect(runtime.pushWarning).toHaveBeenCalledWith({
      severity: 'error',
      title: 'Unable to download this file',
    }));
    expect(button.disabled).toBe(false);
    expect(previewText()).toContain('report.docx');
  });

  it('keeps viewer controls outside the file selection and quote boundary', async () => {
    mount({ file: documentFile('slides.pptx'), documentBlob: new Blob(['slides']) });
    await vi.waitFor(() => expect(previewText()).toContain('Rendered slides.pptx'));

    const body = host.querySelector('.fp-body[data-panel-content]');
    expect(body?.textContent).toBe('Rendered slides.pptx');
    expect(body?.hasAttribute('data-quote-display-lines')).toBe(true);
    expect(body?.textContent).not.toContain('VIEWER_CONTROLS');
  });

  it('opens a complete CSV in the table preview and can switch to the physical source lines', async () => {
    mount({ file: csvFile(), documentBlob: new Blob([csvContent]) });
    const panel = within(host);
    await vi.waitFor(() => expect(previewText()).toContain('Rendered records.csv'));
    expect(panel.getByRole('tab', { name: 'Preview' }).getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-line]')).toBeNull();

    panel.getByRole('tab', { name: 'Source' }).click();
    await nextTick();

    expect(panel.getByRole('tab', { name: 'Source' }).getAttribute('aria-selected')).toBe('true');
    expect(textOf(host.querySelector('[data-line="3"]'))).toContain('second"');
    expect(previewText()).not.toContain('Rendered records.csv');
  });

  it.each(['f_csv_result', 'f_csv_result.bin'])('supports a stored CSV result named %s with the real office plugin', async path => {
    const file = { ...csvFile(), path };
    mount({ file, documentBlob: new Blob([csvContent], { type: file.mime }) });
    await vi.waitFor(() => expect(runtime.mounts).toHaveLength(1));
    const { isPreviewSupported, officePlugin } = await vi.importActual<typeof import('@open-file-viewer/core')>('@open-file-viewer/core');
    const supported = await isPreviewSupported(new TextEncoder().encode(csvContent).buffer, [officePlugin()], {
      fileName: runtime.mounts[0]!.fileName,
      mimeType: file.mime,
    });
    expect(supported).toBe(true);
    expect(within(host).getByText(path)).toBeTruthy();
    within(host).getByRole('tab', { name: 'Source' }).click();
    await nextTick();
    expect(textOf(host.querySelector('[data-line="3"]'))).toContain('second"');
  });

  it.each([
    { total: 'known', size: 12 * 1024 * 1024, notice: 'showing only the first 10.0 MB of 12.0 MB' },
    { total: 'unknown', size: 10 * 1024 * 1024, notice: 'showing a partial preview of up to 10.0 MB' },
  ])('shows truncated CSV source and a download action with a $total total size', async ({ size, notice }) => {
    mount({
      file: { ...csvFile(), truncated: true, size },
      downloadFile: async () => new Blob([csvContent]),
    });
    await nextTick();

    const panel = within(host);
    expect(previewText()).toContain(notice);
    expect(textOf(host.querySelector('[data-line="3"]'))).toContain('second"');
    expect(panel.queryByRole('tab', { name: 'Preview' })).toBeNull();
    expect(panel.getByRole('button', { name: 'Download' })).toBeTruthy();
  });

  it('keeps a CSV source-line link on the original physical line', async () => {
    mount({
      file: csvFile(),
      documentBlob: new Blob([csvContent]),
      line: 3,
    });
    await nextTick();

    expect(host.querySelector('[data-line="3"]')?.textContent).toContain('second"');
    expect(host.querySelector('[data-line="3"]')?.classList.contains('target')).toBe(true);
    expect(host.querySelector('[data-line="3"]')?.closest('[data-quote-display-lines]')).toBeNull();
    expect(runtime.mounts).toHaveLength(0);
  });

  it('shows a refresh failure without replacing the previous preview', async () => {
    const props = mount({ file: documentFile('report.docx'), documentBlob: new Blob(['doc']) });
    await vi.waitFor(() => expect(previewText()).toContain('Rendered report.docx'));
    props.refreshError = 'The remote file is unavailable';
    await nextTick();

    expect(previewText()).toContain('The remote file is unavailable');
    expect(previewText()).toContain('Rendered report.docx');
  });

  it('surfaces a parser failure without requiring a native bridge', async () => {
    mount({ file: documentFile('report.docx'), documentBlob: new Blob(['invalid']) });
    await vi.waitFor(() => expect(runtime.mounts).toHaveLength(1));
    runtime.mounts[0]!.fail(new Error('Invalid document'));
    await nextTick();

    expect(previewText()).toContain('Unable to preview this document');
    expect(previewText()).not.toContain('Open in default app');
  });
});
