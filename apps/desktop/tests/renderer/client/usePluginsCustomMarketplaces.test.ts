import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { setKimiClientDeps } from '../../../src/renderer/client/client/deps';

const apiMock = {
  listPluginMarketplace: vi.fn(),
  listCustomPluginMarketplaces: vi.fn(),
  listPluginsState: vi.fn(),
  listCapabilities: vi.fn(),
  installPlugin: vi.fn(),
  previewPlugin: vi.fn(),
  getPluginInfo: vi.fn(),
};

initClientApi(createFakeKimiWebApi(apiMock as never));
setKimiClientDeps({ t: (key) => key });

import { createApp, ref } from 'vue';
import type { AppCustomPluginMarketplace, AppPluginSummary } from '../../../src/renderer/core/api';
import {
  __resetPluginsForTests,
  pluginRowShowsInstall,
  usePlugins,
  usePluginsSearch,
  type InstalledKindTab,
  type PluginSourceView,
  type PluginViewModel,
} from '../../../src/renderer/client/composables';

function installed(id: string, version: string): AppPluginSummary {
  return {
    id,
    displayName: id,
    version,
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'zip-url',
    origin: 'custom',
    installedAt: '2026-12-01T00:00:00Z',
  };
}

const acmeInternal: AppCustomPluginMarketplace = {
  id: 'acme-internal',
  pluginId: 'acme-catalog',
  title: 'Acme Internal',
  url: 'https://catalog.example.com/marketplace.json',
  entries: [
    {
      id: 'acme-notes',
      displayName: 'Acme Notes',
      shortDescription: 'Team notes',
      version: '1.2.0',
      shareUrl: 'https://plugins.example.com/?install=acme-notes',
      installSource: 'https://catalog.example.com/packages/acme-notes-1.2.0.zip',
    },
    {
      id: 'acme-board',
      displayName: 'Acme Board',
      version: '2.0.0',
      installSource: 'https://catalog.example.com/packages/acme-board-2.0.0.zip',
    },
    {
      id: 'acme-lint',
      displayName: 'Acme Lint',
      version: '0.3.0',
      installSource: 'git@git.example.com:team/acme-lint.git#main',
    },
  ],
};

