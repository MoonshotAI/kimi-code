<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon, IconButton, Link, Spinner, Textarea } from '../../../ui';
import type { AppMcpEntry } from '../../../core/api';
import { copyTextToClipboard } from '../../../core/lib';
import { toast } from '../../../client/client';
import {
  mcpOverwriteItems,
  mcpTransportLabel,
  useMcpEntryEditor,
  type McpEditorFailure,
  classifyMcpAddFailure,
  classifyMcpSourceType,
  trackExtensionManageCustomAddFinished,
  trackExtensionManageCustomAddSubmit,
  trackExtensionManageMcpTestFinished,
  trackExtensionManageOverwriteDialog,
  type McpSourceType,
  useDeleteConfirm,
} from '../../../client/composables';
import SameNameConfirmDialog from '../SameNameConfirmDialog.vue';
import McpDeleteDialog from './McpDeleteDialog.vue';
import { describeMcpConflicts, formatMcpTestReasonLines } from './mcpErrorText';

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
  recognizedServers,
  selectedNames,
  testing,
  testResult,
  canTest,
  canSave,
  cancel,
  toggleServer,
  testConnections,
  submit,
  confirmOverwrite,
  dismissOverwrite,
  confirmProjectConflict,
  dismissProjectConflict,
} = editor;

const isEdit = computed(() => props.entry !== null);
const canDelete = computed(() => props.entry !== null && props.entry.source === 'custom' && props.entry.editable);
const hasMultipleRecognized = computed(() => !isEdit.value && recognizedServers.value.length > 1);
const testedMultiple = computed(() => {
  const result = testResult.value;
  return result !== null && result.failures.length + result.successCount > 1;
});
const {
  target: deleteTarget,
  busy: deleting,
  open: openDelete,
  close: closeDelete,
} = useDeleteConfirm<AppMcpEntry>(() => props.deleteBusy);

const copiedError = ref(false);
const copiedTestError = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
let copiedTestTimer: ReturnType<typeof setTimeout> | undefined;

