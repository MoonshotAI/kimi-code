// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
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
  const onSetState = vi.fn();
  const onDragStart = vi.fn();
  const onPointerUp = vi.fn();
  const el = document.createElement('div');
  document.body.append(el);
  app = createApp({
    render: () =>
      h(FloatingChatChrome, {
        state,
        title: 'Chat',
        session: null,
        running: false,
        handles: [],
        onSetState,
        onDragStart,
        onPointerUp,
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, () => ({ render: () => h('svg') }));
  app.mount(el);
  return { bar: el.querySelector<HTMLElement>('.fcc-bar')!, el, onSetState, onDragStart, onPointerUp };
}

function pointer(target: Element, type: string, screenX: number, screenY: number): void {
  const event = new MouseEvent(type, { bubbles: true, button: 0, screenX, screenY });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  target.dispatchEvent(event);
}

describe('floating chat header', () => {
  it('toggles between collapsed and open when clicked without moving', async () => {
    const collapsed = mountChrome('collapsed');
    expect(collapsed.bar.title).toBe('Click to expand, drag to move');
    pointer(collapsed.bar, 'pointerdown', 100, 100);
    pointer(collapsed.bar, 'pointermove', 102, 101);
    pointer(collapsed.bar, 'pointerup', 102, 101);
    expect(collapsed.onDragStart).toHaveBeenCalledOnce();
    expect(collapsed.onPointerUp).toHaveBeenCalledOnce();
    expect(collapsed.onSetState).toHaveBeenCalledExactlyOnceWith('open');
    app?.unmount();

    const open = mountChrome('open');
    await nextTick();
    expect(open.bar.title).toBe('Click to collapse, drag to move');
    pointer(open.bar, 'pointerdown', 100, 100);
    pointer(open.bar, 'pointerup', 100, 100);
    expect(open.onSetState).toHaveBeenCalledExactlyOnceWith('collapsed');
  });

  it('treats moving past a few pixels as a drag, even when the pointer returns', () => {
    const { bar, onSetState, onPointerUp } = mountChrome('collapsed');
    pointer(bar, 'pointerdown', 100, 100);
    pointer(bar, 'pointermove', 108, 100);
    pointer(bar, 'pointermove', 100, 100);
    pointer(bar, 'pointerup', 100, 100);
    expect(onPointerUp).toHaveBeenCalledOnce();
    expect(onSetState).not.toHaveBeenCalled();
  });

  it('does not toggle on a cancelled pointer or from a header button', () => {
    const { bar, el, onSetState } = mountChrome('collapsed');
    pointer(bar, 'pointerdown', 100, 100);
    pointer(bar, 'pointercancel', 100, 100);
    const minimize = el.querySelector('button')!;
    pointer(minimize, 'pointerdown', 100, 100);
    pointer(minimize, 'pointerup', 100, 100);
    expect(onSetState).not.toHaveBeenCalled();
  });

  it('has no separate collapse button', () => {
    const { el } = mountChrome('open');
    expect(el.querySelectorAll('button')).toHaveLength(1);
  });
});
