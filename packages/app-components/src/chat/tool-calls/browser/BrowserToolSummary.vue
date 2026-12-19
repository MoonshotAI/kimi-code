<script setup lang="ts">
defineProps<{
  quiet: boolean;
  label: string;
  detail?: string;
}>();
</script>

<template>
  <span :class="quiet ? 'tl-chip' : 'tl-name'">{{ label }}</span>
  <span v-if="detail" :class="quiet ? 'tl-faint' : 'tl-dim'">{{ detail }}</span>
</template>
