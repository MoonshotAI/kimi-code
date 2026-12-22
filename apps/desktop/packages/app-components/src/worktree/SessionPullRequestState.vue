<script setup lang="ts">
import { computed } from 'vue';
import { Badge } from '@moonshot-ai/app-ui';
import { pullRequestStateKey, pullRequestStateLabel } from './sessionDirectoryDisplay';

const props = defineProps<{
  state: string;
}>();

const key = computed(() => pullRequestStateKey(props.state));
const label = computed(() => pullRequestStateLabel(props.state));
</script>

<template>
  <Badge size="sm" variant="neutral" :class="['spr-state', `pr-${key}`]">{{ label }}</Badge>
</template>

<style scoped>
.spr-state { flex: none; }
.spr-state.pr-open { color: var(--color-pr-open); background: var(--color-pr-open-soft); border-color: var(--color-pr-open-bd); }
.spr-state.pr-merged { color: var(--color-pr-merged); background: var(--color-pr-merged-soft); border-color: var(--color-pr-merged-bd); }
.spr-state.pr-closed { color: var(--color-pr-closed); background: var(--color-pr-closed-soft); border-color: var(--color-pr-closed-bd); }
.spr-state.pr-draft,
.spr-state.pr-unknown { color: var(--color-pr-draft); background: var(--color-pr-draft-soft); border-color: var(--color-pr-draft-bd); }
</style>
