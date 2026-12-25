<script lang="ts">
import type { ScrollSnapshot } from '../../core/lib';

const threadScrollSnapshots = new Map<string, ScrollSnapshot>();
</script>

<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, watch } from 'vue';
import { v4 as randomUUID } from 'uuid';
import { useI18n } from 'vue-i18n';
import type { AppProjectRole, AppProjectWorktree, QuestionResponse, ThinkingLevel, AppProjectThread } from '../../core/api';
import { buildApprovalBlock } from '../../core/client';
import type { ChatTurn, OpenMediaRequest, PermissionMode } from '../../core/client/types';
import { MountRunsOnOpenKey, OpenThreadLinkKey, PinScrollKey, RevealScrollKey } from '../../core/contracts';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import type { PromptAttachment } from '../../client/client';
import type { AttachmentEntry } from '../../editor/features/attachment';
import { buildPromptContent, restoreSendDraftAtOrigin, type SelectionActionPayload } from '../../client/lib';
import { projectRequestThread, useApprovalActions, useEscInterrupt, useIsMobile, usePanelScroll, useWarningActions } from '../../client/composables';
import { agentStatesStore, approvalsStore, projectsStore } from '../../client/stores';
import { Icon, IconButton } from '../../ui';
import ActivityLine from '../chat/ActivityLine.vue';
import ChatPane from '../chat/ChatPane.vue';
import JumpToBottomPill from '../chat/JumpToBottomPill.vue';
import ProjectQuestionCard from './ProjectQuestionCard.vue';
import ProjectQuestionHint from './ProjectQuestionHint.vue';
import { openQuestions, questionDraft, replyToQuestion } from './projectQuestion';
import { titled } from './titleSpacing';
import { ThreadApprovalCardKey, toUiQuestion, type ThreadApprovalResponse } from '../chat/threadInteraction';
import { ThreadStepsKey, provideThreadSteps } from './threadSteps';
import Composer from '../composer/Composer.vue';
import type { ComposerThreadState } from '../composer/composerThread';
import { THREAD_SLASH_COMMANDS } from '../../core/lib';
import { PROJECT_PERMISSION_MODES, projectThreadMentions } from './projectComposer';
import ModelSwitchLine from './ModelSwitchLine.vue';
import ThreadNotice from './ThreadNotice.vue';
import ThreadsDot from './ThreadsDot.vue';
import ThreadTitle from './ThreadTitle.vue';
import './phone.css';
import { provideLimitContinues } from './limitContinues';
import { hasThreadQuotes, takeThreadQuotes } from './threadQuotes';
import { switchesByTurn } from './modelSwitches';
import { retryableWait, threadPlace, waitReasonIcon, waitReasonText } from './threadPresentation';
import { useThreadActions } from './useThreadActions';
import { useThreadCommands } from './useThreadCommands';
import { projectActions } from '../../client/composables/projectActions';

const props = defineProps<{
  sessionId: string;
  thread: AppProjectThread;
  expanded: boolean;
  turns: ChatTurn[];
  running: boolean;
  loading?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  loadMoreError?: boolean;
  highlightMessageId?: string;
  projectName?: string;
  roles?: readonly AppProjectRole[];
  worktree?: AppProjectWorktree;
  mainFolderUsers?: readonly { threadId: string; title: string }[];
}>();

const emit = defineEmits<{
  back: [];
  expand: [];
  collapse: [];
  switch: [threadId: string];
  openMessage: [messageId?: string];
  openMedia: [payload: OpenMediaRequest];
  openBrowserTab: [browserId: string];
  loadOlder: [];
  revealed: [];
}>();

const { t, locale } = useI18n();
const store = projectsStore();
const approvals = approvalsStore();
const approvalCard = inject(ThreadApprovalCardKey, undefined);
const { respondQuestion, respondApproval, dismissQuestion } = useApprovalActions();
const actions = useThreadActions(() => props.sessionId);
const { pushOperationFailure } = useWarningActions();

const threadId = computed(() => props.thread.id);
const limitContinues = provideLimitContinues(() => props.sessionId);
const wait = computed(() =>
  (props.thread.status === 'queued' ? retryableWait(t, locale.value, props.thread.waitReason, limitContinues.value) : undefined));