onBeforeUnmount(() => {
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  if (copiedTestTimer !== undefined) clearTimeout(copiedTestTimer);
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
const testFailureTitle = computed(() => {
  const count = testResult.value?.failures.length ?? 0;
  return testedMultiple.value ? t('plugins.mcp.testFailedCount', { count }) : t('plugins.mcp.testFailed');
});
const testSuccessTitle = computed(() => {
  const count = testResult.value?.successCount ?? 0;
  return count > 1 ? t('plugins.mcp.testSuccessCount', { count }) : t('plugins.mcp.testSuccess');
});
const testReasonLines = computed(() => {
  const result = testResult.value;
  if (result === null) return [];
  return formatMcpTestReasonLines(result.failures, { multiple: testedMultiple.value }, t);
});

function serverFailureMessage(name: string): string | undefined {
  return testResult.value?.failures.find((failure) => failure.name === name)?.message;
}

function serverTestState(name: string): 'idle' | 'testing' | 'success' | 'failed' {
  const result = testResult.value;
  if (result?.failures.some((failure) => failure.name === name)) return 'failed';
  if (result?.succeeded.includes(name)) return 'success';
  if (testing.value && selectedNames.value.includes(name)) return 'testing';
  return 'idle';
}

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

async function onTestConnections(): Promise<void> {
  if (!canTest.value || testing.value) return;
  const startedAt = Date.now();
  await testConnections();
  const result = testResult.value;
  if (result === null) return;
  trackExtensionManageMcpTestFinished({
    mode: props.entry === null ? 'create' : 'edit',
    sourceType: classifyMcpSourceType(text.value),
    outcome: result.failures.length === 0 ? 'ok' : 'error',
    serverCount: result.successCount + result.failures.length,
    durationMs: Date.now() - startedAt,
  });
}

watch(
  () => props.open && showOverwrite.value,
  (visible, previous) => {
    if (visible && !previous) trackExtensionManageOverwriteDialog({ targetType: 'mcp', action: 'view' });
  },
);

watch(
  () => props.open && showProjectConflict.value,
  (visible, previous) => {
    if (visible && !previous) trackExtensionManageOverwriteDialog({ targetType: 'projectConflict', action: 'view' });
  },
);

function onOverwriteConfirm(): void {
  if (!showOverwrite.value || submitting.value) return;
  trackExtensionManageOverwriteDialog({ targetType: 'mcp', action: 'confirm' });
  void confirmOverwrite();
}

function onOverwriteCancel(): void {
  if (!showOverwrite.value) return;
  trackExtensionManageOverwriteDialog({ targetType: 'mcp', action: 'cancel' });
  dismissOverwrite();
}

function onProjectConflictConfirm(): void {
  if (!showProjectConflict.value || submitting.value) return;
  trackExtensionManageOverwriteDialog({ targetType: 'projectConflict', action: 'confirm' });
  void confirmProjectConflict();
}

function onProjectConflictCancel(): void {
  if (!showProjectConflict.value) return;
  trackExtensionManageOverwriteDialog({ targetType: 'projectConflict', action: 'cancel' });
  dismissProjectConflict();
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

async function copyTestError(): Promise<void> {
  const detail = testResult.value?.detail;
  if (detail === undefined || detail === '') return;
  const ok = await copyTextToClipboard(detail);
  if (!ok) return;
  copiedTestError.value = true;
  if (copiedTestTimer !== undefined) clearTimeout(copiedTestTimer);
  copiedTestTimer = setTimeout(() => {
    copiedTestError.value = false;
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
      <template v-else>
        <div
          v-if="testResult !== null"
          class="mcp-form__test-result"
          :class="testResult.failures.length > 0 ? 'mcp-form__test-result--failed' : 'mcp-form__test-result--success'"
          role="status"
        >
          <div class="mcp-form__test-result-head">
            <Icon :name="testResult.failures.length > 0 ? 'exclamation' : 'check'" size="md" />
            <span class="mcp-form__test-result-title">
              {{ testResult.failures.length > 0 ? testFailureTitle : testSuccessTitle }}
            </span>
            <Link
              v-if="testResult.failures.length > 0"
              variant="muted"
              underline
              @click="copyTestError"
            >
              {{ copiedTestError ? t('plugins.mcp.copied') : t('plugins.mcp.copyErrorDetails') }}
            </Link>
          </div>
          <div v-if="testReasonLines.length > 0" class="mcp-form__test-reasons">
            <p v-for="line in testReasonLines" :key="line" class="mcp-form__test-reason">{{ line }}</p>
          </div>
          <p v-if="testResult.failures.length > 0 && testResult.successCount > 0" class="mcp-form__test-others">
            {{ t('plugins.mcp.testOthersSucceeded', { count: testResult.successCount }) }}
          </p>
        </div>

        <div class="mcp-form__editor">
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

        <div v-if="hasMultipleRecognized" class="mcp-form__recognized">
          <p class="mcp-form__recognized-head">{{ t('plugins.mcp.recognized', { count: recognizedServers.length }) }}</p>
          <div
            class="mcp-form__server-list"
            role="group"
            :aria-label="t('plugins.mcp.recognized', { count: recognizedServers.length })"
          >
            <div v-for="server in recognizedServers" :key="server.name" class="mcp-form__server-row">
              <Checkbox
                :model-value="selectedNames.includes(server.name)"
                :label="server.name"
                @update:model-value="toggleServer(server.name, $event)"
              />
              <span class="mcp-form__server-name">{{ server.name }}</span>
              <span
                class="mcp-form__server-status"
                :class="`mcp-form__server-status--${serverTestState(server.name)}`"
                :title="serverFailureMessage(server.name)"
              >
                <Spinner v-if="serverTestState(server.name) === 'testing'" size="sm" />
                <Icon v-else-if="serverTestState(server.name) === 'success'" name="check" size="md" />
                <Icon v-else-if="serverTestState(server.name) === 'failed'" name="exclamation" size="md" />
              </span>
              <span class="mcp-form__server-transport">{{ mcpTransportLabel(server.transport, t) }}</span>
            </div>
          </div>
        </div>
        <p v-else-if="!isEdit" class="mcp-form__hint">{{ t('plugins.mcp.hint') }}</p>
      </template>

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
        variant="secondary"
        class="mcp-form__test-button"
        :class="{ 'is-testing': testing }"
        :disabled="!canTest"
        @click="onTestConnections"
      >
        <Spinner v-if="testing" size="md" />
        <Icon v-else name="link" size="md" class="mcp-form__test-button-icon" />
        <span>{{ testing ? t('plugins.mcp.testing') : t('plugins.mcp.testConnection') }}</span>
      </Button>
      <Button
        v-if="canDelete"
        variant="secondary"
        danger
        :disabled="submitting || loadingEntry"
        @click="onDeleteClick"
      >
        {{ t('plugins.delete') }}
      </Button>
      <span class="mcp-form__foot-spacer" />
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
    @confirm="onOverwriteConfirm"
    @cancel="onOverwriteCancel"
  />
  <SameNameConfirmDialog
    :open="open && showProjectConflict"
    :title="t('plugins.mcp.projectConflictTitle')"
    :message="projectConflictMessage"
    :confirm-label="t('plugins.mcp.projectConflictAction')"
    :busy="submitting"
    variant="primary"
    @confirm="onProjectConflictConfirm"
    @cancel="onProjectConflictCancel"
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

.mcp-form__test-button {
  padding-left: var(--space-2);
}

.mcp-form__test-button.is-testing:disabled {
  color: var(--color-text-muted);
}

.mcp-form__test-button-icon {
  width: 18px;
  height: 18px;
}

.mcp-form__test-result {
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  max-height: 106px;
  padding: 10px 12px;
  overflow: hidden;
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__test-result--failed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.mcp-form__test-result--success {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.mcp-form__test-result-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 18px;
}

.mcp-form__test-result-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-form__test-reasons {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mcp-form__test-reason {
  margin: 0;
  overflow: hidden;
  color: var(--color-text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-form__test-others {
  margin: 0;
  color: var(--color-text-faint);
}

.mcp-form__recognized {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mcp-form__recognized-head {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__server-list {
  box-sizing: border-box;
  max-height: 154px;
  padding: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  scrollbar-width: thin;
  scrollbar-color: var(--color-fill-3) transparent;
}

.mcp-form__server-list::-webkit-scrollbar {
  width: 4px;
}

.mcp-form__server-list::-webkit-scrollbar-thumb {
  border-radius: var(--radius-full);
  background: var(--color-fill-3);
}

.mcp-form__server-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 36px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
}

.mcp-form__server-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mcp-form__server-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
}

.mcp-form__server-status--success {
  color: var(--color-success);
}

.mcp-form__server-status--failed {
  color: var(--color-danger);
}

.mcp-form__server-transport {
  flex: none;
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
