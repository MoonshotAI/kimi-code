// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AttachmentEntry } from '../../../src/renderer/editor/features/attachment';

type UploadResult = { fileId: string; name: string; mediaType: string } | null;

const clientState = vi.hoisted(() => ({
  activeSessionId: null as null | { value: string | null },
  activity: null as null | { value: string },
  working: null as null | { value: boolean },
  uploadImage: vi.fn<
    (file: Blob, name?: string, onProgress?: (loaded: number, total: number) => void, signal?: AbortSignal) => Promise<UploadResult>
  >(),
}));

vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const vue = await import('vue');
  clientState.activeSessionId = vue.ref<string | null>('sess-1');
  clientState.activity = vue.ref('idle');
  clientState.working = vue.ref(false);
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: clientState.activeSessionId!,
      activeWorkspaceId: vue.ref('ws-1'),
      visibleWorkspace: vue.ref(null),
      activity: clientState.activity!,
      working: clientState.working!,
      activeSessionEnvironment: vue.ref('local'),
      isStartingFirstPrompt: vue.ref(false),
      inFlight: vue.ref(false),
      queued: vue.ref([]),
      searchFiles: vi.fn(async () => []),
      sessionMentionCandidates: vue.ref([]),
      searchSessionMentions: vi.fn(async () => []),
      uploadImage: clientState.uploadImage,
      status: vue.ref({}),
      thinking: vue.ref('high'),
      planMode: vue.ref(false),
      planArmed: vue.ref(false),
      swarmMode: vue.ref(false),
      towerMode: vue.ref(false),
      goalMode: vue.ref(false),
      goal: vue.ref(null),
      activationBadges: vue.ref([]),
      models: vue.ref([]),
      recentModelIds: vue.ref([]),
      skills: vue.ref([]),
      skillsLoaded: vue.ref(true),
      chatGateVerdict: vue.ref(null),
      experimentalFlags: vue.ref({}),
      promptPrediction: vue.ref(null),
      acceptPromptPrediction: vi.fn(() => null),
      handlePromptPredictionInput: vi.fn(),
      handlePromptPredictionSubmit: vi.fn(),
      notify: vi.fn(),
      toggleGoalMode: vi.fn(),
      togglePlanMode: vi.fn(),
      toggleSwarmMode: vi.fn(),
      toggleTowerMode: vi.fn(),
      setThinking: vi.fn(),
      setPermission: vi.fn(),
      selectModel: vi.fn(),
    }),
  };
});

import { createKimiI18n } from '../../../src/renderer/i18n';
import { composerSchema, createComposerSnapshot, docToText, textToDoc, type ComposerDocumentSnapshot } from '../../../src/renderer/editor/model';
import type { BrowserCapture } from '../../../src/renderer/core/browserReference';
import { buildPromptContent } from '../../../src/renderer/client/lib/browserReferenceSubmission';
import AppToasts from '../../../src/renderer/features/AppToasts.vue';

let app: App | undefined;
let host: HTMLDivElement;
let storage: Map<string, string>;

beforeAll(async () => {
  await import('../../../src/renderer/features/composer/Composer.vue');
  vi.resetModules();
});

beforeEach(() => {
  storage = new Map<string, string>();
  clientState.uploadImage.mockReset();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  });
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 20)],
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => new DOMRect(0, 0, 10, 20),
  });
  HTMLElement.prototype.scrollIntoView = () => {};
  window.scrollBy = () => {};
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  URL.createObjectURL = vi.fn(() => 'blob:preview-mock');
  URL.revokeObjectURL = vi.fn();
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 8 }) }),
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host.remove();
  
  clientState.activity!.value = 'idle';
  clientState.working!.value = false;
  vi.resetModules();
});

