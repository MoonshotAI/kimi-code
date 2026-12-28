// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computed, createApp, h, nextTick, reactive, ref, type App } from 'vue';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import { getIcon, type IconName } from '../../src/renderer/ui/icons/icons';
import type {
  PluginsShelfState,
  PluginViewModel,
} from '../../src/renderer/client/composables';
import type { UiPluginSessionCardEntry } from '../../src/renderer/client/plugins';

const fakes = vi.hoisted(() => ({
  sessionCards: [] as UiPluginSessionCardEntry[],
  shelfState: null as unknown as PluginsShelfState,
  rows: [] as PluginViewModel[],
}));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    openPluginSettings: vi.fn(),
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
      sessionCards: computed(() => fakes.sessionCards),
      pages: computed(() => []),
      activePluginPageKey: ref<string | null>(null),
      closePluginPage: vi.fn(),
      canMovePageOrder: vi.fn(() => false),
      movePageOrder: vi.fn(),
      triggerSessionCardAction: vi.fn(),
      triggerSessionCardToggle: vi.fn(),
      ensureSessionCardFrame: vi.fn(),
      teardownSessionCardFrame: vi.fn(),
      registerSessionCardIframeWindow: vi.fn(),
      requestPermissionApproval: vi.fn(async () => true),
    }),
  };
});

import SessionInfoPluginCards from '../../src/renderer/features/plugins/SessionInfoPluginCards.vue';

const cardSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../src/renderer/features/plugins/SessionInfoPluginCards.vue',
  ),
  'utf8',
);

const styles = document.createElement('style');
const rootVars: Array<[string, string]> = [
  ['--icon-button-sm', '26px'],
  ['--space-1', '4px'],
  ['--space-1-5', '6px'],
  ['--space-2', '8px'],
  ['--space-3', '12px'],
  ['--space-4', '16px'],
  ['--space-05', '2px'],
];

beforeAll(() => {
  const css = Array.from(
    cardSource.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g),
    (match) => match[1],
  ).join('\n');
  styles.textContent = css;
  document.head.append(styles);
  for (const [key, value] of rootVars) {
    document.documentElement.style.setProperty(key, value);
  }
});

let app: App | null = null;
let host: HTMLDivElement | null = null;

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

async function mountCard(): Promise<HTMLButtonElement> {
  fakes.sessionCards = [
    {
      key: 'team-quota:quota',
      pluginId: 'team-quota',
      id: 'quota',
      title: 'Team Quota',
      order: 5,
      collapsed: false,
      summaryText: 'Used 39% · Budget 58%',
      summaryTone: 'success',
      data: null,
    },
  ];
  fakes.shelfState = reactive({
    entries: [],
    installed: [],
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

  const btn = host.querySelector<HTMLButtonElement>('.sipc-more');
  expect(btn).not.toBeNull();
  return btn!;
}

describe('SessionInfoPluginCards more-menu slot layout stability', () => {
  it('keeps a fixed button slot width in CSS and only toggles opacity/pointer-events on hover, focus, or menu open', () => {
    const baseRule = cardSource.match(/\.sipc-more\s*\{([^}]*)\}/);
    expect(baseRule).not.toBeNull();
    const baseBody = baseRule![1];
    expect(baseBody).toMatch(/width:\s*var\(--icon-button-sm\)/);
    expect(baseBody).not.toMatch(/width:\s*0(?:\D|$)/);
    expect(baseBody).not.toMatch(/overflow:\s*hidden/);
    expect(baseBody).not.toMatch(/display:\s*none/);
    expect(baseBody).not.toMatch(/visibility:\s*hidden/);

    const activeRule = cardSource.match(
      /\.sipc-head-row:hover\s+\.sipc-more,\s*\.sipc-head-row:focus-within\s+\.sipc-more,\s*\.sipc-head-row\.is-menu-open\s+\.sipc-more\s*\{([^}]*)\}/,
    );
    expect(activeRule).not.toBeNull();
    const activeBody = activeRule![1];
    expect(activeBody).toMatch(/opacity:\s*1/);
    expect(activeBody).toMatch(/pointer-events:\s*auto/);
    for (const geometryProp of ['width', 'min-width', 'max-width', 'margin', 'padding', 'flex', 'flex-basis', 'gap']) {
      expect(activeBody).not.toMatch(new RegExp(`(?:^|[;\\s])${geometryProp}\\s*:`));
    }
  });

  it('keeps computed button width and focusability constant across closed, menu-open, menu-closed, and focus states', async () => {
    const btn = await mountCard();
    const header = host!.querySelector<HTMLElement>('.sipc-head-row')!;

    const initialStyle = getComputedStyle(btn);
    const reservedWidth = initialStyle.width;
    expect(reservedWidth).not.toBe('0px');
    expect(initialStyle.display).not.toBe('none');
    expect(initialStyle.visibility).not.toBe('hidden');
    expect(btn.getAttribute('aria-expanded')).toBe('false');

    btn.click();
    await settle();
    expect(document.querySelector('[data-testid="plugin-quick-menu"]')).not.toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(header.classList.contains('is-menu-open')).toBe(true);
    expect(getComputedStyle(btn).width).toBe(reservedWidth);
    expect(getComputedStyle(btn).opacity).toBe('1');

    btn.click();
    await settle();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(header.classList.contains('is-menu-open')).toBe(false);
    expect(getComputedStyle(btn).width).toBe(reservedWidth);

    btn.focus();
    await settle();
    expect(document.activeElement).toBe(btn);
    expect(getComputedStyle(btn).width).toBe(reservedWidth);
    btn.click();
    await settle();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(getComputedStyle(btn).width).toBe(reservedWidth);
  });
});
