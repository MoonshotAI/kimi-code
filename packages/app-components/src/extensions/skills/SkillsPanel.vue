<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Switch } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { toast } from '@moonshot-ai/app-client/client';
import { OpenWithDefaultAppKey, RevealInFolderKey } from '@moonshot-ai/app-client/contracts';
import ExtensionGroupHeader from '../ExtensionGroupHeader.vue';
import ExtensionSearchEmpty from '../ExtensionSearchEmpty.vue';
import ExtensionItemRow from '../ExtensionItemRow.vue';
import ExtensionListState from '../ExtensionListState.vue';
import ExtensionRowMenu, { type ExtensionRowMenuItem } from '../ExtensionRowMenu.vue';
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

function matches(entry: AppSkillEntry, query: string): boolean {
  if (query === '') return true;
  return [entry.name, entry.description, entry.plugin?.name ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

const normalizedQuery = computed(() => props.search.trim().toLocaleLowerCase());
const searching = computed(() => normalizedQuery.value !== '');

const sections = computed(() => {
  const query = normalizedQuery.value;
  const custom = props.groups.custom.filter((entry) => matches(entry, query));
  const plugin = props.groups.plugin.filter((entry) => matches(entry, query));
  const builtin = props.groups.builtin.filter((entry) => matches(entry, query));
  if (searching.value) {
    return [
      { key: 'custom', title: t('settings.plugins.custom'), rows: custom, showEmpty: false },
      { key: 'plugin', title: t('extensions.skills.fromPlugins'), rows: plugin, showEmpty: false },
      { key: 'builtin', title: t('extensions.skills.builtin'), rows: builtin, showEmpty: false },
    ].filter((section) => section.rows.length > 0);
  }
  return [
    { key: 'custom', title: t('settings.plugins.custom'), rows: custom, showEmpty: true },
    { key: 'plugin', title: t('extensions.skills.fromPlugins'), rows: plugin, showEmpty: false },
    { key: 'builtin', title: t('extensions.skills.builtin'), rows: builtin, showEmpty: false },
  ].filter((section) => section.showEmpty || section.rows.length > 0);
});

const hasVisibleRows = computed(() => sections.value.some((section) => section.rows.length > 0));

function rowKey(entry: AppSkillEntry): string {
  return [entry.source, entry.scope, entry.projectId ?? '', entry.plugin?.id ?? '', entry.path ?? entry.name].join(':');
}

function isDimmed(entry: AppSkillEntry): boolean {
  return !entry.enabled || props.pluginDisabled?.(entry) === true;
}

function statusText(entry: AppSkillEntry): string {
  if (props.pluginDisabled?.(entry) === true) return t('extensions.skills.pluginDisabled');
  return '';
}

function projectLabel(entry: AppSkillEntry): string {
  const fromStore = props.projectNameOf?.(entry.projectId);
  if (fromStore !== undefined && fromStore !== '') return fromStore;
  const dir = entry.projectDir ?? '';
  const segments = dir.split(/[/\\]/).filter(Boolean);
  return segments[segments.length - 1] ?? entry.projectId ?? '';
}

function menuItems(entry: AppSkillEntry): ExtensionRowMenuItem[] {
  const items: ExtensionRowMenuItem[] = [
    { key: 'details', label: t('extensions.viewDetails'), icon: 'eye' },
  ];
  if (entry.source === 'custom' && entry.path !== undefined) {
    if (openWithDefaultApp !== undefined) {
      items.push({ key: 'edit', label: t('extensions.edit'), icon: 'pencil' });
    }
    if (revealInFolder !== undefined) {
      items.push({ key: 'reveal', label: t('conversation.revealInFolder'), icon: 'folder' });
    }
    items.push({ key: 'copy-path', label: t('filePreview.copyPath'), icon: 'copy' });
  }
  if (entry.source === 'plugin' && entry.plugin !== undefined && props.canManagePlugin?.(entry) !== false) {
    items.push({ key: 'manage-plugin', label: t('extensions.skills.managePlugin'), icon: 'plugin' });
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
  <div class="skills-view">
    <ExtensionListState
      :loading="loading"
      :loaded="loaded"
      :error="error"
      @retry="emit('retry')"
    >
      <section v-for="section in sections" :key="section.key" class="skills-section" :data-skill-group="section.key">
        <ExtensionGroupHeader :title="section.title" :count="section.rows.length" />
        <p v-if="section.rows.length === 0" class="skills-section__empty">
          {{ t('extensions.skills.emptyCustom') }}
        </p>
        <div v-else class="skills-list">
          <ExtensionItemRow
            v-for="entry in section.rows"
            :key="rowKey(entry)"
            icon="skill"
            :title="entry.name"
            :description="entry.description"
            :status-text="statusText(entry)"
            status-tone="muted"
            :dimmed="isDimmed(entry)"
            @select="selectedSkill = entry"
          >
            <template #badge>
              <span v-if="entry.scope === 'project'" class="skills-tag">
                <span class="skills-tag__text">{{ projectLabel(entry) }}</span>
              </span>
              <span v-else-if="entry.source === 'plugin' && entry.plugin" class="skills-tag">
                <span class="skills-tag__text">{{ t('extensions.skills.fromPlugin', { name: entry.plugin.name }) }}</span>
              </span>
            </template>
            <template #actions>
              <Switch
                v-if="entry.toggleable"
                :model-value="entry.enabled"
                :disabled="entry.path !== undefined && busy?.[entry.path] === true"
                :aria-label="t('extensions.skills.enableSkill')"
                @update:model-value="emit('toggle', entry, $event)"
              />
              <ExtensionRowMenu
                :items="menuItems(entry)"
                @select="onMenuSelect(entry, $event)"
              />
            </template>
          </ExtensionItemRow>
        </div>
      </section>

      <ExtensionSearchEmpty
        v-if="searching && !hasVisibleRows"
        :query="search.trim()"
        :target="t('extensions.searchTargetSkills')"
        :hint="t('extensions.searchEmptyScopedHint')"
      />
    </ExtensionListState>

    <SkillDetailDialog
      :open="selectedSkill !== null"
      :skill="selectedSkill"
      :project-name="selectedSkill?.scope === 'project' ? projectLabel(selectedSkill) : undefined"
      :plugin-disabled="selectedSkill ? pluginDisabled?.(selectedSkill) : false"
      @close="selectedSkill = null"
    />
  </div>
</template>

<style scoped>
.skills-view {
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding-top: 8px;
}

.skills-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.skills-section__empty {
  margin: 0;
  padding: 12px 0;
  border-top: var(--p-hairline) solid var(--color-line);
  color: var(--color-text-faint);
  font-size: var(--text-base);
  line-height: 20px;
}

.skills-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

.skills-list > * + * {
  border-top: var(--p-hairline) solid var(--color-line);
}

.skills-tag {
  display: inline-flex;
  align-items: center;
  flex: none;
  max-width: 220px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
}

.skills-tag__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
