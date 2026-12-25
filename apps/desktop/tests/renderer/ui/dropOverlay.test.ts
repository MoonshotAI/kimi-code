// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, reactive, type App } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import DropOverlay from '../../../src/renderer/ui/components/ui/DropOverlay.vue';
import { IconResolverKey } from '../../../src/renderer/ui/iconResolver';

let app: App | undefined;
let host: HTMLDivElement | undefined;

function mountOverlay(initial: { active: boolean; icon: string; label: string; padding?: 'wide' | 'compact'; fixed?: boolean }) {
  const props = reactive(initial);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ setup: () => () => h(DropOverlay, props) });
  app.provide(IconResolverKey, (name) => defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return props;
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('DropOverlay', () => {
  it('renders the icon and label inside a wide card by default and toggles visibility with active', async () => {
    const props = mountOverlay({ active: false, icon: 'file-plus', label: '松开鼠标添加附件' });
    const overlay = host!.querySelector<HTMLElement>('.ui-drop-overlay')!;
    const card = overlay.querySelector<HTMLElement>('.ui-drop-overlay__card')!;

    expect(overlay.getAttribute('aria-hidden')).toBe('true');
    expect(overlay.classList.contains('ui-drop-overlay--active')).toBe(false);
    expect(overlay.classList.contains('ui-drop-overlay--fixed')).toBe(false);
    expect(card.classList.contains('ui-drop-overlay__card--wide')).toBe(true);
    expect(card.querySelector('svg')?.getAttribute('data-icon')).toBe('file-plus');
    expect(card.textContent?.trim()).toBe('松开鼠标添加附件');

    props.active = true;
    await nextTick();
    expect(overlay.classList.contains('ui-drop-overlay--active')).toBe(true);
  });

  it('supports the compact padding variant and fixed positioning', () => {
    mountOverlay({ active: true, icon: 'folder', label: '松开鼠标添加项目', padding: 'compact', fixed: true });
    const overlay = host!.querySelector<HTMLElement>('.ui-drop-overlay')!;
    expect(overlay.classList.contains('ui-drop-overlay--active')).toBe(true);
    expect(overlay.classList.contains('ui-drop-overlay--fixed')).toBe(true);
    expect(overlay.querySelector('.ui-drop-overlay__card--compact')).not.toBeNull();
  });
});
