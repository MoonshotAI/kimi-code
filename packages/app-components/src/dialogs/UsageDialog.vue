<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { getKimiWebApi, useKimiWebClient } from '@moonshot-ai/app-client/client';
import type { AppSession, ManagedQuotaResult } from '@moonshot-ai/app-core/api';
import { formatTokens } from '@moonshot-ai/app-core/lib';
import { Banner, Button, Dialog, ProgressBar, Spinner } from '@moonshot-ai/app-ui';

const props = defineProps<{
  open: boolean;
  sessionId: string | null;
}>();

const emit = defineEmits<{
  close: [];
}>();

const { t } = useI18n();
const client = useKimiWebClient();

const loading = ref(false);
const quota = ref<ManagedQuotaResult | null>(null);
const fetchedSession = ref<AppSession | null>(null);
const session = computed(() => fetchedSession.value);

async function refresh(): Promise<void> {
  loading.value = true;
  try {
    const [nextQuota, nextSession] = await Promise.all([
      client.getUsage(),
      props.sessionId ? getKimiWebApi().getSession(props.sessionId).catch(() => null) : Promise.resolve(null),
    ]);
    quota.value = nextQuota;
    fetchedSession.value = nextSession;
  } finally {
    loading.value = false;
  }
}

function pct(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) void refresh();
  },
  { immediate: true },
);

onMounted(() => {
  if (props.open) void refresh();
});
</script>

<template>
  <Dialog :open="open" :title="t('settings.toolsDialogs.usageTitle')" @close="emit('close')">
    <div class="usage-dialog">
      <div v-if="session" class="usage-dialog__card">
        <h4>{{ t('settings.toolsDialogs.usageSessionContext') }}</h4>
        <div class="usage-dialog__kv">
          <span>Context</span>
          <strong>
            {{ formatTokens(session.usage.contextTokens) }}
            <template v-if="session.usage.contextLimit > 0">
              / {{ formatTokens(session.usage.contextLimit) }}
            </template>
          </strong>
        </div>
        <div class="usage-dialog__kv">
          <span>Input / Output</span>
          <strong>{{ formatTokens(session.usage.inputTokens) }} / {{ formatTokens(session.usage.outputTokens) }}</strong>
        </div>
        <div class="usage-dialog__kv">
          <span>Turns</span>
          <strong>{{ session.usage.turnCount }}</strong>
        </div>
      </div>

      <div class="usage-dialog__card">
        <h4>{{ t('settings.toolsDialogs.usageAccountQuota') }}</h4>
        <div v-if="loading && !quota" class="usage-dialog__loading"><Spinner /></div>
        <Banner v-else-if="!quota || quota.kind === 'error'" variant="info">
          {{ quota?.kind === 'error' ? quota.message : t('settings.toolsDialogs.usageUnavailable') }}
        </Banner>
        <div v-else class="usage-dialog__bars">
          <div v-if="quota.quota.usages.limit5h" class="usage-dialog__bar-row">
            <div class="usage-dialog__kv">
              <span>5h</span>
              <strong>{{ pct(quota.quota.usages.limit5h.usedRatio) }}%</strong>
            </div>
            <ProgressBar :value="pct(quota.quota.usages.limit5h.usedRatio)" />
          </div>
          <div v-if="quota.quota.usages.limit7d" class="usage-dialog__bar-row">
            <div class="usage-dialog__kv">
              <span>7d</span>
              <strong>{{ pct(quota.quota.usages.limit7d.usedRatio) }}%</strong>
            </div>
            <ProgressBar :value="pct(quota.quota.usages.limit7d.usedRatio)" />
          </div>
          <div v-if="quota.quota.usages.monthTotal" class="usage-dialog__bar-row">
            <div class="usage-dialog__kv">
              <span>Monthly</span>
              <strong>{{ pct(quota.quota.usages.monthTotal.usedRatio) }}%</strong>
            </div>
            <ProgressBar :value="pct(quota.quota.usages.monthTotal.usedRatio)" />
          </div>
        </div>
      </div>
    </div>
    <template #foot>
      <Button variant="secondary" size="sm" :disabled="loading" @click="refresh">
        {{ t('settings.toolsDialogs.refresh') }}
      </Button>
      <Button variant="secondary" @click="emit('close')">{{ t('settings.toolsDialogs.close') }}</Button>
    </template>
  </Dialog>
</template>

<style scoped>
.usage-dialog { display: flex; flex-direction: column; gap: var(--space-3); min-width: 380px; }
.usage-dialog__card { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.usage-dialog__card h4 { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-semibold); }
.usage-dialog__kv { display: flex; justify-content: space-between; font-size: var(--text-sm); }
.usage-dialog__loading { display: flex; justify-content: center; padding: var(--space-4); }
.usage-dialog__bars { display: flex; flex-direction: column; gap: var(--space-2); }
.usage-dialog__bar-row { display: flex; flex-direction: column; gap: var(--space-1); }
</style>
