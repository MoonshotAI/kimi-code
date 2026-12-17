<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Switch, Tooltip } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { extensionProjectLabel, isExtensionConfigError, matchesExtensionQuery, skillEntryKey } from '../extensionItemUtils';
import ExtensionItemRow from '../ExtensionItemRow.vue';
import ExtensionListState from '../ExtensionListState.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
import ExtensionSectionList, { type ExtensionSection } from '../ExtensionSectionList.vue';
import ExtensionSourceTag from '../ExtensionSourceTag.vue';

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

const sections = computed<ExtensionSection<AppSkillEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppSkillEntry) => matchesExtensionQuery(query, [entry.name, entry.description, entry.plugin?.name]);
  return [
    { key: 'custom', title: props.customTitle ?? t('settings.plugins.custom'), rows: props.groups.custom.filter(filterBy) },
    { key: 'managed', title: t('settings.plugins.managed'), rows: props.groups.managed.filter(filterBy) },
    { key: 'plugin', title: t('extensions.skills.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
    { key: 'builtin', title: t('extensions.skills.builtin'), rows: props.groups.builtin.filter(filterBy) },
  ];
});

function projectLabel(entry: AppSkillEntry): string {
  return extensionProjectLabel(entry, props.projectNameOf);
}

function overriddenTooltip(entry: AppSkillEntry): string {
  const override = entry.overriddenBy;
  if (override === undefined) return '';
  if (override.source === 'plugin') {
    return t('extensions.skills.overriddenByPlugin', { name: override.plugin?.name ?? '' });
  }
  if (override.source === 'builtin') return t('extensions.skills.overriddenByBuiltin');
  if (override.scope === 'project') {
    const name = props.projectNameOf?.(override.projectId) ?? override.projectId ?? '';
    return t('extensions.skills.overriddenByProject', { name });
  }
  return t('extensions.skills.overriddenByGlobal');
}

function menuItems(entry: AppSkillEntry): ExtensionRowMenuItem[] {
  if (entry.source === 'builtin') return [];
  const items: ExtensionRowMenuItem[] = [
    { key: 'details', label: t('extensions.viewDetails'), icon: 'info' },
  ];
  if (entry.source === 'custom' && entry.path !== undefined) {
    items.push({ key: 'delete', label: t('extensions.delete'), icon: 'trash', danger: true, separatorBefore: true });
  }
  if (entry.source === 'plugin' && entry.plugin !== undefined && props.canManagePlugin?.(entry) !== false) {
    items.push({ key: 'manage-plugin', label: t('extensions.skills.managePlugin') });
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
  <ExtensionListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    :error-title="t('extensions.installedLoadFailed')"
    :error-mode="isExtensionConfigError(error) ? 'raw' : 'plain'"
    @retry="emit('retry')"
  >
    <ExtensionSectionList
      :sections="sections"
      :row-key="skillEntryKey"
      :searching="searching"
      :search-query="search.trim()"
      :search-title="t('extensions.searchEmptySkillsTitle')"
      :search-target="t('extensions.searchTargetSkills')"
      group-attr="data-skill-group"
    >
      <template #row="{ row: entry }">
        <ExtensionItemRow
          icon="skill"
          :title="entry.name"
          :description="entry.description"
          @select="emit('openDetails', entry)"
        >
          <template #badge>
            <ExtensionSourceTag
              :project-name="entry.scope === 'project' ? projectLabel(entry) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
            />
            <Tooltip
              v-if="entry.overriddenBy"
              :text="overriddenTooltip(entry)"
              placement="bottom"
              arrow
            >
              <span class="ext-status-badge ext-status-badge--muted" tabindex="0">
                <span class="ext-status-badge__dot" aria-hidden="true" />
                <span>{{ t('extensions.skills.overridden') }}</span>
              </span>
            </Tooltip>
          </template>
          <template #actions>
            <ExtensionRowMenu
              :items="menuItems(entry)"
              reveal-on-hover
              @select="onMenuSelect(entry, $event)"
            />
            <Tooltip
              v-if="entry.toggleable && !entry.overriddenBy"
              :text="t(entry.enabled ? 'extensions.clickToDisable' : 'extensions.clickToEnable')"
              placement="bottom"
              arrow
            >
              <Switch
                :model-value="entry.enabled"
                :disabled="entry.path !== undefined && busy?.[entry.path] === true"
                :label="t('extensions.skills.enableSkill')"
                @update:model-value="emit('toggle', entry, $event)"
              />
            </Tooltip>
            <Switch
              v-else-if="entry.toggleable"
              :model-value="false"
              disabled
              :label="t('extensions.skills.enableSkill')"
            />
          </template>
        </ExtensionItemRow>
      </template>
    </ExtensionSectionList>
  </ExtensionListState>
</template>
