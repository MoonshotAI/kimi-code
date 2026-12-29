<script setup lang="ts">
import { docToText, composerSnapshotDocument, parseComposerSnapshot, type ComposerDocumentSnapshot, parseAttachmentLinks, serializeMention, stripAttachmentLinks } from '../../editor/model';
import { browserReferenceAnchor, useComposerBrowserReferenceHost } from '../composer/browserReferences';
import BrowserReferenceDetails from '../composer/BrowserReferenceDetails.vue';
import { useBrowserReferenceDetails } from '../composer/browserReferenceDetails';
import { composerSnapshotFromMetadata, rebindComposerSnapshotMedia, editRefillAttachments, SELECTION_QUOTE_ENABLED, isContextClick, selectionHitByPointer, selectionOwnedByRoot, selectionQuoteAnchor, type SelectionActionPayload, type SelectionQuoteAnchor } from '../../client/lib';
import { computed, inject, nextTick, onBeforeUnmount, onMounted, onUnmounted, provide, reactive, ref, watch, watchSyncEffect, type Component } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { ChatTurn, ApprovalBlock, OpenMediaRequest, ToolMedia, QueuedPromptView, TurnAttachment, UIQuestion, TurnFileChange } from '../../core/client/types';
import type { ModelContextSnapshot } from '../../core/conversation';
import type { AppSessionRatingResponse, AppSessionWorktree, CompactionStatus } from '../../core/api';
import { collectTurnImages, formatProviderErrorMessage, turnAttachmentToMedia } from '../../core/client';
import ToolCall from './ToolCall.vue';
import { BrowserToolContextKey } from './tool-calls/browserToolContext';
import { browserToolContexts } from './tool-calls/browserToolPresentation';
import { CronToolContextKey, cronToolContexts } from './tool-calls/cronToolContext';
import { createLineArrivals } from './lineArrivals';
import { TowerLineGateKey } from '../../ui/icons/towerMotion';
import BlockList from './BlockList.vue';
import TranscriptList from './TranscriptList.vue';
import { settledSteerTurnIdsFor, syncSettledSteerTurnIds } from './steerContinuationState';
import { FilePathLabelKey, PinScrollKey, RevealScrollKey, TranscriptScrollKey } from '../../core/contracts';
import { foldersOfReader, shortFilePath } from '../lib/displayPath';
import ActivityRun from './ActivityRun.vue';
import CreateProgressBlock from '../worktree/CreateProgressBlock.vue';
import TurnFold from './TurnFold.vue';
import RequestDebugRow from './RequestDebugRow.vue';
import ContextCueRow from './ContextCueRow.vue';
import SessionContextPrelude from './SessionContextPrelude.vue';
import TurnFilesSummary from './TurnFilesSummary.vue';
import BrowserSources from './tool-calls/browser/BrowserSources.vue';
import NotificationCard from './NotificationCard.vue';
import { createHistoryImageCache, HistoryImageCacheKey, Markdown, tableSelectionContextText } from '../../markdown';
import { tagImageResolver } from '../../markdown/lib/historyImages';
import { FetchTurnFileChangesKey, LatestNotifyToolCallIdKey, ModelDisplayKey, NotifyUserEnabledKey, ResolveAgentModelKey, ResolveAgentTaskIdKey, ResolveAgentTaskStateKey, ResolveSwarmMembersKey, SelectionContextMenuKey, SessionRatingKey, SubagentEffortKey } from '../../client/contracts';
import { useTurnFileStats } from './useTurnFileStats';
import { editedFileCount } from '../lib/fileStaleness';
import ThinkingBlock from './ThinkingBlock.vue';
import SessionRatingRow from './SessionRatingRow.vue';
import ActivityNotice from './ActivityNotice.vue';
import LiveCompactionRow from './LiveCompactionRow.vue';
import CronNotice from './CronNotice.vue';
import GoalNotice from './GoalNotice.vue';
import { projectsStore, sessionsStore, configStore, warningsStore } from '../../client/stores';
import PeerIcon from './PeerIcon.vue';
import ProjectLine from './ProjectLine.vue';
import ProjectMessage from './ProjectMessage.vue';
import FileAttachmentPills from './FileAttachmentPills.vue';
import ProjectMessageTurn from './ProjectMessageTurn.vue';
import { ProjectChatContextKey, createProjectChatContext } from './projectChatContext';
import { groupFoldId, THREAD_BRIEF_REF } from './projectMessageView';
import { useProjectTranscript } from './useProjectTranscript';
import MessageTime from './MessageTime.vue';
import MediaLightbox from './MediaLightbox.vue';
import { openFileContextMenu } from './fileContextMenu';
import { createChatFilePathResolver, imageSourceIn, turnToolFilePaths } from './turnFilePathIndex';
import { createTurnSearchIndexCache, turnSearchCacheKey, type TurnSearchContext } from './turnSearchText';
import type { CompiledSearchSegments } from '../../core/lib';
import MediaRail from './MediaRail.vue';
import WorkingIndicator from './WorkingIndicator.vue';
import TurnFailedCard from './TurnFailedCard.vue';
import { retryDelayLabel, retryRawReason, retryTooltipText, type ChatTurnRetry } from './retryPresentation';
import SelectionActionBubble from './SelectionActionBubble.vue';
import TableSelectionContextMenu from './TableSelectionContextMenu.vue';
import { Icon, IconButton, Spinner, Button, Tooltip } from '../../ui';
import { invalidateImageBlobsForSession, useActivityRunFolding, useConfirmDialog, useDebugContextOverlay, useIsMobile, useTaskActions, useTurnFolding, useWorkspaceFiles, useActiveSkills, usePromptPipeline, useActiveSession } from '../../client/composables';
import { panelApiKey } from '../../client/panel';
import { copyTextToClipboard, formatMessageTime, formatTokens, normalizeToolName, sessionWorktreeHoldsPrompts } from '../../core/lib';
import { attachmentTargetFor, buildMessageCopyFlavor } from '../../editor/features/attachment';
import { canUndoSkillActivation, canUndoSkillActivations, skillActivationEditText, skillActivationsBubbleText, skillActivationsEditText, skillSnapshotWithVariantPaths, skillActivationHasPill, startMentionSelectionSync } from '../../editor/features/mention';
import { ComposerText, copyComposerSnapshot, copyTextWithFlavor } from '../../editor/transcript';
import { activityRunTailIndex as getActivityRunTailIndex, canCopyUserTurn, continuationChains, estimateUserTurnHeight, isoMs, flattenAssistantFold, latestNotifyToolCallId, latestSettledDaemonTurnIds, mergeChainFileChanges, renderBlockKey, splitAssistantFold, toolNoteCue, streamingTailIndex as getStreamingTailIndex, turnInteractionParked, turnActivitySeedMs, turnBlocks, turnHasOutput, turnToMarkdown, turnVisibleFinalText, userTurnDisplayText, type AssistantFold, type AssistantRenderBlock } from '../chatTurnRendering';
import { projectActions } from '../../client/composables/projectActions';

const { t, locale } = useI18n();
const mediaLabels = computed(() => ({
  image: t('composer.attachmentImage'),
  video: t('composer.attachmentVideo'),
}));
const pastedTextMeta = (lineCount: number): string => t('composer.pastedTextLines', { n: lineCount }, lineCount);

const isMobile = useIsMobile();
const queueSteerLabel = computed(() => t(isMobile.value ? 'composer.queueSteerMobile' : 'composer.queueSteer'));
const { activeSessionId } = useActiveSession();
const { cancelScheduledCompaction: cancelMainCompaction, unqueue: unqueueMain } = usePromptPipeline();
const { skills } = useActiveSkills();
const { resolveImageUrl } = useWorkspaceFiles();
const { experimentalFlags } = storeToRefs(configStore());
const { pushWarning } = warningsStore();
const { detachTask } = useTaskActions();
const browserReferenceHost = useComposerBrowserReferenceHost();

const { confirm } = useConfirmDialog();

const { turnFolding } = useTurnFolding();
const { activityRunFolding } = useActivityRunFolding();

onUnmounted(() => {
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
  if (copiedConversationTimer !== null) {
    clearTimeout(copiedConversationTimer);
    copiedConversationTimer = null;
  }
  if (undoFallbackTimer !== null) {
    clearTimeout(undoFallbackTimer);
    undoFallbackTimer = null;
  }
});

const props = withDefaults(
  defineProps<{
    turns: ChatTurn[];
    sessionId?: string | null;
    threadId?: string;
    forkEnabled?: boolean;
    forkPending?: boolean;
    cwd?: string;
    worktree?: AppSessionWorktree | null;
    turnFilesInteractive?: boolean;
    approvals?: { approvalId: string; block: ApprovalBlock; agentName?: string; toolCallId?: string }[];
    questions?: UIQuestion[];
    turnActive?: boolean;
    revealTurnId?: string | null;
    working?: boolean;
    sessionLoading?: boolean;
    compaction?: CompactionStatus | null;
    hasMoreMessages?: boolean;
    loadingMore?: boolean;
    loadingMoreError?: boolean;
    isFollowing?: boolean;
    readOnly?: boolean;
    undoable?: boolean;
    selectionActions?: boolean;
    inspector?: boolean;
    windowHistory?: boolean;
    renderAllHistory?: boolean;
    /** The transcript search is open. A Tower Project chat then renders all of its history, folded messages included. */
    searchOpen?: boolean;
    pinnedRowKey?: string | null;
    historyState?: Map<string, unknown>;
    queued?: QueuedPromptView[];
    pendingCompaction?: { promptId: string; instruction?: string } | null;
    interruptedTurnId?: string | null;
    turnFailed?: boolean;
    turnRelogin?: boolean;
    turnError?: { code?: string; message?: string; statusCode?: number; requestId?: string; endReason?: string } | null;
    turnRetry?: ChatTurnRetry | null;
    modelContext?: ModelContextSnapshot | null;
  }>(),
  {
    approvals: () => [],
    questions: () => [],
    worktree: null,
    turnFilesInteractive: true,
    turnActive: false,
    revealTurnId: null,
    working: false,
    compaction: null,
    hasMoreMessages: false,
    loadingMore: false,
    loadingMoreError: false,
    isFollowing: false,
    readOnly: false,
    undoable: true,
    selectionActions: true,
    forkEnabled: false,
    forkPending: false,
    inspector: false,
    windowHistory: false,
    renderAllHistory: false,
    searchOpen: false,
    pinnedRowKey: null,
    queued: () => [],
    pendingCompaction: null,
    interruptedTurnId: null,
    turnFailed: false,
    turnRelogin: false,
    turnError: null,
    turnRetry: null,
    modelContext: null,
  },
);

const { debugModeEnabled, showDebugContext } = useDebugContextOverlay();
const contextPrelude = computed(() => {
  const snapshot = showDebugContext.value ? props.modelContext : null;
  return snapshot?.system_prompt !== undefined || (snapshot?.tools?.length ?? 0) > 0 ? snapshot : null;
});

const worktreeAnchorTurnId = computed<string | null>(() => {
  if (props.worktree === null || props.hasMoreMessages) return null;
  return props.turns.find((turn) => turn.role === 'user')?.id ?? null;
});
const worktreeHoldsPrompts = computed(() =>
  sessionWorktreeHoldsPrompts({ worktree: props.worktree ?? undefined }),
);

defineSlots<{
  'after-turn'?: (props: { turn: ChatTurn }) => unknown;
  'after-turns'?: () => unknown;
  'assistant-reply-actions'?: (props: { turn: ChatTurn | undefined }) => unknown;
  'assistant-reply-status'?: (props: { turn: ChatTurn | undefined }) => unknown;
}>();

const topSentinelRef = ref<HTMLElement | null>(null);
let topSentinelObserver: IntersectionObserver | null = null;

function historyScrollRoot(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
}

function observeTopSentinel(): void {
  topSentinelObserver?.disconnect();
  topSentinelObserver = null;
  if (isMobile.value || !topSentinelRef.value || typeof IntersectionObserver === 'undefined') return;
  const root = historyScrollRoot(topSentinelRef.value);
  topSentinelObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (
        entry?.isIntersecting &&
        props.hasMoreMessages &&
        !props.loadingMore &&
        !props.loadingMoreError &&
        !props.sessionLoading &&
        !props.isFollowing
      ) {
        emit('loadOlderMessages');
      }
    },
    { root, rootMargin: `${root?.clientHeight ?? 0}px 0px 0px 0px`, threshold: 0 },
  );
  topSentinelObserver.observe(topSentinelRef.value);
}

onMounted(observeTopSentinel);
onUnmounted(() => {
  topSentinelObserver?.disconnect();
  topSentinelObserver = null;
});

const chatRootRef = ref<HTMLElement | null>(null);
let stopMentionSelectionSync: (() => void) | null = null;
onMounted(() => {
  stopMentionSelectionSync = startMentionSelectionSync(() => chatRootRef.value);
});
onUnmounted(() => {
  stopMentionSelectionSync?.();
  stopMentionSelectionSync = null;
});
watch(
  () => [props.hasMoreMessages, props.loadingMore, props.loadingMoreError],
  () => {
    void nextTick().then(observeTopSentinel);
  },
);

function turnStateSettled(state: ChatTurn['daemonTurnState']): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled';
}

const streamingTurnId = computed<string | null>(() => {
  const last = props.turns.at(-1);
  if (last === undefined) return null;
  if (props.revealTurnId && last.id === props.revealTurnId) return last.id;
  if (!props.turnActive) return null;
  return last.role === 'assistant' && !turnStateSettled(last.daemonTurnState) ? last.id : null;
});

const assistantTurnGroups = computed(() => {
  const groups = new Map<string, ChatTurn[]>();
  for (const turn of props.turns) {
    if (turn.role !== 'assistant') continue;
    const key = turn.daemonTurnId !== undefined ? `d${turn.daemonTurnId}` : turn.id;
    const group = groups.get(key);
    if (group) group.push(turn);
    else groups.set(key, [turn]);
  }
  return groups;
});

const lastAssistantGroup = computed<ChatTurn[] | undefined>(() => {
  let last: ChatTurn[] | undefined;
  for (const group of assistantTurnGroups.value.values()) last = group;
  return last;
});

function groupSettled(group: readonly ChatTurn[]): boolean {
  const state = group[group.length - 1]?.daemonTurnState;
  if (state !== undefined) return turnStateSettled(state);
  if (group.some((turn) => turn.id === streamingTurnId.value)) return false;
  if (!props.working) return true;
  return lastAssistantGroup.value !== group;
}

const assistantTurnChains = computed(() => continuationChains(assistantTurnGroups.value.values()));

function chainSettled(chain: readonly ChatTurn[][]): boolean {
  const tail = chain.at(-1);
  if (tail === undefined || tail.at(-1)?.daemonTurnContinuation === 'turn') return false;
  return groupSettled(tail);
}

function forkEntryAvailable(turn: ChatTurn): boolean {
  if (!props.forkEnabled || props.readOnly || props.inspector || turn.daemonTurnId === undefined || turn.forkTurnIndex === undefined) return false;
  if (turn.daemonTurnContinuation === 'turn') return false;
  const group = assistantTurnGroups.value.get(`d${turn.daemonTurnId}`);
  return group?.at(-1)?.id === turn.id && groupSettled(group);
}

function forkAssistantRun(turn: ChatTurn): void {
  if (props.forkPending || !forkEntryAvailable(turn) || turn.forkTurnIndex === undefined) return;
  emit('forkTurn', { turnIndex: turn.forkTurnIndex });
}

const liveTurnKeys = new Set<string>();
function liveTurnKey(turnId: number): string {
  return `${props.sessionId ?? ''}:${turnId}`;
}
watchSyncEffect(() => {
  for (const group of assistantTurnGroups.value.values()) {
    const turnId = group[0]!.daemonTurnId;
    if (turnId !== undefined && !groupSettled(group)) liveTurnKeys.add(liveTurnKey(turnId));
  }
});

