<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Input, ProgressBar } from '@moonshot-ai/app-ui';
import {
  usePrPreview,
  type PrPreviewStartFailureCode,
} from '../composables/usePrPreview';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
}>();

const { t } = useI18n();
const prPreview = usePrPreview();

const prInputRef = ref<InstanceType<typeof Input> | null>(null);
const prInput = ref('');
const errorMessage = ref<string | null>(null);
const exiting = ref(false);

const activeUpdate = computed(() => {
  const activePr = prPreview.active.value;
  const upd = prPreview.update.value;
  if (activePr === null || upd === null) return null;
  if (upd.pr !== activePr.pr || upd.currentCommitSha !== activePr.commitSha) return null;
  return upd;
});

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    errorMessage.value = null;
    void prPreview.refreshState().then(() => prPreview.checkUpdate());
  },
  { immediate: true },
);

watch(
  [() => props.open, () => prPreview.requestedPrInput.value, () => prPreview.autoStartRequested.value],
  ([isOpen, requested, shouldAutoStart]) => {
    if (!isOpen || requested === null) return;
    if (!prPreview.busy.value) {
      prInput.value = requested;
      errorMessage.value = null;
      prPreview.clearRequestedPrInput();
      if (shouldAutoStart) {
        prPreview.clearAutoStartRequested();
        void submitPreview();
      }
      return;
    }
    prPreview.clearRequestedPrInput();
    prPreview.clearAutoStartRequested();
  },
  { immediate: true },
);

watch(prInput, () => {
  errorMessage.value = null;
});

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatFailure(code: PrPreviewStartFailureCode, fallback: string, detail?: string): string {
  switch (code) {
    case 'invalid-pr':
      return t('settings.prPreviewErrInvalidPr');
    case 'not-found':
      return t('settings.prPreviewErrNotFound');
    case 'fork-not-allowed':
      return t('settings.prPreviewErrForkBlocked', { detail: detail ?? 'fork' });
    case 'artifact-not-ready':
      return detail !== undefined && detail !== ''
        ? t('settings.prPreviewErrNotReady', { detail })
        : t('settings.prPreviewErrNotReadyNoSha');
    case 'incompatible-abi':
      return t('settings.prPreviewErrIncompatibleAbi', { detail: detail ?? fallback });
    case 'corrupt-bundle':
      return t('settings.prPreviewErrCorrupt', { detail: detail ?? fallback });
    case 'network-error':
      return t('settings.prPreviewErrNetwork', { detail: detail ?? fallback });
    default:
      return fallback;
  }
}

const progressRatio = computed<number | undefined>(() => {
  const prog = prPreview.progress.value;
  if (prog === null) return undefined;
  if (prog.phase === 'downloading' && prog.totalBytes !== undefined && prog.totalBytes > 0) {
    return Math.min(1, (prog.downloadedBytes ?? 0) / prog.totalBytes);
  }
  if (prog.phase === 'ready') return 1;
  return undefined;
});

const progressText = computed<string>(() => {
  const prog = prPreview.progress.value;
  if (prog === null) return '';
  switch (prog.phase) {
    case 'resolving':
      return t('settings.prPreviewPhaseResolving', { pr: prog.pr });
    case 'downloading':
      if (prog.totalBytes !== undefined && prog.totalBytes > 0) {
        return t('settings.prPreviewPhaseDownloading', {
          pr: prog.pr,
          downloaded: formatBytes(prog.downloadedBytes ?? 0),
          total: formatBytes(prog.totalBytes),
        });
      }
      return t('settings.prPreviewPhaseDownloadingIndeterminate', {
        pr: prog.pr,
        downloaded: formatBytes(prog.downloadedBytes ?? 0),
      });
    case 'extracting':
      return t('settings.prPreviewPhaseExtracting');
    case 'verifying':
      return t('settings.prPreviewPhaseVerifying');
    case 'ready':
      return t('settings.prPreviewPhaseReady');
  }
});

async function submitPreview(): Promise<void> {
  const value = prInput.value.trim();
  if (value === '' || prPreview.busy.value) return;
  errorMessage.value = null;
  const result = await prPreview.start(value);
  if (result.status === 'error') {
    errorMessage.value = formatFailure(result.code, result.message, result.detail);
  } else if (result.status === 'relaunching') {
    emit('update:open', false);
  }
}

async function onUpdateCurrentPr(): Promise<void> {
  const active = prPreview.active.value;
  if (active === null || prPreview.busy.value) return;
  prInput.value = String(active.pr);
  await submitPreview();
}

