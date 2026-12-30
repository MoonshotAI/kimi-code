<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useBackStep, useConfirmDialog } from '../../client/composables';
import { projectsStore } from '../../client/stores';
import { Button, Dialog, FormField, Input, Spinner, Textarea } from '../../ui';
import ConflictChoice from './ConflictChoice.vue';
import { addToMemoryIndex, isMemoryIndexName, MEMORY_INDEX, readNoteText } from './memoryIndex';
import { reportFailure } from './reportFailure';
import { useDiscardQuestion } from './useDiscardQuestion';
import { useSharedText } from './useSharedText';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{ projectId: string; file?: string; taken?: readonly string[] }>();
const emit = defineEmits<{ saved: [file: string]; open: [file: string]; close: [] }>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const store = projectsStore();

const name = ref('');
const newText = ref('');
const stored = ref('');
const state = ref<'loading' | 'ready' | 'failed'>('loading');
const creating = ref(false);
const nameTaken = ref('');

const note = useSharedText({
  target: () => ({ projectId: props.projectId, file: props.file ?? '' }),
  key: ({ projectId, file }) => `${projectId}:note:${file}`,
  current: () => stored.value,
  refresh: ({ projectId, file }) => readNoteText(projectId, file, props.taken ?? []),
  save: ({ projectId, file }, text) => projectActions().writeMemory(projectId, file, text),
});
const { undecided, theirs } = note;
const content = computed(() => (props.file === undefined ? newText.value : note.text.value));
const saving = computed(() => creating.value || note.saving.value);

function input(text: string): void {
  if (props.file === undefined) newText.value = text;
  else note.input(text);
}

watch(
  [() => props.projectId, () => props.file] as const,
  async ([projectId, file], _previous, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    name.value = '';
    newText.value = stored.value = '';
    if (file === undefined) {
      state.value = 'ready';
      return;
    }
    state.value = 'loading';
    try {
      const text = await readNoteText(projectId, file, props.taken ?? []);
      if (stale) return;
      stored.value = text;
      state.value = 'ready';
    } catch {
      if (!stale) state.value = 'failed';
    }
  },
  { immediate: true },
);

const fileName = computed(() => {
  const trimmed = name.value.trim();
  return trimmed === '' || /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
});
const nameError = computed(() => {
  if (props.file !== undefined || fileName.value === '') return undefined;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(fileName.value)) return t('projectDetails.memory.invalidName');
  const wanted = fileName.value.toLowerCase();
  if (isMemoryIndexName(wanted)) return undefined;
  return nameTaken.value === wanted || props.taken?.some((taken) => taken.toLowerCase() === wanted)
    ? t('projectDetails.memory.nameTaken')
    : undefined;
});
const changed = computed(() => (props.file === undefined ? newText.value !== '' || name.value !== '' : note.dirty.value));
const ready = computed(
  () =>
    state.value === 'ready' &&
    changed.value &&
    (props.file === undefined ? fileName.value !== '' && !nameError.value : !undecided.value),
);
const removable = computed(() => props.file !== undefined && props.file !== MEMORY_INDEX);

async function create(): Promise<boolean> {
  const { projectId } = props;
  const file = fileName.value;
  creating.value = true;
  try {
    const latest = await projectActions().loadProject(projectId, { background: true });
    if (latest === null) throw new Error(store.loadErrorById[projectId] ?? '');
    if (latest.memory.some((entry) => entry.file.toLowerCase() === file.toLowerCase())) {
      nameTaken.value = file.toLowerCase();
      return false;
    }
    await projectActions().writeMemory(projectId, file, newText.value);
    return true;
  } catch (error) {
    reportFailure(t, error);
    return false;
  } finally {
    creating.value = false;
  }
}

async function openIndex(): Promise<void> {
  creating.value = true;
  try {
    const outcome = await addToMemoryIndex(props.projectId, newText.value, props.taken ?? []);
    if (outcome === 'unsaved') {
      emit('open', MEMORY_INDEX);
      return;
    }
    emit('saved', MEMORY_INDEX);
    emit('close');
  } catch (error) {
    reportFailure(t, error);
  } finally {
    creating.value = false;
  }
}

async function save(): Promise<void> {
  if (!ready.value || saving.value) return;
  if (props.file === undefined && isMemoryIndexName(fileName.value)) {
    await openIndex();
    return;
  }
  const file = props.file ?? fileName.value;
  const done = props.file === undefined ? await create() : await note.save();
  if (!done) {
    if (props.file !== undefined && note.failure.value !== null) reportFailure(t, note.failure.value);
    return;
  }
  emit('saved', file);
  emit('close');
}

function cancel(): void {
  if (props.file !== undefined) note.discard();
  emit('close');
}

const leave = useDiscardQuestion(() => changed.value, cancel);
useBackStep(() => true, leave);

async function remove(): Promise<void> {
  const { file } = props;
  if (file === undefined) return;
  const ok = await confirm({
    title: t('projectDetails.memory.deleteTitle', { name: file }),
    message: t('projectDetails.memory.deleteConfirm'),
    confirmLabel: t('projectDetails.memory.delete'),
    cancelLabel: t('projectDetails.memory.cancel'),
    variant: 'danger',
  });
  if (!ok) return;
  try {
    await projectActions().deleteMemory(props.projectId, file);
    note.discard();
    emit('close');
  } catch (error) {
    reportFailure(t, error);
  }
}
</script>

<template>
  <Dialog
    open
    size="lg"
    :title="file ?? t('projectDetails.memory.newTitle')"
    :initial-focus="file === undefined ? '.note-name input' : undefined"
    @close="leave"
  >
    <div v-if="state === 'loading'" class="note-state"><Spinner /></div>
    <p v-else-if="state === 'failed'" class="note-state" role="alert">{{ t('projectDetails.memory.loadFailed') }}</p>
    <div v-else class="note-form">
      <FormField v-if="file === undefined" :label="t('projectDetails.memory.name')" :error="nameError">
        <Input
          v-model="name"
          class="note-name"
          :aria-label="t('projectDetails.memory.name')"
          :placeholder="t('projectDetails.memory.namePlaceholder')"
        />
      </FormField>
      <Textarea
        :model-value="content"
        class="note-text"
        :rows="14"
        :resize="false"
        :aria-label="t('projectDetails.memory.text')"
        :placeholder="t('projectDetails.memory.textPlaceholder')"
        @update:model-value="input"
      />
      <ConflictChoice v-if="file !== undefined && undecided" class="note-conflict" :theirs="theirs" @theirs="note.discard" @mine="note.keepMine" />
    </div>
    <template #foot>
      <button v-if="removable" type="button" class="note-delete" @click="remove">
        {{ t('projectDetails.memory.delete') }}
      </button>
      <Button variant="secondary" @click="cancel">{{ t('projectDetails.memory.cancel') }}</Button>
      <Button :disabled="!ready" :loading="saving" @click="save">{{ t('projectDetails.memory.save') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.note-form { display: flex; flex-direction: column; gap: 16px; }
.ui-textarea.note-text { display: block; padding: 8px 12px; line-height: 21px; }
.note-conflict { margin-top: 0; }
.note-state { display: flex; align-items: center; justify-content: center; min-height: 160px; margin: 0; color: var(--color-text-muted); }
.note-delete {
  margin-right: auto;
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-base);
  cursor: pointer;
}
.note-delete:hover { color: var(--color-text); }
.note-delete:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: 2px; }
</style>
