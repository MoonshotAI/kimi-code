<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { QuestionAnswer, QuestionResponse } from '../../core/api';
import type { UIQuestion } from '../../core/client/types';
import { Markdown } from '../../markdown';
import { Button, Icon, isImeKeyEvent } from '../../ui';
import { dropQuestionDraft, isAnswered, questionDraft } from './projectQuestion';
import { useWriterFileLinks } from '../chat/projectChatContext';

const props = defineProps<{
  question: UIQuestion;
  busyKind?: 'answer' | 'dismiss';
  bottomInset?: number;
  stack?: { at: number; total: number };
  locked?: boolean;
  replyInThread?: boolean;
}>();
const emit = defineEmits<{
  answer: [questionId: string, response: QuestionResponse];
  dismiss: [questionId: string];
  replyInChat: [];
  visible: [shown: boolean, below: boolean];
  page: [index: number];
}>();

const { t } = useI18n();
const links = useWriterFileLinks(() => props.question.agentId);
const LETTERS = 'ABCDEFGH';
const rootRef = ref<HTMLElement>();
const optionsRef = ref<HTMLElement>();
const draft = computed(() => questionDraft(props.question.questionId));
const total = computed(() => props.question.questions.length);
const step = computed(() => Math.min(draft.value.step, total.value - 1));
const current = computed(() => props.question.questions[step.value]);
const busy = computed(() => props.busyKind !== undefined);
const stacked = computed(() => total.value > 1 || (props.stack?.total ?? 0) > 1);
const announcement = ref('');
let sent = false;

function chosen(itemId: string): string[] {
  const answer = draft.value.answers[itemId];
  if (answer?.kind === 'single') return [answer.optionId];
  if (answer?.kind === 'multi' || answer?.kind === 'multiWithOther') return answer.optionIds;
  return [];
}
const currentChosen = computed(() => (current.value === undefined ? [] : chosen(current.value.id)));
const trust = computed(() => {
  const folder = current.value?.folderTrust;
  if (folder === undefined) return undefined;
  const text = folder.shown.length > 44 ? `${folder.shown.slice(0, 18)}…${folder.shown.slice(-25)}` : folder.shown;
  return { text, path: folder.path, name: folder.thread };
});
function spoken(): string {
  const folder = trust.value;
  if (folder !== undefined) return t('projects.question.trustFolder', { folder: folder.path, name: folder.name });
  return plain(current.value?.question ?? '');
}
const shown = computed(() => {
  const item = current.value;
  if (item?.folderTrust === undefined) return item;
  return {
    ...item,
    body: t('projects.question.trustFolderText'),
    options: item.options.map((option, index) => ({
      ...option,
      label: t(index === 0 ? 'projects.question.trustAndMove' : 'projects.question.dontMove'),
    })),
  };
});

