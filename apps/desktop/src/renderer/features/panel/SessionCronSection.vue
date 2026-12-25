<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppCronJob } from '../../core/api';
import {
  cronScheduleText,
  formatCronShortTime,
  formatZonedDateTime,
} from '../../core/lib';
import { useSessionCronActions } from '../../client/composables';
import { cronStore } from '../../client/stores/cron';
import { Icon, IconButton, Tooltip } from '../../ui';

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_RETRY_MS = 30 * 1000;
const OVERDUE_RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 5 * 60_000, 15 * 60_000] as const;

interface OverdueRetryState {
  attempts: number;
  nextRetryAt: number | undefined;
}

const props = defineProps<{
  sessionId: string;
}>();

const { t, locale } = useI18n();
const store = cronStore();
const { loadCronJobs, deleteCronJob } = useSessionCronActions();

const jobs = computed(() => (props.sessionId === '' ? [] : store.jobsOf(props.sessionId)));
const loading = computed(() => props.sessionId !== '' && store.isLoading(props.sessionId));
const loadError = computed(() => (props.sessionId === '' ? null : store.errorOf(props.sessionId)));

const sectionRef = ref<HTMLElement | null>(null);
const actionError = ref<string | null>(null);
const confirmingDeleteId = ref<string | null>(null);
const overdueRetries = new Map<string, OverdueRetryState>();
let staleTimer: ReturnType<typeof setTimeout> | undefined;
let unmounted = false;

function clearStaleTimer(): void {
  if (staleTimer !== undefined) clearTimeout(staleTimer);
  staleTimer = undefined;
}

function overdueKey(sessionId: string, job: AppCronJob): string {
  return `${sessionId}:${job.id}:${job.createdAt}`;
}

function isOverdueRecurring(job: AppCronJob, now: number): boolean {
  if (!job.recurring || job.stale) return false;
  const createdAt = Date.parse(job.createdAt);
  return Number.isFinite(createdAt) && createdAt + STALE_AFTER_MS <= now;
}

function scheduleStaleTimer(id: string, list: readonly AppCronJob[]): void {
  clearStaleTimer();
  if (unmounted || id === '') return;
  const now = Date.now();
  let earliest: number | undefined;
  for (const job of list) {
    if (!job.recurring || job.stale) continue;
    const createdAt = Date.parse(job.createdAt);
    if (!Number.isFinite(createdAt)) continue;
    const remaining = createdAt + STALE_AFTER_MS - now;
    if (remaining <= 0) {
      if (store.isLoading(id)) continue;
      const retry = overdueRetries.get(overdueKey(id, job));
      if (retry === undefined) {
        earliest = 0;
        continue;
      }
      if (retry.nextRetryAt === undefined) continue;
      const retryIn = Math.max(0, retry.nextRetryAt - now);
      if (earliest === undefined || retryIn < earliest) earliest = retryIn;
      continue;
    }
    if (earliest === undefined || remaining < earliest) earliest = remaining;
  }
  if (earliest === undefined) return;
  staleTimer = setTimeout(
    () => {
      staleTimer = undefined;
      if (!unmounted && props.sessionId === id) void refreshOverdue(id);
    },
    Math.min(earliest + 1, 2_147_483_647),
  );
}

async function loadAndTrack(id: string, retryOnError: boolean): Promise<void> {
  const startedAt = Date.now();
  const outcome = await loadCronJobs(id);
  if (unmounted || props.sessionId !== id || outcome === 'superseded') return;
  if (outcome === 'error') {
    if (!retryOnError) return;
    clearStaleTimer();
    staleTimer = setTimeout(() => {
      staleTimer = undefined;
      if (!unmounted && props.sessionId === id) void refreshOverdue(id);
    }, STALE_RETRY_MS);
    return;
  }
  const completedAt = Date.now();
  const currentJobs = store.jobsOf(id);
  const activeOverdueKeys = new Set<string>();
  for (const job of currentJobs) {
    if (!isOverdueRecurring(job, startedAt)) continue;
    const key = overdueKey(id, job);
    activeOverdueKeys.add(key);
    const existing = overdueRetries.get(key);
    if (
      existing !== undefined &&
      (existing.nextRetryAt === undefined || startedAt < existing.nextRetryAt)
    ) {
      continue;
    }
    const attempts = (existing?.attempts ?? 0) + 1;
    const delay = OVERDUE_RETRY_DELAYS_MS[attempts - 1];
    overdueRetries.set(key, {
      attempts,
      nextRetryAt: delay === undefined ? undefined : completedAt + delay,
    });
  }
  for (const key of overdueRetries.keys()) {
    if (!activeOverdueKeys.has(key)) {
      overdueRetries.delete(key);
    }
  }
  scheduleStaleTimer(id, currentJobs);
}

