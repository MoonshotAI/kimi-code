// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { LinkCardMount } from '../../../src/renderer/editor/transcript';
import LinkCardHost from '../../../src/renderer/features/composer/LinkCardHost.vue';
import { mountLinkCard } from '../../../src/renderer/features/composer/linkCard';

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let app: App | null = null;
let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub);
  const root = document.createElement('div');
  document.body.append(root);
  app = createApp({ render: () => h(LinkCardHost) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }));
  app.mount(root);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  app?.unmount();
  app = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

async function openCard(overrides: Partial<LinkCardMount> = {}): Promise<LinkCardMount> {
  const container = document.createElement('div');
  document.body.append(container);
  const mount: LinkCardMount = {
    container,
    attrs: { href: 'https://github.com/example-org/example-repo/pull/5501', label: '#5501 Add link pills', kind: 'github' },
    editable: true,
    initialMode: 'view',
    setEditing: vi.fn(),
    save: vi.fn(),
    remove: vi.fn(),
    close: vi.fn(),
    ...overrides,
  };
  dispose = mountLinkCard(mount);
  await nextTick();
  await nextTick();
  return mount;
}

function button(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === label || el.getAttribute('aria-label') === label);
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('LinkCard', () => {
  it('renders single-line text and URL rows with shared-tooltip icon buttons and no native titles', async () => {
    vi.useFakeTimers();
    const mount = await openCard();
    const { container } = mount;
    expect([...container.querySelectorAll('.link-card__key')].map((el) => el.textContent)).toEqual(['Text:', 'URL:']);
    expect([...container.querySelectorAll('.link-card__value')].map((el) => el.textContent)).toEqual([
      '#5501 Add link pills',
      'https://github.com/example-org/example-repo/pull/5501',
    ]);
    expect(container.querySelector('[title]')).toBeNull();
    const edit = button(container, 'Edit link')!;
    expect(edit.hasAttribute('aria-label')).toBe(false);
    expect(edit.classList.contains('ui-button--xs')).toBe(true);

    expect([...container.querySelectorAll('.link-card__actions button')].map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim())).toEqual(['Remove link', 'Edit link']);
    const remove = button(container, 'Remove link')!;
    expect(remove.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('link-off');
    document.body.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 1, clientY: 1 }));
    document.body.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 2, clientY: 2 }));
    remove.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Remove link');

    remove.click();
    expect(mount.remove).toHaveBeenCalledTimes(1);
  });

  it('drops the action row for read-only links', async () => {
    const { container } = await openCard({ editable: false });
    expect(container.querySelector('.link-card__actions')).toBeNull();
    expect(container.querySelectorAll('button')).toHaveLength(1);
  });

  it('switches to the inline form, validates the URL, and saves with a custom label on Enter', async () => {
    const mount = await openCard();
    button(mount.container, 'Edit link')!.click();
    await nextTick();
    await nextTick();
    expect(mount.setEditing).toHaveBeenCalledWith(true);
    const [labelInput, urlInput] = [...mount.container.querySelectorAll<HTMLInputElement>('input')];
    expect(labelInput?.value).toBe('#5501 Add link pills');
    expect(urlInput?.value).toBe('https://github.com/example-org/example-repo/pull/5501');
    expect(document.activeElement).toBe(labelInput);

    typeInto(urlInput!, 'not a url');
    await nextTick();
    expect(button(mount.container, 'Save')?.disabled).toBe(true);
    expect(mount.container.querySelector('.link-card__error')).not.toBeNull();

    typeInto(urlInput!, 'https://example.com/next');
    typeInto(labelInput!, 'Renamed');
    await nextTick();
    labelInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(mount.save).toHaveBeenCalledWith({ href: 'https://example.com/next', label: 'Renamed', kind: 'web', customLabel: true });
  });

  it('opens straight into the form and cancels on Escape but not during IME composition', async () => {
    const mount = await openCard({ initialMode: 'edit' });
    await nextTick();
    const [labelInput] = [...mount.container.querySelectorAll<HTMLInputElement>('input')];
    expect(mount.setEditing).toHaveBeenCalledWith(true);
    expect([...mount.container.querySelectorAll('.ui-button')].map((el) => el.classList.contains('ui-button--xs'))).toEqual([true, true]);

    labelInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
    expect(mount.close).not.toHaveBeenCalled();
    labelInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(mount.close).toHaveBeenCalledTimes(1);
  });

  it('unmounts the card when the controller disposes it', async () => {
    const { container } = await openCard();
    expect(container.querySelector('.link-card')).not.toBeNull();
    dispose?.();
    dispose = null;
    await nextTick();
    expect(container.querySelector('.link-card')).toBeNull();
  });
});