async function onExitPreview(): Promise<void> {
  if (exiting.value || prPreview.busy.value) return;
  exiting.value = true;
  errorMessage.value = null;
  try {
    const result = await prPreview.exit();
    if (result.status === 'error' && result.error !== undefined) {
      errorMessage.value = result.error;
    } else if (result.status === 'relaunching') {
      emit('update:open', false);
    }
  } finally {
    exiting.value = false;
  }
}

function openPullInBrowser(prNumber: number): void {
  window.open(`https://github.com/MoonshotAI/kimi-code/pull/${prNumber}`, '_blank', 'noopener');
}
</script>

<template>
  <Dialog
    :open="open"
    :title="t('settings.prPreviewTitle')"
    :close-on-esc="!prPreview.busy.value"
    :close-on-overlay="!prPreview.busy.value"
    :initial-focus="() => prInputRef?.el ?? null"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <form class="prp" @submit.prevent="submitPreview">
      <div v-if="prPreview.active.value !== null" class="prp-current">
        <button
          type="button"
          class="prp-current-link"
          @click="openPullInBrowser(prPreview.active.value.pr)"
        >
          PR #{{ prPreview.active.value.pr }} · {{ prPreview.active.value.shortSha }}
        </button>
        <span class="prp-current-branch">{{ prPreview.active.value.branch }}</span>
      </div>

      <div
        v-if="activeUpdate !== null && !prPreview.busy.value"
        class="prp-update"
        :class="activeUpdate.phase === 'ready' ? 'prp-update--ready' : 'prp-update--pending'"
        role="status"
      >
        <span class="prp-update-text">
          {{
            activeUpdate.phase === 'ready'
              ? t('settings.prPreviewModalUpdateReadyHint', { sha: activeUpdate.latestShortSha })
              : t('settings.prPreviewModalOutdatedHint', { sha: activeUpdate.latestShortSha })
          }}
        </span>
        <Button
          v-if="activeUpdate.phase === 'ready'"
          class="prp-update-btn"
          size="sm"
          variant="primary"
          type="button"
          @click="onUpdateCurrentPr"
        >
          {{ t('settings.prPreviewModalUpdateBtn') }}
        </Button>
      </div>

      <Input
        ref="prInputRef"
        v-model="prInput"
        size="md"
        :placeholder="t('settings.prPreviewInputPlaceholder')"
        :disabled="prPreview.busy.value"
        :error="errorMessage !== null"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck="false"
      />

      <div v-if="prPreview.busy.value" class="prp-progress">
        <ProgressBar :value="progressRatio" :label="progressText" />
        <span class="prp-progress-text">{{ progressText }}</span>
      </div>

      <p v-if="errorMessage !== null" class="prp-error" role="alert">
        {{ errorMessage }}
      </p>

      <div class="prp-actions">
        <Button
          v-if="prPreview.active.value !== null"
          variant="secondary"
          type="button"
          :loading="exiting"
          :disabled="prPreview.busy.value"
          @click="onExitPreview"
        >
          {{ t('settings.prPreviewExitBtn') }}
        </Button>
        <Button
          v-if="prPreview.busy.value"
          class="prp-submit"
          variant="secondary"
          type="button"
          @click="prPreview.cancel()"
        >
          {{ t('settings.prPreviewCancelBtn') }}
        </Button>
        <Button
          v-else
          class="prp-submit"
          variant="primary"
          type="submit"
          :disabled="prInput.trim() === ''"
        >
          {{ t('settings.prPreviewApplyBtn') }}
        </Button>
      </div>
    </form>
  </Dialog>
</template>

<style scoped>
.prp {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.prp-current {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  background: var(--color-surface-sunken);
  border: var(--p-hairline) solid var(--color-line);
  font-size: var(--text-xs);
}

.prp-current-link {
  flex: none;
  border: none;
  padding: 0;
  background: transparent;
  color: var(--color-text);
  font: var(--weight-medium) var(--text-xs) / var(--leading-normal) var(--font-ui);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.prp-current-link:hover {
  text-decoration: underline;
}

.prp-current-branch {
  min-width: 0;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prp-update {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.prp-update--pending {
  background: var(--color-warning-soft);
  border: var(--p-hairline) solid var(--color-warning-bd);
  color: var(--color-warning);
}

.prp-update--ready {
  background: var(--color-success-soft);
  border: var(--p-hairline) solid var(--color-success-bd);
  color: var(--color-success);
}

.prp-update-text {
  min-width: 0;
  flex: 1;
}

.prp-update-btn {
  flex: none;
}

.prp-progress {
  display: flex;
  flex-direction: column;
  gap: var(--space-15);
}

.prp-progress-text {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.prp-error {
  margin: 0;
  color: var(--color-danger);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
}

.prp-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding-top: var(--space-1);
}

.prp-submit {
  margin-inline-start: auto;
}
</style>
