<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppCronJob } from '../../core/api';
import { cronScheduleText } from '../../core/lib';
import { useConfirmDialog, useSessionCronActions } from '../../client/composables';
import { cronStore } from '../../client/stores/cron';
import { Icon, IconButton, ScrollArea } from '../../ui';
import SessionCronDetailDialog from './SessionCronDetailDialog.vue';

const CONFIRM_NAME_MAX_CHARS = 40;

const props = defineProps<{
  sessionId: string;
}>();

const { t } = useI18n();
const store = cronStore();
const { confirm, settle } = useConfirmDialog();
const { deleteCronJob } = useSessionCronActions();

const jobs = computed(() => (props.sessionId === '' ? [] : store.jobsOf(props.sessionId)));
const loading = computed(() => props.sessionId !== '' && store.jobsBySession[props.sessionId] === undefined);

const emptyExpanded = ref(false);
const expanded = computed(() =>
  jobs.value.length > 0 ? store.nonEmptyExpanded : emptyExpanded.value,
);

watch(
  () => [props.sessionId, jobs.value.length] as const,
  ([id, count], prev) => {
    if (prev === undefined || id !== prev[0]) {
      emptyExpanded.value = false;
      return;
    }
    const prevCount = prev[1];
    if (prevCount > 0 && count === 0 && store.nonEmptyExpanded) {
      emptyExpanded.value = true;
    } else if (prevCount === 0 && count > 0 && emptyExpanded.value) {
      emptyExpanded.value = false;
      store.setNonEmptyExpanded(true);
    }
  },
);

const actionError = ref<string | null>(null);
const selectedJobId = ref<string | null>(null);
const selectedJob = computed(() => jobs.value.find((item) => item.id === selectedJobId.value) ?? null);
const scrollAreaRef = ref<InstanceType<typeof ScrollArea> | null>(null);
const canScrollUp = ref(false);
const canScrollDown = ref(false);
let confirmPending = false;

function syncScrollHints(): void {
  const el = scrollAreaRef.value?.viewport;
  if (!el) {
    canScrollUp.value = false;
    canScrollDown.value = false;
    return;
  }
  canScrollUp.value = el.scrollTop > 1;
  canScrollDown.value = el.scrollHeight - el.clientHeight - el.scrollTop > 1;
}

watch(
  () => scrollAreaRef.value?.viewport ?? null,
  (el, _prev, onCleanup) => {
    syncScrollHints();
    if (!el) return;
    el.addEventListener('scroll', syncScrollHints, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(syncScrollHints);
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    onCleanup(() => {
      el.removeEventListener('scroll', syncScrollHints);
      ro?.disconnect();
    });
  },
  { flush: 'post' },
);

watch(
  () => jobs.value.length,
  () => syncScrollHints(),
  { flush: 'post' },
);

watch(
  () => props.sessionId,
  () => {
    selectedJobId.value = null;
    actionError.value = null;
    if (confirmPending) settle(false);
  },
);

onBeforeUnmount(() => {
  if (confirmPending) settle(false);
});

watch(selectedJob, (job) => {
  if (job === null && selectedJobId.value !== null) selectedJobId.value = null;
});

function toggleExpanded(): void {
  if (jobs.value.length > 0) {
    store.setNonEmptyExpanded(!store.nonEmptyExpanded);
  } else {
    emptyExpanded.value = !emptyExpanded.value;
  }
}

function isBusy(jobId: string): boolean {
  return props.sessionId !== '' && store.isJobBusy(props.sessionId, jobId);
}

function promptSummary(text: string): string {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') return trimmed;
  }
  return text.trim();
}

function confirmName(prompt: string): string {
  const summary = promptSummary(prompt);
  return summary.length > CONFIRM_NAME_MAX_CHARS
    ? `${summary.slice(0, CONFIRM_NAME_MAX_CHARS)}…`
    : summary;
}

function rowMeta(job: AppCronJob): string {
  if (job.stale) return t('conversation.cron.finalDelivery');
  return job.recurring ? '' : t('tools.cron.recurring.no');
}

function openDetail(jobId: string): void {
  selectedJobId.value = jobId;
}

function closeDetail(): void {
  selectedJobId.value = null;
}

