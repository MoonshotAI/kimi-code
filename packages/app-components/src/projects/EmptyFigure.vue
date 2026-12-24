<script setup lang="ts">
defineProps<{ kind: string }>();
</script>

<template>
  <svg class="empty-figure" :data-figure="kind" viewBox="0 0 96 64" aria-hidden="true">
    <rect x="16" y="10" width="64" height="44" rx="6" />
  </svg>
</template>

<style scoped>
.empty-figure { flex: none; display: block; fill: none; stroke: var(--color-line-strong); stroke-width: .8; }
</style>
