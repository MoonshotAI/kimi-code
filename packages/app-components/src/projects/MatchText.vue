<script setup lang="ts">
import { computed } from 'vue';
import { matchParts } from './threadPresentation';

const props = defineProps<{ text: string; query?: string }>();

const parts = computed(() => matchParts(props.text, props.query ?? ''));
</script>

<template>
  <span><template v-for="(part, index) in parts" :key="index"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
</template>

<style scoped>
mark { background: none; color: var(--color-text); font-weight: 650; }
</style>
