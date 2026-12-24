<script setup lang="ts">
import type { AppProjectThreadStatus } from '@moonshot-ai/app-core/api';

defineProps<{ status: AppProjectThreadStatus | 'news'; label?: string }>();
</script>

<template>
  <svg
    class="thread-mark"
    :class="`is-${status}`"
    viewBox="0 0 14 14"
    :role="label ? 'img' : undefined"
    :aria-label="label"
    :aria-hidden="label ? undefined : true"
  >
    <template v-if="status === 'working'">
      <circle class="track" cx="7" cy="7" r="5.25" fill="none" stroke-width="1.5" />
      <path d="M7 1.75A5.25 5.25 0 0 1 12.25 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </template>
    <circle v-else-if="status === 'waiting_on_you' || status === 'news'" cx="7" cy="7" r="3.5" fill="currentColor" />
    <template v-else-if="status === 'failed'">
      <circle cx="7" cy="7" r="5.25" fill="none" stroke="currentColor" stroke-width="1.5" />
      <path d="M7 4.4V7.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <circle cx="7" cy="9.7" r=".85" fill="currentColor" />
    </template>
    <template v-else-if="status === 'interrupted'">
      <circle cx="7" cy="7" r="5.25" fill="none" stroke="currentColor" stroke-width="1.5" />
      <path d="M5.6 5.2V8.8M8.4 5.2V8.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </template>
    <template v-else-if="status === 'stopped'">
      <circle cx="7" cy="7" r="5.25" fill="none" stroke="currentColor" stroke-width="1.5" />
      <rect x="5.1" y="5.1" width="3.8" height="3.8" rx=".8" fill="currentColor" />
    </template>
    <circle v-else-if="status === 'queued'" cx="7" cy="7" r="5.25" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-dasharray=".01 2.74" />
    <path v-else-if="status === 'done'" d="M2.75 7.4 5.6 10.2 11.25 4.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    <circle v-else cx="7" cy="7" r="3.25" fill="none" stroke="currentColor" stroke-width="1.5" />
  </svg>
</template>

<style scoped>
.thread-mark {
  flex: none;
  display: block;
  width: 14px;
  height: 14px;
  color: var(--color-text-faint);
}
.thread-mark.is-working { color: var(--color-accent); animation: thread-mark-spin 1.1s linear infinite; }
.thread-mark:is(.is-waiting_on_you, .is-news) { color: var(--color-accent); }
.thread-mark.is-interrupted { color: var(--color-warning); }
.thread-mark.is-failed { color: var(--color-danger); }
.track { stroke: var(--color-line); }
@keyframes thread-mark-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .thread-mark.is-working { animation: none; } }
</style>
