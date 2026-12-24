<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { QuestionAnswer, QuestionResponse } from '@moonshot-ai/app-core/api';
import type { UIQuestion } from '@moonshot-ai/app-core/client/types';
import { Markdown } from '@moonshot-ai/app-markdown';
import { Button, Icon } from '@moonshot-ai/app-ui';
import ThreadMark from '../projects/ThreadMark.vue';

const props = defineProps<{ question: UIQuestion; own?: boolean; busy?: boolean; locked?: boolean }>();
const emit = defineEmits<{
  answer: [questionId: string, response: QuestionResponse];
  ownAnswer: [];
}>();

const { t } = useI18n();
const step = ref(0);
const answers = ref<Record<string, QuestionAnswer>>({});
const optionsRef = ref<HTMLElement>();

watch(() => props.question.questionId, () => {
  step.value = 0;
  answers.value = {};
});

const total = computed(() => props.question.questions.length);
const current = computed(() => props.question.questions[Math.min(step.value, total.value - 1)]);
const chosen = computed(() => {
  const answer = current.value === undefined ? undefined : answers.value[current.value.id];
  if (answer?.kind === 'multi') return answer.optionIds;
  return answer?.kind === 'single' ? [answer.optionId] : [];
});
const canOwn = computed(() => props.own === true && total.value === 1 && current.value?.allowOther !== false);

function send(method: QuestionResponse['method']): void {
  emit('answer', props.question.questionId, { answers: answers.value, method });
}

function advance(method: QuestionResponse['method']): void {
  if (step.value < total.value - 1) step.value += 1;
  else send(method);
}

function pick(optionId: string, method: QuestionResponse['method']): void {
  const question = current.value;
  if (question === undefined || props.busy || props.locked) return;
  if (question.multiSelect === true) {
    const next = chosen.value.includes(optionId) ? chosen.value.filter((id) => id !== optionId) : [...chosen.value, optionId];
    answers.value = { ...answers.value, [question.id]: { kind: 'multi', optionIds: next } };
    return;
  }
  answers.value = { ...answers.value, [question.id]: { kind: 'single', optionId } };
  advance(method);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
  const items = [...(optionsRef.value?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
  if (/^[1-9]$/.test(event.key)) {
    const option = current.value?.options[Number(event.key) - 1];
    if (option !== undefined) {
      event.preventDefault();
      pick(option.id, 'number_key');
    } else if (canOwn.value && Number(event.key) === (current.value?.options.length ?? 0) + 1) {
      event.preventDefault();
      emit('ownAnswer');
    }
    return;
  }
  const move = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (move === 0 || items.length === 0) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + move + items.length) % items.length]?.focus();
}

function focusFirst(): void {
  optionsRef.value?.querySelector<HTMLElement>('button')?.focus();
}

defineExpose({ focusFirst });
</script>

<template>
  <div v-if="current" class="tq" @keydown="onKeydown">
    <div class="tq-text">
      <ThreadMark status="waiting_on_you" class="tq-mark" />
      <span>{{ current.question }}</span>
      <span v-if="total > 1" class="tq-of">{{ t('projects.question.ofTotal', { current: step + 1, total }) }}</span>
    </div>
    <div v-if="current.body" class="tq-body"><Markdown :text="current.body" /></div>
    <div ref="optionsRef" class="tq-options" role="group" :aria-label="current.question">
      <button
        v-for="(option, index) in current.options"
        :key="option.id"
        type="button"
        class="tq-option"
        :class="{ 'is-chosen': chosen.includes(option.id) }"
        :role="current.multiSelect ? 'checkbox' : undefined"
        :aria-checked="current.multiSelect ? chosen.includes(option.id) : undefined"
        :disabled="busy"
        @click="pick(option.id, 'click')"
      >
        <span class="tq-number" aria-hidden="true"><Icon v-if="chosen.includes(option.id)" name="check" size="sm" /><template v-else>{{ index + 1 }}</template></span>
        <span>{{ option.label }}</span>
        <span v-if="option.description" class="tq-description">{{ option.description }}</span>
      </button>
      <button v-if="canOwn" type="button" class="tq-option" :disabled="busy" @click="emit('ownAnswer')">
        <span class="tq-number" aria-hidden="true">{{ current.options.length + 1 }}</span>
        <span>{{ current.otherLabel || t('projects.question.ownAnswer') }}</span>
      </button>
    </div>
    <div v-if="current.multiSelect || step > 0" class="tq-foot">
      <Button v-if="step > 0" size="sm" variant="secondary" :disabled="busy" @click="step -= 1">{{ t('projects.question.back') }}</Button>
      <Button v-if="current.multiSelect" size="sm" variant="primary" :disabled="chosen.length === 0" :loading="busy" @click="advance('click')">
        {{ t(step < total - 1 ? 'projects.question.nextPart' : 'projects.question.send') }}
      </Button>
    </div>
  </div>
</template>

<style scoped>
.tq { container-type: inline-size; color: var(--color-text); font-size: var(--text-base); }
.tq-text { display: flex; gap: 10px; padding: 14px 16px 6px; font-weight: var(--weight-medium); line-height: 21px; overflow-wrap: anywhere; }
.tq-text > span:nth-child(2) { flex: 1; min-width: 0; }
.tq-mark { margin-top: 3.5px; }
.tq-of { flex: none; color: var(--color-text-muted); font-size: var(--text-sm); font-weight: var(--weight-regular); font-variant-numeric: tabular-nums; }
.tq-body { max-height: 30vh; padding: 0 16px 6px 40px; overflow: auto; }
.tq-options { max-height: 45vh; padding: 0 8px 8px; overflow: auto; }
.tq-option {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr);
  align-items: baseline;
  column-gap: 10px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: inherit;
  font: inherit;
  line-height: 21px;
  text-align: left;
  cursor: pointer;
}
.tq-option:hover, .tq-option.is-chosen { background: var(--color-selected); }
.tq-option:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.tq-option:disabled { opacity: .6; cursor: default; }
.tq-number { display: flex; justify-content: center; color: var(--color-text-muted); font-size: var(--text-sm); font-variant-numeric: tabular-nums; }
.tq-description { grid-column: 2; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 19px; }
.tq-foot { display: flex; justify-content: flex-end; gap: var(--space-2); padding: 0 12px 12px; }
@container (min-width: 700px) {
  .tq-option { grid-template-columns: 14px 218px minmax(0, 1fr); }
  .tq-description { grid-column: 3; }
}
</style>