const queuedIcon = computed(() => waitReasonIcon(props.thread));
const draftScope = computed(() => `project-thread:${props.sessionId}:${threadId.value}`);
const isMobile = useIsMobile();
const threads = computed(() => store.threadsFor(props.sessionId));
const otherThreads = computed(() => threads.value.filter((thread) => thread.id !== props.thread.id));
const roles = computed(() => props.roles ?? []);
const agentState = computed(() => agentStatesStore().stateOf(props.sessionId, threadId.value));
const agentUsage = computed(() => agentStatesStore().usageOf(props.sessionId, threadId.value));
const working = computed(() => props.running || props.thread.status === 'working');
const compaction = computed(() => (agentState.value?.compacting === true
  ? { status: 'running' as const, ...(agentState.value.compactingStartedAt === undefined ? {} : { startedAt: agentState.value.compactingStartedAt }) }
  : null));
const pendingCompaction = computed(() => agentState.value?.pendingCompaction);
const busy = computed(() => working.value || compaction.value !== null);
const turns = computed(() => projectActions().mergedThreadTurns(props.sessionId, threadId.value, props.turns));
const switches = computed(() => switchesByTurn(turns.value, props.thread.modelSwitches ?? [], props.hasMore === true));
const queued = computed(() => projectActions().queuedThreadPromptsFor(props.sessionId, threadId.value));
provide(ThreadStepsKey, provideThreadSteps(turns, working));
const modelId = computed(() => props.thread.model ?? agentState.value?.model);
const thinking = computed(() => (props.thread.thinking ?? agentState.value?.thinking) as ThinkingLevel | undefined);
const place = computed(() =>
  threadPlace(t, locale.value, props.thread, { worktree: props.worktree, mainFolderUsers: props.mainFolderUsers }));

function isOwnRequest(item: { agentId?: string; threadId?: string }): boolean {
  const asker = item.threadId ?? item.agentId;
  return asker !== undefined && projectRequestThread(props.sessionId, asker) === threadId.value;
}

const question = computed(() => {
  const request = (approvals.questionsBySession[props.sessionId] ?? []).find(isOwnRequest);
  return request === undefined ? undefined : toUiQuestion(request);
});
const approval = computed(() => {
  if (question.value !== undefined) return undefined;
  const request = (approvals.approvalsBySession[props.sessionId] ?? []).find(isOwnRequest);
  return request === undefined ? undefined : { id: request.approvalId, block: buildApprovalBlock(request) };
});
const approvalBusy = computed(() => approval.value !== undefined && approvals.pendingApprovalActions[approval.value.id] === true);
const acceptsOwnAnswer = computed(() => question.value?.questions.every((item) => item.allowOther !== false) === true);
const questionCard = ref<InstanceType<typeof ProjectQuestionCard>>();
const questionShown = ref(true);
const questionBelow = ref(true);
const questionsOpen = computed(() => (question.value === undefined ? 0 : openQuestions(question.value, questionDraft(question.value.questionId).answers).length));

const folderDeleted = computed(() => props.thread.workspace?.kind === 'worktree'
  && (props.thread.workspace.link === 'missing' || props.worktree?.attention === 'missing'));
const branch = computed(() => (props.thread.workspace?.kind === 'worktree' ? props.thread.workspace.branch : undefined));
const setupFailed = computed(() => props.worktree?.setup?.status === 'failed' && props.worktree.threadId === threadId.value && working.value);
const stoppedLine = computed(() => {
  if (props.thread.status !== 'stopped') return undefined;
  switch (props.thread.lastTurn?.by) {
    case 'user':
      return 'projects.thread.stoppedByYou';
    case 'coordinator':
      return 'projects.thread.stoppedByCoordinator';
    default:
      return 'projects.thread.stopped';
  }
});
const browserLine = computed(() => {
  const { browser } = props.thread;
  if (browser === undefined) return undefined;
  let host = browser.url ?? '';
  try {
    host = new URL(host).host || host;
  } catch {
    host = browser.url ?? '';
  }
  const title = browser.control === 'user' ? 'projects.activity.browserTookOver' : working.value ? 'projects.activity.browserUsing' : 'projects.activity.browserUsed';
  return { id: browser.browserId, title, host };
});

const resolveThreadLink = inject(OpenThreadLinkKey, undefined);
provide(OpenThreadLinkKey, () => (target: string, messageId?: string) => {
  if (target === 'main') emit('openMessage', messageId);
  else if (target === threadId.value) void reveal(messageId);
  else {
    const open = resolveThreadLink?.();
    if (open !== undefined) open(target, messageId);
    else emit('switch', target);
  }
});

const composerRef = ref<InstanceType<typeof Composer>>();

