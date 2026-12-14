// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, toValue, type App, type MaybeRefOrGetter } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { getIcon, type IconName } from '@moonshot-ai/app-ui/icons';
import type {
  AppPluginMarketplaceEntry,
  AppPluginOrigin,
  AppPluginSummary,
} from '@moonshot-ai/app-core/api';
import {
  usePlugins,
  useSkills,
  useMcpAuthorization,
  type McpAuthorizationViewState,
  type PluginsShelfState,
  type PluginViewModel,
} from '@moonshot-ai/app-client/composables';

const fakes = vi.hoisted(() => ({
  current: null as unknown as ReturnType<typeof usePlugins>,
  skills: null as unknown as ReturnType<typeof useSkills>,
  authorization: null as unknown as ReturnType<typeof useMcpAuthorization>,
  isMacosDesktop: false,
  refreshMembership: vi.fn(),
  openUpgrade: vi.fn(),
  openLogin: vi.fn(),
  track: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    usePlugins: (options?: { locale?: MaybeRefOrGetter<string> }) => {
      const locale = toValue(options?.locale) || 'en';
      if (!locale.startsWith('zh')) return fakes.current;
      const localize = (item: PluginViewModel): PluginViewModel => {
        const zh = item.catalogEntry?.locale?.['zh'] as { displayName?: string; shortDescription?: string } | undefined;
        if (!zh) return item;
        return {
          ...item,
          displayName: zh.displayName ?? item.displayName,
          shortDescription: zh.shortDescription ?? item.shortDescription,
        };
      };
      const rows = computed(() => fakes.current.rows.value.map(localize));
      const marketplaceRows = computed(() =>
        rows.value.filter((item) => item.catalogEntry !== undefined || item.capability !== undefined),
      );
      const installedRows = computed(() => rows.value.filter((item) => item.installedPlugin !== undefined));
      return {
        ...fakes.current,
        rows,
        marketplaceRows,
        officialRows: computed(() => marketplaceRows.value.filter((item) => item.official)),
        curatedRows: computed(() => marketplaceRows.value.filter((item) => !item.official)),
        installedRows,
        installedGroups: computed(() => ({
          custom: installedRows.value.filter((item) => item.installedPlugin?.managed !== true && item.installedPlugin?.origin !== 'marketplace'),
          managed: installedRows.value.filter((item) => item.installedPlugin?.managed === true),
          marketplace: installedRows.value.filter((item) => item.installedPlugin?.managed !== true && item.installedPlugin?.origin === 'marketplace'),
        })),
      };
    },
    useMcpAuthorization: () => fakes.authorization,
    useSkills: () => fakes.skills,
    useCodeMembership: () => ({
      signedIn: computed(() => membershipState.signedIn),
      hasCodeMembership: computed(() => membershipState.hasCodeMembership),
      refreshMembership: () => fakes.refreshMembership(),
      openLogin: (options?: { onSuccess?: () => void }) => fakes.openLogin(options),
    }),
  };
});

vi.mock('@moonshot-ai/app-client/contracts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/contracts')>();
  return {
    ...actual,
    track: (event: string, payload?: Record<string, unknown>) => fakes.track(event, payload),
  };
});

vi.mock('@moonshot-ai/app-core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-core/lib')>();
  return {
    ...actual,
    get isMacosDesktop() {
      return fakes.isMacosDesktop;
    },
    openUpgrade: (section?: 'pricing') => fakes.openUpgrade(section),
  };
});

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    connectEventsIfNeeded: vi.fn(),
    toast: (options: unknown, key?: number) => fakes.toast(options, key),
  };
});

import ExtensionsView from '../src/extensions/ExtensionsView.vue';

let authorization: ReturnType<typeof useMcpAuthorization>;

function makeAuthorization(): ReturnType<typeof useMcpAuthorization> {
  return {
    states: reactive<Record<string, McpAuthorizationViewState>>({}),
    refresh: vi.fn(async () => {}),
    refreshServers: vi.fn(async () => {}),
    authorize: vi.fn(async () => {}),
    authorizePlugin: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
  };
}

let app: App | null = null;
let host: HTMLDivElement;
let plugins: ReturnType<typeof usePlugins>;
let rowData: PluginViewModel[];
const membershipState = reactive({ signedIn: true, hasCodeMembership: true });

function entry(
  id: string,
  displayName: string,
  overrides: Partial<AppPluginMarketplaceEntry> = {},
): AppPluginMarketplaceEntry {
  return {
    id,
    tier: 'official',
    displayName,
    source: `${id}.zip`,
    ...overrides,
  };
}

function installed(
  id: string,
  origin: AppPluginOrigin,
  overrides: Partial<AppPluginSummary> = {},
): AppPluginSummary {
  return {
    id,
    displayName: id,
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'local-path',
    origin,
    installedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function row(
  id: string,
  overrides: Partial<PluginViewModel> = {},
): PluginViewModel {
  return {
    id,
    installId: id,
    capabilityRequired: false,
    capabilityUnavailable: false,
    cloudOnly: false,
    official: true,
    displayName: id,
    updateAvailable: false,
    ...overrides,
  };
}

function makeSkills(): ReturnType<typeof useSkills> {
  const entries = ref([]);
  return {
    entries,
    groups: computed(() => ({ custom: [], managed: [], plugin: [], builtin: [] })),
    loading: ref(false),
    loaded: ref(true),
    error: ref(null),
    busy: reactive({}),
    rowErrors: reactive({}),
    pluginDisabled: () => false,
    isPluginInstalled: () => undefined,
    refresh: vi.fn(async () => {}),
    setEnabled: vi.fn(async () => true),
  };
}

function makePlugins(rows: PluginViewModel[]): ReturnType<typeof usePlugins> {
  const state = reactive<PluginsShelfState>({
    entries: [],
    installed: [],
    capabilities: [],
    loaded: true,
    catalogLoaded: true,
    loading: false,
    error: null,
    catalogError: null,
    unsupported: false,
    capabilitiesUnsupported: false,
    capabilitiesLoadFailed: false,
    busy: {},
    rowErrors: {},
  });
  const allRows = computed(() => rows);
  const marketplaceRows = computed(() =>
    allRows.value.filter((item) => item.catalogEntry !== undefined || item.capability !== undefined),
  );
  const installedRows = computed(() =>
    allRows.value.filter((item) => item.installedPlugin !== undefined),
  );
  const installedGroup = (item: PluginViewModel): 'custom' | 'managed' | 'marketplace' => {
    if (item.installedPlugin?.managed === true) return 'managed';
    const origin = item.installedPlugin?.origin;
    if (origin === 'custom' || origin === 'marketplace') return origin;
    return item.catalogEntry === undefined ? 'custom' : 'marketplace';
  };
  return {
    state,
    rows: allRows,
    marketplaceRows,
    officialRows: computed(() => marketplaceRows.value.filter((item) => item.official)),
    curatedRows: computed(() => marketplaceRows.value.filter((item) => !item.official)),
    capabilityRows: computed(() => marketplaceRows.value.filter((item) => item.capabilityRequired)),
    installedRows,
    installedGroups: computed(() => ({
      custom: installedRows.value.filter((item) => installedGroup(item) === 'custom'),
      managed: installedRows.value.filter((item) => installedGroup(item) === 'managed'),
      marketplace: installedRows.value.filter((item) => installedGroup(item) === 'marketplace'),
    })),
    loadPluginCapabilities: vi.fn(async () => ({ skills: [], mcpServers: [] })),
    probeSupport: vi.fn(async () => {}),
    clearRowErrors: vi.fn(() => {
      state.rowErrors = {};
    }),
    refresh: vi.fn(async () => {}),
    reloadPlugins: vi.fn(async () => {}),
    refreshCapability: vi.fn(async (id: string) => state.capabilities.find((item) => item.id === id)),
    requestCapabilityPermissions: vi.fn(async (id: string) => ({
      failed: false as const,
      status: state.capabilities.find((item) => item.id === id),
    })),
    install: vi.fn(async () => 'installed' as const),
    installRow: vi.fn(async () => 'installed' as const),
    installSource: vi.fn(async (source: string) => {
      if (source === 'bad') {
        state.rowErrors.__custom__ = 'bad zip';
        return;
      }
      rows.push(row('custom-plugin', {
        installedPlugin: installed('custom-plugin', 'custom', { displayName: 'Custom plugin' }),
        displayName: 'Custom plugin',
        official: false,
      }));
    }),
    setupCapability: vi.fn(async () => 'installed' as const),
    remove: vi.fn(async () => {}),
    setEnabled: vi.fn(async () => {}),
    busyKey: (id: string, action: 'install' | 'remove' | 'toggle') => `${id}:${action}`,
  };
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  rowData = reactive<PluginViewModel[]>([]);
  fakes.isMacosDesktop = false;
  membershipState.signedIn = true;
  membershipState.hasCodeMembership = true;
  fakes.refreshMembership.mockReset();
  fakes.refreshMembership.mockResolvedValue(undefined);
  fakes.openUpgrade.mockReset();
  fakes.openLogin.mockReset();
  fakes.track.mockReset();
  fakes.toast.mockReset();
  localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
});

async function settle(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await nextTick();
}

async function hoverTooltipText(target: Element | null): Promise<string | undefined> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  try {
    document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    target?.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
    vi.advanceTimersByTime(200);
  } finally {
    vi.useRealTimers();
  }
  await settle();
  return document.querySelector('.ui-tip__bubble')?.textContent ?? undefined;
}

async function mountPanel(locale: 'en' | 'zh' = 'en'): Promise<void> {
  plugins = makePlugins(rowData);
  authorization = makeAuthorization();
  fakes.current = plugins;
  fakes.skills = makeSkills();
  fakes.authorization = authorization;
  app = createApp({ render: () => h(ExtensionsView) });
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
  app.mount(host);
  await settle();
}

function buttons(): HTMLButtonElement[] {
  return [...host.querySelectorAll<HTMLButtonElement>('button')];
}

function customDialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Add plugin"]',
  );
}

function clickButton(label: string): void {
  const button = buttons().find((candidate) => candidate.textContent?.trim().includes(label));
  expect(button, label).not.toBeUndefined();
  button!.click();
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}

async function submitSearch(input: HTMLInputElement, value: string): Promise<void> {
  await setInput(input, value);
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
}

async function openAddPluginDialog(label = 'Add plugin'): Promise<void> {
  host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
  await nextTick();
  clickButton(label);
  await nextTick();
}

