<script setup lang="ts">
import { computed, inject, ref, toRef } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppSkillEntry, AppSkillFileContent, AppSkillFileEntry } from '../../../core/api';
import { useSkillDetails, useWorkspaceViews } from '../../../client/composables';
import { RevealInFolderKey } from '../../../client/contracts';
import { workspacesStore } from '../../../client/stores';
import { showFileContextMenu } from '../../chat/fileContextMenu';
import { shortenHomePath } from '../../worktree/sessionDirectoryDisplay';
import EnableSwitch from '../EnableSwitch.vue';
import ItemIcon from '../ItemIcon.vue';
import RowMenu from '../RowMenu.vue';
import StatusBadge from '../StatusBadge.vue';
import ScopeHint from '../ScopeHint.vue';
import SkillFilePreview from './SkillFilePreview.vue';
import SkillFileTree from './SkillFileTree.vue';
import '../pluginsRow.css';

const props = withDefaults(defineProps<{
  skill: AppSkillEntry;
  projectName?: string;
  shadowedProjectName?: string;
  busy?: boolean;
  canManagePlugin?: boolean;
  listFiles: (entry: AppSkillEntry) => Promise<AppSkillFileEntry[]>;
  readFile: (entry: AppSkillEntry, file: string) => Promise<AppSkillFileContent>;
}>(), {
  projectName: undefined,
  shadowedProjectName: undefined,
  busy: false,
  canManagePlugin: true,
});

const emit = defineEmits<{
  toggle: [enabled: boolean];
  delete: [];
  managePlugin: [];
}>();

function onMenuSelect(key: string): void {
  if (key === 'delete') emit('delete');
  else if (key === 'manage-plugin') emit('managePlugin');
}

const { t } = useI18n();
const isGlobalCustomOverride = computed(() => props.skill.overriddenBy?.source === 'custom' && props.skill.overriddenBy.scope === 'global');
const overriddenTooltip = computed(() => {
  const override = props.skill.overriddenBy;
  if (override === undefined) return undefined;
  if (override.source === 'plugin') return t('plugins.skills.overriddenByPlugin');
  if (override.source === 'builtin') return t('plugins.skills.overriddenByBuiltin');
  if (override.scope === 'project') return t('plugins.skills.overriddenByProject');
  return t('plugins.skills.overriddenByGlobal');
});
const revealInFolder = inject(RevealInFolderKey, undefined);
const { workspacesView } = useWorkspaceViews();
const treeComp = ref<{ rootEl: HTMLElement | null } | null>(null);
const previewComp = ref<{ bodyEl: HTMLElement | null } | null>(null);

const {
  sourceTag,
  scopeText,
  displayPath,
  canReveal,
  revealFile,
  menuItems,
  filesLoading,
  expanded,
  selectedFile,
  content,
  contentLoading,
  contentError,
  treeRows,
  selectedFileName,
  markdownSelected,
  loadContent,
  toggleFolder,
  selectFile,
  onMarkdownLinkActivate,
  onMarkdownContextMenu,
  copyContent,
  downloadFile,
} = useSkillDetails({
  skill: toRef(props, 'skill'),
  projectName: toRef(props, 'projectName'),
  canManagePlugin: () => props.canManagePlugin,
  listFiles: props.listFiles,
  readFile: props.readFile,
  revealInFolder,
  isRemoteProject: (projectId) =>
    workspacesView.value.some((workspace) => workspace.id === projectId && workspace.hostId !== undefined),
  formatPath: (path) => shortenHomePath(path, workspacesStore().fsHome),
  openFileContextMenu: (event, target) => showFileContextMenu(event, { ...target, allowAddToChat: false }),
  getTreeEl: () => treeComp.value?.rootEl ?? null,
  getPreviewBodyEl: () => previewComp.value?.bodyEl ?? null,
});
</script>

