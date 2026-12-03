<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  AppImportCandidatesResult,
  AppImportSessionsReport,
} from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { Banner, Badge, Button, Checkbox, Dialog, EmptyState, Spinner } from '@moonshot-ai/app-ui';

const formatErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  imported: [];
}>();

const { t } = useI18n();
const scan = ref<AppImportCandidatesResult | null>(null);
const selected = ref<Record<string, boolean>>({});
const loading = ref(false);
const importing = ref(false);
const errorText = ref<string | null>(null);
const report = ref<AppImportSessionsReport | null>(null);

const selectedIds = computed(() =>
  Object.entries(selected.value)
    .filter(([, on]) => on)
    .map(([id]) => id),
);

async function refresh(): Promise<void> {
  loading.value = true;
  errorText.value = null;
  report.value = null;
  try {
    const res = await getKimiWebApi().listImportCandidates();
    scan.value = res;
    const next: Record<string, boolean> = {};
    for (const c of res.candidates) next[c.sessionId] = true;
    selected.value = next;
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function runImport(sessionIds?: string[]): Promise<void> {
  importing.value = true;
  errorText.value = null;
  try {
    const res = await getKimiWebApi().importSessions(
      sessionIds ? { sessionIds } : undefined,
    );
    report.value = res;
    if (res.imported.length > 0) emit('imported');
    await refreshCandidateOnly();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    importing.value = false;
  }
}

async function refreshCandidateOnly(): Promise<void> {
  try {
    scan.value = await getKimiWebApi().listImportCandidates();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) void refresh();
  },
  { immediate: true },
);
</script>

<template>
  <Dialog :open="open" :title="t('settings.toolsDialogs.importSessionsTitle')" @close="emit('close')">
    <div class="imp-dialog">
      <p class="imp-dialog__hint">{{ t('settings.toolsDialogs.importSessionsHint') }}</p>
      <Banner v-if="errorText" variant="danger">{{ errorText }}</Banner>
      <Banner v-if="report" variant="info">
        {{
          t('settings.toolsDialogs.importResult', {
            imported: report.imported.length,
            empty: report.empty,
            unsupported: report.unsupported,
            failed: report.failed.length,
          })
        }}
      </Banner>

      <div v-if="loading && !scan" class="imp-dialog__loading">
        <Spinner />
        <span>{{ t('settings.toolsDialogs.importScanning') }}</span>
      </div>
      <template v-else-if="scan">
        <p class="imp-dialog__stats">
          {{
            t('settings.toolsDialogs.importStats', {
              candidates: scan.candidates.length,
              already: scan.alreadyImported,
              missing: scan.missingFolder,
            })
          }}
        </p>
        <EmptyState v-if="scan.candidates.length === 0" :title="t('settings.toolsDialogs.importEmpty')" />
        <div v-else class="imp-dialog__list">
          <div v-for="c in scan.candidates" :key="c.sessionId" class="imp-dialog__row">
            <Checkbox
              :model-value="selected[c.sessionId] === true"
              @update:model-value="(val: boolean) => (selected[c.sessionId] = val)"
            />
            <div class="imp-dialog__info">
              <div class="imp-dialog__head">
                <Badge>{{ c.source }}</Badge>
                <span class="imp-dialog__id">{{ c.sessionId }}</span>
              </div>
              <span class="imp-dialog__cwd">{{ c.cwd }}</span>
            </div>
          </div>
        </div>
      </template>
    </div>
    <template #foot>
      <Button variant="secondary" size="sm" :disabled="loading || importing" @click="refresh">
        {{ t('settings.toolsDialogs.refresh') }}
      </Button>
      <Button
        v-if="scan && scan.candidates.length > 0"
        variant="primary"
        size="sm"
        :disabled="importing || selectedIds.length === 0"
        @click="runImport(selectedIds)"
      >
        {{ t('settings.toolsDialogs.importSelected', { count: selectedIds.length }) }}
      </Button>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.imp-dialog { display: flex; flex-direction: column; gap: var(--space-3); min-width: 460px; }
.imp-dialog__hint { margin: 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.imp-dialog__loading { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-4); }
.imp-dialog__stats { margin: 0; font-size: var(--text-xs); color: var(--color-text-muted); }
.imp-dialog__list { display: flex; flex-direction: column; gap: var(--space-2); max-height: 320px; overflow-y: auto; }
.imp-dialog__row { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.imp-dialog__info { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.imp-dialog__head { display: flex; align-items: center; gap: var(--space-2); }
.imp-dialog__id { font-size: var(--text-sm); font-weight: var(--weight-medium); }
.imp-dialog__cwd { font-size: var(--text-xs); color: var(--color-text-muted); overflow-wrap: anywhere; }
</style>
