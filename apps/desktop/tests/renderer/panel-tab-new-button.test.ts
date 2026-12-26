// @vitest-environment jsdom
vi.mock('../../src/renderer/features', () => ({
  PanelContextMenu: {
    setup(_: unknown, { expose }: { expose: (api: { close: () => void }) => void }) {
      expose({ close() {} });
      return () => null;
    },
  },
  PanelTabLabel: { props: ['title'], setup: (props: { title?: string }) => () => props.title ?? '' },
}));

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createI18n } from 'vue-i18n';
import zhPanel from '../../src/renderer/i18n/locales/zh/panel';
import PanelTabBar from '../../src/renderer/components/panel/PanelTabBar.vue';

vi.mock('../../src/renderer/composables/useShortcuts', () => ({ resolvedBindingKeys: () => [] }));
vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({ available: false, open: ref(false), dispose() {}, close() {}, show() {} }),
}));
vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    tabs: ref([]),
    panelTabOf: () => undefined,
  }),
}));
vi.mock('../../src/renderer/ui', () => {
  const passthrough = defineComponent({
    setup: (_, { slots, attrs }) => () => h('span', attrs, slots.default?.()),
  });
  const IconButtonStub = defineComponent({
    props: ['label', 'tooltip', 'size'],
    setup(props, { slots, attrs, expose }) {
      const el = ref<HTMLButtonElement | null>(null);
      expose({ el });
      return () =>
        h(
          'button',
          {
            ref: el,
            type: 'button',
            class: 'ui-icon-button',
            'aria-label': props.label,
            ...attrs,
          },
          slots.default?.(),
        );
    },
  });
  const MenuStub = defineComponent({
    setup(_, { slots, attrs, expose }) {
      const el = ref<HTMLDivElement | null>(null);
      expose({ el });
      return () => h('div', { ref: el, role: 'menu', ...attrs }, slots.default?.());
    },
  });
  const MenuItemStub = defineComponent({
    props: ['disabled', 'size'],
    setup(props, { slots, attrs }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            class: 'ui-menu-item',
            disabled: props.disabled || undefined,
            ...attrs,
          },
          slots.default?.(),
        );
    },
  });
  return {
    Favicon: passthrough,
    Icon: passthrough,
    IconButton: IconButtonStub,
    Kbd: passthrough,
    Menu: MenuStub,
    MenuItem: MenuItemStub,
    Spinner: passthrough,
    Tooltip: passthrough,
  };
});

let app: App | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = '';
});

function mountBar(onAdd = vi.fn()): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(PanelTabBar, {
        tabs: [
          { id: 'b1', type: 'browser', title: 'Docs', payload: { browserId: 'br-1' } },
          { id: 'b2', type: 'browser', title: 'Preview', payload: { browserId: 'br-2' } },
        ],
        activeTabId: 'b2',
        expanded: false,
        visible: true,
        canExpand: true,
        canOpenDiff: true,
        canOpenFiles: true,
        canOpenTerm: true,
        canOpenBrowser: true,
        canForkBrowser: true,
        browserStates: {},
        canOpenBtw: false,
        onAdd,
      }),
  });
  app.use(
    createI18n({
      legacy: false,
      locale: 'zh',
      missingWarn: false,
      fallbackWarn: false,
      messages: { zh: { panel: zhPanel } },
    }),
  );
  app.mount(host);
  return host;
}

describe('PanelTabBar inline new-tab button', () => {
  it('places the new-tab button inside .ptb-tabs immediately after the last .ptb-tab and before .ptb-drag-fill', async () => {
    const host = mountBar();
    await nextTick();

    const tabsContainer = host.querySelector<HTMLElement>('.ptb-tabs')!;
    const tailContainer = host.querySelector<HTMLElement>('.ptb-tail')!;
    const tabNodes = [...tabsContainer.querySelectorAll<HTMLElement>('.ptb-tab')];
    const addWrapper = tabsContainer.querySelector<HTMLElement>('.ptb-add');
    const dragFill = tabsContainer.querySelector<HTMLElement>('.ptb-drag-fill');

    expect(tabNodes).toHaveLength(2);
    expect(addWrapper).not.toBeNull();
    expect(dragFill).not.toBeNull();
    expect(tabNodes[1]!.nextElementSibling).toBe(addWrapper);
    expect(addWrapper!.nextElementSibling).toBe(dragFill);

    const newTabBtn = addWrapper!.querySelector<HTMLButtonElement>(`button[aria-label="${zhPanel.newTab}"]`);
    expect(newTabBtn).not.toBeNull();
    expect(tailContainer.querySelector(`button[aria-label="${zhPanel.newTab}"]`)).toBeNull();
    expect(tailContainer.querySelector(`button[aria-label="${zhPanel.expand}"]`)).not.toBeNull();
    expect(tailContainer.querySelector(`button[aria-label="${zhPanel.hide}"]`)).not.toBeNull();
  });

  it('anchors the add-tab menu beneath the inline + button with right-edge clamping and supports keyboard navigation', async () => {
    const onAdd = vi.fn();
    const host = mountBar(onAdd);
    await nextTick();

    const bar = host.querySelector<HTMLElement>('.panel-tab-bar')!;
    const newTabBtn = host.querySelector<HTMLButtonElement>(`.ptb-add button[aria-label="${zhPanel.newTab}"]`)!;

    bar.getBoundingClientRect = () => new DOMRect(100, 20, 600, 44);
    newTabBtn.getBoundingClientRect = () => new DOMRect(310, 28, 28, 28);

    newTabBtn.click();
    await nextTick();
    await nextTick();

    let menu = host.querySelector<HTMLElement>('.panel-add-menu');
    expect(menu).not.toBeNull();
    expect(menu!.style.left).toBe('210px');
    expect(menu!.style.right).toBe('auto');

    newTabBtn.click();
    await nextTick();
    expect(host.querySelector('.panel-add-menu')).toBeNull();

    newTabBtn.getBoundingClientRect = () => new DOMRect(660, 28, 28, 28);
    newTabBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await nextTick();
    await nextTick();

    menu = host.querySelector<HTMLElement>('.panel-add-menu');
    expect(menu).not.toBeNull();
    expect(menu!.style.left).toBe('372px');

    const items = [...menu!.querySelectorAll<HTMLButtonElement>('.ui-menu-item:not(:disabled)')];
    expect(items.length).toBeGreaterThan(1);
    expect(document.activeElement).toBe(items[0]);

    menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[1]);

    menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[0]);

    items[0]!.click();
    await nextTick();
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.panel-add-menu')).toBeNull();
  });
});
