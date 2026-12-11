<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Spinner, Textarea } from '@moonshot-ai/app-ui';
import type { AppMcpEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { useMcpEntryEditor } from '@moonshot-ai/app-client/composables';
import { describeMcpConflicts, describeMcpParseError } from './mcpErrorText';

const props = defineProps<{
  open: boolean;
  entry: AppMcpEntry | null;
}>();

const emit = defineEmits<{
  close: [];
  saved: [mode: 'create' | 'update'];
  failed: [detail: string];
}>();

const PLACEHOLDER_EXAMPLE = JSON.stringify(
  { mcpServers: { 'my-server': { command: 'npx', args: ['-y', '@example/mcp-server'] } } },
  null,
  2,
);

const { t } = useI18n();
const editor = useMcpEntryEditor({
  open: toRef(props, 'open'),
  entry: toRef(props, 'entry'),
  onSaved: (mode) => emit('saved', mode),
  onFailed: (detail) => emit('failed', detail),
});
const {
  text,
  configPath,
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
    initial-focus="input"
    @close="onCancel"
  >
    <form id="mcp-entry-form" class="mcp-form" @submit.prevent="onSubmit">
      <div v-if="entry !== null && configPath" class="mcp-form__source">
        <span class="mcp-form__source-label">{{ t('extensions.mcp.sourceFile') }}</span>
        <code class="mcp-form__source-path">{{ configPath }}</code>
      </div>

      <label class="mcp-form__label" for="mcp-entry-json">{{ t('extensions.mcp.jsonLabel') }}</label>

      <div v-if="loadingEntry" class="mcp-form__loading">
        <Spinner size="sm" />
        <span>{{ t('common.loading') }}</span>
      </div>
      <Textarea
        v-else
        id="mcp-entry-json"
        v-model="text"
        class="mcp-form__textarea"
        :rows="12"
        :error="visibleError !== undefined"
        :disabled="submitting"
        :placeholder="PLACEHOLDER_EXAMPLE"
        :aria-label="t('extensions.mcp.jsonLabel')"
        spellcheck="false"
      />

      <p class="mcp-form__hint">{{ t('extensions.mcp.hint') }}</p>

      <div v-if="visibleError !== undefined" class="mcp-form__error" role="alert">
        <p class="mcp-form__error-text">{{ visibleError }}</p>
        <button
          v-if="submitError !== null"
          type="button"
          class="mcp-form__copy-error"
          @click="copyError"
        >
          {{ copiedError ? t('extensions.mcp.copied') : t('extensions.mcp.copyErrorDetails') }}
        </button>
      </div>
    </form>

    <template #foot>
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
</template>

<style scoped>
.mcp-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.mcp-form__source {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  min-width: 0;
  margin-bottom: 2px;
  font-size: var(--text-xs);
}

.mcp-form__source-label {
  flex: none;
  color: var(--color-text-faint);
}

.mcp-form__source-path {
  overflow: hidden;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}

.mcp-form__label {
  color: var(--color-text);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}

.mcp-form__textarea :deep(textarea) {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 1.6;
  tab-size: 2;
}

.mcp-form__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 220px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}

.mcp-form__hint {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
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

.mcp-form__copy-error {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  text-decoration: underline;
  cursor: pointer;
}

.mcp-form__copy-error:hover {
  color: var(--color-text);
}
</style>