function quote(payload: SelectionActionPayload): void {
  composerRef.value?.insertQuote(payload.quote, payload.action === 'comment' ? payload.comment : undefined);
}

watch(
  () => composerRef.value !== undefined && hasThreadQuotes(props.sessionId, threadId.value),
  (ready) => {
    if (!ready) return;
    for (const item of takeThreadQuotes(props.sessionId, threadId.value)) composerRef.value?.insertQuote(item.quote, item.comment, item.source);
  },
  { immediate: true, flush: 'post' },
);

const chatRef = ref<InstanceType<typeof ChatPane>>();
const panelScroll = usePanelScroll({
  identity: () => `${props.sessionId}:${threadId.value}`,
  snapshots: threadScrollSnapshots,
});
const scrollRef = panelScroll.scroller;
const dockRef = panelScroll.dock;
const showJump = panelScroll.showJump;
provide(RevealScrollKey, panelScroll);
provide(PinScrollKey, (el: HTMLElement, ms?: number) => panelScroll.hold(el, ms));
provide(MountRunsOnOpenKey, true);

async function reveal(messageId: string | undefined): Promise<boolean> {
  if (messageId === undefined) return true;
  await nextTick();
  const found = (await chatRef.value?.revealMessage(messageId)) === true;
  const el = scrollRef.value;
  if (found && el !== null && el.scrollHeight - el.clientHeight - el.scrollTop <= 2) panelScroll.follow();
  return found;
}

let request: { messageId: string; scrolls: number; busy: boolean } | undefined;
watch(() => [props.highlightMessageId, turns.value] as const, async ([messageId]) => {
  if (messageId !== request?.messageId) {
    request = messageId === undefined ? undefined : { messageId, scrolls: panelScroll.userScrolls(), busy: false };
  }
  const current = request;
  if (current === undefined || current.busy) return;
  const movedOn = (): boolean => panelScroll.userScrolls() !== current.scrolls;
  current.busy = true;
  const found = !movedOn() && (await reveal(current.messageId));
  current.busy = false;
  if (current === request && (found || movedOn())) emit('revealed');
}, { immediate: true, flush: 'post' });

const { armed: escArmed, press: pressEsc, reset: resetEsc } = useEscInterrupt({
  sessionId: () => `${props.sessionId}:${threadId.value}`,
  working: () => busy.value,
  interrupt,
});

function interrupt(): void {
  resetEsc();
  void actions.run('stopThread', () => projectActions().stopThread(props.sessionId, threadId.value));
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !busy.value || composerRef.value?.anyPopupOpen === true) return;
  event.preventDefault();
  event.stopPropagation();
  pressEsc();
}

type ComposerPayload = {
  text: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string }[];
};

function giveBack(scope: string, payload: ComposerPayload): void {
  const composer = composerRef.value;
  const text = payload.restoreText ?? payload.text;
  if (composer && scope === draftScope.value && !composer.isEmpty() && payload.attachments.length === 0) {
    composer.fillDraft(`\n\n${text}`, 'append');
    return;
  }
  restoreSendDraftAtOrigin(scope, { text, attachments: payload.attachments, restoreEntries: payload.restoreEntries, snapshot: payload.snapshot }, {
    activeSessionId: () => (composerRef.value ? draftScope.value : undefined),
    composer: () => {
      const current = composerRef.value;
      if (!current) return null;
      return {
        isComposerEmpty: () => current.isEmpty(),
        loadRecoveredDraft: (draft) => {
          current.loadForEdit(draft.text, draft.snapshot);
          if (draft.snapshot === undefined && draft.restoreEntries !== undefined) current.restoreDraftEntries(draft.restoreEntries);
          return true;
        },
      };
    },
  });
}

async function send(payload: ComposerPayload, delivery: 'queue' | 'steer'): Promise<void> {
  if (question.value !== undefined) {
    const answerScope = draftScope.value;
    const replied = await replyToQuestion(question.value, payload, respondQuestion);
    if (replied === 'failed') giveBack(answerScope, payload);
    if (replied !== 'skipped') return;
  }
  const content = buildPromptContent(payload);
  if (content.length === 0) return;
  panelScroll.follow();
  const untouched = props.turns.length === 0 && props.thread.title === t('projects.list.newTitle');
  const { sessionId } = props;
  const target = threadId.value;
  const scope = draftScope.value;
  try {
    await projectActions().submitThreadPrompt(sessionId, {
      promptId: `thread_${randomUUID()}`,
      agentId: target,
      delivery: payload.skills === undefined ? delivery : 'queue',
      content,
      ...(payload.skills !== undefined ? { skills: payload.skills } : {}),
      ...(payload.snapshot !== undefined ? { metadata: { kimi_code_composer: payload.snapshot } } : {}),
    });
  } catch (error) {
    giveBack(scope, payload);
    pushOperationFailure('submitPrompt', error, { sessionId });
    return;
  }
  const title = untouched ? titleFrom(payload.text) : '';
  if (title !== '') void actions.rename(target, title);
}

