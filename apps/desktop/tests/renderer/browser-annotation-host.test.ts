import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import type { ComposerEditorApi } from '../../src/renderer/editor/runtime';
import type { BrowserReferenceComposerTarget } from '../../src/renderer/features';
import type { BrowserCapture } from '../../src/renderer/core/browserReference';
import { createKimiI18n } from '../../src/renderer/i18n';

const dialogs = vi.hoisted(() => ({
  useRealAdapter: false,
  handlers: null as null | { id: string; onConfirm(value?: string, checked?: boolean): void; onAuxiliary(value?: string, checked?: boolean): void; onCancel(): void },
  show: vi.fn(), dispose: vi.fn(), release: vi.fn(),
}));

const hostPlatform = vi.hoisted(() => ({ macos: false }));
vi.mock('../../src/renderer/core/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/core/lib')>()),
  get isMacosDesktop() { return hostPlatform.macos; },
}));
vi.mock('../../src/renderer/ui', () => ({ registerExternalMenuSurface: () => dialogs.release }));
vi.mock('../../src/renderer/lib/browserOverlayDialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/lib/browserOverlayDialog')>();
  return {
    registerBrowserOverlayDialog: (handlers: NonNullable<typeof dialogs.handlers>) => {
      if (dialogs.useRealAdapter) return actual.registerBrowserOverlayDialog(handlers);
      dialogs.handlers = handlers;
      return { available: true, show: dialogs.show, dispose: dialogs.dispose };
    },
  };
});

import { createBrowserAnnotationHost } from '../../src/renderer/lib/browserAnnotationHost';

const capture: BrowserCapture = {
  version: 1, id: 'capture-example', label: 'Save button', ordinal: 1, capturedAt: '2026-09-07T00:00:00.000Z',
  page: { title: 'Example', url: 'https://example.test' },
  target: { kind: 'element', tagName: 'button', bounds: { x: 10, y: 10, width: 100, height: 30 } },
  viewport: { width: 800, height: 600, scrollX: 0, scrollY: 0, zoomFactor: 1, devicePixelRatio: 1 },
};
const reference = { id: 'ref-example', captureId: capture.id, comment: 'Original comment' };

