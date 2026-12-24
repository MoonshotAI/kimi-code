<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppTurnProgressItem } from '@moonshot-ai/app-core/api';
import { Icon } from '@moonshot-ai/app-ui';
import ThreadMark from './ThreadMark.vue';

const props = defineProps<{ steps: readonly AppTurnProgressItem[] }>();

const { t } = useI18n();
const open = ref(false);
const listId = useId();
const at = computed(() => {
  const now = props.steps.findIndex((step) => step.status === 'in_progress');
  if (now >= 0) return now;
  const next = props.steps.findIndex((step) => step.status === 'pending');
  return next >= 0 ? next : props.steps.length - 1;
});
</script>

<template>
  <div v-if="steps.length > 0" class="thread-steps" :class="{ 'is-open': open }">
    <ol v-if="open" :id="listId">
      <li v-for="(step, index) in steps" :key="index" :class="{ 'is-now': step.status === 'in_progress' }" :title="step.content">
        <ThreadMark :status="step.status === 'completed' ? 'done' : step.status === 'in_progress' ? 'working' : 'idle'" />
        <span>{{ step.content }}</span>
      </li>
    </ol>
    <button type="button" :aria-expanded="open" :aria-controls="open ? listId : undefined" @click="open = !open">
      <ThreadMark v-if="!open" status="working" />
      <span class="thread-steps-text">{{ t('projects.thread.stepOf', { current: at + 1, total: steps.length }) }}<template v-if="!open"> · {{ steps[at]?.content }}</template></span>
      <Icon class="thread-steps-chevron" name="chevron-right" />
    </button>
  </div>
</template>

<style scoped>
.thread-steps { padding: 0 16px 8px; color: var(--color-text-muted); font-size: var(--text-sm); }
.thread-steps ol { max-height: 40vh; margin: 0 0 8px; padding: 0; overflow: auto; list-style: none; }
.thread-steps li { display: flex; align-items: center; gap: var(--space-2); height: 26px; }
.thread-steps li.is-now { color: var(--color-text); }
.thread-steps li > span, .thread-steps-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-steps button { display: inline-flex; align-items: center; gap: var(--space-2); max-width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; line-height: 20px; cursor: pointer; }
.thread-steps button:hover { color: var(--color-text); }
.thread-steps button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; border-radius: var(--radius-xs); }
.thread-steps-chevron { flex: none; width: 12px; height: 12px; margin-left: -4px; color: var(--color-text-faint); transform: rotate(-90deg); }
.is-open .thread-steps-chevron { transform: rotate(90deg); }
</style>