function plain(text: string): string {
  return text.replace(/[`*_~]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
}

function setAnswer(itemId: string, answer: QuestionAnswer): void {
  draft.value.answers = { ...draft.value.answers, [itemId]: answer };
}

function goTo(index: number, keepFocus = rootRef.value?.contains(document.activeElement) === true): void {
  draft.value.step = Math.max(0, Math.min(total.value - 1, index));
  if (keepFocus) void nextTick(() => optionsRef.value?.querySelector<HTMLElement>('button')?.focus());
}

function send(method: QuestionResponse['method']): void {
  const answers = Object.fromEntries(Object.entries(draft.value.answers).filter(([, answer]) => isAnswered(answer)));
  sent = true;
  emit('answer', props.question.questionId, { answers, method });
}

function proceed(method: QuestionResponse['method']): void {
  const items = props.question.questions;
  const open = items.map((item, index) => ({ item, index })).filter(({ item }) => !isAnswered(draft.value.answers[item.id]));
  if (open.length === 0) {
    send(method);
    return;
  }
  goTo((open.find(({ index }) => index > step.value) ?? open[0]!).index);
}

function choose(optionId: string, method: QuestionResponse['method']): void {
  const item = current.value;
  if (item === undefined || busy.value || props.locked) return;
  if (item.multiSelect === true) {
    const ids = chosen(item.id);
    setAnswer(item.id, { kind: 'multi', optionIds: ids.includes(optionId) ? ids.filter((id) => id !== optionId) : [...ids, optionId] });
    return;
  }
  setAnswer(item.id, { kind: 'single', optionId });
  proceed(method);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isImeKeyEvent(event)) return;
  const item = current.value;
  if (item === undefined) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!busy.value && trust.value === undefined) emit('dismiss', props.question.questionId);
    return;
  }
  const letter = LETTERS.indexOf(event.key.toUpperCase());
  const index = event.key.length !== 1 ? -1 : /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : letter;
  if (index >= 0) {
    const option = item.options[index];
    if (option === undefined) return;
    event.preventDefault();
    choose(option.id, 'number_key');
    return;
  }
  const move = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (move === 0) return;
  const rows = [...(optionsRef.value?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])];
  if (rows.length === 0) return;
  event.preventDefault();
  const at = rows.indexOf(document.activeElement as HTMLElement);
  rows[at === -1 ? 0 : (at + move + rows.length) % rows.length]?.focus();
}

watch(current, (item) => {
  if (item !== undefined) announcement.value = t('projects.question.asks', { question: spoken() });
});

let observer: IntersectionObserver | undefined;
function scrollRoot(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}
function observe(): void {
  observer?.disconnect();
  const el = rootRef.value;
  if (el === undefined || typeof IntersectionObserver === 'undefined') return;
  observer = new IntersectionObserver(([entry]) => {
    if (entry === undefined) return;
    const room = entry.rootBounds?.height ?? Number.POSITIVE_INFINITY;
    const whole = entry.intersectionRatio > 0.98 || entry.intersectionRect.height >= room - 1;
    emit('visible', entry.isIntersecting && whole, entry.boundingClientRect.top > (entry.rootBounds?.top ?? 0));
  }, { root: scrollRoot(el), rootMargin: `0px 0px -${Math.max(0, Math.round(props.bottomInset ?? 0))}px 0px`, threshold: [0, 0.1, 0.25, 0.5, 1] });
  observer.observe(el);
}
watch(() => props.bottomInset, observe);

onMounted(() => {
  observe();
  void nextTick(() => {
    if (current.value !== undefined) announcement.value = t('projects.question.asks', { question: spoken() });
  });
});
onBeforeUnmount(() => {
  observer?.disconnect();
  if (sent) dropQuestionDraft(props.question.questionId);
});

function reveal(): void {
  const el = rootRef.value;
  if (el === undefined) return;
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  el.scrollIntoView?.({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  optionsRef.value?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
}

defineExpose({ reveal });
</script>

<template>
  <div v-if="current && shown" class="pq" :class="{ 'is-stack': stacked }">
    <div class="pq-stack">
    <section ref="rootRef" class="pq-card" tabindex="-1" :style="{ scrollMarginBottom: `${Math.round(bottomInset ?? 0) + 12}px` }" :aria-label="t('projects.question.card')" :aria-busy="busy || undefined" @keydown="onKeydown">
      <span class="pq-sr" role="status" aria-live="polite">{{ announcement }}</span>
      <div v-if="$slots.head" class="pq-head"><slot name="head" /></div>
      <p v-if="trust" class="pq-question pq-trust">
        <i18n-t keypath="projects.question.trustFolder" scope="global">
          <template #folder><code class="pq-folder" :data-hint="trust.path">{{ trust.text }}</code></template>
          <template #name>{{ trust.name }}</template>
        </i18n-t>
      </p>
      <Markdown v-else class="pq-question" :text="shown.question" :open-file="links.openFile.value" :resolve-file-path="links.resolveFilePath.value" :resolve-image="links.resolveImage.value" />
      <Markdown v-if="shown.body" class="pq-body" :text="shown.body" :open-file="links.openFile.value" :resolve-file-path="links.resolveFilePath.value" :resolve-image="links.resolveImage.value" />
      <p v-if="current.multiSelect" class="pq-many">{{ t('projects.question.chooseMany') }}</p>
      <div ref="optionsRef" class="pq-options" role="group" :aria-label="plain(shown.question)">
        <button
          v-for="(option, index) in shown.options"
          :key="option.id"
          type="button"
          class="pq-option"
          :class="{ 'is-chosen': currentChosen.includes(option.id) }"
          :role="current.multiSelect ? 'checkbox' : undefined"
          :aria-checked="current.multiSelect ? currentChosen.includes(option.id) : undefined"
          :aria-pressed="current.multiSelect ? undefined : currentChosen.includes(option.id)"
          :aria-keyshortcuts="index < LETTERS.length ? LETTERS[index] : undefined"
          :disabled="busy"
          @click="choose(option.id, 'click')"
        >
          <span class="pq-key" aria-hidden="true">
            <Icon v-if="currentChosen.includes(option.id)" name="check" size="sm" />
            <template v-else>{{ LETTERS[index] ?? index + 1 }}</template>
          </span>
          <span class="pq-label">
            <span>{{ option.label }}</span>
            <span v-if="option.recommended" class="pq-recommended">{{ t('question.recommended') }}</span>
          </span>
          <span v-if="option.description" class="pq-description">{{ option.description }}</span>
        </button>
      </div>
      <div v-if="!trust" class="pq-foot">
        <span class="pq-reply">
          <i18n-t :keypath="replyInThread ? 'projects.question.orReplyThread' : 'projects.question.orReply'" scope="global">
            <template #reply><button type="button" class="pq-link" @click="emit('replyInChat')">{{ t(replyInThread ? 'projects.question.replyInThread' : 'projects.question.replyInChat') }}</button></template>
          </i18n-t>
          <span class="pq-dot" aria-hidden="true">·</span>
          <button type="button" class="pq-link" :disabled="busy" @click="emit('dismiss', question.questionId)">{{ t('projects.question.skip') }}</button>
        </span>
        <Button
          v-if="current.multiSelect"
          size="xs"
          variant="secondary"
          :disabled="currentChosen.length === 0"
          :loading="busyKind === 'answer'"
          @click="proceed('click')"
        >{{ t('projects.question.continue') }}</Button>
      </div>
    </section>
    </div>
    <div v-if="stacked" class="pq-pager">
      <template v-if="total > 1">
      <button type="button" class="pq-turn" :aria-label="t('projects.question.previous')" :data-hint="t('projects.question.previous')" :disabled="step === 0" @click="goTo(step - 1)">
        <Icon name="chevron-left" size="sm" />
      </button>
      <span class="pq-of" :aria-label="t('projects.question.questionOf', { current: step + 1, total })">{{ stack && stack.total > 1 ? t('projects.question.questionOf', { current: step + 1, total }) : `${step + 1}/${total}` }}</span>
      <button type="button" class="pq-turn" :aria-label="t('projects.question.next')" :data-hint="t('projects.question.next')" :disabled="step === total - 1" @click="goTo(step + 1)">
        <Icon name="chevron-right" size="sm" />
      </button>
      </template>
      <template v-if="stack && stack.total > 1">
        <span v-if="total > 1" class="pq-gap" />
        <button type="button" class="pq-turn" :aria-label="t('projects.question.previousThread')" :data-hint="t('projects.question.previousThread')" :disabled="stack.at === 0" @click="emit('page', stack.at - 1)">
          <Icon name="chevron-left" size="sm" />
        </button>
        <span class="pq-of" role="status" :aria-label="t('projects.question.threadOf', { current: stack.at + 1, total: stack.total })">{{ total > 1 ? t('projects.question.threadOf', { current: stack.at + 1, total: stack.total }) : `${stack.at + 1}/${stack.total}` }}</span>
        <button type="button" class="pq-turn" :aria-label="t('projects.question.nextThread')" :data-hint="t('projects.question.nextThread')" :disabled="stack.at >= stack.total - 1" @click="emit('page', stack.at + 1)">
          <Icon name="chevron-right" size="sm" />
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pq-trust { margin: 0; font-weight: var(--weight-medium); }
.pq-folder { font-family: var(--font-mono); font-size: 0.92em; padding: 1px 4px; border-radius: var(--radius-sm); background: var(--color-fill-2); }
.pq { position: relative; margin: var(--space-3) 0; color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-base); }
.pq-card {
  position: relative;
  z-index: 2;
  padding: 16px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
  background: var(--color-bg);
  box-shadow: var(--shadow-sm);
}
/* Two thin edges below the card when it holds several questions. */
.pq-stack { position: relative; }
.pq.is-stack .pq-stack { padding-bottom: 12px; }
.pq.is-stack .pq-stack::before,
.pq.is-stack .pq-stack::after {
  content: '';
  position: absolute;
  height: 24px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-xl);
  background: var(--color-bg);
}
.pq.is-stack .pq-stack::before { right: 8px; bottom: 6px; left: 8px; z-index: 1; }
.pq.is-stack .pq-stack::after { right: 16px; bottom: 0; left: 16px; z-index: 0; }
:global(html[data-color-scheme="dark"]) .pq.is-stack .pq-stack::before,
:global(html[data-color-scheme="dark"]) .pq.is-stack .pq-stack::after { border-color: var(--color-line-strong); }
.pq-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.pq-question, .pq-body {
  --markdown-block-space-before: 0px;
  --markdown-heading-space-before: 0px;
  --markdown-paragraph-gap: 6px;
  --markdown-font-family: var(--font-ui);
  --markdown-body-font-size: var(--text-base);
  --markdown-body-line-height: 22px;
}
.pq-question { --markdown-font-weight-regular: var(--weight-medium); overflow-wrap: anywhere; }
.pq-question :deep(p), .pq-body :deep(p) { margin: 0; }
.pq-question :deep(strong) { font-weight: var(--weight-semibold); }
.pq-body { --markdown-body-font-size: var(--text-sm); --markdown-body-line-height: 20px; --markdown-text-color: var(--color-text-muted); max-height: 30vh; margin-top: 4px; overflow: auto; }
.pq-options { display: flex; flex-direction: column; gap: 1px; margin: 6px -8px 0; }
.pq-option {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  column-gap: 12px;
  align-items: start;
  width: 100%;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.pq-option:hover:not(:disabled), .pq-option:focus-visible { background: var(--color-fill-1); }
.pq-option:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.pq-option:disabled { cursor: default; opacity: .6; }
.pq-key {
  grid-row: span 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-md);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
}
.pq-option.is-chosen .pq-key { background: var(--color-accent-soft); color: var(--color-accent); }
.pq-label { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; min-height: 28px; line-height: 21px; overflow-wrap: anywhere; }
.pq-recommended {
  padding: 0 8px;
  border-radius: var(--radius-full);
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
  line-height: 20px;
}
.pq-description { grid-column: 2; margin-top: -3px; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 19px; overflow-wrap: anywhere; }
.pq-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); margin-top: 6px; }
.pq-reply { color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.pq-link {
  padding: 0;
  border: 0;
  border-radius: var(--radius-xs);
  background: none;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  text-decoration-color: var(--color-line);
  text-underline-offset: 3px;
  cursor: pointer;
}
.pq-link:hover:not(:disabled) { color: var(--color-text); text-decoration-color: currentColor; }
.pq-link:focus-visible, .pq-turn:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.pq-link:disabled { cursor: default; opacity: .6; }
.pq-dot { margin: 0 6px; }
.pq-pager { display: flex; align-items: center; justify-content: flex-end; gap: 2px; margin-top: 2px; color: var(--color-text-muted); font-size: var(--text-sm); }
.pq-card:focus { outline: none; }
.pq-card:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.pq-many { margin: 4px 0 0; color: var(--color-text-muted); font-size: var(--text-sm); line-height: 20px; }
.pq-head { display: flex; align-items: center; gap: var(--space-2); min-width: 0; margin-bottom: 8px; color: var(--color-text-muted); font-size: var(--text-sm); }
.pq-gap { width: 12px; }
.pq-of { min-width: 28px; text-align: center; font-variant-numeric: tabular-nums; }
.pq-turn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: inherit;
  cursor: pointer;
}
.pq-turn:hover:not(:disabled) { background: var(--color-fill-2); color: var(--color-text); }
.pq-turn:disabled { cursor: default; opacity: .4; }
@media (prefers-reduced-motion: no-preference) {
  .pq-card { animation: pq-in 180ms cubic-bezier(0.2, 0, 0, 1); }
  .pq-option, .pq-turn { transition: background-color 120ms ease; }
}
@keyframes pq-in { from { opacity: 0; transform: translateY(4px); } }
</style>
