<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import type { AppTurnProgressItem } from '@moonshot-ai/app-core/api';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import ThreadSteps from '../../projects/ThreadSteps.vue';
import { ThreadStepsKey } from '../../projects/threadSteps';
import { useHistoryState } from '../historyState';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; tools?: readonly ToolCall[]; mobile?: boolean }>(), {
  tools: undefined,
  mobile: false,
});

const { t } = useI18n();
const context = inject(ThreadStepsKey, undefined);

function stepsOf(tool: ToolCall): AppTurnProgressItem[] {
  const rec = parseArgRecord(tool.arg);
  const raw = rec && Array.isArray(rec.items) ? rec.items : rec && Array.isArray(rec.steps) ? rec.steps : [];
  const out: AppTurnProgressItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const content = str(obj.content);
    if (!content) continue;
    const s = str(obj.status);
    out.push({ content, status: s === 'completed' ? 'completed' : s === 'in_progress' ? 'in_progress' : 'pending' });
  }
  return out;
}

const calls = computed(() => (props.tools ?? [props.tool]).filter((tool) => tool.status !== 'error'));
const steps = computed(() => {
  for (const tool of calls.value.toReversed()) {
    const found = stepsOf(tool);
    if (found.length > 0) return found;
  }
  return [];
});
const intro = computed(() => {
  for (const tool of calls.value.toReversed()) {
    const text = str(parseArgRecord(tool.arg)?.intro)?.trim();
    if (text) return text;
  }
  return undefined;
});

const card = computed(() => context?.card(props.tool.id) === true);
const live = computed(() => card.value && context?.live.value === true);
const done = computed(() => steps.value.filter((step) => step.status === 'completed').length);
const title = computed(() =>
  done.value === steps.value.length
    ? t('projects.steps.count', { n: steps.value.length }, steps.value.length)
    : t('projects.steps.done', { done: done.value, n: steps.value.length }, steps.value.length),
);

const open = useHistoryState(`tool:${props.tool.id}:open`, false);
</script>

<template>
  <template v-if="steps.length > 0">
    <ThreadSteps v-if="card" class="tp-card" :steps="steps" :intro="intro" :live="live" />
    <ToolDisclosure v-else status="ok" :open="open" expandable @toggle="open = !open">
      <template #leading><Icon name="tower-plan-steps" size="sm" /></template>
      <span class="tl-name">{{ title }}</span>
      <template #body>
        <ThreadSteps :steps="steps" :intro="intro" />
      </template>
    </ToolDisclosure>
  </template>
</template>

<style scoped>
.tp-card { margin-block: var(--space-1); }
</style>
