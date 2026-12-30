<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { QuestionResponse } from '../../core/api';
import { Icon, IconButton } from '../../ui';
import ThreadMark from '../projects/ThreadMark.vue';
import ProjectQuestionCard from '../projects/ProjectQuestionCard.vue';
import PeerIcon from './PeerIcon.vue';
import { ThreadApprovalCardKey, type ThreadApprovalResponse, type WaitingThreadQuestion } from './threadInteraction';

const props = defineProps<{
  questions: readonly WaitingThreadQuestion[];
  index: number;
  other?: boolean;
  busyIds?: readonly string[];
}>();

const emit = defineEmits<{
  'update:index': [index: number];
  answer: [questionId: string, response: QuestionResponse];
  approve: [approvalId: string, response: ThreadApprovalResponse];
  dismiss: [questionId: string];
  openThread: [threadId: string, focusComposer: boolean];
}>();

const { t } = useI18n();
const approvalCard = inject(ThreadApprovalCardKey, undefined);
const open = ref(true);
const cardRef = ref<InstanceType<typeof ProjectQuestionCard>>();
const rootRef = ref<HTMLElement>();

const count = computed(() => props.questions.length);
const clamp = (index: number): number => Math.min(Math.max(0, index), Math.max(0, count.value - 1));
const idOf = (item: WaitingThreadQuestion | undefined): string | undefined =>
  item?.interaction.kind === 'question' ? item.interaction.question.questionId : item?.interaction.approvalId;
const shownId = ref(idOf(props.questions[clamp(props.index)]));
const at = computed(() => {
  const found = props.questions.findIndex((item) => idOf(item) === shownId.value);
  return found < 0 ? clamp(props.index) : found;
});
const current = computed(() => props.questions[at.value]);
const interactionId = computed(() => idOf(current.value));
const busy = computed(() => interactionId.value !== undefined && props.busyIds?.includes(interactionId.value) === true);
const summary = computed(() => {
  if (count.value === 1) return '';
  return t(props.other ? 'projects.question.waitingOther' : 'projects.question.waiting', { n: count.value });
});
const single = computed(() => {
  const mark = '\u0000';
  const [before = '', after = ''] = t(props.other ? 'projects.question.waitingOneOther' : 'projects.question.waitingOne', { name: mark }).split(mark);
  return { before: before.trim(), after: after.trim() };
});

const REPLACED_GUARD_MS = 600;
const replaced = ref(false);
let replacedTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(replacedTimer));

watch(() => props.index, (index) => { shownId.value = idOf(props.questions[clamp(index)]); });
watch(() => props.questions.map(idOf), (ids) => {
  if (ids.length === 0) {
    open.value = false;
    return;
  }
  const gone = !ids.includes(shownId.value);
  if (gone) shownId.value = ids[clamp(props.index)];
  if (gone && open.value) {
    replaced.value = true;
    clearTimeout(replacedTimer);
    replacedTimer = setTimeout(() => { replaced.value = false; }, REPLACED_GUARD_MS);
  }
  if (at.value !== props.index) emit('update:index', at.value);
}, { flush: 'sync' });

function show(index: number): void {
  shownId.value = idOf(props.questions[index]);
  emit('update:index', index);
}

async function expand(event: MouseEvent): Promise<void> {
  open.value = true;
  show(0);
  if (event.detail !== 0) return;
  await nextTick();
  cardRef.value?.reveal();
}

async function collapse(): Promise<void> {
  const inside = rootRef.value?.contains(document.activeElement) === true;
  open.value = false;
  await nextTick();
  if (inside) rootRef.value?.querySelector<HTMLElement>('.qs-closed')?.focus();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !open.value) return;
  event.preventDefault();
  event.stopPropagation();
  void collapse();
}
</script>

