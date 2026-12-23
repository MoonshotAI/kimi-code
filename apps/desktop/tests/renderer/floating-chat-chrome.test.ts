// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey, openMenuCount } from '../../src/renderer/ui';

import FloatingChatChrome from '../../src/renderer/components/chat/FloatingChatChrome.vue';
import type { FloatingChatState } from '../../src/renderer/composables/floatingChatLayout';

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
});

const SESSION = { id: 'session-1', title: 'Chat', pinned: false, unread: false, stateTag: 'open' as const };

function mountChrome(state: FloatingChatState, session: typeof SESSION | null = null) {
  const onDragStart = vi.fn();
  const onPointerUp = vi.fn();
  const el = document.createElement('div');
  document.body.append(el);
  app = createApp({
    render: () =>
      h(FloatingChatChrome, { state, title: 'Chat', session, running: false, handles: [], onDragStart, onPointerUp }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(el);
  return { bar: el.querySelector<HTMLElement>('.fcc-bar')!, el, onDragStart, onPointerUp };
}

function pointer(target: Element, type: string): void {
  const event = new MouseEvent(type, { bubbles: true, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  target.dispatchEvent(event);
}

describe('floating chat header', () => {
  it('says what a click and a drag do on the empty part of the header only', () => {
    expect(mountChrome('collapsed').el.querySelector<HTMLElement>('.fcc-spacer')!.title).toBe('Click to expand, drag to move');
    app?.unmount();
    const { el } = mountChrome('open', SESSION);
    expect(el.querySelector<HTMLElement>('.fcc-spacer')!.title).toBe('Click to collapse, drag to move');
    const minimize = [...el.querySelectorAll('button')].at(-1)!;
    expect(minimize.parentElement!.closest('[title]')).toBeNull();
  });

  it('hands every press on the header to the drag controller, which tells a click from a drag', () => {
    const { bar, onDragStart, onPointerUp } = mountChrome('collapsed');
    pointer(bar, 'pointerdown');
    pointer(bar, 'pointerup');
    expect(onDragStart).toHaveBeenCalledOnce();
    expect(onPointerUp).toHaveBeenCalledOnce();
  });

  it('takes focus off the session title when the empty header is pressed, so its focus ring goes away', () => {
    const { el, onDragStart } = mountChrome('open', SESSION);
    const chip = el.querySelector<HTMLButtonElement>('.stm-chip')!;
    chip.focus();
    expect(document.activeElement).toBe(chip);
    pointer(el.querySelector('.fcc-spacer')!, 'pointerdown');
    expect(document.activeElement).not.toBe(chip);
    expect(onDragStart).toHaveBeenCalledOnce();
    chip.focus();
    pointer(chip, 'pointerdown');
    expect(document.activeElement).toBe(chip);
  });

  it('keeps focus outside the header, such as in the composer, while the card is dragged', () => {
    const { el } = mountChrome('open', SESSION);
    const outside = document.createElement('textarea');
    document.body.append(outside);
    outside.focus();
    pointer(el.querySelector('.fcc-spacer')!, 'pointerdown');
    expect(document.activeElement).toBe(outside);
  });

  it('leaves presses on header buttons alone', () => {
    const { el, onDragStart } = mountChrome('collapsed');
    pointer(el.querySelector('button')!, 'pointerdown');
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it('does not toggle the card when a header press only closes the title menu', async () => {
    const { bar, el, onDragStart } = mountChrome('collapsed', SESSION);
    el.querySelector<HTMLButtonElement>('.stm-chip')!.click();
    await nextTick();
    const chip = el.querySelector('.stm-chip')!;
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    pointer(bar, 'pointerdown');
    await nextTick();
    expect(onDragStart).not.toHaveBeenCalled();
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    pointer(bar, 'pointerdown');
    expect(onDragStart).toHaveBeenCalledOnce();
  });

  it('does not start a drag when a header press only closes a menu outside the card', () => {
    const { bar, onDragStart } = mountChrome('collapsed', SESSION);
    openMenuCount.value = 1;
    try {
      pointer(bar, 'pointerdown');
      expect(onDragStart).not.toHaveBeenCalled();
    } finally {
      openMenuCount.value = 0;
    }
    pointer(bar, 'pointerdown');
    expect(onDragStart).toHaveBeenCalledOnce();
  });

  it('has no separate collapse button', () => {
    const { el } = mountChrome('open');
    expect(el.querySelectorAll('button')).toHaveLength(1);
  });
});

describe('floating chat session menu', () => {
  it('shows the session as a chat and leaves out marking the open session unread', async () => {
    const { el } = mountChrome('open', SESSION);
    const chip = el.querySelector<HTMLButtonElement>('.stm-chip')!;
    expect(chip.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('message');
    chip.click();
    await nextTick();
    const items = [...document.body.querySelectorAll('.stm-menu [role="menuitem"], .stm-menu button')].map((item) => item.textContent?.trim());
    expect(items).toContain('Fork session');
    expect(items).not.toContain('Mark as unread');
    expect(items).not.toContain('Mark as read');
  });
});