const turnFileChangesById = computed(() => {
  const map = new Map<string, { changes: TurnFileChange[]; daemonTurnId: number; expected?: number }>();
  if (props.inspector) return map;
  for (const chain of assistantTurnChains.value) {
    if (!chainSettled(chain)) continue;
    const segmentIds = chain.flatMap((group) => {
      const turnId = group[0]!.daemonTurnId;
      return turnId === undefined ? [] : [turnId];
    });
    const daemonTurnId = segmentIds.at(-1);
    if (daemonTurnId === undefined) continue;
    const anchorId = chain.at(-1)!.at(-1)!.id;
    const fetchedSegments = segmentIds.map((turnId) => fetchedFileStats.value.get(turnId));
    if (fetchedSegments.some((fetched) => fetched === 'pending')) {
      if (!segmentIds.some((turnId) => liveTurnKeys.has(liveTurnKey(turnId)))) continue;
      const expected = editedFileCount(chain.flat(), props.cwd);
      if (expected > 0) map.set(anchorId, { changes: [], daemonTurnId, expected });
      continue;
    }
    const changes = mergeChainFileChanges(segmentIds.flatMap((turnId, index) => {
      const fetched = fetchedSegments[index];
      return Array.isArray(fetched) ? [{ turnId, changes: fetched }] : [];
    }));
    if (changes.length === 0) continue;
    map.set(anchorId, { changes, daemonTurnId });
  }
  return map;
});

const fetchTurnFileChanges = inject(FetchTurnFileChangesKey, undefined);
const sessionRating = inject(SessionRatingKey, undefined);
const ratingTurnId = computed(() => {
  const last = props.turns.at(-1);
  return last?.role === 'assistant' ? last.id : undefined;
});
const ratingView = computed(() => {
  if (sessionRating === undefined || !props.sessionId || props.inspector) return undefined;
  const view = sessionRating.view(props.sessionId);
  return view.phase === 'closed' ? undefined : view;
});

function ratingShown(appearanceId: string): void {
  if (!props.sessionId) return;
  sessionRating?.shown(props.sessionId, appearanceId);
}

function selectRating(response: AppSessionRatingResponse): void {
  if (!sessionRating || !props.sessionId || ratingView.value === undefined) return;
  sessionRating.select(props.sessionId, ratingView.value.appearanceId, response);
}

function undoRating(): void {
  if (!sessionRating || !props.sessionId || ratingView.value === undefined) return;
  sessionRating.undo(props.sessionId, ratingView.value.appearanceId);
}

const ratingStandalone = computed(() => {
  if (ratingView.value === undefined) return false;
  if (ratingTurnId.value === undefined) return true;
  const index = props.turns.length - 1;
  const turn = props.turns[index]!;
  if (turn.id === streamingTurnId.value || forkEntryAvailable(turn)) return false;
  return !assistantRunHasOutput(index) || (assistantRunFinalText(index).trim().length === 0 && turnTimeLabel(turn) === '');
});
const TURN_FILE_STATS_LIMIT = 3;
const fetchedFileStats = useTurnFileStats(
  () => latestSettledDaemonTurnIds(assistantTurnChains.value, groupSettled, TURN_FILE_STATS_LIMIT),
  () => !props.inspector,
  fetchTurnFileChanges,
);

const showWorking = computed(() => props.working);

const sessionLoadingVisible = ref(false);
let sessionLoadingTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => props.sessionLoading,
  (loading) => {
    if (sessionLoadingTimer) {
      clearTimeout(sessionLoadingTimer);
      sessionLoadingTimer = null;
    }
    if (loading) {
      sessionLoadingTimer = setTimeout(() => {
        sessionLoadingTimer = null;
        sessionLoadingVisible.value = true;
      }, 250);
    } else {
      sessionLoadingVisible.value = false;
    }
  },
  { immediate: true },
);
onUnmounted(() => {
  if (sessionLoadingTimer) clearTimeout(sessionLoadingTimer);
});
const isCompacting = computed(() => props.compaction?.status === 'running');
const showMascot = computed(() => showWorking.value || isCompacting.value || props.turns.length > 0);

const localSettledSteerTurnIds = reactive(new Set<string>());

function hasFollowingAssistantOutput(index: number): boolean {
  return index >= 0 && props.turns
    .slice(index + 1)
    .some((turn) => turn.role === 'assistant' && turnHasOutput(turn));
}

function isSteerSettled(turnId: string): boolean {
  return settledSteerTurnIdsFor(props.sessionId, localSettledSteerTurnIds).has(turnId);
}

watch(
  () => [props.sessionId, props.turns, props.sessionLoading] as const,
  ([sessionId, turns, sessionLoading]) => {
    syncSettledSteerTurnIds(sessionId, localSettledSteerTurnIds, turns, sessionLoading);
  },
  { immediate: true, flush: 'sync' },
);

const latestSteer = computed(() => {
  for (let i = props.turns.length - 1; i >= 0; i--) {
    const turn = props.turns[i]!;
    if (turn.role !== 'user' || turn.steered !== true || turn.steerPhase === undefined) continue;
    for (let j = i + 1; j < props.turns.length; j++) {
      const after = props.turns[j]!;
      if (after.role === 'user' && after.steered !== true) return undefined;
    }
    return { turn, index: i, phase: turn.steerPhase };
  }
  return undefined;
});

function steerContinuationStarted(index: number): boolean {
  if (index < 0) return false;
  const turn = props.turns[index];
  if (turn !== undefined && isSteerSettled(turn.id)) return true;
  return hasFollowingAssistantOutput(index);
}

function steerReceiptPhase(turn: ChatTurn): 'sending' | 'accepted' | 'injected' | undefined {
  if (turn.role !== 'user' || turn.steered !== true) return undefined;
  if (turn.steerPhase !== 'injected') return turn.steerPhase;
  if (isSteerSettled(turn.id)) return undefined;
  return steerContinuationStarted(props.turns.indexOf(turn)) ? undefined : 'injected';
}

function steerReceiptText(turn: ChatTurn): string {
  const phase = steerReceiptPhase(turn);
  if (phase === undefined) return '';
  return t(phase === 'injected' ? 'conversation.steerRead' : 'conversation.steerUnread');
}

function steerReceiptTooltip(turn: ChatTurn): string {
  const phase = steerReceiptPhase(turn);
  return t(phase === 'injected' ? 'conversation.steerInjectedTooltip' : 'conversation.steerWaitingTooltip');
}

const showLiveCompaction = computed(() => isCompacting.value || props.pendingCompaction !== null && props.pendingCompaction !== undefined);

// Unread steers are optimistic user turns waiting for the running turn to
// finish; once compaction is scheduled it runs before them. Insert the live
// compaction row ahead of the first not-yet-injected trailing steer so the
// transcript order matches execution: current turn → compaction → steers → queue.
const liveCompactionBeforeIndex = computed(() => {
  if (!showLiveCompaction.value) return -1;
  let index = props.turns.length;
  while (index > 0) {
    const turn = props.turns[index - 1]!;
    if (turn.role === 'user' && turn.steered === true && (turn.steerPhase === 'sending' || turn.steerPhase === 'accepted')) {
      index -= 1;
      continue;
    }
    break;
  }
  return index;
});

const activeRetry = computed(() => (showWorking.value && !isCompacting.value ? (props.turnRetry ?? null) : null));
const isRetrying = computed(() => activeRetry.value !== null);
const retryNow = ref(0);
let retryDeadline = 0;
let retryCountdownTimer: ReturnType<typeof setInterval> | null = null;

function clearRetryCountdown(): void {
  if (retryCountdownTimer !== null) {
    clearInterval(retryCountdownTimer);
    retryCountdownTimer = null;
  }
}

watch(
  () => {
    const retry = activeRetry.value;
    if (!retry) return null;
    return [
      retry.nextAttempt,
      retry.maxAttempts,
      retry.delayMs ?? '',
      retry.statusCode ?? '',
      retry.errorName ?? '',
      retry.errorMessage ?? '',
    ].join(':');
  },
  (key) => {
    clearRetryCountdown();
    retryDeadline = 0;
    const retry = activeRetry.value;
    if (key === null || !retry || retry.delayMs === undefined || retry.delayMs <= 0) return;
    const start = Date.now();
    retryNow.value = start;
    retryDeadline = start + retry.delayMs;
    retryCountdownTimer = setInterval(() => {
      retryNow.value = Date.now();
      if (retryNow.value >= retryDeadline) clearRetryCountdown();
    }, 1000);
  },
  { immediate: true },
);
onUnmounted(clearRetryCountdown);

const displayRetry = computed<ChatTurnRetry | null>(() => {
  const retry = activeRetry.value;
  if (!retry || retry.delayMs === undefined || retry.delayMs <= 0 || retryDeadline === 0) return retry;
  return { ...retry, delayMs: Math.max(0, retryDeadline - retryNow.value) };
});
const retryReason = computed(() => (displayRetry.value ? retryRawReason(displayRetry.value) : ''));
const retryTooltip = computed(() => (displayRetry.value ? retryTooltipText(displayRetry.value, t, locale.value) : ''));

// The accessible status stays stable while the visual countdown ticks once per second,
// so the `role="status"` live region does not re-announce every second.
const workingLabelDetail = computed(() => {
  const retry = displayRetry.value;
  return retry === null ? null : retryDelayLabel(retry, t, locale.value);
});

const workingLabel = computed(() => {
  const retry = activeRetry.value;
  if (retry !== null) {
    return t('conversation.workingRetry', { n: retry.nextAttempt, max: retry.maxAttempts });
  }
  const steer = latestSteer.value;
  if (steer !== undefined) {
    if (steer.phase === 'sending') return t('conversation.steerSending');
    if (steer.phase === 'accepted') return t('conversation.steerWaiting');
    if (!steerContinuationStarted(steer.index)) return t('conversation.steerInjected');
  }
  const last = props.turns.at(-1);
  const hasOutput =
    last?.role === 'assistant' &&
    (last.text.trim().length > 0 ||
      (last.thinking?.trim().length ?? 0) > 0 ||
      (last.tools?.length ?? 0) > 0);
  return t(hasOutput ? 'conversation.working' : 'conversation.requesting');
});

const browserContextsMap = computed(() => browserToolContexts(props.turns));
provide(BrowserToolContextKey, browserContextsMap);
const cronContextsMap = computed(() => cronToolContexts(props.turns));
provide(CronToolContextKey, cronContextsMap);
const latestNotifyId = computed(() => latestNotifyToolCallId(props.turns));
provide(LatestNotifyToolCallIdKey, latestNotifyId);
const lineArrivals = createLineArrivals();
watch(
  () => [props.sessionId, props.turns, props.turns.length, props.turns[0]?.id, props.sessionLoading === true || props.loadingMore] as const,
  ([sessionId, turns, , , loading]) => lineArrivals.sync({ sessionId, turns, loading }),
  { immediate: true },
);
provide(TowerLineGateKey, lineArrivals);
const notifyUserEnabled = computed(
  () => experimentalFlags.value['notify_user'] === true,
);
provide(NotifyUserEnabledKey, notifyUserEnabled);

const emit = defineEmits<{
  openMedia: [payload: OpenMediaRequest];
  copyConversationCopied: [];
  editMessage: [payload: { text: string; attachments?: TurnAttachment[]; snapshot?: ComposerDocumentSnapshot; turnId: string }];
  loadOlderMessages: [options?: { manual?: boolean }];
  editQueued: [promptId: string];
  reorderQueue: [payload: { from: number; to: number }];
  steerQueued: [promptId: string];
  resumeTurn: [];
  relogin: [];
  forkTurn: [payload: { turnIndex: number }];
  quoteAction: [payload: SelectionActionPayload];
  cancelCompaction: [];
}>();

const panelApi = inject(panelApiKey, undefined);

const onOpenMedia = (payload: OpenMediaRequest) =>
  emit('openMedia', { ...payload, images: payload.images ?? collectTurnImages(props.turns) });
function cancelScheduledCompaction(): void {
  if (props.threadId === undefined) void cancelMainCompaction();
  else emit('cancelCompaction');
}
const onDetach = (toolCallId: string) => void detachTask(toolCallId);

const selectionContextMenu = inject(SelectionContextMenuKey, undefined);
const tableSelectionMenuRef = ref<InstanceType<typeof TableSelectionContextMenu> | null>(null);
const selectionBubble = ref<SelectionQuoteAnchor | null>(null);
const selectionKeyboard = ref(false);
const selectionActionsOn = computed(() => props.selectionActions && SELECTION_QUOTE_ENABLED);
let selectionPointerDown = false;
let selectionDismissed = false;

function refreshSelectionBubble(pointer?: { x: number; y: number }): void {
  if (!SELECTION_QUOTE_ENABLED) return;
  setTimeout(() => {
    const anchor = selectionDismissed ? null : selectionQuoteAnchor(window.getSelection());
    if (anchor !== null) {
      const prev = selectionBubble.value;
      const carry =
        prev !== null && prev.quote === anchor.quote && prev.x === anchor.x && prev.y === anchor.y && prev.bottom === anchor.bottom ? prev : null;
      const px = pointer?.x ?? carry?.px;
      const py = pointer?.y ?? carry?.py;
      if (px !== undefined && py !== undefined) {
        anchor.px = px;
        anchor.py = py;
      }
    }
    selectionBubble.value = anchor;
  }, 0);
}

function onChatMouseup(e: MouseEvent): void {
  if (selectionContextMenu !== undefined && isContextClick(e)) return;
  selectionKeyboard.value = false;
  refreshSelectionBubble(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : undefined);
}

function onChatPointerdown(): void {
  selectionPointerDown = true;
  selectionKeyboard.value = false;
}

function onChatContextMenu(event: MouseEvent): void {
  openFileContextMenu(event, props.cwd);
  if (event.defaultPrevented) {
    if (selectionBubble.value !== null) onSelectionBubbleClose();
    return;
  }
  const target = event.target;
  if (target instanceof HTMLElement && target.isContentEditable) return;
  const tableSelection = tableSelectionContextText(target);
  if (tableSelection !== null && target instanceof Element) {
    const wrapper = target.closest<HTMLElement>('.table-node-wrapper');
    if (wrapper) {
      event.preventDefault();
      selectionPointerDown = false;
      if (selectionBubble.value !== null) onSelectionBubbleClose();
      void tableSelectionMenuRef.value?.show(wrapper, event.clientX, event.clientY);
      return;
    }
  }
  if (selectionContextMenu === undefined) return;
  const selection = window.getSelection();
  if (!selectionOwnedByRoot(selection, chatRootRef.value, event) || !selectionHitByPointer(selection, event)) return;
  event.preventDefault();
  selectionPointerDown = false;
  refreshSelectionBubble(selectionBubble.value === null ? { x: event.clientX, y: event.clientY } : undefined);
  selectionContextMenu(selection!.toString());
}

function onDocPointerUp(e: PointerEvent): void {
  if (!selectionPointerDown) return;
  selectionPointerDown = false;
  if (e.button !== 0) return;
  refreshSelectionBubble();
}

function onChatKeyup(e: KeyboardEvent): void {
  if (e.key === 'Escape') return;
  selectionKeyboard.value = true;
  refreshSelectionBubble();
}

const SELECTION_CHANGE_DEBOUNCE_MS = 250;
let selectionChangeTimer: ReturnType<typeof setTimeout> | null = null;

function onDocSelectionChange(): void {
  selectionDismissed = false;
  if (selectionChangeTimer !== null) clearTimeout(selectionChangeTimer);
  selectionChangeTimer = setTimeout(() => {
    selectionChangeTimer = null;
    const active = document.activeElement;
    if (active instanceof Element && active.closest('.sab')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && !selectionOwnedByRoot(sel, chatRootRef.value)) {
      selectionBubble.value = null;
      return;
    }
    if (selectionPointerDown) return;
    refreshSelectionBubble();
  }, SELECTION_CHANGE_DEBOUNCE_MS);
}

onMounted(() => {
  if (selectionActionsOn.value) {
    document.addEventListener('selectionchange', onDocSelectionChange);
    document.addEventListener('pointerup', onDocPointerUp);
    document.addEventListener('pointercancel', onDocPointerUp);
  }
});
onUnmounted(() => {
  document.removeEventListener('selectionchange', onDocSelectionChange);
  document.removeEventListener('pointerup', onDocPointerUp);
  document.removeEventListener('pointercancel', onDocPointerUp);
  if (selectionChangeTimer !== null) {
    clearTimeout(selectionChangeTimer);
    selectionChangeTimer = null;
  }
});

function onSelectionBubbleClose(): void {
  selectionBubble.value = null;
  selectionDismissed = true;
  if (selectionChangeTimer !== null) {
    clearTimeout(selectionChangeTimer);
    selectionChangeTimer = null;
  }
}

