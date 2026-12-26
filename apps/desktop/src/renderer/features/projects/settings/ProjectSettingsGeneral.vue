<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Input, Select, Switch, Textarea, isImeKeyEvent } from '../../../ui';
import type { AppProjectColor } from '../../../core/api';
import { modelsStore, projectsStore } from '../../../client/stores';
import IconColorButton from '../IconColorButton.vue';
import RoleModels from '../RoleModels.vue';
import { firstOf, projectModelChoice, type ProjectModelList, type RoleModelChoice } from '../roleModels';
import DraftFoot from './DraftFoot.vue';
import FolderRow from './FolderRow.vue';
import ProjectFolderMenu from '../ProjectFolderMenu.vue';
import { useLocalProjectFolders } from '../useProjectFolders';
import ProjectIcon from './ProjectIcon.vue';
import SettingsRow from './SettingsRow.vue';
import SettingsSection from './SettingsSection.vue';
import { useProjectSettings } from './context';
import { useDraftText } from './drafts';
import { useAutosave } from './useAutosave';
import { projectActions } from '../../../client/composables/projectActions';

const emit = defineEmits<{ archived: []; delete: [] }>();

const { t } = useI18n();
const store = projectsStore();
const settings = useProjectSettings();
const { projectId, patch, pickFolder } = settings;
const knownFolders = useLocalProjectFolders();
const folderMenu = ref<InstanceType<typeof ProjectFolderMenu> | null>(null);
const project = computed(() => ({ ...settings.project.value!, ...settings.overlay.value }));

const models = modelsStore();
function choiceOf(list: ProjectModelList): RoleModelChoice {
  const saving = settings.overlay.value[list];
  return saving === undefined ? projectModelChoice(settings.project.value, list) : { entries: saving };
}
const coordinatorModels = computed(() => choiceOf('coordinatorModels'));
const threadModels = computed(() => choiceOf('defaultThreadModels'));
const ofCoordinator = computed(() => firstOf([coordinatorModels.value], models.defaultModel));

const GOAL_DELAY_MS = 600;
const busy = ref<'folder' | 'add' | 'archive' | null>(null);

const name = useAutosave({
  source: () => settings.project.value?.name,
  accept: (text) => text.trim() !== '',
  save: (text) => projectActions().updateProject(projectId, { name: text.trim() }),
});
const goal = useAutosave({
  source: () => settings.project.value?.description,
  save: (text) => projectActions().updateProject(projectId, { description: text }),
  delay: GOAL_DELAY_MS,
});
const instructions = useDraftText({
  target: () => projectId,
  key: (id) => `${id}:instructions`,
  current: () => settings.project.value?.instructions ?? '',
  refresh: async (id) => {
    const latest = await projectActions().loadProject(id, { background: true });
    if (latest === null) throw new Error(store.loadErrorById[id] ?? '');
    return latest.instructions;
  },
  save: (id, text) => projectActions().updateInstructions(id, text),
});

const limitOptions = computed(() => [
  { value: '', label: t('projectSettings.threads.noLimit') },
  ...Array.from({ length: 20 }, (_, index) => ({ value: String(index + 1), label: String(index + 1) })),
]);
const others = computed(() => settings.project.value?.authorizedPaths ?? []);

function onEnter(event: KeyboardEvent): void {
  if (isImeKeyEvent(event)) return;
  event.preventDefault();
  (event.target as HTMLElement).blur();
}

function setIcon(icon: string): void {
  void patch({ icon, ...(project.value.color ? {} : { color: 'grey' as AppProjectColor }) });
}

async function run(kind: 'folder' | 'add' | 'archive', work: () => Promise<unknown>): Promise<void> {
  if (busy.value !== null) return;
  busy.value = kind;
  settings.error.value = null;
  try {
    await work();
  } catch (error) {
    settings.error.value = error;
  } finally {
    busy.value = null;
  }
}

/** Without a path, asks with the system's folder dialog. */
function changeFolder(chosen?: string): Promise<void> {
  return run('folder', async () => {
    const path = chosen ?? (await pickFolder?.());
    if (path && path !== settings.project.value?.workspacePath) await patch({ workspacePath: path });
  });
}