describe('usePlugins custom marketplaces', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetPluginsForTests();
    usePlugins().state.loaded = false;
    apiMock.listPluginMarketplace.mockResolvedValue([]);
    apiMock.listCapabilities.mockResolvedValue([]);
    apiMock.listCustomPluginMarketplaces.mockResolvedValue([acmeInternal]);
    apiMock.listPluginsState.mockResolvedValue({
      plugins: [installed('acme-notes', '1.0.0'), installed('acme-board', '2.0.0')],
      uiPluginsEnabled: true,
    });
  });

  it('builds rows that track local installs and SemVer updates without duplicating installed rows', async () => {
    const plugins = usePlugins();
    plugins.setPluginListLocale('zh-CN');
    await plugins.refresh(true);

    expect(apiMock.listCustomPluginMarketplaces).toHaveBeenCalledWith('zh-CN');
    expect(plugins.customMarketplaceGroups.value).toHaveLength(1);
    const [group] = plugins.customMarketplaceGroups.value;
    expect(group).toMatchObject({ key: 'custom:acme-catalog:acme-internal', title: 'Acme Internal' });
    const byId = new Map(group!.rows.map((row) => [row.id, row]));

    expect(byId.get('acme-notes')).toMatchObject({
      installedPlugin: { id: 'acme-notes', version: '1.0.0' },
      updateAvailable: true,
      customMarketplaceId: 'acme-internal',
      customInstallSource: 'https://catalog.example.com/packages/acme-notes-1.2.0.zip',
      shortDescription: 'Team notes',
    });
    expect(byId.get('acme-board')).toMatchObject({ updateAvailable: false });
    expect(byId.get('acme-board')?.installedPlugin?.id).toBe('acme-board');
    expect(byId.get('acme-lint')?.installedPlugin).toBeUndefined();

    expect(pluginRowShowsInstall(byId.get('acme-notes')!)).toBe(true);
    expect(pluginRowShowsInstall(byId.get('acme-board')!)).toBe(false);
    expect(pluginRowShowsInstall(byId.get('acme-lint')!)).toBe(true);

    expect(plugins.installedRows.value.map((row) => row.id).toSorted()).toEqual(['acme-board', 'acme-notes']);
    expect(plugins.marketplaceRows.value).toEqual([]);
  });

  it('previews and installs custom rows from their remote install source', async () => {
    const plugins = usePlugins({ locale: 'en' });
    await plugins.refresh(true);
    const rows = new Map(plugins.customMarketplaceRows.value.map((row) => [row.id, row]));

    apiMock.previewPlugin.mockResolvedValue({ skills: [], mcpServers: [] });
    apiMock.getPluginInfo.mockResolvedValue({ skills: [], mcpServers: [] });
    await plugins.loadPluginCapabilities(rows.get('acme-notes')!, 'custom:acme-catalog:acme-internal');
    expect(apiMock.previewPlugin).toHaveBeenCalledWith({
      source: 'https://catalog.example.com/packages/acme-notes-1.2.0.zip',
      locale: 'en',
    });
    await plugins.loadPluginCapabilities(rows.get('acme-board')!, 'custom:acme-catalog:acme-internal');
    expect(apiMock.getPluginInfo).toHaveBeenCalledWith('acme-board', 'en');

    apiMock.installPlugin.mockImplementation(async (input: string | { source: string }) =>
      installed(JSON.stringify(input).includes('notes') ? 'acme-notes' : 'acme-lint', '1.2.0'),
    );
    await expect(
      plugins.installRow(rows.get('acme-notes')!, { grantPermissions: true, trustLocalProcess: false }),
    ).resolves.toBe('installed');
    expect(apiMock.installPlugin).toHaveBeenLastCalledWith(
      {
        source: 'https://catalog.example.com/packages/acme-notes-1.2.0.zip',
        grantPermissions: true,
        trustLocalProcess: false,
      },
      { overwrite: true },
    );

    await expect(plugins.installRow(rows.get('acme-lint')!)).resolves.toBe('installed');
    expect(apiMock.installPlugin).toHaveBeenLastCalledWith('git@git.example.com:team/acme-lint.git#main');
  });

  it('keeps the marketplace usable when custom marketplaces fail to load', async () => {
    apiMock.listCustomPluginMarketplaces.mockRejectedValue(new Error('offline'));
    const plugins = usePlugins();
    await plugins.refresh(true);
    expect(plugins.state.catalogLoaded).toBe(true);
    expect(plugins.state.customMarketplacesLoaded).toBe(true);
    expect(plugins.customMarketplaceGroups.value).toEqual([]);
  });

  it('exposes shareLink only from a valid custom marketplace shareUrl', async () => {
    apiMock.listPluginMarketplace.mockResolvedValue([
      { id: 'demo-board', tier: 'official', displayName: 'Demo Board', source: 'demo-board.zip' },
    ]);
    apiMock.listCustomPluginMarketplaces.mockResolvedValue([
      {
        ...acmeInternal,
        entries: [
          ...acmeInternal.entries,
          {
            id: 'acme-bad-share',
            displayName: 'Acme Bad Share',
            shareUrl: 'kimi-code://plugin-install?id=acme-bad-share',
            installSource: 'https://catalog.example.com/packages/acme-bad-share-1.0.0.zip',
          },
        ],
      },
    ]);
    apiMock.listPluginsState.mockResolvedValue({
      plugins: [
        installed('acme-notes', '1.0.0'),
        installed('acme-board', '2.0.0'),
        { ...installed('local-kit', '0.1.0'), source: 'local-path', originalSource: '/Users/dev/local-kit' },
      ],
      uiPluginsEnabled: true,
    });
    const plugins = usePlugins({ locale: 'en' });
    await plugins.refresh(true);

    const customRows = new Map(plugins.customMarketplaceRows.value.map((row) => [row.id, row]));
    expect(customRows.get('acme-notes')?.shareLink).toBe('https://plugins.example.com/?install=acme-notes');
    expect(customRows.get('acme-board')?.shareLink).toBeUndefined();
    expect(customRows.get('acme-lint')?.shareLink).toBeUndefined();
    expect(customRows.get('acme-bad-share')?.shareLink).toBeUndefined();

    const rows = new Map(plugins.rows.value.map((row) => [row.id, row]));
    expect(rows.get('demo-board')?.shareLink).toBeUndefined();
    expect(rows.get('acme-notes')?.shareLink).toBe('https://plugins.example.com/?install=acme-notes');
    expect(rows.get('acme-board')?.shareLink).toBeUndefined();
    expect(rows.get('local-kit')?.shareLink).toBeUndefined();
  });

  it('settles custom marketplaces and installed plugins without waiting for a stalled public catalog', async () => {
    const slowCatalog = Promise.withResolvers<never[]>();
    apiMock.listPluginMarketplace.mockReturnValueOnce(slowCatalog.promise);
    const plugins = usePlugins();
    const pendingRefresh = plugins.refresh(true);

    await vi.waitFor(() => {
      expect(plugins.state.customMarketplacesLoaded).toBe(true);
      expect(plugins.state.customMarketplacesLoading).toBe(false);
    });
    expect(plugins.customMarketplaceGroups.value.map((group) => group.title)).toEqual(['Acme Internal']);
    expect(plugins.state.loading).toBe(true);

    await plugins.refreshInstalledOnly();
    expect(plugins.state.loaded).toBe(true);
    expect(plugins.installedRows.value.map((item) => item.id).toSorted()).toEqual(['acme-board', 'acme-notes']);

    slowCatalog.resolve([]);
    await pendingRefresh;
    expect(plugins.state.loading).toBe(false);
  });

  it('isolates search drafts, committed queries, and suggestions per custom marketplace tab', async () => {
    apiMock.listCustomPluginMarketplaces.mockResolvedValueOnce([
      {
        id: 'team-catalog',
        pluginId: 'team-catalog-source',
        title: 'Team Catalog',
        url: 'https://plugins.example.com/team/marketplace.json',
        entries: [
          {
            id: 'sprint-board',
            displayName: 'Sprint Board',
            shortDescription: 'Track sprint tasks',
            installSource: 'https://plugins.example.com/team/sprint-board-1.0.0.zip',
          },
        ],
      },
      {
        id: 'ops-catalog',
        pluginId: 'team-catalog-source',
        title: 'Ops Catalog',
        url: 'https://plugins.example.com/ops/marketplace.json',
        entries: [
          {
            id: 'release-checklist',
            displayName: 'Release Checklist',
            shortDescription: 'Verify release gates',
            installSource: 'https://plugins.example.com/ops/release-checklist-1.0.0.zip',
          },
        ],
      },
    ]);
    const plugins = usePlugins({ locale: 'en' });
    await plugins.refresh(true);

    const topTab = ref<PluginSourceView>('custom:team-catalog-source:team-catalog');
    const installedTab = ref<InstalledKindTab>('plugins');
    const opened: PluginViewModel[] = [];
    const search = createApp(() => null).runWithContext(() =>
      usePluginsSearch({
        topTab,
        installedTab,
        marketplaceRows: plugins.marketplaceRows,
        customMarketplaceGroups: plugins.customMarketplaceGroups,
        installedRows: plugins.installedRows,
        skillEntries: ref([]),
        mcpEntries: ref([]),
        onOpenSkill: () => {},
        onEditMcp: () => {},
        onOpenPlugin: (item) => opened.push(item),
        onOpenPluginById: () => {},
      }),
    );

    search.activeDraft.value = 'sprint';
    expect(search.searchSuggestions.value.map((item) => [item.title, item.subtitle])).toEqual([
      ['Sprint Board', 'Team Catalog'],
    ]);
    search.commitSearch();
    expect(search.activeMarketplaceSearch.value).toBe('sprint');

    topTab.value = 'custom:team-catalog-source:ops-catalog';
    expect(search.activeDraft.value).toBe('');
    expect(search.activeMarketplaceSearch.value).toBe('');
    search.activeDraft.value = 'release';
    expect(search.searchSuggestions.value.map((item) => [item.title, item.subtitle])).toEqual([
      ['Release Checklist', 'Ops Catalog'],
    ]);
    search.onSearchSelect('release-checklist');
    expect(opened.map((item) => item.id)).toEqual(['release-checklist']);

    topTab.value = 'marketplace';
    expect(search.activeDraft.value).toBe('');
    expect(search.activeMarketplaceSearch.value).toBe('');

    topTab.value = 'custom:team-catalog-source:team-catalog';
    expect(search.activeDraft.value).toBe('sprint');
    expect(search.activeMarketplaceSearch.value).toBe('sprint');
    search.clearSearch();
    expect(search.activeMarketplaceSearch.value).toBe('');
  });

  it('backfills custom marketplace iconUrl onto installed rows, installed search suggestions, and mixed-case entry IDs', async () => {
    apiMock.listCustomPluginMarketplaces.mockResolvedValueOnce([
      {
        ...acmeInternal,
        entries: [
          {
            id: 'acme-notes',
            displayName: 'Acme Notes',
            shortDescription: 'Team notes',
            version: '1.2.0',
            iconUrl: 'https://catalog.example.com/icons/acme-notes.png',
            installSource: 'https://catalog.example.com/packages/acme-notes-1.2.0.zip',
          },
          {
            id: 'Acme-Board',
            displayName: 'Acme Board',
            version: '2.0.0',
            iconUrl: 'https://catalog.example.com/icons/acme-board.svg',
            installSource: 'https://catalog.example.com/packages/acme-board-2.0.0.zip',
          },
          {
            id: 'acme-local-icon',
            displayName: 'Acme Local Icon',
            version: '1.0.0',
            installSource: 'https://catalog.example.com/packages/acme-local-icon-1.0.0.zip',
          },
        ],
      },
    ]);
    apiMock.listPluginsState.mockResolvedValueOnce({
      plugins: [
        installed('acme-notes', '1.0.0'),
        installed('acme-board', '2.0.0'),
        {
          ...installed('acme-local-icon', '1.0.0'),
          icon: 'data:image/svg+xml;base64,PHN2Zy8+',
        },
      ],
      uiPluginsEnabled: true,
    });

    const plugins = usePlugins({ locale: 'en' });
    await plugins.refresh(true);

    const installedById = new Map(plugins.installedRows.value.map((row) => [row.id, row]));
    expect(installedById.get('acme-notes')?.iconUrl).toBe(
      'https://catalog.example.com/icons/acme-notes.png',
    );
    expect(installedById.get('acme-board')?.iconUrl).toBe(
      'https://catalog.example.com/icons/acme-board.svg',
    );
    expect(installedById.get('acme-local-icon')?.iconUrl).toBe(
      'data:image/svg+xml;base64,PHN2Zy8+',
    );
    expect(
      plugins.installedGroups.value.custom.map((row) => [row.id, row.iconUrl]),
    ).toEqual([
      ['acme-board', 'https://catalog.example.com/icons/acme-board.svg'],
      ['acme-local-icon', 'data:image/svg+xml;base64,PHN2Zy8+'],
      ['acme-notes', 'https://catalog.example.com/icons/acme-notes.png'],
    ]);

    const customById = new Map(plugins.customMarketplaceRows.value.map((row) => [row.id, row]));
    expect(customById.get('Acme-Board')?.installedPlugin?.id).toBe('acme-board');

    const topTab = ref<PluginSourceView>('installed');
    const installedTab = ref<InstalledKindTab>('plugins');
    const search = createApp(() => null).runWithContext(() =>
      usePluginsSearch({
        topTab,
        installedTab,
        marketplaceRows: plugins.marketplaceRows,
        customMarketplaceGroups: plugins.customMarketplaceGroups,
        installedRows: plugins.installedRows,
        skillEntries: ref([]),
        mcpEntries: ref([]),
        onOpenSkill: () => {},
        onEditMcp: () => {},
        onOpenPlugin: () => {},
        onOpenPluginById: () => {},
      }),
    );

    search.activeDraft.value = 'notes';
    expect(search.searchSuggestions.value).toMatchObject([
      {
        key: 'acme-notes',
        iconUrl: 'https://catalog.example.com/icons/acme-notes.png',
      },
    ]);
  });

  it('loads custom marketplaces on first-screen installed-only refresh and still fetches catalogs on subsequent refresh()', async () => {
    apiMock.listCustomPluginMarketplaces.mockResolvedValue([
      {
        ...acmeInternal,
        entries: [
          {
            id: 'acme-notes',
            displayName: 'Acme Notes',
            version: '1.0.0',
            iconUrl: 'https://catalog.example.com/icons/acme-notes.png',
            installSource: 'https://catalog.example.com/packages/acme-notes-1.0.0.zip',
          },
        ],
      },
    ]);
    apiMock.listPluginsState.mockResolvedValue({
      plugins: [installed('acme-notes', '1.0.0')],
      uiPluginsEnabled: true,
    });

    const plugins = usePlugins({ locale: 'zh-CN' });
    await plugins.refreshInstalledOnly('zh-CN');
    await vi.waitFor(() => {
      expect(plugins.state.customMarketplacesLoaded).toBe(true);
    });
    expect(apiMock.listCustomPluginMarketplaces).toHaveBeenCalledWith('zh-CN');
    expect(plugins.installedRows.value[0]?.iconUrl).toBe(
      'https://catalog.example.com/icons/acme-notes.png',
    );
    expect(plugins.state.catalogLoaded).toBe(false);

    await plugins.refresh();
    expect(apiMock.listPluginMarketplace).toHaveBeenCalledTimes(1);
    expect(plugins.state.catalogLoaded).toBe(true);
  });

  it('merges maintainers and maintainerProfiles while backfilling avatar URLs across sources', async () => {
    apiMock.listCustomPluginMarketplaces.mockResolvedValueOnce([
      {
        ...acmeInternal,
        entries: [
          {
            id: 'acme-notes',
            displayName: 'Acme Notes',
            version: '1.2.0',
            maintainers: ['alice', 'bob'],
            maintainerProfiles: [
              { name: 'alice', avatarUrl: 'https://avatars.example.com/alice.png' },
              { name: 'bob' },
            ],
            installSource: 'https://catalog.example.com/packages/acme-notes-1.2.0.zip',
          },
          {
            id: 'acme-board',
            displayName: 'Acme Board',
            version: '2.0.0',
            installSource: 'https://catalog.example.com/packages/acme-board-2.0.0.zip',
          },
          {
            id: 'acme-lint',
            displayName: 'Acme Lint',
            version: '0.3.0',
            maintainers: ['dave'],
            installSource: 'git@git.example.com:team/acme-lint.git#main',
          },
        ],
      },
    ]);
    apiMock.listPluginsState.mockResolvedValueOnce({
      plugins: [
        {
          ...installed('acme-notes', '1.0.0'),
          maintainers: ['bob'],
          maintainerProfiles: [{ name: 'bob', avatarUrl: 'https://avatars.example.com/bob.png' }],
        },
        { ...installed('acme-board', '2.0.0'), maintainers: ['carol'] },
      ],
      uiPluginsEnabled: true,
    });

    const plugins = usePlugins({ locale: 'en' });
    await plugins.refresh(true);

    const customById = new Map(plugins.customMarketplaceRows.value.map((row) => [row.id, row]));
    expect(customById.get('acme-notes')?.maintainers).toEqual(['alice', 'bob']);
    expect(customById.get('acme-notes')?.maintainerProfiles).toEqual([
      { name: 'alice', avatarUrl: 'https://avatars.example.com/alice.png' },
      { name: 'bob', avatarUrl: 'https://avatars.example.com/bob.png' },
    ]);
    expect(customById.get('acme-board')?.maintainerProfiles).toEqual([{ name: 'carol' }]);
    expect(customById.get('acme-lint')?.maintainerProfiles).toEqual([{ name: 'dave' }]);

    const installedById = new Map(plugins.installedRows.value.map((row) => [row.id, row]));
    expect(installedById.get('acme-notes')?.maintainerProfiles).toEqual([
      { name: 'alice', avatarUrl: 'https://avatars.example.com/alice.png' },
      { name: 'bob', avatarUrl: 'https://avatars.example.com/bob.png' },
    ]);
    expect(installedById.get('acme-board')?.maintainerProfiles).toEqual([{ name: 'carol' }]);
  });
});
