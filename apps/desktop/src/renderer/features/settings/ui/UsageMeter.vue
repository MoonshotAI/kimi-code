<script lang="ts">
export interface UsageMeterSegment {
  label: string;
  ratio: number;
  tone?: 'primary' | 'accent';
  tooltip?: string;
}
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { Tooltip } from '../../../ui';

const props = withDefaults(
  defineProps<{
    ratio?: number;
    segments?: UsageMeterSegment[];
    valueText: string;
    label?: string;
  }>(),
  {
    ratio: 0,
    segments: () => [],
  },
);

function clampRatio(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

const isSplit = computed(() => props.segments.length > 0);

const parts = computed(() => {
  const source = isSplit.value
    ? props.segments.map((segment) => ({
        label: segment.label,
        tone: segment.tone ?? 'accent',
        tooltip: segment.tooltip,
        ratio: clampRatio(segment.ratio),
      }))
    : [{ label: '', tone: 'accent' as const, tooltip: undefined, ratio: clampRatio(props.ratio) }];
  const total = source.reduce((sum, item) => sum + item.ratio, 0);
  const scale = total > 1 ? 1 / total : 1;
  return source.map((item, index) => ({
    ...item,
    key: `${index}-${item.label}`,
    width: `${Number((item.ratio * scale * 100).toFixed(4))}%`,
  }));
});

const fills = computed(() => parts.value.filter((part) => part.ratio > 0));

const percent = computed(() => {
  const total = parts.value.reduce((sum, part) => sum + part.ratio, 0);
  return Math.round(Math.min(1, total) * 100);
});
</script>

<template>
  <div class="usage-meter">
    <div class="usage-meter__bar">
      <div
        class="usage-meter__track"
        role="progressbar"
        :aria-label="label"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="percent"
        :aria-valuetext="valueText"
      >
        <template v-for="fill in fills" :key="fill.key">
          <Tooltip v-if="fill.tooltip" :text="fill.tooltip">
            <span class="usage-meter__segment" :class="`is-${fill.tone}`" :style="{ width: fill.width }" />
          </Tooltip>
          <span v-else class="usage-meter__segment" :class="`is-${fill.tone}`" :style="{ width: fill.width }" />
        </template>
      </div>
      <span class="usage-meter__value">{{ valueText }}</span>
    </div>
    <div v-if="isSplit" class="usage-meter__legend">
      <span v-for="part in parts" :key="part.key" class="usage-meter__legend-item">
        <span class="usage-meter__swatch" :class="`is-${part.tone}`" aria-hidden="true" />
        {{ part.label }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.usage-meter {
  display: flex;
  flex-direction: column;
  font-family: var(--font-ui);
}
.usage-meter__bar {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  height: 20px;
}
.usage-meter__track {
  display: flex;
  gap: var(--space-05);
  width: 160px;
  height: 6px;
  flex: none;
  border-radius: 2px;
  background: var(--color-fill-2);
  overflow: hidden;
}
.usage-meter__segment {
  display: block;
  height: 100%;
  border-radius: 2px;
}
.usage-meter__segment.is-accent,
.usage-meter__swatch.is-accent { background: var(--color-accent); }
.usage-meter__segment.is-primary,
.usage-meter__swatch.is-primary { background: var(--color-text); }
.usage-meter__value {
  width: 120px;
  flex: none;
  text-align: right;
  white-space: nowrap;
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
  color: var(--color-text);
  font-variant-numeric: tabular-nums;
}
.usage-meter__legend {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  height: 18px;
  font-size: var(--text-xs);
  line-height: calc(18px * var(--ui-density));
  color: var(--color-text-muted);
}
.usage-meter__legend-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
.usage-meter__swatch {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: var(--radius-context-segment);
}
</style>