async function refreshOverdue(id: string): Promise<void> {
  await loadAndTrack(id, true);
}

watch(
  () => props.sessionId,
  (id) => {
    clearStaleTimer();
    overdueRetries.clear();
    confirmingDeleteId.value = null;
    actionError.value = null;
    if (id === '') return;
    if (store.jobsBySession[id] === undefined) {
      void loadAndTrack(id, false);
    } else if (
      !store.isWsSynced(id) ||
      store.jobsOf(id).some((job) => isOverdueRecurring(job, Date.now()))
    ) {
      void refreshOverdue(id);
    }
  },
  { immediate: true },
);

watch(
  [() => props.sessionId, jobs],
  () => {
    scheduleStaleTimer(props.sessionId, jobs.value);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  unmounted = true;
  clearStaleTimer();
  overdueRetries.clear();
});

function isBusy(jobId: string): boolean {
  return props.sessionId !== '' && store.isJobBusy(props.sessionId, jobId);
}

function focusRowButton(jobId: string, action: 'delete' | 'confirm' | 'cancel'): void {
  const testId = action === 'delete' ? 'cron-delete' : `cron-${action}-delete`;
  for (const row of sectionRef.value?.querySelectorAll<HTMLElement>('[data-job-id]') ?? []) {
    if (row.dataset.jobId !== jobId) continue;
    row.querySelector<HTMLButtonElement>(`[data-test="${testId}"]`)?.focus();
    return;
  }
}

async function startDelete(jobId: string): Promise<void> {
  confirmingDeleteId.value = jobId;
  await nextTick();
  if (confirmingDeleteId.value === jobId) focusRowButton(jobId, 'cancel');
}

async function cancelDelete(jobId: string): Promise<void> {
  if (confirmingDeleteId.value !== jobId) return;
  confirmingDeleteId.value = null;
  await nextTick();
  focusRowButton(jobId, 'delete');
}

async function confirmDelete(job: AppCronJob): Promise<void> {
  const id = props.sessionId;
  if (id === '' || isBusy(job.id)) return;
  const index = jobs.value.findIndex((item) => item.id === job.id);
  const wasConfirming = confirmingDeleteId.value === job.id;
  actionError.value = null;
  try {
    await deleteCronJob(id, job.id);
    if (wasConfirming && confirmingDeleteId.value === job.id) confirmingDeleteId.value = null;
    await nextTick();
    if (wasConfirming && props.sessionId === id) {
      const next = jobs.value[Math.min(Math.max(index, 0), jobs.value.length - 1)];
      if (next !== undefined) focusRowButton(next.id, 'delete');
      else sectionRef.value?.focus();
    }
  } catch (err) {
    if (props.sessionId === id) actionError.value = err instanceof Error ? err.message : String(err);
    await nextTick();
    if (wasConfirming && props.sessionId === id) focusRowButton(job.id, 'confirm');
  }
}

function firstLine(text: string): string {
  return text.split('\n')[0] ?? '';
}

function rowMeta(job: AppCronJob): string {
  if (job.stale) return t('conversation.cron.finalDelivery');
  return job.recurring ? '' : t('tools.cron.recurring.no');
}

function rowTooltip(job: AppCronJob): string {
  const colon = locale.value.startsWith('zh') ? '：' : ': ';
  const parts = [
    job.prompt.replace(/\s+/g, ' ').trim(),
    `${t('tools.cron.field.cron')}${colon}${job.cron}`,
    `${t('header.sessionInfoCron.nextRun')}${colon}${job.nextFireAt === null ? '—' : formatCronShortTime(locale.value, job.nextFireAt)}`,
    `${t('header.sessionInfoCron.lastRun')}${colon}${job.lastFiredAt === null ? t('header.sessionInfoCron.neverRun') : formatCronShortTime(locale.value, job.lastFiredAt)}`,
  ];
  if (job.recurring) {
    const expiresAt = new Date(Date.parse(job.createdAt) + STALE_AFTER_MS).toISOString();
    parts.push(t('header.sessionInfoCron.expires', { time: formatZonedDateTime(locale.value, expiresAt) }));
  }
  return parts.filter((part) => part !== '').join(' · ');
}
</script>