describe('ExtensionsView', () => {
  it('renders managed plugins as read-only in the installed list and details', async () => {
    rowData.push(
      row('acme-org', {
        official: false,
        displayName: 'Acme Org',
        shortDescription: 'Organization standards',
        installedPlugin: installed('acme-org', 'custom', { displayName: 'Acme Org', managed: true }),
      }),
    );
    await mountPanel();
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    tabs[1]!.click();
    await settle();

    const pluginRow = host.querySelector<HTMLElement>('[data-plugin-row="acme-org"]')!;
    expect(pluginRow.textContent).toContain('Enterprise');
    expect(host.querySelector('[data-origin="managed"]')?.contains(pluginRow)).toBe(true);
    const sectionTitles = [...host.querySelectorAll<HTMLElement>('.pp-installed-section')]
      .filter((section) => section.style.display !== 'none')
      .map((section) => section.querySelector('.ext-group-title')?.textContent?.trim());
    expect(sectionTitles).toEqual(['Custom', 'Enterprise']);
    const toggle = host.querySelector<HTMLButtonElement>('.plugin-actions [role="switch"]');
    expect(toggle?.disabled).toBe(true);
    const moreActions = buttons().find((button) => button.getAttribute('aria-label') === 'More actions');
    expect(moreActions).toBeUndefined();
    expect(buttons().some((button) => button.textContent?.trim() === 'Update')).toBe(false);

    pluginRow.click();
    await settle();
    expect(host.querySelector('.plugin-details')?.textContent).toContain('Enterprise');
    expect(host.querySelector('.plugin-details__tagline')?.textContent?.trim()).toBe('Organization standards');
    const detailsToggle = host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions [role="switch"]');
    expect(detailsToggle?.disabled).toBe(true);
  });

  it('marks its root as a main column so the app grid keeps it in column 3 when the sidebar collapses', async () => {
    await mountPanel();
    const root = host.firstElementChild!;
    expect(root.classList.contains('ext-page')).toBe(true);
    expect(root.classList.contains('con')).toBe(true);
  });

  it('keeps the sticky header and list inside one shared scroll container', async () => {
    await mountPanel();
    const body = host.querySelector<HTMLElement>('.ext-body')!;
    const fixed = host.querySelector<HTMLElement>('.ext-fixed')!;
    const list = host.querySelector<HTMLElement>('.ext-scroll--list')!;

    expect(fixed.parentElement).toBe(body);
    expect(list.parentElement).toBe(body);
    expect(list.querySelector('.ext-fixed')).toBeNull();
    expect(body.classList.contains('scrolling')).toBe(false);

    body.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(body.classList.contains('scrolling')).toBe(true);
  });

  it('shows marketplace suggestions first and filters rows on Enter', async () => {
    rowData.push(
      row('vercel', {
        catalogEntry: entry('vercel', 'Vercel'),
        displayName: 'Vercel',
        shortDescription: 'Deploy applications',
        iconUrl: 'https://cdn.example.test/vercel.png',
      }),
      row('cloudbase', {
        catalogEntry: entry('cloudbase', 'CloudBase'),
        displayName: 'CloudBase',
        shortDescription: 'Cloud services',
      }),
      row('superpowers', {
        catalogEntry: entry('superpowers', 'Superpowers', { tier: 'curated' }),
        displayName: 'Superpowers',
        shortDescription: 'Extra skills',
        official: false,
      }),
    );
    await mountPanel();
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(3);
    expect(host.querySelector('.ext-fixed .ext-toolbar')).not.toBeNull();
    expect(host.querySelector('.ext-scroll--list .plugin-row')).not.toBeNull();

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(search, 'ver');
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(3);
    expect(host.querySelector('.ext-search__suggestion-title')?.textContent).toBe('Vercel');
    expect(host.querySelector('.ext-search__match')?.textContent).toBe('Ver');
    expect(host.querySelector<HTMLImageElement>('.ext-search__suggestion .plugin-icon__image')?.getAttribute('src')).toBe('https://cdn.example.test/vercel.png');
    expect(host.querySelector('.ext-search__menu')?.textContent).toContain('View all results');

    host.querySelector<HTMLButtonElement>('.ext-search__suggestion')!.click();
    await settle();
    expect(host.querySelector('.plugin-details__name')?.textContent).toBe('Vercel');
    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();

    const searchAfterBack = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(searchAfterBack, 'missing');
    expect(host.querySelector('.ext-search__menu')).toBeNull();

    await submitSearch(searchAfterBack, 'deploy');
    expect([...host.querySelectorAll('.plugin-row__name')].map((el) => el.textContent)).toEqual(['Vercel']);

    await submitSearch(searchAfterBack, 'super');
    expect([...host.querySelectorAll('.plugin-row__name')].map((el) => el.textContent)).toEqual(['Superpowers']);

    await submitSearch(searchAfterBack, 'missing');
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(0);
    expect(host.querySelector('.ext-search-empty__title')?.textContent).toBe('No plugins matching "missing"');
  });

  it('uses the active UI locale for marketplace, installed, and detail rows', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', {
        locale: { zh: { shortDescription: '部署前端应用' } },
      }),
      installedPlugin: installed('vercel', 'marketplace', { displayName: 'Vercel' }),
      displayName: 'Vercel',
      shortDescription: 'Deploy applications',
    }));
    await mountPanel('zh');

    expect(host.querySelector('.plugin-row__main')?.textContent).toContain('部署前端应用');

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await submitSearch(search, '部署');
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(1);
    await setInput(search, '');

    clickButton('Vercel');
    await settle();
    expect(host.querySelector('.plugin-details__tagline')?.textContent).toBe('部署前端应用');
    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="返回"]')!.click();
    await settle();

    clickButton('已安装');
    await settle();
    expect(host.querySelector('.plugin-row__main')?.textContent).toContain('部署前端应用');
  });

  it('keeps separate search queries for marketplace and installed views and filters both', async () => {
    rowData.push(
      row('vercel', {
        catalogEntry: entry('vercel', 'Vercel'),
        installedPlugin: installed('vercel', 'marketplace', { displayName: 'Vercel' }),
        displayName: 'Vercel',
        shortDescription: 'Deploy applications',
      }),
      row('cloudbase', {
        catalogEntry: entry('cloudbase', 'CloudBase'),
        installedPlugin: installed('cloudbase', 'marketplace', { displayName: 'CloudBase' }),
        displayName: 'CloudBase',
        shortDescription: 'Cloud services',
      }),
    );
    await mountPanel();
    const pageTabs = [...host.querySelectorAll<HTMLButtonElement>('.ext-page-tab')];
    expect(pageTabs.map((tab) => tab.textContent?.trim())).toEqual(['Marketplace', 'Installed']);
    const input = host.querySelector<HTMLInputElement>('.ext-search input')!;

    await submitSearch(input, 'vercel');
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(1);

    clickButton('Installed');
    await settle();
    expect(input.value).toBe('');
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(2);

    await submitSearch(input, 'cloud');
    expect([...host.querySelectorAll('.plugin-row__name')].map((el) => el.textContent)).toEqual(['CloudBase']);

    clickButton('Marketplace');
    await settle();
    expect(input.value).toBe('vercel');
    expect([...host.querySelectorAll('.plugin-row__name')].map((el) => el.textContent)).toEqual(['Vercel']);

    clickButton('Installed');
    await settle();
    expect(input.value).toBe('cloud');
  });

  it('separates short and long descriptions and falls back when an icon fails to load', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', {
        iconUrl: 'https://cdn.example.test/vercel.png',
        homepage: 'https://vercel.com',
      }),
      displayName: 'Vercel',
      shortDescription: 'Short text',
      longDescription: 'Long plugin introduction',
      iconUrl: 'https://cdn.example.test/vercel.png',
    }));
    await mountPanel();

    expect(host.querySelector('.plugin-row__main')?.textContent).toContain('Short text');
    expect(host.querySelector('.plugin-row__main')?.textContent).not.toContain('Long plugin introduction');
    const image = host.querySelector<HTMLImageElement>('.plugin-icon__image')!;
    expect(image).not.toBeNull();
    image.dispatchEvent(new Event('error'));
    await nextTick();
    expect(host.querySelector('.plugin-icon__image')).toBeNull();

    const rowButton = host.querySelector<HTMLButtonElement>('.plugin-row__main')!;
    rowButton.focus();
    rowButton.click();
    await settle();
    const backButton = host.querySelector<HTMLButtonElement>(
      '.plugin-details__header [aria-label="Back"]',
    )!;
    expect(document.activeElement).toBe(backButton);
    expect(host.querySelector('.plugin-details__tagline')?.textContent).toBe('Short text');
    expect(host.querySelector('.plugin-details__description')?.textContent).toBe('Long plugin introduction');
    expect(host.querySelector('.plugin-details')?.textContent).toContain('Official');
    expect(host.querySelector('.plugin-details')?.textContent).not.toContain('MCP server');

    backButton.click();
    await settle();
    expect(host.querySelector('.plugin-details')).toBeNull();
    expect(host.querySelector('.plugin-row')).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.plugin-row__main'));
    expect((document.activeElement as HTMLElement).dataset.pluginRow).toBe('vercel');
  });

  it('silences manifest diagnostics without hiding operation errors', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace', { hasErrors: true }),
      displayName: 'Vercel',
    }));
    await mountPanel();

    expect(host.querySelector('.plugin-status')).toBeNull();

    clickButton('Vercel');
    await settle();
    expect(host.querySelector('.plugin-status')).toBeNull();

    plugins.state.rowErrors.vercel = 'operation failed';
    await nextTick();
    expect(host.querySelector('.plugin-status__error')?.textContent).toBe('operation failed');
  });

  it('keeps official labeling for an installed capability without a catalog entry', async () => {
    rowData.push(row('kimi-browser-extension', {
      installedPlugin: installed('kimi-browser-extension', 'unknown'),
      capability: {
        id: 'kimi-webbridge',
        pluginId: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        description: 'Browser control',
        supported: true,
        state: 'ready',
        steps: [],
        install: { running: false },
      },
      displayName: 'Kimi Browser Extension',
    }));
    await mountPanel();

    clickButton('Kimi Browser Extension');
    await settle();

    expect(host.querySelector('.plugin-details')?.textContent).toContain('Official');
    expect(host.querySelector('.plugin-details')?.textContent).not.toContain('Custom');
    expect(host.querySelector('.plugin-details__badge--official')).not.toBeNull();
  });

  it('renders capability overrides and falls back to the MCP icon when its image fails', async () => {
    rowData.push(row('kimi-cu', {
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use'),
      installedPlugin: installed('kimi-cu', 'unknown'),
      displayName: 'Kimi Computer Use',
      shortDescription: 'Background GUI automation',
      longDescription: 'Full GUI automation introduction',
    }));
    await mountPanel();
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [{
        name: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'Short GUI usage guide',
      }],
      mcpServers: [{
        name: 'mac',
        displayName: 'Kimi Computer Use',
        description: 'Background GUI operations',
        iconUrl: 'https://cdn.example.test/kimi-cu.png',
        runtimeName: 'plugin-kimi-cu:mac',
        enabled: true,
        transport: 'stdio',
      }],
    });

    clickButton('Kimi Computer Use');
    await settle();

    const details = host.querySelector('.plugin-details');
    expect(host.querySelector('.plugin-details__header')?.textContent).toContain('Extensions / Marketplace / Kimi Computer Use');
    expect(details?.textContent).toContain('Official');
    expect(details?.textContent).toContain('Introduction');
    expect(details?.textContent).toContain('Full GUI automation introduction');
    expect(details?.textContent).toContain('MCP');
    expect(details?.textContent).toContain('Background GUI operations');
    expect(details?.textContent).toContain('Skills');
    expect(details?.textContent).toContain('Short GUI usage guide');
    const capabilityItems = details?.querySelectorAll('.plugin-capabilities__item');
    expect(capabilityItems?.[1]?.innerHTML).toContain('M16.5001 8.2002');
    expect(capabilityItems?.[0]?.querySelector('.plugin-capabilities__name')?.textContent).toBe('Kimi Computer Use');
    expect(capabilityItems?.[0]?.querySelector('.plugin-capabilities__description')?.textContent).toBe('Background GUI operations');
    expect(capabilityItems?.[1]?.querySelector('.plugin-capabilities__name')?.textContent).toBe('Kimi Computer Use');
    expect(capabilityItems?.[1]?.querySelector('.plugin-capabilities__description')?.textContent).toBe('Short GUI usage guide');
    const image = capabilityItems?.[0]?.querySelector<HTMLImageElement>('img');
    expect(image?.src).toBe('https://cdn.example.test/kimi-cu.png');
    image?.dispatchEvent(new Event('error'));
    await nextTick();
    expect(capabilityItems?.[0]?.querySelector('img')).toBeNull();
    expect(capabilityItems?.[0]?.innerHTML).toContain('M12.4745 3.09473');
    expect(details?.textContent).not.toContain('Other');
    expect(plugins.loadPluginCapabilities).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'kimi-cu' }),
      'marketplace',
    );
  });

  it('retries capability loading in place after a failure', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    vi.mocked(plugins.loadPluginCapabilities)
      .mockRejectedValueOnce(new Error('capabilities unavailable'))
      .mockResolvedValueOnce({
        skills: [{ name: 'vercel', description: 'Loaded capability' }],
        mcpServers: [],
      });
    clickButton('Vercel');
    await settle();
    expect(host.querySelector('.plugin-capabilities__error')?.textContent).toContain(
      'capabilities unavailable',
    );

    host.querySelector<HTMLButtonElement>('.plugin-capabilities__error button')!.click();
    await settle();

    expect(plugins.loadPluginCapabilities).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.plugin-capabilities')?.textContent).toContain('Loaded capability');
    expect(host.querySelector('.plugin-capabilities')?.textContent).not.toContain(
      'capabilities unavailable',
    );
  });

  it('omits the MCP description and transport when a description is missing', async () => {
    rowData.push(row('kimi-cu', {
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use'),
      installedPlugin: installed('kimi-cu', 'unknown'),
      displayName: 'Kimi Computer Use',
    }));
    await mountPanel();
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'mac',
        displayName: 'Kimi Computer Use',
        runtimeName: 'plugin-kimi-cu:mac',
        enabled: true,
        transport: 'stdio',
      }],
    });

    clickButton('Kimi Computer Use');
    await settle();

    const item = host.querySelector('.plugin-capabilities__item');
    expect(item?.querySelector('.plugin-capabilities__description')).toBeNull();
    expect(item?.textContent).not.toContain('stdio');
  });

  it('uses Installed as the breadcrumb parent for catalog plugins opened from installed view', async () => {
    rowData.push(row('cloudbase', {
      catalogEntry: entry('cloudbase', 'CloudBase'),
      installedPlugin: installed('cloudbase', 'marketplace'),
      displayName: 'CloudBase',
    }));
    await mountPanel();

    buttons().find((button) => button.textContent?.includes('Installed'))!.click();
    await nextTick();
    clickButton('CloudBase');
    await settle();

    expect(host.querySelector('.plugin-details__header')?.textContent).toBe('Extensions / Installed / CloudBase');

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    expect(host.querySelector('.ext-page-tab[aria-selected="true"]')?.textContent?.trim()).toBe('Installed');
  });

  it('keeps installed details selected when catalog rows change ids', async () => {
    const merged = row('vercel-catalog', {
      catalogEntry: entry('vercel-catalog', 'Vercel'),
      installedPlugin: installed('vercel-package', 'marketplace', { catalogId: 'vercel-catalog' }),
      displayName: 'Vercel',
    });
    rowData.push(merged);
    await mountPanel();
    clickButton('Installed');
    await nextTick();
    clickButton('Vercel');
    await settle();

    rowData[0] = row('vercel-package', {
      ...merged,
      id: 'vercel-package',
      installId: 'vercel-package',
      catalogEntry: undefined,
    });
    await settle();
    expect(host.querySelector('.plugin-details')).not.toBeNull();

    rowData[0] = merged;
    await settle();
    expect(host.querySelector('.plugin-details')).not.toBeNull();
  });

  it('closes removed marketplace details after settlement and focuses the installed tab', async () => {
    rowData.push(row('custom-plugin', {
      catalogEntry: entry('custom-plugin', 'Custom plugin'),
      installedPlugin: installed('custom-plugin', 'marketplace'),
      displayName: 'Custom plugin',
      official: false,
    }));
    await mountPanel();
    buttons().find((button) => button.textContent?.includes('Installed'))!.click();
    await nextTick();
    clickButton('Custom plugin');
    await settle();
    let finishRemoval!: () => void;
    vi.mocked(plugins.remove).mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finishRemoval = resolve;
      });
      rowData[0] = { ...rowData[0]!, installedPlugin: undefined };
    });

    host.querySelector<HTMLButtonElement>('.plugin-details [aria-label="More actions"]')!.click();
    await settle();
    [...host.querySelectorAll<HTMLButtonElement>('.plugin-details .plugin-actions__menu .ui-menu-item')].at(-1)!.click();
    await settle();
    expect(plugins.remove).not.toHaveBeenCalled();
    const confirmation = document.body.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Uninstall plugin"]',
    )!;
    expect(confirmation.textContent).toContain('Custom plugin');
    confirmation.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await nextTick();
    expect(plugins.remove).toHaveBeenCalledWith('custom-plugin');
    expect(host.querySelector('.plugin-details')).not.toBeNull();

    finishRemoval();
    await settle();

    expect(plugins.remove).toHaveBeenCalledWith('custom-plugin');
    expect(host.querySelector('.plugin-details')).toBeNull();
    const selectedTab = host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    expect(selectedTab.textContent?.trim()).toBe('Installed');
    expect(document.activeElement).toBe(selectedTab);
  });

  it('restores the more-actions trigger focus after a failed uninstall', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    clickButton('Vercel');
    await settle();
    const trigger = host.querySelector<HTMLButtonElement>('.plugin-details [aria-label="More actions"]')!;
    trigger.focus();
    trigger.click();
    await settle();
    [...host.querySelectorAll<HTMLButtonElement>('.plugin-details .plugin-actions__menu .ui-menu-item')].at(-1)!.click();
    await settle();
    plugins.state.rowErrors['vercel'] = 'network down';
    document.body.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await settle();

    expect(plugins.remove).toHaveBeenCalledWith('vercel');
    expect(host.querySelector('.plugin-details')).not.toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes marketplace details when the catalog entry disappears', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    clickButton('Vercel');
    await settle();
    expect(host.querySelector('.plugin-details')).not.toBeNull();

    rowData[0] = { ...rowData[0]!, catalogEntry: undefined };
    await settle();

    expect(host.querySelector('.plugin-details')).toBeNull();
    expect(host.querySelector('.ext-page-tab[aria-selected="true"]')?.textContent?.trim()).toBe('Marketplace');
  });

  it('shows a marketplace unavailable state with error details when the initial catalog load fails', async () => {
    await mountPanel('zh');
    plugins.state.catalogLoaded = false;
    plugins.state.catalogError = 'catalog offline';
    await settle();

    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('插件市场暂不可用');
    expect(host.textContent).not.toContain('没有找到插件');
    const detailTrigger = [...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')]
      .find((button) => button.textContent?.includes('查看错误信息'))!;
    expect(detailTrigger).toBeDefined();
    detailTrigger.click();
    await settle();
    expect(document.body.querySelector('.ui-dialog')?.textContent).toContain('catalog offline');
  });

  it('shows an inline add action in the custom group when only marketplace plugins are installed', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace', { displayName: 'Vercel' }),
      displayName: 'Vercel',
    }));
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    const custom = host.querySelector('[data-origin="custom"]');
    expect(custom?.textContent).toContain('还没有自定义插件，可以从 GitHub 或本地目录导入');
    const addButton = [...(custom?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      .find((button) => button.textContent?.trim() === '添加插件');
    expect(addButton).toBeDefined();
    addButton!.click();
    await settle();
    expect(document.body.querySelector('[role="dialog"][aria-label="添加插件"]')).not.toBeNull();
  });

  it('shows a refresh-failed toast when refresh cannot load capabilities and keeps the list', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    fakes.toast.mockClear();
    vi.mocked(plugins.refresh).mockImplementationOnce(async () => {
      plugins.state.catalogError = 'network down';
    });

    host.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click();
    await settle();

    expect(plugins.refresh).toHaveBeenCalledWith(true);
    expect(fakes.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        layout: 'bar',
        variant: 'danger',
        title: 'Failed to refresh',
        actions: [expect.objectContaining({ label: 'Retry' })],
      }),
      undefined,
    );
    expect(fakes.toast.mock.calls[0]![0]).not.toHaveProperty('message');
    expect(host.querySelectorAll('.plugin-row')).toHaveLength(1);

    vi.mocked(plugins.refresh).mockClear();
    const dismiss = vi.fn();
    const [toastOptions] = fakes.toast.mock.calls[0] as [{ actions?: { onClick: (ctx: { dismiss: () => void }) => void }[] }];
    toastOptions.actions?.[0]?.onClick({ dismiss });
    await settle();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(plugins.refresh).toHaveBeenCalledWith(true);
  });

  it('shows a success toast after refresh succeeds', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    fakes.toast.mockClear();

    host.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click();
    await settle();

    expect(plugins.refresh).toHaveBeenCalledWith(true);
    expect(fakes.toast).toHaveBeenCalledWith(
      expect.objectContaining({ layout: 'bar', variant: 'success', title: 'Refresh successful' }),
      undefined,
    );
  });

  it('shows updates through the row action and displays current and target versions in details', async () => {
    rowData.push(row('cloudbase', {
      catalogEntry: entry('cloudbase', 'CloudBase', { version: '2.0.0' }),
      installedPlugin: installed('cloudbase', 'marketplace', { version: '1.2.3' }),
      displayName: 'CloudBase',
      updateAvailable: true,
    }));
    await mountPanel();

    clickButton('Installed');
    await settle();
    expect(host.querySelector('.plugin-row__meta')).toBeNull();
    expect(host.querySelector('.plugin-row .plugin-actions .ui-button')?.textContent).toContain('Update');
    expect(host.querySelector('.plugin-row')?.textContent).not.toContain('2.0.0');
    clickButton('CloudBase');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('v1.2.3 → v2.0.0');
    const updateButton = details.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!;
    expect(updateButton.textContent).toContain('Update');
    expect(updateButton.disabled).toBe(false);
    vi.mocked(plugins.installRow).mockImplementationOnce(async () => {
      rowData[0]!.installedPlugin = installed('cloudbase', 'marketplace', { version: '2.0.0' });
      rowData[0]!.updateAvailable = false;
      return 'installed';
    });
    updateButton.click();
    await settle();
    expect(plugins.installRow).toHaveBeenCalledWith(rowData[0], { confirmStopProcesses: expect.any(Function) });
    expect(details.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('v2.0.0');

    host.querySelector<HTMLButtonElement>('.plugin-actions [aria-label="More actions"]')!.click();
    await settle();
    expect([...host.querySelectorAll('.plugin-actions__menu .ui-menu-item')].at(-1)?.textContent).toContain('Uninstall');
  });

  it('shows the catalog version tag in uninstalled marketplace details', async () => {
    rowData.push(row('datasource', {
      catalogEntry: entry('datasource', 'Datasource', { version: '1.0.0' }),
      displayName: 'Datasource',
    }));
    await mountPanel('zh');
    clickButton('Datasource');
    await settle();

    expect(host.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('v1.0.0');
  });

  it('renders marketplace and installed rows with only name and description without publisher or capability meta', async () => {
    const longDescription = 'A very long plugin description that should stay on a single line and truncate with an ellipsis instead of wrapping onto multiple lines';
    rowData.push(
      row('excel', {
        catalogEntry: entry('excel', 'Excel'),
        displayName: 'Excel',
        shortDescription: longDescription,
      }),
      row('cloudflare', {
        catalogEntry: entry('cloudflare', 'Cloudflare'),
        installedPlugin: installed('cloudflare', 'marketplace', {
          displayName: 'Cloudflare',
          skillCount: 1,
          mcpServerCount: 1,
          enabledMcpServerCount: 1,
        }),
        official: false,
        displayName: 'Cloudflare',
        shortDescription: 'Network and app deployment platform',
      }),
    );
    await mountPanel();

    const marketRows = [...host.querySelectorAll<HTMLElement>('.plugin-row')];
    expect(marketRows).toHaveLength(2);
    expect(marketRows[0]?.querySelector('.plugin-row__meta')).toBeNull();
    expect(marketRows[0]?.querySelector('.plugin-row__description')?.textContent).toBe(longDescription);
    expect(marketRows[0]?.textContent).not.toContain('Kimi Code Official');
    expect(marketRows[1]?.textContent).not.toContain('Community curated');
    expect(marketRows[1]?.textContent).not.toContain('1 skill');
    expect(marketRows[1]?.textContent).not.toContain('1 MCP');

    clickButton('Installed');
    await settle();
    const installedRow = host.querySelector<HTMLElement>('.plugin-row')!;
    expect(installedRow.querySelector('.plugin-row__meta')).toBeNull();
    expect(installedRow.querySelector('.plugin-row__description')?.textContent).toBe('Network and app deployment platform');
    expect(installedRow.textContent).not.toContain('1 skill');
    expect(installedRow.textContent).not.toContain('1 MCP');
  });

  it('surfaces broken plugins in an expandable issues card, row status, and detail issue banner', async () => {
    rowData.push(
      row('broken-scripts', {
        installedPlugin: installed('broken-scripts', 'custom', {
          displayName: 'broken-scripts',
          state: 'error',
          hasErrors: true,
          diagnostics: [{ severity: 'error', message: '"skills" path must start with "./"' }],
        }),
        official: false,
        displayName: 'broken-scripts',
      }),
      row('vercel', {
        installedPlugin: installed('vercel', 'marketplace', { displayName: 'Vercel' }),
        displayName: 'Vercel',
        shortDescription: 'Deploy applications',
      }),
    );
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    const cardHead = host.querySelector<HTMLButtonElement>('.plugin-issues-card__head')!;
    expect(cardHead.textContent).toContain('1 个插件加载失败');
    expect(host.querySelector('.plugin-issues-card__list')).toBeNull();

    const brokenRow = host.querySelector<HTMLElement>('[data-plugin-row="broken-scripts"]')!.closest('.plugin-row')!;
    expect(brokenRow.querySelector('.plugin-row__status-line')?.textContent).toBe('暂不可用');
    expect(brokenRow.querySelector<HTMLButtonElement>('.plugin-row__trailing button')?.textContent).toBe('查看原因');

    cardHead.click();
    await settle();
    expect(host.querySelector('.ext-error-line')?.textContent).toBe('"skills" path must start with "./"');
    [...host.querySelectorAll<HTMLButtonElement>('.plugin-issues-card__item button')]
      .find((button) => button.textContent?.trim() === '查看')!
      .click();
    await settle();

    expect(host.querySelector('.plugin-issue__title')?.textContent).toBe('插件加载失败');
    expect(host.querySelector('.ext-error-raw')).toBeNull();
    host.querySelector<HTMLButtonElement>('.plugin-issue__toggle')!.click();
    await settle();
    expect(host.querySelector('.ext-error-raw')?.textContent).toBe('"skills" path must start with "./"');

    [...host.querySelectorAll<HTMLButtonElement>('.plugin-issue__head button')]
      .find((button) => button.textContent?.trim() === '重新加载')!
      .click();
    await settle();
    expect(plugins.reloadPlugins).toHaveBeenCalledOnce();
  });

  it('shows marketplace and custom groups without an other section', async () => {
    rowData.push(
      row('custom', { installedPlugin: installed('custom', 'custom'), displayName: 'Custom' }),
      row('market', { installedPlugin: installed('market', 'marketplace'), displayName: 'Market' }),
      row('unknown', { installedPlugin: installed('unknown', 'unknown'), displayName: 'Unknown' }),
    );
    await mountPanel();

    const tab = buttons().find((button) => button.textContent?.includes('Installed'))!;
    tab.click();
    await nextTick();

    const sections = [...host.querySelectorAll<HTMLElement>('.pp-installed-section')]
      .filter((section) => section.style.display !== 'none');
    expect(sections.map((section) => section.dataset.origin)).toEqual(['custom', 'marketplace']);
    expect(sections[0]?.textContent).toContain('Custom');
    expect(sections[0]?.textContent).toContain('Unknown');
    expect(sections[0]?.querySelector('.plugin-row__description')).toBeNull();
    expect(sections[0]?.querySelector('.plugin-icon')?.innerHTML).toContain('M15.3128 3.17132');
    expect(sections[1]?.textContent).toContain('Plugin marketplace');
    expect(sections[1]?.textContent).toContain('Market');
  });

  it('opens custom install in a modal and restores focus on Escape', async () => {
    const parentKeydown = vi.fn();
    document.addEventListener('keydown', parentKeydown);
    try {
      await mountPanel();
      const trigger = host.querySelector<HTMLButtonElement>('.ext-add-btn')!;
      trigger.focus();
      await openAddPluginDialog();
      await settle();

      const dialog = customDialog();
      expect(dialog).not.toBeNull();
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(host.querySelector('.pp-custom-form')).toBeNull();
      const input = dialog?.querySelector<HTMLInputElement>('input');
      expect(document.activeElement).toBe(input);

      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();

      expect(customDialog()).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(parentKeydown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', parentKeydown);
    }
  });

  it('locks custom install modal dismissal while busy', async () => {
    const parentKeydown = vi.fn();
    document.addEventListener('keydown', parentKeydown);
    try {
      await mountPanel();
      await openAddPluginDialog();
      await settle();
      const dialog = customDialog()!;
      const cancel = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === 'Cancel')!;

      plugins.state.busy['__custom__:install'] = true;
      await nextTick();

      expect(dialog.querySelector('input')?.disabled).toBe(true);
      expect(dialog.querySelector('.ui-dialog__close')).toBeNull();
      expect(cancel.disabled).toBe(true);
      dialog.querySelector('input')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await settle();
      expect(customDialog()).not.toBeNull();
      expect(parentKeydown).not.toHaveBeenCalled();

      plugins.state.busy['__custom__:install'] = undefined;
      await nextTick();
      cancel.click();
      await settle();
      expect(customDialog()).toBeNull();
    } finally {
      document.removeEventListener('keydown', parentKeydown);
    }
  });

  it('switches to the custom group after a successful custom install', async () => {
    await mountPanel();
    await openAddPluginDialog();
    await settle();
    const dialog = customDialog()!;
    const input = dialog.querySelector<HTMLInputElement>('input')!;
    await setInput(input, 'https://example.test/custom.zip');

    dialog.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();

    expect(plugins.installSource).toHaveBeenCalledWith('https://example.test/custom.zip');
    expect(customDialog()).toBeNull();
    expect(host.querySelector('.ext-page-tab[aria-selected="true"]')?.textContent).toContain('Installed');
    expect(host.querySelector('[data-origin="custom"]')?.textContent).toContain('Custom plugin');
  });

  it('keeps custom install errors in the modal with expandable raw details', async () => {
    await mountPanel();
    await openAddPluginDialog();
    await settle();
    const dialog = customDialog()!;
    const input = dialog.querySelector<HTMLInputElement>('input')!;
    await setInput(input, 'bad');

    dialog.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();

    expect(customDialog()).not.toBeNull();
    expect(input.classList.contains('has-error')).toBe(true);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('Installation failed');
    expect(dialog.querySelector('.pp-custom-hint')).toBeNull();
    expect(dialog.querySelector('.pp-error-details')).toBeNull();

    const toggle = dialog.querySelector<HTMLButtonElement>('.pp-error-toggle')!;
    expect(toggle.textContent).toContain('Error details');
    toggle.click();
    await nextTick();
    expect(dialog.querySelector('.pp-error-details')?.textContent).toBe('bad zip');

    toggle.click();
    await nextTick();
    expect(dialog.querySelector('.pp-error-details')).toBeNull();
  });

  it('resets custom install input and error after the modal is closed and reopened', async () => {
    await mountPanel();
    await openAddPluginDialog();
    await settle();
    const input = customDialog()!.querySelector<HTMLInputElement>('input')!;
    await setInput(input, 'bad');
    customDialog()!.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();
    expect(customDialog()?.querySelector('[role="alert"]')).not.toBeNull();

    [...customDialog()!.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Cancel')!
      .click();
    await settle();

    await openAddPluginDialog();
    await settle();
    expect(customDialog()?.querySelector<HTMLInputElement>('input')?.value).toBe('');
    expect(customDialog()?.querySelector('[role="alert"]')).toBeNull();
    expect(customDialog()?.querySelector('.pp-custom-hint')).not.toBeNull();
  });

  it.each([
    {
      label: 'remote missing manifest',
      source: 'https://github.com/example/custom-plugin',
      raw: 'Cannot install plugin from https://github.com/example/custom-plugin: No manifest at kimi.plugin.json or .kimi-plugin/plugin.json',
      expected: '这个目录还不是可用的插件',
    },
    {
      label: 'local missing manifest',
      source: '/tmp/my-scripts',
      raw: 'Cannot install plugin at /tmp/my-scripts: No manifest at kimi.plugin.json or .kimi-plugin/plugin.json',
      expected: '这个目录还不是可用的插件',
    },
    {
      label: 'invalid manifest name',
      source: '/tmp/my-scripts',
      raw: 'Cannot install plugin at /tmp/my-scripts: "name" must match ^[a-z0-9-]+$ (got "Bad Name")',
      expected: '这个目录还不是可用的插件',
    },
    {
      label: 'corrupt zip archive',
      source: 'https://example.test/broken.zip',
      raw: 'Failed to open zip: End of central directory record signature not found',
      expected: '这个目录还不是可用的插件',
    },
    {
      label: 'github rate limit',
      source: 'https://github.com/team/kit',
      raw: 'Could not access `team/kit`: HTTP 429 Too Many Requests.',
      expected: '下载失败，请检查网络',
    },
    {
      label: 'download gateway error',
      source: 'https://example.test/pkg.zip',
      raw: 'Failed to download zip: HTTP 502 Bad Gateway',
      expected: '下载失败，请检查网络',
    },
    {
      label: 'daemon network failure',
      source: 'https://example.test/pkg.zip',
      raw: 'Network error calling POST /plugins',
      expected: '下载失败，请检查网络',
    },
    {
      label: 'connection timeout',
      source: 'https://example.test/pkg.zip',
      raw: 'Failed to download plugin package: fetch failed (connect ETIMEDOUT 110.242.68.4:443)',
      expected: '下载失败，请检查网络',
    },
    {
      label: 'disk full',
      source: '/tmp/my-scripts',
      raw: 'ENOSPC: no space left on device, write',
      expected: '安装失败',
    },
    {
      label: 'corrupt installed.json',
      source: '/tmp/my-scripts',
      raw: 'Plugin state failed to load: Failed to parse /Users/test/.kimi-code/plugins/installed.json: Unexpected token',
      expected: '安装失败',
    },
  ])('shows $label with collapsed raw error details in Chinese', async ({ source, raw, expected }) => {
    await mountPanel('zh');
    await openAddPluginDialog('添加插件');
    await settle();
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>('input')!;

    await setInput(input, source);
    plugins.state.rowErrors.__custom__ = raw;
    await nextTick();

    expect(input.classList.contains('has-error')).toBe(true);
    expect(dialog.querySelector('.pp-error')?.textContent).toBe(expected);
    expect(dialog.querySelector('.pp-custom-hint')).toBeNull();
    expect(dialog.querySelector('.pp-error-details')).toBeNull();

    const toggle = dialog.querySelector<HTMLButtonElement>('.pp-error-toggle')!;
    expect(toggle.textContent).toContain('错误信息');
    toggle.click();
    await nextTick();
    expect(dialog.querySelector('.pp-error-details')?.textContent).toBe(raw);
  });

  it.each([
    {
      label: 'ssh git address',
      source: 'git@github.com:team/kit.git',
      raw: 'Plugin root must be an absolute path (got "git@github.com:team/kit.git")',
      expected: '无法识别这个地址，请填 GitHub 仓库地址、https zip 链接或本地目录的完整路径',
    },
    {
      label: 'tilde home path',
      source: '~/Downloads/my-scripts',
      raw: 'Plugin root must be an absolute path (got "~/Downloads/my-scripts")',
      expected: '无法识别这个地址，请填 GitHub 仓库地址、https zip 链接或本地目录的完整路径',
    },
    {
      label: 'non-zip web page',
      source: 'https://example.test/docs',
      raw: 'Failed to open zip: End of central directory record signature not found',
      expected: '无法识别这个地址，请填 GitHub 仓库地址、https zip 链接或本地目录的完整路径',
    },
    {
      label: 'missing local path',
      source: '/missing/plugin',
      raw: 'Plugin root does not exist: /missing/plugin',
      expected: '找不到这个插件，请检查地址或访问权限',
    },
    {
      label: 'file instead of directory',
      source: '/tmp/not-a-dir.zip',
      raw: 'Plugin root is not a directory: /tmp/not-a-dir.zip',
      expected: '找不到这个插件，请检查地址或访问权限',
    },
    {
      label: 'inaccessible repository',
      source: 'https://github.com/team/private',
      raw: 'Repository `team/private` not found or not accessible.',
      expected: '找不到这个插件，请检查地址或访问权限',
    },
    {
      label: 'missing branch',
      source: 'https://github.com/team/kit/tree/no-such-branch',
      raw: 'Could not resolve team/kit@no-such-branch: HTTP 404 Not Found.',
      expected: '找不到这个插件，请检查地址或访问权限',
    },
    {
      label: 'managed policy block',
      source: 'https://github.com/team/kit',
      raw: 'Blocked by managed policy: plugin "kit" is not allowed',
      expected: '你的组织不允许安装这个插件',
    },
  ])('shows $label as a short Chinese error without raw details', async ({ source, raw, expected }) => {
    await mountPanel('zh');
    await openAddPluginDialog('添加插件');
    await settle();
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>('input')!;

    await setInput(input, source);
    plugins.state.rowErrors.__custom__ = raw;
    await nextTick();

    expect(input.classList.contains('has-error')).toBe(true);
    expect(dialog.querySelector('.pp-error')?.textContent).toBe(expected);
    expect(dialog.querySelector('.pp-custom-hint')).toBeNull();
    expect(dialog.querySelector('.pp-error-toggle')).toBeNull();
    expect(dialog.querySelector('.pp-error-details')).toBeNull();
  });

  it('keeps the missing manifest error unchanged in English', async () => {
    const source = 'https://github.com/example/custom-plugin';
    const error = `Cannot install plugin from ${source}: No manifest at kimi.plugin.json or .kimi-plugin/plugin.json`;
    rowData.push(row('broken', {
      catalogEntry: entry('broken', 'Broken'),
      displayName: 'Broken',
    }));
    await mountPanel();

    plugins.state.rowErrors.broken = error;
    await nextTick();
    expect(host.querySelector('.plugin-status__error')?.textContent).toBe(error);
  });

  it('keeps partial installed capabilities on toggle and remove without repair or steps', async () => {
    rowData.push(row('kimi-cu', {
      installId: 'kimi-cu',
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
      installedPlugin: installed('kimi-cu', 'marketplace'),
      capability: {
        id: 'kimi-cu',
        pluginId: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'Computer control',
        supported: true,
        state: 'partial',
        steps: [{ id: 'permissions.accessibility', state: 'missing', detail: 'denied' }],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Computer Use',
    }));
    await mountPanel();

    expect(host.querySelector('.plugin-row .plugin-actions .ui-button')).toBeNull();
    expect(host.querySelector('.plugin-row .plugin-actions [role="switch"]')).not.toBeNull();
    expect(host.querySelector('.plugin-row .plugin-actions [aria-label="More actions"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Repair');
    expect(host.textContent).not.toContain('Incomplete steps');
    expect(host.textContent).not.toContain('Accessibility permission');
    expect(host.textContent).not.toContain('denied');
    expect(plugins.installRow).not.toHaveBeenCalled();

    rowData[0]!.capability!.install = { running: true, step: 'daemon', percent: 42 };
    await nextTick();
    expect(host.querySelector('.plugin-row .plugin-actions .ui-button')?.textContent).toContain('Installing');
    expect(host.querySelector('.plugin-row .plugin-actions [role="switch"]')).toBeNull();
    expect(host.querySelector('.plugin-row .plugin-actions [aria-label="More actions"]')).toBeNull();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.textContent).not.toContain('Background service');
    expect(host.textContent).not.toContain('42%');
  });

  it('shows only the installing status while a capability install is running and restores actions after settlement', async () => {
    rowData.push(row('kimi-browser-extension', {
      installId: 'kimi-webbridge',
      catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
        capabilityId: 'kimi-webbridge',
        version: '1.11.3',
      }),
      installedPlugin: installed('kimi-browser-extension', 'marketplace', { version: '1.11.3' }),
      capability: {
        id: 'kimi-webbridge',
        pluginId: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        description: 'Browser control',
        supported: true,
        state: 'partial',
        steps: [{ id: 'skill', state: 'ok' }, { id: 'daemon', state: 'missing' }],
        install: { running: true, step: 'daemon' },
      },
      capabilityRequired: true,
      displayName: 'Kimi Browser Extension',
    }));
    await mountPanel();

    const rowActions = '.plugin-row .plugin-actions';
    expect(host.querySelector(`${rowActions} .ui-button`)?.textContent).toContain('Installing');
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} .ui-button`)?.disabled).toBe(true);
    expect(host.querySelector(`${rowActions} [role="switch"]`)).toBeNull();
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).toBeNull();

    clickButton('Kimi Browser Extension');
    await settle();
    const detailActions = '.plugin-details .plugin-actions';
    expect(host.querySelector(`${detailActions} .ui-button`)?.textContent).toContain('Installing');
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} .ui-button`)?.disabled).toBe(true);
    expect(host.querySelector(`${detailActions} [role="switch"]`)).toBeNull();
    expect(host.querySelector(`${detailActions} [aria-label="More actions"]`)).toBeNull();

    rowData[0]!.capability = {
      ...rowData[0]!.capability!,
      state: 'ready',
      install: { running: false },
    };
    await settle();

    expect(host.querySelector(`${detailActions} .ui-button`)).toBeNull();
    expect(host.querySelector(`${detailActions} [role="switch"]`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} [role="switch"]`)?.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} [aria-label="More actions"]`)?.disabled).toBe(false);

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    expect(host.querySelector(`${rowActions} .ui-button`)).toBeNull();
    expect(host.querySelector(`${rowActions} [role="switch"]`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [role="switch"]`)?.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [aria-label="More actions"]`)?.disabled).toBe(false);
  });

  it('shows only the installing status during a marketplace update and restores actions when it fails or succeeds', async () => {
    const updateRow = row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', { version: '2.0.0' }),
      installedPlugin: installed('vercel', 'marketplace', { version: '1.0.0' }),
      displayName: 'Vercel',
      updateAvailable: true,
    });
    rowData.push(updateRow);
    await mountPanel();

    plugins.state.busy['vercel:install'] = true;
    await nextTick();

    const rowActions = '.plugin-row .plugin-actions';
    expect(host.querySelector(`${rowActions} .ui-button`)?.textContent).toContain('Installing');
    expect(host.querySelector(`${rowActions} [role="switch"]`)).toBeNull();
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).toBeNull();

    clickButton('Vercel');
    await settle();
    const detailActions = '.plugin-details .plugin-actions';
    expect(host.querySelector(`${detailActions} .ui-button`)?.textContent).toContain('Installing');
    expect(host.querySelector(`${detailActions} [role="switch"]`)).toBeNull();
    expect(host.querySelector(`${detailActions} [aria-label="More actions"]`)).toBeNull();

    plugins.state.busy['vercel:install'] = undefined;
    plugins.state.rowErrors['vercel'] = 'network down';
    await settle();

    expect(host.querySelector(`${detailActions} .ui-button`)?.textContent).toContain('Update');
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} .ui-button`)?.disabled).toBe(false);
    expect(host.querySelector(`${detailActions} [role="switch"]`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} [aria-label="More actions"]`)?.disabled).toBe(false);
    expect(host.querySelector('.plugin-details .plugin-status__error')?.textContent).toBe('network down');

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    expect(host.querySelector(`${rowActions} .ui-button`)?.textContent).toContain('Update');
    expect(host.querySelector(`${rowActions} [role="switch"]`)).not.toBeNull();
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).not.toBeNull();

    plugins.state.rowErrors['vercel'] = undefined;
    plugins.state.busy['vercel:install'] = true;
    await nextTick();
    expect(host.querySelector(`${rowActions} [role="switch"]`)).toBeNull();
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).toBeNull();

    rowData[0] = {
      ...updateRow,
      installedPlugin: installed('vercel', 'marketplace', { version: '2.0.0' }),
      updateAvailable: false,
    };
    plugins.state.busy['vercel:install'] = undefined;
    await settle();

    expect(host.querySelector(`${rowActions} .ui-button`)).toBeNull();
    expect(host.querySelector(`${rowActions} [role="switch"]`)).not.toBeNull();
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).not.toBeNull();
  });

  it('closes an open more-actions menu when installing starts and keeps it closed after settlement', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', { version: '2.0.0' }),
      installedPlugin: installed('vercel', 'marketplace', { version: '1.0.0' }),
      displayName: 'Vercel',
      updateAvailable: true,
    }));
    await mountPanel();

    const addDocumentListener = vi.spyOn(document, 'addEventListener');
    const removeDocumentListener = vi.spyOn(document, 'removeEventListener');
    const addWindowListener = vi.spyOn(window, 'addEventListener');
    const removeWindowListener = vi.spyOn(window, 'removeEventListener');
    try {
      const trigger = host.querySelector<HTMLButtonElement>(
        '.plugin-row .plugin-actions [aria-label="More actions"]',
      )!;
      trigger.click();
      await settle();

      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelectorAll('.plugin-row .plugin-actions__menu .ui-menu-item').length).toBe(3);
      const docMouseDown = addDocumentListener.mock.calls.findLast(([type]) => type === 'mousedown')?.[1];
      const docKeyDown = addDocumentListener.mock.calls.findLast(([type]) => type === 'keydown')?.[1];
      const winResize = addWindowListener.mock.calls.findLast(([type]) => type === 'resize')?.[1];
      const winBlur = addWindowListener.mock.calls.findLast(([type]) => type === 'blur')?.[1];
      expect(docMouseDown).toBeDefined();
      expect(docKeyDown).toBeDefined();
      expect(winResize).toBeDefined();
      expect(winBlur).toBeDefined();

      plugins.state.busy['vercel:install'] = true;
      await settle();

      expect(host.querySelector('.plugin-row .plugin-actions [aria-label="More actions"]')).toBeNull();
      expect(host.querySelector('.plugin-actions__menu')).toBeNull();
      expect(removeDocumentListener).toHaveBeenCalledWith('mousedown', docMouseDown);
      expect(removeDocumentListener).toHaveBeenCalledWith('keydown', docKeyDown);
      expect(removeWindowListener).toHaveBeenCalledWith('resize', winResize);
      expect(removeWindowListener).toHaveBeenCalledWith('blur', winBlur);

      plugins.state.busy['vercel:install'] = undefined;
      await settle();

      const restoredTrigger = host.querySelector<HTMLButtonElement>(
        '.plugin-row .plugin-actions [aria-label="More actions"]',
      );
      expect(restoredTrigger).not.toBeNull();
      expect(restoredTrigger!.getAttribute('aria-expanded')).toBe('false');
      expect(host.querySelector('.plugin-actions__menu')).toBeNull();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('returns to the install button when a first install fails', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();

    plugins.state.busy['vercel:install'] = true;
    await nextTick();
    expect(host.querySelector('.plugin-row .plugin-actions .ui-button')?.textContent).toContain('Installing');
    expect(host.querySelector('.plugin-row .plugin-actions [role="switch"]')).toBeNull();
    expect(host.querySelector('.plugin-row .plugin-actions [aria-label="More actions"]')).toBeNull();

    plugins.state.busy['vercel:install'] = undefined;
    plugins.state.rowErrors['vercel'] = 'download failed';
    await nextTick();

    expect(host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions .ui-button')?.textContent).toContain('Install');
    expect(host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions .ui-button')?.disabled).toBe(false);
    expect(host.querySelector('.plugin-row .plugin-status__error')?.textContent).toBe('download failed');
  });

  it('keeps the switch and more actions disabled in place during toggle and remove', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();

    plugins.state.busy['vercel:toggle'] = true;
    await nextTick();
    expect(host.querySelector('.plugin-row .plugin-actions [role="switch"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions [role="switch"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions [aria-label="More actions"]')?.disabled).toBe(true);

    plugins.state.busy['vercel:toggle'] = undefined;
    plugins.state.busy['vercel:remove'] = true;
    await nextTick();
    expect(host.querySelector('.plugin-row .plugin-actions [role="switch"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions [aria-label="More actions"]')?.disabled).toBe(true);
  });

  it('disables installation for a cloud-only row and explains the boundary', async () => {
    rowData.push(row('cloud-only', {
      catalogEntry: entry('cloud-only', 'Cloud only', { platforms: ['cloud'] }),
      displayName: 'Cloud only',
      cloudOnly: true,
    }));
    await mountPanel();

    expect(host.textContent).toContain('Cloud installation isn’t supported yet');
    expect(host.querySelector('.plugin-row .plugin-actions .ui-button')).toBeNull();
  });

  it('keeps the local install action for a cloud plus local row', async () => {
    const localRow = row('cloud-local', {
      catalogEntry: entry('cloud-local', 'Cloud local', { platforms: ['cloud', 'macos'] }),
      displayName: 'Cloud local',
      cloudOnly: false,
    });
    rowData.push(localRow);
    await mountPanel();

    const installButton = host.querySelector<HTMLButtonElement>(
      '.plugin-row .plugin-actions .ui-button',
    )!;
    expect(installButton.textContent).toContain('Install');
    installButton.click();
    expect(plugins.installRow).toHaveBeenCalledWith(localRow, { confirmStopProcesses: expect.any(Function) });
  });

  it('does not offer an update for a cloud-only row with updateAvailable', async () => {
    rowData.push(row('cloud-update', {
      catalogEntry: entry('cloud-update', 'Cloud update', {
        platforms: ['cloud'],
        version: '2.0.0',
        updateAvailable: true,
      }),
      installedPlugin: installed('cloud-update', 'marketplace', { version: '1.0.0' }),
      displayName: 'Cloud update',
      cloudOnly: true,
      updateAvailable: true,
    }));
    await mountPanel();

    expect(host.querySelector('.plugin-row .plugin-actions .ui-button')).toBeNull();
    expect(host.querySelector('.plugin-row .plugin-actions')?.textContent).not.toContain('Update');
  });

  it('focuses the first menu item on open and restores the trigger on Escape', async () => {
    rowData.push(row('installed', {
      catalogEntry: entry('installed', 'Installed'),
      installedPlugin: installed('installed', 'custom'),
      displayName: 'Installed',
    }));
    await mountPanel('zh');

    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="更多操作"]')!;
    trigger.focus();
    trigger.click();
    await settle();
    const item = host.querySelector<HTMLButtonElement>('.plugin-actions__menu .ui-menu-item')!;
    expect(item.textContent).toContain('查看详情');
    expect(document.activeElement).toBe(item);

    item.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const checkItem = host.querySelectorAll<HTMLButtonElement>('.plugin-actions__menu .ui-menu-item')[1]!;
    expect(document.activeElement).toBe(checkItem);
    expect(checkItem.textContent).toContain('检查更新');
    checkItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const removeItem = [...host.querySelectorAll<HTMLButtonElement>('.plugin-actions__menu .ui-menu-item')].at(-1)!;
    expect(document.activeElement).toBe(removeItem);
    expect(removeItem.textContent).toContain('卸载');
    removeItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('omits the legacy inline extension hint on the list row and keeps the detail guide entry', async () => {
    rowData.push(
      row('kimi-browser-extension', {
        catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
          capabilityId: 'kimi-webbridge',
        }),
        installedPlugin: installed('kimi-browser-extension', 'marketplace'),
        installId: 'kimi-webbridge',
        capabilityRequired: true,
        displayName: 'Kimi Browser Extension',
        capability: {
          id: 'kimi-webbridge',
          pluginId: 'kimi-browser-extension',
          displayName: 'Kimi Browser Extension',
          description: 'Browser automation',
          supported: true,
          state: 'ready',
          steps: [
            { id: 'daemon', state: 'ok' },
            { id: 'skill', state: 'ok' },
            { id: 'extension', state: 'missing', optional: true },
          ],
          install: { running: false },
        },
      }),
    );
    await mountPanel();

    expect(host.querySelector('.pp-ext-hint')).toBeNull();
    expect(host.textContent).not.toContain('One step left');
    expect(guideDialog()).toBeNull();

    clickButton('Kimi Browser Extension');
    await settle();
    const badge = host.querySelector<HTMLButtonElement>('.plugin-issue__head button')!;
    expect(badge.textContent).toContain('Set up');

    badge.click();
    await settle();
    expect(guideDialog()).not.toBeNull();
  });

  it('uses a secondary install button in rows and keeps the primary action in details', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();

    const listButton = host.querySelector<HTMLButtonElement>(
      '.plugin-row .plugin-actions .ui-button',
    )!;
    expect(listButton.classList.contains('ui-button--secondary')).toBe(true);
    expect(listButton.classList.contains('ui-button--xs')).toBe(true);

    clickButton('Vercel');
    await settle();
    const detailsButton = host.querySelector<HTMLButtonElement>(
      '.plugin-details .plugin-actions .ui-button',
    )!;
    expect(detailsButton.classList.contains('ui-button--primary')).toBe(true);
  });

  it('runs install and update actions without a sign-in gate', async () => {
    const installRow = row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    });
    const updateRow = row('cloudbase', {
      catalogEntry: entry('cloudbase', 'CloudBase', { version: '2.0.0' }),
      installedPlugin: installed('cloudbase', 'marketplace', { version: '1.0.0' }),
      displayName: 'CloudBase',
      updateAvailable: true,
    });
    rowData.push(installRow, updateRow);
    await mountPanel();

    const actions = [
      ...host.querySelectorAll<HTMLButtonElement>('.plugin-row .plugin-actions .ui-button'),
    ];
    expect(actions.map((action) => action.textContent?.trim())).toEqual(['Install', 'Update']);
    expect(host.textContent).not.toContain('Sign in to install');

    for (const [index, action] of actions.entries()) {
      action.click();
      expect(plugins.installRow).toHaveBeenNthCalledWith(index + 1, rowData[index], {
        confirmStopProcesses: expect.any(Function),
      });
    }
  });

  it('shows a minimal membership tag on the card and the credit notice on install', async () => {
    const datasourceRow = row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Kimi Datasource', {
        iconUrl: 'https://cdn.example.test/kimi-datasource.png',
      }),
      displayName: 'Kimi Datasource',
      shortDescription: '查询数据源',
      iconUrl: 'https://cdn.example.test/kimi-datasource.png',
    });
    rowData.push(datasourceRow);
    await mountPanel('zh');

    const badge = host.querySelector<HTMLElement>('.plugin-row .plugin-membership-badge')!;
    expect(badge.textContent?.trim()).toBe('会员');
    expect(badge.getAttribute('title')).toBe('仅会员可用');

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    expect(plugins.installRow).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Kimi Datasource');
    expect(dialog.classList.contains('ui-dialog--sm')).toBe(true);
    expect(dialog.classList.contains('plugin-credit-dialog')).toBe(true);
    expect(dialog.querySelector('.ui-dialog__head .plugin-icon--sm')).not.toBeNull();
    expect(dialog.querySelector('.ui-dialog__title')).toBeNull();
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Kimi Datasource',
    );
    expect(dialog.textContent).not.toContain('安装「');
    expect(
      dialog.querySelector<HTMLImageElement>('.ui-dialog__head .plugin-icon__image')?.getAttribute('src'),
    ).toBe('https://cdn.example.test/kimi-datasource.png');
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度。',
    );
    expect(dialog.textContent).not.toContain('升级');

    dialog.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(plugins.installRow).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    const confirm = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] .confirm-dialog__confirm',
    )!;
    expect(confirm.textContent?.trim()).toBe('安装');
    confirm.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(plugins.installRow).toHaveBeenCalledWith(datasourceRow, {
      confirmStopProcesses: expect.any(Function),
    });
  });

  it('prompts signed-out users to log in before installing a membership plugin', async () => {
    membershipState.signedIn = false;
    rowData.push(row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Kimi Datasource', { billing: 'membership' }),
      displayName: 'Kimi Datasource',
    }));
    await mountPanel('zh');

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    expect(plugins.installRow).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Kimi Datasource');
    expect(dialog.querySelector('.ui-dialog__title')).toBeNull();
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Kimi Datasource',
    );
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度，请登录会员后使用。',
    );

    const confirm = dialog.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!;
    expect(confirm.textContent?.trim()).toBe('登录');
    confirm.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fakes.openLogin).toHaveBeenCalledTimes(1);
    expect(plugins.installRow).not.toHaveBeenCalled();
  });

  it.each(['Free', 'Go'])('prompts %s users without a Kimi Code membership to upgrade with the same dialog layout', async () => {
    membershipState.hasCodeMembership = false;
    rowData.push(row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Kimi Datasource', { billing: 'membership' }),
      displayName: 'Kimi Datasource',
    }));
    await mountPanel('zh');

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    expect(plugins.installRow).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Kimi Datasource');
    expect(dialog.querySelector('.ui-dialog__title')).toBeNull();
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Kimi Datasource',
    );
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度，请升级会员后使用。',
    );

    expect(fakes.refreshMembership).toHaveBeenCalledTimes(1);
    const confirm = dialog.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!;
    expect(confirm.textContent?.trim()).toBe('升级会员');
    confirm.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fakes.openUpgrade).toHaveBeenCalledWith('pricing');
    expect(plugins.installRow).not.toHaveBeenCalled();
  });

  async function clickLoginFromInstallPrompt(): Promise<() => void> {
    membershipState.signedIn = false;
    membershipState.hasCodeMembership = false;
    rowData.push(row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Kimi Datasource', { billing: 'membership' }),
      displayName: 'Kimi Datasource',
    }));
    await mountPanel('zh');
    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    document.querySelector<HTMLButtonElement>('[role="dialog"] .confirm-dialog__confirm')!.click();
    await settle();
    const onSuccess = fakes.openLogin.mock.calls[0]?.[0]?.onSuccess as (() => void) | undefined;
    expect(onSuccess).toBeTypeOf('function');
    return onSuccess!;
  }

  it('installs a membership plugin directly after login when the account is a Code member', async () => {
    const onSuccess = await clickLoginFromInstallPrompt();
    membershipState.signedIn = true;
    membershipState.hasCodeMembership = true;
    onSuccess();
    await settle();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(plugins.installRow).toHaveBeenCalledTimes(1);
    expect(fakes.openUpgrade).not.toHaveBeenCalled();
  });

  it('shows the upgrade prompt after login when the account is not a Code member', async () => {
    const onSuccess = await clickLoginFromInstallPrompt();
    membershipState.signedIn = true;
    membershipState.hasCodeMembership = false;
    onSuccess();
    await settle();

    expect(plugins.installRow).not.toHaveBeenCalled();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度，请升级会员后使用。',
    );
    dialog.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await settle();
    expect(fakes.openUpgrade).toHaveBeenCalledWith('pricing');
  });

  it('offers install when a membership refresh picks up a recent upgrade', async () => {
    membershipState.hasCodeMembership = false;
    fakes.refreshMembership.mockImplementation(async () => {
      membershipState.hasCodeMembership = true;
    });
    const datasourceRow = row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Kimi Datasource', { billing: 'membership' }),
      displayName: 'Kimi Datasource',
    });
    rowData.push(datasourceRow);
    await mountPanel('zh');

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();

    expect(fakes.refreshMembership).toHaveBeenCalledTimes(1);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度。',
    );
    const confirm = dialog.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!;
    expect(confirm.textContent?.trim()).toBe('安装');
    confirm.click();
    await settle();

    expect(fakes.openUpgrade).not.toHaveBeenCalled();
    expect(plugins.installRow).toHaveBeenCalledWith(datasourceRow, {
      confirmStopProcesses: expect.any(Function),
    });
  });

  it('installs free plugins directly without a credit dialog or membership tag', async () => {
    const freePlugin = row('acme-free', {
      catalogEntry: entry('acme-free', 'Acme Free', { billing: 'free' }),
      displayName: 'Acme Free',
    });
    rowData.push(freePlugin);
    await mountPanel('en');

    expect(host.querySelector('.plugin-membership-badge')).toBeNull();

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(plugins.installRow).toHaveBeenCalledWith(freePlugin, {
      confirmStopProcesses: expect.any(Function),
    });
  });

  it('updates installed membership plugins directly without a credit dialog', async () => {
    const installedDatasource = installed('kimi-datasource', 'marketplace', {
      displayName: 'Kimi Datasource',
      catalogId: 'kimi-datasource',
      version: '1.0.0',
    });
    const updateRow = row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Kimi Datasource', {
        billing: 'membership',
        version: '1.1.0',
        updateAvailable: true,
      }),
      installedPlugin: installedDatasource,
      displayName: 'Kimi Datasource',
      updateAvailable: true,
    });
    rowData.push(updateRow);
    await mountPanel('en');

    const badge = host.querySelector<HTMLElement>('.plugin-row .plugin-membership-badge')!;
    expect(badge.textContent?.trim()).toBe('Member');
    expect(badge.getAttribute('title')).toBe('Available to members only.');

    const updateButton = host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!;
    expect(updateButton.textContent?.trim()).toBe('Update');
    updateButton.click();
    await settle();

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(plugins.installRow).toHaveBeenCalledWith(updateRow, {
      confirmStopProcesses: expect.any(Function),
    });
  });

  it('shows membership badges on details and follows catalog billing metadata on install', async () => {
    const imageRow = row('code-image-generation', {
      catalogEntry: entry('code-image-generation', 'Image Generation', {
        iconUrl: 'https://cdn.example.test/code-image-generation.png',
      }),
      displayName: 'Image Generation',
      iconUrl: 'https://cdn.example.test/code-image-generation.png',
    });
    const freeRow = row('kimi-datasource', {
      catalogEntry: entry('kimi-datasource', 'Datasource Free', { billing: 'free' }),
      displayName: 'Datasource Free',
    });
    const meteredRow = row('acme-metered', {
      catalogEntry: entry('acme-metered', 'Acme Metered', { billing: 'membership' }),
      displayName: 'Acme Metered',
    });
    rowData.push(imageRow, freeRow, meteredRow);
    await mountPanel('zh');

    const rows = [...host.querySelectorAll<HTMLElement>('.plugin-row')];
    expect(rows[0]?.querySelector('.plugin-membership-badge')?.textContent?.trim()).toBe('会员');
    expect(rows[1]?.querySelector('.plugin-membership-badge')).toBeNull();
    expect(rows[2]?.querySelector('.plugin-membership-badge')?.textContent?.trim()).toBe('会员');

    host.querySelector<HTMLButtonElement>('[data-plugin-row="code-image-generation"]')!.click();
    await settle();
    expect(host.querySelector('.plugin-details .plugin-membership-badge')?.textContent?.trim()).toBe('会员');

    host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions .ui-button')!.click();
    await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector('.ui-dialog__title')).toBeNull();
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Image Generation',
    );
    expect(
      dialog.querySelector<HTMLImageElement>('.ui-dialog__head .plugin-icon__image')?.getAttribute('src'),
    ).toBe('https://cdn.example.test/code-image-generation.png');
  });

  it.each([false, true])('asks before stopping running plugin processes: %s', async (confirmed) => {
    rowData.push(row('kimi-cu-win', {
      catalogEntry: entry('kimi-cu-win', 'Windows Computer Use'),
      displayName: 'Windows Computer Use',
    }));
    await mountPanel();
    const resolved = vi.fn();
    vi.mocked(plugins.installRow).mockImplementation(async (_row, options) => {
      resolved(await options?.confirmStopProcesses?.());
    });
    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('processes are still running');
    expect(resolved).not.toHaveBeenCalled();
    const button = dialog.querySelector<HTMLButtonElement>(
      confirmed ? '.confirm-dialog__confirm' : '.confirm-dialog__cancel',
    )!;
    button.click();
    await settle();
    expect(resolved).toHaveBeenCalledWith(confirmed);
  });

  it('uses update-specific copy when stopping WebBridge processes', async () => {
    rowData.push(row('kimi-browser-extension', {
      installId: 'kimi-webbridge',
      catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
        capabilityId: 'kimi-webbridge',
        version: '2.0.35',
      }),
      installedPlugin: installed('kimi-browser-extension', 'marketplace', { version: '2.0.34' }),
      capability: {
        id: 'kimi-webbridge',
        pluginId: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        description: 'Browser control',
        supported: true,
        state: 'ready',
        steps: [],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Browser Extension',
      updateAvailable: true,
    }));
    await mountPanel();
    vi.mocked(plugins.installRow).mockImplementation(async (_row, options) => {
      await options?.confirmStopProcesses?.();
    });

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Stop processes and update');
    expect(dialog.textContent).toContain('Kimi Browser Extension processes are still running');
    expect(dialog.textContent).toContain('ongoing browser tasks may be interrupted');
    expect(dialog.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.textContent).toBe('Stop and update');
  });

  it('uses installation copy when repairing WebBridge wiring without an update', async () => {
    rowData.push(row('kimi-browser-extension', {
      installId: 'kimi-webbridge',
      catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
        capabilityId: 'kimi-webbridge',
      }),
      capability: {
        id: 'kimi-webbridge',
        pluginId: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        description: 'Browser control',
        supported: true,
        state: 'ready',
        steps: [],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Browser Extension',
    }));
    await mountPanel();
    vi.mocked(plugins.installRow).mockImplementation(async (_row, options) => {
      await options?.confirmStopProcesses?.();
    });

    host.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Stop processes and continue installation');
    expect(dialog.textContent).not.toContain('Stop processes and update');
    expect(dialog.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.textContent).toBe('Stop processes and continue');
  });

  it('starts OAuth after a successful first install with a different catalog ID', async () => {
    rowData.push(row('vercel-catalog', {
      catalogEntry: entry('vercel-catalog', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    vi.mocked(plugins.installRow).mockImplementation(async () => {
      plugins.state.installed.push(installed('vercel-package', 'marketplace', {
        catalogId: 'vercel-catalog',
      }));
      return 'installed';
    });

    host.querySelector<HTMLButtonElement>(
      '[data-plugin-row="vercel-catalog"]',
    )!.closest('.plugin-row')!.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();

    expect(authorization.authorizePlugin).toHaveBeenCalledWith('vercel-package');
  });

  it('does not start OAuth for failed installs, updates, or capability installs', async () => {
    rowData.push(
      row('failed', { catalogEntry: entry('failed', 'Failed'), displayName: 'Failed' }),
      row('update', {
        catalogEntry: entry('update', 'Update', { version: '2.0.0' }),
        installedPlugin: installed('update', 'marketplace', { version: '1.0.0' }),
        displayName: 'Update',
        updateAvailable: true,
      }),
      row('capability', {
        catalogEntry: entry('capability', 'Capability', { capabilityId: 'capability' }),
        displayName: 'Capability',
      }),
    );
    await mountPanel();
    vi.mocked(plugins.installRow).mockImplementation(async (item) => {
      if (item.id === 'failed') {
        plugins.state.rowErrors.failed = 'install failed';
        return 'failed';
      }
      if (item.id === 'capability') plugins.state.installed.push(installed('capability', 'marketplace'));
      return 'installed';
    });
    const clickAction = (id: string): void => {
      host.querySelector<HTMLButtonElement>(`[data-plugin-row="${id}"]`)!
        .closest('.plugin-row')!
        .querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!
        .click();
    };

    clickAction('failed');
    await settle();
    clickAction('update');
    await settle();
    clickAction('capability');
    await settle();

    expect(authorization.authorizePlugin).not.toHaveBeenCalled();
  });

  it('starts authorization from an OAuth MCP row without opening on details mount', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    authorization.states['plugin-vercel:vercel'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'vercel',
        runtimeName: 'plugin-vercel:vercel',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('Installed');
    await nextTick();
    clickButton('Vercel');
    await settle();

    expect(authorization.refresh).toHaveBeenCalledWith('vercel');
    expect(authorization.authorize).not.toHaveBeenCalled();
    const button = host.querySelector<HTMLButtonElement>('.plugin-capabilities__actions button');
    expect(button?.textContent?.trim()).toBe('Authorize');
    button!.click();
    expect(authorization.authorize).toHaveBeenCalledWith({
      pluginId: 'vercel',
      serverName: 'vercel',
      runtimeName: 'plugin-vercel:vercel',
    });
  });

  it('renders MCP authorization controls and errors', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-required',
      phase: 'waiting',
      flowId: 'flow-1',
      authorizationUrl: 'https://auth.example.test/authorize',
      openBlocked: true,
    };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'vercel',
        runtimeName: 'plugin-vercel:vercel',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('Installed');
    await nextTick();
    clickButton('Vercel');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.plugin-capabilities__identity .plugin-capabilities__authorization-status')?.textContent).toContain('Waiting for authorization…');
    expect(details.querySelector('.plugin-capabilities__authorization-note')).toBeNull();
    expect(details.textContent).not.toContain('The browser did not open the page');
    const authorizationLink = details.querySelector<HTMLButtonElement>(
      '.plugin-capabilities__authorization-link',
    )!;
    expect(authorizationLink.textContent).toContain('Open authorization link');
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      authorizationLink.click();
      expect(openSpy).toHaveBeenCalledWith('https://auth.example.test/authorize', '_blank', 'noopener,noreferrer');
    } finally {
      openSpy.mockRestore();
    }
    clickButton('Cancel authorization');
    expect(authorization.cancel).toHaveBeenCalledWith('plugin-vercel:vercel');

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-required',
      phase: 'idle',
      cancelled: true,
    };
    await nextTick();
    expect(details.textContent).not.toContain('Authorization cancelled');
    expect(details.querySelector('.plugin-capabilities__actions button')?.textContent).toBe('Authorize');

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-required',
      phase: 'idle',
      error: 'failed to start OAuth flow: software statement is invalid',
    };
    await nextTick();
    const authorizationError = details.querySelector('.plugin-capabilities__authorization-error');
    expect(authorizationError?.textContent).toContain('Authorization failed');
    expect(await hoverTooltipText(authorizationError)).toContain('software statement is invalid');
    expect(details.querySelector('.plugin-capabilities__actions button')?.textContent).toBe('Retry authorization');

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-authorized',
      phase: 'idle',
    };
    await nextTick();
    expect(details.querySelector('.plugin-capabilities__identity .plugin-capabilities__authorized')?.textContent).toBe('Authorized');
    expect(details.querySelector('.plugin-capabilities__detail')).not.toBeNull();
    expect(details.textContent).not.toContain('OAuth completed. MCP connected.');
    expect(details.querySelector('.plugin-capabilities__authorization-note')).toBeNull();
    expect(details.querySelectorAll('.plugin-capabilities__actions button')).toHaveLength(1);

    clickButton('Cancel authorization');
    await nextTick();
    let confirmation = document.body.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Cancel authorization"]',
    );
    expect(confirmation).not.toBeNull();
    expect(confirmation?.textContent).toContain('vercel');
    expect(confirmation?.textContent).toContain('removes the OAuth credentials saved on this device');
    confirmation!.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await nextTick();
    expect(authorization.reset).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="dialog"][aria-label="Cancel authorization"]')).toBeNull();

    clickButton('Cancel authorization');
    await nextTick();
    confirmation = document.body.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Cancel authorization"]',
    );
    confirmation!.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await nextTick();
    expect(authorization.reset).toHaveBeenCalledWith({
      pluginId: 'vercel',
      serverName: 'vercel',
      runtimeName: 'plugin-vercel:vercel',
    });
    expect(document.body.querySelector('[role="dialog"][aria-label="Cancel authorization"]')).toBeNull();

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-authorized',
      phase: 'resetting',
    };
    await nextTick();
    expect(details.textContent).toContain('Cancelling authorization…');
    expect(details.querySelectorAll('.plugin-capabilities__actions button')).toHaveLength(0);
  });

  it('retries loading authorization status after a refresh failure', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    clickButton('Installed');
    await nextTick();
    authorization.refresh.mockClear();
    authorization.refresh.mockRejectedValueOnce(new Error('status unavailable'));
    clickButton('Vercel');
    await settle();
    expect(host.querySelector('.plugin-capabilities__error')?.textContent).toContain('status unavailable');

    authorization.refresh.mockResolvedValue(undefined);
    clickButton('Retry loading authorization status');
    await settle();

    expect(authorization.refresh).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.plugin-capabilities__error')).toBeNull();
  });

  it('uses the actual custom install origin for installed details', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'custom'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    buttons().find((button) => button.textContent?.includes('Installed'))!.click();
    await nextTick();
    clickButton('Vercel');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.textContent).toContain('Custom');
    expect(details.textContent).not.toContain('Official');
    expect(details.querySelector('.plugin-details__badge--official')).toBeNull();
  });

  it('keeps the marketplace origin for installed details without a catalog entry', async () => {
    rowData.push(row('vercel', {
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
      official: false,
    }));
    await mountPanel();
    buttons().find((button) => button.textContent?.includes('Installed'))!.click();
    await nextTick();
    clickButton('Vercel');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.textContent).toContain('Plugin marketplace');
    expect(details.textContent).not.toContain('Custom');
  });

  it('reloads capabilities and OAuth state when the installed version changes', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', { version: '2.0.0' }),
      installedPlugin: installed('vercel', 'marketplace', { version: '1.0.0' }),
      displayName: 'Vercel',
    }));
    await mountPanel();
    clickButton('Installed');
    await nextTick();
    authorization.refresh.mockClear();
    clickButton('Vercel');
    await settle();
    expect(plugins.loadPluginCapabilities).toHaveBeenCalledTimes(1);
    expect(authorization.refresh).toHaveBeenCalledTimes(1);

    rowData[0]!.installedPlugin = installed('vercel', 'marketplace', { version: '2.0.0' });

    await vi.waitFor(() => {
      expect(plugins.loadPluginCapabilities).toHaveBeenCalledTimes(2);
      expect(authorization.refresh).toHaveBeenCalledTimes(2);
    });
  });

  it('hides the tagline when a plugin has no short description', async () => {
    rowData.push(row('custom', {
      installedPlugin: installed('custom', 'custom'),
      displayName: 'Custom',
    }));
    await mountPanel();

    clickButton('Installed');
    await settle();
    clickButton('Custom');
    await settle();

    expect(host.querySelector('.plugin-details__tagline')).toBeNull();
  });

  it('shows a localized authorization failure message', async () => {
    rowData.push(row('jira-composio', {
      catalogEntry: entry('jira-composio', 'Jira'),
      installedPlugin: installed('jira-composio', 'marketplace'),
      displayName: 'Jira',
    }));
    await mountPanel('zh');
    authorization.states['plugin-jira-composio:jira-composio'] = {
      status: 'oauth-required',
      phase: 'idle',
      error: 'invalid_software_statement',
    };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'jira-composio',
        runtimeName: 'plugin-jira-composio:jira-composio',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('已安装');
    await nextTick();
    clickButton('Jira');
    await settle();

    const error = host.querySelector('.plugin-capabilities__authorization-error');
    expect(error?.textContent?.trim()).toBe('授权失败');
    expect(await hoverTooltipText(error)).toBe('invalid_software_statement');
  });

  it('shows reset failures and keeps the authorized badge control', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-authorized',
      phase: 'idle',
      error: 'reset failed',
    };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'vercel',
        runtimeName: 'plugin-vercel:vercel',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('Installed');
    await nextTick();
    clickButton('Vercel');
    await settle();

    const resetError = host.querySelector('.plugin-capabilities__authorization-error');
    expect(resetError?.textContent).toContain('Authorization failed');
    expect(await hoverTooltipText(resetError)).toBe('reset failed');
    expect(host.querySelector('.plugin-capabilities__actions')).not.toBeNull();
  });

  it('does not show OAuth actions in an uninstalled marketplace preview', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    authorization.states['plugin-vercel:vercel'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'vercel',
        runtimeName: 'plugin-vercel:vercel',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('Vercel');
    await settle();

    expect(host.querySelector('.plugin-capabilities__actions')).toBeNull();
    expect(authorization.refresh).not.toHaveBeenCalled();
  });

  it('does not mix installed OAuth state into a marketplace capability preview', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', { version: '2.0.0' }),
      installedPlugin: installed('vercel', 'marketplace', { version: '1.0.0' }),
      displayName: 'Vercel',
    }));
    await mountPanel();
    authorization.states['plugin-vercel:vercel'] = { status: 'oauth-authorized', phase: 'idle' };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'vercel',
        runtimeName: 'plugin-vercel:vercel',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('Vercel');
    await settle();

    expect(host.querySelector('.plugin-capabilities__actions')).toBeNull();
    expect(host.querySelector('.plugin-capabilities__identity')?.textContent).not.toContain('Authorized');
    expect(authorization.refresh).not.toHaveBeenCalled();
  });

  it('allows OAuth in marketplace details when the installed version matches the catalog', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel', { version: '1.0.0' }),
      installedPlugin: installed('vercel', 'marketplace', { version: '1.0.0' }),
      displayName: 'Vercel',
    }));
    await mountPanel();
    authorization.states['plugin-vercel:vercel'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{
        name: 'vercel',
        runtimeName: 'plugin-vercel:vercel',
        enabled: true,
        transport: 'http',
      }],
    });

    clickButton('Vercel');
    await settle();

    const button = host.querySelector<HTMLButtonElement>('.plugin-capabilities__actions button');
    expect(button?.textContent).toBe('Authorize');
    button!.click();
    expect(authorization.authorize).toHaveBeenCalledWith({
      pluginId: 'vercel',
      serverName: 'vercel',
      runtimeName: 'plugin-vercel:vercel',
    });
  });

  function guideDialog(): HTMLElement | null {
    return document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Connect browser extension"]');
  }

  async function flushAsync(): Promise<void> {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
    await nextTick();
  }

  it('opens the WebBridge guide after a first install from the list without permanent dismiss', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      rowData.push(row('kimi-browser-extension', {
        installId: 'kimi-webbridge',
        catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
          capabilityId: 'kimi-webbridge',
          version: '1.11.3',
        }),
        capability: {
          id: 'kimi-webbridge',
          pluginId: 'kimi-browser-extension',
          displayName: 'Kimi Browser Extension',
          description: 'Browser control',
          supported: true,
          state: 'not_installed',
          steps: [
            { id: 'daemon', state: 'missing' },
            { id: 'skill', state: 'missing' },
            { id: 'extension', state: 'missing', optional: true },
          ],
          install: { running: false },
        },
        capabilityRequired: true,
        displayName: 'Kimi Browser Extension',
      }));
      await mountPanel();
      vi.mocked(plugins.installRow).mockImplementation(async () => {
        rowData[0]!.installedPlugin = installed('kimi-browser-extension', 'marketplace', { version: '1.11.3' });
        rowData[0]!.capability = {
          ...rowData[0]!.capability!,
          state: 'ready',
          steps: [
            { id: 'daemon', state: 'ok' },
            { id: 'skill', state: 'ok' },
            { id: 'extension', state: 'missing', optional: true },
          ],
        };
        return 'installed';
      });

      host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions .ui-button')!.click();
      await flushAsync();

      const dialog = guideDialog();
      expect(dialog).not.toBeNull();
      expect(dialog?.querySelector('.ui-dialog__close')).toBeNull();
      expect(dialog?.textContent).toContain('Select a browser, then install and enable the Kimi browser extension');
      expect(dialog?.querySelectorAll('.wb-guide__browser')).toHaveLength(2);
      expect(fakes.track).toHaveBeenCalledWith('webbridge_guide_show', {
        plugin_id: 'kimi-webbridge',
        entry: 'install',
      });

      dialog?.querySelector<HTMLButtonElement>('[data-browser="chrome"]')!.click();
      expect(openSpy).toHaveBeenCalledWith(
        'https://chromewebstore.google.com/detail/kimi-webbridge/fldmhceldgbpfpkbgopacenieobmligc',
        '_blank',
        'noopener',
      );
      expect(fakes.track).toHaveBeenCalledWith('webbridge_guide_click', {
        plugin_id: 'kimi-webbridge',
        action: 'chrome',
        connected: false,
      });

      const later = [...dialog!.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.trim() === 'Maybe later')!;
      later.click();
      await flushAsync();

      expect(guideDialog()).toBeNull();
      expect(localStorage.length).toBe(0);
      expect(fakes.track).toHaveBeenCalledWith('webbridge_guide_click', {
        plugin_id: 'kimi-webbridge',
        action: 'later',
        connected: false,
      });
    } finally {
      openSpy.mockRestore();
    }
  });

  it('shows version transition in details, skips auto-guide on update, and clears the badge after Done detects connection', async () => {
    rowData.push(row('kimi-browser-extension', {
      installId: 'kimi-webbridge',
      catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
        capabilityId: 'kimi-webbridge',
        version: '1.11.4',
      }),
      installedPlugin: installed('kimi-browser-extension', 'marketplace', { version: '1.11.3' }),
      capability: {
        id: 'kimi-webbridge',
        pluginId: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        description: 'Browser control',
        supported: true,
        state: 'ready',
        steps: [
          { id: 'daemon', state: 'ok' },
          { id: 'skill', state: 'ok' },
          { id: 'extension', state: 'missing', optional: true },
        ],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Browser Extension',
      updateAvailable: true,
    }));
    await mountPanel();
    clickButton('Installed');
    await settle();
    expect(host.querySelector('.plugin-row__status-line')).toBeNull();
    expect(host.querySelector('.plugin-row__trailing button')?.textContent).toBe('Set up');
    clickButton('Kimi Browser Extension');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('v1.11.3 → v1.11.4');
    const badge = details.querySelector<HTMLButtonElement>('.plugin-issue__head button')!;
    expect(badge.textContent).toContain('Set up');

    details.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await flushAsync();
    expect(plugins.installRow).toHaveBeenCalledTimes(1);
    expect(guideDialog()).toBeNull();

    badge.click();
    await flushAsync();
    expect(guideDialog()).not.toBeNull();
    expect(fakes.track).toHaveBeenCalledWith('webbridge_guide_show', {
      plugin_id: 'kimi-webbridge',
      entry: 'detail',
    });

    vi.mocked(plugins.refreshCapability).mockImplementation(async () => {
      rowData[0]!.capability!.steps = [
        { id: 'daemon', state: 'ok' },
        { id: 'skill', state: 'ok' },
        { id: 'extension', state: 'ok', optional: true },
      ];
      return rowData[0]!.capability;
    });
    const done = [...guideDialog()!.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Done')!;
    done.click();
    await flushAsync();

    expect(plugins.refreshCapability).toHaveBeenCalledWith('kimi-webbridge');
    expect(guideDialog()).toBeNull();
    expect(host.querySelector('.plugin-issue')).toBeNull();
    expect(host.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('v1.11.3 → v1.11.4');
    expect(fakes.track).toHaveBeenCalledWith('webbridge_guide_click', {
      plugin_id: 'kimi-webbridge',
      action: 'done',
      connected: true,
    });
    expect(fakes.track).toHaveBeenCalledWith('webbridge_connect_result', {
      plugin_id: 'kimi-webbridge',
      connected: true,
      duration_ms: expect.any(Number),
    });
  });

  it('hides the WebBridge badge while uninstalled, installing, or when the daemon is not running', async () => {
    rowData.push(row('kimi-browser-extension', {
      installId: 'kimi-webbridge',
      catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
        capabilityId: 'kimi-webbridge',
        version: '1.11.3',
      }),
      installedPlugin: installed('kimi-browser-extension', 'marketplace', { version: '1.11.3' }),
      capability: {
        id: 'kimi-webbridge',
        pluginId: 'kimi-browser-extension',
        displayName: 'Kimi Browser Extension',
        description: 'Browser control',
        supported: true,
        state: 'partial',
        steps: [
          { id: 'daemon', state: 'missing' },
          { id: 'skill', state: 'ok' },
          { id: 'extension', state: 'missing', optional: true },
        ],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Browser Extension',
    }));
    await mountPanel();
    clickButton('Kimi Browser Extension');
    await settle();
    expect(host.querySelector('.plugin-issue')).toBeNull();

    rowData[0]!.capability!.steps[0] = { id: 'daemon', state: 'ok' };
    rowData[0]!.capability!.install = { running: true, step: 'daemon' };
    await settle();
    expect(host.querySelector('.plugin-issue')).toBeNull();
  });

  it('shows the macOS CU permission badge, enters waiting state on click, and clears after permissions are granted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
      fakes.isMacosDesktop = true;
      rowData.push(row('kimi-cu', {
        installId: 'kimi-cu',
        catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
        installedPlugin: installed('kimi-cu', 'marketplace', { version: '0.5.4' }),
        capability: {
          id: 'kimi-cu',
          pluginId: 'kimi-cu',
          displayName: 'Kimi Computer Use',
          description: 'macOS GUI automation',
          supported: true,
          state: 'partial',
          steps: [
            { id: 'plugin', state: 'ok' },
            { id: 'app', state: 'ok' },
            { id: 'service', state: 'ok' },
            { id: 'permissions', state: 'missing', detail: 'screenRecording' },
            { id: 'permissions.accessibility', state: 'ok' },
            { id: 'permissions.screenRecording', state: 'missing' },
          ],
          install: { running: false },
        },
        capabilityRequired: true,
        displayName: 'Kimi Computer Use',
      }));
      await mountPanel();
      vi.mocked(plugins.requestCapabilityPermissions).mockResolvedValue({
        failed: false,
        status: rowData[0]!.capability!,
      });
      clickButton('Kimi Computer Use');
      await settle();

      const badge = host.querySelector<HTMLButtonElement>('.plugin-issue__head button')!;
      expect(badge.textContent).toContain('Set up');
      badge.click();
      await flushAsync();

      expect(plugins.requestCapabilityPermissions).toHaveBeenCalledWith('kimi-cu');
      expect(host.querySelector('.plugin-issue .ui-spinner')).not.toBeNull();
      expect(fakes.track).toHaveBeenCalledWith('cu_permission_click', {
        plugin_id: 'kimi-cu',
        entry: 'detail',
      });

      vi.mocked(plugins.refreshCapability).mockImplementation(async () => {
        rowData[0]!.capability = {
          ...rowData[0]!.capability!,
          state: 'ready',
          steps: [
            { id: 'plugin', state: 'ok' },
            { id: 'app', state: 'ok' },
            { id: 'service', state: 'ok' },
            { id: 'permissions', state: 'ok' },
            { id: 'permissions.accessibility', state: 'ok' },
            { id: 'permissions.screenRecording', state: 'ok' },
          ],
        };
        return rowData[0]!.capability;
      });
      await vi.advanceTimersByTimeAsync(2_000);
      await flushAsync();

      expect(plugins.refreshCapability).toHaveBeenCalledWith('kimi-cu');
      expect(host.querySelector('.plugin-issue .ui-spinner')).toBeNull();
      expect(host.querySelector('.plugin-issue')).toBeNull();
      expect(fakes.track).toHaveBeenCalledWith('cu_permission_result', {
        plugin_id: 'kimi-cu',
        accessibility_granted: true,
        screen_granted: true,
        result: 'granted',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('exits the CU waiting state and shows a toast without inline errors when the permission request fails', async () => {
    fakes.isMacosDesktop = true;
    rowData.push(row('kimi-cu', {
      installId: 'kimi-cu',
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
      installedPlugin: installed('kimi-cu', 'marketplace', { version: '0.5.4' }),
      capability: {
        id: 'kimi-cu',
        pluginId: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'macOS GUI automation',
        supported: true,
        state: 'partial',
        steps: [
          { id: 'plugin', state: 'ok' },
          { id: 'app', state: 'ok' },
          { id: 'service', state: 'ok' },
          { id: 'permissions', state: 'missing' },
          { id: 'permissions.accessibility', state: 'missing' },
          { id: 'permissions.screenRecording', state: 'missing' },
        ],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Computer Use',
    }));
    await mountPanel();
    vi.mocked(plugins.requestCapabilityPermissions).mockResolvedValue({ failed: true });
    clickButton('Kimi Computer Use');
    await settle();
    const heroBefore = host.querySelector('.plugin-details__hero')!.textContent;

    host.querySelector<HTMLButtonElement>('.plugin-issue__head button')!.click();
    await flushAsync();

    expect(host.querySelector('.plugin-issue .ui-spinner')).toBeNull();
    expect(host.querySelector('.plugin-issue')?.textContent).toContain('Set up');
    expect(host.querySelector('.plugin-details__hero')!.textContent).toBe(heroBefore);
    expect(host.querySelector('.plugin-status__error')).toBeNull();
    expect(host.querySelector('.plugin-status')).toBeNull();
    expect(plugins.state.rowErrors['kimi-cu']).toBeUndefined();
    expect(fakes.toast).toHaveBeenCalledTimes(1);
    expect(fakes.toast).toHaveBeenCalledWith({
      mode: 'replace',
      variant: 'danger',
      title: 'Couldn\'t open permission settings',
      message: 'Make sure KimiCU is installed, then try again',
      duration: 5_000,
    }, undefined);
    expect(fakes.track).not.toHaveBeenCalledWith('cu_permission_result', expect.anything());
  });

  it('shows a localized Chinese toast when opening CU permission settings fails', async () => {
    fakes.isMacosDesktop = true;
    rowData.push(row('kimi-cu', {
      installId: 'kimi-cu',
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
      installedPlugin: installed('kimi-cu', 'marketplace', { version: '0.5.4' }),
      capability: {
        id: 'kimi-cu',
        pluginId: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'macOS GUI automation',
        supported: true,
        state: 'partial',
        steps: [
          { id: 'plugin', state: 'ok' },
          { id: 'app', state: 'ok' },
          { id: 'service', state: 'ok' },
          { id: 'permissions', state: 'missing' },
          { id: 'permissions.accessibility', state: 'missing' },
          { id: 'permissions.screenRecording', state: 'missing' },
        ],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Computer Use',
    }));
    await mountPanel('zh');
    vi.mocked(plugins.requestCapabilityPermissions).mockResolvedValue({ failed: true });
    clickButton('Kimi Computer Use');
    await settle();

    host.querySelector<HTMLButtonElement>('.plugin-issue__head button')!.click();
    await flushAsync();

    expect(host.querySelector('.plugin-status')).toBeNull();
    expect(fakes.toast).toHaveBeenCalledWith({
      mode: 'replace',
      variant: 'danger',
      title: '无法打开权限设置',
      message: '请确认已安装 KimiCU 后重试',
      duration: 5_000,
    }, undefined);
  });

  it('restores the CU permission badge without an error banner when the waiting window expires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
      fakes.isMacosDesktop = true;
      rowData.push(row('kimi-cu', {
        installId: 'kimi-cu',
        catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
        installedPlugin: installed('kimi-cu', 'marketplace', { version: '0.5.4' }),
        capability: {
          id: 'kimi-cu',
          pluginId: 'kimi-cu',
          displayName: 'Kimi Computer Use',
          description: 'macOS GUI automation',
          supported: true,
          state: 'partial',
          steps: [
            { id: 'plugin', state: 'ok' },
            { id: 'app', state: 'ok' },
            { id: 'service', state: 'ok' },
            { id: 'permissions', state: 'missing', detail: 'screenRecording' },
            { id: 'permissions.accessibility', state: 'ok' },
            { id: 'permissions.screenRecording', state: 'missing' },
          ],
          install: { running: false },
        },
        capabilityRequired: true,
        displayName: 'Kimi Computer Use',
      }));
      await mountPanel();
      vi.mocked(plugins.requestCapabilityPermissions).mockReturnValue(new Promise(() => {}));
      vi.mocked(plugins.refreshCapability).mockImplementation(async () => rowData[0]!.capability!);
      clickButton('Kimi Computer Use');
      await settle();

      host.querySelector<HTMLButtonElement>('.plugin-issue__head button')!.click();
      await flushAsync();
      expect(host.querySelector('.plugin-issue .ui-spinner')).not.toBeNull();

      await vi.advanceTimersByTimeAsync(241_000);
      await flushAsync();

      expect(host.querySelector('.plugin-issue .ui-spinner')).toBeNull();
      expect(host.querySelector('.plugin-issue')?.textContent).toContain('Set up');
      expect(host.querySelector('.plugin-status__error')).toBeNull();
      expect(fakes.toast).not.toHaveBeenCalled();
      expect(fakes.track).toHaveBeenCalledWith('cu_permission_result', {
        plugin_id: 'kimi-cu',
        accessibility_granted: true,
        screen_granted: false,
        result: 'partial',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps waiting without an error banner after a client timeout until polling detects granted permissions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    try {
      fakes.isMacosDesktop = true;
      rowData.push(row('kimi-cu', {
        installId: 'kimi-cu',
        catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
        installedPlugin: installed('kimi-cu', 'marketplace', { version: '0.5.4' }),
        capability: {
          id: 'kimi-cu',
          pluginId: 'kimi-cu',
          displayName: 'Kimi Computer Use',
          description: 'macOS GUI automation',
          supported: true,
          state: 'partial',
          steps: [
            { id: 'plugin', state: 'ok' },
            { id: 'app', state: 'ok' },
            { id: 'service', state: 'ok' },
            { id: 'permissions', state: 'missing' },
            { id: 'permissions.accessibility', state: 'missing' },
            { id: 'permissions.screenRecording', state: 'missing' },
          ],
          install: { running: false },
        },
        capabilityRequired: true,
        displayName: 'Kimi Computer Use',
      }));
      await mountPanel();
      let grantedByUser = false;
      vi.mocked(plugins.requestCapabilityPermissions).mockImplementation(async () => ({
        failed: false as const,
        status: rowData[0]!.capability!,
      }));
      vi.mocked(plugins.refreshCapability).mockImplementation(async () => {
        if (grantedByUser) {
          rowData[0]!.capability = {
            ...rowData[0]!.capability!,
            state: 'ready',
            steps: [
              { id: 'plugin', state: 'ok' },
              { id: 'app', state: 'ok' },
              { id: 'service', state: 'ok' },
              { id: 'permissions', state: 'ok' },
              { id: 'permissions.accessibility', state: 'ok' },
              { id: 'permissions.screenRecording', state: 'ok' },
            ],
          };
        }
        return rowData[0]!.capability!;
      });
      clickButton('Kimi Computer Use');
      await settle();

      host.querySelector<HTMLButtonElement>('.plugin-issue__head button')!.click();
      await vi.advanceTimersByTimeAsync(30_000);
      await flushAsync();

      expect(host.querySelector('.plugin-issue .ui-spinner')).not.toBeNull();
      expect(host.querySelector('.plugin-status__error')).toBeNull();
      expect(fakes.toast).not.toHaveBeenCalled();

      grantedByUser = true;
      await vi.advanceTimersByTimeAsync(2_000);
      await flushAsync();

      expect(host.querySelector('.plugin-issue .ui-spinner')).toBeNull();
      expect(host.querySelector('.plugin-issue')).toBeNull();
      expect(host.querySelector('.plugin-status__error')).toBeNull();
      expect(fakes.toast).not.toHaveBeenCalled();
      expect(fakes.track).toHaveBeenCalledWith('cu_permission_result', {
        plugin_id: 'kimi-cu',
        accessibility_granted: true,
        screen_granted: true,
        result: 'granted',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not re-trigger native CU permission prompt after first install and hides CU badges off macOS or before install', async () => {
    fakes.isMacosDesktop = true;
    rowData.push(row('kimi-cu', {
      installId: 'kimi-cu',
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
      capability: {
        id: 'kimi-cu',
        pluginId: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'macOS GUI automation',
        supported: true,
        state: 'not_installed',
        steps: [{ id: 'plugin', state: 'missing' }, { id: 'app', state: 'missing' }],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Computer Use',
    }));
    await mountPanel();
    clickButton('Kimi Computer Use');
    await settle();
    expect(host.querySelector('.plugin-issue')).toBeNull();
    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();

    vi.mocked(plugins.installRow).mockImplementation(async () => {
      rowData[0]!.installedPlugin = installed('kimi-cu', 'marketplace', { version: '0.5.4' });
      rowData[0]!.capability = {
        ...rowData[0]!.capability!,
        state: 'partial',
        steps: [
          { id: 'plugin', state: 'ok' },
          { id: 'app', state: 'ok' },
          { id: 'service', state: 'ok' },
          { id: 'permissions', state: 'missing' },
          { id: 'permissions.accessibility', state: 'missing' },
          { id: 'permissions.screenRecording', state: 'missing' },
        ],
      };
      return 'installed';
    });
    host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions .ui-button')!.click();
    await flushAsync();

    expect(plugins.requestCapabilityPermissions).not.toHaveBeenCalled();
    expect(fakes.track).toHaveBeenCalledWith('cu_permission_click', {
      plugin_id: 'kimi-cu',
      entry: 'install',
    });

    fakes.isMacosDesktop = false;
    rowData[0]!.capability!.pluginId = 'kimi-cu-win';
    await settle();
    clickButton('Kimi Computer Use');
    await settle();
    expect(host.querySelector('.plugin-issue')).toBeNull();
    expect(host.querySelector('.plugin-issue .ui-spinner')).toBeNull();
  });

  it('does not fetch the marketplace while inactive and loads on first activation', async () => {
    plugins = makePlugins(rowData);
    authorization = makeAuthorization();
    fakes.current = plugins;
    fakes.authorization = authorization;
    const active = ref(false);
    app = createApp({ render: () => h(ExtensionsView, { active: active.value }) });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
    app.mount(host);
    await settle();

    expect(plugins.refresh).not.toHaveBeenCalled();

    active.value = true;
    await settle();
    expect(plugins.refresh).toHaveBeenCalledTimes(1);
  });

  it('shows the installed empty state and jumps to the marketplace from it', async () => {
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    expect(host.querySelector('.pp-empty-installed__title')?.textContent).toBe('还没有安装插件');
    clickButton('去市场看看');
    await settle();
    expect(host.querySelector('.ext-page-tab[aria-selected="true"]')?.textContent?.trim()).toBe('市场');
    expect(fakes.track).toHaveBeenCalledWith('extensions_tab_switch', { tab: 'marketplace' });
  });

  it('shows needs-auth before needs-config on installed rows and starts OAuth from the row action', async () => {
    fakes.isMacosDesktop = true;
    rowData.push(row('github', {
      catalogEntry: entry('github', 'GitHub', { capabilityId: 'kimi-cu' }),
      installedPlugin: installed('github', 'marketplace', { displayName: 'GitHub', mcpServerCount: 1, enabledMcpServerCount: 1 }),
      capability: {
        id: 'kimi-cu',
        pluginId: 'github',
        displayName: 'GitHub',
        description: 'GitHub tools',
        supported: true,
        state: 'partial',
        steps: [
          { id: 'app', state: 'ok' },
          { id: 'service', state: 'ok' },
          { id: 'permissions', state: 'missing' },
          { id: 'permissions.screenRecording', state: 'missing' },
        ],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'GitHub',
      shortDescription: 'GitHub tools',
    }));
    await mountPanel('zh');
    authorization.states['plugin-github:github'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(authorization.authorizePlugin).mockImplementation(async () => {
      authorization.states['plugin-github:github'] = {
        status: 'oauth-required',
        phase: 'waiting',
        authorizationUrl: 'https://auth.example.test/github',
      };
    });
    clickButton('已安装');
    await settle();

    expect(host.querySelector('.plugin-row__status-line')).toBeNull();
    expect(host.querySelector('.plugin-row__description')?.textContent).toBe('GitHub tools');
    expect(host.querySelector('.plugin-row__trailing button')?.textContent).toBe('授权');

    host.querySelector<HTMLButtonElement>('.plugin-row__trailing button')!.click();
    await settle();
    expect(authorization.authorizePlugin).toHaveBeenCalledWith('github');
    expect(host.querySelector('.plugin-row__status-line')?.textContent).toBe('等待授权…');
    const waitingButtons = [...host.querySelectorAll<HTMLButtonElement>('.plugin-row__trailing button')]
      .map((button) => button.textContent?.trim());
    expect(waitingButtons).toEqual(['打开授权链接', '取消授权']);

    authorization.states['plugin-github:github'] = { status: 'oauth-authorized', phase: 'idle' };
    await settle();
    expect(host.querySelector('.plugin-row__status-line')).toBeNull();
    expect(host.querySelector('.plugin-row__authorized')?.textContent).toBe('已授权');
    expect(host.querySelector('.plugin-row__description')?.textContent).toContain('GitHub tools');
    expect(fakes.track).toHaveBeenCalledWith('extensions_auth_result', {
      origin: 'marketplace',
      plugin_name: 'GitHub',
      result: 'success',
    });
  });

  it('tracks marketplace install, custom add, toggle, and remove without custom names or paths', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    fakes.track.mockClear();

    host.querySelector<HTMLButtonElement>('.plugin-row .plugin-actions .ui-button')!.click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extensions_market_install_result', {
      plugin_name: 'Vercel',
      source: 'official',
      result: 'success',
    });

    await openAddPluginDialog();
    await settle();
    const dialog = customDialog()!;
    const input = dialog.querySelector<HTMLInputElement>('input')!;
    await setInput(input, '/Users/secret/my-private-plugin');
    dialog.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();

    expect(fakes.track).toHaveBeenCalledWith('extensions_custom_add_result', {
      kind: 'plugin',
      result: 'success',
    });
    expect(host.querySelector('.ext-page-tab[aria-selected="true"]')?.textContent?.trim()).toBe('Installed');

    const customRow = host.querySelector<HTMLElement>('[data-origin="custom"]')!;
    customRow.querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extensions_manage_action', {
      object_type: 'plugin',
      origin: 'custom',
      action: 'disable',
    });

    customRow.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    await settle();
    [...customRow.querySelectorAll<HTMLButtonElement>('.plugin-actions__menu .ui-menu-item')].at(-1)!.click();
    await settle();
    document.body.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extensions_manage_action', {
      object_type: 'plugin',
      origin: 'custom',
      action: 'remove',
    });

    for (const [event, payload] of fakes.track.mock.calls) {
      if (!event.startsWith('extensions_')) continue;
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('/Users/secret');
      expect(serialized).not.toContain('my-private-plugin');
      expect(serialized).not.toContain('Custom plugin');
    }
  });

});
