<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { itemProjectLabel, isItemConfigError, matchesItemQuery, skillEntryKey } from '@moonshot-ai/app-client/composables';
import EnableSwitch from '../EnableSwitch.vue';
import ExtensionRow from '../ExtensionRow.vue';
import ListState from '../ListState.vue';
import RowMenu, { type RowMenuItem } from '../RowMenu.vue';
import SectionList, { type Section } from '../SectionList.vue';
import SourceTag from '../SourceTag.vue';
import StatusBadge from '../StatusBadge.vue';

const props = withDefaults(defineProps<{
  search?: string;
  groups: {
    custom: AppSkillEntry[];
    managed: AppSkillEntry[];
    plugin: AppSkillEntry[];
    builtin: AppSkillEntry[];
  };
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  busy?: Record<string, boolean>;
  customTitle?: string;
  projectNameOf?: (projectId: string | undefined) => string | undefined;
  canManagePlugin?: (entry: AppSkillEntry) => boolean;
}>(), {
  search: '',
  loading: false,
  loaded: false,
  error: null,
  busy: undefined,
  projectNameOf: undefined,
  canManagePlugin: undefined,
});

const emit = defineEmits<{
  openDetails: [entry: AppSkillEntry];
  toggle: [entry: AppSkillEntry, enabled: boolean];
  delete: [entry: AppSkillEntry];
  managePlugin: [pluginId: string];
  retry: [];
}>();

const { t } = useI18n();

const normalizedQuery = computed(() => props.search.trim().toLocaleLowerCase());
const searching = computed(() => normalizedQuery.value !== '');

const sections = computed<Section<AppSkillEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppSkillEntry) => matchesItemQuery(query, [entry.name, entry.description, entry.plugin?.name]);
  return [
    { key: 'custom', title: props.customTitle ?? t('settings.plugins.custom'), rows: props.groups.custom.filter(filterBy) },
    { key: 'managed', title: t('settings.plugins.managed'), rows: props.groups.managed.filter(filterBy) },
    { key: 'plugin', title: t('plugins.skills.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
    { key: 'builtin', title: t('plugins.skills.builtin'), rows: props.groups.builtin.filter(filterBy) },
  ];
});

function projectLabel(entry: AppSkillEntry): string {
  return itemProjectLabel(entry, props.projectNameOf);
}

function overriddenTooltip(entry: AppSkillEntry): string {
  const override = entry.overriddenBy;
  if (override === undefined) return '';
  if (override.source === 'plugin') {
    return t('plugins.skills.overriddenByPlugin', { name: override.plugin?.name ?? '' });
  }
  if (override.source === 'builtin') return t('plugins.skills.overriddenByBuiltin');
  if (override.scope === 'project') {
    const name = props.projectNameOf?.(override.projectId) ?? override.projectId ?? '';
    return t('plugins.skills.overriddenByProject', { name });
  }
  return t('plugins.skills.overriddenByGlobal');
}

function menuItems(entry: AppSkillEntry): RowMenuItem[] {
  if (entry.source === 'builtin') return [];
  const items: RowMenuItem[] = [
    { key: 'details', label: t('plugins.viewDetails'), icon: 'info' },
  ];
  if (entry.source === 'custom' && entry.path !== undefined) {
    items.push({ key: 'delete', label: t('plugins.delete'), icon: 'trash', danger: true, separatorBefore: true });
  }
  if (entry.source === 'plugin' && entry.plugin !== undefined && props.canManagePlugin?.(entry) !== false) {
    items.push({ key: 'manage-plugin', label: t('plugins.skills.managePlugin') });
  }
  return items;
}

function onMenuSelect(entry: AppSkillEntry, key: string): void {
  if (key === 'details') {
    emit('openDetails', entry);
    return;
  }
  if (key === 'manage-plugin' && entry.plugin !== undefined) {
    emit('managePlugin', entry.plugin.id);
    return;
  }
  if (key === 'delete') emit('delete', entry);
}
</script>

<template>
  <ListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    :error-title="t('plugins.installedLoadFailed')"
    :error-mode="isItemConfigError(error) ? 'raw' : 'plain'"
    @retry="emit('retry')"
  >
    <SectionList
      :sections="sections"
      :row-key="skillEntryKey"
      :searching="searching"
      :search-query="search.trim()"
      :search-title="t('plugins.searchEmptySkillsTitle')"
      :search-target="t('plugins.searchTargetSkills')"
      group-attr="data-skill-group"
    >
      <template #row="{ row: entry }">
        <ExtensionRow
          icon="skill"
          :title="entry.name"
          :description="entry.description"
          @select="emit('openDetails', entry)"
        >
          <template #badge>
            <SourceTag
              :project-name="entry.scope === 'project' ? projectLabel(entry) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
            />
            <StatusBadge
              v-if="entry.overriddenBy"
              tone="muted"
              :text="t('plugins.skills.overridden')"
              :tooltip="overriddenTooltip(entry)"
            />
          </template>
          <template #actions>
            <RowMenu
              :items="menuItems(entry)"
              reveal-on-hover
              @select="onMenuSelect(entry, $event)"
            />
            <EnableSwitch
              v-if="entry.toggleable && !entry.overriddenBy"
              :model-value="entry.enabled"
              :disabled="entry.path !== undefined && busy?.[entry.path] === true"
              :label="t('plugins.skills.enableSkill')"
              :tooltip="t(entry.enabled ? 'plugins.clickToDisable' : 'plugins.clickToEnable')"
              @update:model-value="emit('toggle', entry, $event)"
            />
            <EnableSwitch
              v-else-if="entry.toggleable"
              :model-value="false"
              disabled
              :label="t('plugins.skills.enableSkill')"
            />
          </template>
        </ExtensionRow>
      </template>
    </SectionList>
  </ListState>
</template>