const commands = useThreadCommands({
  sessionId: () => props.sessionId,
  threadId: () => threadId.value,
  state: () => agentState.value,
  scope: () => draftScope.value,
  giveBack,
  onSent: () => panelScroll.follow(),
});

const reopening = ref(false);
async function continueInNewWorktree(): Promise<void> {
  if (reopening.value) return;
  reopening.value = true;
  const { id, status } = props.thread;
  if (status === 'interrupted') await actions.continueAll([id]);
  else if (status === 'failed' || status === 'stopped') await actions.retry(id);
  else {
    await actions.run('submitPrompt', () => projectActions().submitThreadPrompt(props.sessionId, {
      promptId: `thread_${randomUUID()}`,
      agentId: id,
      delivery: 'queue',
      content: [{ type: 'text', text: t('projects.thread.continueInNewWorktreePrompt') }],
    }));
  }
  reopening.value = false;
}

function titleFrom(text: string): string {
  const line = text.trim().split('\n', 1)[0] ?? '';
  const words = line.replace(/[.?!。？！].*$/, '').split(/\s+/).slice(0, 6).join(' ');
  return words.slice(0, 60);
}

async function onModel(model: string, effort?: ThinkingLevel): Promise<void> {
  await actions.run('updateThread', () => projectActions().updateThread(props.sessionId, threadId.value, {
    model,
    ...(effort !== undefined ? { thinking: effort } : {}),
  }));
}

const permission = computed(() => props.thread.effectivePermissionMode ?? 'yolo');
const composerThread = computed<ComposerThreadState>(() => ({
  agentId: threadId.value,
  modelId: modelId.value,
  thinking: thinking.value,
  ctxUsed: agentUsage.value?.contextTokens,
  ctxMax: agentUsage.value?.contextLimit,
  compacting: agentState.value?.compacting,
  compactQueued: pendingCompaction.value !== undefined,
  permission: permission.value,
  queued: queued.value,
}));
const threadMentions = computed(() => projectThreadMentions(props.sessionId, threadId.value));

function onPermission(mode: PermissionMode): void {
  if (mode === 'manual' || (mode === permission.value && props.thread.permissionMode === undefined)) return;
  void actions.run('updateThread', () => projectActions().updateThread(props.sessionId, threadId.value, { permissionMode: mode }));
}

function onAnswer(questionId: string, response: QuestionResponse): void {
  void respondQuestion(questionId, response);
}

function onDecide(response: ThreadApprovalResponse): void {
  if (approval.value !== undefined) void respondApproval(approval.value.id, response);
}

function focusComposer(): void {
  composerRef.value?.focus();
}

defineExpose({ focusComposer });
</script>

