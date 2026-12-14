<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Switch } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { toast } from '@moonshot-ai/app-client/client';
import { RevealInFolderKey } from '@moonshot-ai/app-client/contracts';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import { shortenHomePath } from '../../worktree/sessionDirectoryDisplay';
import { extensionProjectLabel, matchesExtensionQuery } from '../extensionItemUtils';
import ExtensionItemRow from '../ExtensionItemRow.vue';
import ExtensionListState from '../ExtensionListState.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
import ExtensionSectionList, { type ExtensionSection } from '../ExtensionSectionList.vue';
import ExtensionSourceTag from '../ExtensionSourceTag.vue';
import { useDeleteConfirm } from '../useDeleteConfirm';
import SkillDetailDialog from './SkillDetailDialog.vue';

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
  toggle: [entry: AppSkillEntry, enabled: boolean];
  delete: [entry: AppSkillEntry];
  managePlugin: [pluginId: string];
  retry: [];
}>();

const { t } = useI18n();
const revealInFolder = inject(RevealInFolderKey, undefined);
const selectedSkill = ref<AppSkillEntry | null>(null);
const {
  target: deleteTarget,
  busy: deleteBusy,
  open: openDelete,
  close: closeDelete,
} = useDeleteConfirm<AppSkillEntry>(
  (entry) => entry.path !== undefined && props.busy?.[entry.path] === true,
  (deleted) => {
    if (selectedSkill.value !== null && rowKey(selectedSkill.value) === rowKey(deleted)) {
      selectedSkill.value = null;
    }
  },
);

const deleteMessage = computed(() => {
  const entry = deleteTarget.value;
  if (entry === undefined) return '';
  const projectName = entry.scope === 'project' ? props.projectNameOf?.(entry.projectId) : undefined;
  const scope = entry.scope === 'project'
    ? projectName !== undefined
      ? t('extensions.skills.deleteScopeProject', { name: projectName })
      : t('extensions.skills.deleteScopeProjectUnknown')
    : t('extensions.skills.deleteScopeGlobal');
  const dir = entry.path?.replace(/[\\/]?SKILL\.md$/i, '') ?? '';
  return t('extensions.skills.deleteConfirmMessage', {
    scope,
    name: entry.name,
    dir: shortenHomePath(dir, workspacesStore().fsHome),
  });
});

const normalizedQuery = computed(() => props.search.trim().toLocaleLowerCase());
const searching = computed(() => normalizedQuery.value !== '');

const sections = computed<ExtensionSection<AppSkillEntry>[]>(() => {
  const query = normalizedQuery.value;
  const filterBy = (entry: AppSkillEntry) => matchesExtensionQuery(query, [entry.name, entry.description, entry.plugin?.name]);
  return [
    { key: 'custom', title: props.customTitle ?? t('settings.plugins.custom'), rows: props.groups.custom.filter(filterBy), showEmpty: true },
    { key: 'managed', title: t('settings.plugins.managed'), rows: props.groups.managed.filter(filterBy) },
    { key: 'plugin', title: t('extensions.skills.fromPlugins'), rows: props.groups.plugin.filter(filterBy) },
    { key: 'builtin', title: t('extensions.skills.builtin'), rows: props.groups.builtin.filter(filterBy) },
  ];
});

function rowKey(entry: AppSkillEntry): string {
  return [entry.source, entry.scope, entry.projectId ?? '', entry.plugin?.id ?? '', entry.path ?? entry.name].join(':');
}

function isDimmed(entry: AppSkillEntry): boolean {
  return !entry.enabled;
}

function projectLabel(entry: AppSkillEntry): string {
  return extensionProjectLabel(entry, props.projectNameOf);
}

function menuItems(entry: AppSkillEntry): ExtensionRowMenuItem[] {
  const items: ExtensionRowMenuItem[] = [
    { key: 'details', label: t('extensions.viewDetails') },
  ];
  if (entry.source === 'custom' && entry.path !== undefined) {
    if (revealInFolder !== undefined) {
      items.push({ key: 'reveal', label: t('conversation.revealInFolder') });
    }
    items.push({ key: 'copy-path', label: t('filePreview.copyPath') });
    items.push({ key: 'delete', label: t('extensions.delete'), danger: true, separatorBefore: true });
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
  if (key === 'delete') {
    openDelete(entry);
    return;
  }
  if (key === 'reveal' && revealInFolder !== undefined) {
    await revealInFolder(entry.path);
    return;
  }
  if (key === 'copy-path') {
    const ok = await copyTextToClipboard(entry.path);
    if (ok) toast({ layout: 'bar', mode: 'replace', title: t('filePreview.copied'), duration: 2_000 });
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
    :project-name="selectedSkill?.scope === 'project' ? projectNameOf?.(selectedSkill.projectId) : undefined"
    @close="selectedSkill = null"
  />
  <ConfirmDialog
    :open="deleteTarget !== undefined"
    :title="t('extensions.skills.deleteConfirmTitle')"
    :message="deleteMessage"
    :confirm-label="t('extensions.delete')"
    :loading="deleteBusy"
    variant="danger"
    size="sm"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(open) => { if (!open) closeDelete(); }"
    @confirm="deleteTarget !== undefined && emit('delete', deleteTarget)"
    @cancel="closeDelete"
  />
</template>
