<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  isDaemonApiError,
  type AppSuperAgentEvaluation,
  type AppSuperAgentHealth,
  type AppSuperAgentPolicy,
  type AppSuperAgentSource,
  type AppSuperAgentStatus,
  type AppSuperAgentTicket,
  type SuperAgentSocketConnection,
} from '@moonshot-ai/app-core/api';
import { getKimiWebApi } from '@moonshot-ai/app-client/client';
import { configStore } from '@moonshot-ai/app-client/stores';
import { Banner, Badge, Button, EmptyState, Input, Select, Spinner } from '@moonshot-ai/app-ui';

const formatErrorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const { t } = useI18n();
const config = configStore();

const loading = ref(false);
const unavailable = ref(false);
const justEnabledFlag = ref(false);
const errorText = ref<string | null>(null);
const status = ref<AppSuperAgentStatus | null>(null);
const health = ref<AppSuperAgentHealth | null>(null);
const policy = ref<AppSuperAgentPolicy | null>(null);
const tickets = ref<AppSuperAgentTicket[]>([]);
const sources = ref<AppSuperAgentSource[]>([]);
const evaluations = ref<AppSuperAgentEvaluation[]>([]);
const evalFilter = ref<'all' | 'would_accept'>('all');
const answers = ref<Record<string, string>>({});
const busyId = ref<string | null>(null);
let liveSocket: SuperAgentSocketConnection | null = null;
let refreshInFlight = false;

const acceptOptions = [
  { value: 'off', label: 'off' },
  { value: 'observe', label: 'observe' },
  { value: 'auto', label: 'auto' },
];

const isPaused = computed(() => status.value?.paused === true);

const superAgentFeature = computed(() =>
  config.experimentalFeatures?.find((feature) => feature.id === 'superagent'),
);

const requiresRestart = computed(
  () =>
    unavailable.value &&
    (justEnabledFlag.value ||
      (superAgentFeature.value?.enabled === true && superAgentFeature.value.active === false)),
);

function canStopTicket(tk: AppSuperAgentTicket): boolean {
  return tk.stage !== 'ended';
}

function canRetryTicket(tk: AppSuperAgentTicket): boolean {
  return (
    tk.stage === 'person' &&
    (tk.action === 'failed' || tk.action === 'blocked' || tk.action === 'delivery')
  );
}

function canResumeTicket(tk: AppSuperAgentTicket): boolean {
  return tk.stage === 'ended';
}

function canAnswerTicket(tk: AppSuperAgentTicket): boolean {
  return (answers.value[tk.id]?.trim().length ?? 0) > 0;
}

function disconnectLiveSocket(): void {
  liveSocket?.close();
  liveSocket = null;
}

function ensureLiveSocket(): void {
  if (liveSocket !== null || unavailable.value) return;
  const api = getKimiWebApi();
  if (typeof api.connectSuperAgentEvents !== 'function') return;
  liveSocket = api.connectSuperAgentEvents({
    onSnapshot: (snapshot) => {
      const current = status.value;
      if (refreshInFlight || busyId.value !== null || current === null) return;
      if (
        snapshot.status.last_event_seq !== current.last_event_seq ||
        snapshot.status.paused !== current.paused ||
        snapshot.status.accept_mode !== current.accept_mode ||
        snapshot.status.tickets.attention !== current.tickets.attention ||
        snapshot.status.tickets.working !== current.tickets.working
      ) {
        void refresh({ quiet: true });
      }
    },
    onUnavailable: () => {
      unavailable.value = true;
      disconnectLiveSocket();
    },
  });
}

