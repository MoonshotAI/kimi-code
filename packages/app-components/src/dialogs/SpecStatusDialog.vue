<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import type { AppSpecStatus } from '@moonshot-ai/app-core/api';
import { Banner, Button, Dialog, EmptyState, Spinner } from '@moonshot-ai/app-ui';

const props = defineProps<{
  open: boolean;
  sessionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const loading = ref(false);
const errorText = ref<string | null>(null);
const status = ref<AppSpecStatus | null>(null);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function refresh(): Promise<void> {
  if (!props.sessionId) return;
  loading.value = true;
  errorText.value = null;
  try {
    status.value = await getKimiWebApi().getSessionSpec(props.sessionId);
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function resume(): Promise<void> {
  if (!props.sessionId) return;
  loading.value = true;
  errorText.value = null;
  try {
    status.value = await getKimiWebApi().resumeSessionSpec(props.sessionId);
  } catch (error) {
    errorText.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void refresh();
  },
  { immediate: true },
);
</script>

<template>
  <Dialog :open="open" :title="t('commands.spec.panelTitle')" @close="emit('close')">
    <div class="spec-status">
      <div v-if="loading && status === null" class="spec-status__loading">
        <Spinner />
      </div>
      <Banner v-else-if="errorText !== null" variant="danger">
        {{ t('commands.spec.panelLoadFailed', { message: errorText }) }}
      </Banner>
      <EmptyState
        v-else-if="status === null || !status.active || status.spec === null"
        :title="t('commands.spec.inactive')"
      />
      <template v-else>
        <div class="spec-status__card">
          <div class="spec-status__row">
            <span>{{ t('commands.spec.panelId') }}</span>
            <strong>{{ status.spec.id }}</strong>
          </div>
          <div class="spec-status__row">
            <span>{{ t('commands.spec.panelStage') }}</span>
            <strong>{{ status.spec.stage }}</strong>
          </div>
          <div class="spec-status__row">
            <span>{{ t('commands.spec.panelProgress') }}</span>
            <strong>{{ status.spec.progress }}</strong>
          </div>
          <div class="spec-status__row">
            <span>{{ t('commands.spec.panelMissing') }}</span>
            <strong>{{ status.spec.missing.length > 0 ? status.spec.missing.join(', ') : '—' }}</strong>
          </div>
        </div>
        <div v-if="status.run !== null && status.run !== undefined" class="spec-status__card">
          <h4>{{ t('commands.spec.panelRun') }}</h4>
          <div class="spec-status__row">
            <span>{{ t('commands.spec.panelPhase') }}</span>
            <strong>
              {{ t('commands.spec.panelRunPhase', { phase: status.run.phase, round: status.run.round }) }}
            </strong>
          </div>
          <div v-if="status.run.blockedReason !== undefined" class="spec-status__row">
            <span>{{ t('commands.spec.panelBlocked') }}</span>
            <strong>{{ status.run.blockedReason }}</strong>
          </div>
          <div v-if="status.run.lastVerdict !== undefined" class="spec-status__row">
            <span>{{ t('commands.spec.panelVerdict') }}</span>
            <strong>{{ status.run.lastVerdict.reason }}</strong>
          </div>
        </div>
      </template>
    </div>
    <template #foot>
      <Button
        v-if="status?.run?.phase === 'blocked'"
        variant="primary"
        size="sm"
        :disabled="loading"
        @click="resume"
      >
        {{ t('commands.spec.panelResume') }}
      </Button>
      <Button variant="secondary" size="sm" :disabled="loading" @click="refresh">
        {{ t('commands.spec.panelRefresh') }}
      </Button>
      <Button variant="secondary" @click="emit('close')">
        {{ t('commands.spec.panelClose') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
.spec-status {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 400px;
}

.spec-status__loading {
  display: flex;
  justify-content: center;
  padding: var(--space-4);
}

.spec-status__card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.spec-status__card h4 {
  margin: 0;
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
}

.spec-status__row {
  display: flex;
  justify-content: space-between;
  gap: var(--space-3);
  font-size: var(--text-sm);
}
</style>