function onSelectionAction(payload: SelectionActionPayload): void {
  selectionBubble.value = null;
  window.getSelection()?.removeAllRanges();
  emit('quoteAction', payload);
}

function onTableSelectionQuote(markdown: string): void {
  onSelectionAction({ action: 'quote', quote: markdown });
}

const draggedId = ref<string | null>(null);
const dragOver = ref<{ index: number; position: 'before' | 'after' } | null>(null);

const browserDetails = useBrowserReferenceDetails(() => JSON.stringify([activeSessionId.value, props.cwd, props.turns[0]?.sessionId]));
const turnSnapshotCache = new WeakMap<ChatTurn, ComposerDocumentSnapshot | null>();
const queueSnapshotCache = new WeakMap<QueuedPromptView, ComposerDocumentSnapshot | null>();

function turnSnapshot(turn: ChatTurn): ComposerDocumentSnapshot | undefined {
  if (!turnSnapshotCache.has(turn)) {
    const snapshot = composerSnapshotFromMetadata(turn.clientMetadata);
    if (snapshot === null) {
      turnSnapshotCache.set(turn, null);
    } else {
      const acts = turn.skillActivation === undefined ? (turn.skillActivations ?? []) : [turn.skillActivation];
      const rebound = rebindComposerSnapshotMedia(snapshot, editRefillAttachments(turn));
      turnSnapshotCache.set(turn, skillSnapshotWithVariantPaths(acts, rebound, { defaultPath: defaultSkillPath }));
    }
  }
  return turnSnapshotCache.get(turn) ?? undefined;
}

function queueSnapshot(item: QueuedPromptView): ComposerDocumentSnapshot | undefined {
  if (!queueSnapshotCache.has(item)) queueSnapshotCache.set(item, parseComposerSnapshot(item.snapshot));
  return queueSnapshotCache.get(item) ?? undefined;
}

interface TurnResolvers {
  key: string;
  fn: ReturnType<typeof createChatFilePathResolver>;
  imageFn: (src: string) => Promise<string>;
}

const turnResolverSignatures = new WeakMap<ChatTurn, string>();
const turnResolverCache = new Map<string, TurnResolvers>();
const turnFinishedToolCounts = new Map<string, number>();

function turnResolverId(turn: ChatTurn): string {
  return `${turn.sessionId ?? ''}:${turn.id}`;
}

const READ_ONLY_TOOL_KINDS = new Set([
  'read',
  'readfile',
  'read_file',
  'readmediafile',
  'read_media_file',
  'glob',
  'grep',
  'ls',
  'search',
  'web_fetch',
  'todo',
  'notifyuser',
  'tasklist',
  'taskoutput',
  'getgoal',
]);

function countFinishedTools(turn: ChatTurn, include?: (name: string) => boolean): number {
  let count = 0;
  for (const block of turn.blocks ?? []) {
    if (block.kind === 'tool' && block.tool.status !== 'running' && (include === undefined || include(block.tool.name))) {
      count += 1;
    }
  }
  for (const tool of turn.tools ?? []) {
    if (tool.status !== 'running' && (include === undefined || include(tool.name))) count += 1;
  }
  return count;
}

function isMutatingTool(name: string): boolean {
  return !READ_ONLY_TOOL_KINDS.has(normalizeToolName(name));
}

watch(
  () => props.cwd,
  (next, prev) => {
    if (prev !== undefined && next !== prev && props.sessionId) {
      invalidateImageBlobsForSession(props.sessionId, { reason: 'refresh' });
    }
  },
);

watch(
  () => props.turns,
  (turns, previous) => {
    const live = new Set(turns.map(turnResolverId));
    for (const id of turnResolverCache.keys()) {
      if (!live.has(id)) turnResolverCache.delete(id);
    }
    for (const id of turnFinishedToolCounts.keys()) {
      if (!live.has(id)) turnFinishedToolCounts.delete(id);
    }
    const hydrated = previous !== undefined && previous.length > 0;
    let prevTailIndex = -1;
    if (hydrated) {
      const indexById = new Map<string, number>();
      for (let i = 0; i < turns.length; i += 1) indexById.set(turnResolverId(turns[i]!), i);
      for (let i = previous.length - 1; i >= 0; i -= 1) {
        const found = indexById.get(turnResolverId(previous[i]!));
        if (found !== undefined) {
          prevTailIndex = found;
          break;
        }
      }
    }
    const invalidatedSessions = new Set<string>();
    for (let index = 0; index < turns.length; index += 1) {
      const turn = turns[index]!;
      const id = turnResolverId(turn);
      const finished = countFinishedTools(turn, isMutatingTool);
      const prevFinished = turnFinishedToolCounts.get(id);
      turnFinishedToolCounts.set(id, finished);
      if (!hydrated) continue;
      const existingTurnIncreased = prevFinished !== undefined && finished > prevFinished;
      const appendedTurnFinished = prevFinished === undefined && prevTailIndex !== -1 && index > prevTailIndex && finished > 0;
      if (existingTurnIncreased || appendedTurnFinished) {
        const sid = turn.sessionId ?? props.sessionId;
        if (sid) invalidatedSessions.add(sid);
      }
    }
    for (const sid of invalidatedSessions) invalidateImageBlobsForSession(sid, { reason: 'refresh' });
  },
  { immediate: true },
);

function turnResolverSignature(turn: ChatTurn): string {
  let signature = turnResolverSignatures.get(turn);
  if (signature === undefined) {
    signature = `${countFinishedTools(turn)}\0${turnToolFilePaths(turn).join('\0')}`;
    turnResolverSignatures.set(turn, signature);
  }
  return signature;
}

function turnResolvers(turn: ChatTurn): TurnResolvers {
  const cwd = props.cwd ?? '';
  const key = `${cwd}\0${turnResolverSignature(turn)}`;
  const id = turnResolverId(turn);
  const hit = turnResolverCache.get(id);
  if (hit?.key === key) return hit;
  const fn = createChatFilePathResolver(turn, cwd);
  const imageFn = tagImageResolver((src: string): Promise<string> => {
    return resolveImageUrl(imageSourceIn(src, fn));
  }, key);
  const entry = { key, fn, imageFn };
  turnResolverCache.set(id, entry);
  return entry;
}

function turnFilePathResolver(turn: ChatTurn): ReturnType<typeof createChatFilePathResolver> {
  return turnResolvers(turn).fn;
}

function turnImageResolver(turn: ChatTurn): (src: string) => Promise<string> {
  return turnResolvers(turn).imageFn;
}

function ordinaryMedia(attachments: readonly TurnAttachment[], snapshot?: ComposerDocumentSnapshot): MediaTurnAttachment[] {
  const hidden = new Set(snapshot?.attachments.filter((entry) => entry.purpose === 'browser-screenshot').map((entry) => `${entry.sessionId ?? ''}:${entry.fileId}`));
  const result = attachments.filter(isMediaAttachment).filter((entry) => !hidden.has(`${entry.sessionId ?? ''}:${entry.fileId}`));
  return hidden.size === 0 ? result : result.map((entry, index) => ({ ...entry, mediaOrdinal: index + 1 }));
}

async function openTurnBrowserReference(turn: ChatTurn, id: string, anchor?: HTMLElement): Promise<void> {
  const snapshot = turnSnapshot(turn);
  const reference = snapshot?.browserReferences?.find((entry) => entry.id === id);
  const capture = snapshot?.browserCaptures?.find((entry) => entry.id === reference?.captureId);
  if (reference === undefined || capture === undefined) { pushWarning({ severity: 'warning', title: t('browserReference.missing') }); return; }
  const thumbnail = snapshot?.attachments.find((entry) => entry.attId === capture.screenshot?.attachmentId)?.thumbnailUrl;
  if (browserReferenceHost === null) {
    await browserDetails.open({ reference, capture, thumbnail, readOnly: true });
    return;
  }
  const response = await browserReferenceHost.edit(reference, capture, thumbnail, true, undefined, browserReferenceAnchor(anchor));
  if (response?.locate && !(await browserReferenceHost.locate(capture))) pushWarning({ severity: 'warning', title: t('browserReference.stale') });
}

function queueMediaAttachments(item: QueuedPromptView): TurnAttachment[] {
  return ordinaryMedia(item.attachments ?? [], queueSnapshot(item));
}

function queueFileAttachments(item: QueuedPromptView): TurnAttachment[] {
  return queueStripAttachments(item).filter((attachment) => attachment.kind === 'file');
}

function stripInlineAttachments(text: string, atts: TurnAttachment[]): TurnAttachment[] {
  const links = parseAttachmentLinks(text);
  if (links.length === 0) return atts;
  const hiddenFiles = new Set<number>();
  for (const link of links) {
    if (attachmentTargetFor(link.attrs.attId, atts) === undefined) continue;
    if (/^[1-9]\d*$/.test(link.attrs.attId)) hiddenFiles.add(Number(link.attrs.attId));
  }
  if (hiddenFiles.size === 0) return atts;
  let filePosition = 0;
  return atts.filter((att) => {
    if (att.kind === 'file') {
      filePosition += 1;
      return !hiddenFiles.has(filePosition);
    }
    return true;
  });
}

function queueStripAttachments(item: QueuedPromptView): TurnAttachment[] {
  return stripInlineAttachments(item.text, item.attachments ?? []);
}

function stripSnapshotAttachments(snapshot: ComposerDocumentSnapshot, atts: TurnAttachment[]): TurnAttachment[] {
  const hidden = new Set<TurnAttachment>();
  composerSnapshotDocument(snapshot).descendants((node) => {
    if (node.type.name !== 'attachment') return;
    const target = attachmentTargetFor(node.attrs.attId as string, atts, snapshot.attachments);
    if (target !== undefined) hidden.add(target);
  });
  return atts.filter((att) => !hidden.has(att));
}

function onQueueEdit(promptId: string): void {
  emit('editQueued', promptId);
}

function onQueueBodyTap(promptId: string): void {
  if (typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches) return;
  onQueueEdit(promptId);
}

function queueEditable(item: QueuedPromptView): boolean {
  return item.editable !== false;
}

