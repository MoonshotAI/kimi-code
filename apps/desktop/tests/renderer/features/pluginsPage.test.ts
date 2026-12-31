// @vitest-environment jsdom
import { computed, createApp, h, nextTick, reactive, ref, toValue, type App, type MaybeRefOrGetter } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { getIcon, type IconName } from '../../../src/renderer/ui/icons/icons';
import type {
  AppPluginMarketplaceEntry,
  AppPluginOrigin,
  AppPluginSummary,
} from '../../../src/renderer/core/api';
import {
  requestMarketplaceFocus,
  requestPluginDetailsFocus,
  requestPluginsInstalledListFocus,
  useExtensionsNavigation,
  usePlugins,
  useSkills,
  useMcpAuthorization,
  type McpAuthorizationViewState,
  type PluginsShelfState,
  type PluginCustomMarketplaceGroup,
  type PluginViewModel,
} from '../../../src/renderer/client/composables';
import { onToast } from '../../../src/renderer/client/client';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { setProductTracker } from '../../../src/renderer/client/contracts';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import PluginSandboxStage from '../../../src/renderer/components/plugins/PluginSandboxStage.vue';
import {
  __resetUiPluginHostForTests,
  attachUiPluginPort,
  registerUiPluginMetadata,
  useUiPlugins,
  type UiPluginHostViewKind,
} from '../../../src/renderer/client/plugins';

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
  copyText: vi.fn<(text: string) => Promise<boolean>>(),
}));

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables')>();
  return {
    ...actual,
    useKimiConnection: () => ({ connectEventsIfNeeded: vi.fn() }),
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

vi.mock('../../../src/renderer/core/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/core/lib')>();
  return {
    ...actual,
    get isMacosDesktop() {
      return fakes.isMacosDesktop;
    },
    openUpgrade: (section?: 'pricing') => fakes.openUpgrade(section),
    copyTextToClipboard: (text: string) => fakes.copyText(text),
  };
});

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div class="mock-markdown">{{ text }}</div>' },
}));

import ExtensionsView from '../../../src/renderer/features/plugins/ExtensionsView.vue';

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
let customGroupData: PluginCustomMarketplaceGroup[];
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
    isPluginInstalled: () => undefined,
    refresh: vi.fn(async () => {}),
    setEnabled: vi.fn(async () => true),
    remove: vi.fn(async () => true),
    listFiles: vi.fn(async () => []),
    readFile: vi.fn(async (_entry: unknown, file: string) => ({
      path: file,
      content: '',
      encoding: 'utf-8' as const,
      isBinary: false,
      size: 0,
    })),
  };
}

function makePlugins(rows: PluginViewModel[]): ReturnType<typeof usePlugins> {
  const state = reactive<PluginsShelfState>({
    entries: [],
    installed: [],
    capabilities: [],
    uiPluginsEnabled: false,
    loaded: true,
    catalogLoaded: true,
    loading: false,
    error: null,
    errorKind: null,
    catalogError: null,
    catalogErrorKind: null,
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
  const customGroups = customGroupData;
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
    customMarketplaceGroups: computed(() => customGroups),
    customMarketplaceRows: computed(() => customGroups.flatMap((group) => group.rows)),
    installedRows,
    installedGroups: computed(() => ({
      custom: installedRows.value.filter((item) => installedGroup(item) === 'custom'),
      managed: installedRows.value.filter((item) => installedGroup(item) === 'managed'),
      marketplace: installedRows.value.filter((item) => installedGroup(item) === 'marketplace'),
    })),
    loadPluginCapabilities: vi.fn(async () => ({ skills: [], mcpServers: [] })),
    approvePendingPermissions: vi.fn(async () => undefined),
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
        return { status: 'failed' as const };
      }
      rows.push(row('custom-plugin', {
        installedPlugin: installed('custom-plugin', 'custom', { displayName: 'Custom plugin' }),
        displayName: 'Custom plugin',
        official: false,
      }));
      return { status: 'installed' as const, displayName: 'Custom plugin' };
    }),
    lastErrorFor: vi.fn(() => undefined),
    lastConflictFor: vi.fn(() => undefined),
    setupCapability: vi.fn(async () => 'installed' as const),
    remove: vi.fn(async () => {}),
    setEnabled: vi.fn(async () => {}),
    busyKey: (id: string, action: 'install' | 'remove' | 'toggle' | 'governance') => `${id}:${action}`,
  };
}

let stopToastListener: (() => void) | undefined;

beforeEach(() => {
  setProductTracker({ track: (event, payload) => fakes.track(event, payload) });
  stopToastListener = onToast((event) => {
    if (event.type === 'show' && event.options !== undefined) fakes.toast(event.options, event.key);
  });
  host = document.createElement('div');
  document.body.append(host);
  rowData = reactive<PluginViewModel[]>([]);
  customGroupData = reactive<PluginCustomMarketplaceGroup[]>([]);
  fakes.isMacosDesktop = false;
  membershipState.signedIn = true;
  membershipState.hasCodeMembership = true;
  fakes.refreshMembership.mockReset();
  fakes.refreshMembership.mockResolvedValue(undefined);
  fakes.openUpgrade.mockReset();
  fakes.openLogin.mockReset();
  fakes.track.mockReset();
  fakes.toast.mockReset();
  fakes.copyText.mockReset();
  fakes.copyText.mockResolvedValue(true);
  localStorage.clear();
});