async function mountComposer(locale: 'zh' | 'en' = 'zh') {
  const { initClientApi } = await import('../../../src/renderer/client/client');
  const { useAppDialogs } = await import('../../../src/renderer/client/composables');
  initClientApi(createFakeKimiWebApi({
    getFileBlob: async () => new Blob(['png-bytes'], { type: 'image/png' }),
    getFileUrl: (fileId: string) => `/api/v1/files/${fileId}`,
  }));
  const [{ default: Composer }, { composerAttachmentStore }] = await Promise.all([
    import('../../../src/renderer/features/composer/Composer.vue'),
    import('../../../src/renderer/client/lib'),
  ]);
  let composerRef!: InstanceType<typeof Composer>;
  const submits: Array<Record<string, unknown>> = [];
  const steers: Array<Record<string, unknown>> = [];
  const interruptArmed = ref(false);
  app = createApp({
    setup() {
      useAppDialogs();
      return () => h('div', [
        h(Composer, {
          ref: (value) => { composerRef = value as InstanceType<typeof Composer>; },
          interruptArmed: interruptArmed.value,
          onSubmit: (payload: Record<string, unknown>) => submits.push(payload),
          onSteer: (payload: Record<string, unknown>) => steers.push(payload),
        }),
        h(AppToasts),
      ]);
    },
  });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  await nextTick();
  return {
    composer: () => composerRef,
    setDraft: (value: string) => {
      composerRef.loadForEdit(value, createComposerSnapshot(textToDoc(value), [], []));
    },
    addImage: (name = 'shot.png') => {
      composerRef.addFiles([new File(['png-bytes'], name, { type: 'image/png' })]);
    },
    input: () => host.querySelector('.ProseMirror')!,
    submits,
    steers,
    store: composerAttachmentStore,
    toastTexts: () => Array.from(host.querySelectorAll('.ui-toast, .ui-toast-bar')).map((el) => el.textContent ?? ''),
  };
}