function onQueueDragStart(index: number, event: DragEvent): void {
  draggedId.value = props.queued[index]?.id ?? null;
  if (!event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', String(index));
  const row = (event.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.q-turn');
  if (row) event.dataTransfer.setDragImage(row, 24, 24);
}

function onQueueDragOver(index: number, event: DragEvent): void {
  if (draggedId.value === null) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const position = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
  dragOver.value = { index, position };
}

function onQueueDrop(index: number, event: DragEvent): void {
  event.preventDefault();
  const from = props.queued.findIndex((item) => item.id === draggedId.value);
  const position = dragOver.value?.position ?? 'before';
  draggedId.value = null;
  dragOver.value = null;
  if (from < 0) return;
  let to = position === 'before' ? index : index + 1;
  if (from < to) to -= 1;
  if (from === to) return;
  emit('reorderQueue', { from, to });
}

function onQueueDragEnd(): void {
  draggedId.value = null;
  dragOver.value = null;
}

const undoableTurnIds = computed(() => {
  const afterCompaction = props.turns.slice(
    props.turns.findLastIndex((turn) => turn.role === 'compaction' && turn.compaction?.error === undefined) + 1,
  );
  return new Set(afterCompaction.flatMap((turn) => (turn.undoTurnId === undefined ? [] : [turn.id])));
});

function defaultSkillPath(name: string): string | undefined {
  return skills.value.find((skill) => skill.name.toLowerCase() === name.toLowerCase())?.path;
}

function canEditTurn(turn: ChatTurn): boolean {
  return (
    !props.readOnly &&
    props.undoable &&
    turn.role === 'user' &&
    undoableTurnIds.value.has(turn.id) &&
    turn.steered !== true &&
    !props.working &&
    !turn.pluginCommand &&
    !(turn.skillActivation && !canUndoSkillActivation(turn.skillActivation, {
      revivePill: true,
      defaultPath: defaultSkillPath(turn.skillActivation.name),
    })) &&
    !(
      turn.skillActivations &&
      !canUndoSkillActivations(turn.skillActivations, turn.text, { revivePill: true, defaultPath: defaultSkillPath })
    )
  );
}

function canOpenCompactionSummary(turn: ChatTurn): boolean {
  return Boolean(turn.text && panelApi?.openCompaction !== undefined);
}

function isCompactionSummaryOpen(turn: ChatTurn): boolean {
  return canOpenCompactionSummary(turn) && panelApi?.isCompactionOpen?.(turn.id) === true;
}

function compactionBaseLabel(turn: ChatTurn): string {
  return turn.compaction?.trigger === 'auto'
    ? t('conversation.compactedAuto')
    : t('conversation.compactedPlain');
}

function compactionFailedTitle(turn: ChatTurn): string {
  return turn.compaction?.trigger === 'auto'
    ? t('conversation.compactionFailedAuto')
    : t('conversation.compactionFailed');
}

function compactionFailureDetail(turn: ChatTurn): string {
  const error = turn.compaction?.error;
  if (!error) return '';
  const meta = [error.code];
  if (error.statusCode !== undefined) meta.push(`HTTP ${error.statusCode}`);
  if (error.requestId !== undefined && error.requestId.length > 0) meta.push(error.requestId);
  return `${formatProviderErrorMessage(error.message)}\n${meta.join(' · ')}`;
}

function compactionTokenDelta(turn: ChatTurn): string {
  const c = turn.compaction;
  if (typeof c?.tokensBefore !== 'number' || typeof c?.tokensAfter !== 'number') return '';
  return t('conversation.compactedTokens', {
    before: formatTokens(c.tokensBefore),
    after: formatTokens(c.tokensAfter),
  });
}

function compactionSavedLabel(turn: ChatTurn): string {
  const c = turn.compaction;
  if (typeof c?.tokensBefore !== 'number' || typeof c?.tokensAfter !== 'number') return '';
  const saved = c.tokensBefore - c.tokensAfter;
  if (saved <= 0) return '';
  return `-${formatTokens(saved)}`;
}

const copiedTurn = ref<string | null>(null);

function turnTimeLabel(turn: ChatTurn): string {
  const startMs = turn.createdAt === undefined ? NaN : Date.parse(turn.createdAt);
  const stamp =
    turn.endedAt ??
    (Number.isFinite(startMs) && turn.durationMs !== undefined
      ? new Date(startMs + turn.durationMs).toISOString()
      : turn.createdAt);
  return stamp === undefined ? '' : formatMessageTime(stamp, t('conversation.yesterday'));
}

const undoingTurnId = ref<string | null>(null);
let undoFallbackTimer: ReturnType<typeof setTimeout> | null = null;
const UNDO_FALLBACK_MS = 2500;

async function onUndo(turn: ChatTurn): Promise<void> {
  if (
    await confirm({
      title: t('conversation.undo'),
      message: t('conversation.undoConfirm'),
      variant: 'primary',
    })
  ) {
    confirmEditMessage(turn);
  }
}

function confirmEditMessage(turn: ChatTurn): void {
  if (undoingTurnId.value !== null) return;
  const turnId = turn.undoTurnId;
  if (turnId === undefined) return;
  undoingTurnId.value = turn.id;
  const text = turn.skillActivation
    ? (skillActivationEditText(turn.skillActivation, {
        revivePill: true,
        defaultPath: defaultSkillPath(turn.skillActivation.name),
      }) ?? turn.text)
    : turn.skillActivations
      ? (skillActivationsEditText(turn.skillActivations, turn.text, { revivePill: true, defaultPath: defaultSkillPath }) ??
        turn.text)
      : turn.text;
  const attachments = editRefillAttachments(turn);
  emit('editMessage', {
    text,
    attachments,
    snapshot: turnSnapshot(turn),
    turnId,
  });
  undoFallbackTimer = setTimeout(() => {
    undoFallbackTimer = null;
    undoingTurnId.value = null;
  }, UNDO_FALLBACK_MS);
}

watch(
  () => props.turns,
  (turns) => {
    if (undoingTurnId.value === null) return;
    if (turns.some((t) => t.id === undoingTurnId.value)) return;
    undoingTurnId.value = null;
    if (undoFallbackTimer !== null) {
      clearTimeout(undoFallbackTimer);
      undoFallbackTimer = null;
    }
  },
  { flush: 'post' },
);

const copiedConversation = ref(false);
let copiedConversationTimer: ReturnType<typeof setTimeout> | null = null;

function copyConversation(onCopied?: (ok: boolean) => void): void {
  if (props.turns.length === 0) {
    onCopied?.(false);
    return;
  }
  const lines: string[] = [];
  for (const turn of props.turns) {
    if (turn.role === 'compaction' || turn.role === 'cron' || turn.role === 'goal' || turn.role === 'project_message') continue;
    const roleLabel = turn.role === 'user' ? 'User' : 'Assistant';
    const content = turnToMarkdown(turn);
    if (content.trim()) {
      lines.push(`**${roleLabel}**\n\n${content}`);
    }
  }
  const markdown = lines.join('\n\n---\n\n');
  void copyTextToClipboard(markdown).then((ok) => {
    onCopied?.(ok);
    if (!ok) return;
    copiedConversation.value = true;
    emit('copyConversationCopied');
    if (copiedConversationTimer !== null) clearTimeout(copiedConversationTimer);
    copiedConversationTimer = setTimeout(() => {
      copiedConversationTimer = null;
      copiedConversation.value = false;
    }, 2000);
  }).catch(() => {
    onCopied?.(false);
  });
}

function assistantRunEndingAt(index: number): ChatTurn[] {
  const run: ChatTurn[] = [];
  for (let i = index; i >= 0; i--) {
    const turn = props.turns[i];
    if (!turn || turn.role !== 'assistant') break;
    run.unshift(turn);
  }
  return run;
}

const assistantRunCache = new WeakMap<ChatTurn, ChatTurn[]>();

function stableAssistantRun(index: number): ChatTurn[] {
  const run = assistantRunEndingAt(index);
  const last = run.at(-1);
  if (last === undefined) return run;
  const known = assistantRunCache.get(last);
  if (known !== undefined && known.length === run.length && known.every((turn, position) => turn === run[position])) return known;
  assistantRunCache.set(last, run);
  return run;
}

function assistantRunFinal(index: number): { turn: ChatTurn; text: string } | undefined {
  for (let position = index; position >= 0; position -= 1) {
    const turn = props.turns[position];
    if (turn?.role !== 'assistant') break;
    const text = turnVisibleFinalText(turn);
    if (text) return { turn, text };
  }
}

function assistantRunFinalText(index: number): string {
  return assistantRunFinal(index)?.text ?? '';
}

function assistantRunFinalTurn(index: number): ChatTurn | undefined {
  const last = assistantRunFinal(index);
  return last?.text.trim() ? last.turn : undefined;
}

function assistantRunHasOutput(index: number): boolean {
  for (let i = index; i >= 0; i -= 1) {
    const turn = props.turns[i];
    if (!turn || turn.role !== 'assistant') break;
    if (turnHasOutput(turn)) return true;
  }
  return false;
}

function finalSummaryText(): string {
  for (let i = props.turns.length - 1; i >= 0; i -= 1) {
    if (props.turns[i]?.role === 'assistant') return assistantRunFinalText(i);
  }
  return '';
}

function copyFinalSummary(onCopied?: (ok: boolean) => void): void {
  const text = finalSummaryText();
  if (!text.trim()) {
    onCopied?.(false);
    return;
  }
  void copyTextToClipboard(text).then((ok) => {
    onCopied?.(ok);
    if (!ok) return;
    copiedConversation.value = true;
    emit('copyConversationCopied');
    if (copiedConversationTimer !== null) clearTimeout(copiedConversationTimer);
    copiedConversationTimer = setTimeout(() => {
      copiedConversationTimer = null;
      copiedConversation.value = false;
    }, 2000);
  }).catch(() => {
    onCopied?.(false);
  });
}

const projectSessionId = computed(() => props.sessionId ?? sessionsStore().activeSessionId ?? undefined);
const highlightMessageId = ref<string>();
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
const historyState = props.historyState ?? new Map<string, unknown>();
const projectChat = createProjectChatContext({
  sessionId: () => projectSessionId.value,
  threadId: () => props.threadId,
  highlightId: () => highlightMessageId.value,
  searching: () => props.renderAllHistory || props.searchOpen,
  history: historyState,
});
const isProjectChat = computed(() => projectChat.scope.value !== undefined);
provide(ProjectChatContextKey, projectChat);
provide(FilePathLabelKey, computed(() => {
  const folders = foldersOfReader(props.cwd, projectChat.folders.value);
  return (path: string) => shortFilePath(path, folders);
}));
const projectTranscript = useProjectTranscript({
  turns: () => props.turns,
  threadId: () => props.threadId,
  enabled: () => isProjectChat.value,
  running: () => props.turnActive,
  complete: () => !props.hasMoreMessages,
  visibleBlocks: assistantVisibleBlocks,
  waitsOnYou: (threadId) => projectChat.threadOf(threadId)?.status === 'waiting_on_you',
  // A report the user opened on its own keeps its place when more arrive around it.
  standsAlone: (messageId) => projectChat.unfolded(messageId) !== undefined && projectChat.unfolded(groupFoldId(messageId)) === undefined,
});

function sendQueuedNow(promptId: string): void {
  const sessionId = projectSessionId.value;
  if (sessionId !== undefined) void projectActions().sendQueuedNow(sessionId, props.threadId ?? 'main', promptId).catch(() => {});
}

function removeQueued(promptId: string): void {
  const sessionId = projectSessionId.value;
  if (props.threadId !== undefined && sessionId !== undefined) {
    void projectActions().removeQueuedThreadPrompt(sessionId, props.threadId, promptId).catch(() => {});
  } else {
    void unqueueMain(promptId);
  }
}

const historyImageCache = props.windowHistory ? createHistoryImageCache() : undefined;
if (historyImageCache) {
  provide(HistoryImageCacheKey, historyImageCache);
}
watch(() => props.sessionId, (_next, prev) => {
  historyImageCache?.clear?.();
  if (prev) invalidateImageBlobsForSession(prev, { reason: 'dispose' });
});
onBeforeUnmount(() => {
  historyImageCache?.dispose?.();
  if (props.sessionId) invalidateImageBlobsForSession(props.sessionId, { reason: 'dispose' });
});
const transcriptHost = inject(TranscriptScrollKey, null);
const transcriptList = props.windowHistory && transcriptHost !== null;
const transcriptAuxRefs = new Map<string, (el: unknown) => void>();
function transcriptAux(id: string): (el: unknown) => void {
  let bind = transcriptAuxRefs.get(id);
  if (!bind) {
    bind = (el: unknown) => {
      const node = el && typeof el === 'object' && '$el' in el ? el.$el : el;
      transcriptHost?.observeAux('tail', node instanceof HTMLElement ? node : null, id);
    };
    transcriptAuxRefs.set(id, bind);
  }
  return bind;
}
if (transcriptList) watch(topSentinelRef, transcriptAux('sentinel'), { flush: 'sync' });
function historyTurnKey(turn: ChatTurn): string {
  return turn.id;
}
function historyTurnKind(turn: ChatTurn): string {
  return turn.role;
}
function historyTurnEstimate(turn: ChatTurn): number {
  if (projectTranscript.isHidden(turn)) return 1;
  return estimateTurnHeight(turn) + (turn.role === 'assistant' ? 10 : 16);
}
const historyList = computed<{ is: Component; key: string; props: Record<string, unknown> }>(() => transcriptList
  ? {
      is: TranscriptList,
      key: `v2:${props.sessionId ?? 'empty'}`,
      props: { scope: props.sessionId ?? 'empty', state: historyState, items: props.turns, itemKey: historyTurnKey, estimate: historyTurnEstimate, kind: historyTurnKind, renderAll: props.renderAllHistory || (props.searchOpen && isProjectChat.value), pinnedKey: props.pinnedRowKey },
    }
  : {
      is: BlockList,
      key: `blocks:${props.sessionId ?? 'empty'}`,
      props: { items: props.turns, itemKey: historyTurnKey },
    });
const historyRef = ref<{ reveal?: (key: string) => Promise<HTMLElement | null>; release?: () => void } | null>(null);
async function revealTurn(id: string): Promise<HTMLElement | null> {
  return await historyRef.value?.reveal?.(id) ?? null;
}

const revealScroll = inject(RevealScrollKey, undefined);
let revealRun = 0;

async function loadOlderTurns(): Promise<boolean> {
  const loading = (): boolean => props.sessionLoading || props.loadingMore;
  if (!loading()) {
    if (!props.hasMoreMessages || props.loadingMoreError) return false;
    const before = props.turns;
    emit('loadOlderMessages');
    await nextTick();
    if (!loading()) return props.turns !== before;
  }
  await new Promise<void>((resolve) => {
    watch(loading, () => resolve(), { once: true, flush: 'post' });
  });
  return true;
}

function messageElement(found: { turnId: string; messageId: string }): HTMLElement | undefined {
  const rows = [...(chatRootRef.value?.querySelectorAll<HTMLElement>('[data-message-id], [data-turn-id]') ?? [])];
  return rows.find((element) => element.dataset['messageId'] === found.messageId) ?? rows.find((element) => element.dataset['turnId'] === found.turnId);
}

async function revealMessage(reference: string): Promise<boolean> {
  const run = ++revealRun;
  const scrolls = revealScroll?.userScrolls();
  const wanted = (): boolean => run === revealRun && revealScroll?.userScrolls() === scrolls;
  const find = () => (reference === THREAD_BRIEF_REF && props.hasMoreMessages ? undefined : projectTranscript.resolve(reference));
  let found = find();
  while (found === undefined) {
    if (!(await loadOlderTurns()) || !wanted()) return false;
    found = find();
  }
  highlightMessageId.value = found.messageId;
  if (highlightTimer !== undefined) clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => {
    highlightTimer = undefined;
    highlightMessageId.value = undefined;
  }, 2200);
  if (transcriptList) await revealTurn(found.turnId);
  await nextTick();
  const element = messageElement(found);
  if (element !== undefined && wanted()) {
    if (revealScroll === undefined) element.scrollIntoView?.({ block: 'center' });
    else revealScroll.reveal(element);
  }
  historyRef.value?.release?.();
  return true;
}
onUnmounted(() => {
  if (highlightTimer !== undefined) clearTimeout(highlightTimer);
});

/**
 * The reply's work goes on in the next turn, so its row waits for the end of the chain.
 * A message from a thread between the two (a project chat) starts a reply of its own:
 * two reports that arrive together each get an answer with its own row.
 */
function runGoesOn(index: number): boolean {
  return props.turns[index]?.daemonTurnContinuation === 'turn' && props.turns[index + 1]?.role !== 'project_message';
}
function releaseTurn(): void {
  historyRef.value?.release?.();
}
const resolveSwarmMembers = inject(ResolveSwarmMembersKey, undefined);
const resolveAgentTaskId = inject(ResolveAgentTaskIdKey, undefined);
const resolveAgentModel = inject(ResolveAgentModelKey, undefined);
const resolveAgentTaskState = inject(ResolveAgentTaskStateKey, undefined);
const modelDisplay = inject(ModelDisplayKey, undefined);
const subagentEffort = inject(SubagentEffortKey, undefined);
const compiledTurnSearch = createTurnSearchIndexCache();
function historyRowState(turnId: string): Map<string, unknown> | undefined {
  const scopeStates = historyState.get(`transcript:${props.sessionId ?? 'empty'}`) as
    | Map<string, Map<string, unknown>>
    | undefined;
  return scopeStates?.get(turnId);
}
const translateTurnSearch: TurnSearchContext['t'] = (key, params) => (params === undefined ? t(key) : t(key, params));
const turnFileChangesForSearch: TurnSearchContext['turnFileChanges'] = (turnId) => turnFileChangesById.value.get(turnId);
const isNextTurnSteeredForSearch: TurnSearchContext['isNextTurnSteered'] = (ti) => props.turns[ti + 1]?.steered === true;
const turnSearchContext = computed<TurnSearchContext>(() => ({
  t: translateTurnSearch,
  locale: locale.value,
  cwd: props.cwd,
  inspector: props.inspector,
  turnFolding: turnFolding.value,
  activityRunFolding: activityRunFolding.value,
  notifyUserEnabled: notifyUserEnabled.value,
  showDebugContext: showDebugContext.value,
  contextPrelude: !props.hasMoreMessages ? contextPrelude.value : null,
  streamingTurnId: streamingTurnId.value,
  latestNotifyToolCallId: latestNotifyId.value,
  isMobile: isMobile.value,
  turnFilesInteractive: props.turnFilesInteractive,
  mediaLabels: mediaLabels.value,
  pastedTextMeta,
  userTextContent,
  turnSnapshot,
  editRefillAttachments,
  fileAttachments,
  rowState: historyRowState,
  turnFileChanges: turnFileChangesForSearch,
  browserContexts: browserContextsMap.value,
  cronContexts: cronContextsMap.value,
  assistantRun: stableAssistantRun,
  isAssistantRunEnd,
  assistantRunHasOutput,
  assistantRunFinalText,
  forkEntryAvailable,
  interruptedTurnId: props.interruptedTurnId,
  isNextTurnSteered: isNextTurnSteeredForSearch,
  steerReceiptText,
  turnTimeLabel,
  clampableUserTurns,
  expandedUserTurns,
  resolveSwarmMembers,
  resolveAgentTaskId,
  resolveAgentModel,
  resolveAgentTaskState,
  modelDisplay,
  subagentEffort,
}));
function searchTurnIndex(turn: ChatTurn, index: number): CompiledSearchSegments {
  return compiledTurnSearch(turn, index, turnSearchContext.value);
}
function searchTurnSignature(turn: ChatTurn, index: number): string | null {
  return turnSearchCacheKey(turn, index, turnSearchContext.value);
}
defineExpose({ copyConversation, copyFinalSummary, revealTurn, revealMessage, releaseTurn, searchTurnIndex, searchTurnSignature });

function isAssistantRunEnd(index: number): boolean {
  const turn = props.turns[index];
  if (!turn || turn.role !== 'assistant') return false;
  const next = props.turns[index + 1];
  return !next || next.role !== 'assistant';
}

let copiedTimer: ReturnType<typeof setTimeout> | null = null;
function copyAssistantRun(index: number): void {
  const turn = props.turns[index];
  if (!turn) return;
  const text = assistantRunFinalText(index);
  if (!text.trim()) return;
  void copyTextToClipboard(text).then((ok) => {
    if (!ok) return;
    copiedTurn.value = turn.id;
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      copiedTurn.value = null;
    }, 1400);
  }).catch(() => {/* ignore */});
}

function copyUserMessage(turn: ChatTurn): void {
  const snapshot = turnSnapshot(turn);
  const copy = snapshot === undefined ? null : copyComposerSnapshot(snapshot);
  const text = copy?.plain ?? userTurnDisplayText(turn);
  if (!text.trim()) return;
  void copyTextWithFlavor(
    copy?.plain ?? stripAttachmentLinks(text),
    copy?.flavor ?? buildMessageCopyFlavor(text, turn.inlineAttachments),
  ).then((ok) => {
    if (!ok) return;
    copiedTurn.value = turn.id;
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedTimer = null;
      copiedTurn.value = null;
    }, 1400);
  }).catch(() => {/* ignore */});
}

const USER_TEXT_CLAMP_LINES = 10;
const QUEUE_TEXT_CLAMP_LINES = 3;

const clampableUserTurns = reactive(new Set<string>());
const expandedUserTurns = reactive(new Set<string>());

const userTextEls = new Map<string, HTMLElement>();
const userTextTurnIds = new WeakMap<HTMLElement, string>();
const pinScroll = inject(PinScrollKey, () => {});

const userTextObserver = new ResizeObserver((entries) => {
  for (const entry of entries) {
    const el = entry.target as HTMLElement;
    const turnId = userTextTurnIds.get(el);
    if (turnId !== undefined) measureUserText(turnId, el);
  }
});
onUnmounted(() => userTextObserver.disconnect());

function measureUserText(turnId: string, el: HTMLElement): void {
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
  const text = el.textContent ?? '';
  const trailingBlanks = text.match(/\n+$/)?.[0].length ?? 0;
  const contentHeight = el.scrollHeight - Math.max(0, trailingBlanks - 1) * lineHeight;
  const maxLines = turnId.startsWith('queue:') ? QUEUE_TEXT_CLAMP_LINES : USER_TEXT_CLAMP_LINES;
  if (contentHeight > lineHeight * maxLines + 1) {
    clampableUserTurns.add(turnId);
  } else {
    clampableUserTurns.delete(turnId);
  }
}