<template>
  <section class="thread-view" :class="{ 'is-expanded': expanded }" data-thread-view :aria-label="thread.title" @keydown="onKeydown">
    <header class="thread-view-head" :class="{ 'project-thread-head': expanded }">
      <template v-if="expanded">
        <button type="button" class="thread-view-up" :data-hint="t('projects.thread.backToChat')" :aria-label="projectName ? `${t('projects.thread.backToChat')}: ${projectName}` : t('projects.thread.backToChat')" @click="emit('collapse')">
          <Icon name="arrow-left" /><span>{{ projectName }}</span>
        </button>
        <span class="thread-view-rule" />
      </template>
      <span v-else class="thread-view-back">
        <IconButton v-if="isMobile" size="md" :label="t('mobile.back')" @click="emit('back')"><Icon name="chevron-left" size="lg" /></IconButton>
        <IconButton v-else size="sm" :label="t('projects.thread.back')" :tooltip="t('projects.thread.back')" @click="emit('back')"><Icon name="arrow-left" /></IconButton>
        <ThreadsDot corner :threads="otherThreads" />
      </span>
      <ThreadTitle :thread="thread" :threads="threads" :roles="roles" @switch="emit('switch', $event)" @rename="actions.rename(thread.id, $event)" @act="(action, target) => actions.act(action, target)" />
      <span class="thread-view-space" />
      <span class="thread-view-place" :class="{ 'is-warning': place.tone === 'warning' }" :data-hint="[place.text, place.detail].filter(Boolean).join('\n')">
        <Icon :name="place.icon" size="sm" /><span>{{ place.text }}</span>
      </span>
      <slot v-if="expanded" name="header-end" />
      <IconButton v-else size="sm" class="thread-view-expand" :label="t('projects.thread.expand')" :tooltip="t('projects.thread.expand')" @click="emit('expand')"><Icon name="expand" size="sm" /></IconButton>
    </header>

    <div ref="scrollRef" class="thread-view-scroll" @scroll="panelScroll.onScroll">
      <div class="thread-view-log">
        <p v-if="!loading && turns.length === 0 && queued.length === 0" class="thread-view-empty">{{ t('projects.thread.empty') }}</p>
        <ChatPane
          v-else
          ref="chatRef"
          :session-id="sessionId"
          :thread-id="thread.id"
          :turns="turns"
          :queued="queued"
          :working="working"
          :turn-active="running"
          :compaction="compaction"
          :pending-compaction="pendingCompaction"
          :session-loading="loading"
          :has-more-messages="hasMore"
          :loading-more="loadingMore"
          :loading-more-error="loadMoreError"
          :undoable="false"
          :cwd="thread.workspace?.path"
          @open-media="emit('openMedia', $event)"
          @quote-action="quote"
          @load-older-messages="emit('loadOlder')"
          @cancel-compaction="commands.cancelScheduled"
          @reorder-queue="({ from, to }) => projectActions().reorderQueuedThreadPrompt(sessionId, thread.id, from, to)"
        >
          <template #after-turn="{ turn }">
            <ModelSwitchLine v-for="item in switches.get(turn.id)" :key="`${item.at}:${item.to}`" class="thread-view-line" :item="item" />
          </template>
          <template #after-turns>
            <ActivityLine v-if="browserLine" class="thread-view-line" kind="browser" :title="browserLine.title" :suffix="browserLine.host" :target="isMobile ? undefined : browserLine.id" @open="emit('openBrowserTab', $event)" />
            <ActivityLine v-if="stoppedLine" class="thread-view-line" kind="stopped" :title="stoppedLine" />
            <ProjectQuestionCard v-if="question" ref="questionCard" :key="question.questionId" :question="question" :busy-kind="approvals.pendingQuestionActions[question.questionId]" @answer="onAnswer" @dismiss="dismissQuestion" @reply-in-chat="focusComposer" @visible="(shown, below) => { questionShown = shown; questionBelow = below; }" />
          </template>
        </ChatPane>
      </div>
    </div>

    <div class="thread-view-jump"><JumpToBottomPill :show="showJump" :label="t('conversation.newMessages')" @click="panelScroll.follow()" /></div>

    <div ref="dockRef" class="thread-view-dock">
      <ThreadNotice v-if="folderDeleted" :title="t('projects.thread.folderDeleted')" :action="working || thread.status === 'queued' ? undefined : t('projects.thread.continueInNewWorktree')" action-icon="tower-continue-in-worktree" :busy="reopening" @act="continueInNewWorktree">
        <i18n-t v-if="branch" keypath="projects.thread.folderDeletedBody" scope="global"><template #branch><code>{{ branch }}</code></template></i18n-t>
        <template v-else>{{ t('projects.thread.folderDeletedNoBranch') }}</template>
      </ThreadNotice>
      <ThreadNotice v-else-if="thread.status === 'failed'" :title="t('projects.thread.failed')" :text="thread.lastTurn?.reason" :action="t('projects.thread.retry')" action-icon="tower-retry-thread" @act="actions.retry(thread.id)" />
      <ThreadNotice v-else-if="thread.status === 'interrupted'" :title="t('projects.thread.interruptedTitle')" :text="t('projects.thread.interruptedBody')" :action="t('projects.thread.continue')" action-icon="tower-continue-thread" @act="actions.continueAll([thread.id])" />
      <ThreadNotice v-else-if="wait" quiet :icon="wait.icon" :title="wait.title" :text="wait.text" :action="wait.action" action-icon="tower-retry-thread" @act="actions.retry(thread.id)" />
      <ThreadNotice v-else-if="thread.status === 'queued' && !compaction" quiet :icon="queuedIcon" :title="t('projects.thread.waitingToStart')" :text="waitReasonText(t, locale, thread)" />
      <ThreadNotice v-else-if="setupFailed" :title="t('projects.thread.setupFailed')" :text="t('projects.thread.setupFailedBody')" />
      <ThreadNotice v-if="thread.mainFolderChanges" :title="t('projects.thread.mainFolderChanges')" :text="thread.mainFolderChanges.files.join(', ')" />
      <ProjectQuestionHint v-if="question && !questionShown" :count="Math.max(1, questionsOpen)" :below="questionBelow" @show="questionCard?.reveal()" />
      <component :is="approvalCard" v-if="approval && approvalCard" :key="approval.id" :block="approval.block" :request-id="approval.id" :busy="approvalBusy" :cwd="thread.workspace?.path" class="dock-approval" @decide="onDecide" />
      <Composer
        ref="composerRef"
        variant="thread"
        :thread="composerThread"
        :builtin-commands="THREAD_SLASH_COMMANDS"
        :permission-modes="PROJECT_PERMISSION_MODES"
        :thread-mentions="threadMentions"
        :draft-scope-key="draftScope"
        :placeholder-text="question && acceptsOwnAnswer ? t('projects.thread.ownAnswer') : titled(t, 'projects.thread.message', { title: thread.title })"
        :answering="question !== undefined && acceptsOwnAnswer"
        :working-override="busy"
        :interrupt-armed="escArmed"
        @select-model="onModel"
        @select-permission="onPermission"
        @submit="send($event, 'queue')"
        @steer="send($event, 'steer')"
        @command="commands.run"
        @steer-queued="actions.run('sendQueuedNow', () => projectActions().sendQueuedNow(sessionId, thread.id, $event))"
        @interrupt="interrupt"
      />
    </div>
  </section>
