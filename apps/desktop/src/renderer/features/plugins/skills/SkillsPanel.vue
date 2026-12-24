<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { AppSkillEntry } from '../../../core/api';
import {
  skillEntryKey,
  useSkillsPanel,
  type ExtensionListErrorKind,
  type SectionExpansion,
  type SkillsPanelGroups,
} from '../../../client/composables';
import EnableSwitch from '../EnableSwitch.vue';
import ExtensionRow from '../ExtensionRow.vue';
import ListState from '../ListState.vue';
import RowMenu from '../RowMenu.vue';
import SectionList from '../SectionList.vue';
import SourceTag from '../SourceTag.vue';
import StatusBadge from '../StatusBadge.vue';
import ScopeHint from '../ScopeHint.vue';

const props = withDefaults(defineProps<{
  search?: string;
  groups: SkillsPanelGroups;
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  errorKind?: ExtensionListErrorKind | null;
  busy?: Record<string, boolean>;
  customTitle?: string;
  projectNameOf?: (projectId: string | undefined) => string | undefined;
  canManagePlugin?: (entry: AppSkillEntry) => boolean;
  expansion?: SectionExpansion;
}>(), {
  search: '',
  loading: false,
  loaded: false,
  error: null,
  errorKind: null,
  busy: undefined,
  projectNameOf: undefined,
  canManagePlugin: undefined,
  expansion: undefined,
});

const emit = defineEmits<{
  openDetails: [entry: AppSkillEntry];
  toggle: [entry: AppSkillEntry, enabled: boolean];
  delete: [entry: AppSkillEntry];
  managePlugin: [pluginId: string];
  retry: [];
}>();

const { t } = useI18n();
const {
  sections,
  emptyCustomText,
  searching,
  projectLabel,
  overriddenTooltip,
  menuItems,
  onMenuSelect,
} = useSkillsPanel({
  search: () => props.search,
  groups: () => props.groups,
  customTitle: () => props.customTitle,
  projectNameOf: () => props.projectNameOf,
  canManagePlugin: () => props.canManagePlugin,
  onOpenDetails: (entry) => emit('openDetails', entry),
  onManagePlugin: (pluginId) => emit('managePlugin', pluginId),
  onDelete: (entry) => emit('delete', entry),
});

function scopeProjectName(entry: AppSkillEntry): string {
  const projectId = entry.shadowedByProject?.projectId ?? entry.projectId;
  return props.projectNameOf?.(projectId) ?? projectId ?? '';
}

function isGlobalCustomOverride(entry: AppSkillEntry): boolean {
  return entry.overriddenBy?.source === 'custom' && entry.overriddenBy.scope === 'global';
}
</script>
<template>
  <ListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    :error-title="t('plugins.installedLoadFailed')"
    :error-mode="errorKind === 'network' ? 'plain' : 'raw'"
    @retry="emit('retry')"
  >
    <SectionList
      :sections="sections"
      :row-key="skillEntryKey"
      :empty-custom-text="emptyCustomText"
      :searching="searching"
      :search-query="search.trim()"
      :search-title="t('plugins.searchEmptySkillsTitle')"
      :search-target="t('plugins.searchTargetSkills')"
      group-attr="data-skill-group"
      :expansion="expansion"
    >
      <template #row="{ row: entry }">
        <ExtensionRow
          icon="skill"
          :title="entry.name"
          :description="entry.description"
          @select="emit('openDetails', entry)"
        >
          <template #badge>
            <ScopeHint
              v-if="entry.shadowedByProject"
              :text="t('plugins.skills.shadowedByProject', { name: scopeProjectName(entry) })"
              :tooltip="t('plugins.skills.shadowedByProjectTooltip', { name: scopeProjectName(entry) })"
            />
            <ScopeHint
              v-else-if="entry.coversGlobal"
              :text="t('plugins.skills.coversGlobal')"
              :tooltip="t('plugins.skills.coversGlobalTooltip')"
            />
            <StatusBadge
              v-else-if="entry.overriddenBy && !isGlobalCustomOverride(entry)"
              tone="muted"
              :text="t('plugins.skills.overridden')"
              :tooltip="overriddenTooltip(entry)"
            />
            <SourceTag
              :project-name="entry.scope === 'project' ? projectLabel(entry) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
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
              v-else-if="entry.toggleable && entry.overriddenBy"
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