function registerUserTextEl(turnId: string, el: unknown): void {
  if (!(el instanceof HTMLElement)) {
    const previous = userTextEls.get(turnId);
    if (previous) userTextObserver.unobserve(previous);
    userTextEls.delete(turnId);
    return;
  }
  if (userTextEls.get(turnId) === el) return;
  const prev = userTextEls.get(turnId);
  if (prev !== undefined) userTextObserver.unobserve(prev);
  userTextEls.set(turnId, el);
  userTextTurnIds.set(el, turnId);
  userTextObserver.observe(el);
  measureUserText(turnId, el);
}

function queueClampId(item: QueuedPromptView): string {
  return `queue:${item.id}`;
}

watch(
  [() => props.turns, () => props.queued],
  () => {
    const ids = new Set(props.turns.map((t) => t.id));
    for (const item of props.queued) ids.add(queueClampId(item));
    for (const [id, el] of userTextEls) {
      if (ids.has(id)) continue;
      userTextObserver.unobserve(el);
      userTextEls.delete(id);
    }
    for (const id of clampableUserTurns) if (!ids.has(id)) clampableUserTurns.delete(id);
    for (const id of expandedUserTurns) if (!ids.has(id)) expandedUserTurns.delete(id);
  },
);

function userTextContent(turn: ChatTurn): string | null {
  const snapshot = turnSnapshot(turn);
  if (snapshot !== undefined) return docToText(composerSnapshotDocument(snapshot)) || null;
  if (turn.skillActivation) {
    const act = turn.skillActivation;
    if (skillActivationHasPill(act)) {
      return skillActivationEditText(act, {
        revivePill: true,
        defaultPath: defaultSkillPath(act.name),
      }) ?? act.args ?? null;
    }
    const pill = serializeMention({ kind: 'skill', name: act.name, path: act.path ?? '' });
    return act.args ? `${pill} ${act.args}` : pill;
  }
  if (turn.skillActivations && turn.skillActivations.length > 0) {
    const text = skillActivationsEditText(turn.skillActivations, turn.text, {
      revivePill: true,
      defaultPath: defaultSkillPath,
    }) ?? turn.text;
    return skillActivationsBubbleText(turn.skillActivations, text) || null;
  }
  if (turn.pluginCommand) return turn.pluginCommand.args || null;
  return turn.text || null;
}
function isCommandArgs(turn: ChatTurn): boolean {
  return turn.pluginCommand !== undefined;
}

function isUserTextClamped(turnId: string): boolean {
  return clampableUserTurns.has(turnId) && !expandedUserTurns.has(turnId);
}

function toggleUserText(turnId: string, event: MouseEvent): void {
  const collapsing = expandedUserTurns.has(turnId);
  if (collapsing && event.currentTarget instanceof HTMLElement) {
    pinScroll(event.currentTarget);
  }
  if (collapsing) expandedUserTurns.delete(turnId);
  else expandedUserTurns.add(turnId);
}

type MediaTurnAttachment = TurnAttachment & { kind: 'image' | 'video' };

function isMediaAttachment(att: TurnAttachment): att is MediaTurnAttachment {
  return att.kind === 'image' || att.kind === 'video';
}

function mediaAttachments(turn: ChatTurn): MediaTurnAttachment[] {
  return ordinaryMedia(turn.attachments ?? [], turnSnapshot(turn));
}

function fileAttachments(turn: ChatTurn): TurnAttachment[] {
  const atts = turn.attachments ?? [];
  const snapshot = turnSnapshot(turn);
  return (snapshot === undefined ? stripInlineAttachments(turn.text, atts) : stripSnapshotAttachments(snapshot, atts))
    .filter((att) => !isMediaAttachment(att));
}

const mediaLightbox = ref<ToolMedia | null>(null);
const mediaLightboxImg = ref<HTMLImageElement | null>(null);
const mediaLightboxIndex = ref<number | undefined>(undefined);

const railImageAttachments = computed(() =>
  [
    props.turns.flatMap((turn) => mediaAttachments(turn).map((attachment) => ({ attachment, sourceId: turn.id }))),
    props.queued.flatMap((item) =>
      queueMediaAttachments(item).map((attachment) => ({ attachment, sourceId: queueClampId(item) })),
    ),
  ]
    .flat()
    .filter(({ attachment }) => attachment.kind === 'image'),
);

const railImages = computed<ToolMedia[]>(() => railImageAttachments.value.map(({ attachment }) => railMedia(attachment)));

function railImageIndex(attachment: TurnAttachment, sourceId: string): number | undefined {
  const list = railImageAttachments.value;
  const byRef = list.findIndex((entry) => entry.attachment === attachment);
  if (byRef !== -1) return byRef;
  const matches = list
    .map((entry, index) => ({ entry, index }))
    .filter(
      ({ entry }) =>
        entry.sourceId === sourceId &&
        entry.attachment.fileId === attachment.fileId &&
        entry.attachment.url === attachment.url &&
        entry.attachment.name === attachment.name &&
        entry.attachment.size === attachment.size,
    );
  if (matches.length === 0) return undefined;
  const byOrdinal = matches.find(
    ({ entry }) =>
      attachment.mediaOrdinal !== undefined && entry.attachment.mediaOrdinal === attachment.mediaOrdinal,
  );
  return (byOrdinal ?? matches[0]!).index;
}

function railMedia(attachment: TurnAttachment): ToolMedia {
  return turnAttachmentToMedia(attachment as TurnAttachment & { kind: 'image' | 'video' });
}

function openRailMedia(attachment: TurnAttachment, img: HTMLImageElement | null, sourceId = ''): void {
  if (attachment.kind !== 'image' && attachment.kind !== 'video') return;
  mediaLightboxIndex.value = railImageIndex(attachment, sourceId);
  mediaLightbox.value = railMedia(attachment);
  mediaLightboxImg.value = img;
}

function isStreamingRenderBlock(turn: ChatTurn, block: { sourceIndex: number }): boolean {
  return block.sourceIndex === streamingTailIndex(turn);
}

function isStreamingActivityRun(turn: ChatTurn, block: { items: { sourceIndex: number }[] }): boolean {
  const last = block.items.at(-1);
  return last !== undefined && last.sourceIndex === streamingTailIndex(turn);
}

function isLiveActivityRun(turn: ChatTurn, block: { items: { sourceIndex: number }[] }): boolean {
  const last = block.items.at(-1);
  return last !== undefined && last.sourceIndex === activityRunTailIndex(turn);
}

function activityRunTailIndex(turn: ChatTurn): number | null {
  return getActivityRunTailIndex(turn, streamingTurnId.value, props.approvals, props.questions);
}

function turnParked(turn: ChatTurn): boolean {
  return turnInteractionParked(turn, streamingTurnId.value, props.approvals, props.questions);
}

const EMPTY_FOLD: AssistantFold = { folded: [], visible: [] };
function assistantFold(turn: ChatTurn): AssistantFold {
  if (turn.role !== 'assistant') return EMPTY_FOLD;
  return splitAssistantFold(turn, { notifyUserEnabled: notifyUserEnabled.value, project: projectChat.scope.value, keepOrderAfterLines: projectChat.side.value === 'chat' });
}

function assistantVisibleBlocks(turn: ChatTurn): AssistantRenderBlock[] {
  const fold = assistantFold(turn);
  const blocks = props.inspector || !turnFolding.value ? flattenAssistantFold(fold) : fold.visible;
  return blocks.filter(block => block.kind !== 'text' || block.text);
}

function estimateTurnHeight(turn: ChatTurn): number {
  if (turn.role === 'user') {
    const attachments = (turn.attachments?.length ?? 0) + (turn.inlineAttachments?.length ?? 0);
    return estimateUserTurnHeight(userTextContent(turn), attachments, expandedUserTurns.has(turn.id), USER_TEXT_CLAMP_LINES);
  }
  if (turn.role === 'project_message' && turn.projectMessage?.forwarded !== true) return 20;
  if (turn.role !== 'assistant') return 60;
  const fold = assistantFold(turn);
  const folded = !props.inspector && turnFolding.value && fold.folded.length > 0 && turn.id !== streamingTurnId.value;
  const visible = folded ? fold.visible : flattenAssistantFold(fold);
  let height = 30 + (folded ? 28 : 0);
  for (const block of visible) {
    if (block.kind === 'text' && block.text) height += Math.max(24, Math.ceil(block.text.length / 50) * 24);
    else if (block.kind === 'activity-run') height += (props.inspector || !activityRunFolding.value ? block.items.length : 1) * 28;
    else if (block.kind === 'project' || block.kind === 'thinking' || block.kind === 'tool' || block.kind === 'notification' || block.kind === 'context') height += 28;
  }
  return height;
}

function streamingTailIndex(turn: ChatTurn): number | null {
  return getStreamingTailIndex(turn, streamingTurnId.value, props.approvals, props.questions);
}

</script>

