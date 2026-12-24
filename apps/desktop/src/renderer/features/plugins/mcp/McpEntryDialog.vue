<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Checkbox, Dialog, Icon, IconButton, Link, Spinner, Textarea } from '../../../ui';
import type { AppMcpEntry, AppMcpEntryContent, AppMcpParsedServer } from '../../../core/api';
import { copyTextToClipboard } from '../../../core/lib';
import { toast } from '../../../client/client';
import { getClientApi } from '../../../client/client/api';
import {
  useMcpEntryEditor,
  type McpEditorFailure,
  classifyMcpAddFailure,
  classifyMcpSourceType,
  trackExtensionManageCustomAddFinished,
  trackExtensionManageCustomAddSubmit,
  type McpSourceType,
  useDeleteConfirm,
} from '../../../client/composables';
import ConfirmDialog from '../../dialogs/ConfirmDialog.vue';
import McpDeleteDialog from './McpDeleteDialog.vue';
import ItemIcon from '../ItemIcon.vue';
import { describeMcpConflicts, describeMcpTestReason } from './mcpErrorText';

const props = withDefaults(defineProps<{
  open: boolean;
  entry: AppMcpEntry | null;
  deleteBusy?: boolean;
  projectId?: string | null;
  projectName?: string;
}>(), {
  deleteBusy: false,
  projectId: null,
  projectName: '',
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
  recognizedServers,
  selectedServers,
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

const shadowedByProject = ref<string[]>([]);
const shadowedProjectEntries = ref<AppMcpEntry[]>([]);
let shadowCheckGeneration = 0;
watch([() => props.open, () => props.projectId, recognizedServers], async ([isOpen, projectId, servers]) => {
  const generation = ++shadowCheckGeneration;
  const names = servers.map(({ name }) => name);
  if (!isOpen || !projectId || props.entry !== null || names.length === 0) {
    shadowedByProject.value = [];
    shadowedProjectEntries.value = [];
    return;
  }
  try {
    const [projectEntries, globalEntries] = await Promise.all([
      getClientApi().listMcpEntries({ sources: ['custom'], scopes: ['project'], projectId }),
      getClientApi().listMcpEntries({ sources: ['custom'], scopes: ['global'] }),
    ]);
    if (generation !== shadowCheckGeneration) return;
    const globalNames = new Set(globalEntries.map(({ name }) => name));
    const enabledProjectEntries = projectEntries.filter(({ enabled }) => enabled);
    const projectNames = new Set(enabledProjectEntries.map(({ name }) => name));
    const shadowed = names.filter((name) => projectNames.has(name) && !globalNames.has(name));
    shadowedByProject.value = shadowed;
    shadowedProjectEntries.value = shadowed
      .map((name) => enabledProjectEntries.find((entry) => entry.name === name))
      .filter((entry): entry is AppMcpEntry => entry !== undefined);
  } catch {
    if (generation === shadowCheckGeneration) {
      shadowedByProject.value = [];
      shadowedProjectEntries.value = [];
    }
  }
});
const shadowedIncomingServers = computed(() =>
  recognizedServers.value.filter((server) => shadowedByProject.value.includes(server.name)),
);
const showProjectConflict = ref(false);
const projectConflictAcknowledged = ref(false);
watch(shadowedByProject, (names) => {
  if (names.length === 0) {
    projectConflictAcknowledged.value = false;
    showProjectConflict.value = false;
    return;
  }
  if (!projectConflictAcknowledged.value) showProjectConflict.value = true;
});
const projectConflictMessage = computed(() => t('plugins.mcp.projectShadowedNotice', { name: props.projectName || props.projectId }));

function cancelProjectConflict(): void {
  showProjectConflict.value = false;
  onCancel();
}

function confirmProjectConflict(): void {
  showProjectConflict.value = false;
  projectConflictAcknowledged.value = true;
  void onSubmit();
}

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
const overwriteNames = computed(() => overwriteConflicts.value.map((conflict) => conflict.name).join('、'));
const existingContents = ref<Record<string, AppMcpEntryContent>>({});
let existingGeneration = 0;
watch(overwriteConflicts, async (conflicts) => {
  const generation = ++existingGeneration;
  if (conflicts.length === 0) {
    existingContents.value = {};
    return;
  }
  const entries = await Promise.all(conflicts.map(async (conflict) => {
    try {
      const content = await getClientApi().readMcpEntry({ scope: 'global' }, conflict.name);
      return [conflict.name, content] as const;
    } catch {
      return undefined;
    }
  }));
  if (generation !== existingGeneration) return;
  existingContents.value = Object.fromEntries(entries.filter((entry) => entry !== undefined));
});

function connectionText(entry: AppMcpParsedServer['entry']): string {
  const transport = typeof entry.transport === 'string' ? entry.transport : typeof entry.url === 'string' ? 'http' : 'stdio';
  const command = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])]
    .filter((part): part is string => typeof part === 'string')
    .join(' ');
  const detail = typeof entry.url === 'string' ? entry.url : command;
  return `${transport === 'http' ? 'HTTP' : transport === 'sse' ? 'SSE' : 'stdio'}｜${detail}`;
}

