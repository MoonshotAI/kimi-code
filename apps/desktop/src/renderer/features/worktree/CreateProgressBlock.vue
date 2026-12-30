<script setup lang="ts">
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppSessionWorktree } from '../../core/api';
import { Icon } from '../../ui';
import { useHistoryState } from '../chat/historyState';
import StatusGlyph, { type StatusGlyphStatus } from '../chat/StatusGlyph.vue';
import ToolPanel from '../chat/tool-calls/ToolPanel.vue';
import '../chat/tool-calls/toolPanel.css';
import { noteCreateBlockShown, recallCreateRun, rememberCreateRun } from './createBlockMemory';
import { createBlockView, type CreateStepTone } from './createPresentation';
import WorktreeCommand from './WorktreeCommand.vue';
import WorktreeOutput from './WorktreeOutput.vue';

const props = defineProps<{
  worktree: AppSessionWorktree;
  sessionId?: string | null;
}>();

const { t } = useI18n();
const entering = props.sessionId === undefined || props.sessionId === null || noteCreateBlockShown(props.sessionId);

watch(
  () => [props.sessionId, props.worktree] as const,
  ([sessionId, worktree]) => {
    if (sessionId !== undefined && sessionId !== null) rememberCreateRun(sessionId, worktree);
  },
  { immediate: true },
);

const view = computed(() =>
  createBlockView(
    props.worktree,
    t,
    props.sessionId === undefined || props.sessionId === null ? null : recallCreateRun(props.sessionId),
  ),
);

const open = useHistoryState<boolean>('worktree-create:open', view.value.defaultOpen);
const effectiveOpen = computed(() => view.value.expandable && open.value);

watch(
  () => `${props.worktree.setup.purpose}:${props.worktree.setup.status}`,
  () => {
    open.value = view.value.defaultOpen;
  },
);

const running = computed(() => view.value.steps.some((step) => step.tone === 'running'));
const failed = computed(() => view.value.steps.some((step) => step.tone === 'failed'));

const GLYPHS: Partial<Record<CreateStepTone, StatusGlyphStatus>> = { running: 'run', done: 'done', failed: 'fail' };

function glyphOf(tone: CreateStepTone): StatusGlyphStatus {
  return GLYPHS[tone] ?? 'pending';
}

function toggle(): void {
  if (!view.value.expandable) return;
  open.value = !open.value;
}
</script>

<template>
  <div class="wcb" :class="{ open: effectiveOpen, 'is-entering': entering }" data-worktree-create-block>
    <component
      :is="view.expandable ? 'button' : 'div'"
      class="wcb-head disclosure-head"
      :class="{ 'is-static': !view.expandable }"
      v-bind="
        view.expandable
          ? {
              type: 'button',
              'aria-expanded': effectiveOpen,
              'aria-label': t(effectiveOpen ? 'worktreeCreate.block.collapse' : 'worktreeCreate.block.expand'),
            }
          : {}
      "
      @click="toggle"
    >
      <span class="wcb-title" :class="{ 'tool-shimmer-text': running }" role="status">{{ view.title }}</span>
      <Icon v-if="failed" class="wcb-fail" name="close" size="sm" aria-hidden="true" />
      <Icon v-if="view.expandable" class="wcb-car" name="chevron-right" size="sm" aria-hidden="true" />
    </component>
    <p v-if="view.note" class="wcb-note">{{ view.note }}</p>
    <ToolPanel v-if="effectiveOpen" class="wcb-panel">
      <ol class="wcb-steps">
        <li
          v-for="step in view.steps"
          :key="step.key"
          class="wcb-step"
          :class="`is-${step.tone}`"
          :data-step="step.kind"
          :data-state="step.tone"
        >
          <StatusGlyph class="wcb-glyph" :status="glyphOf(step.tone)" />
          <span class="wcb-label" :class="{ 'tool-shimmer-text': step.tone === 'running' }">{{ step.label }}</span>
          <WorktreeCommand v-if="step.command" class="wcb-command" :text="step.command" />
          <WorktreeOutput v-if="step.output && step.tone !== 'done'" class="wcb-output" :text="step.output" />
        </li>
      </ol>
    </ToolPanel>
  </div>
</template>

<style scoped src="../lib/disclosure-head.css"></style>
<style scoped>
.wcb {
  box-sizing: border-box;
  align-self: stretch;
  width: 100%;
  margin-top: var(--space-3);
  font-family: var(--font-ui);
  text-align: left;
}

.wcb.is-entering {
  animation: kimi-card-in var(--duration-base) var(--ease-out) backwards;
}
.wcb-head {
  min-height: var(--tool-row-line-height);
  color: var(--color-text-faint);
  font-family: inherit;
  font-size: var(--tool-row-font-size);
  line-height: var(--tool-row-line-height);
  transition: color var(--duration-base) var(--ease-out);
}
.wcb-head:not(.is-static):hover {
  color: var(--color-text-muted);
}
.wcb-head.is-static {
  cursor: default;
}
.wcb-head:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--color-accent-soft);
}
.wcb-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font-weight: var(--weight-regular);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wcb-fail {
  flex: none;
  color: var(--color-danger);
}
.wcb-car {
  flex: none;
  width: 12px;
  height: 12px;
  opacity: 0;
  transition: transform var(--duration-base) var(--ease-out), opacity var(--duration-fast) var(--ease-out);
}
.wcb-head:hover .wcb-car,
.wcb-head:focus-visible .wcb-car,
.wcb.open .wcb-car {
  opacity: 1;
}
.wcb.open .wcb-car {
  transform: rotate(90deg);
}
@media (hover: none), (pointer: coarse) {
  .wcb-car {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .wcb-car {
    transition: none;
  }
}
.wcb-note {
  margin: var(--space-1) 0 0;
  color: var(--color-text-faint);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}
.wcb-panel {
  margin-top: var(--tool-panel-top-gap);
}
.wcb-steps {
  display: flex;
  flex-direction: column;
  gap: var(--tool-panel-gap-block);
  margin: 0;
  padding: 0;
  list-style: none;
}
.wcb-step {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  column-gap: var(--space-2);
  align-items: center;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}
.wcb-step.is-done {
  color: var(--color-text-faint);
}
.wcb-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
.wcb-step .wcb-command,
.wcb-step .wcb-output {
  grid-column: 2;
}
.wcb-step .wcb-command {
  margin-top: var(--tool-panel-gap-item);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}
.wcb-step .wcb-output {
  margin-top: var(--tool-panel-gap-item);
}
</style>
