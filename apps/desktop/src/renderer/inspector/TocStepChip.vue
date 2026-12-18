<script setup lang="ts">
import type { SessionContextExchangeSummary } from '@moonshot-ai/app-core/api';
import { formatSignedTokens, type TocStepEntry } from './contextProfilerHelpers';

const props = defineProps<{
  step: TocStepEntry;
  selectedId: string;
  showDelta?: boolean;
}>();

const emit = defineEmits<{
  hover: [id: string];
  unhover: [id: string];
  select: [ex: SessionContextExchangeSummary];
}>();

function handleFocus(event: FocusEvent): void {
  if ((event.currentTarget as HTMLElement | null)?.matches(':focus-visible')) emit('hover', props.step.ex.id);
}
</script>

<template>
  <button
    type="button"
    class="toc-req-chip"
    :class="{ 'is-selected': step.ex.id === selectedId, 'is-warn': step.hasCacheBreak }"
    :data-exchange-id="step.ex.id"
    :aria-pressed="step.ex.id === selectedId"
    :aria-label="step.label"
    @mouseenter="emit('hover', step.ex.id)"
    @mouseleave="emit('unhover', step.ex.id)"
    @focus="handleFocus"
    @blur="emit('unhover', step.ex.id)"
    @click="emit('select', step.ex)"
  >
    <template v-if="showDelta">
      <span>{{ step.shortTag }}</span>
      <span v-if="step.deltaTokens !== 0" class="toc-req-delta">
        {{ formatSignedTokens(step.deltaTokens) }}
      </span>
    </template>
    <template v-else>{{ step.shortTag }}</template>
  </button>
</template>

<style scoped>
.toc-req-delta {
  font-size: 10px;
  color: var(--color-text-muted);
}
</style>
