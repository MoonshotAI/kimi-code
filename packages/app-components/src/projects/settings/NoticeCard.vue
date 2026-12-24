<script setup lang="ts">
defineProps<{ title: string }>();
</script>

<template>
  <div class="notice" role="status">
    <svg class="mark" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
      <circle cx="7" cy="7" r="7" fill="currentColor" />
      <path class="stroke" d="M5.2 5.5A1.85 1.85 0 1 1 7.7 7.2C7.2 7.4 7 7.65 7 8.15" fill="none" stroke-width="1.3" stroke-linecap="round" />
      <circle class="dot" cx="7" cy="10.35" r=".85" />
    </svg>
    <div class="text">
      <b>{{ title }}</b>
      <p v-if="$slots.default"><slot /></p>
    </div>
    <div class="action"><slot name="action" /></div>
  </div>
</template>

<style scoped>
.notice { display: flex; align-items: flex-start; gap: 10px; margin-bottom: var(--space-2); padding: 13px 14px 13px var(--space-4); border: var(--p-hairline) solid var(--color-text-quaternary); border-radius: var(--radius-2xl); background: var(--color-composer-bg); box-shadow: var(--shadow-input); font-family: var(--font-ui); font-size: var(--text-base); line-height: 21px; color: var(--color-text); }
.mark { flex: none; margin-top: 3.5px; color: var(--color-warning); }
.mark .stroke { stroke: var(--color-bg); }
.mark .dot { fill: var(--color-bg); }
.text { flex: 1; min-width: 0; }
.text b { font-weight: var(--weight-medium); }
.text p { margin: 0; font-size: var(--text-sm); line-height: 20px; color: var(--color-text-muted); overflow-wrap: anywhere; }
.action { flex: none; align-self: center; }
</style>
