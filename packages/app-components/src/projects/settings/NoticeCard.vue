<script setup lang="ts">
import { Icon } from '@moonshot-ai/app-ui';

defineProps<{ title: string }>();
</script>

<template>
  <div class="notice" role="status">
    <span class="mark"><Icon name="help-circle" size="md" /></span>
    <div class="text">
      <b>{{ title }}</b>
      <p v-if="$slots.default"><slot /></p>
    </div>
    <div class="action"><slot name="action" /></div>
  </div>
</template>

<style scoped>
.notice { display: flex; align-items: flex-start; gap: 10px; margin-bottom: var(--space-2); padding: 13px 14px 13px var(--space-4); border: var(--p-hairline) solid var(--color-text-quaternary); border-radius: var(--radius-2xl); background: var(--color-composer-bg); box-shadow: var(--shadow-input); font-family: var(--font-ui); font-size: var(--text-base); line-height: 21px; color: var(--color-text); }
.mark { flex: none; display: inline-flex; margin-top: 2.5px; color: var(--color-warning); }
.text { flex: 1; min-width: 0; }
.text b { font-weight: var(--weight-medium); }
.text p { margin: 0; font-size: var(--text-sm); line-height: 20px; color: var(--color-text-muted); overflow-wrap: anywhere; }
.action { flex: none; align-self: center; }
</style>
