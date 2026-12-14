<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Link, Spinner, Textarea } from '@moonshot-ai/app-ui';
import type { AppMcpEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { useMcpEntryEditor } from '@moonshot-ai/app-client/composables';
import { useDeleteConfirm } from '../useDeleteConfirm';
import McpDeleteDialog from './McpDeleteDialog.vue';
import { describeMcpConflicts, describeMcpParseError } from './mcpErrorText';

const props = withDefaults(defineProps<{
  open: boolean;
  entry: AppMcpEntry | null;
  deleteBusy?: boolean;
}>(), {
  deleteBusy: false,
});

const emit = defineEmits<{
  close: [];
  saved: [mode: 'create' | 'update'];
  delete: [entry: AppMcpEntry];
  failed: [detail: string];
}>();

const PLACEHOLDER_EXAMPLE = [
  '{',
  '  "mcpServers": {',
  '    "my-server": {',
  '      "command": "npx",',
  '      "args": ["-y", "@example/mcp-server"]',
  '    }',
  '  }',
  '}',
].join('\n');

const { t } = useI18n();
const editor = useMcpEntryEditor({
  open: toRef(props, 'open'),
  entry: toRef(props, 'entry'),
  onSaved: (mode) => emit('saved', mode),
  onFailed: (detail) => emit('failed', detail),
});
const {
  text,
  originalName,
  loadingEntry,
  loadError,
  parseErrors,
  submitting,
  submitPhase,
  submitError,
  editStructureError,
  canSave,
  cancel,
  submit,
} = editor;

const canDelete = computed(() => props.entry !== null && props.entry.source === 'custom' && props.entry.editable);
const {
  target: deleteTarget,
  busy: deleting,
  open: openDelete,
  close: closeDelete,
} = useDeleteConfirm<AppMcpEntry>(() => props.deleteBusy);

const copiedError = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
});

const title = computed(() =>
  props.entry === null ? t('extensions.mcp.addTitle') : t('extensions.mcp.editTitle', { name: props.entry.name }),
);

const structureMessage = computed(() => {
  if (editStructureError.value === 'multiple') return t('extensions.mcp.singleServerOnly');
  if (editStructureError.value === 'renamed') return t('extensions.mcp.renamedNotSupported', { expected: originalName.value });
  return undefined;
});

const parseErrorMessage = computed(() => {
  const first = parseErrors.value[0];
  if (first === undefined) return structureMessage.value;
  return describeMcpParseError(first, t);
});

const submitErrorMessage = computed(() => {
  const failure = submitError.value;
  if (failure === null) return undefined;
  if (failure.conflicts !== undefined && failure.conflicts.length > 0) {
    return describeMcpConflicts(failure.conflicts, t);
  }
  return failure.summary;
});

const visibleError = computed(() => submitErrorMessage.value ?? loadError.value ?? parseErrorMessage.value);

function onDeleteClick(): void {
  if (props.entry !== null) openDelete(props.entry);
}

function onCancel(): void {
  cancel();
  emit('close');
}

async function onSubmit(): Promise<void> {
  await submit();
}

async function copyError(): Promise<void> {
  const detail = submitError.value?.detail ?? visibleError.value;
  if (detail === undefined) return;
  const ok = await copyTextToClipboard(detail);
  if (!ok) return;
  copiedError.value = true;
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedError.value = false;
  }, 1_500);
}
</script>

<template>
  <Dialog
    v-if="open"
    :open="true"
    :title="title"
    size="md"
    :panel-style="{ width: 'min(560px, 100%)' }"
    initial-focus="input"
    @close="onCancel"
  >
    <form id="mcp-entry-form" class="mcp-form" @submit.prevent="onSubmit">
      <div v-if="loadingEntry" class="mcp-form__loading">
        <Spinner size="sm" />
        <span>{{ t('common.loading') }}</span>
      </div>
      <Textarea
        v-else
        id="mcp-entry-json"
        v-model="text"
        class="mcp-form__textarea"
        :rows="10"
        :error="visibleError !== undefined"
        :disabled="submitting"
        :placeholder="PLACEHOLDER_EXAMPLE"
        :aria-label="t('extensions.mcp.jsonLabel')"
        spellcheck="false"
      />

      <p class="mcp-form__hint">{{ t('extensions.mcp.hint') }}</p>

      <div v-if="visibleError !== undefined" class="mcp-form__error" role="alert">
        <p class="mcp-form__error-text">{{ visibleError }}</p>
        <Link
          v-if="submitError !== null"
          variant="muted"
          underline
          @click="copyError"
        >
          {{ copiedError ? t('extensions.mcp.copied') : t('extensions.mcp.copyErrorDetails') }}
        </Link>
      </div>
    </form>

    <template #foot>
      <Button
        v-if="canDelete"
        variant="secondary"
        danger
        :disabled="submitting || loadingEntry"
        @click="onDeleteClick"
      >
        {{ t('extensions.delete') }}
      </Button>
      <span v-if="canDelete" class="mcp-form__foot-spacer" />
      <Button variant="secondary" @click="onCancel">
        {{ t('common.cancel') }}
      </Button>
      <Button
        variant="primary"
        type="submit"
        form="mcp-entry-form"
        :loading="submitting"
        :disabled="!canSave"
      >
        {{ submitting && submitPhase === 'testing' ? t('extensions.mcp.testing') : t('extensions.mcp.save') }}
      </Button>
    </template>
  </Dialog>
  <McpDeleteDialog
    :entry="deleteTarget"
    :busy="deleting"
    @confirm="emit('delete', $event)"
    @cancel="closeDelete"
  />
</template>

<style scoped>
.mcp-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mcp-form__textarea :deep(textarea) {
  min-height: 200px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
  tab-size: 2;
}

.mcp-form__foot-spacer {
  flex: 1;
}

.mcp-form__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 200px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}

.mcp-form__hint {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
}

.mcp-form__error-text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