function existingConnectionText(conflictName: string): string {
  const content = existingContents.value[conflictName];
  return content === undefined ? '…' : connectionText(content.entry);
}

function entryConnectionText(entry: AppMcpEntry): string {
  const transport = entry.transport === 'http' ? 'HTTP' : entry.transport === 'sse' ? 'SSE' : 'stdio';
  return `${transport}｜${entry.summary}`;
}
const testFailureTitle = computed(() => {
  const count = testResult.value?.failures.length ?? 0;
  return testedMultiple.value ? t('plugins.mcp.testFailedCount', { count }) : t('plugins.mcp.testFailed');
});
const testSuccessTitle = computed(() => {
  const count = testResult.value?.successCount ?? 0;
  return count > 1 ? t('plugins.mcp.testSuccessCount', { count }) : t('plugins.mcp.testSuccess');
});

function serverTestState(name: string): 'idle' | 'testing' | 'success' | 'failed' {
  const result = testResult.value;
  if (result?.failures.some((failure) => failure.name === name)) return 'failed';
  if (result?.succeeded.includes(name)) return 'success';
  if (testing.value && selectedServers.value.some((server) => server.name === name)) return 'testing';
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
          class="mcp-form__test-banner"
          :class="testResult.failures.length > 0 ? 'mcp-form__test-banner--failed' : 'mcp-form__test-banner--success'"
          role="status"
        >
          <div class="mcp-form__test-banner-head">
            <span class="mcp-form__test-banner-title">
              <Icon :name="testResult.failures.length > 0 ? 'alert-triangle' : 'check'" size="sm" />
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
          <div v-if="testResult.failures.length > 0" class="mcp-form__test-reasons">
            <p v-for="failure in testResult.failures.slice(0, 3)" :key="failure.name" class="mcp-form__test-reason">
              <template v-if="testedMultiple">{{ failure.name }}：</template>{{ describeMcpTestReason(failure.message, t) }}
            </p>
            <p v-if="testResult.successCount > 0" class="mcp-form__test-success-note">
              {{ t('plugins.mcp.testOthersSucceeded', { count: testResult.successCount }) }}
            </p>
          </div>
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
          <div class="mcp-form__recognized-head">
            <span>{{ t('plugins.mcp.recognized', { count: recognizedServers.length }) }}</span>
            <button
              type="button"
              class="mcp-form__test-action"
              :disabled="!canTest"
              @click="testConnections"
            >
              <Icon v-if="!testing" name="link" size="sm" class="mcp-form__test-icon" />
              <Spinner v-else size="sm" />
              <span>{{ testing ? t('plugins.mcp.testing') : t('plugins.mcp.testConnection') }}</span>
            </button>
          </div>
          <div class="mcp-form__server-list" role="group" :aria-label="t('plugins.mcp.recognized', { count: recognizedServers.length })">
            <div v-for="server in recognizedServers" :key="server.name" class="mcp-form__server-row">
              <Checkbox
                :model-value="selectedServers.some((selected) => selected.name === server.name)"
                :label="server.name"
                @update:model-value="toggleServer(server.name, $event)"
              />
              <span class="mcp-form__server-name">{{ server.name }}</span>
              <span
                class="mcp-form__server-status"
                :class="`mcp-form__server-status--${serverTestState(server.name)}`"
                :title="testResult?.failures.find((failure) => failure.name === server.name)?.message"
              >
                <Spinner v-if="serverTestState(server.name) === 'testing'" size="sm" />
                <Icon v-else-if="serverTestState(server.name) === 'success'" name="check" size="sm" />
                <Icon v-else-if="serverTestState(server.name) === 'failed'" name="alert-triangle" size="sm" />
                <span v-else class="mcp-form__server-status-dot" />
              </span>
              <span class="mcp-form__server-transport">{{ t(`plugins.mcp.transport${server.transport === 'stdio' ? 'Stdio' : server.transport === 'http' ? 'Http' : 'Sse'}`) }}</span>
            </div>
          </div>
        </div>

        <div v-else class="mcp-form__hint-row">
          <p v-if="!isEdit" class="mcp-form__hint">{{ t('plugins.mcp.hint') }}</p>
          <span v-else class="mcp-form__hint-spacer" />
          <button
            v-if="text.trim() !== ''"
            type="button"
            class="mcp-form__test-action"
            :disabled="!canTest"
            @click="testConnections"
          >
            <Icon v-if="!testing" name="link" size="sm" class="mcp-form__test-icon" />
            <Spinner v-else size="sm" />
            <span>{{ testing ? t('plugins.mcp.testing') : t('plugins.mcp.testConnection') }}</span>
          </button>
        </div>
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
  <ConfirmDialog
    :open="open && showProjectConflict"
    :title="t('plugins.mcp.projectConflictTitle')"
    :message="projectConflictMessage"
    :confirm-label="t('plugins.mcp.continueAdd')"
    :loading="submitting"
    variant="primary"
    size="sm"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(value) => { if (!value) cancelProjectConflict(); }"
    @confirm="confirmProjectConflict"
    @cancel="cancelProjectConflict"
  >
    <div class="mcp-overwrite">
      <div class="mcp-overwrite__item">
        <span class="mcp-overwrite__label">{{ t('plugins.mcp.projectConflictIncoming') }}</span>
        <div v-for="server in shadowedIncomingServers" :key="`project-incoming-${server.name}`" class="mcp-overwrite__row">
          <ItemIcon icon="mcp" size="sm" />
          <span class="mcp-overwrite__text">
            <span class="mcp-overwrite__name">{{ server.name }}</span>
            <span class="mcp-overwrite__meta">{{ t('plugins.scopeGlobal') }}｜{{ t('plugins.custom') }}｜{{ connectionText(server.entry) }}</span>
          </span>
        </div>
      </div>
      <div class="mcp-overwrite__item">
        <span class="mcp-overwrite__label">{{ t('plugins.mcp.projectConflictExisting') }}</span>
        <div v-for="projectEntry in shadowedProjectEntries" :key="`project-existing-${projectEntry.name}`" class="mcp-overwrite__row">
          <ItemIcon icon="mcp" size="sm" />
          <span class="mcp-overwrite__text">
            <span class="mcp-overwrite__name">{{ projectEntry.name }}</span>
            <span class="mcp-overwrite__meta">{{ t('plugins.mcp.scopeProject', { name: props.projectName || props.projectId }) }}｜{{ t('plugins.custom') }}｜{{ entryConnectionText(projectEntry) }}</span>
          </span>
        </div>
      </div>
    </div>
  </ConfirmDialog>
  <ConfirmDialog
    :open="open && showOverwrite"
    :title="t('plugins.mcp.overwriteConfirmTitle')"
    :message="t('plugins.mcp.overwriteConfirmMessage', { names: overwriteNames })"
    :confirm-label="t('plugins.mcp.overwriteConfirmAction')"
    :loading="submitting"
    variant="danger"
    size="sm"
    panel-class="ext-dialog"
    initial-focus="cancel"
    @update:open="(value) => { if (!value) dismissOverwrite(); }"
    @confirm="confirmOverwrite"
    @cancel="dismissOverwrite"
  >
    <div class="mcp-overwrite">
      <div class="mcp-overwrite__item">
        <span class="mcp-overwrite__label">{{ t('plugins.mcp.overwriteIncoming') }}</span>
        <div v-for="server in selectedServers" :key="`incoming-${server.name}`" class="mcp-overwrite__row">
          <ItemIcon icon="mcp" size="sm" />
          <span class="mcp-overwrite__text">
            <span class="mcp-overwrite__name">{{ server.name }}</span>
            <span class="mcp-overwrite__meta">{{ t('plugins.scopeGlobal') }}｜{{ t('plugins.custom') }}｜{{ connectionText(server.entry) }}</span>
          </span>
        </div>
      </div>
      <div class="mcp-overwrite__item">
        <span class="mcp-overwrite__label">{{ t('plugins.addPluginOverwriteExisting') }}</span>
        <div v-for="conflict in overwriteConflicts" :key="`existing-${conflict.name}`" class="mcp-overwrite__row">
          <ItemIcon icon="mcp" size="sm" />
          <span class="mcp-overwrite__text">
            <span class="mcp-overwrite__name">{{ conflict.name }}</span>
            <span class="mcp-overwrite__meta">{{ t('plugins.scopeGlobal') }}｜{{ t('plugins.custom') }}｜{{ existingConnectionText(conflict.name) }}</span>
          </span>
        </div>
      </div>
    </div>
  </ConfirmDialog>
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

.mcp-form__hint-row,
.mcp-form__recognized-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 18px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__hint {
  margin: 0;
}

.mcp-form__hint-spacer {
  flex: 1;
}

.mcp-form__test-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex: none;
  min-height: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-link);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
  cursor: pointer;
}

