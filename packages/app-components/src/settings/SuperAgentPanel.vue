<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isDaemonApiError,
  type AppSuperAgentHealth,
  type AppSuperAgentPolicy,
  type AppSuperAgentSource,
  type AppSuperAgentStatus,
  type AppSuperAgentTicket,
} from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { configStore } from '@moonshot-ai/app-client/stores';
import { Banner, Badge, Button, EmptyState, Input, Select, Spinner } from '@moonshot-ai/app-ui';

const formatErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const { t } = useI18n();
const config = configStore();

const loading = ref(false);
const unavailable = ref(false);
const errorText = ref<string | null>(null);
const status = ref<AppSuperAgentStatus | null>(null);
const health = ref<AppSuperAgentHealth | null>(null);
const policy = ref<AppSuperAgentPolicy | null>(null);
const tickets = ref<AppSuperAgentTicket[]>([]);
const sources = ref<AppSuperAgentSource[]>([]);
const answers = ref<Record<string, string>>({});
const busyId = ref<string | null>(null);

const acceptOptions = [
  { value: 'off', label: 'off' },
  { value: 'observe', label: 'observe' },
  { value: 'auto', label: 'auto' },
];

const isPaused = computed(() => status.value?.paused === true);

async function refresh(): Promise<void> {
  loading.value = true;
  errorText.value = null;
  unavailable.value = false;
  const api = getKimiWebApi();
  try {
    const [st, hl, pl, tk, sr] = await Promise.all([
      api.getSuperAgentStatus(),
      api.getSuperAgentHealth(),
      api.getSuperAgentPolicy(),
      api.listSuperAgentTickets({ limit: 50 }),
      api.listSuperAgentSources(),
    ]);
    status.value = st;
    health.value = hl;
    policy.value = pl;
    tickets.value = tk;
    sources.value = sr;
  } catch (error) {
    if (isDaemonApiError(error) && error.code === 40423) {
      unavailable.value = true;
    } else {
      errorText.value = formatErrorMessage(error);
    }
  } finally {
    loading.value = false;
  }
}

async function enableSuperAgentFlag(): Promise<void> {
  await config.setExperimentalFlag('superagent', true);
  await refresh();
}

async function togglePause(): Promise<void> {
  const api = getKimiWebApi();
  if (isPaused.value) await api.resumeSuperAgent();
  else await api.pauseSuperAgent();
  await refresh();
}

async function changeAcceptMode(mode: string): Promise<void> {
  await getKimiWebApi().updateSuperAgentPolicy({ accept_mode: mode });
  await refresh();
}

async function resetPolicy(): Promise<void> {
  await getKimiWebApi().resetSuperAgentPolicy();
  await refresh();
}

async function pollSource(id: string): Promise<void> {
  busyId.value = id;
  try {
    await getKimiWebApi().pollSuperAgentSource(id);
    await refresh();
  } finally {
    busyId.value = null;
  }
}