beforeEach(() => {
  vi.clearAllMocks();
  dialogs.useRealAdapter = false;
  dialogs.handlers = null;
  vi.stubGlobal('document', { activeElement: null, documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  vi.stubGlobal('window', { localStorage: { length: 0 }, matchMedia: () => ({ matches: false }), requestAnimationFrame: (cb: () => void) => { cb(); return 1; }, kimiDesktop: { browserCollectAnnotationAssets: vi.fn(async () => {}), browserPickAnnotation: vi.fn(), browserCancelAnnotationPick: vi.fn(), browserReadAnnotationAsset: vi.fn(), browserCompleteAnnotationCapture: vi.fn(async () => {}), browserShowAnnotation: vi.fn(), browserHideAnnotation: vi.fn() } });
});

function host(notify = vi.fn()) {
  return createBrowserAnnotationHost({ context: () => 'session-a', revealBrowser: () => false, t: (key) => key, notify })!;
}

describe('browser annotation pill editing and locating', () => {
  it('opens pill edits anchored to the pill and saves comments without requiring a live browser page', async () => {
    const bridge = picker();
    const editorHost = host();
    const anchor = { x: 80, y: 660, width: 140, height: 24 };
    const withScreenshot = { ...capture, screenshot: { attachmentId: 'shot', crop: { x: 0, y: 0, width: 800, height: 600 }, pixelWidth: 800, pixelHeight: 600 } };
    const reactiveCapture = ref<BrowserCapture[]>([withScreenshot]).value[0]!;
    const editing = editorHost.edit(reference, reactiveCapture, undefined, false, undefined, anchor);
    const shown = dialogs.show.mock.lastCall?.[0];
    expect(() => structuredClone(shown)).not.toThrow();
    expect(structuredClone(shown)).toEqual(shown);
    expect(shown).toEqual(expect.objectContaining({
      title: withScreenshot.label,
      annotation: expect.objectContaining({ capture: withScreenshot }),
      placementSource: 'anchor',
      anchor,
      input: expect.objectContaining({ value: 'Original comment' }),
      checkbox: expect.objectContaining({ checked: true }),
    }));
    (dialogs.handlers as unknown as { onConfirm(value?: string, checked?: boolean): void }).onConfirm('Updated comment', false);
    await expect(editing).resolves.toEqual({ comment: 'Updated comment', locate: false, includeScreenshot: false });
    expect(bridge.browserShowAnnotation).not.toHaveBeenCalled();
    editorHost.dispose();
  });

  it('opens newly picked annotations anchored to the page element', async () => {
    const bridge = picker();
    const anchor = { x: 700, y: 200, width: 100, height: 30 };
    bridge.browserPickAnnotation.mockResolvedValue({ capture, anchor });
    const editorHost = host();
    editorHost.registerTarget(target('origin').value);
    const picking = editorHost.beginPick('page');
    await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
    expect(dialogs.show).toHaveBeenCalledWith(expect.objectContaining({ placementSource: 'page', anchor }));
    dialogs.handlers!.onConfirm('New comment');
    await picking;
    editorHost.dispose();
  });

  it('reveals the tab and retries locating when the page is initially hidden', async () => {
    const bridge = picker();
    const revealBrowser = vi.fn((id: string) => id === 'page');
    bridge.browserShowAnnotation
      .mockResolvedValueOnce({ located: false, browserId: 'page' })
      .mockResolvedValueOnce({ located: true, browserId: 'page' });
    const editorHost = createBrowserAnnotationHost({ context: () => 'session-a', revealBrowser, t: (key) => key, notify: vi.fn() })!;
    await expect(editorHost.locate(capture)).resolves.toBe(true);
    expect(revealBrowser).toHaveBeenCalledExactlyOnceWith('page');
    expect(bridge.browserShowAnnotation).toHaveBeenCalledTimes(2);
    editorHost.dispose();
  });

  it('degrades to false when the tab is closed or locating fails', async () => {
    const bridge = picker();
    const revealBrowser = vi.fn(() => false);
    const editorHost = createBrowserAnnotationHost({ context: () => 'session-a', revealBrowser, t: (key) => key, notify: vi.fn() })!;
    bridge.browserShowAnnotation.mockResolvedValueOnce({ located: false });
    await expect(editorHost.locate(capture)).resolves.toBe(false);
    expect(revealBrowser).not.toHaveBeenCalled();
    bridge.browserShowAnnotation.mockRejectedValueOnce(new Error('tab destroyed'));
    await expect(editorHost.locate(capture)).resolves.toBe(false);
    editorHost.dispose();
  });
});

describe('browser annotation screenshot recovery controls', () => {
  it('shows the screenshot failure and retries without discarding the edited comment', async () => {
    const editorHost = host();
    const result = editorHost.edit(reference, capture, undefined, false, 'failed');
    expect(dialogs.show).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('browserReference.screenshotFailed'), auxiliary: { label: 'browserReference.retryScreenshot' } }));
    dialogs.handlers!.onAuxiliary('Changed comment');
    await expect(result).resolves.toEqual({ comment: 'Changed comment', locate: false, retryScreenshot: true });
    expect(reference.comment).toBe('Original comment');
    expect(dialogs.release).toHaveBeenCalledOnce();
    editorHost.dispose();
  });

  it('keeps uploading status informative and read-only references free of upload actions', async () => {
    const editorHost = host();
    const uploading = editorHost.edit(reference, capture, undefined, false, 'uploading');
    expect(dialogs.show.mock.lastCall?.[0]).toMatchObject({ message: expect.stringContaining('browserReference.screenshotUploading'), auxiliary: { label: 'browserReference.saveAndLocate' } });
    dialogs.handlers!.onConfirm('Saved');
    await expect(uploading).resolves.toEqual({ comment: 'Saved', locate: false });
    const readOnly = editorHost.edit(reference, capture, undefined, true, 'failed');
    expect(dialogs.show.mock.lastCall?.[0]).toMatchObject({ input: { readOnly: true }, auxiliary: { label: 'browserReference.locate' } });
    expect(dialogs.show.mock.lastCall?.[0].message ?? '').not.toContain('browserReference.screenshotFailed');
    dialogs.handlers!.onAuxiliary();
    await expect(readOnly).resolves.toEqual({ comment: 'Original comment', locate: true, retryScreenshot: false });
    editorHost.dispose();
  });

  it('ignores a late retry action after the originating scope cancels the dialog', async () => {
    const editorHost = host();
    const result = editorHost.edit(reference, capture, undefined, false, 'failed');
    editorHost.cancelAll();
    dialogs.handlers!.onAuxiliary('Late comment');
    await expect(result).resolves.toBeNull();
    expect(dialogs.dispose).toHaveBeenCalledOnce();
    expect(dialogs.release).toHaveBeenCalledOnce();
    editorHost.dispose();
  });

  it('requests overlay dismissal on outside mousedown and only cancels once the overlay closes', async () => {
    dialogs.useRealAdapter = true;
    let outsidePointer: (() => void) | undefined;
    let closedListener: ((payload: { dialogId: string; reason: 'dismiss' }) => void) | undefined;
    const openDialog = vi.fn();
    const closeDialog = vi.fn();
    const dismissDialog = vi.fn();
    vi.stubGlobal('document', {
      activeElement: null,
      documentElement: {},
      addEventListener: vi.fn((type: string, cb: () => void) => {
        if (type === 'mousedown') outsidePointer = cb;
      }),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('window', {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      localStorage: { length: 0 },
      matchMedia: () => ({ matches: false }),
      kimiDesktop: {
        browserCollectAnnotationAssets: vi.fn(async () => {}),
        browserPickAnnotation: vi.fn(),
        browserCancelAnnotationPick: vi.fn(),
        browserReadAnnotationAsset: vi.fn(),
        browserCompleteAnnotationCapture: vi.fn(async () => {}),
        browserShowAnnotation: vi.fn(),
        browserHideAnnotation: vi.fn(),
        browserOverlayOpenDialog: openDialog,
        browserOverlayCloseDialog: closeDialog,
        browserOverlayDismissDialog: dismissDialog,
        onBrowserOverlayDialogAction: () => () => {},
        onBrowserOverlayDialogClosed: (cb: typeof closedListener) => {
          closedListener = cb;
          return () => {};
        },
      },
    });
    const editorHost = host();
    let settled: unknown = 'pending';
    const result = editorHost.edit(reference, capture, undefined, false);
    void result.then((value) => { settled = value; });
    const dialogId = openDialog.mock.lastCall?.[0].dialogId as string;

    outsidePointer?.();
    await Promise.resolve();
    expect(dismissDialog).toHaveBeenCalledExactlyOnceWith(dialogId);
    expect(settled).toBe('pending');
    expect(closeDialog).not.toHaveBeenCalled();
    expect(dialogs.release).not.toHaveBeenCalled();

    closedListener?.({ dialogId, reason: 'dismiss' });
    await expect(result).resolves.toBeNull();
    expect(dialogs.release).toHaveBeenCalledOnce();
    editorHost.dispose();
  });
});

class EditorElement extends EventTarget {
  isConnected = true;
  visible = true;
  disabled = false;
  contains(value: unknown) { return value === this; }
  getClientRects() { return this.visible ? [{}] : []; }
  getAttribute(name: string) { return name === 'aria-disabled' && this.disabled ? 'true' : null; }
}

function target(name: string) {
  const dom = new EditorElement();
  const api = { dom, saveSelectionBookmark: vi.fn(() => name), discardSelectionBookmark: vi.fn(), getBrowserReferenceData: () => ({ captures: [], references: [] }) } as unknown as ComposerEditorApi;
  const accept = vi.fn<BrowserReferenceComposerTarget['accept']>(async () => true);
  return { dom, api, accept, value: { editor: () => api, accept } };
}

function picker() {
  const bridge = (window as unknown as { kimiDesktop: { browserPickAnnotation: ReturnType<typeof vi.fn>; browserCompleteAnnotationCapture: ReturnType<typeof vi.fn>; browserShowAnnotation: ReturnType<typeof vi.fn>; browserHideAnnotation: ReturnType<typeof vi.fn> } }).kimiDesktop;
  bridge.browserPickAnnotation.mockResolvedValue({ capture });
  bridge.browserShowAnnotation.mockResolvedValue({ located: true });
  return bridge;
}

describe('browser capture origin', () => {
  it('uses the last focused visible composer rather than the last registered one', async () => {
    const bridge = picker();
    const editorHost = host();
    const main = target('main');
    const side = target('side');
    editorHost.registerTarget(main.value);
    editorHost.registerTarget(side.value);
    main.dom.dispatchEvent(new Event('focusin'));
    const picking = editorHost.beginPick('page');
    await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
    expect(bridge.browserShowAnnotation).toHaveBeenCalledWith(capture.id, capture.ordinal, false);
    expect(dialogs.show.mock.calls[0]?.[0]).not.toHaveProperty('preview');
    dialogs.handlers!.onConfirm('Comment');
    await picking;
    expect(main.accept).toHaveBeenCalledOnce();
    expect(side.accept).not.toHaveBeenCalled();
    editorHost.dispose();
  });

  it.each(['hidden', 'disabled'])('does not select a previously focused %s composer', async (mode) => {
    picker();
    const editorHost = host();
    const first = target('first');
    const second = target('second');
    editorHost.registerTarget(first.value);
    editorHost.registerTarget(second.value);
    first.dom.dispatchEvent(new Event('focusin'));
    if (mode === 'hidden') first.dom.visible = false;
    else first.dom.disabled = true;
    const picking = editorHost.beginPick('page');
    await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
    dialogs.handlers!.onConfirm();
    await picking;
    expect(second.accept).toHaveBeenCalledOnce();
    expect(first.accept).not.toHaveBeenCalled();
    editorHost.dispose();
  });

  it('cancels the pending acceptance when the originating editor is removed', async () => {
    const bridge = picker();
    const notify = vi.fn();
    const editorHost = host(notify);
    const origin = target('origin');
    let fail!: (error: Error) => void;
    origin.accept.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const unregister = editorHost.registerTarget(origin.value);
    const picking = editorHost.beginPick('page');
    await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
    dialogs.handlers!.onConfirm();
    await vi.waitFor(() => expect(origin.accept).toHaveBeenCalledOnce());
    const signal = origin.accept.mock.calls[0]![3];
    unregister();
    expect(signal.aborted).toBe(true);
    fail(new Error('Late asset read error'));
    await picking;
    expect(bridge.browserShowAnnotation).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    expect(bridge.browserHideAnnotation).toHaveBeenCalledWith(capture.id);
    expect(bridge.browserCompleteAnnotationCapture).toHaveBeenCalledWith(capture.id, 'cancel');
    editorHost.dispose();
  });

  it('does not reopen the comment dialog after cancelling an awaited context-menu highlight', async () => {
    const bridge = picker();
    let finish!: (result: { located: boolean }) => void;
    bridge.browserShowAnnotation.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const editorHost = host();
    editorHost.registerTarget(target('origin').value);
    const picking = editorHost.beginPick('page', 'context-target');
    await vi.waitFor(() => expect(bridge.browserShowAnnotation).toHaveBeenCalledOnce());
    editorHost.cancelAll();
    finish({ located: true });
    await picking;
    expect(dialogs.show).not.toHaveBeenCalled();
    editorHost.dispose();
  });

  it.each([
    { macos: true, locale: 'zh' as const, modifierKey: 'Meta', symbol: '⌘' },
    { macos: false, locale: 'zh' as const, modifierKey: 'Alt', symbol: 'Alt' },
    { macos: true, locale: 'en' as const, modifierKey: 'Meta', symbol: '⌘' },
    { macos: false, locale: 'en' as const, modifierKey: 'Alt', symbol: 'Alt' },
  ])('passes the $locale picker hint with $modifierKey on macos=$macos', async ({ macos, locale, modifierKey, symbol }) => {
    hostPlatform.macos = macos;
    const bridge = picker();
    const i18n = createKimiI18n({ locale });
    const t = (key: string, values?: Record<string, string | number>) => i18n.global.t(key, values ?? {});
    const editorHost = createBrowserAnnotationHost({ context: () => 'session-a', revealBrowser: () => false, t, notify: vi.fn() })!;
    editorHost.registerTarget(target('origin').value);
    const picking = editorHost.beginPick('page');
    await vi.waitFor(() => expect(bridge.browserPickAnnotation).toHaveBeenCalledOnce());
    const options = bridge.browserPickAnnotation.mock.calls[0]![1];
    expect(options.modifierKey).toBe(modifierKey);
    expect(options.hintLabel).toContain(`${symbol}+`);
    expect(options.hintLabel).toContain('Esc');
    expect(options.hintLabel).not.toContain('{modifier}');
    editorHost.cancelAll();
    await picking;
    editorHost.dispose();
    hostPlatform.macos = false;
  });
});

it('locates and hides remapped captures through their original native binding', async () => {
  const bridge = picker();
  const editorHost = host();
  const copy = { ...capture, id: 'local-copy', bindingId: 'original-capture' };
  await expect(editorHost.locate(copy)).resolves.toBe(true);
  expect(bridge.browserShowAnnotation).toHaveBeenCalledWith('original-capture', capture.ordinal, true);
  const editor = target('copy').api;
  editorHost.syncMarkers(editor, [copy]);
  editorHost.syncMarkers(editor, []);
  expect(bridge.browserHideAnnotation).toHaveBeenCalledWith('original-capture');
  editorHost.dispose();
});

it('retains an accepted capture and releases a cancelled capture', async () => {
  const bridge = picker();
  const editorHost = host();
  editorHost.registerTarget(target('origin').value);
  const accepted = editorHost.beginPick('page');
  await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
  dialogs.handlers!.onConfirm('Keep');
  await accepted;
  expect(bridge.browserCompleteAnnotationCapture).toHaveBeenLastCalledWith(capture.id, 'commit');
  dialogs.handlers = null;
  const cancelled = editorHost.beginPick('page');
  await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
  dialogs.handlers!.onCancel();
  await cancelled;
  expect(bridge.browserCompleteAnnotationCapture).toHaveBeenLastCalledWith(capture.id, 'cancel');
  editorHost.dispose();
});

it('does not insert a reference before its screenshot promotion succeeds', async () => {
  const bridge = picker();
  let promote!: () => void;
  bridge.browserCompleteAnnotationCapture.mockImplementation((_id: string, action: string) => action === 'prepare' ? new Promise<void>((done) => { promote = done; }) : Promise.resolve());
  const editorHost = host();
  const editor = target('origin');
  editorHost.registerTarget(editor.value);
  const picking = editorHost.beginPick('page');
  await vi.waitFor(() => expect(dialogs.handlers).not.toBeNull());
  dialogs.handlers!.onConfirm('Keep');
  await vi.waitFor(() => expect(bridge.browserCompleteAnnotationCapture).toHaveBeenCalledWith(capture.id, 'prepare'));
  expect(editor.accept).not.toHaveBeenCalled();
  editorHost.cancelAll();
  promote();
  await picking;
  expect(editor.accept).not.toHaveBeenCalled();
  editorHost.dispose();
});

it('restores markers on undo and hides only after all composers release a binding', () => {
  const bridge = picker();
  const editorHost = host();
  const first = target('first');
  const second = target('second');
  editorHost.registerTarget(first.value);
  const releaseSecond = editorHost.registerTarget(second.value);
  const copy = { ...capture, id: 'copy', bindingId: capture.id };
  editorHost.syncMarkers(first.api, [capture]);
  expect(bridge.browserShowAnnotation).toHaveBeenCalledWith(capture.id, capture.ordinal, false);
  editorHost.syncMarkers(second.api, [copy]);
  editorHost.syncMarkers(first.api, []);
  expect(bridge.browserHideAnnotation).not.toHaveBeenCalled();
  releaseSecond();
  expect(bridge.browserHideAnnotation).toHaveBeenCalledOnce();
  bridge.browserShowAnnotation.mockClear();
  editorHost.syncMarkers(first.api, [capture]);
  expect(bridge.browserShowAnnotation).toHaveBeenCalledWith(capture.id, capture.ordinal, false);
  editorHost.dispose();
});
