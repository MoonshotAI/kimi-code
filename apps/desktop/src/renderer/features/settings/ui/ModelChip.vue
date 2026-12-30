<script setup lang="ts">
defineProps<{ name: string; context?: string }>();
</script>

<template>
  <span class="settings-model-chip">
    <span class="settings-model-chip__name">{{ name }}</span>
    <span v-if="context" class="settings-model-chip__ctx">{{ context }}</span>
  </span>
</template>

<style scoped>
.settings-model-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: calc(24px * var(--ui-density));
  padding: 0 var(--space-2);
  border-radius: var(--radius-xs);
  background: var(--color-fill-1);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  white-space: nowrap;
}
.settings-model-chip__name {
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--color-text);
}
.settings-model-chip__ctx {
  color: var(--color-text-faint);
}
</style>