<template>
  <div v-if="current" ref="rootRef" class="qs" @keydown="onKeydown">
    <button v-if="!open" type="button" class="qs-card qs-closed" :aria-expanded="false" @click="expand">
      <ThreadMark status="waiting_on_you" />
      <template v-if="count === 1">
        <span v-if="single.before" class="qs-rest">{{ single.before }}</span>
        <span class="qs-name">{{ current.title }}</span>
        <span class="qs-rest">{{ single.after }}</span>
      </template>
      <span v-else class="qs-name">{{ summary }}</span>
      <span class="qs-space" />
      <Icon class="qs-chevron" name="chevron-up" size="sm" />
    </button>
    <ProjectQuestionCard
      v-else-if="current.interaction.kind === 'question'"
      ref="cardRef"
      :key="current.interaction.question.questionId"
      class="qs-question"
      :question="current.interaction.question"
      :busy-kind="busy ? 'answer' : undefined"
      :locked="replaced"
      :stack="{ at, total: count }"
      reply-in-thread
      @answer="(id, response) => emit('answer', id, response)"
      @dismiss="emit('dismiss', $event)"
      @reply-in-chat="emit('openThread', current.threadId, true)"
      @page="show"
    >
      <template #head>
        <PeerIcon :agent="current.threadId" tile />
        <span class="qs-dir">{{ t('projects.message.from') }}</span>
        <button type="button" class="qs-thread" :data-hint="current.title" @click="emit('openThread', current.threadId, false)">{{ current.title }}</button>
        <span class="qs-space" />
        <IconButton size="sm" :label="t('projects.question.collapse')" :tooltip="t('projects.question.collapse')" @click="collapse"><Icon name="chevron-down" size="sm" /></IconButton>
      </template>
    </ProjectQuestionCard>
    <div v-else class="qs-card" role="group" :aria-label="current.title">
      <div class="qs-from">
        <button type="button" class="qs-thread" :data-hint="current.title" @click="emit('openThread', current.threadId, false)">{{ current.title }}</button>
        <span class="qs-space" />
        <template v-if="count > 1">
          <span class="qs-of" role="status">{{ t('projects.question.ofTotal', { current: at + 1, total: count }) }}</span>
          <IconButton size="sm" class="qs-previous" :label="t('projects.question.previous')" :tooltip="t('projects.question.previous')" :disabled="at === 0" @click="show(at - 1)"><Icon name="chevron-right" size="sm" /></IconButton>
          <IconButton size="sm" :label="t('projects.question.next')" :tooltip="t('projects.question.next')" :disabled="at >= count - 1" @click="show(at + 1)"><Icon name="chevron-right" size="sm" /></IconButton>
        </template>
        <IconButton size="sm" :label="t('projects.question.collapse')" :tooltip="t('projects.question.collapse')" @click="collapse"><Icon name="chevron-down" size="sm" /></IconButton>
      </div>
      <component
        :is="approvalCard"
        v-if="approvalCard && current.interaction.kind === 'approval'"
        :key="current.interaction.approvalId"
        class="qs-approval"
        :inert="replaced"
        :block="current.interaction.block"
        :request-id="current.interaction.approvalId"
        :busy="busy"
        @decide="emit('approve', current.interaction.approvalId, $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.qs { margin-bottom: var(--space-2); }
.qs-card {
  border: var(--p-hairline) solid var(--color-text-quaternary);
  border-radius: var(--radius-2xl);
  background: var(--color-composer-bg);
  box-shadow: var(--shadow-input);
  color: var(--color-text);
}
.qs-closed {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 44px;
  padding: 0 16px;
  font: inherit;
  font-size: var(--text-base);
  text-align: left;
  cursor: pointer;
}
.qs-closed:hover { background: var(--color-well); }
.qs-closed:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -1px; }
.qs-name { flex: 0 1 auto; min-width: 0; overflow: hidden; font-weight: var(--weight-medium); text-overflow: ellipsis; white-space: nowrap; }
.qs-rest { flex: none; margin-left: -6px; color: var(--color-text-muted); white-space: nowrap; }
.qs-space { flex: 1; }
.qs-chevron { flex: none; color: var(--color-text-muted); }
.qs-from { display: flex; align-items: center; padding: 10px 10px 0 16px; color: var(--color-text-muted); font-size: var(--text-sm); }
.qs-thread { min-width: 0; padding: 0; border: 0; overflow: hidden; background: none; color: inherit; font: inherit; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.qs-thread:hover { color: var(--color-text); text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.qs-of { flex: none; margin: 0 4px 0 12px; font-variant-numeric: tabular-nums; }
.qs-previous :deep(svg) { transform: scaleX(-1); }
.qs-question { margin: 0; }
.qs-question .qs-thread { color: var(--color-text); font-weight: var(--weight-medium); }
.qs-dir { flex: none; }
.qs-approval { margin: 8px; }
</style>
