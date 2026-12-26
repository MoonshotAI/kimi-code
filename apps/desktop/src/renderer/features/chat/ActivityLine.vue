<script setup lang="ts">
import { computed, useSlots } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, StatusDot } from '../../ui';
import { spaceAround } from '../projects/titleSpacing';

export type ActivityKind =
  | 'started' | 'stopped' | 'compacted' | 'failed' | 'answered' | 'role' | 'file' | 'work' | 'browser' | 'interrupted' | 'worktree' | 'model' | 'merge';

const KIND_ICONS: Record<ActivityKind, string> = {
  started: 'tower-start-thread',
  stopped: 'tower-stop-thread',
  compacted: 'collapse',
  failed: 'alert-triangle',
  answered: 'tower-answer-thread',
  role: 'user',
  file: 'file-plus',
  work: 'tool',
  browser: 'globe',
  interrupted: 'pause',
  worktree: 'worktree-branch',
  model: 'model',
  merge: 'tower-merge',
};

export interface ActivityItem {
  id: string;
  title: string;
}

const props = defineProps<{
  kind: ActivityKind;
  title: string;
  name?: string;
  branch?: string;
  target?: string;
  suffix?: string;
  note?: string;
  open?: boolean;
  items?: readonly ActivityItem[];
  highlight?: boolean;
  icon?: string;
  status?: 'running' | 'error';
}>();

const emit = defineEmits<{ toggle: []; open: [target: string] }>();
const slots = useSlots();
const { t } = useI18n();

const glyph = computed(() => props.icon ?? KIND_ICONS[props.kind]);
const expandable = computed(() => slots.default !== undefined || (props.items?.length ?? 0) > 0);
const parts = computed(() => {
  const mark = '\u0000';
  const text = t(props.title, { name: mark, threads: mark, branch: props.branch ?? '' });
  const at = text.indexOf(mark);
  return at < 0 ? { before: text, after: '' } : spaceAround(text.slice(0, at), props.name ?? '', text.slice(at + 1));
});
const label = computed(() => `${parts.value.before}${props.name ?? ''}${parts.value.after}${props.note ? ` · ${props.note}` : ''}`);

function onLine(): void {
  if (expandable.value) emit('toggle');
  else if (props.target !== undefined) emit('open', props.target);
}
</script>

<template>
  <div class="act" :class="{ 'is-open': open, 'is-marked': highlight }" :data-kind="kind">
    <div class="act-line" :class="{ 'is-still': !expandable && target === undefined }" @click="onLine">
      <span class="act-ic" aria-hidden="true"><slot name="icon"><Icon :name="glyph" size="sm" :data-running="status === 'running' ? '' : undefined" /></slot></span>
      <span class="act-text">{{ parts.before }}<button
        v-if="name && target !== undefined"
        type="button"
        class="act-name"
        :data-hint="name"
        @click.stop="emit('open', target)"
      >{{ name }}</button><span v-else-if="name" class="act-name">{{ name }}</span>{{ parts.after }}<template v-if="suffix"> · <button v-if="target !== undefined && !name" type="button" class="act-name" :aria-label="t('projects.activity.openPage')" :data-hint="t('projects.activity.openPage')" @click.stop="emit('open', target)">{{ suffix }}</button><span v-else class="act-name">{{ suffix }}</span></template><template v-if="note"> · {{ note }}</template></span>
      <button v-if="expandable" type="button" class="act-toggle" :aria-expanded="open === true" :aria-label="label" @click.stop="emit('toggle')">
        <Icon name="chevron-right" />
      </button>
      <slot name="end" />
      <span v-if="status" class="act-status" :class="`is-${status}`" role="status" :aria-label="status">
        <Icon v-if="status === 'error'" name="close" size="sm" />
        <StatusDot v-else status="running" />
      </span>
    </div>
    <div v-if="expandable && open" class="act-body">
      <slot>
        <div class="act-items">
          <button v-for="item in items" :key="item.id" type="button" class="act-name" :data-hint="item.title" @click="emit('open', item.id)">{{ item.title }}</button>
        </div>
      </slot>
    </div>
  </div>
</template>

<style scoped>
/* Same geometry as ToolDisclosure and Thinking: a 20px icon column, 8px gap, 20px rows,
   so project lines and ordinary tool lines share one icon column and one text column. */
.act {
  --act-gutter: 20px;
  --act-gap: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-base);
  border-radius: var(--radius-md);
  transition: background-color .5s;
}
.act.is-marked { background: var(--color-accent-soft); }
.act-line { display: flex; align-items: center; gap: var(--act-gap); width: 100%; min-height: var(--act-gutter); line-height: var(--act-gutter); cursor: pointer; }
.act-line.is-still { cursor: default; }
.act-line:not(.is-still):hover { color: var(--color-text); }
.act-ic { flex: none; display: inline-flex; align-items: center; justify-content: center; width: var(--act-gutter); height: var(--act-gutter); color: var(--color-text-faint); }
.act-ic :deep(.kw-icon) { width: 18px; height: 18px; }
.act[data-kind='failed'] .act-ic { color: var(--color-danger); }
.act[data-kind='interrupted'] .act-ic { color: var(--color-warning); }
.act-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.act button { padding: 0; border: 0; background: none; font: inherit; text-align: left; cursor: pointer; }
.act .act-name { color: var(--color-text); }
button.act-name:hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.act-toggle { flex: none; display: flex; margin-left: calc(4px - var(--act-gap)); color: var(--color-text-faint); }
.act-toggle :deep(svg) { width: 12px; height: 12px; }
.is-open > .act-line > .act-toggle { transform: rotate(90deg); }
.act-status { flex: none; display: inline-flex; align-items: center; margin-left: auto; }
.act-status.is-error { color: var(--color-danger); }
.act-body { padding: 4px 0 4px calc(var(--act-gutter) + var(--act-gap)); color: var(--color-text); line-height: var(--leading-prose); overflow-wrap: anywhere; }
.act-body :deep(.md .node-slot.node-slot) { padding-top: 6px; }
.act-body :deep(.md .node-slot.node-slot:first-of-type) { padding-top: 0; }
.act-items { display: flex; flex-direction: column; align-items: flex-start; line-height: 26px; }
.act-items .act-name { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.act button:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; border-radius: var(--radius-xs); }
</style>
