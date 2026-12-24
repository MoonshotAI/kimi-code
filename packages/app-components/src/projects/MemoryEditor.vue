<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useConfirmDialog } from '@moonshot-ai/app-client/composables';
import { projectsStore } from '@moonshot-ai/app-client/stores';
import { Button, Dialog, Field, Input, Spinner, Textarea } from '@moonshot-ai/app-ui';
import { reportFailure } from './reportFailure';

const props = defineProps<{ projectId: string; file?: string; taken?: readonly string[] }>();
const emit = defineEmits<{ saved: [file: string]; close: [] }>();

const { t } = useI18n();
const { confirm } = useConfirmDialog();
const store = projectsStore();

const name = ref('');
const content = ref('');
const stored = ref('');
const state = ref<'loading' | 'ready' | 'failed'>('loading');
const saving = ref(false);

watch(
  () => [props.projectId, props.file] as const,
  async ([projectId, file], _previous, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    name.value = '';
    content.value = stored.value = '';
    if (file === undefined) {
      state.value = 'ready';
      return;
    }
    state.value = 'loading';
    try {
      const note = await store.readMemory(projectId, file);
      if (stale) return;
      content.value = stored.value = note.content;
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
  return props.taken?.some((taken) => taken.toLowerCase() === fileName.value.toLowerCase())
    ? t('projectDetails.memory.nameTaken')
    : undefined;
});
const changed = computed(() => content.value !== stored.value || name.value !== '');
const ready = computed(
  () => state.value === 'ready' && changed.value && (props.file !== undefined || (fileName.value !== '' && !nameError.value)),
);
const removable = computed(() => props.file !== undefined && props.file !== 'MEMORY.md');

async function save(): Promise<void> {
  if (!ready.value || saving.value) return;
  const file = props.file ?? fileName.value;
  saving.value = true;
  try {
    await store.writeMemory(props.projectId, file, content.value);
    emit('saved', file);
    emit('close');
  } catch (error) {
    reportFailure(t, error);
  } finally {
    saving.value = false;
  }
}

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
    await store.deleteMemory(props.projectId, file);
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
    :initial-focus="file === undefined ? '.note-name' : undefined"
    :close-on-overlay="!changed"
    @close="emit('close')"
  >
    <div v-if="state === 'loading'" class="note-state"><Spinner /></div>
    <p v-else-if="state === 'failed'" class="note-state" role="alert">{{ t('projectDetails.memory.loadFailed') }}</p>
    <div v-else class="note-form">
      <Field v-if="file === undefined" :label="t('projectDetails.memory.name')" :error="nameError">
        <Input
          v-model="name"
          class="note-name"
          :aria-label="t('projectDetails.memory.name')"
          :placeholder="t('projectDetails.memory.namePlaceholder')"
        />
      </Field>
      <Textarea
        v-model="content"
        class="note-text"
        :rows="14"
        :resize="false"
        :aria-label="t('projectDetails.memory.text')"
        :placeholder="t('projectDetails.memory.textPlaceholder')"
      />
    </div>
    <template #foot>
      <button v-if="removable" type="button" class="note-delete" @click="remove">
        {{ t('projectDetails.memory.delete') }}
      </button>
      <Button variant="secondary" @click="emit('close')">{{ t('projectDetails.memory.cancel') }}</Button>
      <Button :disabled="!ready" :loading="saving" @click="save">{{ t('projectDetails.memory.save') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.note-form { display: flex; flex-direction: column; gap: 16px; }
.ui-textarea.note-text { display: block; padding: 8px 12px; line-height: 21px; }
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
