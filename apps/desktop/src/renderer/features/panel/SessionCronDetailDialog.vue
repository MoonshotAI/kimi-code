<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppCronJob } from '../../core/api';
import { copyTextToClipboard, formatZonedDateTime, humanizeCronSchedule } from '../../core/lib';
import { Badge, Button, Dialog, Textarea } from '../../ui';

const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

interface DetailFieldRow {
  key: string;
  label: string;
  value: string;
  mono?: boolean;
  badge?: string;
}

const props = withDefaults(defineProps<{
  job: AppCronJob | null;
  busy?: boolean;
}>(), {
  busy: false,
});

const emit = defineEmits<{
  close: [];
  delete: [job: AppCronJob];
}>();

const { t, locale } = useI18n();
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

watch(
  () => props.job?.id,
  () => {
    copied.value = false;
    clearTimeout(copiedTimer);
    copiedTimer = undefined;
  },
);

onBeforeUnmount(() => {
  clearTimeout(copiedTimer);
});

function formatTime(value: string | null, fallback: string): string {
  return value === null ? fallback : formatZonedDateTime(locale.value, value);
}

const rows = computed<DetailFieldRow[]>(() => {
  const job = props.job;
  if (job === null) return [];
  const schedule = humanizeCronSchedule(t, job.cron, job.recurring) ?? '';
  const items: DetailFieldRow[] = [];
  if (schedule !== '') {
    items.push({ key: 'schedule', label: t('tools.cron.field.schedule'), value: schedule });
  }
  items.push(
    { key: 'cron', label: t('tools.cron.field.cron'), value: job.cron, mono: true },
    {
      key: 'recurring',
      label: t('tools.cron.field.recurring'),
      value: t(job.recurring ? 'tools.cron.recurring.yes' : 'tools.cron.recurring.no'),
      badge: job.stale ? t('conversation.cron.finalDelivery') : undefined,
    },
    {
      key: 'nextRun',
      label: t('header.sessionInfoCron.nextRun'),
      value: formatTime(job.nextFireAt, '—'),
    },
    {
      key: 'lastRun',
      label: t('header.sessionInfoCron.lastRun'),
      value: formatTime(job.lastFiredAt, t('header.sessionInfoCron.neverRun')),
    },
  );
  if (job.recurring) {
    const expiresAt = new Date(Date.parse(job.createdAt) + STALE_AFTER_MS).toISOString();
    items.push({
      key: 'expiresAt',
      label: t('header.sessionInfoCron.expiresAt'),
      value: formatZonedDateTime(locale.value, expiresAt),
    });
  }
  items.push({ key: 'id', label: t('tools.cron.field.id'), value: job.id, mono: true });
  return items;
});

function onOpenChange(open: boolean): void {
  if (!open) emit('close');
}

async function onCopy(): Promise<void> {
  if (props.job === null) return;
  if (!(await copyTextToClipboard(props.job.prompt))) return;
  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1500);
}
</script>

<template>
  <Dialog
    :open="job !== null"
    :title="t('header.sessionInfoCron.detailTitle')"
    size="md"
    panel-class="sicron-detail-dialog"
    initial-focus="[data-test='cron-detail-close']"
    @update:open="onOpenChange"
  >
    <div v-if="job !== null" class="sicron-detail">
      <dl class="sicron-detail__fields">
        <template v-for="row in rows" :key="row.key">
          <dt>{{ row.label }}</dt>
          <dd :class="{ 'is-mono': row.mono }">
            <span>{{ row.value }}</span>
            <Badge v-if="row.badge" size="sm" tone="warning">{{ row.badge }}</Badge>
          </dd>
        </template>
      </dl>

      <div class="sicron-detail__prompt-box">
        <div class="sicron-detail__prompt-label">{{ t('tools.cron.field.prompt') }}</div>
        <Textarea
          :model-value="job.prompt"
          class="sicron-detail__prompt"
          size="sm"
          :rows="8"
          :resize="false"
          readonly
          :aria-label="t('tools.cron.field.prompt')"
        />
      </div>
    </div>

    <template #foot>
      <div v-if="job !== null" class="sicron-detail__foot">
        <Button
          class="sicron-detail__delete"
          variant="secondary"
          danger
          icon="trash"
          :disabled="busy"
          data-test="cron-detail-delete"
          @click="emit('delete', job)"
        >
          {{ t('header.sessionInfoCron.deleteLabel') }}
        </Button>
        <Button
          variant="secondary"
          :icon="copied ? 'check' : 'copy'"
          data-test="cron-detail-copy"
          @click="onCopy"
        >
          {{ copied ? t('header.copied') : t('common.copy') }}
        </Button>
        <Button
          variant="primary"
          data-test="cron-detail-close"
          @click="emit('close')"
        >
          {{ t('common.close') }}
        </Button>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.sicron-detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.sicron-detail__fields {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: var(--space-1-5) var(--space-4);
  margin: 0;
  font-size: var(--text-sm);
  line-height: 20px;
}
.sicron-detail__fields dt {
  color: var(--color-text-muted);
}
.sicron-detail__fields dd {
  margin: 0;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1-5);
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.sicron-detail__fields dd.is-mono {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}
.sicron-detail__prompt-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}
.sicron-detail__prompt-label {
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
}
.sicron-detail__prompt {
  max-height: min(280px, 40vh);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow-x: hidden;
  overflow-y: auto;
  clip-path: inset(0 round var(--radius-md));
}
.sicron-detail__foot {
  display: flex;
  align-items: center;
  width: 100%;
  gap: var(--space-2);
}
.sicron-detail__delete {
  margin-inline-end: auto;
}
</style>
