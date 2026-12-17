<script setup lang="ts">
import { Badge, Button } from '@moonshot-ai/app-ui';
import {
  useUiPlugins,
  type PluginSessionCardTone,
  type UiPluginSessionCardEntry,
} from '@moonshot-ai/app-client/plugins';

const { sessionCards, triggerSessionCardAction } = useUiPlugins();

const BADGE_VARIANT_BY_TONE: Record<
  PluginSessionCardTone,
  'neutral' | 'info' | 'success' | 'warning' | 'danger'
> = {
  neutral: 'neutral',
  info: 'info',
  success: 'success',
  warning: 'warning',
  danger: 'danger',
};

function badgeVariant(card: UiPluginSessionCardEntry) {
  const tone = card.data?.tone ?? 'neutral';
  return BADGE_VARIANT_BY_TONE[tone] ?? 'neutral';
}

function progressWidth(ratio: number): string {
  if (!Number.isFinite(ratio)) return '0%';
  const clamped = Math.min(1, Math.max(0, ratio));
  return `${Math.round(clamped * 100)}%`;
}

function progressToneClass(tone: 'normal' | 'warning' | 'danger' | undefined): string {
  if (tone === 'warning') return 'is-warning';
  if (tone === 'danger') return 'is-danger';
  return 'is-normal';
}

function rowToneClass(tone: 'neutral' | 'warning' | 'danger' | 'success' | undefined): string {
  if (tone === 'success') return 'is-success';
  if (tone === 'warning') return 'is-warning';
  if (tone === 'danger') return 'is-danger';
  return 'is-neutral';
}
</script>

<template>
  <div v-if="sessionCards.length > 0" class="sipc">
    <section
      v-for="card in sessionCards"
      :key="card.key"
      class="sipc-card"
      :data-plugin-card="card.key"
    >
      <div class="sipc-head">
        <span class="sipc-title">{{ card.title }}</span>
        <Badge
          v-if="card.data?.badge"
          size="sm"
          :variant="badgeVariant(card)"
        >
          {{ card.data.badge }}
        </Badge>
      </div>

      <div
        v-if="card.data?.progress"
        class="sipc-progress"
        role="progressbar"
        :aria-label="card.title"
        :aria-valuemin="0"
        :aria-valuemax="100"
        :aria-valuenow="Math.round(Math.min(1, Math.max(0, card.data.progress.ratio)) * 100)"
      >
        <div
          class="sipc-progress-fill"
          :class="progressToneClass(card.data.progress.tone)"
          :style="{ width: progressWidth(card.data.progress.ratio) }"
        />
      </div>

      <dl v-if="card.data?.rows && card.data.rows.length > 0" class="sipc-rows">
        <div
          v-for="(row, index) in card.data.rows"
          :key="`${index}:${row.label}`"
          class="sipc-row"
        >
          <dt class="sipc-row-label">{{ row.label }}</dt>
          <dd class="sipc-row-value" :class="rowToneClass(row.tone)">{{ row.value }}</dd>
        </div>
      </dl>

      <p v-if="card.data?.summary" class="sipc-summary">{{ card.data.summary }}</p>

      <div v-if="card.data?.actions && card.data.actions.length > 0" class="sipc-actions">
        <Button
          v-for="action in card.data.actions"
          :key="action.id"
          size="xs"
          variant="secondary"
          @click="triggerSessionCardAction(card.pluginId, action.targetId)"
        >
          {{ action.label }}
        </Button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sipc {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4) var(--space-4);
}
.sipc::after {
  content: "";
  position: absolute;
  right: var(--space-4);
  bottom: 0;
  left: var(--space-4);
  height: var(--p-hairline);
  background: var(--color-line);
}
.sipc-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2-5) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
}
.sipc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-width: 0;
}
.sipc-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-progress {
  height: 4px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--color-line);
}
.sipc-progress-fill {
  height: 100%;
  border-radius: var(--radius-full);
  transition: width var(--duration-base) var(--ease-out);
}
.sipc-progress-fill.is-normal {
  background: var(--color-accent);
}
.sipc-progress-fill.is-warning {
  background: var(--color-warning);
}
.sipc-progress-fill.is-danger {
  background: var(--color-danger);
}
.sipc-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
}
.sipc-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-xs);
}
.sipc-row-label {
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-row-value {
  margin: 0;
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sipc-row-value.is-neutral {
  color: var(--color-text);
}
.sipc-row-value.is-success {
  color: var(--color-success);
}
.sipc-row-value.is-warning {
  color: var(--color-warning);
}
.sipc-row-value.is-danger {
  color: var(--color-danger);
}
.sipc-summary {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sipc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1-5);
}
</style>
