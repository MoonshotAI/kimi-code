<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Textarea } from '../../ui';
import { projectsStore } from '../../client/stores';
import ConflictChoice from './ConflictChoice.vue';
import DetailsSection from './DetailsSection.vue';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import { reportFailure } from './reportFailure';
import { useSharedText } from './useSharedText';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{ projectId: string; instructions: string; folded?: boolean }>();
const emit = defineEmits<{ toggle: [] }>();

const { t } = useI18n();
const store = projectsStore();
const editing = ref(false);
const area = ref<InstanceType<typeof Textarea> | null>(null);
const root = ref<InstanceType<typeof DetailsSection> | null>(null);

const { text, dirty, theirs, undecided, saving, failure, input, discard, keepMine, save } = useSharedText({
  target: () => props.projectId,
  key: (projectId) => `${projectId}:instructions`,
  current: () => props.instructions,
  refresh: async (projectId) => {
    const latest = await projectActions().loadProject(projectId, { background: true });
    if (latest === null) throw new Error(store.loadErrorById[projectId] ?? '');
    return latest.instructions;
  },
  save: (projectId, value) => projectActions().updateInstructions(projectId, value.trim()),
});

watch(
  () => props.projectId,
  () => {
    editing.value = dirty.value;
  },
  { immediate: true },
);

async function edit(): Promise<void> {
  editing.value = true;
  if (props.folded) emit('toggle');
  await nextTick();
  area.value?.el?.focus();
}

async function close(): Promise<void> {
  discard();
  editing.value = false;
  await nextTick();
  (root.value?.$el as HTMLElement | undefined)?.querySelector<HTMLElement>('[data-edit], .project-empty-action')?.focus();
}

async function submit(): Promise<void> {
  const { projectId } = props;
  if ((await save()) && projectId === props.projectId) await close();
  else if (failure.value !== null) reportFailure(t, failure.value);
}

function onEscape(event: KeyboardEvent): void {
  if (event.isComposing || dirty.value) return;
  event.stopPropagation();
  void close();
}
</script>

<template>
  <DetailsSection ref="root" :title="t('projectDetails.instructions.title')" :folded="folded" @toggle="emit('toggle')">
    <template v-if="instructions && !editing" #action>
      <IconButton
        class="dt-icon"
        size="sm"
        data-edit
        :label="t('projectDetails.instructions.edit')"
        :title="t('projectDetails.instructions.edit')"
        @click="edit"
      >
        <Icon name="pencil" size="sm" />
      </IconButton>
    </template>
    <template v-if="editing">
      <Textarea
        ref="area"
        :model-value="text"
        class="ins-area"
        size="sm"
        :rows="8"
        :resize="false"
        :aria-label="t('projectDetails.instructions.title')"
        :placeholder="t('projectDetails.instructions.placeholder')"
        @update:model-value="input"
        @keydown.esc="onEscape"
      />
      <ConflictChoice v-if="undecided" :theirs="theirs" @theirs="discard" @mine="keepMine" />
      <div class="ins-foot">
        <Button size="xs" variant="secondary" @click="close">{{ t('projectDetails.instructions.cancel') }}</Button>
        <Button size="xs" :loading="saving" :disabled="undecided" @click="submit">{{ t('projectDetails.instructions.save') }}</Button>
      </div>
    </template>
    <div v-else-if="instructions" class="ins-text">
      <p v-for="(line, index) in instructions.split('\n')" :key="index">{{ line }}</p>
    </div>
    <ProjectEmpty v-else kind="instructions" @act="edit" />
  </DetailsSection>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.ins-text { line-height: 20px; overflow-wrap: anywhere; }
.ins-text p { margin: 0; }
.ins-text p + p { margin-top: 6px; }
.ins-text p:empty { height: 6px; }
.ui-textarea.ins-area { display: block; padding: 7px 10px; line-height: 20px; }
.ins-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
</style>