afterEach(() => {
  stopToastListener?.();
  __resetUiPluginHostForTests();
  setProductTracker({ track: () => {} });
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

async function mountPanel(
  locale: 'en' | 'zh' = 'en',
  setup: (shelf: ReturnType<typeof usePlugins>) => void = () => {},
): Promise<void> {
  plugins = makePlugins(rowData);
  setup(plugins);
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
    '[role="dialog"][aria-label="Install custom plugin"]',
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

async function viewAllResults(input: HTMLInputElement, value: string): Promise<void> {
  await setInput(input, value);
  await settle();
  const all = host.querySelector<HTMLElement>('.ext-search__all');
  if (all !== null) {
    all.click();
  } else {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
  await nextTick();
}

function quickInstallButton(root: ParentNode = host): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>('.plugin-actions__quick-install');
  expect(button).not.toBeNull();
  return button!;
}

function rowActionButton(root: ParentNode): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>('.plugin-actions .ui-button, .plugin-actions__quick-install');
  expect(button).not.toBeNull();
  return button!;
}

async function openAddPluginDialog(label = 'Add plugin'): Promise<void> {
  host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
  await nextTick();
  clickButton(label);
  await nextTick();
}

describe('ExtensionsView', () => {
  it('opens on the marketplace tab by default and switches to installed or marketplace on focus requests', async () => {
    await mountPanel('en');
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Marketplace');

    requestPluginsInstalledListFocus();
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Installed');

    requestMarketplaceFocus();
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Marketplace');
  });

  it('returns to the marketplace home with details closed when extensions is opened from the entry', async () => {
    rowData.push(row('cloudbase', { catalogEntry: entry('cloudbase', 'CloudBase'), displayName: 'CloudBase' }));
    await mountPanel('en');

    clickButton('Installed');
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Installed');

    useExtensionsNavigation().openExtensions();
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Marketplace');

    host.querySelector<HTMLButtonElement>('[data-plugin-row="cloudbase"]')!.click();
    await settle();
    expect(host.querySelector('.plugin-details__name')?.textContent).toBe('CloudBase');

    useExtensionsNavigation().openExtensions();
    await settle();
    expect(host.querySelector('.plugin-details')).toBeNull();
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Marketplace');
  });

  it('opens a plugin detail once the marketplace finishes loading', async () => {
    requestPluginDetailsFocus('cloudbase');
    await mountPanel('en', (shelf) => {
      shelf.state.loaded = false;
      shelf.state.loading = false;
      (shelf.state as { catalogLoaded: boolean }).catalogLoaded = false;
    });
    expect(host.querySelector('.plugin-details')).toBeNull();

    rowData.push(row('cloudbase', { catalogEntry: entry('cloudbase', 'CloudBase'), displayName: 'CloudBase' }));
    plugins.state.loaded = true;
    await settle();

    expect(host.querySelector('.plugin-details')).not.toBeNull();
    expect(host.querySelector('.plugin-details__name')?.textContent).toBe('CloudBase');
  });

  it('renders managed plugins as read-only in the installed list and details', async () => {
    rowData.push(
      row('acme-org', {
        official: false,
        displayName: 'Acme Org',
        shortDescription: 'Organization standards',
        installedPlugin: installed('acme-org', 'custom', { displayName: 'Acme Org', managed: true }),
      }),
      row('market-kit', {
        displayName: 'Market Kit',
        installedPlugin: installed('market-kit', 'marketplace', { displayName: 'Market Kit' }),
      }),
    );
    await mountPanel();
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    tabs[1]!.click();
    await settle();

    const pluginRow = host.querySelector<HTMLElement>('[data-plugin-row="acme-org"]')!;
    const managedRow = pluginRow.closest<HTMLElement>('.ext-item')!;
    expect([...managedRow.querySelectorAll('.ext-tag')].map((tag) => tag.textContent?.trim())).toEqual(['Enterprise']);
    expect(host.querySelector('[data-origin="managed"]')?.contains(pluginRow)).toBe(true);
    const sectionTitles = [...host.querySelectorAll<HTMLElement>('.pp-installed-section')]
      .filter((section) => section.style.display !== 'none')
      .map((section) => section.querySelector('.ext-group-title')?.textContent?.trim());
    expect(sectionTitles).toEqual(['Custom', 'From marketplace', 'Enterprise']);
    const toggle = managedRow.querySelector<HTMLButtonElement>('.plugin-actions [role="switch"]');
    expect(toggle?.disabled).toBe(true);
    expect(buttons().some((button) => button.textContent?.trim() === 'Update')).toBe(false);

    managedRow.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    await settle();
    [...managedRow.querySelectorAll<HTMLElement>('.plugin-actions__menu .ui-menu-item')]
      .find((item) => item.textContent?.trim() === 'View details')!
      .click();
    await settle();
    expect(host.querySelector('.plugin-details')?.textContent).toContain('Acme Org');
    expect(
      [...host.querySelectorAll('.plugin-details__name-line .ui-badge')].map((badge) => badge.textContent?.trim()),
    ).toEqual(['Enterprise']);
    expect(host.querySelector('.plugin-details__tagline')?.textContent?.trim()).toBe('Organization standards');
    const detailsToggle = host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions [role="switch"]');
    expect(detailsToggle?.disabled).toBe(true);
  });

  it('promotes plugin-provided marketplaces to top-level tabs with independent search, breadcrumb return, error state, and fallback', async () => {
    rowData.push(
      row('vercel', { catalogEntry: entry('vercel', 'Vercel'), displayName: 'Vercel' }),
      row('superpowers', {
        catalogEntry: entry('superpowers', 'Superpowers', { tier: 'curated' }),
        displayName: 'Superpowers',
        official: false,
      }),
    );
    await mountPanel();
    expect(
      [...host.querySelectorAll<HTMLButtonElement>('.ui-page-tabs__tab')].map((tab) => tab.textContent?.trim()),
    ).toEqual(['Marketplace', 'Installed']);
    expect(host.querySelector('.ext-subbar')).toBeNull();
    app?.unmount();

    customGroupData.push(
      {
        key: 'custom:team-catalog-source:team-catalog',
        id: 'team-catalog',
        pluginId: 'team-catalog-source',
        title: 'Team Catalog',
        rows: [
          row('sprint-board', {
            installId: 'custom:team-catalog-source:team-catalog:sprint-board',
            displayName: 'Sprint Board',
            shortDescription: 'Track sprint tasks',
            official: false,
            customMarketplaceId: 'team-catalog',
            customMarketplaceTitle: 'Team Catalog',
            customInstallSource: 'https://plugins.example.com/sprint-board-1.2.0.zip',
            customVersion: '1.2.0',
          }),
          row('release-checklist', {
            installId: 'custom:team-catalog-source:team-catalog:release-checklist',
            displayName: 'Release Checklist',
            shortDescription: 'Verify release gates',
            official: false,
            customMarketplaceId: 'team-catalog',
            customMarketplaceTitle: 'Team Catalog',
            customInstallSource: 'https://plugins.example.com/release-checklist-2.0.0.zip',
            customVersion: '2.0.0',
          }),
        ],
      },
      {
        key: 'custom:team-catalog-source:staging-catalog',
        id: 'staging-catalog',
        pluginId: 'team-catalog-source',
        title: 'Staging Catalog',
        error: 'HTTP 503',
        rows: [],
      },
    );
    await mountPanel();

    const topTabLabels = () =>
      [...host.querySelectorAll<HTMLButtonElement>('.ui-page-tabs__tab')].map((tab) => tab.textContent?.trim());
    expect(topTabLabels()).toEqual(['Marketplace', 'Team Catalog', 'Staging Catalog', 'Installed']);
    expect(host.querySelector('.ext-subbar')).toBeNull();
    const publicSectionTitles = [...host.querySelectorAll<HTMLElement>('.pp-section')]
      .filter((section) => section.style.display !== 'none')
      .map((section) => section.querySelector('.ext-group-title')?.textContent?.trim());
    expect(publicSectionTitles).toEqual(['Official', 'Curated']);
    expect(host.querySelectorAll('.ext-item')).toHaveLength(2);

    const search = () => host.querySelector<HTMLInputElement>('.ext-search input')!;
    await viewAllResults(search(), 'vercel');
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Vercel']);

    clickButton('Team Catalog');
    await settle();
    expect(host.querySelector('.ext-subbar')).toBeNull();
    expect(host.querySelector('.ext-add-btn')).not.toBeNull();
    expect(search().value).toBe('');
    expect(host.querySelector('.pp-plain-list--grid')).not.toBeNull();
    expect(host.querySelector('.ext-group-title')).toBeNull();
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual([
      'Sprint Board',
      'Release Checklist',
    ]);

    await setInput(search(), 'sprint');
    await settle();
    expect(host.querySelector('.ext-search__suggestion-title')?.textContent).toBe('Sprint Board');
    expect(host.querySelector('.ext-search__suggestion-subtitle')?.textContent).toContain('Team Catalog');

    await viewAllResults(search(), 'sprint');
    expect(host.querySelector('.pp-view--results .pp-plain-list')).not.toBeNull();
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Sprint Board']);

    clickButton('Marketplace');
    await settle();
    expect(search().value).toBe('vercel');
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Vercel']);

    clickButton('Team Catalog');
    await settle();
    expect(search().value).toBe('sprint');
    await submitSearch(search(), 'nonexistent');
    expect(host.querySelectorAll('.ext-item')).toHaveLength(0);
    expect(host.querySelector('.ext-search-empty__title')?.textContent).toBe('No matching plugins');

    host.querySelector<HTMLButtonElement>('.ext-search .ui-search-clear')!.click();
    await settle();
    const sprintRowButton = host.querySelector<HTMLButtonElement>('[data-plugin-row="sprint-board"]')!;
    sprintRowButton.click();
    await settle();
    expect(host.querySelector('.plugin-details__header')?.textContent).toBe('Team Catalog / Sprint Board');
    expect(plugins.loadPluginCapabilities).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'sprint-board' }),
      'custom:team-catalog-source:team-catalog',
    );
    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('Team Catalog');
    expect((document.activeElement as HTMLElement)?.dataset.pluginRow).toBe('sprint-board');

    clickButton('Staging Catalog');
    await settle();
    expect(host.querySelectorAll('.ext-item')).toHaveLength(0);
    expect(host.querySelector('.ui-empty__title')?.textContent).toBe('This marketplace source is unreachable');
    expect(host.querySelector('.ui-empty__hint')?.textContent).toBe('HTTP 503');
    host.querySelector<HTMLButtonElement>('[aria-label="Refresh"]')!.click();
    await settle();
    expect(plugins.refresh).toHaveBeenCalledWith(true);

    customGroupData.splice(1, 1);
    await settle();
    expect(topTabLabels()).toEqual(['Marketplace', 'Team Catalog', 'Installed']);
    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('Marketplace');
  });

  it('renders a ready custom marketplace tab immediately while the public catalog is still loading or unavailable', async () => {
    customGroupData.push({
      key: 'custom:team-catalog-source:team-catalog',
      id: 'team-catalog',
      pluginId: 'team-catalog-source',
      title: 'Team Catalog',
      rows: [
        row('sprint-board', {
          installId: 'custom:team-catalog-source:team-catalog:sprint-board',
          displayName: 'Sprint Board',
          official: false,
          customMarketplaceId: 'team-catalog',
          customMarketplaceTitle: 'Team Catalog',
          customInstallSource: 'https://plugins.example.com/sprint-board-1.0.0.zip',
        }),
      ],
    });
    await mountPanel();
    plugins.state.loading = true;
    plugins.state.catalogLoaded = false;
    plugins.state.customMarketplacesLoaded = true;
    plugins.state.customMarketplacesLoading = false;
    await settle();

    expect(host.querySelector('.ext-state')).not.toBeNull();
    clickButton('Team Catalog');
    await settle();
    expect(host.querySelector('.ext-state')).toBeNull();
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Sprint Board']);

    plugins.state.loading = false;
    plugins.state.catalogLoaded = true;
    plugins.state.catalogError = 'public catalog offline';
    await settle();
    expect(host.querySelector('.ext-load-error')).toBeNull();
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Sprint Board']);
  });

  it('copies share links from the more-actions menu across marketplace, details, and installed rows', async () => {
    customGroupData.push({
      key: 'custom:acme-catalog:acme-internal',
      id: 'acme-internal',
      pluginId: 'acme-catalog',
      title: 'Acme Internal',
      rows: [
        row('demo-board', {
          installId: 'custom:acme-catalog:acme-internal:demo-board',
          displayName: 'Demo Board',
          official: false,
          longDescription: 'Shared team board',
          customMarketplaceId: 'acme-internal',
          customMarketplaceTitle: 'Acme Internal',
          customInstallSource: 'https://plugins.example.com/demo-board-1.0.0.zip',
          shareLink: 'https://plugins.example.com/?install=demo-board',
        }),
      ],
    });
    const remoteShareLink = 'https://plugins.example.com/?install=remote-kit';
    rowData.push(
      row('capability-kit', {
        catalogEntry: entry('capability-kit', 'Capability Kit', { capabilityId: 'capability-kit' }),
        capabilityRequired: true,
        displayName: 'Capability Kit',
      }),
      row('remote-kit', {
        official: false,
        displayName: 'Remote Kit',
        installedPlugin: installed('remote-kit', 'custom', {
          source: 'zip-url',
          originalSource: 'https://plugins.example.com/remote-kit.zip',
        }),
        shareLink: remoteShareLink,
      }),
      row('local-kit', {
        official: false,
        displayName: 'Local Kit',
        installedPlugin: installed('local-kit', 'custom', { originalSource: '/Users/dev/local-kit' }),
      }),
    );
    await mountPanel();

    const openMenu = async (id: string): Promise<HTMLElement> => {
      const item = host.querySelector<HTMLElement>(`[data-plugin-row="${id}"]`)!.closest<HTMLElement>('.ext-item')!;
      item.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
      await settle();
      return item;
    };

    clickButton('Acme Internal');
    await settle();
    const marketItem = await openMenu('demo-board');
    expect(
      [...marketItem.querySelectorAll<HTMLElement>('.plugin-actions__menu .ui-menu-item')]
        .map((item) => item.textContent?.trim()),
    ).toEqual(['View details', 'Copy share link']);
    expect(marketItem.querySelector('.plugin-actions__menu .ui-menu-sep')).toBeNull();
    marketItem.querySelector<HTMLElement>('[data-testid="plugin-menu-copy-share-link"]')!.click();
    await settle();
    expect(fakes.copyText).toHaveBeenLastCalledWith('https://plugins.example.com/?install=demo-board');

    fakes.copyText.mockClear();
    fakes.toast.mockClear();
    clickButton('Demo Board');
    await settle();
    expect(host.querySelector('[data-testid="plugin-detail-share-btn"]')).toBeNull();
    host.querySelector<HTMLButtonElement>('.plugin-details [aria-label="More actions"]')!.click();
    await settle();
    expect(
      [...host.querySelectorAll<HTMLElement>('.plugin-details .plugin-actions__menu .ui-menu-item')]
        .map((item) => item.textContent?.trim()),
    ).toEqual(['Copy share link']);
    expect(host.querySelector('.plugin-details .plugin-actions__menu .ui-menu-sep')).toBeNull();
    host.querySelector<HTMLElement>('.plugin-details [data-testid="plugin-menu-copy-share-link"]')!.click();
    await settle();
    expect(fakes.copyText).toHaveBeenLastCalledWith('https://plugins.example.com/?install=demo-board');
    expect(fakes.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: 'success', title: 'Share link copied' }),
      undefined,
    );

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    clickButton('Marketplace');
    await settle();
    clickButton('Capability Kit');
    await settle();
    expect(host.querySelector('.plugin-details [aria-label="More actions"]')).toBeNull();

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    clickButton('Installed');
    await settle();

    const remoteItem = await openMenu('remote-kit');
    const copyItem = remoteItem.querySelector<HTMLElement>('[data-testid="plugin-menu-copy-share-link"]');
    expect(copyItem?.textContent?.trim()).toBe('Copy share link');
    fakes.copyText.mockResolvedValueOnce(false);
    copyItem!.click();
    await settle();
    expect(fakes.copyText).toHaveBeenLastCalledWith(remoteShareLink);
    expect(fakes.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ tone: 'danger', title: 'Failed to copy the share link' }),
      undefined,
    );

    const localItem = await openMenu('local-kit');
    expect(localItem.querySelector('.plugin-actions__menu')).not.toBeNull();
    expect(localItem.querySelector('[data-testid="plugin-menu-copy-share-link"]')).toBeNull();
  });

  it('renders the Extensions title above the sticky header on the list view', async () => {
    rowData.push(
      row('vercel', {
        catalogEntry: entry('vercel', 'Vercel'),
        displayName: 'Vercel',
      }),
    );
    await mountPanel();

    const title = host.querySelector('.ext-body > .ext-container--title > .ext-page-title');
    expect(title?.textContent?.trim()).toBe('Extensions');
    const fixed = host.querySelector('.ext-fixed')!;
    expect(title!.compareDocumentPosition(fixed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    expect(host.querySelectorAll('.ext-item')).toHaveLength(3);
    expect(host.querySelector('.ext-fixed .ext-toolbar')).not.toBeNull();
    expect(host.querySelector('.ext-scroll--list .ext-item')).not.toBeNull();

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(search, 'ver');
    await settle();
    expect(host.querySelectorAll('.ext-item')).toHaveLength(3);
    expect(host.querySelector('.ext-search__suggestion-title')?.textContent).toBe('Vercel');
    expect(host.querySelector('.ext-search__suggestion')?.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('.ext-search__match')?.textContent).toBe('Ver');
    expect(host.querySelector<HTMLImageElement>('.ext-search__suggestion .plugin-icon__image')?.getAttribute('src')).toBe('https://cdn.example.test/vercel.png');

    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(host.querySelector('.plugin-details__name')?.textContent).toBe('Vercel');
    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();

    const searchAfterBack = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(searchAfterBack, 'missing');
    await settle();
    expect(host.querySelector('.ext-search__empty')?.textContent).toBe('No matching results');

    await submitSearch(searchAfterBack, 'missing');
    expect(host.querySelectorAll('.ext-item')).toHaveLength(0);
    expect(host.querySelector('.ext-search-empty__title')?.textContent).toBe('No matching plugins');

    await viewAllResults(searchAfterBack, 'ver');
    expect(host.querySelector('.pp-view--results .pp-plain-list')).not.toBeNull();
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Vercel']);
    expect(host.querySelector('.ext-item__match')?.textContent).toBe('Ver');

    await viewAllResults(searchAfterBack, 'deploy');
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Vercel']);

    await viewAllResults(searchAfterBack, 'super');
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Superpowers']);
  });

  it('caps search suggestions at five and shows View all results only when more match', async () => {
    for (let index = 1; index <= 6; index += 1) {
      rowData.push(row(`git-${index}`, {
        catalogEntry: entry(`git-${index}`, `Git Tool ${index}`),
        displayName: `Git Tool ${index}`,
        shortDescription: 'Git helper',
      }));
    }
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
      shortDescription: 'Deploy applications',
    }));
    await mountPanel();

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(search, 'vercel');
    await settle();
    expect(host.querySelectorAll('.ext-search__suggestion')).toHaveLength(1);
    expect(host.querySelector('.ext-search__all')).toBeNull();

    await setInput(search, 'git');
    await settle();
    expect(host.querySelectorAll('.ext-search__suggestion')).toHaveLength(5);
    expect(host.querySelector('.ext-search__all')?.textContent?.trim()).toBe('View all results');

    host.querySelector<HTMLElement>('.ext-search__all')!.click();
    await settle();
    expect(host.querySelectorAll('.ext-item')).toHaveLength(6);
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

    expect(host.querySelector('.ext-item__main')?.textContent).toContain('部署前端应用');

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await viewAllResults(search, '部署');
    expect(host.querySelectorAll('.ext-item')).toHaveLength(1);
    await setInput(search, '');

    clickButton('Vercel');
    await settle();
    expect(host.querySelector('.plugin-details__tagline')?.textContent).toBe('部署前端应用');
    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="返回"]')!.click();
    await settle();

    clickButton('已安装');
    await settle();
    expect(host.querySelector('.ext-item__main')?.textContent).toContain('部署前端应用');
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
    const pageTabs = [...host.querySelectorAll<HTMLButtonElement>('.ui-page-tabs__tab')];
    expect(pageTabs.map((tab) => tab.textContent?.trim())).toEqual(['Marketplace', 'Installed']);
    const input = host.querySelector<HTMLInputElement>('.ext-search input')!;

    await viewAllResults(input, 'vercel');
    expect(host.querySelectorAll('.ext-item')).toHaveLength(1);

    clickButton('Installed');
    await settle();
    expect(input.value).toBe('');
    expect(host.querySelectorAll('.ext-item')).toHaveLength(2);

    await submitSearch(input, 'cloud');
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['CloudBase']);

    clickButton('Marketplace');
    await settle();
    expect(input.value).toBe('vercel');
    expect([...host.querySelectorAll('.ext-item__name')].map((el) => el.textContent)).toEqual(['Vercel']);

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

    expect(host.querySelector('.ext-item__main')?.textContent).toContain('Short text');
    expect(host.querySelector('.ext-item__main')?.textContent).not.toContain('Long plugin introduction');
    const image = host.querySelector<HTMLImageElement>('.plugin-icon__image')!;
    expect(image).not.toBeNull();
    image.dispatchEvent(new Event('error'));
    await nextTick();
    expect(host.querySelector('.plugin-icon__image')).toBeNull();

    const rowButton = host.querySelector<HTMLButtonElement>('.ext-item__main')!;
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
    expect(host.querySelector('.ext-item')).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector('.ext-item__main'));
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
    expect(host.querySelector('.plugin-details__header')?.textContent).toContain('Marketplace / Kimi Computer Use');
    expect(details?.textContent).toContain('Official');
    expect(details?.textContent).toContain('Introduction');
    expect(details?.textContent).toContain('Full GUI automation introduction');
    expect(details?.textContent).toContain('MCP');
    expect(details?.textContent).toContain('Background GUI operations');
    expect(details?.textContent).toContain('Skills');
    expect(details?.textContent).toContain('Short GUI usage guide');
    const capabilityItems = details?.querySelectorAll('.ext-item');
    expect(capabilityItems?.[1]?.innerHTML).toContain('M16.5001 8.2002');
    expect(capabilityItems?.[0]?.querySelector('.ext-item__name')?.textContent).toBe('Kimi Computer Use');
    expect(capabilityItems?.[0]?.querySelector('.ext-item__desc')?.textContent).toBe('Background GUI operations');
    expect(capabilityItems?.[1]?.querySelector('.ext-item__name')?.textContent).toBe('Kimi Computer Use');
    expect(capabilityItems?.[1]?.querySelector('.ext-item__desc')?.textContent).toBe('Short GUI usage guide');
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

  it('renders declared hooks below skills with timeout and command', async () => {
    rowData.push(row('guard-plugin', {
      catalogEntry: entry('guard-plugin', 'Guard Plugin'),
      displayName: 'Guard Plugin',
    }));
    await mountPanel('zh');
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [{
        name: 'security-audit',
        displayName: '安全审计技能',
        description: '扫描工作区依赖风险',
      }],
      mcpServers: [],
      hooks: [
        { event: 'PreToolUse', matcher: 'Bash', command: 'node ./hooks/check.mjs', timeout: 5 },
        { event: 'SessionStart', command: './hooks/context.sh' },
      ],
    });

    clickButton('Guard Plugin');
    await settle();

    const group = host.querySelector('[data-testid="plugin-hooks-group"]');
    expect(group?.textContent).toContain('Hooks');
    expect(group?.textContent).toContain('PreToolUse');
    expect(group?.textContent).toContain('超时 5s');
    expect(group?.textContent).toContain('Bash');
    const firstRowTitle = group?.querySelector('.ext-item__title')?.textContent ?? '';
    expect(firstRowTitle.indexOf('Bash')).toBeGreaterThanOrEqual(0);
    expect(firstRowTitle.indexOf('Bash')).toBeLessThan(firstRowTitle.indexOf('超时 5s'));
    expect(group?.textContent).toContain('node ./hooks/check.mjs');
    expect(group?.textContent).toContain('SessionStart');
    expect(group?.textContent).toContain('超时 30s');
    expect(group?.textContent).toContain('./hooks/context.sh');
    const capabilitiesText = host.querySelector('.plugin-capabilities')?.textContent ?? '';
    expect(capabilitiesText.indexOf('安全审计技能')).toBeLessThan(capabilitiesText.indexOf('node ./hooks/check.mjs'));
  });

  it('authorizes local process trust from the hooks section', async () => {
    const untrustedGovernance: NonNullable<AppPluginSummary['uiGovernance']> = {
      pluginId: 'guard-local',
      trustLevel: 'local-process',
      localProcessTrusted: false,
      declaredPermissions: {},
      grantedPermissions: {},
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: {},
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      settingsSchema: [],
      settings: {},
      secretSetKeys: [],
      dataDirBytes: 0,
    };
    rowData.push(row('guard-local', {
      installedPlugin: installed('guard-local', 'custom', {
        trustLevel: 'local-process',
        hookCount: 1,
        uiGovernance: untrustedGovernance,
      }),
      displayName: 'Guard Local',
    }));
    await mountPanel('zh', (shelf) => {
      vi.mocked(shelf.approvePendingPermissions).mockImplementation(async (id, opts) => {
        const target = rowData.find((item) => item.id === id)?.installedPlugin;
        if (target === undefined) return undefined;
        target.uiGovernance = {
          ...untrustedGovernance,
          localProcessTrusted: opts?.localProcessTrusted === true,
        };
        return target.uiGovernance;
      });
      vi.mocked(shelf.loadPluginCapabilities).mockResolvedValue({
        skills: [],
        mcpServers: [],
        trustLevel: 'local-process',
        hooks: [{ event: 'PreToolUse', matcher: 'Bash', command: 'node ./hooks/check.mjs', timeout: 5 }],
      });
    });

    requestPluginsInstalledListFocus();
    await settle();
    clickButton('Guard Local');
    await settle();

    const group = host.querySelector('[data-testid="plugin-hooks-group"]');
    expect(group?.textContent).toContain('未生效');
    expect(group?.textContent).toContain('node ./hooks/check.mjs');

    host.querySelector<HTMLButtonElement>('[data-testid="plugin-hooks-authorize-btn"]')?.click();
    await settle();

    const checkbox = document.body.querySelector<HTMLElement>('[data-testid="plugin-local-process-checkbox"]');
    const checkboxInput = checkbox?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? checkbox;
    checkboxInput?.click();
    await settle();
    document.body.querySelector<HTMLButtonElement>('[data-testid="plugin-permission-confirm"]')?.click();
    await settle();

    expect(plugins.approvePendingPermissions).toHaveBeenCalledWith('guard-local', { localProcessTrusted: true });
    expect(group?.textContent).toContain('生效中');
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

    const item = host.querySelector('.ext-item');
    expect(item?.querySelector('.ext-item__desc')).toBeNull();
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

    expect(host.querySelector('.plugin-details__header')?.textContent).toBe('Installed / Plugins / CloudBase');

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('Installed');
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
    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('Marketplace');
  });

  it('shows marketplace error states for refresh failure, unavailable catalog, and initial load failure', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel('zh');
    fakes.toast.mockClear();
    vi.mocked(plugins.refresh).mockImplementationOnce(async () => {
      plugins.state.catalogError = 'refresh offline';
    });

    host.querySelector<HTMLButtonElement>('[aria-label="刷新"]')!.click();
    await settle();

    expect(plugins.refresh).toHaveBeenCalledWith(true);
    expect(lastToast()).toMatchObject({
      layout: 'bar',
      tone: 'danger',
      title: '刷新失败',
      actions: [expect.objectContaining({ label: '重试' })],
    });
    expect(lastToast()).not.toHaveProperty('message');
    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('插件市场目录暂不可用');
    expect(host.querySelector('.ext-load-error__hint')?.textContent).toBe('已安装的插件仍可在「已安装」中管理');
    expect([...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')].map((button) => button.textContent?.trim()))
      .toEqual(['重试']);
    expect(host.querySelectorAll('.ext-item')).toHaveLength(0);

    vi.mocked(plugins.refresh).mockClear();
    const dismiss = vi.fn();
    lastToast().actions?.[0]?.onClick({ dismiss });
    await settle();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(plugins.refresh).toHaveBeenCalledWith(true);

    vi.mocked(plugins.refresh).mockClear();
    host.querySelector<HTMLButtonElement>('.ext-load-error button')!.click();
    await settle();
    expect(plugins.refresh).toHaveBeenCalledWith(true);

    plugins.state.catalogError = null;
    plugins.state.capabilitiesLoadFailed = true;
    await settle();
    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('插件市场目录暂不可用');
    expect(host.querySelectorAll('.ext-item')).toHaveLength(0);

    plugins.state.capabilitiesLoadFailed = false;
    plugins.state.catalogLoaded = false;
    plugins.state.catalogError = 'Plugin marketplace is unavailable: fetch failed';
    plugins.state.catalogErrorKind = 'network';
    await settle();
    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('加载失败，请检查网络后重试');
    expect([...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')].map((button) => button.textContent?.trim()))
      .toEqual(['重试']);

    const rejected = 'Plugin marketplace is unavailable: Stored token for "kimi-code" was rejected; re-login required.';
    plugins.state.catalogError = rejected;
    plugins.state.catalogErrorKind = 'other';
    await settle();
    expect(host.querySelector('.ext-load-error__raw .ui-log-block__content')?.textContent).toBe(rejected);
    expect([...host.querySelectorAll<HTMLButtonElement>('.ext-load-error__actions button')].map((button) => button.textContent?.trim()))
      .toEqual(['重试']);

    fakes.copyText.mockClear();
    host.querySelector<HTMLButtonElement>('.ext-load-error__raw .ui-log-block__copy')!.click();
    await settle();
    expect(fakes.copyText).toHaveBeenCalledWith(rejected);
    expect(lastToast()).toMatchObject({ tone: 'success', title: '已复制错误信息' });
  });

  it('keeps focus on the header refresh button with busy semantics while a refresh is in flight', async () => {
    await mountPanel('zh');
    vi.mocked(plugins.refresh).mockClear();
    const pending = Promise.withResolvers<void>();
    vi.mocked(plugins.refresh).mockImplementationOnce(() => pending.promise);

    const refreshBtn = host.querySelector<HTMLButtonElement>('[aria-label="刷新"]')!;
    refreshBtn.focus();
    refreshBtn.click();
    await nextTick();

    expect(plugins.refresh).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(refreshBtn);
    expect(refreshBtn.getAttribute('aria-busy')).toBe('true');
    expect(refreshBtn.getAttribute('aria-disabled')).toBe('true');

    refreshBtn.click();
    expect(plugins.refresh).toHaveBeenCalledTimes(1);

    pending.resolve();
    await settle();
    refreshBtn.click();
    await settle();
    expect(plugins.refresh).toHaveBeenCalledTimes(2);
  });

  it('shows a centered empty hint in the custom group when only marketplace plugins are installed', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace', { displayName: 'Vercel' }),
      displayName: 'Vercel',
    }));
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    const custom = host.querySelector('[data-origin="custom"]');
    expect(custom?.querySelector('.ext-inline-empty__title')?.textContent).toBe('暂无自定义插件');
    expect(custom?.querySelector('.ext-inline-empty__hint')?.textContent).toBe('点击右上角「添加插件」安装自己的插件');

    host.querySelector<HTMLButtonElement>('.ext-add-btn')!.click();
    await settle();
    expect(document.body.querySelector('[role="dialog"][aria-label="安装自定义插件"]')).not.toBeNull();
  });

  it('collapses installed plugin groups over five rows and toggles them', async () => {
    for (let index = 1; index <= 7; index += 1) {
      rowData.push(row(`plugin-${index}`, {
        catalogEntry: entry(`plugin-${index}`, `Plugin ${index}`),
        installedPlugin: installed(`plugin-${index}`, 'marketplace', { displayName: `Plugin ${index}` }),
        displayName: `Plugin ${index}`,
      }));
    }
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    const section = () => host.querySelector<HTMLElement>('[data-origin="marketplace"]')!;
    const names = () => [...section().querySelectorAll('.ext-item__name')].map((el) => el.textContent?.trim());
    const toggle = () => section().querySelector<HTMLButtonElement>('.ext-toggle-row');

    expect(names()).toHaveLength(5);
    expect(toggle()?.textContent?.trim()).toBe('展开更多（2）');

    toggle()!.click();
    await settle();
    expect(names()).toHaveLength(7);
    expect(toggle()?.textContent?.trim()).toBe('收起');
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
    expect(host.querySelector('.ext-item .plugin-actions .ui-button')?.textContent).toContain('Update');
    expect(host.querySelector('.ext-item')?.textContent).not.toContain('2.0.0');
    clickButton('CloudBase');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('Update to v2.0.0');
    expect(details.querySelector('.plugin-details__current-version')?.textContent?.trim()).toBe('v1.2.3');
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
    expect(details.querySelector('.plugin-details__version')).toBeNull();
    expect(details.querySelector('.plugin-details__current-version')?.textContent?.trim()).toBe('v2.0.0');
    expect(fakes.toast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'success', title: 'Updated CloudBase to v2.0.0', duration: 3_000 }),
      undefined,
    );

    host.querySelector<HTMLButtonElement>('.plugin-actions [aria-label="More actions"]')!.click();
    await settle();
    expect([...host.querySelectorAll('.plugin-actions__menu .ui-menu-item')].at(-1)?.textContent).toContain('Uninstall');
  });

  it('marks broken plugins with a red warning icon and a disabled off switch in list and details', async () => {
    rowData.push(
      row('broken-scripts', {
        installedPlugin: installed('broken-scripts', 'custom', {
          displayName: 'broken-scripts',
          enabled: true,
          state: 'error',
          hasErrors: true,
          source: 'local-path',
          originalSource: '/Users/test/code/my-scripts',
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

    const brokenRow = host.querySelector<HTMLElement>('[data-plugin-row="broken-scripts"]')!.closest('.ext-item')!;
    const title = brokenRow.querySelector<HTMLElement>('.ext-item__title')!;
    expect(title.children[0]?.classList.contains('ext-item__name')).toBe(true);
    const brokenIcon = title.children[1]?.querySelector<HTMLElement>('.plugin-broken-badge');
    expect(brokenIcon?.getAttribute('role')).toBe('img');
    expect(brokenIcon?.getAttribute('tabindex')).toBe('0');
    expect(brokenIcon?.getAttribute('aria-label')).toBe('插件文件已损坏，无法使用。需要重新安装或修复插件');
    const rowSwitch = brokenRow.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(rowSwitch.getAttribute('aria-checked')).toBe('false');
    expect(rowSwitch.disabled).toBe(true);
    expect(brokenRow.textContent).not.toContain('"skills" path');

    host.querySelector<HTMLButtonElement>('[data-plugin-row="broken-scripts"]')!.click();
    await settle();
    expect(host.querySelector('.plugin-details__path')?.textContent).toBe('~/code/my-scripts');
    const detailNameLine = host.querySelector<HTMLElement>('.plugin-details__name-line')!;
    expect(detailNameLine.children[0]?.classList.contains('plugin-details__name')).toBe(true);
    expect(detailNameLine.children[1]?.querySelector('.plugin-broken-badge')?.getAttribute('aria-label'))
      .toBe('插件文件已损坏，无法使用。需要重新安装或修复插件');
    const detailSwitch = host.querySelector<HTMLButtonElement>('.plugin-details [role="switch"]')!;
    expect(detailSwitch.getAttribute('aria-checked')).toBe('false');
    expect(detailSwitch.disabled).toBe(true);
    expect(host.querySelector('.plugin-details')?.textContent).not.toContain('"skills" path');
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
    expect(sections[0]?.querySelector('.ext-item__desc')).toBeNull();
    expect(sections[1]?.textContent).toContain('From marketplace');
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
    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent).toContain('Installed');
    expect(host.querySelector('[data-origin="custom"]')?.textContent).toContain('Custom plugin');
  });

  it('lands on the Installed plugins tab after a custom install even if MCP was selected earlier', async () => {
    await mountPanel();
    clickButton('Installed');
    await settle();
    clickButton('MCP');
    await settle();
    clickButton('Marketplace');
    await settle();

    await openAddPluginDialog();
    await settle();
    const input = customDialog()!.querySelector<HTMLInputElement>('input')!;
    await setInput(input, 'https://example.test/custom.zip');
    customDialog()!.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();

    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent).toContain('Installed');
    expect(host.querySelector('.ext-kind-tab[aria-selected="true"]')?.textContent?.trim()).toBe('Plugins');
  });

  it('clears a previous installed plugins search filter after a custom install', async () => {
    rowData.push(row('supa-plugin', {
      catalogEntry: entry('supa-plugin', 'Supa Plugin'),
      installedPlugin: installed('supa-plugin', 'marketplace', { displayName: 'Supa Plugin' }),
      displayName: 'Supa Plugin',
    }));
    await mountPanel();
    clickButton('Installed');
    await settle();
    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(search, 'supa');
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(search.value).toBe('supa');

    clickButton('Marketplace');
    await settle();
    await openAddPluginDialog();
    await settle();
    const input = customDialog()!.querySelector<HTMLInputElement>('input')!;
    await setInput(input, 'https://example.test/custom.zip');
    customDialog()!.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();

    expect(host.querySelector('.ext-kind-tab[aria-selected="true"]')?.textContent?.trim()).toBe('Plugins');
    expect(host.querySelector<HTMLInputElement>('.ext-search input')?.value).toBe('');
    expect(host.querySelector('[data-origin="custom"]')?.textContent).toContain('Custom plugin');
  });

  it('lands on the Installed plugins sub-tab when navigation requests the installed tab', async () => {
    await mountPanel();
    clickButton('Installed');
    await settle();
    clickButton('MCP');
    await settle();
    clickButton('Marketplace');
    await settle();

    useExtensionsNavigation().openExtensions({ tab: 'installed' });
    await settle();

    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent).toContain('Installed');
    expect(host.querySelector('.ext-kind-tab[aria-selected="true"]')?.textContent?.trim()).toBe('Plugins');
  });

  it('asks to overwrite when a custom install matches an installed plugin and keeps the input on cancel', async () => {
    rowData.push(row('team-kit', {
      catalogEntry: entry('team-kit', 'Team Kit', { version: '1.0.0' }),
      installedPlugin: installed('team-kit', 'marketplace', { displayName: 'Team Kit', version: '1.0.0' }),
      displayName: 'Team Kit',
    }));
    const conflict = {
      pluginId: 'team-kit',
      displayName: 'Team Kit',
      incomingDisplayName: 'Team Kit',
      incomingVersion: '2.0.0',
    };
    await mountPanel();
    vi.mocked(plugins.installSource)
      .mockResolvedValueOnce({ status: 'conflict', conflict })
      .mockResolvedValueOnce({ status: 'conflict', conflict })
      .mockResolvedValueOnce({ status: 'installed', displayName: 'Team Kit' });
    await openAddPluginDialog();
    await settle();
    const input = customDialog()!.querySelector<HTMLInputElement>('input')!;
    await setInput(input, 'https://example.test/team-kit.zip');

    const submit = () => customDialog()!.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    const confirm = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
      .find((item) => item.textContent?.includes('Install plugin with the same name'));

    submit();
    await settle();
    expect(customDialog()).toBeNull();
    expect(confirm()?.textContent).toContain('v2.0.0 | ZIP URL');
    expect(confirm()?.textContent).toContain('v1.0.0 | From marketplace');

    expect(fakes.track).toHaveBeenCalledWith('extension_manage_overwrite_dialog', { target_type: 'plugin', action: 'view' });

    [...confirm()!.querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === 'Cancel')!
      .click();
    await settle();
    expect(confirm()).toBeUndefined();
    expect(customDialog()?.querySelector('input')?.value).toBe('https://example.test/team-kit.zip');
    const cancelEvents = fakes.track.mock.calls.filter(
      ([event, payload]) => event === 'extension_manage_overwrite_dialog' && (payload as { action: string }).action === 'cancel',
    );
    expect(cancelEvents).toHaveLength(1);

    submit();
    await settle();
    [...confirm()!.querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === 'Replace')!
      .click();
    await settle();

    expect(plugins.installSource).toHaveBeenLastCalledWith('https://example.test/team-kit.zip', { overwrite: true });
    expect(confirm()).toBeUndefined();
    expect(customDialog()).toBeNull();
  });

  it('asks to overwrite when installing a marketplace plugin over a same-id custom plugin', async () => {
    rowData.push(
      row('team-kit', {
        installedPlugin: installed('team-kit', 'custom', { displayName: 'Team Kit Custom', version: '0.1.3' }),
        official: false,
        displayName: 'Team Kit Custom',
      }),
      row('team-kit', {
        installId: 'team-kit',
        catalogEntry: entry('team-kit', 'Team Kit', { version: '0.1.1' }),
        displayName: 'Team Kit',
      }),
    );
    await mountPanel('zh');
    vi.mocked(plugins.installRow)
      .mockResolvedValueOnce('conflict' as never)
      .mockResolvedValueOnce('installed');
    vi.mocked(plugins.lastConflictFor).mockReturnValue({
      pluginId: 'team-kit',
      displayName: 'Team Kit Custom',
      incomingDisplayName: 'Team Kit',
      incomingVersion: '0.1.1',
    });

    quickInstallButton().click();
    await settle();

    const confirm = [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
      .find((item) => item.textContent?.includes('安装同名插件'));
    expect(confirm?.textContent).toContain('v0.1.1｜来自市场');
    expect(confirm?.textContent).toContain('Team Kit Custom');
    expect(confirm?.textContent).toContain('v0.1.3｜自定义');

    [...confirm!.querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === '替换')!
      .click();
    await settle();

    expect(plugins.installRow).toHaveBeenLastCalledWith(
      expect.objectContaining({ installId: 'team-kit' }),
      expect.objectContaining({ overwrite: true }),
    );
  });

  it('keeps custom install errors in the modal as a short message', async () => {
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
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('Installation failed. Please try again later');
    expect(dialog.querySelector('.pp-custom-hint')).toBeNull();
    expect(dialog.textContent).not.toContain('bad zip');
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

  it('shows an unsupported marketplace capability with a hover ban icon and a disabled install button in details', async () => {
    rowData.push(row('kimi-cu', {
      installId: 'kimi-cu',
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu' }),
      capability: {
        id: 'kimi-cu',
        pluginId: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'Computer control',
        supported: false,
        unsupportedReason: { code: 'macos-version', minVersion: '14.0' },
        state: 'unsupported',
        steps: [],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Computer Use',
    }));
    await mountPanel('zh');

    const reason = '当前设备不支持安装：Kimi Computer Use 需要 macOS 14.0 及以上';
    const ban = host.querySelector<HTMLElement>('.ext-item .plugin-actions__unsupported')!;
    expect(ban.getAttribute('aria-label')).toBe(reason);
    expect(host.querySelector('.ext-item .plugin-status')).toBeNull();
    ban.click();
    await settle();
    expect(plugins.setupCapability).not.toHaveBeenCalled();
    expect(plugins.installRow).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('[data-plugin-row="kimi-cu"]')!.click();
    await settle();
    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.plugin-details__unsupported')).toBeNull();
    const disabledInstall = details.querySelector<HTMLElement>('.plugin-actions__disabled-install')!;
    const installButton = disabledInstall.querySelector<HTMLButtonElement>('button')!;
    expect(installButton.textContent?.trim()).toBe('安装');
    expect(installButton.disabled).toBe(true);
    expect(await hoverTooltipText(disabledInstall)).toBe(reason);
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

    expect(host.querySelector('.ext-item .plugin-actions .ui-button')).toBeNull();
    expect(host.querySelector('.ext-item .plugin-actions [role="switch"]')).not.toBeNull();
    expect(host.querySelector('.ext-item .plugin-actions [aria-label="More actions"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Repair');
    expect(host.textContent).not.toContain('Incomplete steps');
    expect(host.textContent).not.toContain('Accessibility permission');
    expect(host.textContent).not.toContain('denied');
    expect(plugins.installRow).not.toHaveBeenCalled();

    rowData[0]!.capability!.install = { running: true, step: 'daemon', percent: 42 };
    await nextTick();
    const busyButton = host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions .ui-button')!;
    expect(busyButton.getAttribute('aria-busy')).toBe('true');
    expect(busyButton.querySelector('.ui-button__spinner')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions [role="switch"]')?.disabled).toBe(true);
    expect(host.querySelector('.ext-item .plugin-actions [aria-label="More actions"]')).toBeNull();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.textContent).not.toContain('Background service');
    expect(host.textContent).not.toContain('42%');
  });

  it('shows loading on the action button while a capability install is running and restores actions after settlement', async () => {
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

    const rowActions = '.ext-item .plugin-actions';
    expect(host.querySelector(`${rowActions} .ui-button`)?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector(`${rowActions} .ui-button__spinner`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [role="switch"]`)?.disabled).toBe(true);
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).toBeNull();

    clickButton('Kimi Browser Extension');
    await settle();
    const detailActions = '.plugin-details .plugin-actions';
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} .ui-button`)?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector(`${detailActions} .ui-button__spinner`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} .ui-button`)?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} [role="switch"]`)?.disabled).toBe(true);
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
    expect(host.querySelector(`${rowActions} .plugin-actions__installed`)?.getAttribute('aria-label')).toBe('Installed');
    expect(host.querySelector(`${rowActions} [role="switch"]`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [role="switch"]`)?.disabled).toBe(false);
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [aria-label="More actions"]`)?.disabled).toBe(false);
  });

  it('keeps the update button in a loading state during a marketplace update and restores actions when it fails or succeeds', async () => {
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

    const rowActions = '.ext-item .plugin-actions';
    const rowUpdateButton = host.querySelector<HTMLButtonElement>(`${rowActions} .ui-button`)!;
    expect(rowUpdateButton.getAttribute('aria-busy')).toBe('true');
    expect(rowUpdateButton.textContent?.trim()).toBe('Update');
    expect(host.querySelector(`${rowActions} .ui-button__spinner`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [role="switch"]`)?.disabled).toBe(true);
    expect(host.querySelector(`${rowActions} [aria-label="More actions"]`)).toBeNull();

    clickButton('Vercel');
    await settle();
    const detailActions = '.plugin-details .plugin-actions';
    const detailUpdateButton = host.querySelector<HTMLButtonElement>(`${detailActions} .ui-button`)!;
    expect(detailUpdateButton.getAttribute('aria-busy')).toBe('true');
    expect(detailUpdateButton.textContent?.trim()).toBe('Update');
    expect(host.querySelector(`${detailActions} .ui-button__spinner`)).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>(`${detailActions} [role="switch"]`)?.disabled).toBe(true);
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
    expect(host.querySelector(`${rowActions} .ui-button`)?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector<HTMLButtonElement>(`${rowActions} [role="switch"]`)?.disabled).toBe(true);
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
        '.ext-item .plugin-actions [aria-label="More actions"]',
      )!;
      trigger.click();
      await settle();

      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(host.querySelectorAll('.ext-item .plugin-actions__menu .ui-menu-item').length).toBe(2);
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

      expect(host.querySelector('.ext-item .plugin-actions [aria-label="More actions"]')).toBeNull();
      expect(host.querySelector('.plugin-actions__menu')).toBeNull();
      expect(removeDocumentListener).toHaveBeenCalledWith('mousedown', docMouseDown);
      expect(removeDocumentListener).toHaveBeenCalledWith('keydown', docKeyDown);
      expect(removeWindowListener).toHaveBeenCalledWith('resize', winResize);
      expect(removeWindowListener).toHaveBeenCalledWith('blur', winBlur);

      plugins.state.busy['vercel:install'] = undefined;
      await settle();

      const restoredTrigger = host.querySelector<HTMLButtonElement>(
        '.ext-item .plugin-actions [aria-label="More actions"]',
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
    const busyQuickInstall = quickInstallButton();
    expect(busyQuickInstall.disabled).toBe(true);
    expect(busyQuickInstall.querySelector('.ui-spinner')).not.toBeNull();
    expect(host.querySelector('.ext-item .plugin-actions [role="switch"]')).toBeNull();
    expect(host.querySelector('.ext-item .plugin-actions [aria-label="More actions"]')).toBeNull();

    plugins.state.busy['vercel:install'] = undefined;
    plugins.state.rowErrors['vercel'] = 'download failed';
    await nextTick();

    expect(quickInstallButton().getAttribute('aria-label')).toBe('Install');
    expect(quickInstallButton().disabled).toBe(false);
    expect(host.querySelector('.ext-item .plugin-status__error')?.textContent).toBe('download failed');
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
    expect(host.querySelector('.ext-item .plugin-actions [role="switch"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions [role="switch"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions [aria-label="More actions"]')?.disabled).toBe(true);

    plugins.state.busy['vercel:toggle'] = undefined;
    plugins.state.busy['vercel:remove'] = true;
    await nextTick();
    expect(host.querySelector('.ext-item .plugin-actions [role="switch"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions [aria-label="More actions"]')?.disabled).toBe(true);
  });

  it('disables installation for a cloud-only row and explains the boundary', async () => {
    rowData.push(row('cloud-only', {
      catalogEntry: entry('cloud-only', 'Cloud only', { platforms: ['cloud'] }),
      displayName: 'Cloud only',
      cloudOnly: true,
    }));
    await mountPanel();

    expect(host.textContent).toContain('Cloud installation isn’t supported yet');
    expect(host.querySelector('.ext-item .plugin-actions .ui-button')).toBeNull();
  });

  it('keeps the local install action for a cloud plus local row', async () => {
    const localRow = row('cloud-local', {
      catalogEntry: entry('cloud-local', 'Cloud local', { platforms: ['cloud', 'macos'] }),
      displayName: 'Cloud local',
      cloudOnly: false,
    });
    rowData.push(localRow);
    await mountPanel();

    const installButton = quickInstallButton();
    expect(installButton.getAttribute('aria-label')).toBe('Install');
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

    expect(host.querySelector('.ext-item .plugin-actions .ui-button')).toBeNull();
    expect(host.querySelector('.ext-item .plugin-actions')?.textContent).not.toContain('Update');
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
    const badge = host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions__slot button')!;
    expect(badge.textContent).toContain('Configure');

    badge.click();
    await settle();
    expect(guideDialog()).not.toBeNull();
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

    const actions = [...host.querySelectorAll<HTMLElement>('.ext-item')]
      .map((item) => rowActionButton(item));
    expect(actions.map((action) => action.getAttribute('aria-label') ?? action.textContent?.trim())).toEqual(['Install', 'Update']);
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

    const badge = host.querySelector<HTMLElement>('.ext-item .plugin-membership-badge')!;
    expect(badge.textContent?.trim()).toBe('会员');
    expect(badge.getAttribute('title')).toBe('仅会员可用');

    quickInstallButton().click();
    await settle();
    expect(plugins.installRow).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Kimi Datasource');
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Kimi Datasource',
    );
    expect(
      dialog.querySelector<HTMLImageElement>('.ui-dialog__head .plugin-icon__image')?.getAttribute('src'),
    ).toBe('https://cdn.example.test/kimi-datasource.png');
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度',
    );
    expect(dialog.textContent).not.toContain('升级');

    dialog.querySelector<HTMLButtonElement>('.confirm-dialog__cancel')!.click();
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(plugins.installRow).not.toHaveBeenCalled();

    quickInstallButton().click();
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

    quickInstallButton().click();
    await settle();
    expect(plugins.installRow).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Kimi Datasource');
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Kimi Datasource',
    );
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度，请登录会员后使用',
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

    quickInstallButton().click();
    await settle();
    expect(plugins.installRow).not.toHaveBeenCalled();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-label')).toBe('Kimi Datasource');
    expect(dialog.querySelector('.ui-dialog__head .plugin-actions__credit-name')?.textContent?.trim()).toBe(
      'Kimi Datasource',
    );
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度，请升级会员后使用',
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
    quickInstallButton().click();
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
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度，请升级会员后使用',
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

    quickInstallButton().click();
    await settle();

    expect(fakes.refreshMembership).toHaveBeenCalledTimes(1);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector('.confirm-dialog__message')?.textContent?.trim()).toBe(
      '使用该插件时，Kimi 会调用相应工具或服务，并按实际用量消耗会员额度',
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

    quickInstallButton().click();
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

    const badge = host.querySelector<HTMLElement>('.ext-item .plugin-membership-badge')!;
    expect(badge.textContent?.trim()).toBe('Member');
    expect(badge.getAttribute('title')).toBe('Available to members only');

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

    const rows = [...host.querySelectorAll<HTMLElement>('.ext-item')];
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
    quickInstallButton().click();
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

    quickInstallButton().click();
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
    )!.closest('.ext-item')!.querySelector<HTMLButtonElement>('.plugin-actions__quick-install')!.click();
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
      rowActionButton(
        host.querySelector<HTMLButtonElement>(`[data-plugin-row="${id}"]`)!.closest('.ext-item')!,
      ).click();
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
    const button = host.querySelector<HTMLButtonElement>('.ext-item__actions button');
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
    host.querySelector<HTMLButtonElement>('[data-plugin-row="vercel"]')!.click();
    await settle();

    const details = host.querySelector('.plugin-details')!;
    const progress = details.querySelector<HTMLElement>('.plugin-capabilities__auth-progress')!;
    expect(progress.querySelector('.ext-status-badge--muted')?.textContent).toContain('Waiting for authorization…');
    expect(details.querySelector('.plugin-capabilities__authorization-note')).toBeNull();
    expect(details.textContent).not.toContain('The browser did not open the page');
    const authorizationLink = progress.querySelector<HTMLButtonElement>('button[aria-label="Open authorization link"]')!;
    expect(authorizationLink).not.toBeNull();
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      authorizationLink.click();
      expect(openSpy).toHaveBeenCalledWith('https://auth.example.test/authorize', '_blank', 'noopener,noreferrer');
    } finally {
      openSpy.mockRestore();
    }
    details.querySelector<HTMLButtonElement>('.ext-item__actions [aria-label="More actions"]')!.click();
    await settle();
    [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
      .find((menuItem) => menuItem.textContent?.trim() === 'Cancel authorization')!
      .click();
    await settle();
    expect(authorization.cancel).toHaveBeenCalledWith('plugin-vercel:vercel');

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-required',
      phase: 'idle',
      cancelled: true,
    };
    await nextTick();
    expect(details.textContent).not.toContain('Authorization cancelled');
    expect(details.querySelector('.ext-item__actions button')?.textContent).toBe('Authorize');

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-required',
      phase: 'idle',
      error: 'failed to start OAuth flow: software statement is invalid',
    };
    await nextTick();
    expect(details.querySelector('.ext-item__title .ext-status-badge--danger')).toBeNull();
    expect(details.querySelector('.ext-item__title .ext-status-badge--warning')?.textContent).toContain('Pending authorization');
    expect(details.querySelector('.ext-item__actions button')?.textContent).toBe('Authorize');

    authorization.states['plugin-vercel:vercel'] = {
      status: 'oauth-authorized',
      phase: 'idle',
    };
    await nextTick();
    expect(details.querySelector('.ext-item__title .ext-status-badge--success')?.textContent?.trim()).toBe('Authorized');
    expect(details.textContent).not.toContain('OAuth completed. MCP connected.');
    expect(details.querySelector('.plugin-capabilities__authorization-note')).toBeNull();
    expect(details.querySelectorAll('.ext-item__actions button')).toHaveLength(1);

    const openResetMenu = async () => {
      details.querySelector<HTMLButtonElement>('.ext-item__actions [aria-label="More actions"]')!.click();
      await nextTick();
      const item = [...document.body.querySelectorAll<HTMLButtonElement>('.ext-row-menu__menu [role="menuitem"]')]
        .find((menuItem) => menuItem.textContent?.trim() === 'Cancel authorization')!;
      expect(item).toBeDefined();
      item.click();
      await nextTick();
    };

    await openResetMenu();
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

    await openResetMenu();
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
    expect(details.querySelectorAll('.ext-item__actions button')).toHaveLength(0);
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
    expect(details.textContent).toContain('From marketplace');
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

    const pending = host.querySelector('.ext-item__title .ext-status-badge--warning');
    expect(pending?.textContent?.trim()).toBe('待授权');
    expect(host.querySelector('.ext-item__title .ext-status-badge--danger')).toBeNull();
    expect(host.querySelector('.ext-item__actions button')?.textContent?.trim()).toBe('授权');
  });

  it('keeps the authorized badge and reset menu when a previous reset failed', async () => {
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

    expect(host.querySelector('.ext-item__title .ext-status-badge--success')?.textContent?.trim()).toBe('Authorized');
    expect(host.querySelector('.ext-item__actions [aria-label="More actions"]')).not.toBeNull();
  });

  it('toasts and returns to pending authorization when authorizing from plugin details fails', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      installedPlugin: installed('vercel', 'marketplace'),
      displayName: 'Vercel',
    }));
    await mountPanel('zh');
    authorization.states['plugin-vercel:vercel'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(plugins.loadPluginCapabilities).mockResolvedValue({
      skills: [],
      mcpServers: [{ name: 'vercel', runtimeName: 'plugin-vercel:vercel', enabled: true, transport: 'http' }],
    });
    vi.mocked(authorization.authorize).mockImplementationOnce(async () => {
      authorization.states['plugin-vercel:vercel'] = {
        status: 'oauth-required',
        phase: 'idle',
        error: 'Incompatible auth server: does not support dynamic client registration',
        errorKind: 'config',
      };
    });

    clickButton('已安装');
    await nextTick();
    clickButton('Vercel');
    await settle();
    fakes.toast.mockClear();
    host.querySelector<HTMLButtonElement>('.ext-item__actions button')!.click();
    await settle();

    expect(fakes.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        tone: 'danger',
        title: '授权失败，请检查 MCP 配置中的认证信息',
        actions: [expect.objectContaining({ label: '复制错误详情' })],
      }),
      undefined,
    );
    const failureToast = fakes.toast.mock.calls.find(([options]) => options.title === '授权失败，请检查 MCP 配置中的认证信息')?.[0];
    failureToast?.actions?.[0]?.onClick({ dismiss: vi.fn() });
    await settle();
    expect(fakes.copyText).toHaveBeenCalledWith('Incompatible auth server: does not support dynamic client registration');
    expect(fakes.toast).toHaveBeenLastCalledWith(expect.objectContaining({ tone: 'success', title: '已复制' }), undefined);
    expect(host.querySelector('.ext-item__title .ext-status-badge--warning')?.textContent?.trim()).toBe('待授权');
    expect(host.querySelector('.ext-item__actions button')?.textContent?.trim()).toBe('授权');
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

    expect(host.querySelector('.ext-item__actions')).toBeNull();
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

    expect(host.querySelector('.ext-item__actions')).toBeNull();
    expect(host.querySelector('.ext-item__title')?.textContent).not.toContain('Authorized');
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

    const button = host.querySelector<HTMLButtonElement>('.ext-item__actions button');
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

        quickInstallButton().click();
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
    expect(host.querySelector('.ext-item .ext-status-badge--warning')?.textContent?.trim()).toBe('Pending setup');
    expect(host.querySelector('.plugin-row__trailing button')?.textContent).toBe('Configure');
    clickButton('Kimi Browser Extension');
    await settle();

    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('Update to v1.11.4');
    expect(details.querySelector('.plugin-details__current-version')?.textContent?.trim()).toBe('v1.11.3');
    const badge = details.querySelector<HTMLButtonElement>('.plugin-actions__slot button')!;
    expect(badge.textContent).toContain('Configure');

    details.querySelector<HTMLButtonElement>('.plugin-actions > .ui-button')!.click();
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
    expect(host.querySelector('.plugin-details .ext-status-badge')).toBeNull();
    expect(host.querySelector('.plugin-details__version')?.textContent?.trim()).toBe('Update to v1.11.4');
    expect(host.querySelector('.plugin-details__current-version')?.textContent?.trim()).toBe('v1.11.3');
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

  it('offers repair in WebBridge details when the daemon is not running and hides the badge while installing', async () => {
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
    expect(host.querySelector('.plugin-details .ext-status-badge')?.textContent?.trim()).toBe('Pending setup');
    expect(
      [...host.querySelectorAll<HTMLButtonElement>('.plugin-details .plugin-actions .ui-button')]
        .map((button) => button.textContent?.trim()),
    ).toEqual(['Repair']);

    rowData[0]!.capability!.steps[0] = { id: 'daemon', state: 'ok' };
    rowData[0]!.capability!.install = { running: true, step: 'daemon' };
    await settle();
    expect(host.querySelector('.plugin-details .ext-status-badge')).toBeNull();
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

      const badge = host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions__slot button')!;
      expect(badge.textContent).toContain('Configure');
      badge.click();
      await flushAsync();

      expect(plugins.requestCapabilityPermissions).toHaveBeenCalledWith('kimi-cu');
      expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).not.toBeNull();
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
      expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).toBeNull();
      expect(host.querySelector('.plugin-details .ext-status-badge')).toBeNull();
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

    host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions__slot button')!.click();
    await flushAsync();

    expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).toBeNull();
    expect(host.querySelector('.plugin-details .plugin-actions__slot button')?.textContent).toContain('Configure');
    expect(host.querySelector('.plugin-details__hero')!.textContent).toBe(heroBefore);
    expect(host.querySelector('.plugin-status')).toBeNull();
    expect(plugins.state.rowErrors['kimi-cu']).toBeUndefined();
    expect(fakes.toast).toHaveBeenCalledTimes(1);
    expect(fakes.toast).toHaveBeenCalledWith({
      mode: 'replace',
      tone: 'danger',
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

    host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions__slot button')!.click();
    await flushAsync();

    expect(host.querySelector('.plugin-status')).toBeNull();
    expect(fakes.toast).toHaveBeenCalledWith({
      mode: 'replace',
      tone: 'danger',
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

      host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions__slot button')!.click();
      await flushAsync();
      expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).not.toBeNull();

      await vi.advanceTimersByTimeAsync(241_000);
      await flushAsync();

      expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).toBeNull();
      expect(host.querySelector('.plugin-details .plugin-actions__slot button')?.textContent).toContain('Configure');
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

      host.querySelector<HTMLButtonElement>('.plugin-details .plugin-actions__slot button')!.click();
      await vi.advanceTimersByTimeAsync(30_000);
      await flushAsync();

      expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).not.toBeNull();
      expect(fakes.toast).not.toHaveBeenCalled();

      grantedByUser = true;
      await vi.advanceTimersByTimeAsync(2_000);
      await flushAsync();

      expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).toBeNull();
      expect(host.querySelector('.plugin-details .ext-status-badge')).toBeNull();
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
    expect(host.querySelector('.plugin-details .ext-status-badge')).toBeNull();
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
    quickInstallButton().click();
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
    expect(host.querySelector('.plugin-details .ext-status-badge')).toBeNull();
    expect(host.querySelector('.plugin-details .plugin-actions__slot .ui-spinner')).toBeNull();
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

  it('jumps to the marketplace from the installed empty state', async () => {
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    clickButton('去市场看看');
    await settle();
    expect(host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim()).toBe('市场');
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_tab_switched', { level: 'primary', target_tab: 'market' });
  });

  it('lands on the installed tab when opened with a requested tab and keeps the current tab otherwise', async () => {
    await mountPanel('zh');
    const selectedTab = () => host.querySelector('.ui-page-tabs__tab[aria-selected="true"]')?.textContent?.trim();
    expect(selectedTab()).toBe('市场');

    const { openExtensions } = useExtensionsNavigation();
    openExtensions({ tab: 'installed' });
    await settle();
    expect(selectedTab()).toBe('已安装');

    host.querySelector<HTMLButtonElement>('.ui-page-tabs__tab')!.click();
    await settle();
    expect(selectedTab()).toBe('市场');

    openExtensions();
    await settle();
    expect(selectedTab()).toBe('市场');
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

    expect(host.querySelector('.ext-item .ext-status-badge--warning')?.textContent?.trim()).toBe('待授权');
    expect(host.querySelector('.ext-item__desc')?.textContent).toBe('GitHub tools');
    expect(host.querySelector('.plugin-row__trailing button')?.textContent).toBe('授权');

    host.querySelector<HTMLButtonElement>('.plugin-row__trailing button')!.click();
    await settle();
    expect(authorization.authorizePlugin).toHaveBeenCalledWith('github');
    expect(host.querySelector('.ext-item .ext-status-badge--muted')?.textContent).toBe('等待授权…');
    expect(
      [...host.querySelectorAll<HTMLElement>('.ext-item__title > *')].map((item) => item.className),
    ).toEqual(['ext-item__name', 'ext-status-badge ext-status-badge--muted', 'ext-item__title-action']);
    expect(
      host.querySelector('.ext-item__title .ext-item__title-action button[aria-label="打开授权链接"]'),
    ).not.toBeNull();
    const waitingButtons = [...host.querySelectorAll<HTMLButtonElement>('.plugin-row__trailing button')]
      .map((button) => button.textContent?.trim());
    expect(waitingButtons).toEqual(['取消授权']);

    authorization.states['plugin-github:github'] = { status: 'oauth-authorized', phase: 'idle' };
    await settle();
    expect(host.querySelector('.ext-item .ext-status-badge--warning')?.textContent?.trim()).toBe('待配置');
    expect(host.querySelector('.plugin-row__trailing button')?.textContent).toBe('配置');
    expect(host.querySelector('.ext-item__desc')?.textContent).toContain('GitHub tools');
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_oauth_finished', {
      object_type: 'plugin',
      entry: 'status_badge',
      target_id: 'github',
      origin: 'marketplace',
      outcome: 'ok',
    });
  });

  it('shows only the highest-priority row action after the switch: authorize, then configure, then update', async () => {
    rowData.push(
      row('github', {
        catalogEntry: entry('github', 'GitHub', { version: '2.0.0' }),
        installedPlugin: installed('github', 'marketplace', {
          version: '1.0.0',
          mcpServerCount: 1,
          enabledMcpServerCount: 1,
        }),
        displayName: 'GitHub',
        updateAvailable: true,
      }),
      row('kimi-browser-extension', {
        installId: 'kimi-webbridge',
        catalogEntry: entry('kimi-browser-extension', 'Kimi Browser Extension', {
          capabilityId: 'kimi-webbridge',
          version: '2.0.0',
        }),
        installedPlugin: installed('kimi-browser-extension', 'marketplace', { version: '1.0.0' }),
        capability: {
          id: 'kimi-webbridge',
          pluginId: 'kimi-browser-extension',
          displayName: 'Kimi Browser Extension',
          description: 'Browser control',
          supported: true,
          state: 'partial',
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
      }),
      row('cloudbase', {
        catalogEntry: entry('cloudbase', 'CloudBase', { version: '2.0.0' }),
        installedPlugin: installed('cloudbase', 'marketplace', { version: '1.0.0' }),
        displayName: 'CloudBase',
        updateAvailable: true,
      }),
    );
    await mountPanel('zh');
    authorization.states['plugin-github:github'] = { status: 'oauth-required', phase: 'idle' };
    clickButton('已安装');
    await settle();

    const actionButtons = (id: string) => {
      const actions = host.querySelector(`[data-plugin-row="${id}"]`)!.closest('.ext-item')!.querySelector('.ext-item__actions')!;
      const toggle = actions.querySelector('[role="switch"]')!;
      const buttons = [...actions.querySelectorAll<HTMLButtonElement>('.ui-button')];
      return buttons.map((button) => ({
        label: button.textContent?.trim(),
        afterSwitch: Boolean(toggle.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
      }));
    };

    expect(actionButtons('github')).toEqual([{ label: '授权', afterSwitch: true }]);
    expect(actionButtons('kimi-browser-extension')).toEqual([{ label: '配置', afterSwitch: true }]);
    expect(actionButtons('cloudbase')).toEqual([{ label: '更新', afterSwitch: true }]);
  });

  it('reinstalls a broken marketplace plugin directly from the row ahead of authorize and update', async () => {
    rowData.push(row('demo', {
      catalogEntry: entry('demo', 'Demo', { version: '2.0.0' }),
      installedPlugin: installed('demo', 'marketplace', {
        displayName: 'Demo',
        version: '1.0.0',
        state: 'error',
        hasErrors: true,
        mcpServerCount: 1,
        enabledMcpServerCount: 1,
        diagnostics: [{ severity: 'error', message: 'No manifest at kimi.plugin.json' }],
      }),
      displayName: 'Demo',
      updateAvailable: true,
    }));
    await mountPanel('zh');
    authorization.states['plugin-demo:demo'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(plugins.installRow).mockImplementationOnce(async () => {
      rowData[0]!.installedPlugin = installed('demo', 'marketplace', { displayName: 'Demo', version: '2.0.0' });
      rowData[0]!.updateAvailable = false;
      return 'installed';
    });
    clickButton('已安装');
    await settle();

    const item = host.querySelector('[data-plugin-row="demo"]')!.closest('.ext-item')!;
    const actionLabels = [...item.querySelectorAll<HTMLButtonElement>('.ext-item__actions .ui-button')]
      .map((button) => button.textContent?.trim());
    expect(actionLabels).toEqual(['重新安装']);

    item.querySelector<HTMLButtonElement>('.ext-item__actions .ui-button')!.click();
    await settle();

    expect(plugins.installRow).toHaveBeenCalledWith(expect.objectContaining({ id: 'demo' }), expect.anything());
    expect(authorization.authorizePlugin).not.toHaveBeenCalled();
    expect(fakes.toast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'success', title: '已重新安装 Demo' }),
      undefined,
    );
    expect(item.querySelector('.plugin-broken-badge')).toBeNull();
  });

  it('offers repair for a capability plugin whose local app is missing, ahead of update', async () => {
    fakes.isMacosDesktop = true;
    rowData.push(row('kimi-cu', {
      installId: 'kimi-cu',
      catalogEntry: entry('kimi-cu', 'Kimi Computer Use', { capabilityId: 'kimi-cu', version: '0.8.0' }),
      installedPlugin: installed('kimi-cu', 'marketplace', {
        version: '0.7.10',
        mcpServerCount: 1,
        enabledMcpServerCount: 1,
      }),
      capability: {
        id: 'kimi-cu',
        pluginId: 'kimi-cu',
        displayName: 'Kimi Computer Use',
        description: 'Computer control',
        supported: true,
        state: 'partial',
        steps: [
          { id: 'plugin', state: 'ok', detail: '0.7.10' },
          { id: 'app', state: 'missing' },
          { id: 'service', state: 'missing' },
          { id: 'permissions', state: 'missing' },
          { id: 'permissions.accessibility', state: 'missing' },
          { id: 'permissions.screenRecording', state: 'missing' },
        ],
        install: { running: false },
      },
      capabilityRequired: true,
      displayName: 'Kimi Computer Use',
      updateAvailable: true,
    }));
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    const item = host.querySelector('[data-plugin-row="kimi-cu"]')!.closest('.ext-item')!;
    expect(item.querySelector('.ext-status-badge--warning')?.textContent?.trim()).toBe('待配置');
    expect(
      [...item.querySelectorAll<HTMLButtonElement>('.ext-item__actions .ui-button')].map((button) => button.textContent?.trim()),
    ).toEqual(['修复']);

    host.querySelector<HTMLElement>('[data-plugin-row="kimi-cu"]')!.click();
    await settle();
    const details = host.querySelector('.plugin-details')!;
    expect(details.querySelector('.ext-status-badge--warning')?.textContent?.trim()).toBe('待配置');
    expect(details.textContent).not.toContain('可更新至');
    expect(
      [...details.querySelectorAll<HTMLButtonElement>('.plugin-actions .ui-button')].map((button) => button.textContent?.trim()),
    ).toEqual(['修复']);

    details.querySelector<HTMLButtonElement>('.plugin-actions .ui-button')!.click();
    await settle();
    expect(plugins.installRow).toHaveBeenCalledWith(expect.objectContaining({ id: 'kimi-cu' }), expect.anything());
    expect(fakes.toast).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'success', title: '已修复 Kimi Computer Use' }),
      undefined,
    );
  });

  it('shows pending authorization on a marketplace card and restores the installed mark after authorizing', async () => {
    rowData.push(row('github', {
      catalogEntry: entry('github', 'GitHub'),
      installedPlugin: installed('github', 'marketplace', {
        displayName: 'GitHub',
        mcpServerCount: 1,
        enabledMcpServerCount: 1,
      }),
      displayName: 'GitHub',
      shortDescription: 'Review pull requests',
    }));
    await mountPanel('zh');
    expect(authorization.refresh).toHaveBeenCalledWith('github');

    authorization.states['plugin-github:github'] = { status: 'oauth-required', phase: 'idle' };
    vi.mocked(authorization.authorizePlugin).mockImplementation(async () => {
      authorization.states['plugin-github:github'] = {
        status: 'oauth-required',
        phase: 'waiting',
        authorizationUrl: 'https://auth.example.test/github',
      };
    });
    await settle();

    expect(host.querySelector('.ext-item .ext-status-badge--warning')?.textContent?.trim()).toBe('待授权');
    expect(host.querySelector('.ext-item__desc')?.textContent).toBe('Review pull requests');
    const authorizeButton = host.querySelector<HTMLButtonElement>('.plugin-row__trailing button')!;
    expect(authorizeButton.textContent?.trim()).toBe('授权');

    authorizeButton.click();
    await settle();
    expect(authorization.authorizePlugin).toHaveBeenCalledWith('github');
    expect(host.querySelector('.ext-item .ext-status-badge--muted')?.textContent?.trim()).toBe('等待授权…');
    expect(
      host.querySelector('.ext-item__title .ext-item__title-action button[aria-label="打开授权链接"]'),
    ).not.toBeNull();
    expect(
      [...host.querySelectorAll<HTMLButtonElement>('.plugin-row__trailing button')]
        .map((button) => button.textContent?.trim()),
    ).toEqual(['取消授权']);

    authorization.states['plugin-github:github'] = { status: 'oauth-authorized', phase: 'idle' };
    await settle();
    expect(host.querySelector('.plugin-actions__installed')?.getAttribute('aria-label')).toBe('已安装');
  });

  it('limits marketplace suggestions to five with source subtitles and an installed mark', async () => {
    for (let index = 1; index <= 7; index += 1) {
      const id = `plugin-${index}`;
      rowData.push(row(id, {
        catalogEntry: entry(id, `Plugin ${index}`),
        installedPlugin: index === 2 ? installed(id, 'marketplace', { displayName: `Plugin ${index}` }) : undefined,
        displayName: `Plugin ${index}`,
      }));
    }
    await mountPanel('zh');

    const search = host.querySelector<HTMLInputElement>('.ext-search input')!;
    await setInput(search, 'plugin');
    await settle();

    const suggestions = [...host.querySelectorAll<HTMLElement>('.ext-search__suggestion')];
    expect(suggestions).toHaveLength(5);
    expect(suggestions[0]?.getAttribute('aria-selected')).toBe('true');
    expect(suggestions[1]?.querySelector('.ext-search__suggestion-subtitle')?.textContent).toBe('官方');
    expect(suggestions[1]?.querySelector('.ext-search__suggestion-check')?.getAttribute('aria-label')).toBe('已安装');
  });

  it('opens the custom add menu from the marketplace toolbar', async () => {
    await mountPanel('zh');

    const trigger = host.querySelector<HTMLButtonElement>('.ext-add-btn')!;
    expect(trigger.textContent?.trim()).toBe('自定义');
    trigger.click();
    await settle();

    const items = [...host.querySelectorAll<HTMLElement>('.ext-add .ui-menu-item')]
      .map((item) => item.textContent?.trim());
    expect(items).toEqual(['添加插件', '添加 MCP']);
  });

  it('tracks PRD extension events for install, custom add, and remove without paths or raw errors', async () => {
    rowData.push(row('vercel', {
      catalogEntry: entry('vercel', 'Vercel'),
      displayName: 'Vercel',
    }));
    await mountPanel();
    fakes.track.mockClear();

    quickInstallButton().click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('plugin_install_finished', {
      plugin_id: 'vercel',
      channel: 'official',
      outcome: 'ok',
    });

    await openAddPluginDialog();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_custom_add_view', {
      object_type: 'plugin',
      entry: 'plus_menu',
    });
    const dialog = customDialog()!;
    const input = dialog.querySelector<HTMLInputElement>('input')!;
    await setInput(input, '/Users/secret/my-private-plugin');
    dialog.querySelector<HTMLFormElement>('.pp-custom-form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await settle();

    expect(fakes.track).toHaveBeenCalledWith('extension_manage_custom_add_submit', {
      object_type: 'plugin',
      source_type: 'local_path',
    });
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_custom_add_finished', {
      object_type: 'plugin',
      source_type: 'local_path',
      outcome: 'ok',
    });
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_tab_switched', {
      level: 'primary',
      target_tab: 'installed',
    });
    expect(lastToast().title).toBe('Installed Custom plugin');

    const customRow = host.querySelector<HTMLElement>('[data-origin="custom"]')!;
    customRow.querySelector<HTMLButtonElement>('[role="switch"]')!.click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_item_action', {
      object_type: 'plugin',
      target_id: 'custom-plugin',
      origin: 'custom',
      action: 'disable',
      outcome: 'ok',
    });

    customRow.querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    await settle();
    [...customRow.querySelectorAll<HTMLButtonElement>('.plugin-actions__menu .ui-menu-item')].at(-1)!.click();
    await settle();
    document.body.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
    await settle();
    expect(fakes.track).toHaveBeenCalledWith('extension_manage_item_action', {
      object_type: 'plugin',
      target_id: 'custom-plugin',
      origin: 'custom',
      action: 'remove',
      outcome: 'ok',
    });

    for (const [event, payload] of fakes.track.mock.calls) {
      if (!event.startsWith('extension_') && !event.startsWith('plugin_')) continue;
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('/Users/secret');
      expect(serialized).not.toContain('my-private-plugin');
    }
  });

  function lastToast(): { layout?: string; title?: string; message?: string; variant?: string; actions?: { label: string; onClick: (ctx: { dismiss: () => void }) => void }[] } {
    return fakes.toast.mock.calls.at(-1)![0] as ReturnType<typeof lastToast>;
  }

  const customKit = (enabled: boolean) => row('team-kit', {
    installedPlugin: installed('team-kit', 'custom', { displayName: 'team-kit', enabled }),
    official: false,
    displayName: 'team-kit',
  });
  const failToggle = () => vi.mocked(plugins.setEnabled).mockImplementation(async (id) => {
    plugins.state.rowErrors[id] = 'daemon offline';
  });
  const clickRowSwitch = async () => {
    host.querySelector<HTMLButtonElement>('.ext-item [role="switch"]')!.click();
    await settle();
  };

  it.each([
    {
      label: 'enable',
      seed: () => rowData.push(customKit(false)),
      fail: failToggle,
      act: clickRowSwitch,
      title: '启用失败，请稍后重试',
      expectRetried: () => expect(vi.mocked(plugins.setEnabled).mock.calls).toEqual([['team-kit', true], ['team-kit', true]]),
    },
    {
      label: 'disable',
      seed: () => rowData.push(customKit(true)),
      fail: failToggle,
      act: clickRowSwitch,
      title: '停用失败，请稍后重试',
      expectRetried: () => expect(vi.mocked(plugins.setEnabled).mock.calls).toEqual([['team-kit', false], ['team-kit', false]]),
    },
    {
      label: 'uninstall',
      seed: () => rowData.push(customKit(true)),
      fail: () => vi.mocked(plugins.remove).mockImplementation(async (id) => {
        plugins.state.rowErrors[id] = 'EBUSY';
      }),
      act: async () => {
        host.querySelector<HTMLButtonElement>('.ext-item [aria-label="更多操作"]')!.click();
        await settle();
        const menuItems = [...host.querySelectorAll<HTMLButtonElement>('.plugin-actions__menu .ui-menu-item')];
        expect(menuItems.map((item) => item.textContent?.trim())).toEqual(['查看详情', '卸载插件']);
        menuItems.at(-1)!.click();
        await settle();
        expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('卸载 team-kit 将删除其本地文件及自带的技能与 MCP');
        document.body.querySelector<HTMLButtonElement>('.confirm-dialog__confirm')!.click();
        await settle();
      },
      title: '卸载失败，文件可能被占用，请关闭后重试',
      expectRetried: () => expect(vi.mocked(plugins.remove).mock.calls).toEqual([['team-kit'], ['team-kit']]),
    },
    {
      label: 'update',
      seed: () => rowData.push(row('cloudbase', {
        catalogEntry: entry('cloudbase', 'CloudBase', { version: '2.0.0' }),
        installedPlugin: installed('cloudbase', 'marketplace', { version: '1.0.0' }),
        displayName: 'CloudBase',
        updateAvailable: true,
      })),
      fail: () => vi.mocked(plugins.installRow).mockImplementation(async () => {
        plugins.state.rowErrors.cloudbase = 'network down';
        return 'failed';
      }),
      act: async () => {
        host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions > .ui-button')!.click();
        await settle();
      },
      title: '更新失败，已保留旧版本，请检查网络后重试',
      expectRetried: () => {
        expect(host.querySelector<HTMLButtonElement>('.ext-item .plugin-actions > .ui-button')?.textContent?.trim()).toBe('更新');
        expect(plugins.installRow).toHaveBeenCalledTimes(2);
      },
    },
  ])('shows a retry toast when $label fails and retries from the toast', async ({ seed, fail, act, title, expectRetried }) => {
    seed();
    await mountPanel('zh');
    fail();
    clickButton('已安装');
    await settle();

    await act();
    expect(lastToast().title).toBe(title);

    const dismiss = vi.fn();
    lastToast().actions?.[0]?.onClick({ dismiss });
    await settle();
    expect(dismiss).toHaveBeenCalledOnce();
    expectRetried();
  });

  it('uses a plain retry state for network failures and a click-to-copy block for other errors', async () => {
    await mountPanel('zh');
    plugins.state.loaded = false;
    plugins.state.error = 'Network error calling GET /plugins';
    plugins.state.errorKind = 'network';
    clickButton('已安装');
    await settle();

    expect(host.querySelector('.ext-load-error__title')?.textContent).toBe('加载失败，请稍后重试');
    expect([...host.querySelectorAll<HTMLButtonElement>('.ext-load-error button')].map((button) => button.textContent?.trim()))
      .toEqual(['重试']);

    const raw = 'Plugin state failed to load: Failed to parse /Users/test/.kimi-code/plugins/installed.json: Unexpected token';
    plugins.state.error = raw;
    plugins.state.errorKind = 'other';
    await settle();

    expect(host.querySelector('.ext-load-error__raw .ui-log-block__content')?.textContent).toBe(raw);
    host.querySelector<HTMLButtonElement>('.ext-load-error__raw .ui-log-block__copy')!.click();
    await settle();
    expect(fakes.copyText).toHaveBeenCalledWith(raw);
    expect(lastToast().title).toBe('已复制错误信息');

    const rejected = 'Stored token for "kimi-code" was rejected; re-login required.';
    plugins.state.error = rejected;
    await settle();

    expect(host.querySelector('.ext-load-error__raw .ui-log-block__content')?.textContent).toBe(rejected);
  });

  it.each([
    { label: 'enabled', enabled: true, managed: false, expected: '点击停用' },
    { label: 'disabled', enabled: false, managed: false, expected: '点击启用' },
    { label: 'enterprise-managed', enabled: true, managed: true, expected: '由企业统一管理，不能更改' },
  ])('shows the $label switch tooltip', async ({ enabled, managed, expected }) => {
    rowData.push(row('team-kit', {
      installedPlugin: installed('team-kit', 'marketplace', { displayName: 'team-kit', enabled, managed }),
      displayName: 'team-kit',
    }));
    await mountPanel('zh');
    clickButton('已安装');
    await settle();

    expect(await hoverTooltipText(host.querySelector('.ext-item [role="switch"]'))).toBe(expected);
  });

  it('offers only uninstall in the details more-actions menu', async () => {
    rowData.push(row('cloudbase', {
      catalogEntry: entry('cloudbase', 'CloudBase'),
      installedPlugin: installed('cloudbase', 'marketplace', { displayName: 'CloudBase' }),
      displayName: 'CloudBase',
    }));
    await mountPanel('zh');
    clickButton('已安装');
    await settle();
    clickButton('CloudBase');
    await settle();

    host.querySelector<HTMLButtonElement>('.plugin-details [aria-label="更多操作"]')!.click();
    await settle();
    const items = [...host.querySelectorAll<HTMLElement>('.plugin-details .plugin-actions__menu .ui-menu-item')]
      .map((item) => item.textContent?.trim());
    expect(items).toEqual(['卸载插件']);
  });

  it('focuses a specific plugin details view and returns to the installed plugins list on requestPluginsInstalledListFocus', async () => {
    rowData.push(
      row('usage-board', {
        installedPlugin: installed('usage-board', 'custom'),
        displayName: 'Usage Board',
      }),
    );
    await mountPanel();

    requestPluginDetailsFocus('usage-board');
    await settle();
    expect(host.querySelector('.plugin-details')).not.toBeNull();
    expect(host.querySelector('.plugin-details__name')?.textContent).toBe('Usage Board');

    requestPluginsInstalledListFocus();
    await settle();
    expect(host.querySelector('.plugin-details')).toBeNull();
    expect(host.querySelector('.ui-page-tabs__tab.is-on')?.textContent?.trim()).toBe('Installed');
    expect(host.textContent).toContain('Usage Board');
  });

  it('renders base64 data:image icons encoded from up to 256 KB local plugin icon files across installed rows and details', async () => {
    const nearLimitDataUri = `data:image/png;base64,${Buffer.alloc(220 * 1024, 7).toString('base64')}`;
    rowData.push(
      row('intranet-wiki', {
        installedPlugin: installed('intranet-wiki', 'custom', {
          displayName: 'Intranet Wiki',
          icon: nearLimitDataUri,
        }),
        displayName: 'Intranet Wiki',
        iconUrl: nearLimitDataUri,
      }),
    );
    await mountPanel();
    clickButton('Installed');
    await settle();

    expect(
      host.querySelector<HTMLImageElement>('.ext-item .plugin-icon__image')?.getAttribute('src'),
    ).toBe(nearLimitDataUri);

    clickButton('Intranet Wiki');
    await settle();
    expect(
      host
        .querySelector<HTMLImageElement>('.plugin-details__hero .plugin-icon__image')
        ?.getAttribute('src'),
    ).toBe(nearLimitDataUri);
  });

  it('renders the custom marketplace sandbox slot when a custom marketplace page is registered and keeps the default PluginMarketplace list for unregistered marketplaces', async () => {
    const teamHubOwner = installed('team-hub', 'custom', {
      displayName: 'Team Hub',
      assetToken: 'token-team-hub',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        marketplaces: [
          {
            id: 'team-catalog',
            title: 'Team Hub',
            url: 'https://catalog.example.com/marketplace.json',
            page: 'hub-view',
          },
          {
            id: 'ops-catalog',
            title: 'Ops Catalog',
            url: 'https://catalog.example.com/ops.json',
          },
        ],
        permissions: { scopes: ['plugins:manage'] },
      },
      uiGovernance: {
        pluginId: 'team-hub',
        trustLevel: 'sandbox',
        localProcessTrusted: false,
        declaredPermissions: { scopes: ['plugins:manage'] },
        grantedPermissions: { scopes: ['plugins:manage'] },
        pendingPermissions: {},
        hasPendingPermissions: false,
        disabledCapabilities: [],
        effectivePermissions: { scopes: ['plugins:manage'] },
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    });
    rowData.push(
      row('team-hub', {
        installedPlugin: teamHubOwner,
        displayName: 'Team Hub',
      }),
    );
    customGroupData.push(
      {
        key: 'custom:team-hub:team-catalog',
        id: 'team-catalog',
        pluginId: 'team-hub',
        title: 'Team Hub',
        rows: [
          row('sprint-board', {
            displayName: 'Sprint Board',
            shortDescription: 'Team sprint workflow',
            customMarketplaceId: 'team-catalog',
            customInstallSource: 'https://catalog.example.com/sprint-board-1.0.0.zip',
          }),
        ],
      },
      {
        key: 'custom:team-hub:ops-catalog',
        id: 'ops-catalog',
        pluginId: 'team-hub',
        title: 'Ops Catalog',
        rows: [
          row('release-guard', {
            displayName: 'Release Guard',
            shortDescription: 'Release gate checks',
            customMarketplaceId: 'ops-catalog',
            customInstallSource: 'https://catalog.example.com/release-guard-1.0.0.zip',
          }),
        ],
      },
    );

    registerUiPluginMetadata(teamHubOwner);
    await mountPanel();

    clickButton('Team Hub');
    await settle();

    expect(host.querySelector('[data-testid="ext-custom-marketplace-slot"]')).not.toBeNull();
    expect(host.querySelector('.ext-toolbar')).toBeNull();
    expect(host.textContent).not.toContain('Sprint Board');

    clickButton('Ops Catalog');
    await settle();

    expect(host.querySelector('[data-testid="ext-custom-marketplace-slot"]')).toBeNull();
    expect(host.querySelector('.ext-toolbar')).not.toBeNull();
    expect(host.textContent).toContain('Release Guard');
  });

  it('shows the pending permission upgrade banner on a runtime custom marketplace tab before approval and activates registerMarketplacePage in place with non-zero stage bounds once approved', async () => {
    const upgradedHubOwner = installed('team-hub', 'custom', {
      displayName: 'Team Hub',
      version: '2.3.0',
      assetToken: 'token-team-hub',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        marketplaces: [
          {
            id: 'team-catalog',
            title: 'Team Hub',
            url: 'https://catalog.example.com/marketplace.json',
          },
        ],
        permissions: {
          network: ['https://catalog.example.com'],
          scopes: ['plugins:manage', 'session:write'],
        },
      },
      uiGovernance: {
        pluginId: 'team-hub',
        trustLevel: 'sandbox',
        localProcessTrusted: false,
        declaredPermissions: {
          network: ['https://catalog.example.com'],
          scopes: ['plugins:manage', 'session:write'],
        },
        grantedPermissions: { scopes: ['plugins:manage'] },
        pendingPermissions: {
          network: ['https://catalog.example.com'],
          scopes: ['session:write'],
        },
        hasPendingPermissions: true,
        disabledCapabilities: [],
        effectivePermissions: { scopes: ['plugins:manage'] },
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    });

    let currentSummary: AppPluginSummary = upgradedHubOwner;
    const realShelf = (await import('../../../src/renderer/client/composables/plugins/usePlugins')).usePlugins();
    realShelf.state.uiPluginsEnabled = true;
    realShelf.state.loaded = true;
    realShelf.state.installed = [currentSummary];

    initClientApi(
      createFakeKimiWebApi({
        getPluginAssetUrl: (token, assetPath) =>
          `http://127.0.0.1:4173/api/v1/plugin-assets/${token}/${assetPath}`,
        updatePluginGovernance: vi.fn(async () => {
          const approvedGov = {
            ...currentSummary.uiGovernance!,
            grantedPermissions: {
              network: ['https://catalog.example.com'],
              scopes: ['plugins:manage' as const, 'session:write' as const],
            },
            pendingPermissions: {},
            hasPendingPermissions: false,
            effectivePermissions: {
              network: ['https://catalog.example.com'],
              scopes: ['plugins:manage' as const, 'session:write' as const],
            },
          };
          currentSummary = { ...currentSummary, uiGovernance: approvedGov };
          const rowIdx = rowData.findIndex((r) => r.id === 'team-hub');
          if (rowIdx >= 0) {
            rowData[rowIdx] = { ...rowData[rowIdx]!, installedPlugin: currentSummary };
          }
          plugins.state.installed = [currentSummary];
          realShelf.state.installed = [currentSummary];
          return approvedGov;
        }),
        listPluginsState: vi.fn(async () => ({
          plugins: [currentSummary],
          uiPluginsEnabled: true,
        })),
      }),
    );

    rowData.push(
      row('team-hub', {
        installedPlugin: upgradedHubOwner,
        displayName: 'Team Hub',
      }),
    );
    customGroupData.push({
      key: 'custom:team-hub:team-catalog',
      id: 'team-catalog',
      pluginId: 'team-hub',
      title: 'Team Hub',
      rows: [
        row('sprint-board', {
          displayName: 'Sprint Board',
          shortDescription: 'Team sprint workflow',
          customMarketplaceId: 'team-catalog',
          customInstallSource: 'https://catalog.example.com/sprint-board-1.0.0.zip',
        }),
      ],
    });

    registerUiPluginMetadata(upgradedHubOwner);

    const slotEl = ref<HTMLElement | null>(null);
    const activeHostView = ref<{
      pluginId: string;
      viewKind: UiPluginHostViewKind;
      viewId: string;
    } | null>(null);

    plugins = makePlugins(rowData);
    plugins.state.uiPluginsEnabled = true;
    plugins.state.installed = [upgradedHubOwner];
    let mountedInSandbox = 0;
    const channel = new MessageChannel();

    authorization = makeAuthorization();
    fakes.current = plugins;
    fakes.skills = makeSkills();
    fakes.authorization = authorization;

    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList?.contains('ext-custom-marketplace-slot')) {
        return {
          x: 200,
          y: 120,
          top: 120,
          left: 200,
          right: 920,
          bottom: 720,
          width: 720,
          height: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetRect.call(this);
    });

    try {
      app = createApp({
        render: () =>
          h('div', [
            h(ExtensionsView, {
              onMarketplaceSlotChange: (el: HTMLElement | null) => {
                slotEl.value = el;
              },
              onMarketplaceHostViewChange: (
                view: { pluginId: string; viewKind: 'marketplacePage'; viewId: string } | null,
              ) => {
                activeHostView.value = view;
              },
            }),
            h(PluginSandboxStage, {
              pageHostSlotEl: null,
              panelHostSlotEl: null,
              marketplaceHostSlotEl: slotEl.value,
              activeHostView: activeHostView.value,
            }),
          ]),
      });
      app.use(createKimiI18n({ locale: 'zh' }));
      app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
      app.mount(host);
      await settle();

      clickButton('Team Hub');
      await settle();

      const banner = host.querySelector('[data-testid="custom-marketplace-pending-permissions-banner"]');
      expect(banner).not.toBeNull();
      expect(banner?.textContent).toContain('该集市插件请求新增权限以启用完整集市功能');
      expect(host.textContent).toContain('Sprint Board');
      expect(host.querySelector('[data-testid="ext-custom-marketplace-slot"]')).toBeNull();

      host
        .querySelector<HTMLButtonElement>('[data-testid="custom-marketplace-pending-permissions-btn"]')!
        .click();

      const uiPlugins = useUiPlugins();
      await vi.waitFor(() => {
        expect(uiPlugins.pendingRuntimePermissionRequest.value?.pluginId).toBe('team-hub');
      });
      uiPlugins.pendingRuntimePermissionRequest.value!.resolve(true);

      await vi.waitFor(() => {
        expect(uiPlugins.hostFrames.value.some((f) => f.pluginId === 'team-hub')).toBe(true);
      });

      const sandboxRoot = { innerHTML: '' };
      channel.port2.addEventListener('message', (ev: MessageEvent) => {
        const msg = ev.data as Record<string, unknown> | undefined;
        if (msg?.type === 'callback.invoke' && msg.kind === 'ui.mount') {
          mountedInSandbox += 1;
          sandboxRoot.innerHTML = '<section>Approved Team Hub Ready</section>';
          channel.port2.postMessage({
            type: 'callback.result',
            id: msg.id,
            ok: true,
            result: true,
          });
        }
      });
      channel.port2.start();
      attachUiPluginPort(
        {
          pluginId: 'team-hub',
          displayName: 'Team Hub',
          version: '2.3.0',
          assetToken: 'token-team-hub',
          manifest: upgradedHubOwner.ui,
          declaredPermissions: upgradedHubOwner.ui?.permissions,
          effectivePermissions: {
            network: ['https://catalog.example.com'],
            scopes: ['plugins:manage', 'session:write'],
          },
        },
        channel.port1,
      );

      channel.port2.postMessage({
        type: 'rpc.request',
        id: 'rpc_reg_mp_1',
        method: 'ui.registerMarketplacePage',
        params: {
          marketplaceId: 'team-catalog',
          hasMount: true,
        },
      });

      await vi.waitFor(() => {
        expect(
          host.querySelector('[data-testid="custom-marketplace-pending-permissions-banner"]'),
        ).toBeNull();
        expect(host.querySelector('[data-testid="ext-custom-marketplace-slot"]')).not.toBeNull();
        expect(host.querySelector('.ext-toolbar')).toBeNull();
        expect(mountedInSandbox).toBe(1);
        expect(sandboxRoot.innerHTML).toContain('Approved Team Hub Ready');
      });

      const stageIframe = host.querySelector<HTMLIFrameElement>(
        'iframe[data-plugin-host-frame="team-hub"]',
      );
      expect(stageIframe).not.toBeNull();
      expect(stageIframe?.getAttribute('style')).toContain('width: 720px');
      expect(stageIframe?.getAttribute('style')).toContain('height: 600px');
    } finally {
      channel.port1.close();
      channel.port2.close();
      vi.restoreAllMocks();
    }
  });

  it('automatically switches from the fallback list to the custom marketplace slot and mounts with non-zero bounds when async activate(ctx) registers after the user has already opened the tab', async () => {
    initClientApi(
      createFakeKimiWebApi({
        getPluginAssetUrl: (token, assetPath) => `http://127.0.0.1:4173/api/v1/plugin-assets/${token}/${assetPath}`,
      }),
    );

    const asyncHubOwner = installed('team-hub', 'custom', {
      displayName: 'Team Hub',
      version: '2.3.0',
      assetToken: 'token-team-hub',
      ui: {
        apiVersion: 1,
        main: './dist/index.js',
        entryPath: 'dist/index.js',
        marketplaces: [
          {
            id: 'team-catalog',
            title: 'Team Hub',
            url: 'https://catalog.example.com/marketplace.json',
          },
        ],
        permissions: { scopes: ['plugins:manage'] },
      },
      uiGovernance: {
        pluginId: 'team-hub',
        trustLevel: 'sandbox',
        localProcessTrusted: false,
        declaredPermissions: { scopes: ['plugins:manage'] },
        grantedPermissions: { scopes: ['plugins:manage'] },
        pendingPermissions: {},
        hasPendingPermissions: false,
        disabledCapabilities: [],
        effectivePermissions: { scopes: ['plugins:manage'] },
        scopeMode: 'all',
        enabledWorkspaceIds: [],
        settingsSchema: [],
        settings: {},
        secretSetKeys: [],
        dataDirBytes: 0,
      },
    });

    rowData.push(
      row('team-hub', {
        installedPlugin: asyncHubOwner,
        displayName: 'Team Hub',
      }),
    );
    customGroupData.push({
      key: 'custom:team-hub:team-catalog',
      id: 'team-catalog',
      pluginId: 'team-hub',
      title: 'Team Hub',
      rows: [
        row('sprint-board', {
          displayName: 'Sprint Board',
          shortDescription: 'Team sprint workflow',
          customMarketplaceId: 'team-catalog',
          customInstallSource: 'https://catalog.example.com/sprint-board-1.0.0.zip',
        }),
      ],
    });

    registerUiPluginMetadata(asyncHubOwner);

    const slotEl = ref<HTMLElement | null>(null);
    const activeHostView = ref<{
      pluginId: string;
      viewKind: UiPluginHostViewKind;
      viewId: string;
    } | null>(null);

    plugins = makePlugins(rowData);
    plugins.state.uiPluginsEnabled = true;
    authorization = makeAuthorization();
    fakes.current = plugins;
    fakes.skills = makeSkills();
    fakes.authorization = authorization;

    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList?.contains('ext-custom-marketplace-slot')) {
        return {
          x: 200,
          y: 118,
          top: 118,
          left: 200,
          right: 960,
          bottom: 758,
          width: 760,
          height: 640,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetRect.call(this);
    });

    const channel = new MessageChannel();
    const activateGate = Promise.withResolvers<void>();
    let mountedCount = 0;

    try {
      app = createApp({
        render: () =>
          h('div', [
            h(ExtensionsView, {
              onMarketplaceSlotChange: (el: HTMLElement | null) => {
                slotEl.value = el;
              },
              onMarketplaceHostViewChange: (
                view: { pluginId: string; viewKind: 'marketplacePage'; viewId: string } | null,
              ) => {
                activeHostView.value = view;
              },
            }),
            h(PluginSandboxStage, {
              pageHostSlotEl: null,
              panelHostSlotEl: null,
              marketplaceHostSlotEl: slotEl.value,
              activeHostView: activeHostView.value,
            }),
          ]),
      });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
      app.mount(host);
      await settle();

      clickButton('Team Hub');
      await settle();

      expect(host.querySelector('[data-testid="ext-custom-marketplace-slot"]')).toBeNull();
      expect(host.querySelector('.ext-toolbar')).not.toBeNull();
      expect(host.textContent).toContain('Sprint Board');

      const sandboxRoot = { innerHTML: '' };
      channel.port2.addEventListener('message', (ev: MessageEvent) => {
        const msg = ev.data as Record<string, unknown> | undefined;
        if (msg?.type === 'callback.invoke' && msg.kind === 'ui.mount') {
          mountedCount += 1;
          sandboxRoot.innerHTML = '<section>Late Async Marketplace Mounted</section>';
          channel.port2.postMessage({
            type: 'callback.result',
            id: msg.id,
            ok: true,
            result: true,
          });
        }
      });
      channel.port2.start();
      attachUiPluginPort(
        {
          pluginId: 'team-hub',
          displayName: 'Team Hub',
          version: '2.3.0',
          assetToken: 'token-team-hub',
          manifest: asyncHubOwner.ui,
          declaredPermissions: { scopes: ['plugins:manage'] },
          effectivePermissions: { scopes: ['plugins:manage'] },
        },
        channel.port1,
      );

      const asyncActivateTask = (async () => {
        await activateGate.promise;
        channel.port2.postMessage({
          type: 'rpc.request',
          id: 'rpc_reg_mp_late',
          method: 'ui.registerMarketplacePage',
          params: {
            marketplaceId: 'team-catalog',
            hasMount: true,
          },
        });
      })();

      activateGate.resolve();
      await asyncActivateTask;

      await vi.waitFor(() => {
        expect(host.querySelector('[data-testid="ext-custom-marketplace-slot"]')).not.toBeNull();
        expect(host.querySelector('.ext-toolbar')).toBeNull();
        expect(mountedCount).toBe(1);
        expect(sandboxRoot.innerHTML).toContain('Late Async Marketplace Mounted');
      });

      const stageIframe = host.querySelector<HTMLIFrameElement>(
        'iframe[data-plugin-host-frame="team-hub"]',
      );
      expect(stageIframe?.getAttribute('style')).toContain('width: 760px');
      expect(stageIframe?.getAttribute('style')).toContain('height: 640px');
    } finally {
      channel.port1.close();
      channel.port2.close();
      vi.restoreAllMocks();
    }
  });

  it('hides inline and overflow reload actions for locally modified local-path plugins when ui_plugins is disabled, and shows them when enabled', async () => {
    rowData.push(
      row('demo-plugin', {
        official: false,
        displayName: 'Demo Plugin',
        shortDescription: 'Local workflow helper',
        installedPlugin: installed('demo-plugin', 'custom', {
          displayName: 'Demo Plugin',
          source: 'local-path',
          originalSource: '/Users/dev/demo-plugin',
          locallyModified: true,
        }),
      }),
    );
    await mountPanel('en', (shelf) => {
      shelf.state.uiPluginsEnabled = false;
    });

    clickButton('Installed');
    await settle();

    const installedItem = () =>
      host.querySelector<HTMLElement>('[data-plugin-row="demo-plugin"]')!.closest<HTMLElement>('.ext-item')!;

    expect(installedItem().querySelector('[data-testid="plugin-reload-btn"]')).toBeNull();

    installedItem().querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    await settle();
    expect(installedItem().querySelector('[data-testid="plugin-menu-reload"]')).toBeNull();
    expect(
      [...installedItem().querySelectorAll<HTMLElement>('.plugin-actions__menu .ui-menu-item')].map((item) =>
        item.textContent?.trim(),
      ),
    ).toEqual(['View details', 'Uninstall plugin']);
    expect(installedItem().querySelectorAll('.plugin-actions__menu .ui-menu-sep')).toHaveLength(1);

    clickButton('Demo Plugin');
    await settle();
    const details = () => host.querySelector<HTMLElement>('.plugin-details')!;
    expect(details().querySelector('[data-testid="plugin-reload-btn"]')).toBeNull();

    details().querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    await settle();
    expect(details().querySelector('[data-testid="plugin-menu-reload"]')).toBeNull();
    expect(
      [...details().querySelectorAll<HTMLElement>('.plugin-actions__menu .ui-menu-item')].map((item) =>
        item.textContent?.trim(),
      ),
    ).toEqual(['Uninstall plugin']);
    expect(details().querySelector('.plugin-actions__menu .ui-menu-sep')).toBeNull();

    plugins.state.uiPluginsEnabled = true;
    await settle();

    expect(details().querySelector('[data-testid="plugin-reload-btn"]')).not.toBeNull();
    expect(details().querySelector('[data-testid="plugin-menu-reload"]')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('.plugin-details__header [aria-label="Back"]')!.click();
    await settle();

    expect(installedItem().querySelector('[data-testid="plugin-reload-btn"]')).not.toBeNull();
    installedItem().querySelector<HTMLButtonElement>('[aria-label="More actions"]')!.click();
    await settle();
    expect(installedItem().querySelector('[data-testid="plugin-menu-reload"]')).not.toBeNull();
  });

});