function addFolder(): Promise<void> {
  return run('add', async () => {
    const path = await pickFolder?.();
    if (path && !others.value.includes(path)) await projectActions().grantFileAccess(projectId, path);
  });
}

function removeFolder(path: string): Promise<void> {
  return run('add', () => projectActions().revokeFileAccess(projectId, path));
}

function setArchived(archived: boolean): Promise<void> {
  return run('archive', async () => {
    await projectActions().archiveProject(projectId, archived);
    if (archived) emit('archived');
  });
}
</script>

<template>
  <SettingsSection :title="t('projectSettings.general.project')">
    <div class="ps-group">
      <SettingsRow :label="t('projectSettings.general.nameAndIcon')">
        <IconColorButton
          class="icon"
          :icon="project.icon ?? ''"
          :color="project.color ?? 'grey'"
          @update:icon="setIcon"
          @update:color="patch({ color: $event })"
        ><ProjectIcon :icon="project.icon" :color="project.color" :size="18" /></IconColorButton>
        <span class="name">
          <Input
            size="sm"
            data-field="name"
            :model-value="name.text.value"
            :error="name.failed.value"
            :aria-label="t('projectSettings.general.name')"
            @update:model-value="name.input"
            @focus="name.focus"
            @blur="name.blur"
            @keydown.enter="onEnter"
          />
        </span>
      </SettingsRow>
      <SettingsRow :label="t('projectSettings.general.description')" :hint="t('projectSettings.general.descriptionHint')" top>
        <Textarea
          class="goal"
          size="sm"
          data-field="goal"
          :rows="2"
          :resize="false"
          :model-value="goal.text.value"
          :error="goal.failed.value"
          :aria-label="t('projectSettings.general.description')"
          :placeholder="t('projectSettings.general.descriptionPlaceholder')"
          @update:model-value="goal.input"
          @focus="goal.focus"
          @blur="goal.blur"
          @compositionstart="goal.compositionstart"
          @compositionend="goal.compositionend"
          @keydown.enter="onEnter"
        />
      </SettingsRow>
    </div>
  </SettingsSection>

  <SettingsSection :title="t('projectSettings.general.instructions')" :hint="t('projectSettings.general.instructionsHint')">
    <Textarea
      class="instructions"
      data-field="instructions"
      :resize="false"
      :model-value="instructions.text.value"
      :aria-label="t('projectSettings.general.instructions')"
      :placeholder="t('projectSettings.general.instructionsPlaceholder')"
      @update:model-value="instructions.input"
    />
    <DraftFoot
      :dirty="instructions.dirty.value"
      :conflict="instructions.conflict.value"
      :saving="instructions.saving.value"
      :saved="instructions.saved.value"
      :failure="instructions.failure.value"
      @save="instructions.save"
    />
  </SettingsSection>

  <RoleModels
    data-models="coordinator"
    :title="t('projectSettings.models.coordinator')"
    :hint="coordinatorModels.entries.length > 0 ? t('projectSettings.models.coordinatorHint') : undefined"
    :when-empty="t('projectSettings.models.appDefault')"
    :entries="coordinatorModels.entries"
    :level="coordinatorModels.level"
    :models="models.models"
    :inherited-model="models.defaultModel ?? undefined"
    @change="patch({ coordinatorModels: $event })"
  />
  <RoleModels
    data-models="threads"
    :title="t('projectSettings.models.threads')"
    :hint="t('projectSettings.models.threadsHint')"
    :when-empty="t('projectSettings.models.sameAsCoordinator')"
    :entries="threadModels.entries"
    :level="threadModels.level"
    :models="models.models"
    :inherited-model="ofCoordinator.model"
    :inherited-thinking="ofCoordinator.thinking"
    @change="patch({ defaultThreadModels: $event })"
  />

  <SettingsSection :title="t('projectSettings.threads.title')">
    <div class="ps-group">
      <SettingsRow :label="t('projectSettings.threads.atOnce')" :hint="t('projectSettings.threads.atOnceHint')">
        <span class="limit">
          <Select
            size="sm"
            :model-value="project.maxConcurrentThreads ?? ''"
            :options="limitOptions"
            :aria-label="t('projectSettings.threads.atOnce')"
            @update:model-value="patch({ maxConcurrentThreads: $event === '' ? null : Number($event) })"
          />
        </span>
      </SettingsRow>
      <SettingsRow :label="t('projectSettings.threads.continueAfterLimit')">
        <Switch
          :model-value="project.continueAfterLimitReset === true"
          :label="t('projectSettings.threads.continueAfterLimit')"
          @update:model-value="patch({ continueAfterLimitReset: $event })"
        />
      </SettingsRow>
    </div>
  </SettingsSection>

  <SettingsSection :title="t('projectSettings.folders.project')">
    <div class="ps-group">
      <FolderRow :path="project.workspacePath" :empty="t('projectSettings.folders.notSet')">
        <Button
          class="ps-row-button"
          variant="secondary"
          :disabled="(!pickFolder && knownFolders.length === 0) || busy !== null"
          aria-haspopup="dialog"
          :aria-expanded="folderMenu?.open === true"
          @click="folderMenu?.toggle($event)"
        >
          {{ t('projectSettings.folders.change') }}
        </Button>
        <ProjectFolderMenu
          ref="folderMenu"
          :current="project.workspacePath"
          :label="t('projectSettings.folders.change')"
          :can-add="pickFolder !== undefined"
          @choose="changeFolder"
          @add="changeFolder()"
        />
      </FolderRow>
    </div>
  </SettingsSection>

  <SettingsSection :title="t('projectSettings.folders.others')">
    <template #side>
      <Button class="ps-small-button" variant="secondary" :disabled="!pickFolder || busy !== null" @click="addFolder">
        {{ t('projectSettings.folders.add') }}
      </Button>
    </template>
    <div class="ps-group">
      <FolderRow v-for="path in others" :key="path" :path="path">
        <Button
          class="ps-row-button"
          variant="secondary"
          :disabled="busy !== null"
          :aria-label="t('projectSettings.folders.removeNamed', { path })"
          @click="removeFolder(path)"
        >
          {{ t('projectSettings.folders.remove') }}
        </Button>
      </FolderRow>
      <div v-if="others.length === 0" class="ps-none">{{ t('projectSettings.folders.none') }}</div>
    </div>
  </SettingsSection>

  <SettingsSection :title="t('projectSettings.danger.title')">
    <div class="ps-group">
      <SettingsRow
        :label="t(project.archivedAt ? 'projectSettings.danger.unarchive' : 'projectSettings.danger.archive')"
        :hint="t(project.archivedAt ? 'projectSettings.danger.unarchiveHint' : 'projectSettings.danger.archiveHint')"
      >
        <Button
          class="ps-row-button"
          variant="secondary"
          data-action="archive"
          :disabled="busy !== null"
          @click="setArchived(!project.archivedAt)"
        >
          {{ t(project.archivedAt ? 'projectSettings.danger.unarchiveButton' : 'projectSettings.danger.archiveButton') }}
        </Button>
      </SettingsRow>
      <SettingsRow :label="t('projectSettings.danger.delete')" :hint="t('projectSettings.danger.deleteHint')">
        <Button class="ps-row-button" variant="secondary" danger data-action="delete" @click="emit('delete')">
          {{ t('projectSettings.danger.deleteButton') }}
        </Button>
      </SettingsRow>
    </div>
  </SettingsSection>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.icon :deep(.icb-button) { width: 32px; height: 32px; }
.icon :deep(.icb-button) { --role-icon-size: 18px; }
.name { width: 280px; }
.name :deep(.ui-input) { padding-inline: 10px; border-radius: var(--radius-md); }
.goal { width: 320px; height: 54px; min-height: 0; padding: 6px 10px; line-height: 20px; }
.instructions { display: block; height: 218px; line-height: 21px; }
.limit { width: 168px; }
@media (max-width: 640px) {
  .goal { width: calc(100vw - 2 * var(--space-3) - 2 * var(--space-4)); }
  .name { width: calc(100vw - 2 * var(--space-3) - 2 * var(--space-4) - 32px - var(--space-2)); }
}
</style>
