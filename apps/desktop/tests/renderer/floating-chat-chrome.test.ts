// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';

import FloatingChatChrome from '../../src/renderer/components/chat/FloatingChatChrome.vue';
import type { FloatingChatState } from '../../src/renderer/composables/floatingChatLayout';

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.innerHTML = '';
});

function mountChrome(state: FloatingChatState) {
  const onDragStart = vi.fn();
  const onPointerUp = vi.fn();
  const el = document.createElement('div');
  document.body.append(el);
  app = createApp({
    render: () =>
      h(FloatingChatChrome, { state, title: 'Chat', session: null, running: false, handles: [], onDragStart, onPointerUp }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(el);
  return { bar: el.querySelector<HTMLElement>('.fcc-bar')!, el, onDragStart, onPointerUp };
}

function pointer(target: Element, type: string): void {
  const event = new MouseEvent(type, { bubbles: true, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  target.dispatchEvent(event);
}

describe('floating chat header', () => {
  it('says what a click and a drag do', () => {
    expect(mountChrome('collapsed').bar.title).toBe('Click to expand, drag to move');
    app?.unmount();
    expect(mountChrome('open').bar.title).toBe('Click to collapse, drag to move');
  });

  it('hands every press on the header to the drag controller, which tells a click from a drag', () => {
    const { bar, onDragStart, onPointerUp } = mountChrome('collapsed');
    pointer(bar, 'pointerdown');
    pointer(bar, 'pointerup');
    expect(onDragStart).toHaveBeenCalledOnce();
    expect(onPointerUp).toHaveBeenCalledOnce();
  });

  it('leaves presses on header buttons alone', () => {
    const { el, onDragStart } = mountChrome('collapsed');
    pointer(el.querySelector('button')!, 'pointerdown');
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it('has no separate collapse button', () => {
    const { el } = mountChrome('open');
    expect(el.querySelectorAll('button')).toHaveLength(1);
  });
});
