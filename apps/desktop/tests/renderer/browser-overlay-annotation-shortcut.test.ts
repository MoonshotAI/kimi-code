// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey, openDialogCount } from '../../src/renderer/ui';
import BrowserOverlayMenu from '../../src/renderer/components/browser-overlay/BrowserOverlayMenu.vue';
import BrowserOverlayHostConfirm from '../../src/renderer/components/browser-overlay/BrowserOverlayHostConfirm.vue';

vi.mock('../../src/renderer/components/browser-overlay/AnnotationDetails.vue', () => ({
  default: defineComponent({ setup: () => () => h('div') }),
}));
vi.mock('../../src/renderer/components/browser-overlay/AnnotationScroll.vue', () => ({
  default: defineComponent({ setup: (_props, { slots }) => () => h('div', slots.default?.()) }),
}));

let app: App | undefined;
let host: HTMLDivElement | undefined;
const submitForm = vi.fn();
const dismiss = vi.fn();
const focusOverlay = vi.fn();
const requestHostConfirm = vi.fn();
let pushDismissRequest: (payload: { requestId: number; reason: 'dismiss' | 'escape' }) => void = () => {};
let pushHostConfirmResult: (payload: { requestId: number; confirmed: boolean }) => void = () => {};

async function mountAnnotationDialog(platform: string, initialValue = '', extra: Record<string, unknown> = {}): Promise<HTMLElement> {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  let pushConfig: (config: unknown) => void = () => {};
  Object.assign(window, {
    kimiBrowserOverlay: {
      ready: vi.fn(),
      rendered: vi.fn(),
      hidden: vi.fn(),
      activate: vi.fn(),
      submitForm,
      dismiss,
      focus: focusOverlay,
      requestHostConfirm,
      onConfig: (cb: (config: unknown) => void) => {
        pushConfig = cb;
        return () => {};
      },
      onShown: () => () => {},
      onHide: () => () => {},
      onDismissRequest: (cb: typeof pushDismissRequest) => {
        pushDismissRequest = cb;
        return () => {};
      },
      onHostConfirmResult: (cb: typeof pushHostConfirmResult) => {
        pushHostConfirmResult = cb;
        return () => {};
      },
    },
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(BrowserOverlayMenu);
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name) => defineComponent({ setup: () => () => h('svg', { class: 'stub-icon', 'data-icon': name }) }));
  app.mount(host);
  pushConfig({
    kind: 'dialog',
    requestId: 1,
    title: 'Annotation',
    confirmLabel: 'Add',
    cancelLabel: 'Cancel',
    annotation: { capture: { id: 'a1', ordinal: 1, target: { kind: 'region' } }, labels: { annotation: 'Annotation' } },
    input: { label: 'Comment', value: initialValue },
    ...extra,
  });
  await nextTick();
  await nextTick();
  return host;
}

function confirmKeys(root: HTMLElement): (string | null | undefined)[] {
  return [...root.querySelectorAll('.browser-overlay-dialog__confirm .ui-kbd__key')].map((key) =>
    key.querySelector('svg') === null ? key.textContent : key.querySelector('svg')?.getAttribute('data-icon'),
  );
}

function pressEnter(root: HTMLElement, init: KeyboardEventInit): void {
  root.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  submitForm.mockReset();
  dismiss.mockReset();
  focusOverlay.mockReset();
  requestHostConfirm.mockReset();
  pushDismissRequest = () => {};
  pushHostConfirmResult = () => {};
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
});

describe('browser annotation confirm shortcut', () => {
  it('shows Command and Enter on Apple platforms and confirms with Command+Enter', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    expect(confirmKeys(root)).toEqual(['key-command', 'key-enter']);
    pressEnter(root, { ctrlKey: true });
    expect(submitForm).not.toHaveBeenCalled();
    pressEnter(root, { metaKey: true });
    expect(submitForm).toHaveBeenCalledWith(expect.objectContaining({ requestId: 1, action: 'confirm' }));
  });

  it('shows Ctrl and Enter on other platforms and confirms with Ctrl+Enter', async () => {
    const root = await mountAnnotationDialog('Win32');
    expect(confirmKeys(root)).toEqual(['Ctrl', 'key-enter']);
    pressEnter(root, { metaKey: true });
    expect(submitForm).not.toHaveBeenCalled();
    pressEnter(root, { ctrlKey: true });
    expect(submitForm).toHaveBeenCalledWith(expect.objectContaining({ requestId: 1, action: 'confirm' }));
  });

  it('uses native-view popover positioning for pill anchors and CSS offsets for page anchors', async () => {
    const pillRoot = await mountAnnotationDialog('MacIntel', '', { anchor: { x: 80, y: 660, width: 140, height: 24 }, placementSource: 'anchor' });
    const pillStage = pillRoot.querySelector('.browser-overlay-stage')!;
    expect(pillStage.classList.contains('is-popover')).toBe(true);
    expect(pillStage.classList.contains('is-annotation-popover')).toBe(false);
    app?.unmount();
    host?.remove();

    const pageRoot = await mountAnnotationDialog('MacIntel', '', { anchor: { x: 700, y: 200, width: 100, height: 30 }, boundary: { x: 640, y: 60, width: 540, height: 520 } });
    expect(pageRoot.querySelector('.browser-overlay-stage')!.classList.contains('is-annotation-popover')).toBe(true);
  });
});

