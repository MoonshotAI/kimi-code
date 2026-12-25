<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import type { AppTurnProgressItem } from '@moonshot-ai/app-core/api';

const props = withDefaults(
  defineProps<{ steps: readonly AppTurnProgressItem[]; intro?: string; live?: boolean }>(),
  { intro: undefined, live: false },
);

const { t } = useI18n();

type Mark = 'done' | 'now' | 'todo';

function mark(step: AppTurnProgressItem): Mark {
  if (step.status === 'completed') return 'done';
  return step.status === 'in_progress' && props.live ? 'now' : 'todo';
}
</script>

<template>
  <section class="thread-steps" :aria-label="t('projects.steps.label')">
    <p v-if="intro" class="thread-steps-intro">{{ intro }}</p>
    <ol>
      <li
        v-for="(step, index) in steps"
        :key="index"
        :class="[`is-${mark(step)}`, { 'is-open': step.status === 'in_progress' }]"
        :aria-current="mark(step) === 'now' ? 'step' : undefined"
      >
        <svg class="thread-steps-mark" viewBox="0 0 14 14" aria-hidden="true">
          <template v-if="mark(step) === 'done'">
            <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25" />
            <path d="M4.4 7.2 6.2 9 9.6 5.3" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </template>
          <template v-else-if="mark(step) === 'now'">
            <circle cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25" />
            <g class="thread-steps-dots" fill="currentColor">
              <circle cx="4.4" cy="7" r=".95" />
              <circle cx="7" cy="7" r=".95" />
              <circle cx="9.6" cy="7" r=".95" />
            </g>
          </template>
          <circle v-else cx="7" cy="7" r="6.25" fill="none" stroke="currentColor" stroke-width="1.25" stroke-dasharray="2.2 1.9" />
        </svg>
        <span class="thread-steps-state">{{ t(`projects.steps.state.${mark(step)}`) }}</span>
        <span class="thread-steps-text" :title="step.content">{{ step.content }}</span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.thread-steps {
  padding: 12px;
  border: max(var(--p-hairline), 1px) solid var(--color-line-strong);
  border-radius: var(--radius-lg);
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: 20px;
}
.thread-steps-intro {
  display: -webkit-box;
  margin: 0 0 14px;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.thread-steps ol { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; list-style: none; }
.thread-steps li { display: flex; align-items: flex-start; gap: 9px; color: var(--color-text-muted); }
.thread-steps li:is(.is-now, .is-open) { color: var(--color-text); }
.thread-steps-mark { flex: none; width: 14px; height: 14px; margin-top: 3px; }
.thread-steps li.is-todo:not(.is-open) .thread-steps-mark { color: var(--color-text-faint); }
.thread-steps-text {
  display: -webkit-box;
  min-width: 0;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.thread-steps-state {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.thread-steps-dots { animation: thread-steps-pulse 1.6s ease-in-out infinite; }
@keyframes thread-steps-pulse { 50% { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .thread-steps-dots { animation: none; } }
</style>