<template>
  <section ref="sectionRef" class="sicron" tabindex="-1" data-test="session-cron-section">
    <div class="sicron-head">
      <span class="sicron-title">{{ t('header.sessionInfoCron.title') }}</span>
      <span v-if="jobs.length > 0" class="sicron-count">{{ jobs.length }}</span>
    </div>

    <div v-if="actionError !== null" class="sicron-error" role="alert">{{ actionError }}</div>

    <div v-if="loading && jobs.length === 0" class="sicron-empty">{{ t('header.sessionInfoCron.loading') }}</div>
    <div v-else-if="loadError !== null && jobs.length === 0" class="sicron-empty" role="alert">{{ t('header.sessionInfoCron.loadFailed') }}</div>
    <div v-else-if="jobs.length === 0" class="sicron-empty">{{ t('header.sessionInfoCron.empty') }}</div>

    <div
      v-for="job in jobs"
      :key="job.id"
      class="sicron-row"
      :class="{ confirming: confirmingDeleteId === job.id }"
      :data-job-id="job.id"
    >
      <template v-if="confirmingDeleteId === job.id">
        <Icon name="trash" size="md" />
        <span class="sicron-confirm-label">{{ t('header.sessionInfoCron.deleteConfirmHint') }}</span>
        <span class="sicron-inline-btns" @keydown.esc.stop="cancelDelete(job.id)">
          <button
            type="button"
            class="sicron-text-btn danger"
            data-test="cron-confirm-delete"
            :disabled="isBusy(job.id)"
            @click.stop="confirmDelete(job)"
          >{{ t('header.sessionInfoCron.deleteLabel') }}</button>
          <button
            type="button"
            class="sicron-text-btn"
            data-test="cron-cancel-delete"
            @click.stop="cancelDelete(job.id)"
          >{{ t('common.cancel') }}</button>
        </span>
      </template>
      <template v-else>
        <Tooltip :text="rowTooltip(job)" :max-lines="12">
          <Icon :name="job.recurring ? 'calendar-schedule' : 'clock'" size="md" />
          <span class="sicron-schedule">{{ cronScheduleText(t, job.cron, job.recurring) }}</span>
          <span class="sicron-prompt">· {{ firstLine(job.prompt) }}</span>
          <span v-if="rowMeta(job) !== ''" class="sicron-meta">{{ rowMeta(job) }}</span>
        </Tooltip>
        <span class="sicron-actions">
          <IconButton
            class="sicron-row-btn"
            size="sm"
            :label="t('header.sessionInfoCron.deleteLabel')"
            :tooltip="t('header.sessionInfoCron.deleteLabel')"
            :disabled="isBusy(job.id)"
            data-test="cron-delete"
            @click.stop="startDelete(job.id)"
          >
            <Icon name="trash" />
          </IconButton>
        </span>
      </template>
    </div>
  </section>
</template>

<style scoped>
.sicron {
  position: relative;
  min-width: 0;
  padding: var(--space-3) var(--space-4) var(--space-4);
}
.sicron:focus {
  outline: none;
}
.sicron::before {
  content: "";
  position: absolute;
  top: 0;
  right: var(--space-4);
  left: var(--space-4);
  height: var(--p-hairline);
  background: var(--color-line);
}
.sicron-head {
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
}
.sicron-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sicron-count {
  flex: none;
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}

.sicron-error {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-danger);
  overflow-wrap: anywhere;
}
.sicron-inline-btns {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}
.sicron-text-btn {
  flex: none;
  padding: 0 2px;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  cursor: pointer;
}
.sicron-text-btn:hover:not(:disabled) {
  color: var(--color-text);
}
.sicron-text-btn.danger {
  color: var(--color-danger);
  font-weight: var(--weight-medium);
}
.sicron-text-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.sicron-empty {
  min-height: 28px;
  display: flex;
  align-items: center;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}

.sicron-row {
  position: relative;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: calc(100% + var(--space-4));
  min-width: 0;
  height: 28px;
  margin: var(--space-05) calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  border-radius: var(--radius-md);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.sicron-row:hover,
.sicron-row.confirming {
  background: var(--color-hover);
}
.sicron-row .kw-icon {
  flex: none;
  color: var(--color-text-faint);
}
.sicron-schedule {
  flex: none;
  color: var(--color-text);
  white-space: nowrap;
}
.sicron-prompt {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}
.sicron-meta {
  flex: none;
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.sicron-confirm-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-danger);
}
.sicron-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  margin-right: -3px;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.sicron-row:hover .sicron-actions,
.sicron-row:focus-within .sicron-actions {
  opacity: 1;
  pointer-events: auto;
}
.sicron-row:hover .sicron-meta,
.sicron-row:focus-within .sicron-meta {
  display: none;
}
@media (hover: none) {
  .sicron-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
.sicron-row-btn {
  color: var(--color-text-muted);
}
.sicron-row-btn:hover:not(:disabled) {
  color: var(--color-text);
}
.sicron-row-btn :deep(svg) {
  width: 13px;
  height: 13px;
}
</style>
