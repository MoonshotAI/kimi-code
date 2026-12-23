<script lang="ts">
import type { ScrollSnapshot } from '@moonshot-ai/app-core/lib';

const threadScrollSnapshots = new Map<string, ScrollSnapshot>();
</script>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { v4 as randomUUID } from 'uuid';
import { useI18n } from 'vue-i18n';
import type { QuestionResponse, ThinkingLevel } from '@moonshot-ai/app-core/api';
import type { ChatTurn, OpenMediaRequest, UIQuestion } from '@moonshot-ai/app-core/client/types';
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';
import type { PromptAttachment } from '@moonshot-ai/app-client/client';
import { buildPromptContent } from '@moonshot-ai/app-client/lib';
import { useApprovalActions, useEscInterrupt, usePanelScroll } from '@moonshot-ai/app-client/composables';
import { agentStatesStore, approvalsStore, modelsStore, projectsStore } from '@moonshot-ai/app-client/stores';
import { effortLabel, type TranscriptLayout } from '@moonshot-ai/app-core/lib';
import { EmptyState, Icon, IconButton, Tooltip } from '@moonshot-ai/app-ui';
import ChatPane from '../chat/ChatPane.vue';
import QuestionCard from '../chat/QuestionCard.vue';
import JumpToBottomPill from '../chat/JumpToBottomPill.vue';
import Composer from '../composer/Composer.vue';

const props = defineProps<{
  sessionId: string;
  threadId: string;
  turns: ChatTurn[];
  running: boolean;
  loading?: boolean;
  cwd?: string;
}>();

const emit = defineEmits<{
  openOverview: [];
  openMedia: [payload: OpenMediaRequest];
}>();

const { t } = useI18n();
const { respondQuestion, dismissQuestion } = useApprovalActions();

const store = projectsStore();
const thread = computed(() =>
  store.threadsFor(props.sessionId).find((item) => item.id === props.threadId),
);

const agentState = computed(() => agentStatesStore().stateOf(props.sessionId, props.threadId));
const agentUsage = computed(() => agentStatesStore().usageOf(props.sessionId, props.threadId));

const isWorking = computed(() => props.running || thread.value?.status === 'working');
const displayedTurns = computed(() =>
  store.mergedThreadTurns(props.sessionId, props.threadId, props.turns),
);
const queuedPrompts = computed(() =>
  store.queuedThreadPromptsFor(props.sessionId, props.threadId),
);
const threadModelId = computed(() => thread.value?.model ?? agentState.value?.model);
const threadThinking = computed<ThinkingLevel | undefined>(
  () => (thread.value?.thinking ?? agentState.value?.thinking) as ThinkingLevel | undefined,
);

const modelDisplayLabel = computed(() => {
  const id = threadModelId.value;
  if (!id) return '';
  const found = modelsStore().models.find((m) => m.id === id || m.model === id);
  return found?.displayName || found?.model || id;
});

const effortDisplay = computed(() => {
  const th = threadThinking.value;
  return th && th !== 'off' ? effortLabel(th) : '';
});

const pendingQuestion = computed<UIQuestion | undefined>(() => {
  const list = approvalsStore().questionsBySession[props.sessionId] ?? [];
  const match = list.find((q) => q.agentId === props.threadId);
  if (!match) return undefined;
  return {
    questionId: match.questionId,
    sessionId: match.sessionId,
    agentId: match.agentId,
    toolCallId: match.toolCallId,
    questions: match.questions.map((qi) => ({
      id: qi.id,
      question: qi.question,
      header: qi.header,
      body: qi.body,
      options: qi.options.map((o) => ({
        id: o.id,
        label: o.label,
        description: o.description,
        ...(o.recommended ? { recommended: true } : {}),
      })),
      multiSelect: qi.multiSelect,
      allowOther: qi.allowOther,
      otherLabel: qi.otherLabel,
      otherDescription: qi.otherDescription,
    })),
  };
});

const pendingQuestionBusyKind = computed(() =>
  pendingQuestion.value ? approvalsStore().pendingQuestionActions[pendingQuestion.value.questionId] : undefined,
);

const SCROLL_FADE_PX = 48;
const composerRef = ref<InstanceType<typeof Composer> | null>(null);
const composerH = ref(0);

