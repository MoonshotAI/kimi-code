import { computed, reactive, ref, type ComputedRef, type Ref } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { IconName } from '../../../ui/icons/icons';
import type { AppMcpEntry, AppSkillEntry } from '../../../core/api';
import { mcpEntryKey } from '../mcp/useMcpEntries';
import type { PluginCustomMarketplaceGroup, PluginViewModel } from './usePlugins';
import { isCustomMarketplaceTab, type PluginSourceView } from './usePluginDetails';
import type { InstalledKindTab } from './useExtensionsPageData';
import { matchesItemQuery, skillEntryKey } from './itemUtils';
import { matchesPluginSearch } from './pluginPresentation';

export interface SearchSuggestion {
  key: string;
  title: string;
  subtitle: string;
  icon: IconName;
  iconUrl?: string;
  installed?: boolean;
}

export const SEARCH_SUGGESTION_LIMIT = 5;

export function usePluginsSearch(options: {
  topTab: Ref<PluginSourceView>;
  installedTab: Ref<InstalledKindTab>;
  marketplaceRows: ComputedRef<readonly PluginViewModel[]>;
  customMarketplaceGroups?: ComputedRef<readonly PluginCustomMarketplaceGroup[]>;
  installedRows: ComputedRef<readonly PluginViewModel[]>;
  skillEntries: Ref<readonly AppSkillEntry[]>;
  mcpEntries: Ref<readonly AppMcpEntry[]>;
  onOpenSkill: (entry: AppSkillEntry) => void;
  onEditMcp: (entry: AppMcpEntry) => void;
  onOpenPlugin: (row: PluginViewModel) => void;
  onOpenPluginById: (pluginId: string) => void;
}) {
  const {
    topTab,
    installedTab,
    marketplaceRows,
    customMarketplaceGroups,
    installedRows,
    skillEntries,
    mcpEntries,
  } = options;
  const { t } = useKimiI18n();

  const marketplaceSearch = ref('');
  const customMarketplaceSearches = reactive<Record<string, string>>({});
  const pluginsSearch = ref('');
  const skillsSearch = ref('');
  const mcpSearch = ref('');
  const marketplaceDraft = ref('');
  const customMarketplaceDrafts = reactive<Record<string, string>>({});
  const pluginsDraft = ref('');
  const skillsDraft = ref('');
  const mcpDraft = ref('');

  const installedSearches = { plugins: pluginsSearch, skills: skillsSearch, mcp: mcpSearch };
  const installedDrafts = { plugins: pluginsDraft, skills: skillsDraft, mcp: mcpDraft };

  const activeDraft = computed({
    get: () => {
      if (topTab.value === 'marketplace') return marketplaceDraft.value;
      if (isCustomMarketplaceTab(topTab.value)) return customMarketplaceDrafts[topTab.value] ?? '';
      return installedDrafts[installedTab.value].value;
    },
    set: (value: string) => {
      if (topTab.value === 'marketplace') marketplaceDraft.value = value;
      else if (isCustomMarketplaceTab(topTab.value)) customMarketplaceDrafts[topTab.value] = value;
      else installedDrafts[installedTab.value].value = value;
    },
  });

  const activeMarketplaceSearch = computed(() => {
    if (isCustomMarketplaceTab(topTab.value)) return customMarketplaceSearches[topTab.value] ?? '';
    return marketplaceSearch.value;
  });

  const activeCustomGroup = computed(() =>
    isCustomMarketplaceTab(topTab.value)
      ? customMarketplaceGroups?.value.find((group) => group.key === topTab.value)
      : undefined,
  );

  const activePluginRows = computed<readonly PluginViewModel[]>(() => {
    if (topTab.value === 'installed') return installedRows.value;
    if (isCustomMarketplaceTab(topTab.value)) return activeCustomGroup.value?.rows ?? [];
    return marketplaceRows.value;
  });

  const searchPlaceholder = computed(() => {
    if (topTab.value !== 'installed') return t('plugins.searchPlaceholderPlugins');
    if (installedTab.value === 'skills') return t('plugins.searchPlaceholderSkills');
    if (installedTab.value === 'mcp') return t('plugins.searchPlaceholderMcp');
    return t('plugins.searchPlaceholderPlugins');
  });

  const pluginIconById = computed(() => {
    const map = new Map<string, string>();
    const customRows = (customMarketplaceGroups?.value ?? []).flatMap((group) => group.rows);
    for (const row of [...marketplaceRows.value, ...customRows, ...installedRows.value]) {
      if (row.iconUrl && !map.has(row.id)) map.set(row.id, row.iconUrl);
    }
    return map;
  });

  function pluginSuggestionSubtitle(row: PluginViewModel): string {
    if (topTab.value === 'marketplace') {
      return row.official ? t('settings.plugins.official') : t('settings.plugins.curated');
    }
    if (isCustomMarketplaceTab(topTab.value)) {
      return row.customMarketplaceTitle ?? activeCustomGroup.value?.title ?? t('settings.plugins.custom');
    }
    return row.installedPlugin?.origin === 'custom' ? t('settings.plugins.custom') : t('settings.plugins.marketplaceGroup');
  }

  const matchedSuggestions = computed<SearchSuggestion[]>(() => {
    const query = activeDraft.value.trim().toLocaleLowerCase();
    if (query === '') return [];
    if (topTab.value === 'installed' && installedTab.value === 'skills') {
      return skillEntries.value
        .filter((entry) => matchesItemQuery(query, [entry.name, entry.description, entry.plugin?.name]))
        .map((entry) => ({
          key: skillEntryKey(entry),
          title: entry.name,
          subtitle: entry.source === 'builtin'
            ? t('plugins.skills.builtin')
            : entry.source === 'plugin'
              ? t('plugins.skills.fromPlugin', { name: entry.plugin?.name ?? '' })
              : t('settings.plugins.custom'),
          icon: 'skill',
          iconUrl: entry.plugin ? pluginIconById.value.get(entry.plugin.id) : undefined,
        }));
    }
    if (topTab.value === 'installed' && installedTab.value === 'mcp') {
      return mcpEntries.value
        .filter((entry) => matchesItemQuery(query, [entry.name, entry.summary, entry.plugin?.name]))
        .map((entry) => ({
          key: mcpEntryKey(entry),
          title: entry.name,
          subtitle: entry.source === 'plugin'
            ? t('plugins.skills.fromPlugin', { name: entry.plugin?.name ?? '' })
            : entry.managed
              ? t('plugins.mcp.managedByOrg')
              : t('settings.plugins.custom'),
          icon: 'mcp',
          iconUrl: entry.plugin ? pluginIconById.value.get(entry.plugin.id) : undefined,
        }));
    }
    const isMarketplaceLike = topTab.value !== 'installed';
    return activePluginRows.value
      .filter((row) => matchesPluginSearch(row, query))
      .map((row) => ({
        key: row.id,
        title: row.displayName,
        subtitle: pluginSuggestionSubtitle(row),
        icon: 'plugin',
        iconUrl: row.iconUrl,
        installed: isMarketplaceLike && row.installedPlugin !== undefined,
      }));
  });

  const searchSuggestions = computed(() => matchedSuggestions.value.slice(0, SEARCH_SUGGESTION_LIMIT));
  const hasMoreSuggestions = computed(() => matchedSuggestions.value.length > SEARCH_SUGGESTION_LIMIT);

  function commitSearch(): void {
    if (topTab.value === 'marketplace') marketplaceSearch.value = activeDraft.value;
    else if (isCustomMarketplaceTab(topTab.value)) customMarketplaceSearches[topTab.value] = activeDraft.value;
    else installedSearches[installedTab.value].value = activeDraft.value;
  }

  function clearSearch(): void {
    if (topTab.value === 'marketplace') marketplaceSearch.value = '';
    else if (isCustomMarketplaceTab(topTab.value)) customMarketplaceSearches[topTab.value] = '';
    else installedSearches[installedTab.value].value = '';
  }

  function resetInstalledSearch(kind: InstalledKindTab): void {
    installedSearches[kind].value = '';
    installedDrafts[kind].value = '';
  }

  function onSearchSelect(key: string): void {
    if (topTab.value === 'installed' && installedTab.value === 'skills') {
      const entry = skillEntries.value.find((item) => skillEntryKey(item) === key);
      if (entry !== undefined) options.onOpenSkill(entry);
      return;
    }
    if (topTab.value === 'installed' && installedTab.value === 'mcp') {
      const entry = mcpEntries.value.find((item) => mcpEntryKey(item) === key);
      if (entry === undefined) return;
      if (entry.source === 'custom' && entry.editable) options.onEditMcp(entry);
      else if (entry.plugin !== undefined) options.onOpenPluginById(entry.plugin.id);
      return;
    }
    const row = activePluginRows.value.find((item) => item.id === key);
    if (row !== undefined) options.onOpenPlugin(row);
  }

  return {
    marketplaceSearch,
    activeMarketplaceSearch,
    pluginsSearch,
    skillsSearch,
    mcpSearch,
    activeDraft,
    searchPlaceholder,
    searchSuggestions,
    hasMoreSuggestions,
    commitSearch,
    clearSearch,
    resetInstalledSearch,
    onSearchSelect,
  };
}
