<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { useHistoryState } from '../historyState';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';
import StatusGlyph, { type StatusGlyphStatus } from '../StatusGlyph.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });

const { t } = useI18n();

interface ProgressStep {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

const steps = computed<ProgressStep[]>(() => {
  const rec = parseArgRecord(props.tool.arg);
  const raw = rec && Array.isArray(rec.steps) ? rec.steps : [];
  const out: ProgressStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const content = str(obj.content);
    if (!content) continue;
    const s = str(obj.status);
    out.push({
      content,
      status: s === 'completed' ? 'completed' : s === 'in_progress' ? 'in_progress' : 'pending',
    });
  }
  return out;
});

const doneCount = computed(() => steps.value.filter((s) => s.status === 'completed').length);
const totalCount = computed(() => steps.value.length);
const pct = computed(() => (totalCount.value > 0 ? Math.round((doneCount.value / totalCount.value) * 100) : 0));
const currentStep = computed(() => steps.value.find((s) => s.status === 'in_progress'));

const open = useHistoryState(`tool:${props.tool.id}:open`, props.tool.status === 'running');

watch(
  () => props.tool.status,
  (next, prev) => {
    if (prev === 'running' && next !== 'running') {
      open.value = false;
    }
  },
);

function glyphStatus(step: ProgressStep): StatusGlyphStatus {
  if (step.status === 'completed') return 'done';
  if (step.status === 'in_progress') return 'run';
  return 'pending';
}
</script>

<template>
  <ToolDisclosure
    :status="tool.status"
    :open="open"
    :expandable="totalCount > 0"
    @toggle="open = !open"
  >
    <template #leading><Icon name="list" size="sm" /></template>
    <span class="tl-name">{{ t('projects.tools.turnProgress') }}</span>
    <span v-if="currentStep && !open" class="tl-dim">{{ currentStep.content }}</span>
    <span v-if="totalCount > 0" class="tp-bar-wrap" aria-hidden="true">
      <span class="tp-bar-track">
        <span class="tp-bar-fill" :style="{ width: `${pct}%` }" />
      </span>
      <span class="tp-count">{{ t('projects.tools.turnProgressSummary', { done: doneCount, total: totalCount }) }}</span>
    </span>
    <template #body>
      <ToolPanel v-if="totalCount > 0" scroll>
        <div class="tp-list">
          <div v-for="(step, idx) in steps" :key="idx" class="tp-row" :class="`s-${step.status}`">
            <StatusGlyph :status="glyphStatus(step)" />
            <span class="tp-step-text">{{ step.content }}</span>
          </div>
        </div>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.tp-bar-wrap {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
}
.tp-bar-track {
  width: 56px;
  height: 4px;
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  overflow: hidden;
}
.tp-bar-fill {
  display: block;
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  transition: width var(--duration-base) var(--ease-out);
}
.tp-count {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  font-variant-numeric: tabular-nums;
}
.tp-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
}
.tp-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-text);
}
.tp-row.s-completed .tp-step-text {
  color: var(--color-text-muted);
}
.tp-row.s-pending .tp-step-text {
  color: var(--color-text-faint);
}
</style>