<template>
  <div class="chat" :class="{ 'chat--project': isProjectChat }" :data-first-kind="turns[0]?.role" ref="chatRootRef" tabindex="-1" @mouseup="onChatMouseup" @keyup="onChatKeyup" @pointerdown="onChatPointerdown" @contextmenu="onChatContextMenu">
    <BrowserReferenceDetails :state="browserDetails.state.value" @resolve="browserDetails.finish" />
    <div v-if="sessionLoadingVisible && turns.length === 0" :ref="transcriptAux('loading')" class="chat-loading">
      <Spinner size="sm" />
      <span class="chat-loading-text">{{ t('conversation.loading') }}</span>
    </div>
    <SessionContextPrelude v-if="!sessionLoading && turns.length === 0 && contextPrelude" :snapshot="contextPrelude" />
    <div v-if="!sessionLoading && turns.length === 0 && (!approvals || approvals.length === 0)" class="chat-empty" />

    <div
      v-if="hasMoreMessages || loadingMore"
      ref="topSentinelRef"
      class="top-sentinel"
      :class="{ 'top-sentinel-loading': loadingMore }"
    >
      <Button
        v-if="!loadingMore"
        class="top-sentinel-btn"
        variant="secondary"
        size="xs"
        @click="emit('loadOlderMessages', { manual: true })"
      >
        {{ t('conversation.loadOlder') }}
      </Button>
      <span v-else class="top-sentinel-text">
        <Spinner size="sm" />
        {{ t('conversation.loadingOlder') }}
      </span>
    </div>

    <component :is="historyList.is" ref="historyRef" :key="historyList.key" v-bind="historyList.props">
      <template #default="{ item: turn, index: ti }: { item: ChatTurn; index: number }">
      <LiveCompactionRow
        v-if="showLiveCompaction && ti === liveCompactionBeforeIndex && liveCompactionBeforeIndex < turns.length"
        :ref="transcriptAux('compaction')"
        class="compact-divider--before-steer"
        :compacting="isCompacting"
        :instruction="pendingCompaction?.instruction"
        :started-at="compaction?.startedAt"
        @cancel="cancelScheduledCompaction"
      />
      <div
        class="chat-row"
        :class="{ 'chat-row--none': projectTranscript.isHidden(turn), 'chat-row--lines': projectTranscript.hasLines(turn) }"
        :style="projectTranscript.gapStyle(turn, ti)"
        :data-row-kind="turn.role"
        :data-row-key="windowHistory ? undefined : turn.id"
      >
      <SessionContextPrelude v-if="ti === 0 && !hasMoreMessages && contextPrelude" :snapshot="contextPrelude" />
      <div v-if="turn.contextBefore?.length" class="context-cues context-cues--before">
        <ContextCueRow v-for="cue in turn.contextBefore" :key="cue.id" :cue="cue" />
      </div>
      <template v-if="turn.role === 'user'">
        <div class="u-turn">
          <div class="u-bub turn-anchor" :class="{ undoing: undoingTurnId === turn.id, 'is-marked': highlightMessageId === turn.id || projectTranscript.receipts(turn).some((receipt) => receipt.messageId === highlightMessageId) }" :data-turn-id="turn.id">
            <MediaRail
              v-if="mediaAttachments(turn).length > 0"
              class="u-media-rail"
              :attachments="mediaAttachments(turn)"
              :label="t('composer.mediaAttachments')"
              @activate="(att, img) => openRailMedia(att, img, turn.id)"
            />
            <FileAttachmentPills v-if="fileAttachments(turn).length > 0" :attachments="fileAttachments(turn)" />
            <!-- Plugin command card (replaces expanded body) -->
            <div v-if="turn.pluginCommand" class="skill-act">
              <div class="skill-act-head">
                <span class="skill-act-arrow">▶</span>
                <span>/{{ turn.pluginCommand.pluginId }}:{{ turn.pluginCommand.commandName }}</span>
              </div>
            </div>
            <!-- User text verbatim (pre-wrap), never Markdown; a skill
                 activation's args ARE the original text (the pill's link form
                 revives in place), a plugin command's args follow its card;
                 skipped when empty AND attachment-less — an inline-attachment
                 turn still mounts the block so its pills render. Overlong
                 content clamps with a fade + toggle. -->
            <div
              v-if="userTextContent(turn) !== null || (turn.inlineAttachments?.length ?? 0) > 0"
              class="u-text-wrap"
              :class="{ 'is-clamped': isUserTextClamped(turn.id), 'u-text-wrap-args': isCommandArgs(turn) }"
            >
              <div
                :class="isCommandArgs(turn) ? 'skill-act-args' : 'u-text'"
                :ref="(el) => registerUserTextEl(turn.id, el)"
              ><ComposerText :text="userTextContent(turn) ?? ''" :snapshot="turnSnapshot(turn)" :open-file="panelApi?.openFile" :attachments="editRefillAttachments(turn)" :media-labels="mediaLabels" :pasted-text-meta="pastedTextMeta" :open-browser-reference="(id, anchor) => openTurnBrowserReference(turn, id, anchor)" /></div>
              <button
                v-if="clampableUserTurns.has(turn.id)"
                type="button"
                class="u-text-toggle"
                :aria-expanded="!isUserTextClamped(turn.id)"
                @click="toggleUserText(turn.id, $event)"
              >
                <span>{{
                  isUserTextClamped(turn.id)
                    ? t('conversation.userMessage.expand')
                    : t('conversation.userMessage.collapse')
                }}</span>
                <Icon class="u-text-toggle-car" name="chevron-down" size="sm" aria-hidden="true" />
              </button>
            </div>
          </div>
          <div v-for="receipt in projectTranscript.receipts(turn)" :key="`${receipt.messageId}:${receipt.threadId}`" class="u-forward" :data-message-id="receipt.messageId" :data-block-key="`message:${receipt.messageId}`">
            <Icon class="u-forward-arrow" name="tower-forwarded-message" size="sm" /><PeerIcon :agent="receipt.threadId" />
            <i18n-t tag="span" class="u-forward-to" keypath="projects.message.forwardedTo" scope="global"><template #name><button type="button" class="u-forward-name" :disabled="!projectChat.linked.value" @click="projectChat.openPeer(receipt.threadId, receipt.messageId)">{{ projectChat.titleOf(receipt.threadId) }}</button></template></i18n-t>
            <span v-if="projectChat.queuedFor(receipt.messageId).includes(receipt.threadId)" class="u-forward-queue"><span class="u-forward-queued"><Icon name="tower-queued-message" size="sm" />{{ t('projects.message.queued') }}</span><button type="button" class="u-forward-now" @click="projectChat.sendNow(receipt.messageId)"><Icon name="tower-send-now" size="sm" />{{ t('projects.message.sendNow') }}</button></span>
          </div>
          <div v-if="turn.createdAt || canEditTurn(turn) || steerReceiptPhase(turn)" class="u-meta">
            <Tooltip v-if="steerReceiptPhase(turn)" :text="steerReceiptTooltip(turn)">
              <span
                class="u-steer-receipt"
                :class="`is-${steerReceiptPhase(turn)}`"
                role="status"
                tabindex="0"
              >
                <span>{{ steerReceiptText(turn) }}</span>
              </span>
            </Tooltip>
            <Tooltip :text="t('filePreview.copy')">
            <IconButton
              v-if="canCopyUserTurn(turn)"
              class="u-copy"
              size="xs"
              :label="t('filePreview.copy')"
              @click.stop="copyUserMessage(turn)"
            >
              <Icon v-if="copiedTurn !== turn.id" name="copy" size="sm" />
              <Icon v-else name="check" size="sm" />
            </IconButton>
            </Tooltip>
            <div v-if="canEditTurn(turn)" class="u-edit-wrap" :class="{ undoing: undoingTurnId === turn.id }">
              <Tooltip :text="t('conversation.undoTooltip')">
              <IconButton
                class="u-edit"
                size="xs"
                :label="t('conversation.undoTooltip')"
                @click="onUndo(turn)"
              >
                <Icon name="undo" size="sm" />
              </IconButton>
              </Tooltip>
            </div>
            <MessageTime v-if="turn.createdAt" :time="turn.createdAt" />
          </div>
          <CreateProgressBlock
            v-if="worktree && turn.id === worktreeAnchorTurnId"
            :worktree="worktree"
            :session-id="sessionId"
          />
        </div>
      </template>

      <!-- Compaction divider — prior turns stay untouched; summary opens in
           the right-side panel on click. The entry needs the provider's
           compaction lookup: where the API is blanked (an embedded subagent
           transcript, whose turns the root lookup cannot resolve) the label
           stays a plain inert divider. -->
      <div
        v-else-if="turn.role === 'compaction' && turn.compaction?.error"
        class="compact-divider compact-divider--failed turn-anchor"
        :data-turn-id="turn.id"
        role="separator"
      >
        <span class="cd-card cd-failed" :title="compactionFailureDetail(turn)">
          <span class="cd-chip" aria-hidden="true">
            <Icon name="collapse" size="sm" />
          </span>
          <span class="cd-title">{{ compactionFailedTitle(turn) }}</span>
          <span class="cd-reason">{{ formatProviderErrorMessage(turn.compaction.error.message) }}</span>
        </span>
      </div>
      <div
        v-else-if="turn.role === 'compaction'"
        class="compact-divider compact-divider--compacted turn-anchor"
        :data-turn-id="turn.id"
        role="separator"
      >
        <component
          :is="canOpenCompactionSummary(turn) ? 'button' : 'span'"
          v-bind="canOpenCompactionSummary(turn) ? { type: 'button', 'aria-expanded': isCompactionSummaryOpen(turn) } : {}"
          class="cd-card"
          :class="{ 'cd-btn': canOpenCompactionSummary(turn), 'cd-open': isCompactionSummaryOpen(turn) }"
          @click="canOpenCompactionSummary(turn) ? panelApi?.openCompaction?.({ turnId: turn.id }) : undefined"
        >
          <span class="cd-chip" aria-hidden="true">
            <Icon name="collapse" size="sm" />
          </span>
          <span class="cd-body">
            <span class="cd-title">{{ compactionBaseLabel(turn) }}</span>
            <span v-if="compactionTokenDelta(turn) || compactionSavedLabel(turn)" class="cd-metrics">
              <span v-if="compactionTokenDelta(turn)" class="cd-tokens">{{ compactionTokenDelta(turn) }}</span>
              <span v-if="compactionSavedLabel(turn)" class="cd-saved">{{ compactionSavedLabel(turn) }}</span>
            </span>
          </span>
          <span v-if="canOpenCompactionSummary(turn)" class="cd-chevron" aria-hidden="true">
            <Icon name="chevron-right" size="sm" />
          </span>
        </component>
      </div>

      <!-- Cron notice — a turn triggered by a scheduled reminder, rendered as
           a lightweight in-transcript notice rather than a user bubble. -->
      <CronNotice v-else-if="turn.role === 'cron'" :text="turn.text" :cron="turn.cron" :turn-id="turn.id" :created-at="turn.createdAt" />

      <GoalNotice v-else-if="turn.role === 'goal'" :text="turn.text" :turn-id="turn.id" :created-at="turn.createdAt" />

      <ProjectMessageTurn
        v-else-if="turn.role === 'project_message' && !projectTranscript.isMerged(turn)"
        :turn="turn"
        :group="projectTranscript.groupOf(turn)"
        :brief="projectTranscript.isBrief(turn)"
        :refs="projectTranscript.reportRefs.value"
        :waiting="projectTranscript.waiting.value"
      >
        <template v-if="turn.attachments?.length" #attachments>
          <MediaRail
            v-if="mediaAttachments(turn).length > 0"
            class="u-media-rail"
            :attachments="mediaAttachments(turn)"
            :label="t('composer.mediaAttachments')"
            @activate="(att, img) => openRailMedia(att, img, turn.id)"
          />
          <FileAttachmentPills v-if="fileAttachments(turn).length > 0" :attachments="fileAttachments(turn)" />
        </template>
      </ProjectMessageTurn>
      <template v-else-if="turn.role === 'project_message'" />

      <!-- Assistant turn → left-aligned, no name/role label. Everything before
           the final text block folds into a TurnFold row once the turn
           settles; the final text (and any trailing blocks) stays visible. -->
      <div v-else class="a-msg turn-anchor" :class="{ 'is-marked': highlightMessageId === turn.id }" :data-turn-id="turn.id">
        <TurnFold
          v-if="!inspector && turnFolding && assistantFold(turn).folded.length > 0"
          data-block-key="fold"
          :items="assistantFold(turn).folded"
          mobile
          :streaming-tail-index="streamingTailIndex(turn)"
          :activity-run-tail-index="activityRunTailIndex(turn)"
          :live="turn.id === streamingTurnId"
          :parked="turnParked(turn)"
          :seed-ms="turnActivitySeedMs(turnBlocks(turn))"
          :created-ms="isoMs(turn.createdAt)"
          :ended-ms="isoMs(turn.endedAt)"
          :duration-ms="turn.durationMs"
          :resolve-file-path="turnFilePathResolver(turn)"
          :resolve-image="turnImageResolver(turn)"
          @open-media="onOpenMedia"
          @detach="onDetach"
        />
        <BlockList :items="assistantVisibleBlocks(turn)" :item-key="renderBlockKey" :enabled="windowHistory" scope="visible-blocks"><template #default="{ item: blk, index: bi }">
          <ThinkingBlock v-if="blk.kind === 'thinking'" :data-block-key="renderBlockKey(blk, bi)" :text="blk.thinking" mobile :streaming="isStreamingRenderBlock(turn, blk)" :started-at="blk.startedAt" :duration-ms="blk.durationMs" :instant-reveal="inspector" />
          <div v-else-if="blk.kind === 'text' && blk.text" class="msg" :data-block-key="renderBlockKey(blk, bi)"><Markdown :text="blk.text" :streaming="isStreamingRenderBlock(turn, blk)" :state-key="renderBlockKey(blk, bi)" :open-file="panelApi?.openFile" :resolve-file-path="turnFilePathResolver(turn)" :resolve-image="turnImageResolver(turn)" /></div>
          <ActivityRun
            v-else-if="blk.kind === 'activity-run'"
            :data-block-key="renderBlockKey(blk, bi)"
            :items="blk.items"
            mobile
            :live="isLiveActivityRun(turn, blk)"
            :streaming="isStreamingActivityRun(turn, blk)"
            :force-open="inspector"
            :resolve-file-path="turnFilePathResolver(turn)"
            :resolve-image="turnImageResolver(turn)"
            @open-media="onOpenMedia"
            @detach="onDetach"
          />
          <template v-else-if="blk.kind === 'tool'">
            <ToolCall :data-block-key="renderBlockKey(blk, bi)" :tool="blk.tool" mobile :resolve-file-path="turnFilePathResolver(turn)" :resolve-image="turnImageResolver(turn)" @open-media="onOpenMedia" @detach="onDetach" />
            <ContextCueRow v-if="showDebugContext && blk.tool.note" :cue="toolNoteCue(blk.tool)!" />
          </template>
          <ProjectLine v-else-if="blk.kind === 'project'" :data-block-key="renderBlockKey(blk, bi)" :tools="blk.tools" :question="blk.question" />
          <NotificationCard v-else-if="blk.kind === 'notification'" :data-block-key="renderBlockKey(blk, bi)" :items="blk.items" />
          <ContextCueRow v-else-if="blk.kind === 'context'" :data-block-key="renderBlockKey(blk, bi)" :cue="blk.cue" />
          <template v-if="debugModeEnabled && (blk.kind === 'thinking' || blk.kind === 'text' || blk.kind === 'tool')"><RequestDebugRow v-for="(debug, di) in blk.debug ?? []" :key="di" :debug="debug" /></template>
        </template></BlockList>
        <BrowserSources
          v-if="!inspector && turn.id !== streamingTurnId && isAssistantRunEnd(ti) && !runGoesOn(ti)"
          :turns="stableAssistantRun(ti)"
        />
        <!-- Per-turn file-change summary — suppressed in inspector mode: the
             sub-agent detail view stays a pure trajectory, no diff card. -->
        <TurnFilesSummary
          v-if="!inspector && turnFileChangesById.get(turn.id)"
          data-block-key="files"
          :changes="turnFileChangesById.get(turn.id)!.changes"
          :turn-id="turn.id"
          :daemon-turn-id="turnFileChangesById.get(turn.id)!.daemonTurnId"
          :expected="turnFileChangesById.get(turn.id)!.expected"
          :session-id="turn.sessionId"
          :cwd="props.cwd"
          :interactive="turnFilesInteractive"
        />
        <!-- The report repeats the answer above it, so only the message's line stands for it. -->
        <ProjectMessage
          v-if="projectTranscript.sentRef(turn)"
          class="a-sent"
          head-only
          :message="{ id: projectTranscript.sentRef(turn)!, direction: 'to', peer: { kind: 'coordinator' }, body: '', createdAt: turn.endedAt ?? turn.createdAt }"
          :open="false"
          side="thread"
          :linked="projectChat.linked.value"
          :highlight="highlightMessageId === projectTranscript.sentRef(turn)"
          @open-peer="projectChat.openPeer"
        />
        <div v-if="!inspector && !projectTranscript.onlyLines(turn) && turn.id !== streamingTurnId && isAssistantRunEnd(ti) && !runGoesOn(ti) && (props.turns[ti + 1]?.steered !== true || forkEntryAvailable(turn)) && (assistantRunHasOutput(ti) || forkEntryAvailable(turn)) && (assistantRunFinalText(ti).trim().length > 0 || turnTimeLabel(turn) || forkEntryAvailable(turn))" class="a-msg-ft" data-block-key="footer">
          <div class="a-msg-meta">
            <Tooltip :text="t('filePreview.copy')">
            <button
              v-if="assistantRunFinalText(ti).trim().length > 0"
              class="a-cpbtn"
              :aria-label="t('filePreview.copy')"
              @click="copyAssistantRun(ti)"
            >
              <Icon v-if="copiedTurn !== turn.id" name="copy" size="sm" />
              <Icon v-else name="check" size="sm" />
            </button>
            </Tooltip>
            <Tooltip v-if="forkEntryAvailable(turn)" :text="t('conversation.forkFromHere')">
            <button
              class="a-cpbtn"
              :aria-label="t('conversation.forkFromHere')"
              :disabled="forkPending"
              @click="forkAssistantRun(turn)"
            >
              <Icon name="git-fork" size="sm" />
            </button>
            </Tooltip>
            <div v-if="$slots['assistant-reply-actions']" class="a-reply-actions">
              <slot name="assistant-reply-actions" :turn="assistantRunFinalTurn(ti)" />
            </div>
            <span v-if="turnTimeLabel(turn)" class="a-time">{{ turnTimeLabel(turn) }}</span>
            <slot v-if="$slots['assistant-reply-status']" name="assistant-reply-status" :turn="assistantRunFinalTurn(ti)" />
          </div>
          <Transition name="sr-fade">
            <SessionRatingRow
              v-if="ratingView && turn.id === ratingTurnId"
              :key="ratingView.appearanceId"
              :view="ratingView"
              @shown="ratingShown"
              @select="selectRating"
              @undo="undoRating"
            />
          </Transition>
        </div>
      </div>

      <!-- Manually stopped latest turn (Esc) — from the session's lastTurnReason. -->
      <div
        v-if="turn.role === 'assistant' && turn.id === interruptedTurnId"
        class="compact-divider compact-divider-interrupted"
        role="separator"
      >
        <span class="cd-line" aria-hidden="true" />
        <span class="cd-label" role="status">{{ t('conversation.turnInterrupted') }}</span>
        <span class="cd-line" aria-hidden="true" />
      </div>
      <div v-if="turn.contextAfter?.length" class="context-cues context-cues--after">
        <ContextCueRow v-for="cue in turn.contextAfter" :key="cue.id" :cue="cue" />
      </div>
      </div>
      <slot name="after-turn" :turn="turn" />
      </template>
    </component>
    <slot name="after-turns" />

    <!-- Model-request failure (e.g. provider 429 after retry exhaustion): the
         turn died and nothing resumes it on its own — a persistent card, since
         the transient error toast alone leaves a silently dead session. -->
    <TurnFailedCard
      v-if="turnFailed"
      :ref="transcriptAux('failed')"
      :error="turnError"
      :read-only="readOnly"
      :relogin="turnRelogin"
      @resume="emit('resumeTurn')"
      @relogin="emit('relogin')"
    />

    <Transition name="sr-fade">
      <div v-if="ratingStandalone && ratingView" :ref="transcriptAux('rating')" class="sr-tailrow">
        <SessionRatingRow
          :key="ratingView.appearanceId"
          :view="ratingView"
          standalone
          @shown="ratingShown"
          @select="selectRating"
          @undo="undoRating"
        />
      </div>
    </Transition>

    <!-- Pending approvals are rendered in the bottom dock (ConversationPane),
         alongside questions, so both blocking prompts share one position. -->

    <div
      v-if="showMascot && !isCompacting"
      :ref="transcriptAux('working')"
      class="sending-placeholder"
      :class="{ 'sending-placeholder--retry': showWorking && isRetrying }"
    >
      <Tooltip :text="retryTooltip" :max-lines="8">
        <WorkingIndicator
          :label="showWorking ? workingLabel : ''"
          :label-detail="showWorking ? workingLabelDetail : null"
          :idle="!showWorking"
        >
          <span v-if="showWorking && isRetrying" class="sending-retry-reason">{{ retryReason }}</span>
        </WorkingIndicator>
      </Tooltip>
    </div>

    <!-- Turn-boundary compaction lives at the point where it actually runs:
         after the current turn, ahead of unread steers and queued prompts. -->
    <LiveCompactionRow
      v-if="showLiveCompaction && liveCompactionBeforeIndex === turns.length"
      :ref="transcriptAux('compaction')"
      :compacting="isCompacting"
      :instruction="pendingCompaction?.instruction"
      :started-at="compaction?.startedAt"
      @cancel="cancelScheduledCompaction"
    />

    <!-- Inline queue — pending user messages shown after the running turn.
         The head row steers into the running turn; click to edit, × to
         remove, drag the grip to reorder. -->
    <div v-if="queued.length > 0" :ref="transcriptAux('queue')" class="q-stack" :class="{ 'q-stack--project': isProjectChat }">
      <div v-if="!isProjectChat" class="q-head">
        <span class="q-title">
          <Icon name="mail" size="sm" />
          {{ t('composer.queueLabel') }} · <b>{{ t('composer.queuePending', { n: queued.length }) }}</b>
        </span>
      </div>
      <div
        v-for="(item, qi) in queued"
        :key="item.id"
        class="u-turn q-turn"
        :class="{
          'q-dragging': draggedId === item.id,
          'drop-before': dragOver?.index === qi && dragOver.position === 'before',
          'drop-after': dragOver?.index === qi && dragOver.position === 'after',
        }"
        :aria-busy="item.sending === true ? 'true' : undefined"
        @dragover="onQueueDragOver(qi, $event)"
        @drop="onQueueDrop(qi, $event)"
      >
        <Tooltip v-if="qi === 0 && !worktreeHoldsPrompts && !isCompacting && !isProjectChat" :text="queueSteerLabel">
          <button
            type="button"
            class="q-send"
            :aria-label="queueSteerLabel"
            :disabled="item.sending === true"
            @click.stop="emit('steerQueued', item.id)"
          >
            <Icon name="send" size="lg" />
          </button>
        </Tooltip>
        <div class="u-bub q-bub">
          <span
            class="q-grip"
            :title="t('composer.queueDragTitle')"
            :draggable="item.sending !== true"
            @dragstart="onQueueDragStart(qi, $event)"
            @dragend="onQueueDragEnd"
          >
            <Icon name="grip" size="sm" />
          </span>
          <div class="q-content">
            <MediaRail
              v-if="queueMediaAttachments(item).length > 0"
              class="q-media-rail"
              :attachments="queueMediaAttachments(item)"
              :label="t('composer.mediaAttachments')"
              @activate="(att, img) => openRailMedia(att, img, queueClampId(item))"
            />
            <div class="q-clamp u-text-wrap" :class="{ 'is-clamped': isUserTextClamped(queueClampId(item)) }">
              <Tooltip :text="queueEditable(item) ? t('composer.editQueued') : undefined">
                <button
                  type="button"
                  class="q-body"
                  :disabled="!queueEditable(item)"
                  :ref="(el) => registerUserTextEl(queueClampId(item), el)"
                  @click="onQueueBodyTap(item.id)"
                >
                  <span v-if="item.text" class="u-text q-text"><ComposerText :text="item.text" :snapshot="queueSnapshot(item)" :interactive="false" :attachments="item.attachments" :media-labels="mediaLabels" :pasted-text-meta="pastedTextMeta" /></span>
                  <span v-else class="q-text q-text-placeholder">
                    <Icon name="file" size="sm" />
                    {{ t('composer.queuedAttachments', { n: item.attachments?.length ?? 0 }) }}
                  </span>
                </button>
              </Tooltip>
              <button
                v-if="clampableUserTurns.has(queueClampId(item))"
                type="button"
                class="u-text-toggle"
                :aria-expanded="!isUserTextClamped(queueClampId(item))"
                @click="toggleUserText(queueClampId(item), $event)"
              >
                <span>{{
                  isUserTextClamped(queueClampId(item))
                    ? t('conversation.userMessage.expand')
                    : t('conversation.userMessage.collapse')
                }}</span>
                <Icon class="u-text-toggle-car" name="chevron-down" size="sm" aria-hidden="true" />
              </button>
            </div>
            <div v-if="queueFileAttachments(item).length > 0" class="q-imgs">
              <template v-for="(att, ai) in queueFileAttachments(item)" :key="ai">
                <span class="q-file">
                  <Icon name="file" size="sm" />
                  <span class="q-file-name">{{ att.name ?? att.fileId }}</span>
                </span>
              </template>
            </div>
          </div>
          <!-- Touch-only explicit edit: on hover devices the body itself is
               tap-to-edit; on touch a stray tap must not dequeue the draft. -->
          <IconButton
            v-if="queueEditable(item)"
            class="q-edit"
            size="xs"
            :label="t('composer.editQueued')"
            @click.stop="onQueueEdit(item.id)"
          >
            <Icon name="pencil" size="sm" />
          </IconButton>
          <Tooltip :text="t('composer.remove')">
          <IconButton
            class="q-rm"
            size="xs"
            tone="danger"
            :label="t('composer.remove')"
            :disabled="item.sending === true"
            @click.stop="removeQueued(item.id)"
          >
            <Icon name="close" size="sm" />
          </IconButton>
          </Tooltip>
        </div>
        <div v-if="isProjectChat" class="u-forward">
          <span class="u-forward-queue">{{ t('projects.message.queued') }}<button v-if="!worktreeHoldsPrompts" type="button" class="u-forward-now" @click="sendQueuedNow(item.id)">{{ t('projects.message.sendNow') }}</button></span>
        </div>
      </div>
    </div>
  </div>

  <!-- Floating preview for user-bubble media thumbnails (image/video). -->
  <MediaLightbox
    v-if="mediaLightbox"
    :media="mediaLightbox"
    :origin-img="mediaLightboxImg"
    :images="railImages"
    :index="mediaLightboxIndex"
    @close="
      mediaLightbox = null;
      mediaLightboxImg = null;
      mediaLightboxIndex = undefined;
    "
  />

  <!-- Selection quote bubble (划词) — teleports to body, anchored to the
       selection inside an assistant message. Disabled in transcript-only
       embeds (side chat, agent detail) and by the release gate
       (SELECTION_QUOTE_ENABLED). -->
  <SelectionActionBubble
    v-if="selectionActionsOn"
    :visible="selectionBubble !== null"
    :x="selectionBubble?.x ?? 0"
    :y="selectionBubble?.y ?? 0"
    :bottom="selectionBubble?.bottom ?? 0"
    :px="selectionBubble?.px"
    :py="selectionBubble?.py"
    :quote="selectionBubble?.quote ?? ''"
    :focus-on-open="selectionKeyboard"
    :focus-return-el="chatRootRef"
    :boundary-el="chatRootRef"
    :keep-on-context-click="selectionContextMenu !== undefined"
    @action="onSelectionAction"
    @close="onSelectionBubbleClose"
  />
  <TableSelectionContextMenu ref="tableSelectionMenuRef" :allow-quote="selectionActionsOn" @quote="onTableSelectionQuote" />
