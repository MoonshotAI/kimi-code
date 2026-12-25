<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon, IconButton, Link, Spinner, Textarea } from '../../../ui';
import type { AppMcpEntry } from '../../../core/api';
import { copyTextToClipboard } from '../../../core/lib';
import { toast } from '../../../client/client';
import {
  mcpOverwriteItems,
  useMcpEntryEditor,
  type McpEditorFailure,
  classifyMcpAddFailure,
  classifyMcpSourceType,
  trackExtensionManageCustomAddFinished,
  trackExtensionManageCustomAddSubmit,
  type McpSourceType,
  useDeleteConfirm,
} from '../../../client/composables';
import SameNameConfirmDialog from '../SameNameConfirmDialog.vue';
import McpDeleteDialog from './McpDeleteDialog.vue';
import { describeMcpConflicts } from './mcpErrorText';

const props = withDefaults(defineProps<{
  open: boolean;
  entry: AppMcpEntry | null;
  globalEntries?: readonly AppMcpEntry[];
  projectScope?: { name: string; serverNames: ReadonlySet<string> } | null;
  deleteBusy?: boolean;
}>(), {
  globalEntries: undefined,
  projectScope: null,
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
  '    "context7": {',
  '      "url": "https://mcp.context7.com/mcp"',
  '    }',
  '  }',
  '}',
].join('\n');

const { t } = useI18n();
let settled = false;
let lastSourceType: McpSourceType = 'http';
const editor = useMcpEntryEditor({
  open: toRef(props, 'open'),
  entry: toRef(props, 'entry'),
  globalEntries: () => props.globalEntries ?? [],
  projectScope: () => props.projectScope,
  onSaved: (mode, transport) => {
    if (mode === 'create') {
      settled = true;
      trackExtensionManageCustomAddFinished({
        objectType: 'mcp',
        sourceType: classifyMcpSourceType('', transport ?? lastSourceType),
        outcome: 'ok',
      });
    }
    emit('saved', mode);
  },
  onFailed: (failure: McpEditorFailure) => {
    if (props.entry === null) {
      settled = true;
      lastSourceType = classifyMcpSourceType(text.value, failure.transport);
      trackExtensionManageCustomAddFinished({
        objectType: 'mcp',
        sourceType: lastSourceType,
        outcome: 'error',
        attribution: failure.reason === 'other'
          ? classifyMcpAddFailure(failure.error)
          : { failure_reason: failure.reason },
      });
    }
    emit('failed', failure.detail);
  },
});

watch(
  () => props.open,
  (open) => {
    if (open) {
      settled = false;
      return;
    }
    if (!settled && props.entry === null) {
      trackExtensionManageCustomAddFinished({ objectType: 'mcp', sourceType: lastSourceType, outcome: 'cancelled' });
    }
  },
);
const {
  text,
  originalName,
  loadingEntry,
  loadError,
  parseErrors,
  submitting,
  submitError,
  editStructureError,
  overwriteConflicts,
  overwritePairs,
  projectConflict,
  recognizedCount,
  canSave,
  cancel,
  submit,
  confirmOverwrite,
  dismissOverwrite,
  confirmProjectConflict,
  dismissProjectConflict,
} = editor;

const isEdit = computed(() => props.entry !== null);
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
  props.entry === null ? t('plugins.mcp.addTitle') : t('plugins.mcp.editTitle', { name: props.entry.name }),
);

const structureMessage = computed(() => {
  if (editStructureError.value === 'multiple') return t('plugins.mcp.singleServerOnly');
  if (editStructureError.value === 'renamed') return t('plugins.mcp.renamedNotSupported', { expected: originalName.value });
  return undefined;
});

const parseErrorMessage = computed(() =>
  parseErrors.value.length > 0 ? t('plugins.mcp.errorInvalidConfig') : structureMessage.value,
);

const submitErrorMessage = computed(() => {
  const failure = submitError.value;
  if (failure === null) return undefined;
  if (failure.conflicts !== undefined && failure.conflicts.length > 0) {
    return describeMcpConflicts(failure.conflicts, t);
  }
  return failure.summary;
});

const visibleError = computed(() => submitErrorMessage.value ?? loadError.value ?? parseErrorMessage.value);
const showOverwrite = computed(() => overwriteConflicts.value.length > 0);
const showProjectConflict = computed(() => projectConflict.value !== null);
const overwriteNames = computed(() => overwriteConflicts.value.map((conflict) => conflict.name).join('、'));
const overwriteItems = computed(() => mcpOverwriteItems(overwritePairs.value, t));
const projectConflictMessage = computed(() =>
  projectConflict.value === null
    ? ''
    : t('plugins.mcp.shadowedByProject', { project: projectConflict.value.projectName }),
);

