<script setup lang="ts">
defineProps<{
  title: string;
  count?: number;
}>();
</script>

<template>
  <h3 class="ext-group-title">
    <span>{{ title }}</span>
    <span v-if="count !== undefined" class="ext-group-title__count">{{ count }}</span>
  </h3>
</template>

<style scoped>
.ext-group-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 0;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  letter-spacing: 0;
}

.ext-group-title__count {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  font-weight: var(--weight-regular);
  line-height: 18px;
}
</style>
