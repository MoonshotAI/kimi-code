<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isDaemonApiError,
  type AppOperationRecord,
} from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { Badge, Banner, Button, Dialog, EmptyState, Spinner } from '@moonshot-ai/app-ui';

const formatErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const props = defineProps<{
  open: boolean;
  sessionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const operations = ref<AppOperationRecord[]>([]);
const loading = ref(false);
const busy = ref(false);
const disabled = ref(false);
const errorText = ref<string | null>(null);

async function refresh(): Promise<void> {
  if (!props.sessionId) return;
  loading.value = true;
  errorText.value = null;
  disabled.value = false;
  try {
    operations.value = await getKimiWebApi().listSessionOperations(props.sessionId, 50);
  } catch (error) {
    if (isDaemonApiError(error) && error.code === 40951 && error.message.includes('disabled')) {
      disabled.value = true;
    } else {
      errorText.value = formatErrorMessage(error);
    }
  } finally {
    loading.value = false;
  }
}

async function runUndo(): Promise<void> {
  if (!props.sessionId) return;
  busy.value = true;
  errorText.value = null;
  try {
    await getKimiWebApi().undoSessionOperation(props.sessionId);
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busy.value = false;
  }
}

async function runRedo(): Promise<void> {
  if (!props.sessionId) return;
  busy.value = true;
  errorText.value = null;
  try {
    await getKimiWebApi().redoSessionOperation(props.sessionId);
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busy.value = false;
  }
}

async function runRestore(id: string): Promise<void> {
  if (!props.sessionId) return;
  busy.value = true;
  errorText.value = null;
  try {
    await getKimiWebApi().restoreSessionOperation(props.sessionId, id);
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busy.value = false;
  }
}

watch(
  () => [props.open, props.sessionId] as const,
  ([isOpen]) => {
    if (isOpen) void refresh();
  },
  { immediate: true },
);

onMounted(() => {
  if (props.open) void refresh();
});
</script>

<template>
  <Dialog :open="open" :title="t('settings.toolsDialogs.operationLogTitle')" @close="emit('close')">
    <div class="op-dialog">
      <div class="op-dialog__actions">
        <Button size="sm" variant="secondary" :disabled="busy || disabled" @click="runUndo">
          {{ t('settings.toolsDialogs.undoLatest') }}
        </Button>
        <Button size="sm" variant="secondary" :disabled="busy || disabled" @click="runRedo">
          {{ t('settings.toolsDialogs.redoLatest') }}
        </Button>
        <Button size="sm" variant="secondary" :disabled="loading" @click="refresh">
          {{ t('settings.toolsDialogs.refresh') }}
        </Button>
      </div>

      <Banner v-if="disabled" variant="info">{{ t('settings.toolsDialogs.operationLogDisabled') }}</Banner>
      <Banner v-else-if="errorText" variant="danger">{{ errorText }}</Banner>

      <div v-if="loading && operations.length === 0" class="op-dialog__loading"><Spinner /></div>
      <EmptyState
        v-else-if="!disabled && operations.length === 0"
        :title="t('settings.toolsDialogs.operationLogEmpty')"
      />
      <div v-else class="op-dialog__list">
        <div v-for="op in operations" :key="op.id" class="op-dialog__row">
          <div class="op-dialog__info">
            <div class="op-dialog__head">
              <Badge>{{ op.kind }}</Badge>
              <span class="op-dialog__desc">{{ op.description }}</span>
            </div>
            <span class="op-dialog__meta">{{ op.id }} · {{ op.at }}</span>
          </div>
          <Button size="sm" variant="secondary" :disabled="busy" @click="runRestore(op.id)">
            {{ t('settings.toolsDialogs.restoreHere') }}
          </Button>
        </div>
      </div>
    </div>
    <template #foot>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.op-dialog { display: flex; flex-direction: column; gap: var(--space-3); min-width: 420px; }
.op-dialog__actions { display: flex; gap: var(--space-2); }
.op-dialog__loading { display: flex; justify-content: center; padding: var(--space-6); }
.op-dialog__list { display: flex; flex-direction: column; gap: var(--space-2); max-height: 380px; overflow-y: auto; }
.op-dialog__row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.op-dialog__info { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
.op-dialog__head { display: flex; align-items: center; gap: var(--space-2); }
.op-dialog__desc { font-size: var(--text-sm); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.op-dialog__meta { font-size: var(--text-xs); color: var(--color-text-muted); }
</style>
