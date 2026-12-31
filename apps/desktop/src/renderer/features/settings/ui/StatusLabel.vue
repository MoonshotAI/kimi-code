<script lang="ts">
export type StatusLabelStatus =
  | 'connecting'
  | 'pending'
  | 'error'
  | 'success'
  | 'muted'
  | 'failed'
  | 'attention'
  | 'passed';
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { Icon, Spinner } from '../../../ui';

const props = defineProps<{
  status: StatusLabelStatus;
  label: string;
}>();

const ICONS: Partial<Record<StatusLabelStatus, { name: string; size: 'sm' | 'md' }>> = {
  failed: { name: 'exclamation', size: 'md' },
  attention: { name: 'alert-triangle', size: 'md' },
  passed: { name: 'check', size: 'sm' },
};

const icon = computed(() => ICONS[props.status]);
const isDot = computed(
  () => props.status === 'pending' || props.status === 'error' || props.status === 'success' || props.status === 'muted',
);
</script>

<template>
  <span class="status-label" :class="`status-label--${status}`">
    <span v-if="status === 'connecting'" class="status-label__lead" aria-hidden="true">
      <Spinner size="sm" />
    </span>
    <span v-else-if="isDot" class="status-label__dot" aria-hidden="true" />
    <span v-else-if="icon" class="status-label__lead" aria-hidden="true">
      <Icon :name="icon.name" :size="icon.size" />
    </span>
    <span class="status-label__text">{{ label }}</span>
  </span>
</template>

<style scoped>
.status-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 18px;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  white-space: nowrap;
  color: var(--color-text-muted);
}
.status-label__lead {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.status-label__dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-full);
  background: currentColor;
  flex: none;
}
.status-label--connecting,
.status-label--muted { color: var(--color-text-faint); }
.status-label--error,
.status-label--pending,
.status-label--success,
.status-label--muted { gap: var(--space-1-5); }
.status-label--pending .status-label__dot { color: var(--color-warning); }
.status-label--error .status-label__dot { color: var(--color-danger); }
.status-label--success .status-label__dot { color: var(--color-success); }
.status-label--muted .status-label__dot { color: var(--color-text-quaternary); }
.status-label--failed { color: var(--color-danger); }
.status-label--attention { color: var(--color-warning); }
.status-label--passed { color: var(--color-success); }
</style>
