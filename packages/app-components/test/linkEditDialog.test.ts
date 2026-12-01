// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import LinkEditDialog from '../src/dialogs/LinkEditDialog.vue';
import { closeLinkEditDialog, openLinkEditDialog } from '../src/dialogs/linkEditDialog';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(LinkEditDialog) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
});

afterEach(() => {
  closeLinkEditDialog();
  app?.unmount();
  app = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function button(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === label);
}

function inputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.link-edit-dialog input')];
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('LinkEditDialog', () => {
  it('prefills text and URL and saves edits with a custom label', async () => {
    const save = vi.fn();
    openLinkEditDialog({ href: 'https://github.com/example-org/example-repo/pull/5501', label: '#5501' }, save);
    await nextTick();
    const [labelInput, urlInput] = inputs();
    expect(labelInput?.value).toBe('#5501');
    expect(urlInput?.value).toBe('https://github.com/example-org/example-repo/pull/5501');

    typeInto(labelInput!, 'My custom title');
    await nextTick();
    button('Save')!.click();
    await nextTick();
    expect(save).toHaveBeenCalledWith({
      href: 'https://github.com/example-org/example-repo/pull/5501',
      label: 'My custom title',
      kind: 'github',
      customLabel: true,
    });
    expect(inputs()).toHaveLength(0);
  });

  it('clears customLabel when only the URL changes and disables save on invalid URLs', async () => {
    const save = vi.fn();
    openLinkEditDialog({ href: 'https://example.com/a', label: 'Docs' }, save);
    await nextTick();
    const [, urlInput] = inputs();
    typeInto(urlInput!, 'not a url');
    await nextTick();
    expect(button('Save')?.disabled).toBe(true);

    typeInto(urlInput!, 'https://example.com/b');
    await nextTick();
    expect(button('Save')?.disabled).toBe(false);
    urlInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await nextTick();
    expect(save).toHaveBeenCalledWith({
      href: 'https://example.com/b',
      label: 'Docs',
      kind: 'web',
      customLabel: undefined,
    });
  });

  it('emits null when removing the link', async () => {
    const save = vi.fn();
    openLinkEditDialog({ href: 'https://example.com/a', label: 'Docs' }, save);
    await nextTick();
    button('Remove link')!.click();
    await nextTick();
    expect(save).toHaveBeenCalledWith(null);
  });
});
