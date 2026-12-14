<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Switch } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { toast } from '@moonshot-ai/app-client/client';
import { OpenWithDefaultAppKey, RevealInFolderKey } from '@moonshot-ai/app-client/contracts';
import { extensionProjectLabel, matchesExtensionQuery } from '../extensionItemUtils';
import ExtensionItemRow from '../ExtensionItemRow.vue';
import ExtensionListState from '../ExtensionListState.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
import ExtensionSectionList, { type ExtensionSection } from '../ExtensionSectionList.vue';
import ExtensionSourceTag from '../ExtensionSourceTag.vue';
import SkillDetailDialog from './SkillDetailDialog.vue';

const props = withDefaults(defineProps<{
  search?: string;
  groups: {
    custom: AppSkillEntry[];
    plugin: AppSkillEntry[];
    builtin: AppSkillEntry[];
  };
  loading?: boolean;
  loaded?: boolean;
  error?: string | null;
  busy?: Record<string, boolean>;
  projectNameOf?: (projectId: string | undefined) => string | undefined;
  pluginDisabled?: (entry: AppSkillEntry) => boolean;
  canManagePlugin?: (entry: AppSkillEntry) => boolean;
}>(), {
  search: '',
  loading: false,
  loaded: false,
  error: null,
  busy: undefined,
  projectNameOf: undefined,
  pluginDisabled: undefined,
  canManagePlugin: undefined,
});

const emit = defineEmits<{
  toggle: [entry: AppSkillEntry, enabled: boolean];
  managePlugin: [pluginId: string];
  retry: [];
}>();

const { t } = useI18n();
const openWithDefaultApp = inject(OpenWithDefaultAppKey, undefined);
const revealInFolder = inject(RevealInFolderKey, undefined);
const selectedSkill = ref<AppSkillEntry | null>(null);

const normalizedQuery = computed(() => props.search.trim().toLocaleLowerCase());
const searching = computed(() => normalizedQuery.value !== '');

const sections = computed<ExtensionSection<AppSkillEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppSkillEntry) => matchesExtensionQuery(query, [entry.name, entry.description, entry.plugin?.name]);
  return [
    { key: 'custom', title: t('settings.plugins.custom'), rows: props.groups.custom.filter(filterBy), showEmpty: true },
    { key: 'plugin', title: t('extensions.skills.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
    { key: 'builtin', title: t('extensions.skills.builtin'), rows: props.groups.builtin.filter(filterBy) },
  ];
});

function rowKey(entry: AppSkillEntry): string {
  return [entry.source, entry.scope, entry.projectId ?? '', entry.plugin?.id ?? '', entry.path ?? entry.name].join(':');
}

function isDimmed(entry: AppSkillEntry): boolean {
  return !entry.enabled || props.pluginDisabled?.(entry) === true;
}

function statusText(entry: AppSkillEntry): string {
  return props.pluginDisabled?.(entry) === true ? t('extensions.skills.pluginDisabled') : '';
}

function projectLabel(entry: AppSkillEntry): string {
  return extensionProjectLabel(entry, props.projectNameOf);
}

function menuItems(entry: AppSkillEntry): ExtensionRowMenuItem[] {
  const items: ExtensionRowMenuItem[] = [
    { key: 'details', label: t('extensions.viewDetails') },
  ];
  if (entry.source === 'custom' && entry.path !== undefined) {
    if (openWithDefaultApp !== undefined) {
      items.push({ key: 'edit', label: t('extensions.edit') });
    }
    if (revealInFolder !== undefined) {
      items.push({ key: 'reveal', label: t('conversation.revealInFolder') });
    }
    items.push({ key: 'copy-path', label: t('filePreview.copyPath') });
  }
  if (entry.source === 'plugin' && entry.plugin !== undefined && props.canManagePlugin?.(entry) !== false) {
    items.push({ key: 'manage-plugin', label: t('extensions.skills.managePlugin') });
  }
  return items;
}

async function onMenuSelect(entry: AppSkillEntry, key: string): Promise<void> {
  if (key === 'details') {
    selectedSkill.value = entry;
    return;
  }
  if (key === 'manage-plugin' && entry.plugin !== undefined) {
    emit('managePlugin', entry.plugin.id);
    return;
  }
  if (entry.path === undefined) return;
  if (key === 'edit' && openWithDefaultApp !== undefined) {
    const ok = await openWithDefaultApp(entry.path);
    if (!ok) toast({ mode: 'replace', variant: 'danger', title: t('filePreview.openFailed'), duration: 4_000 });
    return;
  }
  if (key === 'reveal' && revealInFolder !== undefined) {
    await revealInFolder(entry.path);
    return;
  }
  if (key === 'copy-path') {
    const ok = await copyTextToClipboard(entry.path);
    if (ok) toast({ mode: 'replace', title: t('filePreview.copied'), duration: 2_000 });
  }
}

function openDetails(entry: AppSkillEntry): void {
  selectedSkill.value = entry;
}

defineExpose({ openDetails, rowKey });
</script>

<template>
  <ExtensionListState
    :loading="loading"
    :loaded="loaded"
    :error="error"
    @retry="emit('retry')"
  >
    <ExtensionSectionList
      :sections="sections"
      :row-key="rowKey"
      :empty-custom-text="t('extensions.skills.emptyCustom')"
      :searching="searching"
      :search-query="search.trim()"
      :search-target="t('extensions.searchTargetSkills')"
      group-attr="data-skill-group"
    >
      <template #row="{ row: entry }">
        <ExtensionItemRow
          icon="skill"
          :title="entry.name"
          :description="entry.description"
          :status-text="statusText(entry)"
          status-tone="muted"
          :dimmed="isDimmed(entry)"
          @select="selectedSkill = entry"
        >
          <template #badge>
            <ExtensionSourceTag
              :project-name="entry.scope === 'project' ? projectLabel(entry) : undefined"
              :project-dir="entry.scope === 'project' ? entry.projectDir : undefined"
              :plugin-name="entry.source === 'plugin' ? entry.plugin?.name : undefined"
            />
          </template>
          <template #actions>
            <Switch
              v-if="entry.toggleable"
              :model-value="entry.enabled"
              :disabled="entry.path !== undefined && busy?.[entry.path] === true"
              :label="t('extensions.skills.enableSkill')"
              @update:model-value="emit('toggle', entry, $event)"
            />
            <ExtensionRowMenu
              :items="menuItems(entry)"
              @select="onMenuSelect(entry, $event)"
            />
          </template>
        </ExtensionItemRow>
      </template>
    </ExtensionSectionList>
  </ExtensionListState>

  <SkillDetailDialog
    :open="selectedSkill !== null"
    :skill="selectedSkill"
    :project-name="selectedSkill?.scope === 'project' ? projectLabel(selectedSkill) : undefined"
    :plugin-disabled="selectedSkill ? pluginDisabled?.(selectedSkill) : false"
    @close="selectedSkill = null"
  />
</template>
