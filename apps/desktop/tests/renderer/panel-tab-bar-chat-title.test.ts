// @vitest-environment jsdom
vi.mock('@moonshot-ai/app-components', async () => ({ PanelContextMenu: (await import('../../../../packages/app-components/src/panel/PanelContextMenu.vue')).default, PanelTabLabel: (await import('../../../../packages/app-components/src/panel/PanelTabLabel.vue')).default }));
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, type App } from 'vue';
import { createI18n } from 'vue-i18n';
import PanelTabBar from '../../src/renderer/components/panel/PanelTabBar.vue';

vi.mock('../../src/renderer/composables/useShortcuts', () => ({ resolvedBindingKeys: () => [] }));
vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({ registerBrowserOverlayMenu: () => ({ available: false, dispose() {}, close() {} }) }));
vi.mock('@moonshot-ai/app-ui', () => {
  const passthrough = defineComponent({ setup: (_, { slots, attrs }) => () => h('span', attrs, slots.default?.()) });
  return { Icon: passthrough, IconButton: passthrough, Kbd: passthrough, Menu: passthrough, MenuItem: passthrough, Spinner: passthrough, Tooltip: passthrough };
});

let app: App | null = null;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

async function mountTabBar(initial: { expanded: boolean; chatTitle?: string }) {
  const toggleExpanded = vi.fn();
  const props = reactive({ ...initial });
  app = createApp({
    render: () => h(PanelTabBar, {
      ...props, tabs: [{ id: 'page', type: 'browser', title: 'Google', payload: { browserId: 'page' } }], activeTabId: 'page',
      visible: true, canExpand: true, canOpenDiff: false, canOpenFiles: false, canOpenTerm: false,
      canOpenBrowser: true, canForkBrowser: false, browserStates: {}, canOpenBtw: false, onToggleExpanded: toggleExpanded,
    }),
  });
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: { panel: { backToChat: 'Back to chat' } } } }));
  app.mount(host);
  await nextTick();
  return { props, toggleExpanded };
}

it('shows the chat title before the tabs only while the panel is expanded', async () => {
  const { props } = await mountTabBar({ expanded: true, chatTitle: 'Recap project status' });

  const crumb = host.querySelector('.ptb-chat');
  expect(crumb?.textContent).toContain('Recap project status');
  expect(crumb?.nextElementSibling?.classList.contains('ptb-tabs')).toBe(true);
  expect(crumb?.querySelector('.ptb-chat-caret')).not.toBeNull();

  props.expanded = false;
  await nextTick();
  expect(host.querySelector('.ptb-chat')).toBeNull();
});

it('hides the chat title when there is no title to show', async () => {
  await mountTabBar({ expanded: true });

  expect(host.querySelector('.ptb-chat')).toBeNull();
});

it('restores the panel when the chat title is clicked', async () => {
  const { toggleExpanded } = await mountTabBar({ expanded: true, chatTitle: 'Recap project status' });

  const button = host.querySelector<HTMLButtonElement>('.ptb-chat-main');
  expect(button?.getAttribute('aria-label')).toBe('Back to chat: Recap project status');
  button?.click();

  expect(toggleExpanded).toHaveBeenCalledOnce();
});