.mcp-form__test-action:hover:not(:disabled) {
  color: var(--color-link-hover);
}

.mcp-form__test-action:disabled {
  color: var(--color-text-quaternary);
  cursor: not-allowed;
}

.mcp-form__test-action :deep(svg) {
  width: 12px;
  height: 12px;
}

.mcp-form__recognized {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mcp-form__recognized-head {
  color: var(--color-text-muted);
}

.mcp-form__project-notice {
  margin: 0;
  color: var(--color-text-faint);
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
  background: var(--color-surface);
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
  min-height: 36px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.mcp-form__server-row:hover {
  background: var(--color-hover);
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

.mcp-form__server-transport {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__test-icon {
  width: 12px;
  height: 12px;
}

.mcp-form__server-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: none;
  color: var(--color-text-faint);
}

.mcp-form__server-status--success {
  color: var(--color-success);
}

.mcp-form__server-status--failed {
  color: var(--color-danger);
}

.mcp-form__server-status-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: var(--color-fill-3);
}

.mcp-form__test-banner {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: var(--p-hairline) solid;
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-form__test-banner--failed {
  border-color: var(--color-danger-bd);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.mcp-form__test-banner--success {
  border-color: var(--color-success-bd);
  background: var(--color-success-soft);
  color: var(--color-success);
}

.mcp-form__test-banner-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.mcp-form__test-banner-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: var(--weight-medium);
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

.mcp-form__test-success-note {
  margin: 2px 0 0;
  color: var(--color-text-faint);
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
.mcp-overwrite {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding: var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
}

.mcp-overwrite__item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mcp-overwrite__label,
.mcp-overwrite__meta {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.mcp-overwrite__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.mcp-overwrite__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mcp-overwrite__name {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
}

.mcp-overwrite__meta {
  overflow-wrap: anywhere;
}
</style>
