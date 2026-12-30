<script setup lang="ts">
defineProps<{ label: string; hint?: string; dim?: boolean; top?: boolean }>();
</script>

<template>
  <div class="row" :class="{ 'is-dim': dim, 'is-top': top }">
    <span v-if="$slots.lead" class="lead"><slot name="lead" /></span>
    <span class="label">
      <span>{{ label }}</span>
      <span v-if="hint" class="ps-hint">{{ hint }}</span>
    </span>
    <span v-if="$slots.default" class="control"><slot /></span>
  </div>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 52px; padding: 10px var(--space-4); }
.label { display: flex; flex-direction: column; gap: 1px; min-width: 0; font-size: var(--text-sm); font-weight: var(--weight-option-label); line-height: 20px; color: var(--color-text); }
.lead { flex: none; display: flex; color: var(--color-text-muted); }
.lead + .label { flex: 1; }
.control { flex: none; display: flex; align-items: center; gap: var(--space-2); }
.is-top { align-items: flex-start; }
.is-top .label { padding-top: 6px; }
.is-dim .label { opacity: 0.45; }
@media (max-width: 640px) {
  .row { flex-wrap: wrap; }
  .control { max-width: 100%; }
}
</style>