<template>
  <section class="skill-details">
    <div class="skill-details__hero">
      <ItemIcon icon="skill" size="lg" />
      <div class="skill-details__identity">
        <div class="skill-details__name-line">
          <h4 class="skill-details__name">{{ skill.name }}</h4>
          <span class="ext-tag">{{ sourceTag }}</span>
          <ScopeHint
            v-if="skill.shadowedByProject"
            :text="t('plugins.skills.shadowedByProject', { name: props.shadowedProjectName ?? skill.shadowedByProject.projectId })"
            :tooltip="t('plugins.skills.shadowedByProjectTooltip', { name: props.shadowedProjectName ?? skill.shadowedByProject.projectId })"
          />
          <ScopeHint
            v-else-if="skill.coversGlobal"
            :text="t('plugins.skills.coversGlobal')"
            :tooltip="t('plugins.skills.coversGlobalTooltip')"
          />
          <StatusBadge v-else-if="skill.overriddenBy && !isGlobalCustomOverride" tone="muted" :text="t('plugins.skills.overridden')" :tooltip="overriddenTooltip" />
        </div>
        <p v-if="skill.description" class="skill-details__description">{{ skill.description }}</p>
        <p v-if="skill.source === 'plugin'" class="skill-details__note">
          {{ t('plugins.skills.providedByPlugin', { name: skill.plugin?.name ?? '' }) }}
        </p>
      </div>
      <div v-if="skill.toggleable || menuItems.length > 0" class="skill-details__actions" @click.stop>
        <RowMenu :items="menuItems" @select="onMenuSelect" />
        <EnableSwitch
          v-if="skill.toggleable && !skill.overriddenBy"
          :model-value="skill.enabled"
          :disabled="busy"
          :label="t('plugins.skills.enableSkill')"
          :tooltip="t(skill.enabled ? 'plugins.clickToDisable' : 'plugins.clickToEnable')"
          @update:model-value="emit('toggle', $event)"
        />
        <EnableSwitch
          v-else-if="skill.toggleable && skill.overriddenBy"
          :model-value="false"
          disabled
          :label="t('plugins.skills.enableSkill')"
        />
      </div>
    </div>

    <dl class="skill-details__meta" :class="{ 'skill-details__meta--single': !displayPath }">
      <div class="skill-details__meta-item">
        <dt>{{ t('plugins.skills.scope') }}</dt>
        <dd>{{ scopeText }}</dd>
      </div>
      <div v-if="displayPath" class="skill-details__meta-item">
        <dt>{{ t('plugins.skills.filePath') }}</dt>
        <dd class="skill-details__path">{{ displayPath }}</dd>
      </div>
    </dl>

    <div class="skill-files">
      <SkillFileTree
        ref="treeComp"
        :rows="treeRows"
        :loading="filesLoading"
        :expanded="expanded"
        :selected-file="selectedFile"
        :can-reveal="canReveal"
        @toggle-folder="toggleFolder"
        @select-file="selectFile"
        @reveal="revealFile"
      />
      <SkillFilePreview
        ref="previewComp"
        :selected-file="selectedFile"
        :file-name="selectedFileName"
        :content="content"
        :loading="contentLoading"
        :error="contentError"
        :markdown="markdownSelected"
        :can-reveal="canReveal"
        @copy="copyContent"
        @reveal="revealFile"
        @download="downloadFile"
        @retry="loadContent"
        @link-activate="onMarkdownLinkActivate"
        @link-context-menu="onMarkdownContextMenu"
      />
    </div>
  </section>
</template>

<style scoped>
.skill-details {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  -webkit-user-select: text;
  user-select: text;
}

.skill-details__hero {
  display: flex;
  align-items: flex-start;
  gap: var(--space-4);
}

.skill-details__identity {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.skill-details__name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.skill-details__name {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
}

.skill-details__description {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  overflow-wrap: anywhere;
}

.skill-details__note {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.skill-details__actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: var(--space-2);
}

.skill-details__meta {
  display: grid;
  grid-template-columns: minmax(0, 200px) minmax(0, 1fr);
  gap: 16px;
  margin: 24px 0 20px;
}

.skill-details__meta--single {
  grid-template-columns: minmax(0, 1fr);
}

.skill-details__meta-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.skill-details__meta-item dt {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.skill-details__meta-item dd {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  overflow-wrap: anywhere;
}

.skill-details__path {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 20px;
}

.skill-files {
  display: flex;
  height: 588px;
  max-height: calc(100dvh - 240px);
  min-height: 360px;
  overflow: hidden;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
}
</style>