function onDeleteClick(): void {
  if (props.entry !== null) openDelete(props.entry);
}

function onCancel(): void {
  cancel();
  emit('close');
}

async function onSubmit(): Promise<void> {
  if (props.entry === null) {
    lastSourceType = classifyMcpSourceType(text.value);
    trackExtensionManageCustomAddSubmit('mcp', lastSourceType);
  }
  await submit();
}

async function copyConfig(): Promise<void> {
  if (text.value === '') return;
  const ok = await copyTextToClipboard(text.value);
  if (ok) {
    toast({ layout: 'bar', mode: 'replace', variant: 'success', title: t('plugins.copied'), duration: 2_000 });
  }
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
    v-if="open && !showOverwrite && !showProjectConflict"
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
      <div v-else class="mcp-form__editor">
        <Textarea
          id="mcp-entry-json"
          v-model="text"
          class="mcp-form__textarea"
          :resize="false"
          :error="visibleError !== undefined"
          :disabled="submitting"
          :placeholder="PLACEHOLDER_EXAMPLE"
          :aria-label="t('plugins.mcp.jsonLabel')"
          spellcheck="false"
        />
        <span v-if="!isEdit && text === ''" class="mcp-form__example">{{ t('plugins.mcp.exampleTag') }}</span>
        <IconButton
          v-if="isEdit && text !== ''"
          class="mcp-form__copy"
          size="sm"
          :label="t('common.copy')"
          :tooltip="t('common.copy')"
          :disabled="submitting"
          @click="copyConfig"
        >
          <Icon name="copy" size="sm" />
        </IconButton>
      </div>

      <p
        v-if="!isEdit"
        class="mcp-form__hint"
        :class="{ 'mcp-form__hint--recognized': recognizedCount !== null }"
      >
        {{ recognizedCount === null ? t('plugins.mcp.hint') : t('plugins.mcp.recognized', { count: recognizedCount }) }}
      </p>

      <div v-if="visibleError !== undefined" class="mcp-form__error" role="alert">
        <p class="mcp-form__error-text">{{ visibleError }}</p>
        <Link
          v-if="submitError !== null"
          variant="muted"
          underline
          @click="copyError"
        >
          {{ copiedError ? t('plugins.mcp.copied') : t('plugins.mcp.copyErrorDetails') }}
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
        {{ t('plugins.delete') }}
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
        {{ t('plugins.mcp.save') }}
      </Button>
    </template>
  </Dialog>
  <SameNameConfirmDialog
    :open="open && showOverwrite"
    :title="t('plugins.mcp.overwriteConfirmTitle')"
    :message="t('plugins.mcp.overwriteConfirmMessage', { names: overwriteNames })"
    :confirm-label="t('plugins.mcp.overwriteConfirmAction')"
    :items="overwriteItems"
    :busy="submitting"
    variant="danger"
    @confirm="confirmOverwrite"
    @cancel="dismissOverwrite"
  />
  <SameNameConfirmDialog
    :open="open && showProjectConflict"
    :title="t('plugins.mcp.projectConflictTitle')"
    :message="projectConflictMessage"
    :confirm-label="t('plugins.mcp.projectConflictAction')"
    :busy="submitting"
    variant="primary"
    @confirm="confirmProjectConflict"
    @cancel="dismissProjectConflict"
  />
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

.mcp-form__editor {
  position: relative;
}

.mcp-form__editor :deep(textarea) {
  box-sizing: border-box;
  height: 224px;
  min-height: 224px;
  padding-right: 40px;
  overflow-y: auto;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
  tab-size: 2;
  scrollbar-width: thin;
}

.mcp-form__editor :deep(textarea)::-webkit-scrollbar {
  width: 4px;
}

.mcp-form__editor :deep(textarea)::-webkit-scrollbar-thumb {
  border-radius: var(--radius-full);
  background: var(--color-fill-3);
}

.mcp-form__example {
  position: absolute;
  top: 12px;
  right: 14px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
  pointer-events: none;
}

.mcp-form__copy {
  position: absolute;
  top: 6px;
  right: 8px;
}

.mcp-form__foot-spacer {
  flex: 1;
}

.mcp-form__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 224px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
}

.mcp-form__hint {
  margin: 0;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__hint--recognized {
  color: var(--color-text-muted);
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