async function runTicket(
  id: string,
  action: 'stop' | 'retry' | 'resume' | 'answer',
): Promise<void> {
  busyId.value = id;
  try {
    const answer = answers.value[id]?.trim();
    await getKimiWebApi().runSuperAgentTicketAction(
      id,
      action,
      action === 'answer' && answer ? { answer } : undefined,
    );
    if (action === 'answer') answers.value[id] = '';
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busyId.value = null;
  }
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <div class="sa-panel">
    <div class="sa-panel__head">
      <div>
        <h3 class="sa-panel__title">{{ t('settings.superagent.title') }}</h3>
        <p class="sa-panel__subtitle">{{ t('settings.superagent.subtitle') }}</p>
      </div>
      <div class="sa-panel__actions">
        <Button v-if="!unavailable && status" variant="secondary" size="sm" @click="togglePause">
          {{ isPaused ? t('settings.superagent.resume') : t('settings.superagent.pause') }}
        </Button>
        <Button variant="secondary" size="sm" :disabled="loading" @click="refresh">
          {{ t('settings.superagent.refresh') }}
        </Button>
      </div>
    </div>

    <div v-if="unavailable" class="sa-panel__disabled">
      <Banner tone="info">{{ t('settings.superagent.disabledHint') }}</Banner>
      <Button variant="primary" size="sm" @click="enableSuperAgentFlag">
        {{ t('settings.superagent.enableFlag') }}
      </Button>
    </div>

    <template v-else>
      <Banner v-if="errorText" tone="error">{{ errorText }}</Banner>
      <div v-if="loading && !status" class="sa-panel__loading"><Spinner /></div>

      <template v-else-if="status">
        <div class="sa-panel__summary">
          <Badge>{{ isPaused ? t('settings.superagent.pausedBadge') : t('settings.superagent.runningBadge') }}</Badge>
          <Badge>open: {{ status.tickets.open }}</Badge>
          <Badge>attention: {{ status.tickets.attention }}</Badge>
          <Badge>working: {{ status.tickets.working }}</Badge>
          <div v-if="policy" class="sa-panel__policy">
            <span>{{ t('settings.superagent.acceptModeLabel') }}</span>
            <Select
              :model-value="policy.accept_mode"
              :options="acceptOptions"
              @update:model-value="changeAcceptMode"
            />
            <Button variant="secondary" size="sm" @click="resetPolicy">
              {{ t('settings.superagent.resetPolicy') }}
            </Button>
          </div>
        </div>

        <div class="sa-panel__block">
          <h4>{{ t('settings.superagent.sourcesTitle') }}</h4>
          <EmptyState v-if="sources.length === 0" :title="t('settings.superagent.noSources')" />
          <div v-for="src in sources" :key="src.id" class="sa-panel__row">
            <div>
              <strong>{{ src.id }}</strong> ({{ src.kind }})
              <span v-if="src.last_error" class="sa-panel__err">{{ src.last_error }}</span>
            </div>
            <Button size="sm" variant="secondary" :disabled="busyId === src.id" @click="pollSource(src.id)">
              {{ t('settings.superagent.pollNow') }}
            </Button>
          </div>
        </div>

        <div class="sa-panel__block">
          <h4>{{ t('settings.superagent.ticketsTitle') }}</h4>
          <EmptyState v-if="tickets.length === 0" :title="t('settings.superagent.noTickets')" />
          <div v-for="tk in tickets" :key="tk.id" class="sa-panel__ticket">
            <div class="sa-panel__row">
              <div>
                <strong>{{ tk.title }}</strong>
                <Badge>{{ tk.stage }}</Badge>
                <Badge v-if="tk.action">{{ tk.action }}</Badge>
              </div>
              <div class="sa-panel__actions">
                <Button size="sm" variant="secondary" :disabled="busyId === tk.id" @click="runTicket(tk.id, 'stop')">
                  {{ t('settings.superagent.stopTicket') }}
                </Button>
                <Button size="sm" variant="secondary" :disabled="busyId === tk.id" @click="runTicket(tk.id, 'retry')">
                  {{ t('settings.superagent.retryTicket') }}
                </Button>
                <Button size="sm" variant="secondary" :disabled="busyId === tk.id" @click="runTicket(tk.id, 'resume')">
                  {{ t('settings.superagent.resumeTicket') }}
                </Button>
              </div>
            </div>
            <p v-if="tk.latest_report?.summary" class="sa-panel__ticket-summary">{{ tk.latest_report.summary }}</p>
            <div v-if="tk.attention?.status === 'pending'" class="sa-panel__attention">
              <p>{{ tk.attention.question }}</p>
              <div class="sa-panel__answer-row">
                <Input
                  :model-value="answers[tk.id] ?? ''"
                  :placeholder="t('settings.superagent.answerPlaceholder')"
                  @update:model-value="(val: string) => (answers[tk.id] = val)"
                />
                <Button size="sm" variant="primary" :disabled="busyId === tk.id" @click="runTicket(tk.id, 'answer')">
                  {{ t('settings.superagent.answerTicket') }}
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div v-if="health && health.entries.length > 0" class="sa-panel__block">
          <h4>{{ t('settings.superagent.healthTitle') }}</h4>
          <div v-for="entry in health.entries" :key="entry.key" class="sa-panel__row">
            <span>{{ entry.key }}: {{ entry.detail }}</span>
            <Badge>{{ entry.state }}</Badge>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.sa-panel { display: flex; flex-direction: column; gap: var(--space-3); }
.sa-panel__head { display: flex; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.sa-panel__title { margin: 0; font-size: var(--text-base); font-weight: var(--weight-semibold); }
.sa-panel__subtitle { margin: var(--space-1) 0 0; font-size: var(--text-sm); color: var(--color-text-muted); }
.sa-panel__actions { display: flex; gap: var(--space-2); align-items: center; }
.sa-panel__disabled { display: flex; flex-direction: column; gap: var(--space-2); align-items: flex-start; }
.sa-panel__loading { display: flex; justify-content: center; padding: var(--space-6); }
.sa-panel__summary { display: flex; gap: var(--space-2); align-items: center; flex-wrap: wrap; }
.sa-panel__policy { display: flex; gap: var(--space-2); align-items: center; margin-left: auto; }
.sa-panel__block { display: flex; flex-direction: column; gap: var(--space-2); }
.sa-panel__block h4 { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-semibold); }
.sa-panel__row { display: flex; justify-content: space-between; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); flex-wrap: wrap; }
.sa-panel__ticket { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.sa-panel__ticket-summary { margin: 0; font-size: var(--text-xs); color: var(--color-text-muted); }
.sa-panel__attention { display: flex; flex-direction: column; gap: var(--space-1); }
.sa-panel__answer-row { display: flex; gap: var(--space-2); }
.sa-panel__err { color: var(--color-danger); margin-left: var(--space-2); font-size: var(--text-xs); }
</style>