const panelScroll = usePanelScroll({
  identity: () => `${props.sessionId}:${props.threadId}`,
  snapshots: threadScrollSnapshots,
  applyLayout: applyDockLayout,
});
const bodyRef = panelScroll.scroller;
const composerEl = panelScroll.dock;
const showJump = panelScroll.showJump;
const onBodyScroll = panelScroll.onScroll;

function applyDockLayout(layout: TranscriptLayout): void {
  if (layout.dockHeight === composerH.value) return;
  composerH.value = layout.dockHeight;
  const el = bodyRef.value;
  if (!el) return;
  el.style.setProperty('--ptp-composer-h', `${layout.dockHeight}px`);
  el.style.setProperty('--ptp-dock-space', `${layout.dockHeight > 0 ? layout.dockHeight + SCROLL_FADE_PX : 0}px`);
}

const { armed: escArmed, press: pressEsc, reset: resetEsc } = useEscInterrupt({
  sessionId: () => `${props.sessionId}:${props.threadId}`,
  working: () => isWorking.value,
  interrupt: handleInterrupt,
});

function handleInterrupt(): void {
  resetEsc();
  void store.cancelThread(props.sessionId, props.threadId);
}

function onRootKeydown(event: KeyboardEvent): void {
  if (
    event.key !== 'Escape' ||
    event.defaultPrevented ||
    event.isComposing ||
    !isWorking.value ||
    composerRef.value?.anyPopupOpen === true
  ) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  pressEsc();
}

async function dispatchPrompt(
  payload: {
    text: string;
    attachments: PromptAttachment[];
    snapshot?: ComposerDocumentSnapshot;
  },
  delivery: 'queue' | 'steer',
): Promise<void> {
  const content = buildPromptContent({
    text: payload.text,
    attachments: payload.attachments,
    snapshot: payload.snapshot,
  });
  if (content.length === 0) return;
  panelScroll.follow();
  await store.submitThreadPrompt(props.sessionId, {
    promptId: `thread_${randomUUID()}`,
    agentId: props.threadId,
    delivery,
    content,
    ...(payload.snapshot !== undefined ? { metadata: { kimi_code_composer: payload.snapshot } } : {}),
  });
}

async function handleSubmit(payload: {
  text: string;
  attachments: PromptAttachment[];
  snapshot?: ComposerDocumentSnapshot;
}): Promise<void> {
  await dispatchPrompt(payload, 'queue');
}

async function handleSteer(payload: {
  text: string;
  attachments: PromptAttachment[];
  snapshot?: ComposerDocumentSnapshot;
}): Promise<void> {
  await dispatchPrompt(payload, 'steer');
}

async function handleRemoveQueued(promptId: string): Promise<void> {
  await store.removeQueuedThreadPrompt(props.sessionId, props.threadId, promptId);
}

async function handleSteerQueued(promptId: string): Promise<void> {
  await store.steerQueuedThreadPrompt(props.sessionId, props.threadId, promptId);
}

async function handleReorderQueue(payload: { from: number; to: number }): Promise<void> {
  await store.reorderQueuedThreadPrompt(props.sessionId, props.threadId, payload.from, payload.to);
}

async function handleModelChange(modelId: string, thinking?: ThinkingLevel): Promise<void> {
  await store.updateThread(props.sessionId, props.threadId, {
    model: modelId,
    ...(thinking !== undefined ? { thinking } : {}),
  });
}

async function handleAnswerQuestion(questionId: string, response: QuestionResponse): Promise<void> {
  await respondQuestion(questionId, response);
}

async function handleStopThread(): Promise<void> {
  await store.updateThread(props.sessionId, props.threadId, { action: 'stop' });
}

async function handleMarkDone(): Promise<void> {
  const nextStatus = thread.value?.status === 'done' ? 'idle' : 'done';
  await store.updateThread(props.sessionId, props.threadId, { status: nextStatus });
}
</script>

