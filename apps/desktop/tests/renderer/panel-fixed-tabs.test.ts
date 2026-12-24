// @vitest-environment jsdom
vi.mock('@moonshot-ai/app-components', async () => ({ PanelContextMenu: (await import('../../../../packages/app-components/src/panel/PanelContextMenu.vue')).default, PanelTabLabel: (await import('../../../../packages/app-components/src/panel/PanelTabLabel.vue')).default }));
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import PanelTabBar from '../../src/renderer/components/panel/PanelTabBar.vue';
import { BrowserPageControlKey, type BrowserPageControl } from '../../src/renderer/components/browser/pageControl';
import { panelTabContextItems } from '../../src/renderer/lib/panelTabContextMenu';
import { browserTabMenuItems } from '../../src/renderer/lib/browserTabMenu';

vi.mock('../../src/renderer/composables/useShortcuts', () => ({ resolvedBindingKeys: () => [] }));
vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({ registerBrowserOverlayMenu: () => ({ available: false, dispose() {}, close() {} }) }));
vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({ tabs: ref([]), panelTabOf: () => undefined }),
}));
vi.mock('@moonshot-ai/app-ui', () => {
  const passthrough = defineComponent({ setup: (_, { slots, attrs }) => () => h('span', attrs, slots.default?.()) });
  const icon = defineComponent({ props: ['name'], setup: (props) => () => h('i', { 'data-icon': props.name }) });
  const button = defineComponent({ props: ['label'], setup: (props, { slots, expose }) => { expose({ el: null }); return () => h('button', { 'aria-label': props.label }, slots.default?.()); } });
  return { Favicon: passthrough, Icon: icon, IconButton: button, Kbd: passthrough, Menu: passthrough, MenuItem: passthrough, Spinner: passthrough, Tooltip: passthrough };
});

let app: App | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; });

const fixed = [
  { id: 'project-threads', type: 'project-threads', title: 'Threads' },
  { id: 'project-details', type: 'project-details', title: 'Details' },
];
const changes = { id: 'changes', type: 'diff', title: 'Changes' };
const files = { id: 'files', type: 'files', title: 'Files' };

function mount(props: Record<string, unknown>, control?: BrowserPageControl) {
  const on = { onActivate: vi.fn(), onMove: vi.fn(), onClose: vi.fn() };
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(PanelTabBar as never, {
    tabs: [], activeTabId: null, expanded: false, visible: true, canExpand: true, canOpenDiff: true, canOpenFiles: true,
    canOpenTerm: true, canOpenBrowser: true, canForkBrowser: false, browserStates: {}, canOpenBtw: false, ...on, ...props,
  }) });
  app.use(createKimiI18n({ locale: 'en' }));
  if (control) app.provide(BrowserPageControlKey, { stateOf: () => control, takeOver() {}, handBack() {} });
  app.mount(host);
  return { host, on };
}

describe('the fixed Threads and Details', () => {
  it('are plain text before the tabs, without a close button, and are not tabs', () => {
    const { host, on } = mount({ tabs: [...fixed, changes], activeTabId: 'project-threads' });
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.ptb-fixed-tab')];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Threads', 'Details']);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    expect(host.querySelectorAll('.ptb-tab')).toHaveLength(1);
    expect(host.querySelectorAll('.ptb-x')).toHaveLength(1);
    buttons[1]!.click();
    expect(on.onActivate).toHaveBeenCalledWith('project-details');
  });

  it('show the rule only when another tab follows', () => {
    expect(mount({ tabs: fixed, activeTabId: 'project-threads' }).host.querySelector('.ptb-fixed-rule')).toBeNull();
    app?.unmount();
    expect(mount({ tabs: [...fixed, changes], activeTabId: 'changes' }).host.querySelector('.ptb-fixed-rule')).not.toBeNull();
  });

  it('offer Expand only while an ordinary tab is open', () => {
    expect(mount({ tabs: [...fixed, changes], activeTabId: 'project-details' }).host.querySelector('[aria-label="Expand panel"]')).toBeNull();
    app?.unmount();
    expect(mount({ tabs: [...fixed, changes], activeTabId: 'changes' }).host.querySelector('[aria-label="Expand panel"]')).not.toBeNull();
  });

  it('stay in front when a tab is moved with the keyboard', () => {
    const { host, on } = mount({ tabs: [...fixed, changes, files], activeTabId: 'files' });
    host.querySelector('[data-tab-id="files"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    expect(on.onMove).toHaveBeenCalledWith('files', 2);
  });

  it('leave Side Chat, which projects do not have, out of the + menu', async () => {
    const menuOf = async (tabs: unknown[]) => {
      const { host } = mount({ tabs, activeTabId: null });
      host.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click();
      await nextTick();
      const text = host.querySelector('.panel-add-menu')!.textContent!;
      app?.unmount();
      return text;
    };
    expect(await menuOf(fixed)).not.toContain('Side Chat');
    expect(await menuOf([])).toContain('Side Chat');
  });

  it('are absent in an ordinary session, whose tabs keep their indexes', () => {
    const { host, on } = mount({ tabs: [changes, files], activeTabId: 'files' });
    expect(host.querySelector('.ptb-fixed')).toBeNull();
    expect(host.querySelector('.has-fixed')).toBeNull();
    host.querySelector('[data-tab-id="files"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    expect(on.onMove).toHaveBeenCalledWith('files', 0);
  });
});

it.each([
  ['thread', 'robot', 'Fix checkout tests is using this page'],
  ['user', 'hand', 'You are in control of this page'],
] as const)('marks a browser page that the %s controls', async (control, icon, label) => {
  const { host } = mount(
    { tabs: [...fixed, { id: 'page', type: 'browser', title: 'Checkout', payload: { browserId: 'b1' } }], activeTabId: 'page' },
    { agentId: 't1', threadTitle: 'Fix checkout tests', control, refusals: 0 },
  );
  await nextTick();
  const mark = host.querySelector('.ptb-control')!;
  expect(mark.getAttribute('aria-label')).toBe(label);
  expect(mark.querySelector('i')?.dataset.icon).toBe(icon);
});

it('has no way to pin a tab', () => {
  const t = (key: string) => key;
  const ids = [
    ...panelTabContextItems(t, { index: 0, count: 2 }).map((item) => item.id),
    ...browserTabMenuItems(t, { canOpen: true, canFork: true, hasUrl: true, hasWebUrl: true, canCopyUrl: true, muted: false, index: 0, count: 2 }).flatMap((item) => (item.kind === 'item' ? [item.id] : [])),
  ];
  expect(ids).not.toContain('pin');
  expect(ids).not.toContain('unpin');
});