describe('browser annotation draft dismissal guard', () => {
  async function typeDraft(root: HTMLElement, value: string): Promise<HTMLTextAreaElement> {
    const textarea = root.querySelector('textarea')!;
    textarea.focus();
    textarea.value = value;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    return textarea;
  }

  function confirmDialog(): HTMLElement | null {
    return document.body.querySelector('.ui-dialog__overlay .ui-dialog');
  }

  it('closes immediately on outside mousedown when no draft has been typed', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    root.querySelector('.browser-overlay-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(dismiss).toHaveBeenCalledExactlyOnceWith({ requestId: 1, reason: 'dismiss' });
    expect(requestHostConfirm).not.toHaveBeenCalled();
    expect(confirmDialog()).toBeNull();
  });

  it('requests a host-window confirmation on outside mousedown and restores the draft and focus on cancel', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    const textarea = await typeDraft(root, 'Half-written note');
    textarea.blur();
    root.querySelector('.browser-overlay-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    expect(submitForm).not.toHaveBeenCalled();
    expect(requestHostConfirm).toHaveBeenCalledExactlyOnceWith({ requestId: 1 });
    expect(confirmDialog()).toBeNull();

    root.querySelector('.browser-overlay-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    pushDismissRequest({ requestId: 1, reason: 'dismiss' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(requestHostConfirm).toHaveBeenCalledOnce();
    expect(dismiss).not.toHaveBeenCalled();

    pushHostConfirmResult({ requestId: 1, confirmed: false });
    await nextTick();
    await nextTick();

    expect(textarea.value).toBe('Half-written note');
    expect(document.activeElement).toBe(textarea);
    expect(focusOverlay).toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('forwards an external dismiss request to the host confirmation and closes only after discard', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    await typeDraft(root, 'Draft from page');
    pushDismissRequest({ requestId: 1, reason: 'dismiss' });
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    expect(requestHostConfirm).toHaveBeenCalledExactlyOnceWith({ requestId: 1 });
    expect(confirmDialog()).toBeNull();

    pushHostConfirmResult({ requestId: 1, confirmed: true });
    await nextTick();
    expect(dismiss).toHaveBeenCalledExactlyOnceWith({ requestId: 1, reason: 'dismiss' });
  });

  it('guards Escape with the host confirmation and keeps editing when the host cancels it', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    const textarea = await typeDraft(root, 'Keep me');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    expect(requestHostConfirm).toHaveBeenCalledExactlyOnceWith({ requestId: 1 });
    expect(confirmDialog()).toBeNull();

    pushHostConfirmResult({ requestId: 1, confirmed: false });
    await nextTick();
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Keep me');
    expect(document.activeElement).toBe(textarea);
  });

  it('closes directly when the saved comment is unchanged and guards Cancel once edited', async () => {
    const root = await mountAnnotationDialog('MacIntel', 'Saved comment');
    root.querySelector<HTMLButtonElement>('.browser-overlay-dialog__cancel')!.click();
    await nextTick();
    expect(requestHostConfirm).not.toHaveBeenCalled();
    expect(submitForm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 1, action: 'cancel', value: 'Saved comment' }));

    submitForm.mockClear();
    await typeDraft(root, 'Edited comment');
    root.querySelector<HTMLButtonElement>('.browser-overlay-dialog__cancel')!.click();
    await nextTick();
    expect(submitForm).not.toHaveBeenCalled();
    expect(requestHostConfirm).toHaveBeenCalledExactlyOnceWith({ requestId: 1 });

    pushHostConfirmResult({ requestId: 1, confirmed: true });
    await nextTick();
    expect(submitForm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 1, action: 'cancel', value: 'Edited comment' }));
  });
});

describe('browser overlay host confirm window modal', () => {
  it('renders the discard confirmation in the host window body and reports cancel, Escape, and discard', async () => {
    let pushHostConfirm: (payload: { requestId: number; open: boolean }) => void = () => {};
    const resolveHostConfirm = vi.fn();
    Object.assign(window, {
      kimiDesktop: {
        onBrowserOverlayHostConfirm: (cb: typeof pushHostConfirm) => {
          pushHostConfirm = cb;
          return () => {};
        },
        browserOverlayResolveHostConfirm: resolveHostConfirm,
      },
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp(BrowserOverlayHostConfirm);
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name) => defineComponent({ setup: () => () => h('svg', { class: 'stub-icon', 'data-icon': name }) }));
    app.mount(host);
    const dialogsBefore = openDialogCount.value;

    pushHostConfirm({ requestId: 1, open: true });
    await nextTick();
    await nextTick();

    const overlay = document.body.querySelector(':scope > .ui-dialog__overlay');
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain('Discard draft?');
    expect(overlay?.textContent).toContain('Your unsaved comment will be lost.');
    expect(openDialogCount.value).toBe(dialogsBefore + 1);
    expect(document.activeElement?.classList.contains('confirm-dialog__cancel')).toBe(true);

    overlay!.querySelector<HTMLElement>('.ui-dialog')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(document.body.querySelector('.ui-dialog__overlay')).toBeNull();
    expect(openDialogCount.value).toBe(dialogsBefore);
    expect(resolveHostConfirm).toHaveBeenCalledExactlyOnceWith({ requestId: 1, confirmed: false });

    pushHostConfirm({ requestId: 2, open: true });
    await nextTick();
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await nextTick();
    expect(document.body.querySelector('.ui-dialog__overlay')).toBeNull();
    expect(resolveHostConfirm).toHaveBeenLastCalledWith({ requestId: 2, confirmed: true });
  });
});
