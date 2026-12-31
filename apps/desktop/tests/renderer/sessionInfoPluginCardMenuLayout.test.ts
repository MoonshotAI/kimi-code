// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type {
  PluginsShelfState,
  PluginViewModel,
} from '../../src/renderer/client/composables';
import type { UiPluginSessionCardEntry } from '../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  sessionCards: null as unknown as Ref<UiPluginSessionCardEntry[]>,
  shelfState: null as unknown as PluginsShelfState,
  rows: [] as PluginViewModel[],
  triggerSessionCardAction: vi.fn(),
  openPluginSettings: vi.fn(),
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    openPluginSettings: fakes.openPluginSettings,
    openAllPluginsManager: vi.fn(),
    usePlugins: () => ({
      state: fakes.shelfState,
      rows: computed(() => fakes.rows),
      remove: vi.fn(async () => undefined),
      setEnabled: vi.fn(async () => undefined),
      busyKey: (id: string, action: string) => `${id}:${action}`,
    }),
  };
});

vi.mock('../../src/renderer/client/plugins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/plugins')>();
  return {
    ...actual,
    doesPluginNeedPermissionApproval: () => false,
    openPluginDebugWindow: vi.fn(async () => ({ opened: true })),
    reloadPluginSandbox: vi.fn(async () => true),
    requestPluginPermissionApproval: vi.fn(async () => true),
    useUiPlugins: () => ({
      sessionCards: computed(() => fakes.sessionCards?.value ?? []),
      pages: computed(() => []),
      activePluginPageKey: ref<string | null>(null),
      closePluginPage: vi.fn(),
      canMovePageOrder: vi.fn(() => false),
      movePageOrder: vi.fn(),
      triggerSessionCardAction: fakes.triggerSessionCardAction,
      triggerSessionCardToggle: vi.fn(),
      ensureSessionCardFrame: vi.fn(),
      teardownSessionCardFrame: vi.fn(),
      registerSessionCardIframeWindow: vi.fn(),
      requestPermissionApproval: vi.fn(async () => true),
    }),
  };
});

import SessionInfoPluginCards from '../../src/renderer/features/plugins/SessionInfoPluginCards.vue';

let app: App | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  await nextTick();
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function mountCards(cards: UiPluginSessionCardEntry[]): Promise<HTMLDivElement> {
  fakes.sessionCards = ref(cards);
  fakes.shelfState = reactive({
    entries: [],
    installed: [{ id: 'team-quota', displayName: 'Team Quota', version: '1.0.0', enabled: true, state: 'ok' }],
    capabilities: [],
    uiPluginsEnabled: true,
    loaded: true,
    loading: false,
    error: null,
    catalogError: null,
    unsupported: false,
    capabilitiesUnsupported: false,
    capabilitiesLoadFailed: false,
    busy: {},
    rowErrors: {},
  } as unknown as PluginsShelfState);
  fakes.rows = [];

  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(SessionInfoPluginCards, {}),
  });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await settle();
  return host;
}

describe('SessionInfoPluginCards native header, context menu, and monochrome actions', () => {
  it('omits .sipc-more, keeps chevron rightmost, and opens quick menu via right-click or Shift+F10', async () => {
    const el = await mountCards([
      {
        key: 'team-quota:quota',
        pluginId: 'team-quota',
        id: 'quota',
        title: 'Team Quota',
        order: 5,
        collapsed: false,
        summaryText: 'Used 39%',
        summaryTone: 'success',
        frameSrc: 'http://127.0.0.1:4173/api/v1/plugin-assets/tok/_runtime/host.html?mode=sessionCard&cardId=quota',
        data: null,
      },
    ]);

    const headerRow = el.querySelector<HTMLElement>('.sipc-head-row')!;
    const headingBtn = headerRow.querySelector<HTMLButtonElement>('.sipc-heading.si-heading')!;
    expect(headingBtn).not.toBeNull();
    expect(headerRow.querySelector('.sipc-more')).toBeNull();
    expect(headerRow.querySelector('.sipc-head-actions')).toBeNull();
    expect(headerRow.lastElementChild?.classList.contains('sipc-chevron')).toBe(true);
    expect(el.querySelector('iframe.sipc-frame')).not.toBeNull();

    headerRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 40 }));
    await settle();
    document.querySelector<HTMLButtonElement>('[data-testid="plugin-quick-action-settings"]')?.click();
    await settle();
    expect(fakes.openPluginSettings).toHaveBeenCalledExactlyOnceWith('team-quota');

    headingBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('[data-testid="plugin-quick-menu"]')).not.toBeNull();
  });

  it('renders monochrome SVG mask-image, built-in icons, and loading/disabled states without toggling collapse', async () => {
    const el = await mountCards([
      {
        key: 'team-quota:quota',
        pluginId: 'team-quota',
        id: 'quota',
        title: 'Team Quota',
        order: 5,
        collapsed: false,
        headerActions: [
          { id: 'sync', iconUrl: '/api/v1/plugin-assets/tok/team-quota/icons/sync.svg?v=1', title: 'Sync quota', targetId: 'header:quota:sync' },
          { id: 'open', iconName: 'external-link', title: 'Open details', targetId: 'header:quota:open' },
        ],
        frameSrc: 'http://127.0.0.1:4173/api/v1/plugin-assets/tok/_runtime/host.html?mode=sessionCard&cardId=quota',
        data: null,
      },
    ]);

    const headerRow = el.querySelector<HTMLElement>('.sipc-head-row')!;
    const headingBtn = headerRow.querySelector<HTMLButtonElement>('.sipc-heading')!;
    const btns = headerRow.querySelectorAll<HTMLButtonElement>('button.sipc-head-action');
    expect(btns).toHaveLength(2);
    expect(btns[0]!.querySelector('img')).toBeNull();
    expect(btns[0]!.querySelector<HTMLElement>('.sipc-head-action-mask')?.getAttribute('style')).toContain('mask-image: url("/api/v1/plugin-assets/tok/team-quota/icons/sync.svg?v=1")');
    expect(btns[1]!.querySelector('svg.kw-icon')).not.toBeNull();

    btns[0]!.click();
    await settle();
    expect(fakes.triggerSessionCardAction).toHaveBeenCalledExactlyOnceWith('team-quota', 'header:quota:sync');
    expect(headingBtn.getAttribute('aria-expanded')).toBe('true');

    fakes.sessionCards.value = [{
      ...fakes.sessionCards.value[0]!,
      headerActions: [
        { id: 'sync', iconName: 'refresh', title: 'Syncing', loading: true, targetId: 'header:quota:sync' },
        { id: 'open', iconName: 'external-link', title: 'Disabled', disabled: true, targetId: 'header:quota:open' },
      ],
    }];
    await settle();

    fakes.triggerSessionCardAction.mockClear();
    const updatedBtns = el.querySelectorAll<HTMLButtonElement>('button.sipc-head-action');
    expect(updatedBtns[0]!.querySelector('.ui-spinner')).not.toBeNull();
    expect(updatedBtns[1]!.disabled).toBe(true);
    updatedBtns[0]!.click();
    updatedBtns[1]!.click();
    await settle();
    expect(fakes.triggerSessionCardAction).not.toHaveBeenCalled();
    expect(headingBtn.getAttribute('aria-expanded')).toBe('true');
  });
});