</template>

<style scoped>
.thread-view { position: relative; flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--color-bg); color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-base); container-type: inline-size; }
.thread-view-head {
  position: relative;
  z-index: 3;
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 44px;
  padding: 0 12px 0 10px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  font-weight: var(--weight-medium);
  user-select: none;
}
.is-expanded > .thread-view-head { height: 48px; padding-left: 16px; }
.thread-view-back { position: relative; flex: none; display: flex; }
.thread-view-up {
  flex: 0 1 auto;
  min-width: 60px;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  margin-left: -6px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--color-text-muted);
  font: inherit;
  cursor: pointer;
}
.thread-view-up:hover { background: var(--color-hover); color: var(--color-text); }
.thread-view-up > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-view-up > svg { flex: none; }
.thread-view-rule { flex: none; width: 0; height: 16px; margin: 0 6px; border-left: var(--p-hairline) solid var(--color-line-strong); }
.thread-view-space { flex: 1; }
.thread-view-place { flex: 0 10 auto; min-width: 20px; display: flex; align-items: center; gap: 6px; margin: 0 6px 0 12px; color: var(--color-text-muted); font-size: var(--text-xs); font-weight: var(--weight-regular); }
.thread-view-place.is-warning { color: var(--color-warning); }
.thread-view-place > svg { flex: none; }
.thread-view-place > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thread-view-scroll { flex: 1; min-height: 0; overflow: hidden auto; scrollbar-width: none; overscroll-behavior: contain; mask-image: linear-gradient(#000 calc(100% - 20px), transparent); }
.thread-view-log { max-width: 776px; margin: 0 auto; padding: 8px 10px 24px; }
.thread-view-line { margin-top: 14px; }
/* Below a message card the gap is 12px, as everywhere around cards. */
.thread-view-log :deep(:is(
  .chat-row:has(> .project-message-turn:last-child > .pm:last-child),
  .chat-row:has(> .a-msg:last-child > :is(.a-sent, .project-line:has(> .pm)):last-child),
  .chat-row:has(> .a-msg:last-child > .block-list:last-child > .history-row:last-child > .project-line > .pm)
) + .thread-view-line) { margin-top: 12px; }
.thread-view-empty { margin: 16px 14px; color: var(--color-text-muted); }
.thread-view-jump { position: relative; display: flex; justify-content: center; height: 0; }
.thread-view-dock { flex: none; width: 100%; max-width: 792px; margin: 0 auto; padding: 0 2px 2px; }
.thread-view-dock > :deep(:is(.thread-notice, .pq-hint, .dock-approval)) { margin-inline: 14px; }
.thread-view-dock > .pq-hint { margin-bottom: var(--space-1); }
@container (max-width: 420px) { .thread-view-place > span { display: none; } }
</style>
