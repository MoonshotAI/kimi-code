import { computed } from 'vue';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import { itemProjectLabel, matchesItemQuery } from '../plugins/itemUtils';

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

export function useSkillsPanel(options: {
  search: () => string;
  groups: () => SkillsPanelGroups;
  customTitle: () => string | undefined;
  projectNameOf: () => ((projectId: string | undefined) => string | undefined) | undefined;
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
    if (override.scope === 'project') {
      const name = options.projectNameOf()?.(override.projectId) ?? override.projectId ?? '';
      return t('plugins.skills.overriddenByProject', { name });
    }
    return t('plugins.skills.overriddenByGlobal');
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
    menuItems,
    onMenuSelect,
  };
}