async function requestDelete(job: AppCronJob): Promise<void> {
  const id = props.sessionId;
  if (id === '' || isBusy(job.id)) return;
  actionError.value = null;
  confirmPending = true;
  try {
    await confirm({
      title: t('header.sessionInfoCron.deleteConfirmTitle'),
      message: t('header.sessionInfoCron.deleteConfirmMessage', { name: confirmName(job.prompt) }),
      confirmLabel: t('header.sessionInfoCron.deleteLabel'),
      cancelLabel: t('common.cancel'),
      variant: 'danger',
      initialFocus: 'cancel',
      action: async () => {
        await deleteCronJob(id, job.id);
      },
    });
  } catch (err) {
    if (props.sessionId === id) {
      actionError.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    confirmPending = false;
  }
}
</script>

<template>
  <section class="sicron si-section" :class="{ 'is-collapsed': !expanded }" data-test="session-cron-section">
    <button class="sic-heading si-heading" type="button" :aria-expanded="expanded" @click="toggleExpanded">
      <span class="sic-title">{{ t('header.sessionInfoCron.title') }}</span>
      <span class="sic-usage">{{ jobs.length }}</span>
      <Icon class="sic-chevron" :class="{ collapsed: !expanded }" name="chevron-down" size="sm" />
    </button>

    <template v-if="expanded">
      <div v-if="actionError !== null" class="sicron-error" role="alert">{{ actionError }}</div>

      <div v-if="loading" class="sicron-empty">{{ t('header.sessionInfoCron.loading') }}</div>
      <div v-else-if="jobs.length === 0" class="sicron-empty">{{ t('header.sessionInfoCron.emptyHint') }}</div>

      <ScrollArea
        v-else
        ref="scrollAreaRef"
        class="sicron-scroll"
        :class="{ 'can-scroll-up': canScrollUp, 'can-scroll-down': canScrollDown }"
      >
        <div class="sicron-list">
          <div
            v-for="job in jobs"
            :key="job.id"
            class="sicron-row"
            :class="{ 'is-active': selectedJobId === job.id }"
            :data-job-id="job.id"
          >
            <button
              type="button"
              class="sicron-main"
              data-test="cron-open-detail"
              @click="openDetail(job.id)"
            >
              <span class="sicron-prompt">{{ promptSummary(job.prompt) }}</span>
              <span class="sicron-sub">
                <Icon :name="job.recurring ? 'calendar-schedule' : 'clock'" size="sm" />
                <span class="sicron-schedule">{{ cronScheduleText(t, job.cron, job.recurring) }}</span>
                <template v-if="rowMeta(job) !== ''">
                  <span class="sicron-sep" aria-hidden="true">·</span>
                  <span class="sicron-meta">{{ rowMeta(job) }}</span>
                </template>
              </span>
            </button>
            <span class="sicron-actions">
              <IconButton
                class="sicron-row-btn"
                size="sm"
                :label="t('header.sessionInfoCron.deleteLabel')"
                :tooltip="t('header.sessionInfoCron.deleteLabel')"
                :disabled="isBusy(job.id)"
                data-test="cron-delete"
                @click.stop="requestDelete(job)"
              >
                <Icon name="trash" />
              </IconButton>
            </span>
          </div>
        </div>
      </ScrollArea>
    </template>

    <SessionCronDetailDialog
      :job="selectedJob"
      :busy="selectedJob !== null && isBusy(selectedJob.id)"
      @close="closeDetail"
      @delete="requestDelete"
    />
  </section>
</template>

<style scoped src="../lib/session-info-heading.css"></style>
<style scoped>
.sicron-error {
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-danger);
  overflow-wrap: anywhere;
}
.sicron-empty {
  min-height: 28px;
  display: flex;
  align-items: center;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
}
.sicron-scroll {
  margin-inline: calc(-1 * var(--space-2)) calc(-1 * var(--space-4));
  --sicron-fade-top: 0px;
  --sicron-fade-bottom: 0px;
}
.sicron-scroll.can-scroll-up {
  --sicron-fade-top: 20px;
}
.sicron-scroll.can-scroll-down {
  --sicron-fade-bottom: 28px;
}
.sicron-scroll :deep(.ui-scroll-area__viewport) {
  box-sizing: border-box;
  height: auto;
  max-height: 224px;
  padding-inline-end: var(--space-2);
}
.sicron-scroll:is(.can-scroll-up, .can-scroll-down) :deep(.ui-scroll-area__viewport) {
  mask-image: linear-gradient(
    to bottom,
    transparent,
    black var(--sicron-fade-top),
    black calc(100% - var(--sicron-fade-bottom)),
    transparent
  );
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent,
    black var(--sicron-fade-top),
    black calc(100% - var(--sicron-fade-bottom)),
    transparent
  );
}
.sicron-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
}
.sicron-row {
  position: relative;
  width: 100%;
  min-width: 0;
  border-radius: var(--radius-md);
}
.sicron-row:hover {
  background: var(--color-hover);
}
.sicron-row.is-active {
  background: var(--color-selected);
}
.sicron-main {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-1-5) var(--space-2);
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  text-align: left;
  font-family: var(--font-ui);
  cursor: pointer;
}
.sicron-main:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.sicron-prompt {
  min-width: 0;
  padding-inline-end: var(--icon-button-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text);
  font-size: var(--text-xs);
  line-height: 18px;
}
.sicron-sub {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 16px;
}
.sicron-sub > .kw-icon {
  flex: none;
}
.sicron-schedule {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sicron-sep {
  flex: none;
}
.sicron-meta {
  flex: none;
  font-variant-numeric: tabular-nums;
}
.sicron-actions {
  position: absolute;
  top: 3px;
  inset-inline-end: var(--space-1);
  display: inline-flex;
  align-items: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.sicron-row:hover .sicron-actions,
.sicron-row:focus-within .sicron-actions {
  opacity: 1;
  pointer-events: auto;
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