async function refresh(options?: { quiet?: boolean }): Promise<void> {
  if (refreshInFlight) return;
  refreshInFlight = true;
  if (!options?.quiet) {
    loading.value = true;
    errorText.value = null;
  }
  unavailable.value = false;
  const api = getKimiWebApi();
  try {
    const [st, hl, pl, tk, sr, ev] = await Promise.all([
      api.getSuperAgentStatus(),
      api.getSuperAgentHealth(),
      api.getSuperAgentPolicy(),
      api.listSuperAgentTickets({ limit: 50 }),
      api.listSuperAgentSources(),
      api.listSuperAgentEvaluations
        ? api.listSuperAgentEvaluations({ decision: evalFilter.value, limit: 20 })
        : Promise.resolve<AppSuperAgentEvaluation[]>([]),
    ]);
    status.value = st;
    health.value = hl;
    policy.value = pl;
    tickets.value = tk;
    sources.value = sr;
    evaluations.value = ev;
    justEnabledFlag.value = false;
    ensureLiveSocket();
  } catch (error) {
    if (isDaemonApiError(error) && error.code === 40423) {
      unavailable.value = true;
      disconnectLiveSocket();
    } else {
      errorText.value = formatErrorMessage(error);
    }
  } finally {
    loading.value = false;
    refreshInFlight = false;
  }
}

async function enableSuperAgentFlag(): Promise<void> {
  errorText.value = null;
  try {
    const saved = await config.setExperimentalFlag('superagent', true);
    if (saved) justEnabledFlag.value = true;
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  }
}

async function togglePause(): Promise<void> {
  errorText.value = null;
  const api = getKimiWebApi();
  try {
    if (isPaused.value) await api.resumeSuperAgent();
    else await api.pauseSuperAgent();
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  }
}

async function changeAcceptMode(mode: string): Promise<void> {
  errorText.value = null;
  try {
    await getKimiWebApi().updateSuperAgentPolicy({ accept_mode: mode });
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  }
}

async function resetPolicy(): Promise<void> {
  errorText.value = null;
  try {
    await getKimiWebApi().resetSuperAgentPolicy();
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  }
}

async function changeEvalFilter(next: 'all' | 'would_accept'): Promise<void> {
  if (evalFilter.value === next) return;
  evalFilter.value = next;
  await refresh();
}

async function pollSource(id: string): Promise<void> {
  errorText.value = null;
  busyId.value = id;
  try {
    await getKimiWebApi().pollSuperAgentSource(id);
    await refresh();
  } catch (error) {
    errorText.value = formatErrorMessage(error);
  } finally {
    busyId.value = null;
  }
}