</template>

<style scoped>
.chat-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px 16px;
  color: var(--color-text-quaternary);
  text-align: center;
}
.chat-empty-text { font-size: var(--text-sm); }

.chat-loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 16px;
  color: var(--color-text-faint);
}
.chat-loading-text { font-size: var(--text-sm); }

.chat {
  text-autospace: normal;
  --markdown-image-max-height: 22.5rem;
  --chat-turn-gap: 16px;
  --chat-assistant-gap: 10px;
  --chat-block-gap: 10px;
  --chat-strip-gap: 12px;
  --chat-group-gap: 6px;
  --chat-strip-tight: 4px;
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 16px 14px 20px;
  flex: 1;
  min-height: 0;
  position: relative;
}
.chat :deep(pre),
.chat :deep(code) { text-autospace: no-autospace; }
.chat .chat-empty { align-self: stretch; }

.chat-row {
  padding-top: var(--chat-turn-gap);
}
.context-cues {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.context-cues--before {
  margin-bottom: var(--space-2);
}
.context-cues--after {
  margin-top: var(--space-2);
}
.chat-row[data-row-kind='assistant'] {
  padding-top: var(--chat-assistant-gap);
}
.chat > .chat-row:first-child {
  padding-top: 0;
}
.chat[data-first-kind] > :is(.block-list, .transcript-list) {
  margin-top: calc(-1 * var(--chat-turn-gap));
}
.chat[data-first-kind='assistant'] > :is(.block-list, .transcript-list) {
  margin-top: calc(-1 * var(--chat-assistant-gap));
}
.chat > .top-sentinel + :is(.block-list, .transcript-list) {
  margin-top: 0;
}

.chat > .sending-placeholder,
.chat > :deep(.activity-notice) {
  margin-top: var(--chat-turn-gap);
}
.chat > .sending-placeholder:first-child,
.chat > :deep(.activity-notice:first-child) {
  margin-top: 0;
}

.u-turn {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  align-self: flex-start;
  width: 100%;
}

.u-bub {
  align-self: flex-end;
  max-width: min(640px, 78%);
  background: var(--color-user-bubble-bg);
  color: var(--color-text);
  border-radius: var(--radius-lg);
  padding: 10px 12px;
  font-size: var(--content-font-size);
  line-height: var(--leading-normal);
}
.u-meta {
  align-self: flex-end;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 6px;
  max-width: 78%;
  margin-top: 6px;
  user-select: none;
}
.u-steer-receipt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
  white-space: nowrap;
}
.u-steer-receipt.is-accepted { color: var(--color-accent); }
.u-meta .u-edit {
  min-height: 20px;
  box-sizing: border-box;
}
.u-meta :deep(.msg-time) {
  min-height: 20px;
  padding: 0 0 0 3px;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: 20px;
  opacity: 1;
}
.u-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.u-text-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
}
.u-text-wrap-args {
  margin-top: var(--space-1);
}
.u-text-wrap.is-clamped::before {
  content: '';
  width: 120px;
  max-width: 100%;
}
.u-text-wrap.is-clamped > .u-text,
.u-text-wrap.is-clamped > .skill-act-args {
  max-height: calc(10 * 1lh);
  overflow: hidden;
  mask-image: linear-gradient(to bottom, black calc(100% - 5lh), transparent calc(100% - 1lh));
  -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 5lh), transparent calc(100% - 1lh));
}
.u-text-wrap.is-clamped > .ui-tip > .q-body {
  max-height: calc(3 * 1lh);
  overflow: hidden;
  mask-image: linear-gradient(to bottom, black calc(100% - 1.2lh), transparent calc(100% - 0.2lh));
  -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 1.2lh), transparent calc(100% - 0.2lh));
}
.u-text-toggle {
  margin-top: var(--space-2);
  padding: var(--space-2) var(--space-4);
}
.u-text-wrap.is-clamped .u-text-toggle {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  margin-top: 0;
}
.u-text-toggle-car {
  transition: transform var(--duration-base) var(--ease-out);
}
.u-text-toggle[aria-expanded='true'] .u-text-toggle-car {
  transform: rotate(180deg);
}

.u-meta .u-edit:hover:not(:disabled),
.u-meta .u-copy:hover:not(:disabled) { color: var(--color-accent); }
.a-cpbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px;
  background: none;
  border: none;
  border-radius: var(--radius-xs);
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-base);
  line-height: 1;
  cursor: pointer;
  transition: opacity 0.12s, color 0.12s, background-color 0.12s;
  min-height: 20px;
  box-sizing: border-box;
}
.a-cpbtn:hover { opacity: 1; color: var(--color-accent); background: var(--color-hover); }
.u-edit-wrap { display: flex; justify-content: flex-end; }

.compact-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  align-self: stretch;
  width: 100%;
  margin: 0;
  user-select: none;
}
.compact-divider-interrupted {
  margin-top: var(--chat-turn-gap);
}
.cd-line {
  flex: 1;
  height: 1px;
  background: var(--color-line);
}
.cd-label {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 80%;
  font-size: var(--text-base);
  color: var(--color-text-faint);
  white-space: nowrap;
}
.cd-card,
.compact-divider--live :deep(.cd-card) {
  box-sizing: border-box;
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  padding: 4px 8px 4px 5px;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  font: var(--text-xs)/1.25 var(--font-ui);
  color: var(--color-text-muted);
  text-align: left;
  white-space: nowrap;
}
.cd-chip,
.compact-divider--live :deep(.cd-chip) {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--color-context-compaction) 13%, transparent);
  color: var(--color-context-compaction);
}
.cd-body,
.compact-divider--live :deep(.cd-body) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 7px;
  row-gap: 3px;
  min-width: 0;
}
.cd-metrics {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 7px;
  row-gap: 3px;
  min-width: 0;
}
.cd-title,
.compact-divider--live :deep(.cd-title) {
  min-width: 0;
  color: var(--color-text);
  font-weight: var(--weight-medium);
  white-space: normal;
  overflow-wrap: anywhere;
}
.cd-tokens {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.cd-saved {
  flex: none;
  padding: 1px 5px;
  border-radius: var(--radius-xs);
  background: var(--color-success-soft);
  color: var(--color-success);
  font-size: 11px;
  font-weight: var(--weight-medium);
  font-variant-numeric: tabular-nums;
}
.cd-failed .cd-chip {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}
.cd-failed .cd-title {
  flex: none;
  color: var(--color-danger);
  white-space: nowrap;
}
.cd-reason {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cd-chevron {
  flex: none;
  display: inline-flex;
  color: var(--color-text-faint);
}
.cd-btn {
  cursor: pointer;
}
.cd-card.cd-btn:hover {
  background: var(--color-hover);
  border-color: var(--color-line-strong);
}
.cd-card.cd-open {
  border-color: var(--color-line-strong);
}
.cd-card.cd-open .cd-chevron {
  color: var(--color-text);
}
.cd-card.cd-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

.chat > .turn-failed {
  margin-top: var(--chat-turn-gap);
}
.chat > .turn-failed:first-child {
  margin-top: 0;
}
.a-msg {
  align-self: flex-start;
  max-width: 94%;
  width: 94%;
}
.a-msg-ft {
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 6px;
  height: auto;
  margin-top: 6px;
  overflow: visible;
  user-select: none;
}
.a-msg-meta {
  display: flex;
  align-items: center;
  gap: 6px;
}
.a-reply-actions { display: contents; }
.a-msg-meta:has(> .a-reply-actions > *) { gap: 2px; }
.a-msg-meta:has(> .a-reply-actions > *) .a-time {
  margin-inline: 6px;
}
.chat > .sr-tailrow {
  margin-top: 6px;
}
.sr-tailrow {
  display: flex;
  align-items: center;
  min-height: 20px;
}
.sr-fade-leave-active {
  transition: opacity var(--duration-slow) var(--ease-out);
}
.sr-fade-leave-to {
  opacity: 0;
}
.a-time {
  display: inline-flex;
  align-items: center;
  font-size: var(--text-base);
  color: var(--color-text-muted);
  line-height: 20px;
}

.a-cpbtn svg {
  display: block;
  flex: none;
}
@media (hover: none) {
  .a-msg-ft {
    height: auto;
    margin-top: 6px;
  }
  .a-cpbtn {
    font-size: var(--text-sm);
    padding: 8px 10px;
    margin: -4px -6px;
  }
}
.a-msg .msg {
  font-size: var(--text-base);
  line-height: var(--leading-prose);
  color: var(--color-text);
  font-weight: 500;
}
.a-msg .msg :deep(p) { margin: 0; }
.a-msg .msg :deep(p + p) { margin-top: 8px; }
.a-msg > :deep(.think),
.a-msg > :deep(.block-list > .history-row > .think),
.a-msg > :deep(.tool-group),
.a-msg > :deep(.block-list > .history-row > .tool-group),
.a-msg > :deep(.activity-run),
.a-msg > :deep(.block-list > .history-row > .activity-run),
.a-msg > :deep(.agent-group),
.a-msg > :deep(.block-list > .history-row > .agent-group),
.a-msg > :deep(.tool-line),
.a-msg > :deep(.block-list > .history-row > .tool-line),
.a-msg > :deep(.media-tool),
.a-msg > :deep(.block-list > .history-row > .media-tool),
.a-msg > :deep(.ask-receipt),
.a-msg > :deep(.block-list > .history-row > .ask-receipt) {
  margin-top: var(--chat-block-gap);
}
.a-msg > :deep(.think),
.a-msg > :deep(.block-list > .history-row > .think),
.a-msg > :deep(.turn-fold),
.a-msg > :deep(.block-list > .history-row > .turn-fold),
.a-msg > :deep(.activity-run),
.a-msg > :deep(.block-list > .history-row > .activity-run) {
  margin-top: var(--chat-strip-gap);
}
.a-msg > :deep(.tool-line),
.a-msg > :deep(.block-list > .history-row > .tool-line),
.a-msg > :deep(.ntf-list),
.a-msg > :deep(.block-list > .history-row > .ntf-list) {
  margin-top: var(--chat-group-gap);
}
.a-msg > .msg + :deep(.tool-line),
.a-msg > :deep(.block-list > .history-row:has(> .msg) + .history-row > .tool-line),
.a-msg > .msg + :deep(.ntf-list),
.a-msg > :deep(.block-list > .history-row:has(> .msg) + .history-row > .ntf-list) {
  margin-top: var(--chat-strip-gap);
}
.a-msg > :deep(.tool-line + .tool-line),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line) + .history-row > .tool-line),
.a-msg > :deep(.ntf-list + .tool-line),
.a-msg > :deep(.block-list > .history-row:has(> .ntf-list) + .history-row > .tool-line),
.a-msg > :deep(.tool-line + .ntf-list),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line) + .history-row > .ntf-list) {
  margin-top: var(--chat-strip-tight);
}
.a-msg > :deep(.tool-line.open + .tool-line),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line.open) + .history-row > .tool-line),
.a-msg > :deep(.ntf-list:has(.tool-line.open) + .tool-line),
.a-msg > :deep(.block-list > .history-row:has(> .ntf-list .tool-line.open) + .history-row > .tool-line),
.a-msg > :deep(.tool-line.open + .ntf-list),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line.open) + .history-row > .ntf-list) {
  margin-top: var(--chat-group-gap);
}
.a-msg > :deep(.tool-line + .think),
.a-msg > :deep(.tool-line + .activity-run),
.a-msg > :deep(.ntf-list + .think),
.a-msg > :deep(.ntf-list + .activity-run),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line) + .history-row > .think),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line) + .history-row > .activity-run),
.a-msg > :deep(.block-list > .history-row:has(> .ntf-list) + .history-row > .think),
.a-msg > :deep(.block-list > .history-row:has(> .ntf-list) + .history-row > .activity-run) {
  margin-top: var(--chat-strip-tight);
}
.a-msg > :deep(.tool-line.open + .think),
.a-msg > :deep(.tool-line.open + .activity-run),
.a-msg > :deep(.ntf-list:has(.tool-line.open) + .think),
.a-msg > :deep(.ntf-list:has(.tool-line.open) + .activity-run),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line.open) + .history-row > .think),
.a-msg > :deep(.block-list > .history-row:has(> .tool-line.open) + .history-row > .activity-run),
.a-msg > :deep(.block-list > .history-row:has(> .ntf-list .tool-line.open) + .history-row > .think),
.a-msg > :deep(.block-list > .history-row:has(> .ntf-list .tool-line.open) + .history-row > .activity-run) {
  margin-top: var(--chat-group-gap);
}

