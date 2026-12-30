// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { UrlMetadataResult } from '../../../src/renderer/core/api';
import AddFileDialog from '../../../src/renderer/features/projects/AddFileDialog.vue';
import type { AddRequest } from '../../../src/renderer/features/projects/useFileAdding';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
  resetClientApi();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountLinkDialog(options: {
  request?: AddRequest;
  getUrlMetadata?: (url: string, opts?: { signal?: AbortSignal }) => Promise<UrlMetadataResult>;
} = {}) {
  const getUrlMetadata = vi.fn(options.getUrlMetadata ?? (async (url: string) => ({ url, title: null, siteName: null })));
  initClientApi(createFakeKimiWebApi({ getUrlMetadata }));
  const request = ref<AddRequest | undefined>(options.request ?? { form: 'link' });
  const answers = vi.fn();
  const closes = vi.fn();
  app = createApp({
    render: () =>
      h(AddFileDialog, {
        request: request.value,
        onAnswer: answers,
        onClose: closes,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return { request, getUrlMetadata, answers, closes };
}

function inputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.ui-dialog input.ui-input__control')];
}

function addressInput(): HTMLInputElement {
  return inputs()[0]!;
}

function nameInput(): HTMLInputElement {
  return inputs()[1]!;
}

function spinner(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="link-title-loading"]');
}

function labels(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.ui-dialog .ui-form-field__label')];
}

function addButton(): HTMLButtonElement {
  return [...document.querySelectorAll<HTMLButtonElement>('.ui-dialog__foot button')].find(
    (b) => b.textContent?.trim() === 'Add',
  )!;
}

async function setInput(el: HTMLInputElement, value: string, init: InputEventInit = {}): Promise<void> {
  el.value = value;
  el.dispatchEvent(new InputEvent('input', { bubbles: true, ...init }));
  await nextTick();
}

async function pasteInput(el: HTMLInputElement, value: string): Promise<void> {
  el.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
  await setInput(el, value, { inputType: 'insertFromPaste' });
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  await nextTick();
}

describe('AddFileDialog link form', () => {
  it('does not reserve empty error space under fields and still shows link validation errors', async () => {
    mountLinkDialog();
    await nextTick();

    expect(document.querySelectorAll('.ui-dialog .ui-form-field__message')).toHaveLength(0);
    expect(document.querySelectorAll('.ui-dialog .ui-form-field__label')).toHaveLength(2);

    await setInput(addressInput(), 'ftp://example.com');
    expect(document.querySelector('.ui-form-field__error')?.textContent).toContain('A link starts with');
    expect(addButton().disabled).toBe(true);

    await pasteInput(addressInput(), 'https://example.com');
    expect(document.querySelector('.ui-form-field__error')).toBeNull();
    expect(document.querySelectorAll('.ui-dialog .ui-form-field__message')).toHaveLength(0);
    expect(addButton().disabled).toBe(false);
  });

  it('shows a small spinner next to the Name label on URL paste and fills the fetched title into an editable input', async () => {
    const pending = deferred<UrlMetadataResult>();
    const { getUrlMetadata } = mountLinkDialog({
      getUrlMetadata: () => pending.promise,
    });
    await nextTick();

    await pasteInput(addressInput(), 'https://example.com/docs');

    expect(spinner()).not.toBeNull();
    expect(labels()[1]?.contains(spinner())).toBe(true);
    expect(labels()[1]?.textContent).toContain('Name');

    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(1));
    expect(getUrlMetadata.mock.calls[0]?.[0]).toBe('https://example.com/docs');
    expect(getUrlMetadata.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);

    pending.resolve({ url: 'https://example.com/docs', title: '  Docs   Title  ', siteName: null });
    await vi.waitFor(() => expect(nameInput().value).toBe('Docs Title'));
    expect(spinner()).toBeNull();

    await setInput(nameInput(), 'Docs Title (mine)');
    expect(nameInput().value).toBe('Docs Title (mine)');
  });

  it('cancels loading immediately on IME or manual input and ignores late results', async () => {
    const pending = deferred<UrlMetadataResult>();
    const { getUrlMetadata } = mountLinkDialog({ getUrlMetadata: () => pending.promise });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/ime');
    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(1));
    const signal = getUrlMetadata.mock.calls[0]?.[1]?.signal as AbortSignal;

    nameInput().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await setInput(nameInput(), '中文输入', { isComposing: true, inputType: 'insertCompositionText' });

    expect(spinner()).toBeNull();
    expect(signal.aborted).toBe(true);

    pending.resolve({ url: 'https://example.com/ime', title: 'Late title', siteName: null });
    await flushMicrotasks();
    expect(nameInput().value).toBe('中文输入');
  });

  it('treats manual clearing and manual paste into name as priority over auto-fill', async () => {
    const first = deferred<UrlMetadataResult>();
    const firstRun = mountLinkDialog({ getUrlMetadata: () => first.promise });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/clear');
    await vi.waitFor(() => expect(firstRun.getUrlMetadata).toHaveBeenCalledTimes(1));

    await setInput(nameInput(), '');
    expect(spinner()).toBeNull();
    first.resolve({ url: 'https://example.com/clear', title: 'Should not return', siteName: null });
    await flushMicrotasks();
    expect(nameInput().value).toBe('');
    app?.unmount();
    app = null;

    const second = deferred<UrlMetadataResult>();
    const secondRun = mountLinkDialog({ getUrlMetadata: () => second.promise });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/paste-name');
    await vi.waitFor(() => expect(secondRun.getUrlMetadata).toHaveBeenCalledTimes(1));

    nameInput().dispatchEvent(new Event('paste', { bubbles: true }));
    await setInput(nameInput(), '我自己的名字', { inputType: 'insertFromPaste' });
    expect(spinner()).toBeNull();
    second.resolve({ url: 'https://example.com/paste-name', title: 'Fetched', siteName: null });
    await flushMicrotasks();
    expect(nameInput().value).toBe('我自己的名字');
  });

  it('does not fetch or overwrite when name was entered before URL', async () => {
    const { getUrlMetadata } = mountLinkDialog();
    await nextTick();
    await setInput(nameInput(), '先填名称');
    await pasteInput(addressInput(), 'https://example.com/after-name');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await nextTick();

    expect(getUrlMetadata).not.toHaveBeenCalled();
    expect(spinner()).toBeNull();
    expect(nameInput().value).toBe('先填名称');
  });

  it('aborts the old request on URL change and prevents cross-writes even if old fetch resolves late', async () => {
    const first = deferred<UrlMetadataResult>();
    const second = deferred<UrlMetadataResult>();
    const { getUrlMetadata } = mountLinkDialog({
      getUrlMetadata: (url) => (url.endsWith('/one') ? first.promise : second.promise),
    });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/one');
    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(1));

    await pasteInput(addressInput(), 'https://example.com/two');
    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(2));

    const firstSignal = getUrlMetadata.mock.calls[0]?.[1]?.signal as AbortSignal;
    const secondSignal = getUrlMetadata.mock.calls[1]?.[1]?.signal as AbortSignal;
    expect(firstSignal.aborted).toBe(true);
    expect(secondSignal.aborted).toBe(false);
    expect(spinner()).not.toBeNull();

    second.resolve({ url: 'https://example.com/two', title: 'Second title', siteName: null });
    await vi.waitFor(() => expect(nameInput().value).toBe('Second title'));
    expect(spinner()).toBeNull();

    first.resolve({ url: 'https://example.com/one', title: 'First title', siteName: null });
    await flushMicrotasks();
    expect(nameInput().value).toBe('Second title');
  });

  it('cancels pending fetch on close and on submit, and ignores results arriving afterwards', async () => {
    const onCloseReq = deferred<UrlMetadataResult>();
    const { request, getUrlMetadata, answers } = mountLinkDialog({ getUrlMetadata: () => onCloseReq.promise });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/close');
    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(1));
    const closeSignal = getUrlMetadata.mock.calls[0]?.[1]?.signal as AbortSignal;

    request.value = undefined;
    await nextTick();
    expect(closeSignal.aborted).toBe(true);
    expect(spinner()).toBeNull();
    onCloseReq.resolve({ url: 'https://example.com/close', title: 'After close', siteName: null });
    await flushMicrotasks();

    const onSubmitReq = deferred<UrlMetadataResult>();
    app?.unmount();
    app = null;
    const submitRun = mountLinkDialog({ getUrlMetadata: () => onSubmitReq.promise });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/submit');
    await vi.waitFor(() => expect(submitRun.getUrlMetadata).toHaveBeenCalledTimes(1));
    const submitSignal = submitRun.getUrlMetadata.mock.calls[0]?.[1]?.signal as AbortSignal;

    addButton().click();
    await nextTick();
    expect(submitRun.answers).toHaveBeenCalledWith({ name: '', value: 'https://example.com/submit' });
    expect(submitSignal.aborted).toBe(true);
    onSubmitReq.resolve({ url: 'https://example.com/submit', title: 'After submit', siteName: null });
    await flushMicrotasks();
    expect(nameInput().value).toBe('');
  });

  it('aborts pending fetch when Cancel button or Escape closes the dialog', async () => {
    const pending = deferred<UrlMetadataResult>();
    const { closes, getUrlMetadata } = mountLinkDialog({ getUrlMetadata: () => pending.promise });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/cancel');
    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(1));
    const signal = getUrlMetadata.mock.calls[0]?.[1]?.signal as AbortSignal;

    const cancelButton = [...document.querySelectorAll<HTMLButtonElement>('.ui-dialog__foot button')].find(
      (b) => b.textContent?.trim() === 'Cancel',
    )!;
    cancelButton.click();
    await nextTick();
    expect(signal.aborted).toBe(true);
    expect(spinner()).toBeNull();
    expect(closes).toHaveBeenCalledTimes(1);

    await pasteInput(addressInput(), 'https://example.com/escape');
    await vi.waitFor(() => expect(getUrlMetadata).toHaveBeenCalledTimes(2));
    const escSignal = getUrlMetadata.mock.calls[1]?.[1]?.signal as AbortSignal;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(escSignal.aborted).toBe(true);
    expect(closes).toHaveBeenCalledTimes(2);
  });

  it('finishes quietly on fetch failure or empty title and still allows direct add', async () => {
    const failing = vi.fn(async () => {
      throw new Error('offline');
    });
    const first = mountLinkDialog({ getUrlMetadata: failing });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/fail');
    await vi.waitFor(() => expect(spinner()).toBeNull());
    expect(document.querySelector('.ui-dialog .ui-form-field__error')).toBeNull();
    expect(nameInput().value).toBe('');
    expect(addButton().disabled).toBe(false);
    app?.unmount();
    app = null;

    const noTitle = vi.fn(async (url: string) => ({ url, title: '   ', siteName: null }));
    const second = mountLinkDialog({ getUrlMetadata: noTitle });
    await nextTick();
    await pasteInput(addressInput(), 'https://example.com/untitled');
    await vi.waitFor(() => expect(noTitle).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(spinner()).toBeNull());
    expect(nameInput().value).toBe('');
    addButton().click();
    await nextTick();
    expect(second.answers).toHaveBeenCalledWith({ name: '', value: 'https://example.com/untitled' });
  });

  it('does not auto-fetch titles when the dialog is in text form and body contains a URL', async () => {
    const { getUrlMetadata } = mountLinkDialog({ request: { form: 'text' } });
    await nextTick();
    const body = document.querySelector<HTMLTextAreaElement>('.ui-dialog textarea')!;
    body.value = 'https://example.com/text-body';
    body.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getUrlMetadata).not.toHaveBeenCalled();
    expect(spinner()).toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe('');
  });

  it('debounces typed URLs and cancels a scheduled fetch if the user edits name before it fires', async () => {
    const { getUrlMetadata } = mountLinkDialog({
      getUrlMetadata: async (url) => ({ url, title: 'Typed title', siteName: null }),
    });
    await nextTick();
    await setInput(addressInput(), 'https://ex');
    await setInput(addressInput(), 'https://example.com/typed');
    expect(spinner()).not.toBeNull();
    expect(getUrlMetadata).not.toHaveBeenCalled();

    await setInput(nameInput(), '手填优先');
    expect(spinner()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getUrlMetadata).not.toHaveBeenCalled();
    expect(nameInput().value).toBe('手填优先');
  });
});