async function runTicket(
  tk: AppSuperAgentTicket,
  action: 'stop' | 'retry' | 'resume' | 'answer',
): Promise<void> {
  const answer = answers.value[tk.id]?.trim();
  if (action === 'answer' && !answer) return;
  errorText.value = null;
  busyId.value = tk.id;
  try {
    const res = await getKimiWebApi().runSuperAgentTicketAction(
      tk.id,
      action,
      action === 'answer' && answer
        ? { answer, ...(tk.attention?.id ? { attention_id: tk.attention.id } : {}) }
        : undefined,
    );
    if (!res.applied) {
      errorText.value = t('settings.superagent.actionNotApplied');
    } else if (action === 'answer') {
      answers.value[tk.id] = '';
    }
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

onUnmounted(() => {
  disconnectLiveSocket();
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
        <Button variant="secondary" size="sm" :disabled="loading" @click="refresh()">
          {{ t('settings.superagent.refresh') }}
        </Button>
      </div>
    </div>

    <div v-if="unavailable" class="sa-panel__disabled">
      <Banner v-if="errorText" tone="error">{{ errorText }}</Banner>
      <Banner v-if="requiresRestart" tone="warning">{{ t('settings.superagent.restartHint') }}</Banner>
      <template v-else>
        <Banner tone="info">{{ t('settings.superagent.disabledHint') }}</Banner>
        <Button variant="primary" size="sm" @click="enableSuperAgentFlag">
          {{ t('settings.superagent.enableFlag') }}
        </Button>
      </template>
    </div>

    <template v-else>
      <Banner v-if="errorText" tone="error">{{ errorText }}</Banner>
      <div v-if="loading && !status" class="sa-panel__loading"><Spinner /></div>

      <template v-else-if="status">
        <Banner
          v-if="status.setup && !status.setup.ready && status.setup.problems.length > 0"
          tone="warning"
        >
          <div class="sa-panel__setup-list">
            <strong>{{ t('settings.superagent.setupProblemsTitle') }}</strong>
            <div v-for="problem in status.setup.problems" :key="problem.code" class="sa-panel__setup-item">
              <code>{{ problem.setting }}</code>: {{ problem.detail }}
            </div>
          </div>
        </Banner>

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
                <Button
                  v-if="canStopTicket(tk)"
                  size="sm"
                  variant="secondary"
                  :disabled="busyId === tk.id"
                  @click="runTicket(tk, 'stop')"
                >
                  {{ t('settings.superagent.stopTicket') }}
                </Button>
                <Button
                  v-if="canRetryTicket(tk)"
                  size="sm"
                  variant="secondary"
                  :disabled="busyId === tk.id"
                  @click="runTicket(tk, 'retry')"
                >
                  {{ t('settings.superagent.retryTicket') }}
                </Button>
                <Button
                  v-if="canResumeTicket(tk)"
                  size="sm"
                  variant="secondary"
                  :disabled="busyId === tk.id"
                  @click="runTicket(tk, 'resume')"
                >
                  {{ t('settings.superagent.resumeTicket') }}
                </Button>
              </div>
            </div>
            <p v-if="tk.latest_report?.summary" class="sa-panel__ticket-summary">{{ tk.latest_report.summary }}</p>
            <p v-if="tk.delivery_error" class="sa-panel__err">
              {{ t('settings.superagent.deliveryErrorLabel') }}: {{ tk.delivery_error }}
            </p>
            <p v-if="tk.ended?.reason" class="sa-panel__ticket-summary">
              {{ t('settings.superagent.endedReasonLabel') }} ({{ tk.ended.outcome }}): {{ tk.ended.reason }}
            </p>
            <div v-if="tk.attention?.status === 'pending'" class="sa-panel__attention">
              <p>{{ tk.attention.question }}</p>
              <div class="sa-panel__answer-row">
                <Input
                  :model-value="answers[tk.id] ?? ''"
                  :placeholder="t('settings.superagent.answerPlaceholder')"
                  @update:model-value="(val: string) => (answers[tk.id] = val)"
                />
                <Button
                  size="sm"
                  variant="primary"
                  :disabled="busyId === tk.id || !canAnswerTicket(tk)"
                  @click="runTicket(tk, 'answer')"
                >
                  {{ t('settings.superagent.answerTicket') }}
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div class="sa-panel__block">
          <div class="sa-panel__block-head">
            <h4>{{ t('settings.superagent.evaluationsTitle') }}</h4>
            <div class="sa-panel__actions">
              <Button
                size="sm"
                :variant="evalFilter === 'all' ? 'primary' : 'secondary'"
                @click="changeEvalFilter('all')"
              >
                {{ t('settings.superagent.evaluationFilterAll') }}
              </Button>
              <Button
                size="sm"
                :variant="evalFilter === 'would_accept' ? 'primary' : 'secondary'"
                @click="changeEvalFilter('would_accept')"
              >
                {{ t('settings.superagent.evaluationFilterWouldAccept') }}
              </Button>
            </div>
          </div>
          <EmptyState v-if="evaluations.length === 0" :title="t('settings.superagent.noEvaluations')" />
          <div v-for="ev in evaluations" :key="ev.id" class="sa-panel__row">
            <div>
              <strong>{{ ev.decision?.title ?? ev.thread_key }}</strong>
              <Badge>{{ ev.decision?.kind ?? ev.state }}</Badge>
              <Badge v-if="ev.decision?.would_accept">{{ t('settings.superagent.wouldAcceptBadge') }}</Badge>
              <p v-if="ev.decision?.reason" class="sa-panel__ticket-summary">{{ ev.decision.reason }}</p>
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
.sa-panel__block-head { display: flex; justify-content: space-between; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
.sa-panel__setup-list { display: flex; flex-direction: column; gap: var(--space-1); }
.sa-panel__setup-item { font-size: var(--text-xs); }
.sa-panel__row { display: flex; justify-content: space-between; align-items: center; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); flex-wrap: wrap; }
.sa-panel__ticket { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--color-border); border-radius: var(--radius-md); }
.sa-panel__ticket-summary { margin: 0; font-size: var(--text-xs); color: var(--color-text-muted); }
.sa-panel__attention { display: flex; flex-direction: column; gap: var(--space-1); }
.sa-panel__answer-row { display: flex; gap: var(--space-2); }
.sa-panel__err { color: var(--color-danger); margin: 0; font-size: var(--text-xs); }
</style>