.a-msg > .msg:first-child,
.a-msg > :deep(.think:first-child),
.a-msg > :deep(.tool-group:first-child),
.a-msg > :deep(.activity-run:first-child),
.a-msg > :deep(.agent-group:first-child),
.a-msg > :deep(.tool-line:first-child),
.a-msg > :deep(.ntf-list:first-child),
.a-msg > :deep(.media-tool:first-child),
.a-msg > :deep(.ask-receipt:first-child),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .msg),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .think),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .tool-group),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .activity-run),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .agent-group),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .tool-line),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .ntf-list),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .media-tool),
.a-msg > :deep(.block-list:first-child > .history-row:first-child > .ask-receipt) {
  margin-top: 0;
}
.a-msg > :deep(.ntf-list),
.a-msg > :deep(.block-list > .history-row > .ntf-list) {
  margin-bottom: 0;
}
.a-msg > :deep(.block-list > .history-row > .agent-card) {
  margin: 0;
}
.a-msg > :deep(.block-list:last-child > .history-row:last-child > .agent-card) {
  margin-bottom: var(--space-1);
}
.a-msg :deep(:not(pre) > code:not(.md code)) {
  font: .9em var(--font-mono);
  background: var(--color-inline-code-bg);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  padding: 1px 6px;
  color: var(--color-accent-hover);
}

@container (min-width: 760px) {
  .a-msg .msg :deep(.markstream-vue.markdown-renderer:has(.md-table-actions)) {
    content-visibility: visible;
  }

  .a-msg .msg :deep(.table-node-wrapper.md-table-wide) {
    margin-left: calc(-0.5 * max(0px, (var(--markdown-code-action-size) + var(--markdown-code-action-gap)) - (var(--md-table-wide-full) - var(--md-table-wide-width))));
  }

  .a-msg .msg :deep(.table-node-wrapper:not(.md-table-wide)) {
    --table-cell-cap: min(var(--p-table-cell-max), 36cqi);
  }
}

.u-media-rail {
  margin-bottom: var(--space-2);
}

.sending-placeholder {
  box-sizing: border-box;
  align-self: flex-start;
  display: flex;
  align-items: center;
  min-height: 48px;
  padding: 0;
  user-select: none;
}
.sending-placeholder .working-indicator {
  align-self: center;
}

.sending-placeholder--retry {
  min-width: 0;
  max-width: 100%;
}
.sending-placeholder--retry :deep(.working-indicator) {
  flex-wrap: nowrap;
  column-gap: 0;
  max-width: 100%;
  min-width: 0;
}
.sending-placeholder--retry :deep(.wi-label) {
  flex-shrink: 0;
  margin-left: var(--space-3);
  font-variant-numeric: tabular-nums;
}
.sending-retry-reason {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  animation: ui-breathe 1.6s var(--ease-in-out) infinite;
}
.sending-retry-reason::before {
  content: '·';
  margin: 0 4px;
}
@media (prefers-reduced-motion: reduce) {
  .sending-retry-reason {
    animation: none;
  }
}

.skill-act {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.skill-act-head {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--p-pill-fg);
  display: flex;
  align-items: center;
  gap: 6px;
}
.skill-act-arrow {
  color: var(--p-pill-icon);
  font-size: var(--text-base);
}
.skill-act-args {
  font-size: var(--text-base);
  color: var(--color-text-faint);
  padding-left: 17px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (max-width: 640px) {
  .chat {
    box-sizing: border-box;
    width: 100%;
    padding: 14px max(12px, var(--safe-right)) 18px max(12px, var(--safe-left));
  }
  .u-bub {
    max-width: min(88%, calc(100vw - 52px));
  }
  .a-msg {
    width: 100%;
    max-width: 100%;
  }
  .a-msg :deep(.md),
  .a-msg :deep(.markdown-renderer),
  .a-msg :deep(.code-block-container),
  .a-msg :deep(.diff-wrap),
  .a-msg :deep(pre) {
    max-width: 100%;
  }
  .a-msg :deep(.code-block-container pre),
  .a-msg :deep(.diff-pre) {
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
  .a-msg :deep(.media-tool.mob) {
    width: min(44vw, 160px);
  }
  .cd-label {
    min-width: 0;
    max-width: calc(100% - 48px);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .u-edit-confirm {
    flex-wrap: wrap;
    justify-content: flex-end;
    max-width: calc(100vw - 28px);
  }
  .ts {
    font-size: var(--text-sm);
  }
  .chat-empty-text,
  .chat-loading-text {
    font-size: var(--ui-b1);
  }
  .cd-label {
    font-size: var(--text-base);
  }
}

.top-sentinel {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 0;
  min-height: 28px;
  user-select: none;
}
.top-sentinel-loading {
  opacity: 0.8;
}
.top-sentinel-text {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--color-text-faint);
  font-size: var(--text-sm);
}

.chat { background: transparent; }
.chat {
  gap: 0;
  padding: 22px 20px 26px;
}
.u-bub {
  background: var(--color-user-bubble-bg);
  border-radius: var(--radius-lg);
  padding: 10px 12px;
}
.a-msg {
  max-width: 100%;
  width: 100%;
}

.chat > .compact-divider--live,
.compact-divider--before-steer {
  margin-top: var(--chat-turn-gap);
}
.chat > .compact-divider--live:first-child {
  margin-top: 0;
}
.chat > .sending-placeholder + .compact-divider--live {
  margin-top: 4px;
}
.compact-divider--live.compact-divider--compacting {
  min-height: 48px;
}
.compact-divider--live :deep(.cd-scheduled .cd-chip) {
  background: var(--color-fill-1);
  color: var(--color-text-faint);
}
.compact-divider--live :deep(.cd-scheduled .cd-title) {
  color: var(--color-text-muted);
  font-weight: var(--weight-normal);
}
.compact-divider--live :deep(.cd-live .cd-chip .ui-spinner) {
  color: var(--color-context-compaction);
}
.compact-divider--live :deep(.cd-instruction) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
  color: var(--color-text-faint);
}
.compact-divider--live :deep(.cd-cancel) {
  flex: none;
  margin-right: -2px;
  color: var(--color-text-faint);
}
.chat > .q-stack {
  margin-top: var(--chat-turn-gap);
}
.chat > .q-stack:first-child {
  margin-top: 0;
}
.q-stack {
  align-self: flex-end;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.q-head {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 0 6px;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  user-select: none;
}
.q-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.q-title b {
  color: var(--color-accent-hover);
  font-weight: var(--weight-medium);
}
.q-turn {
  position: relative;
  flex-direction: row;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
.q-send {
  flex: none;
  width: var(--space-6);
  height: var(--space-6);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-accent);
  color: var(--color-text-on-accent);
  box-shadow: var(--shadow-xs);
  cursor: pointer;
  user-select: none;
  transition: background var(--duration-fast) var(--ease-out), opacity var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}
.q-send:disabled {
  cursor: default;
  opacity: 0.5;
}
.q-send:hover:not(:disabled) {
  background: var(--color-accent-hover);
}
.q-send:active:not(:disabled) {
  transform: scale(0.92);
}
.q-send:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}
.q-send svg {
  display: block;
  flex: none;
}
.q-bub {
  display: flex;
  align-items: center;
  gap: 8px;
  width: fit-content;
  background: var(--color-user-bubble-bg);
  padding: 8px 8px 8px 6px;
  transition: background var(--duration-fast) var(--ease-out);
}
.q-bub:hover {
  background: var(--color-hover);
}
.q-content {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
}
.q-media-rail {
  width: min(100%, 320px);
}
.q-grip {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 2px;
  color: var(--color-text-faint);
  cursor: grab;
  opacity: 0.7;
  user-select: none;
}
.q-grip:hover {
  opacity: 1;
}
.q-grip:active {
  cursor: grabbing;
}
.q-clamp {
  flex: 1;
  min-width: 0;
  max-width: 100%;
}
.q-body {
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  font: inherit;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
  opacity: 0.82;
}
.q-bub:hover .q-body {
  opacity: 1;
}
.q-body:disabled {
  cursor: default;
}
.q-body :deep(.attachment-pill) {
  cursor: default;
}
.q-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.q-text-placeholder {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-text-muted);
}
.q-imgs {
  display: flex;
  gap: 4px;
  flex: none;
}
.q-file {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 6px;
  border-radius: var(--radius-sm);
  border: var(--p-hairline) solid var(--color-line);
  color: var(--color-text-muted);
  font-size: calc(var(--text-base) - 3px);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.q-bub .q-rm,
.q-bub .q-edit {
  width: 22px;
  height: 22px;
  color: var(--color-text-faint);
}
.q-bub .q-rm {
  opacity: 0;
  transition: opacity 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.q-bub:hover .q-rm,
.q-bub:focus-within .q-rm,
.q-bub .q-rm:focus-visible {
  opacity: 1;
}
.q-bub .q-edit {
  display: none;
}

@media (hover: none) {
  .q-grip { display: none; }
  .q-bub .q-edit { display: inline-flex; }
  .q-bub .q-rm,
  .q-bub .q-edit {
    opacity: 1;
    position: relative;
  }
  .q-rm::before,
  .q-edit::before {
    content: "";
    position: absolute;
    inset: -11px;
  }
}
.q-turn.q-dragging .q-bub {
  opacity: 0.45;
}
.q-turn.drop-before::before,
.q-turn.drop-after::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--color-accent);
  border-radius: var(--radius-full);
  z-index: 1;
}
.q-turn.drop-before::before {
  top: -5px;
}
.q-turn.drop-after::after {
  bottom: -5px;
}

.chat-row--none { display: none; }
.chat-row--lines > .a-msg { width: 100%; max-width: 100%; }
/* Project lines keep the gaps of ordinary tool lines, so the two kinds read as one column. */
.a-msg :deep(.project-line) { margin-top: var(--chat-group-gap); }
.a-msg > .msg + :deep(.project-line),
.a-msg > :deep(.block-list > .history-row:has(> .msg) + .history-row > .project-line) { margin-top: var(--chat-strip-gap); }
.a-msg > :deep(.project-line:first-child),
.a-msg > :deep(.block-list > .history-row:first-child > .project-line) { margin-top: 0; }
/* :where() keeps these below the card rules that follow, which hold 12px around a card. */
.a-msg > :deep(:where(.project-line, .tool-line) + .project-line),
.a-msg > :deep(.project-line + :is(.tool-line, .think, .activity-run)),
.a-msg > :deep(.block-list > .history-row:where(:has(> .project-line, > .tool-line)) + .history-row > .project-line),
.a-msg > :deep(.block-list > .history-row:where(:has(> .project-line)) + .history-row > :is(.tool-line, .think, .activity-run)) { margin-top: var(--chat-strip-tight); }
.a-msg > :deep(:where(.project-line:has(.act.is-open), .tool-line.open) + .project-line),
.a-msg > :deep(.project-line:where(:has(.act.is-open)) + :is(.tool-line, .think, .activity-run)),
.a-msg > :deep(.block-list > .history-row:where(:has(> .project-line .act.is-open, > .tool-line.open)) + .history-row > .project-line),
.a-msg > :deep(.block-list > .history-row:where(:has(> .project-line .act.is-open)) + .history-row > :is(.tool-line, .think, .activity-run)) { margin-top: var(--chat-group-gap); }
/* The steps card or an open question inside a reply keeps 12px to whatever sits around it. */
.a-msg :deep(.project-line:has(> :is(.thread-steps, .wrap-up.is-open))),
.a-msg :deep(.project-line:has(> :is(.thread-steps, .wrap-up.is-open)) + *),
.a-msg > :deep(.block-list > .history-row:has(> .project-line > :is(.thread-steps, .wrap-up.is-open)) > .project-line),
.a-msg > :deep(.block-list > .history-row:has(> .project-line > :is(.thread-steps, .wrap-up.is-open)) + .history-row > *) { margin-top: 12px; }
.a-msg > :deep(.project-line:first-child:has(> :is(.thread-steps, .wrap-up.is-open))),
.a-msg > :deep(.block-list > .history-row:first-child:has(> .project-line > :is(.thread-steps, .wrap-up.is-open)) > .project-line) { margin-top: 0; }
/* Text after a card: the 12px above stand for the paragraph's own space. */
.a-msg :deep(.project-line:has(> .thread-steps) + .msg .markdown-renderer > .node-slot:first-child),
.a-msg > :deep(.block-list > .history-row:has(> .project-line > .thread-steps) + .history-row > .msg .markdown-renderer > .node-slot:first-child) { padding-top: 0; }
.chat--project .a-msg { position: relative; }
/* Earlier replies show their action row on hover only. It keeps its place in
   the flow while hidden, so nothing moves and it never covers what follows. */
@media (hover: hover) {
  .chat--project .chat-row:has(~ .chat-row) .a-msg-ft,
  .chat--project :deep(.history-row:has(~ .history-row)) .a-msg-ft {
    opacity: 0;
  }
  .chat--project .a-msg:is(:hover, :focus-within) .a-msg-ft { opacity: 1; }
}
.u-bub { transition: background-color .5s; }
.u-bub.is-marked { background: var(--color-accent-soft); }
.u-forward {
  align-self: flex-end;
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 78%;
  margin-top: 5px;
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  line-height: 20px;
}
.u-forward-arrow { flex: none; }
.u-forward-to { min-width: 0; display: flex; align-items: center; column-gap: 0.25em; overflow: hidden; white-space: nowrap; }
.u-forward-name, .u-forward-now { padding: 0; border: 0; background: none; font: inherit; cursor: pointer; }
.u-forward-name { min-width: 0; overflow: hidden; color: var(--color-text); text-align: left; text-overflow: ellipsis; white-space: nowrap; }
.u-forward-name:disabled { cursor: default; }
.u-forward-name:not(:disabled):hover { text-decoration: underline; text-decoration-color: var(--color-line-strong); text-underline-offset: 3px; }
.u-forward-queue { flex: none; display: inline-flex; gap: 10px; }
.u-forward-to + .u-forward-queue { margin-left: 6px; }
.u-forward-queued, .u-forward-now { align-items: center; gap: 4px; }
.u-forward-queued { display: inline-flex; }
.u-forward-now { display: none; color: var(--color-link); }
.u-turn:is(:hover, :focus-within) .u-forward-now { display: inline-flex; }
@media (hover: none) {
  .u-forward-now { display: inline-flex; position: relative; }
  .u-forward-now::before { content: ''; position: absolute; inset: -11px; }
}
.u-forward-now:hover { text-decoration: underline; text-underline-offset: 3px; }
.u-forward-name:focus-visible, .u-forward-now:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; border-radius: var(--radius-xs); }
.a-msg > .a-sent, .a-msg > .a-sent + .a-msg-ft { margin-top: 6px; }
.a-msg.is-marked { border-radius: var(--radius-md); background: var(--color-accent-soft); }
.q-stack--project { gap: 14px; }
.q-stack--project .q-turn { flex-direction: column; align-items: flex-end; gap: 0; }
@media (hover: hover) {
  .q-stack--project .q-grip { opacity: 0; }
  .q-stack--project .q-bub:hover .q-grip { opacity: 1; }
}
</style>

<style scoped src="./clamp-toggle.css"></style>
<style scoped src="./markdown-wide-table.css"></style>
