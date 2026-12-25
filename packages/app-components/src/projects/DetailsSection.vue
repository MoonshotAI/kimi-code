<script setup lang="ts">
import { ref, useId, watch } from 'vue';
import { Icon } from '@moonshot-ai/app-ui';
import FoldBody from './FoldBody.vue';

const props = defineProps<{ title: string; count?: number; folded?: boolean }>();
const emit = defineEmits<{ toggle: [] }>();
defineSlots<{ default?: () => unknown; tools?: () => unknown; action?: () => unknown; after?: () => unknown }>();

const bodyId = useId();
const toggledAt = ref<number>();
// The header keeps its open corners until the body has folded away.
const shut = ref(props.folded === true);
watch(() => props.folded, (folded) => { if (folded !== true) shut.value = false; });

function toggle(): void {
  toggledAt.value = performance.now();
  emit('toggle');
}
</script>

<template>
  <section class="ds" :class="{ 'is-folded': folded, 'is-shut': shut }" :aria-label="title" data-figure-area>
    <div class="ds-head">
      <h3 class="ds-title">
        <button type="button" class="ds-fold" :aria-expanded="!folded" :aria-controls="bodyId" @click="toggle">
          <span>{{ `${title} ` }}</span>
          <span v-if="count" class="ds-count">{{ count }}</span>
          <Icon class="ds-chevron" name="chevron-right" size="sm" />
        </button>
      </h3>
      <span v-if="$slots.tools" class="ds-tools" :inert="folded || undefined"><slot name="tools" /></span>
      <slot name="action" />
    </div>
    <FoldBody :id="bodyId" :open="!folded" :toggled-at="toggledAt" @settled="shut = !$event">
      <div class="ds-body"><slot /></div>
    </FoldBody>
    <slot name="after" />
  </section>
</template>

<style scoped>
.ds {
  --ds-surface: color-mix(in srgb, var(--color-text-strong) 3%, var(--color-bg));
  --figure-behind: var(--ds-surface);
  position: relative;
  isolation: isolate;
  flex: none;
  padding: 0 12px;
  border-radius: var(--radius-lg);
  background: var(--ds-surface);
  font-size: var(--text-sm);
}
.ds-head {
  position: sticky;
  top: 0;
  z-index: calc(var(--z-raised) + 1);
  display: flex;
  align-items: center;
  gap: 4px;
  height: 40px;
  margin: 0 -12px;
  padding: 0 7px 0 12px;
  background: var(--color-bg);
  box-shadow: 0 -8px 0 var(--color-bg);
}
.ds-head::before {
  content: '';
  position: absolute;
  z-index: -1;
  inset: 0;
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  background: var(--ds-surface);
}
.is-shut > .ds-head,
.is-shut > .ds-head::before { border-radius: var(--radius-lg); }
.ds-title { flex: 1; min-width: 0; align-self: stretch; margin: 0; font-size: var(--text-base); font-weight: var(--weight-medium); line-height: 20px; }
.ds-fold {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.ds-fold:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -4px; }
.ds-count { color: var(--color-text-muted); font-size: var(--text-sm); font-weight: var(--weight-regular); font-variant-numeric: tabular-nums; }
.ds-chevron {
  width: 12px;
  height: 12px;
  margin-left: -2px;
  color: var(--color-text-faint);
  opacity: 0;
  transform: rotate(90deg);
  transition: transform var(--duration-base) var(--ease-out), opacity var(--duration-fast);
}
.is-folded .ds-chevron { opacity: 1; transform: none; }
.ds-tools { flex: none; display: flex; opacity: 0; transition: opacity var(--duration-fast); }
.ds:is(:hover, :focus-within) :is(.ds-tools, .ds-chevron) { opacity: 1; }
.ds-body { padding-bottom: 12px; }
@media (hover: none) {
  .ds :is(.ds-tools, .ds-chevron) { opacity: 1; }
}
.ds.is-folded .ds-tools { opacity: 0; pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
  .ds-chevron,
  .ds-tools { transition: none; }
}
</style>
