// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import BrowserOverlayMenu from '../../src/renderer/components/browser-overlay/BrowserOverlayMenu.vue';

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
let pushDismissRequest: (payload: { requestId: number; reason: 'dismiss' | 'escape' }) => void = () => {};

async function mountAnnotationDialog(platform: string, initialValue = ''): Promise<HTMLElement> {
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
  pushDismissRequest = () => {};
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
    expect(confirmDialog()).toBeNull();
  });

  it('asks before discarding a draft on outside mousedown and restores the draft and focus on cancel', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    const textarea = await typeDraft(root, 'Half-written note');
    root.querySelector('.browser-overlay-stage')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    expect(submitForm).not.toHaveBeenCalled();
    expect(confirmDialog()?.textContent).toContain('Discard draft?');

    (confirmDialog()!.querySelector<HTMLButtonElement>('.confirm-dialog__cancel'))!.click();
    await nextTick();
    await nextTick();

    expect(confirmDialog()).toBeNull();
    expect(textarea.value).toBe('Half-written note');
    expect(document.activeElement).toBe(textarea);
    expect(focusOverlay).toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('forwards an external dismiss request to the confirmation dialog and closes only after discard', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    await typeDraft(root, 'Draft from page');
    pushDismissRequest({ requestId: 1, reason: 'dismiss' });
    await nextTick();
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    expect(confirmDialog()).not.toBeNull();

    (confirmDialog()!.querySelector<HTMLButtonElement>('.confirm-dialog__confirm'))!.click();
    await nextTick();
    expect(confirmDialog()).toBeNull();
    expect(dismiss).toHaveBeenCalledExactlyOnceWith({ requestId: 1, reason: 'dismiss' });
  });

  it('lets the confirmation dialog handle Escape instead of closing the annotation', async () => {
    const root = await mountAnnotationDialog('MacIntel');
    const textarea = await typeDraft(root, 'Keep me');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await nextTick();

    expect(dismiss).not.toHaveBeenCalled();
    const dialog = confirmDialog()!;
    expect(dialog).not.toBeNull();
    const cancelButton = dialog.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!;
    cancelButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    await nextTick();

    expect(confirmDialog()).toBeNull();
    expect(dismiss).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Keep me');
    expect(document.activeElement).toBe(textarea);
  });

  it('closes directly when the saved comment is unchanged and guards Cancel once edited', async () => {
    const root = await mountAnnotationDialog('MacIntel', 'Saved comment');
    root.querySelector<HTMLButtonElement>('.browser-overlay-dialog__cancel')!.click();
    await nextTick();
    expect(confirmDialog()).toBeNull();
    expect(submitForm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 1, action: 'cancel', value: 'Saved comment' }));

    submitForm.mockClear();
    await typeDraft(root, 'Edited comment');
    root.querySelector<HTMLButtonElement>('.browser-overlay-dialog__cancel')!.click();
    await nextTick();
    await nextTick();
    expect(submitForm).not.toHaveBeenCalled();
    expect(confirmDialog()).not.toBeNull();

    (confirmDialog()!.querySelector<HTMLButtonElement>('.confirm-dialog__confirm'))!.click();
    await nextTick();
    expect(submitForm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestId: 1, action: 'cancel', value: 'Edited comment' }));
  });
});