<template>
  <div class="ptp-root" @keydown="onRootKeydown">
    <header class="ptp-head">
      <button type="button" class="ptp-back" @click="emit('openOverview')">
        <Icon name="chevron-left" size="sm" />
        <span>{{ t('projects.thread.backToOverview') }}</span>
      </button>
      <span class="ptp-head-sep" aria-hidden="true">/</span>
      <span class="ptp-title">{{ thread?.title || t('panel.tabs.projectThread') }}</span>
      <span v-if="thread" class="ptp-status" :class="`st-${thread.status}`">
        {{ t(`projects.thread.status.${thread.status}`) }}
      </span>
      <span v-if="modelDisplayLabel" class="ptp-model">
        {{ modelDisplayLabel }}<template v-if="effortDisplay"> · {{ effortDisplay }}</template>
      </span>
      <span class="ptp-spacer" />
      <Tooltip v-if="isWorking" :text="t('projects.thread.stop')">
        <IconButton size="sm" :label="t('projects.thread.stop')" @click="handleStopThread">
          <Icon name="stop" size="sm" />
        </IconButton>
      </Tooltip>
      <Tooltip v-else :text="t('projects.thread.markDone')">
        <IconButton size="sm" :label="t('projects.thread.markDone')" @click="handleMarkDone">
          <Icon name="check" size="sm" />
        </IconButton>
      </Tooltip>
    </header>

    <div ref="bodyRef" class="ptp-body" @scroll="onBodyScroll">
      <div v-if="!loading && displayedTurns.length === 0 && queuedPrompts.length === 0" class="ptp-empty">
        <EmptyState
          icon="side-chat"
          :title="thread?.title || t('panel.tabs.projectThread')"
          :description="t('projects.thread.emptyHint')"
        />
      </div>
      <ChatPane
        v-else
        :turns="displayedTurns"
        :queued="queuedPrompts"
        :working="isWorking"
        :cwd="cwd"
        :compact="true"
        @open-media="emit('openMedia', $event)"
        @remove-queued="handleRemoveQueued"
        @steer-queued="handleSteerQueued"
        @reorder-queue="handleReorderQueue"
      />
    </div>

    <div class="ptp-jump-wrap">
      <JumpToBottomPill :show="showJump" @click="panelScroll.follow()" />
    </div>

    <div ref="composerEl" class="ptp-dock">
      <QuestionCard
        v-if="pendingQuestion"
        :key="pendingQuestion.questionId"
        :question="pendingQuestion"
        :busy-kind="pendingQuestionBusyKind"
        @answer="handleAnswerQuestion"
        @dismiss="dismissQuestion($event)"
      />
      <Composer
        v-else
        ref="composerRef"
        variant="thread"
        :target-agent-id="threadId"
        :draft-scope-key="`project-thread:${sessionId}:${threadId}`"
        :placeholder-text="t('projects.thread.composerPlaceholder')"
        :working-override="isWorking"
        :interrupt-armed="escArmed"
        :model-id-override="threadModelId"
        :thinking-override="threadThinking"
        :ctx-used-override="agentUsage?.contextTokens"
        :ctx-max-override="agentUsage?.contextLimit"
        :compacting-override="agentState?.compacting"
        :on-select-model-override="handleModelChange"
        @submit="handleSubmit"
        @steer="handleSteer"
        @steer-queued="handleSteerQueued"
        @interrupt="handleInterrupt"
      />
    </div>
  </div>
</template>

<style scoped>
.ptp-root {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  font-family: var(--font-ui);
}
.ptp-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  padding: var(--space-2) var(--space-4);
  border-bottom: var(--p-hairline) solid var(--color-line);
  min-height: 40px;
}
.ptp-back {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  border: none;
  background: transparent;
  padding: var(--space-05) var(--space-1);
  border-radius: var(--radius-sm);
  color: var(--color-text-muted);
  font: var(--weight-medium) var(--text-xs)/1.4 var(--font-ui);
  cursor: pointer;
  flex: none;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}
.ptp-back:hover {
  background: var(--color-fill-2);
  color: var(--color-text);
}
.ptp-head-sep {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  flex: none;
}
.ptp-title {
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ptp-status {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: 1.6;
}
.ptp-status.st-working {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.ptp-status.st-waiting_on_you {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}
.ptp-status.st-idle {
  background: var(--color-fill-2);
  color: var(--color-text-muted);
}
.ptp-status.st-done {
  background: var(--color-success-soft);
  color: var(--color-success);
}
.ptp-model {
  flex: none;
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ptp-spacer {
  flex: 1 1 auto;
}
.ptp-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--space-3) var(--space-4) var(--ptp-dock-space, var(--space-4));
}
.ptp-empty {
  padding: var(--space-10) 0;
}
.ptp-jump-wrap {
  position: relative;
  height: 0;
  display: flex;
  justify-content: center;
}
.ptp-dock {
  flex: none;
  padding: var(--space-2) var(--space-3) var(--space-3);
}
</style>