function pressKey(el: Element, init: KeyboardEventInit): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Composer attachment submit guard', () => {
  it('keeps the draft and shows an uploading toast when Enter is pressed before the image upload finishes', async () => {
    const pending = deferred<UploadResult>();
    clientState.uploadImage.mockReturnValue(pending.promise);
    const view = await mountComposer('zh');
    view.setDraft('解释这张图');
    view.addImage('diagram.png');
    await nextTick();

    expect(host.querySelector('.media-thumb.uploading')).not.toBeNull();
    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(0);
    expect(view.input().textContent).toBe('解释这张图');
    expect(view.toastTexts().join(' ')).toContain('附件正在上传，请稍候');

    const sendButton = host.querySelector<HTMLButtonElement>('button.send')!;
    expect(sendButton.disabled).toBe(false);
    sendButton.click();
    await nextTick();
    expect(view.submits).toHaveLength(0);
    expect(view.input().textContent).toBe('解释这张图');

    pending.resolve({ fileId: 'f_diagram', name: 'diagram.png', mediaType: 'image/png' });
    await vi.waitFor(() => expect(host.querySelector('.media-thumb.uploading')).toBeNull());

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(1);
    expect(view.submits[0]).toMatchObject({
      text: '解释这张图',
      attachments: [{ fileId: 'f_diagram', kind: 'image', name: 'diagram.png' }],
    });
  });

  it('blocks steer and Cmd+Enter queue with feedback while an image is still uploading in a running session', async () => {
    const pending = deferred<UploadResult>();
    clientState.uploadImage.mockReturnValue(pending.promise);
    const view = await mountComposer('zh');
    clientState.activity!.value = 'running';
    clientState.working!.value = true;
    await nextTick();
    view.setDraft('排队看这张图');
    view.addImage('queued-shot.png');
    await nextTick();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();
    expect(view.steers).toHaveLength(0);
    expect(view.submits).toHaveLength(0);
    expect(view.toastTexts().join(' ')).toContain('附件正在上传，请稍候');

    pressKey(view.input(), { key: 'Enter', metaKey: true });
    await nextTick();
    expect(view.steers).toHaveLength(0);
    expect(view.submits).toHaveLength(0);
    expect(view.input().textContent).toBe('排队看这张图');
    await vi.waitFor(() => expect(view.toastTexts()).toHaveLength(1));

    pending.resolve({ fileId: 'f_queued', name: 'queued-shot.png', mediaType: 'image/png' });
    await vi.waitFor(() => expect(host.querySelector('.media-thumb.uploading')).toBeNull());

    pressKey(view.input(), { key: 'Enter', metaKey: true });
    await nextTick();
    expect(view.submits).toHaveLength(1);
    expect(view.submits[0]).toMatchObject({
      text: '排队看这张图',
      forceQueue: true,
      attachments: [{ fileId: 'f_queued', kind: 'image' }],
    });
  });

  it('marks an upload that settles without a fileId as failed and blocks Enter instead of sending text only', async () => {
    clientState.uploadImage.mockResolvedValue({ fileId: '', name: 'blank.png', mediaType: 'image/png' });
    const view = await mountComposer('zh');
    view.setDraft('这张图里写了什么');
    view.addImage('blank.png');
    await vi.waitFor(() => expect(host.querySelector('.media-thumb.is-error')).not.toBeNull());
    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(0);
    expect(view.input().textContent).toBe('这张图里写了什么');
    expect(view.toastTexts().join(' ')).toContain('上传失败');
  });

  it('blocks Enter for a restored attachment entry missing fileId instead of silently stripping the image', async () => {
    clientState.uploadImage.mockResolvedValue({ fileId: 'f_ok', name: 'unused.png', mediaType: 'image/png' });
    const view = await mountComposer('zh');
    const broken: AttachmentEntry = {
      attId: 'img00001',
      key: 'blob:img00001',
      kind: 'image',
      name: 'restored.png',
      mediaOrdinal: 1,
      refCount: 0,
      uploading: false,
    };
    view.composer().loadForEdit(
      '分析这张图',
      createComposerSnapshot(textToDoc('分析这张图'), [broken], ['img00001']),
    );
    await nextTick();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(0);
    expect(view.input().textContent).toBe('分析这张图');
    expect(view.toastTexts().join(' ')).toContain('图片 1');
    expect(view.toastTexts().join(' ')).toContain('上传失败');
  });

  it('blocks Enter for an active inventory attachment whose store entry disappeared', async () => {
    const view = await mountComposer('en');
    const broken: AttachmentEntry = {
      attId: 'img00002',
      key: 'blob:img00002',
      kind: 'image',
      name: 'gone.png',
      mediaOrdinal: 1,
      refCount: 0,
      uploading: false,
      fileId: 'f_gone',
    };
    view.composer().loadForEdit(
      'Describe this image',
      createComposerSnapshot(textToDoc('Describe this image'), [broken], ['img00002']),
    );
    await nextTick();
    expect(view.store.entries('sess-1').map((entry) => entry.attId)).toEqual(['img00002']);
    view.store.remove('sess-1', 'img00002');
    expect(view.store.entries('sess-1')).toEqual([]);
    await nextTick();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(0);
    expect(view.toastTexts().join(' ')).toContain('no longer available');
  });

  it('blocks Enter for a document attachment pill absent from both inventory and store', async () => {
    const view = await mountComposer('en');
    const draft = 'see [a.pdf](kimi-code-composer://attachments/1)';
    view.composer().loadForEdit(
      draft,
      createComposerSnapshot(textToDoc(draft, { reviveMentions: true }), [], []),
    );
    await nextTick();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(0);
    expect(host.querySelector('.attachment-pill')).not.toBeNull();
    expect(view.toastTexts().join(' ')).toContain('no longer available');
  });

  it('renders a removable placeholder for an inventory attachment whose store entry disappeared', async () => {
    const view = await mountComposer('zh');
    const broken: AttachmentEntry = {
      attId: 'img00002',
      key: 'blob:img00002',
      kind: 'image',
      name: 'gone.png',
      mediaOrdinal: 1,
      refCount: 0,
      uploading: false,
      fileId: 'f_gone',
    };
    view.composer().loadForEdit(
      '描述这张图',
      createComposerSnapshot(textToDoc('描述这张图'), [broken], ['img00002']),
    );
    await nextTick();
    view.store.remove('sess-1', 'img00002');
    await nextTick();

    const placeholder = host.querySelector<HTMLElement>('.media-thumb.is-error[data-media-att-id="img00002"]');
    expect(placeholder).not.toBeNull();
    const removeButton = placeholder!.querySelector<HTMLButtonElement>('.media-thumb-rm');
    expect(removeButton).not.toBeNull();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();
    expect(view.submits).toHaveLength(0);

    removeButton!.click();
    await nextTick();

    expect(host.querySelector('[data-media-att-id="img00002"]')).toBeNull();
    expect(view.input().textContent).toBe('描述这张图');

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();
    expect(view.submits).toHaveLength(1);
    expect(view.submits[0]).toMatchObject({ text: '描述这张图', attachments: [] });
  });

  function loadBrowserReferenceDraft(
    view: Awaited<ReturnType<typeof mountComposer>>,
    kind: 'element' | 'region',
    opts?: { inlinePill?: boolean },
  ): void {
    const bounds = { x: 10, y: 10, width: 100, height: 30 };
    const capture: BrowserCapture = {
      version: 1,
      id: 'cap-1',
      ordinal: 1,
      label: 'Save button',
      capturedAt: '2026-09-07T00:00:00.000Z',
      page: { url: 'https://example.test/settings', title: 'Settings' },
      target: kind === 'region' ? { kind: 'region', bounds } : { kind: 'element', tagName: 'button', bounds },
      viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 2 },
      screenshot: { attachmentId: 'shotbr01', crop: bounds, pixelWidth: 200, pixelHeight: 60 },
    };
    const entry: AttachmentEntry = {
      attId: 'shotbr01',
      key: 'blob:shotbr01',
      kind: 'image',
      name: 'browser-shot.png',
      purpose: 'browser-screenshot',
      refCount: 0,
      uploading: false,
      fileId: 'f_shotbr01',
      previewUrl: 'blob:preview-mock',
    };
    const doc = composerSchema.nodes.doc.create(null, composerSchema.nodes.paragraph.create(null, [
      composerSchema.text('Fix '),
      composerSchema.nodes.browser_reference.create({ refId: 'ref-1', label: capture.label }),
      composerSchema.text(' please'),
      ...(opts?.inlinePill === true
        ? [composerSchema.text(' '), composerSchema.nodes.attachment.create({ attId: 'shotbr01', kind: 'image', name: 'shot.png' })]
        : []),
    ]));
    const snapshot = createComposerSnapshot(doc, [entry], ['shotbr01'], {
      references: [{ id: 'ref-1', captureId: capture.id, includeScreenshot: true }],
      captures: [capture],
    });
    view.composer().loadForEdit(docToText(doc), snapshot);
  }

  it.each([
    { kind: 'element' as const, keepRef: true },
    { kind: 'region' as const, keepRef: false },
  ])('recovers a missing $kind browser screenshot without stranding the reference', async ({ kind, keepRef }) => {
    const view = await mountComposer('en');
    loadBrowserReferenceDraft(view, kind);
    await nextTick();
    view.store.remove('sess-1', 'shotbr01');
    await nextTick();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();
    expect(view.submits).toHaveLength(0);

    const placeholder = host.querySelector<HTMLElement>('.media-thumb.is-error[data-media-att-id="shotbr01"]');
    expect(placeholder).not.toBeNull();
    placeholder!.querySelector<HTMLButtonElement>('.media-thumb-rm')!.click();
    await nextTick();

    expect(host.querySelector('[data-media-att-id="shotbr01"]')).toBeNull();
    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(1);
    const submitted = view.submits[0] as { text: string; attachments: never[]; snapshot: ComposerDocumentSnapshot };
    expect(submitted.snapshot.browserReferences ?? []).toEqual(
      keepRef ? [{ id: 'ref-1', captureId: 'cap-1', includeScreenshot: false }] : [],
    );
    expect(submitted.text.includes('browser-references/ref-1')).toBe(keepRef);
    expect(() => buildPromptContent(submitted)).not.toThrow();
  });

  it('removes a missing browser screenshot even when an inline pill also references it', async () => {
    const view = await mountComposer('en');
    loadBrowserReferenceDraft(view, 'element', { inlinePill: true });
    await nextTick();
    view.store.remove('sess-1', 'shotbr01');
    await nextTick();

    const placeholder = host.querySelector<HTMLElement>('.media-thumb.is-error[data-media-att-id="shotbr01"]');
    expect(placeholder).not.toBeNull();
    placeholder!.querySelector<HTMLButtonElement>('.media-thumb-rm')!.click();
    await nextTick();

    expect(host.querySelector('[data-media-att-id="shotbr01"]')).toBeNull();
    expect(host.querySelector('.attachment-pill')).toBeNull();

    pressKey(view.input(), { key: 'Enter' });
    await nextTick();

    expect(view.submits).toHaveLength(1);
    const submitted = view.submits[0] as { text: string; attachments: never[]; snapshot: ComposerDocumentSnapshot };
    expect(submitted.snapshot.browserReferences?.[0]?.includeScreenshot).toBe(false);
    expect(() => buildPromptContent(submitted)).not.toThrow();
  });
});
