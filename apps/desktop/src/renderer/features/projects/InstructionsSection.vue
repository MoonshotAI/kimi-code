<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, PlainTextField } from '../../ui';
import { projectsStore } from '../../client/stores';
import ConflictChoice from './ConflictChoice.vue';
import DetailsSection from './DetailsSection.vue';
import ProjectEmpty from './empty/ProjectEmpty.vue';
import { reportFailure } from './reportFailure';
import SwapBody from './SwapBody.vue';
import { useSharedText } from './useSharedText';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{ projectId: string; instructions: string; folded?: boolean }>();
const emit = defineEmits<{ toggle: [] }>();

const { t } = useI18n();
const store = projectsStore();
const editing = ref(false);
const movedAt = ref<number>();
/** What the editor showed when it closed, so that its text fades out with it. */
const left = ref<string>();
const area = ref<InstanceType<typeof PlainTextField> | null>(null);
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
  save: (projectId, value) => projectActions().updateInstructions(projectId, value),
  saveUnchanged: true,
});

const view = computed(() => (editing.value ? 'editor' : props.instructions ? 'text' : 'empty'));

watch(
  () => props.projectId,
  () => {
    left.value = undefined;
    editing.value = dirty.value;
  },
  { immediate: true },
);

async function edit(): Promise<void> {
  left.value = undefined;
  movedAt.value = performance.now();
  editing.value = true;
  if (props.folded) emit('toggle');
  await nextTick();
  area.value?.focus();
}

async function close(): Promise<void> {
  left.value = text.value;
  discard();
  movedAt.value = performance.now();
  editing.value = false;
  await nextTick();
  (root.value?.$el as HTMLElement | undefined)?.querySelector<HTMLElement>('[data-edit], .project-empty-action')?.focus();
}

async function submit(): Promise<void> {
  const { projectId } = props;
  if (text.value.trim() === '') input('');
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
  <DetailsSection ref="root" :title="t('projectDetails.instructions.title')" :about="t('projectDetails.about.instructions')" :folded="folded" @toggle="emit('toggle')">
    <template v-if="instructions && !editing" #action>
      <IconButton
        class="dt-icon"
        size="sm"
        data-edit
        :label="t('projectDetails.instructions.edit')"
        :tooltip="t('projectDetails.instructions.edit')"
        @click="edit"
      >
        <Icon name="pencil" size="sm" />
      </IconButton>
    </template>
    <SwapBody :key="projectId" :view="view" :moved-at="movedAt" :cut="instructions !== ''">
      <template #empty><ProjectEmpty kind="instructions" @act="edit" /></template>
      <template #editor>
        <div class="ins-editor">
          <PlainTextField
            ref="area"
            :model-value="left ?? text"
            class="ins-area"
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
        </div>
      </template>
      <template #text>
        <div class="ins-text">
          <p v-for="(line, index) in instructions.split('\n')" :key="index">{{ line }}</p>
        </div>
      </template>
    </SwapBody>
  </DetailsSection>
</template>

<style scoped src="./details-common.css"></style>
<style scoped>
.ins-text { line-height: 20px; overflow-wrap: anywhere; }
.ins-text p { margin: 0; }
.ins-text p + p { margin-top: 6px; }
.ins-text p:empty { height: 6px; }
.ins-editor { display: flex; flex-direction: column; height: 100%; }
/* Space for the focus ring between the sticky header above and footer below. */
.ins-area { flex: 1 1 auto; margin-block: var(--space-1); }
/* Stays in sight while a long text scrolls behind it, and covers its focus ring and the padding of the pane below. */
.ins-foot {
  position: sticky;
  bottom: 0;
  z-index: var(--z-raised);
  display: flex;
  flex: none;
  justify-content: flex-end;
  gap: 8px;
  margin: 0 -4px;
  padding: 12px 4px 0;
  background: var(--ds-surface);
  box-shadow: 0 8px 0 var(--ds-surface);
}
</style>
