import { computed } from 'vue';
import { useKimiI18n } from '../../../i18n';
import type { AppSkillEntry } from '../../../core/api';
import type { IconName } from '../../../ui/icons/icons';
import { itemProjectLabel, matchesItemQuery } from '../plugins/itemUtils';
import { isSkillShadowedByProject } from './useSkills';

export interface SkillsPanelGroups {
  custom: AppSkillEntry[];
  managed: AppSkillEntry[];
  plugin: AppSkillEntry[];
  builtin: AppSkillEntry[];
}

export interface SkillsPanelSection {
  key: string;
  title: string;
  rows: readonly AppSkillEntry[];
  showEmpty?: boolean;
}

export interface SkillsPanelMenuItem {
  key: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  separatorBefore?: boolean;
}

export function skillOverrideHint(
  entry: AppSkillEntry,
  options: {
    t: (key: string, params?: Record<string, unknown>) => string;
    projectNameOf?: (projectId: string | undefined) => string | undefined;
    enabledGlobalNames: ReadonlySet<string>;
  },
): string | undefined {
  if (isSkillShadowedByProject(entry)) {
    const projectId = entry.overriddenBy?.projectId;
    const name = options.projectNameOf?.(projectId) ?? projectId ?? '';
    return options.t('plugins.skills.shadowedByProject', { project: name });
  }
  if (
    entry.source === 'custom' &&
    entry.scope === 'project' &&
    entry.overriddenBy === undefined &&
    options.enabledGlobalNames.has(entry.name)
  ) {
    return options.t('plugins.skills.overridesGlobal');
  }
  return undefined;
}

export function useSkillsPanel(options: {
  search: () => string;
  groups: () => SkillsPanelGroups;
  customTitle: () => string | undefined;
  projectNameOf: () => ((projectId: string | undefined) => string | undefined) | undefined;
  enabledGlobalNames: () => ReadonlySet<string>;
  canManagePlugin: () => ((entry: AppSkillEntry) => boolean) | undefined;
  onOpenDetails: (entry: AppSkillEntry) => void;
  onManagePlugin: (pluginId: string) => void;
  onDelete: (entry: AppSkillEntry) => void;
}) {
  const { t } = useKimiI18n();

  const normalizedQuery = computed(() => options.search().trim().toLocaleLowerCase());
  const searching = computed(() => normalizedQuery.value !== '');

  const emptyCustomText = computed(() =>
    options.customTitle() === undefined ? t('plugins.skills.emptyCustom') : t('plugins.skills.emptyProject'),
  );

  const sections = computed<SkillsPanelSection[]>(() => {
    const query = normalizedQuery.value;
    const groups = options.groups();
    const filterBy = (entry: AppSkillEntry) => matchesItemQuery(query, [entry.name, entry.description, entry.plugin?.name]);
    return [
      {
        key: 'custom',
        title: options.customTitle() ?? t('settings.plugins.custom'),
        rows: groups.custom.filter(filterBy),
        showEmpty: true,
      },
      { key: 'plugin', title: t('plugins.skills.fromPlugins'), rows: groups.plugin.filter(filterBy) },
      { key: 'builtin', title: t('plugins.skills.builtin'), rows: groups.builtin.filter(filterBy) },
      { key: 'managed', title: t('settings.plugins.managed'), rows: groups.managed.filter(filterBy) },
    ];
  });

  function projectLabel(entry: AppSkillEntry): string {
    return itemProjectLabel(entry, options.projectNameOf());
  }

  function overriddenTooltip(entry: AppSkillEntry): string {
    const override = entry.overriddenBy;
    if (override === undefined) return '';
    if (override.source === 'plugin') {
      return t('plugins.skills.overriddenByPlugin', { name: override.plugin?.name ?? '' });
    }
    if (override.source === 'builtin') return t('plugins.skills.overriddenByBuiltin');
    return t('plugins.skills.overriddenByGlobal');
  }

  function overrideHint(entry: AppSkillEntry): string | undefined {
    return skillOverrideHint(entry, {
      t,
      projectNameOf: options.projectNameOf(),
      enabledGlobalNames: options.enabledGlobalNames(),
    });
  }

  function menuItems(entry: AppSkillEntry): SkillsPanelMenuItem[] {
    const items: SkillsPanelMenuItem[] = [
      { key: 'details', label: t('plugins.viewDetails'), icon: 'info' },
    ];
    if (entry.source === 'custom' && entry.path !== undefined) {
      items.push({ key: 'delete', label: t('plugins.skills.delete'), icon: 'trash', danger: true, separatorBefore: true });
    }
    if (entry.source === 'plugin' && entry.plugin !== undefined && options.canManagePlugin()?.(entry) !== false) {
      items.push({ key: 'manage-plugin', label: t('plugins.skills.managePlugin'), icon: 'plugin' });
    }
    return items;
  }

  function onMenuSelect(entry: AppSkillEntry, key: string): void {
    if (key === 'details') {
      options.onOpenDetails(entry);
      return;
    }
    if (key === 'manage-plugin' && entry.plugin !== undefined) {
      options.onManagePlugin(entry.plugin.id);
      return;
    }
    if (key === 'delete') options.onDelete(entry);
  }

  return {
    sections,
    emptyCustomText,
    searching,
    projectLabel,
    overriddenTooltip,
    overrideHint,
    menuItems,
    onMenuSelect,
  };
}
