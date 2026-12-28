<script setup lang="ts">
import { createComposerSnapshot, parseComposerSnapshot, textToDoc, type ComposerDocumentSnapshot, reviveQuoteBlockLinks } from '../../editor/model';
import { computed, inject, nextTick, onMounted, onUnmounted, provide, ref, watch, watchEffect, type ComponentPublicInstance } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { ChatTurn, ConversationStatus, OpenMediaRequest, QueuedPromptView, TaskItem, TurnAttachment, UIQuestion } from '../../types';
import type { QuestionResponse } from '../../api/types';
import { useSidebarTabs } from '../../core/composables';
import { BottomSheet, canChoose, ChatPane, choiceText, JumpToBottomPill, ModelSwitchLine, openQuestions, openWrapUpQuestion, ProjectQuestionCard, ProjectQuestionHint, questionDraft, replyToQuestion, TurnFailedCard, useCoordinatorSwitches, WrapUpChoicesKey, ErrorBoundary, Composer, WorkspaceTrustDialog, WorkspaceRecentSessions, ConversationToc, type ConversationTocItem, KimiCodeWordmark, KimiMascotPeek, CreateEnvironmentPicker, CreateSourceBranchPicker, turnHasOutput, turnTocTitle, type WrapUpKeyFocus } from '../../features';
import { HostNotice, resolveCompactPhase, WorkspaceIcon, WorkspacePickMenu } from '../../features/support';
import { hostsStore, configStore, sessionShellStore, promptStore, approvalsStore, sessionRuntimeStore } from '../../client/stores';
import { firstPromptsFor, settleFirstPrompt } from '../../client/lib/firstPromptDrafts';
import { useMainConversation } from '../../client/composables/useMainConversation';
import { findPromptTurn } from '../../core/conversation';
import ChatHeader from './ChatHeader.vue';
import ViewToggles from './ViewToggles.vue';
import ChatDock from './ChatDock.vue';
import SessionInfoPanel from './SessionInfoPanel.vue';
import { useSessionInfoLayout, useSessionInfoMotion } from '../../composables/useSessionInfoLayout';
import { toHtmlEl, useTranscriptScrollBinding } from '../../composables/useTranscriptScroll';
import { useTranscriptStabilityProbe } from '../../composables/useTranscriptStabilityProbe';
import WorkspaceHome from './WorkspaceHome.vue';
import TranscriptSearch from './TranscriptSearch.vue';
import { Icon, isImeKeyEvent, Spinner, Tooltip } from '../../ui';
import { closestRegion, filterWorkspaces, isEditableTarget, isFindKeyEvent, isMacosDesktop, isSelectAllKeyEvent, safeRemove, selectContentsOf, STORAGE_KEYS, type MainView } from '../../core/lib';
import { osGlobalFailures, resolvedBindingKeys } from '../../composables/useShortcuts';
import { OpenShortcutSettingsKey } from '../../lib/shortcutSettings';
import { sortBashTasks } from '../../lib/bashTaskOrder';
import type { AttachmentEntry } from '../../editor/features/attachment';
import { FetchTurnFileChangesKey, ModelDisplayKey, ResolveAgentModelKey, ResolveAgentTaskIdKey, ResolveAgentTaskStateKey, ResolveDetachableTaskKey, SubagentEffortKey } from '../../client/contracts';
import { sessionObservationOptions, toast, turnFileChangesFetcher } from '../../client/client';
import { track } from '../../lib/track';
import { isProjectChatRequest, useApprovalActions, useComposerAutoFocus, useDebugContextOverlay, useEscInterrupt, useWorkspaceTrust, useWorkspaceViews, useSidebarSessionLists, useSessionActions, useMainComposerEvents, useMessageEdit, usePromptPipeline, usePromptSubmission, useCompactionStatus, useMainTranscript, useTaskViews, useConversationViews, usePendingInteractions, useSessionActivity, useActiveSession, type ComposerSubmitPayload, useAppDialogs } from '../../client/composables';
import { restoreSendDraftAtOrigin, seedEntriesForTurnAttachments, type SelectionActionPayload } from '../../client/lib';
import type { PanelTab } from '../../client/composables';
import type { PanelLauncherType } from '../../client/panel';
import type { PanelLauncherItem } from '../../lib/panelLauncher';
import type { TurnFileChange } from '../../features';
import type { SlashCommand } from '../../core/lib';
import { feedbackTurnTarget } from '../../composables/useDesktopFeedback';
import ProjectChatHeader from '../projects/ProjectChatHeader.vue';
import ProjectDock from '../projects/ProjectDock.vue';
import { ProjectShellKey } from '../projects/useProjectShell';
import TurnFeedbackActions from '../feedback/TurnFeedbackActions.vue';
import TurnFeedbackStatus from '../feedback/TurnFeedbackStatus.vue';

const { t } = useI18n();

const props = defineProps<{
  sessionId?: string;
  supportsReplyFeedback: boolean;
  status: ConversationStatus;
  planMode?: boolean;
  pendingQuestionActions?: Record<string, 'answer' | 'dismiss'>;
  pendingApprovalActions?: Record<string, true>;
  queued?: QueuedPromptView[];
  working?: boolean;
  mobile?: boolean;
  loadingMoreError?: boolean;
  rightPanelOpen?: boolean;
  conversationWidth?: number;
  layoutMoving?: boolean;
  mainView?: MainView;
  panelTabs?: PanelTab[];
  availableTabs?: PanelLauncherItem[];
  covered?: boolean;
}>();

const feedbackCommands: readonly SlashCommand[] = [{ name: '/feedback', desc: 'feedback.send', noArgs: true }];

const emit = defineEmits<{
  openMedia: [payload: OpenMediaRequest];
  quoteAction: [payload: SelectionActionPayload];
  screenshot: [];
  selectWorkspace: [workspaceId: string];
  addWorkspace: [];
  openPr: [url: string];
  openDiff: [root: string];
  activateTab: [id: string];
  openTab: [type: PanelLauncherType];
  showTabs: [];
  togglePin: [id: string];
}>();

const screenshotSupported = (
  window as { kimiDesktop?: { isScreenshotSupported?: () => boolean } }
).kimiDesktop?.isScreenshotSupported?.() === true;
const captureScreenshotAction = screenshotSupported ? () => emit('screenshot') : undefined;
const openShortcutSettings = inject(OpenShortcutSettingsKey, undefined);
const configureScreenshotShortcut = screenshotSupported && openShortcutSettings
  ? () => openShortcutSettings('captureScreenshot')
  : undefined;
const screenshotProps = computed(() => ({
  onCaptureScreenshot: captureScreenshotAction,
  screenshotShortcutKeys: screenshotSupported ? resolvedBindingKeys('captureScreenshot') : [],
  screenshotShortcutUnavailable: !!osGlobalFailures.captureScreenshot,
  screenshotShortcutFailureReason: osGlobalFailures.captureScreenshot,
  onConfigureScreenshotShortcut: configureScreenshotShortcut,
}));
const { draftEntry, draftEntryNonce } = storeToRefs(promptStore());
const projectShell = inject(ProjectShellKey, null);
const isProjectSession = computed(() => projectShell?.projectId.value !== undefined);
const { turns, activeModelContext: modelContext, revealTurnId } = useMainTranscript();
const { tasks } = useTaskViews();
const {
  goal,
  todos,
  sessionPlans,
  hasMoreMessages,
  loadingMoreMessages: loadingMore,
  loadOlderMessages,
} = useConversationViews();
const { questions, pendingApprovals: approvals } = usePendingInteractions();
const {
  activity,
  turnActive,
  activeTurnError,
  activeTurnRetry,
  activeTurnEnd: turnEnd,
  isStartingFirstPrompt: starting,
} = useSessionActivity();
const { activeSessionWorktree: sessionWorktree, activeSessionEnvironment, activeSessionId: currentSessionId } = useActiveSession();
const { sessionLoading } = storeToRefs(sessionShellStore());
const { cancelScheduledCompaction, unqueue, reorderQueue, abortCurrentPrompt } = usePromptPipeline();
const { steerQueuedPrompt, continueActiveSession } = usePromptSubmission();
const { editMessage } = useMessageEdit();
const composerEvents = useMainComposerEvents({ onDispatch: () => followAfterUserAction() });
const { compaction, pendingCompaction } = useCompactionStatus();
const { config } = storeToRefs(configStore());
const { recentSessionsForWorkspace } = useSidebarSessionLists();
const { forkSession } = useSessionActions();
const { respondQuestion, respondApproval, dismissQuestion } = useApprovalActions();
const { anyOverlayOpen } = useAppDialogs();
const { debugModeEnabled, showDebugContext, toggleDebugContext } = useDebugContextOverlay();

const compactPhase = computed(() => resolveCompactPhase(compaction.value, pendingCompaction?.value));
const modelSwitches = useCoordinatorSwitches({
  sessionId: () => props.sessionId,
  turns: () => turns.value,
  hasEarlierTurns: () => hasMoreMessages.value,
});
const {
  workspacesView: workspaces,
  activeWorkspaceId,
  visibleWorkspace,
  activePanelRoots: panelRoots,
} = useWorkspaceViews();
const workspaceName = computed(() => visibleWorkspace.value?.name);
const activeHostId = computed(() => visibleWorkspace.value?.hostId);
const hostBlocked = computed(() => hostsStore().blocked(activeHostId.value));
const interruptible = computed(
  () => props.working === true || activeSessionEnvironment.value === 'settingUp',
);
const turnError = computed(() => activeTurnError.value ?? null);
const turnRetry = computed(() => activeTurnRetry.value ?? null);
const recentSessions = computed(() => recentSessionsForWorkspace(activeWorkspaceId.value));

const {
  trustDenied,
  trustReadPending,
  trustRejected,
  trustGateOpen,
  busy: trustBusy,
  trustWorkspace: onTrustWorkspace,
  rejectTrust,
  gateSubmitForTrust,
} = useWorkspaceTrust();

const trustSubmitBlockedReason = computed(() =>
  trustReadPending.value && !hostBlocked.value ? t('workspace.trust.checking') : undefined,
);
const trustSubmitBlockedTooltip = computed(() =>
  trustReadPending.value && !hostBlocked.value ? t('workspace.trust.checkingHint') : undefined,
);

function gateSubmit(): boolean {
  return !hostBlocked.value && gateSubmitForTrust();
}


const firstPrompts = computed(() => firstPromptsFor(activeWorkspaceId.value, props.sessionId, draftEntryNonce.value));
const firstSend = computed(() => firstPrompts.value.find(item => item.status === 'pending'));
const { activeMainConversation } = useMainConversation();
watchEffect(() => {
  const sid = props.sessionId;
  if (!sid) return;
  for (const item of firstPrompts.value) {
    if (item.status !== 'unknown' || !item.promptId || !item.original) continue;
    const conversation = activeMainConversation();
    if ((conversation?.sessionId === sid && findPromptTurn(conversation.view.turns, item.promptId)) ||
        promptStore().queueBySession[sid]?.some(queued => queued.promptId === item.promptId)) {
      settleFirstPrompt(item, 'accepted');
    }
  }
});
const isEmptyDraft = computed(() => turns.value.length === 0 && !sessionLoading.value && !firstSend.value);
const showTrustDialog = computed(
  () => trustDenied.value && (trustGateOpen.value || (isEmptyDraft.value && !trustRejected.value)),
);

const sessionInfoSessionId = computed(() => props.sessionId ?? '');
const sessionInfoEligible = computed(() =>
  !props.mobile && (props.mainView ?? 'chat') === 'chat' && !isEmptyDraft.value && Boolean(props.sessionId) && !isProjectSession.value,
);
const conversationWidth = computed(() => props.conversationWidth ?? 0);
const activeSessionId = computed(() => props.sessionId);
const rightPanelOpen = computed(() => props.rightPanelOpen === true);
const {
  mode: sessionInfoMode,
  visible: sessionInfoVisible,
  toggle: toggleSessionInfo,
} = useSessionInfoLayout({
  conversationWidth,
  activeSessionId,
  rightPanelOpen,
  eligible: sessionInfoEligible,
});

function onRejectTrust(): void {
  trustGateOpen.value = false;
  if (isEmptyDraft.value) rejectTrust();
}

const wsPickOpen = ref(false);
const wsChipRef = ref<HTMLButtonElement | null>(null);
const wsPickUp = ref(false);
const wsPickMaxHeight = ref<string | null>(null);

const activeWorkspaceLabel = computed(() => {
  const w = workspaces.value.find((ws) => ws.id === activeWorkspaceId.value);
  return w?.name ?? workspaceName.value ?? '';
});

const { sidebarTabs } = useSidebarTabs();
const showWorkspaceHome = computed(
  () => !props.mobile && !starting.value && draftEntry.value === 'workspace' && sidebarTabs.value,
);

const hasWorkspaces = computed(() => workspaces.value.length > 0);

const workspaceQuery = ref('');
const filteredWorkspaces = computed(() =>
  filterWorkspaces(workspaces.value, workspaceQuery.value, hostsStore().searchTerms),
);

watch(wsPickOpen, (open) => {
  if (!open) workspaceQuery.value = '';
});

function closeWsPick(restoreFocus = false): void {
  wsPickOpen.value = false;
  if (restoreFocus) wsChipRef.value?.focus();
}

function toggleWsPick(event: MouseEvent): void {
  if (props.mobile) {
    if (wsPickOpen.value) closeWsPick();
    else wsPickOpen.value = true;
    return;
  }
  if (wsPickOpen.value) {
    closeWsPick();
    return;
  }
  const anchor = (event.currentTarget as HTMLElement | null)?.closest('.ws-anchor');
  const scroller = anchor?.closest('.panes');
  if (anchor instanceof HTMLElement && scroller instanceof HTMLElement) {
    const chip = anchor.getBoundingClientRect();
    const port = scroller.getBoundingClientRect();
    const below = port.bottom - chip.bottom - 4;
    const above = chip.top - port.top - 4;
    wsPickUp.value = above > below;
    const available = Math.max(0, Math.floor(wsPickUp.value ? above : below));
    wsPickMaxHeight.value = `min(calc(var(--space-8) * 10), ${available}px)`;
  } else {
    wsPickUp.value = false;
    wsPickMaxHeight.value = null;
  }
  wsPickOpen.value = true;
}

function pickWorkspace(id: string): void {
  if (hostsStore().blocked(workspaces.value.find((workspace) => workspace.id === id)?.hostId)) return;
  wsPickOpen.value = false;
  if (id !== activeWorkspaceId.value) emit('selectWorkspace', id);
}

safeRemove(STORAGE_KEYS.contentAlign);

const chatPaneRef = ref<InstanceType<typeof ChatPane> | null>(null);
const emptyComposerRef = ref<ComposerHandle | null>(null);
const mascotRef = ref<InstanceType<typeof KimiMascotPeek> | null>(null);
watch(draftEntryNonce, () => {
  void nextTick(() => mascotRef.value?.playEntrance());
});
const dockedComposerRef = ref<ComposerHandle | null>(null);
function loadComposerForEdit(
  value: string,
  attachments?: TurnAttachment[],
  restoreEntries?: AttachmentEntry[],
  snapshot?: ComposerDocumentSnapshot,
): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer) return false;
  const ok = composer.loadForEdit(value, snapshot);
  if (ok === false) return false;
  if (snapshot !== undefined) return true;
  if (restoreEntries !== undefined && composer.restoreDraftEntries) {
    composer.restoreDraftEntries(restoreEntries);
    return true;
  }
  composer.loadAttachmentsForEdit(attachments ?? []);
  return true;
}

function insertComposerQuote(quote: string, comment?: string, source?: string): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.insertQuote) return false;
  const ok = composer.insertQuote(quote, comment, source);
  return ok !== false;
}

function insertComposerPathMention(path: string, kind: 'file' | 'folder'): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.insertPathMention) return false;
  const ok = composer.insertPathMention(path, kind);
  return ok !== false;
}

function insertScreenshotAnnotation(file: File, comment: string): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.insertScreenshotAnnotation) return false;
  const ok = composer.insertScreenshotAnnotation(file, comment);
  return ok !== false;
}

function addComposerFiles(files: File[]): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.addFiles) return false;
  const ok = composer.addFiles(files);
  return ok !== false;
}

function hasInsertableComposer(): boolean {
  const docked = dockedComposerRef.value;
  if (docked?.hasInsertableComposer !== undefined) return docked.hasInsertableComposer();
  return emptyComposerRef.value?.insertQuote !== undefined;
}

function isComposerEmpty(): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  return composer ? (composer.isEmpty?.() ?? true) : true;
}

function clearComposerAfterDispatch(expectedSnapshot?: ComposerDocumentSnapshot): void {
  (dockedComposerRef.value ?? emptyComposerRef.value)?.clearAfterDispatch(expectedSnapshot);
}

const backgroundTasks = computed(() => tasks.value.filter((t) => t.runInBackground === true));
const askCallIds = computed(() => new Set(isProjectSession.value
  ? [
      ...questions.value.flatMap((q) => (q.toolCallId === undefined ? [] : [q.toolCallId])),
      ...turns.value.flatMap((turn) => (turn.tools ?? []).filter((tool) => tool.name === 'AskUserQuestion').map((tool) => tool.id)),
    ]
  : []));
const bashTasks = computed(() =>
  sortBashTasks(
    backgroundTasks.value.filter(
      (t) => t.kind === 'bash' || (t.kind === 'tool' && !t.id.startsWith('question-') && !askCallIds.value.has(t.parentToolCallId ?? t.id)),
    ),
  ),
);
const subagentTasks = computed(() => backgroundTasks.value.filter((t) => t.kind === 'subagent'));
const bashRunning = computed(() => bashTasks.value.filter((t) => t.state === 'run').length);
const subagentRunning = computed(() => subagentTasks.value.filter((t) => t.state === 'run').length);

function resolveAgentTaskId(toolCallId: string): string | undefined {
  const allTasks = tasks.value;
  const task =
    allTasks.find((tk) => tk.id === toolCallId) ?? allTasks.find((tk) => tk.parentToolCallId === toolCallId);
  if (task?.agentId) return task.agentId;
  const unmapped = allTasks.filter(
    (tk) => tk.kind === 'subagent' && !tk.parentToolCallId && tk.agentId,
  );
  if (unmapped.length === 1) return unmapped[0]!.agentId;
  return undefined;
}
provide(ResolveAgentTaskIdKey, resolveAgentTaskId);
const modelDisplay = inject(ModelDisplayKey, undefined);
const subagentEffort = inject(SubagentEffortKey, undefined);
function resolveAgentModel(
  toolCallId: string,
  agentId?: string,
): { display?: string; effort?: string } | undefined {
  const target = agentId ?? resolveAgentTaskId(toolCallId);
  if (target === undefined) return undefined;
  const task = tasks.value.find((tk) => tk.agentId === target || tk.id === target);
  const display = modelDisplay?.(task?.model);
  const effort = subagentEffort?.(task?.thinkingEffort);
  if (display === undefined && effort === undefined) return undefined;
  return { display, effort };
}
provide(ResolveAgentModelKey, resolveAgentModel);
function resolveAgentTaskState(
  toolCallId: string,
  agentId: string | undefined,
): TaskItem['state'] | undefined {
  const byCall = tasks.value.find((tk) => tk.parentToolCallId === toolCallId);
  if (byCall !== undefined) return byCall.state;
  if (agentId === undefined) return undefined;
  return tasks.value.find(
    (tk) => (tk.agentId === agentId || tk.id === agentId) && tk.parentToolCallId === undefined,
  )?.state;
}
provide(ResolveAgentTaskStateKey, resolveAgentTaskState);
function resolveDetachableTask(toolCallId: string): boolean {
  return tasks.value.some(
    (tk) => tk.parentToolCallId === toolCallId && tk.state === 'run' && tk.runInBackground !== true,
  );
}
provide(ResolveDetachableTaskKey, resolveDetachableTask);
provide(FetchTurnFileChangesKey, turnFileChangesFetcher(
  () => props.sessionId,
  () => sessionObservationOptions(props.sessionId),
));
const todoDoneCount = computed(() => todos.value.filter((td) => td.status === 'done').length);
const hasDockWork = computed(() =>
  goal.value != null ||
  bashTasks.value.length > 0 ||
  subagentTasks.value.length > 0 ||
  todos.value.length > 0,
);
const dockPanel = ref<'bash' | 'subagent' | 'todos' | 'goal' | 'plan' | null>(null);

function toggleDockPanel(panel: 'bash' | 'subagent' | 'todos' | 'goal' | 'plan'): void {
  if (pendingQuestion.value) return;
  dockPanel.value = dockPanel.value === panel ? null : panel;
}

function closeDockPanel(): void {
  dockPanel.value = null;
}

function focusGoal(): void {
  if (goal.value && !pendingQuestion.value) dockPanel.value = 'goal';
}

watch(
  () => [goal.value, bashTasks.value.length, subagentTasks.value.length, todos.value.length, props.planMode, sessionPlans.value] as const,
  () => {
    const panel = dockPanel.value;
    if (panel === null) return;
    const backed =
      (panel === 'goal' && goal.value != null) ||
      (panel === 'bash' && bashTasks.value.length > 0) ||
      (panel === 'subagent' && subagentTasks.value.length > 0) ||
      (panel === 'todos' && todos.value.length > 0) ||
      (panel === 'plan' &&
        (props.planMode === true || Object.keys(sessionPlans.value).length > 0));
    if (!backed) closeDockPanel();
  },
);

function tocTitle(turn: ChatTurn): string {
  return turnTocTitle(turn, t);
}

const conversationTocItems = computed<ConversationTocItem[]>(() =>
  turns.value
    .filter((turn) => turn.role === 'user')
    .map((turn, index) => ({
      id: turn.id,
      role: turn.role,
      no: index + 1,
      title: tocTitle(turn),
    })),
);

const sessionInfoAnimated = useSessionInfoMotion({
  shown: sessionInfoVisible,
  mode: sessionInfoMode,
  activeSessionId,
  eligible: sessionInfoEligible,
  rightPanelOpen,
  layoutMoving: computed(() => props.layoutMoving === true),
});

function startSessionInfoEnter(element: Element): void {
  void (element as HTMLElement).offsetWidth;
  element.classList.remove('session-info-slide-enter-from');
}

const pendingQuestion = computed<UIQuestion | undefined>(() =>
  isProjectSession.value
    ? questions.value.find((question) => isProjectChatRequest(question.agentId))
    : questions.value[0],
);

const projectQuestion = computed(() => (isProjectSession.value ? pendingQuestion.value : undefined));
const projectQuestionCard = ref<InstanceType<typeof ProjectQuestionCard> | null>(null);
const projectQuestionShown = ref(true);
const projectQuestionBelow = ref(true);
const projectQuestionsOpen = computed(() => {
  const q = projectQuestion.value;
  return q === undefined ? 0 : Math.max(1, openQuestions(q, questionDraft(q.questionId).answers).length);
});
watch(() => projectQuestion.value?.questionId, () => { projectQuestionShown.value = true; });

function sendOrReply(payload: ComposerSubmitPayload, send: (payload: ComposerSubmitPayload) => void): void {
  const question = projectQuestion.value;
  if (question === undefined) {
    send(payload);
    return;
  }
  const asking = turnActive.value;
  void replyToQuestion(question, payload, respondQuestion).then((replied) => {
    if (replied === 'answered') clearComposerAfterDispatch(payload.snapshot);
    else if (replied === 'skipped') send(asking ? { ...payload, forceQueue: true } : payload);
  });
}

const questionBusyKind = computed<'answer' | 'dismiss' | undefined>(() => {
  const q = pendingQuestion.value;
  if (!q) return undefined;
  return props.pendingQuestionActions?.[q.questionId];
});

const pendingApproval = computed(() => {
  if (!isProjectSession.value) return approvals.value[0];
  const own = new Set(
    (approvalsStore().approvalsBySession[props.sessionId ?? ''] ?? [])
      .filter((request) => isProjectChatRequest(request.agentId))
      .map((request) => request.approvalId),
  );
  return approvals.value.find((approval) => own.has(approval.approvalId));
});

const approvalBusy = computed<boolean>(() => {
  const a = pendingApproval.value;
  if (!a) return false;
  return !!props.pendingApprovalActions?.[a.approvalId];
});

const sendingChoice = ref(false);
const openChoiceId = computed(() => {
  if (!isProjectSession.value || (props.queued?.length ?? 0) > 0) return undefined;
  return openWrapUpQuestion(turns.value)?.toolId;
});
const choicesDisabled = computed(() =>
  sendingChoice.value || sessionLoading.value || props.working === true || turnActive.value
  || pendingQuestion.value !== undefined || pendingApproval.value !== undefined);
const sendBlocked = computed(() => choicesDisabled.value || (props.queued?.length ?? 0) > 0);

function sendAsUser(text: string): void {
  if (sendBlocked.value || trustSubmitBlockedReason.value !== undefined || !gateSubmit()) return;
  sendingChoice.value = true;
  void Promise.resolve(composerEvents.submit({ text, attachments: [], preserveDraft: true })).finally(() => {
    sendingChoice.value = false;
  });
}

provide(WrapUpChoicesKey, {
  openId: openChoiceId,
  disabled: choicesDisabled,
  choose: (question, option, items) => {
    if (question.toolId !== openChoiceId.value || !canChoose(question, option, items)) return;
    sendAsUser(choiceText(option, items));
  },
  keyFocus: wrapUpKeyFocus,
});

/** Where Command+Enter lands for the wrap-up card: only this chat's message box gives it up, and only while empty. */
function wrapUpKeyFocus(event: KeyboardEvent): WrapUpKeyFocus {
  if (anyOverlayOpen.value || composerPopupOpen() || projectThreadViewFor(event) !== null) return 'elsewhere';
  const composer = dockedComposerRef.value;
  if (composer?.ownsFocus?.(event.target) === true) return composer.isEmpty?.() === true ? 'empty-message-box' : 'message-box';
  if (isEditableTarget(event.target) || (event.target instanceof Element && event.target.closest('.terminal-host') !== null)) return 'elsewhere';
  return 'nothing';
}

const transcriptSearchOpen = ref(false);
const historySelection = ref(false);
const historyState = new Map<string, unknown>();

const transcriptSearchRef = ref<InstanceType<typeof TranscriptSearch> | null>(null);
const searchPinnedRowKey = ref<string | null>(null);
let searchPreFocus: Element | null = null;

function openTranscriptSearch(): void {
  if (turns.value.length === 0) return;
  if (transcriptSearchOpen.value) {
    transcriptSearchRef.value?.focusInput();
    return;
  }
  searchPreFocus = document.activeElement;
  searchPinnedRowKey.value =
    searchPreFocus instanceof Element
      ? searchPreFocus.closest<HTMLElement>('[data-row-key]')?.getAttribute('data-row-key') ?? null
      : null;
  transcriptSearchOpen.value = true;
  track('search_opened', {});
}

function closeTranscriptSearch(): void {
  const preFocus = searchPreFocus;
  searchPreFocus = null;
  transcriptSearchOpen.value = false;
  if (preFocus instanceof HTMLElement && preFocus.isConnected) {
    preFocus.focus({ preventScroll: true });
  }
  searchPinnedRowKey.value = null;
}

watch(
  () => props.sessionId,
  () => {
    searchPreFocus = null;
    searchPinnedRowKey.value = null;
  },
);

function revealSearchTurn(id: string): Promise<HTMLElement | null> {
  return chatPaneRef.value?.revealTurn(id) ?? Promise.resolve(null);
}

function releaseSearchTurn(): void {
  chatPaneRef.value?.releaseTurn();
}

function getTurnSearchIndex(turn: ChatTurn, index: number) {
  return chatPaneRef.value?.searchTurnIndex(turn, index) ?? null;
}

function getTurnSearchSignature(turn: ChatTurn, index: number): string | null {
  return chatPaneRef.value?.searchTurnSignature(turn, index) ?? null;
}

watch(
  () => turns.value.length === 0 && !sessionLoading.value,
  (empty) => {
    if (empty && transcriptSearchOpen.value) closeTranscriptSearch();
  },
);
const {
  panesRef,
  dockRef,
  bindChatPane,
  bindDock,
  following,
  showPill,
  panesScrolling,
  dockHeight,
  contentWrapStyle,
  chatDockStyle,
  activeTurnId,
  onPanesScroll,
  onPanesWheel,
  onPanesPointerDown,
  onPanesTouchStart,
  onPanesTouchMove,
  onTranscriptKeyDown,
  scrollToBottom,
  scrollToTurn,
  revealTranscriptRange,
  followAfterUserAction,
  handleLoadOlderMessages,
} = useTranscriptScrollBinding({
  sessionId: () => props.sessionId,
  mobile: () => props.mobile,
  turns,
  hasMoreMessages,
  loadingMore,
  conversationTocItems,
  loadOlderMessages: (sessionId) => loadOlderMessages(sessionId),
  keyScrollBlocked: (event) => isImeKeyEvent(event) || anyOverlayOpen.value || composerPopupOpen(),
});
useTranscriptStabilityProbe(panesRef);
type ComposerHandle = {
  loadForEdit: (value: string, snapshot?: ComposerDocumentSnapshot) => boolean | void;
  fillDraft?: (value: string, mode?: 'replace' | 'append') => boolean | void;
  rememberInHistory?: (text: string, snapshot?: ComposerDocumentSnapshot) => void;
  insertQuote?: (quote: string, comment?: string, source?: string) => boolean | void;
  insertPathMention?: (path: string, kind: 'file' | 'folder') => boolean | void;
  insertScreenshotAnnotation?: (file: File, comment: string) => boolean | void;
  addFiles?: (files: File[]) => boolean | void;
  hasInsertableComposer?: () => boolean;
  loadAttachmentsForEdit: (atts: TurnAttachment[]) => void;
  restoreDraftEntries?: (entries: AttachmentEntry[]) => void;
  focus: () => void;
  openModelMenu?: (targetSid?: string) => void;
  clearAfterDispatch: (expectedSnapshot?: ComposerDocumentSnapshot) => void;
  anyPopupOpen?: boolean;
  isEmpty?: () => boolean;
  ownsFocus?: (target: EventTarget | null) => boolean;
};
type RefArg = Element | (ComponentPublicInstance & Partial<ComposerHandle>) | null;

function bindChatDock(el: RefArg): void {
  const node = toHtmlEl(el);
  if (node === dockRef.value) return;
  if (
    el &&
    'loadForEdit' in el && typeof el.loadForEdit === 'function' &&
    'focus' in el && typeof el.focus === 'function'
  ) {
    dockedComposerRef.value = {
      loadForEdit: el.loadForEdit.bind(el),
      fillDraft:
        'fillDraft' in el && typeof el.fillDraft === 'function'
          ? el.fillDraft.bind(el)
          : undefined,
      rememberInHistory:
        'rememberInHistory' in el && typeof el.rememberInHistory === 'function'
          ? el.rememberInHistory.bind(el)
          : undefined,
      insertQuote:
        'insertQuote' in el && typeof el.insertQuote === 'function'
          ? el.insertQuote.bind(el)
          : undefined,
      insertPathMention:
        'insertPathMention' in el && typeof el.insertPathMention === 'function'
          ? el.insertPathMention.bind(el)
          : undefined,
      insertScreenshotAnnotation:
        'insertScreenshotAnnotation' in el && typeof el.insertScreenshotAnnotation === 'function'
          ? el.insertScreenshotAnnotation.bind(el)
          : undefined,
      addFiles:
        'addFiles' in el && typeof el.addFiles === 'function'
          ? el.addFiles.bind(el)
          : undefined,
      hasInsertableComposer:
        'hasInsertableComposer' in el && typeof el.hasInsertableComposer === 'function'
          ? el.hasInsertableComposer.bind(el)
          : undefined,
      loadAttachmentsForEdit:
        'loadAttachmentsForEdit' in el && typeof el.loadAttachmentsForEdit === 'function'
          ? el.loadAttachmentsForEdit.bind(el)
          : () => {},
      restoreDraftEntries:
        'restoreDraftEntries' in el && typeof el.restoreDraftEntries === 'function'
          ? el.restoreDraftEntries.bind(el)
          : undefined,
      focus: el.focus.bind(el),
      openModelMenu:
        'openModelMenu' in el && typeof el.openModelMenu === 'function'
          ? el.openModelMenu.bind(el)
          : undefined,
      clearAfterDispatch:
        'clearAfterDispatch' in el && typeof el.clearAfterDispatch === 'function'
          ? el.clearAfterDispatch.bind(el)
          : () => {},
      get anyPopupOpen(): boolean {
        return 'anyPopupOpen' in el && el.anyPopupOpen === true;
      },
      isEmpty:
        'isEmpty' in el && typeof el.isEmpty === 'function' ? el.isEmpty.bind(el) : undefined,
      ownsFocus:
        'ownsFocus' in el && typeof el.ownsFocus === 'function' ? el.ownsFocus.bind(el) : undefined,
    };
  } else {
    dockedComposerRef.value = null;
  }
  bindDock(node);
}

function handleEditMessage(payload: {
  text: string;
  attachments?: TurnAttachment[];
  snapshot?: ComposerDocumentSnapshot;
  turnId: string;
}): Promise<void> {
  followAfterUserAction();
  return editMessage({ ...payload, text: reviveQuoteBlockLinks(payload.text) });
}

async function handleEditQueued(promptId: string): Promise<void> {
  const item = props.queued?.find((entry) => entry.id === promptId);
  const originSid = currentSessionId.value ?? undefined;
  const wasEmpty = isComposerEmpty();
  if (item === undefined || item.editable === false || !(await unqueue(item.id))) return;
  const text = item.editText ?? item.text;
  const snapshot = parseComposerSnapshot(item.snapshot) ?? undefined;
  if ((currentSessionId.value ?? undefined) === originSid) {
    if (wasEmpty && !isComposerEmpty()) {
      const entries = seedEntriesForTurnAttachments(item.attachments ?? []);
      const remembered = snapshot ?? createComposerSnapshot(textToDoc(text, { reviveMentions: true }), entries, entries.map((entry) => entry.attId));
      (dockedComposerRef.value ?? emptyComposerRef.value)?.rememberInHistory?.(text, remembered);
      return;
    }
    loadComposerForEdit(text, item.attachments, undefined, snapshot);
    return;
  }
  restoreSendDraftAtOrigin(originSid, {
    text,
    snapshot,
    restoreEntries: snapshot === undefined ? seedEntriesForTurnAttachments(item.attachments ?? []) : undefined,
  }, {
    activeSessionId: () => currentSessionId.value ?? undefined,
    composer: () => null,
  });
}

function handleReorderQueue(payload: { from: number; to: number }): void {
  const ids = (props.queued ?? []).flatMap((item) => (item.sending === true ? [] : [item.id]));
  const moved = ids[payload.from];
  if (moved === undefined || payload.from === payload.to) return;
  const rest = ids.filter((id) => id !== moved);
  void reorderQueue(moved, rest[payload.to]);
}

function handleCancelScheduledCompact(): void {
  void cancelScheduledCompaction();
}

function handleQuestionAnswer(qid: string, resp: QuestionResponse): void {
  followAfterUserAction();
  void respondQuestion(qid, resp);
}

function handleApproval(
  id: string | undefined,
  response: { decision: 'approved' | 'rejected' | 'cancelled'; scope?: 'session'; feedback?: string } | undefined,
): void {
  if (!id || !response) return;
  void respondApproval(id, response);
}

const interruptedTurnId = computed<string | null>(() => {
  if (turnEnd.value?.outcome !== 'interrupted' || props.working || turnActive.value) return null;
  const last = turns.value[turns.value.length - 1];
  return last?.role === 'assistant' && turnHasOutput(last) ? last.id : null;
});

const turnFailed = computed<boolean>(
  () =>
    turnEnd.value?.outcome === 'failed' &&
    !props.working &&
    !turnActive.value &&
    turns.value.length > 0,
);

const emptyTurnBlocked = computed<boolean>(
  () =>
    turnEnd.value?.outcome === 'failed' &&
    turnEnd.value.end_reason === 'blocked' &&
    !props.working &&
    !turnActive.value,
);

async function handleResumeTurn(): Promise<void> {
  if (!gateSubmit()) return;
  followAfterUserAction();
  await continueActiveSession();
}

function handleForkTurn(payload: { turnIndex: number }): void {
  if (!props.sessionId || isProjectSession.value) return;
  void forkSession(props.sessionId, payload.turnIndex);
}

const forkPending = computed(
  () =>
    props.sessionId !== undefined &&
    sessionRuntimeStore().forkInFlightBySession[props.sessionId] === true,
);

const { armed: escInterruptArmed, press: pressEscInterrupt, reset: resetEscInterrupt } = useEscInterrupt({
  sessionId: () => props.sessionId,
  working: () => interruptible.value,
  interrupt: handleInterrupt,
});

function handleInterrupt(): void {
  resetEscInterrupt();
  void abortCurrentPrompt();
}

function composerPopupOpen(): boolean {
  return (dockedComposerRef.value?.anyPopupOpen ?? emptyComposerRef.value?.anyPopupOpen) === true;
}

let lastPointerTarget: EventTarget | null = null;
function onDocumentPointerDown(event: PointerEvent): void {
  lastPointerTarget = event.target;
}

function onTranscriptSelectionChange(): void {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) historySelection.value = false;
}

async function selectAllRegion(target: EventTarget | null): Promise<void> {
  const attended = target instanceof Element && target !== document.body ? target : lastPointerTarget;
  const panel = closestRegion(attended, '.global-preview');
  if (panel) {
    selectContentsOf(panel.querySelector('[data-panel-content]') ?? panel);
    return;
  }
  historySelection.value = true;
  await nextTick();
  const chat = panesRef.value?.querySelector('.chat');
  if (chat) selectContentsOf(chat);
}

function projectThreadViewFor(event: KeyboardEvent): Element | null {
  if (!isProjectSession.value) return null;
  const inside = event.target instanceof Element ? event.target.closest('[data-thread-view]') : null;
  return inside ?? (props.covered === true ? document.querySelector('.project-left [data-thread-view], .project-left') : null);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.target instanceof Element && event.target.closest('.terminal-host') !== null) {
    return;
  }
  const threadView = projectThreadViewFor(event);
  if (threadView !== null) {
    if (isSelectAllKeyEvent(event) && !anyOverlayOpen.value && !isEditableTarget(event.target)) {
      event.preventDefault();
      selectContentsOf(threadView);
    }
    return;
  }
  onTranscriptKeyDown(event);
  if (
    event.key === 'Escape' &&
    !anyOverlayOpen.value &&
    !composerPopupOpen() &&
    !event.defaultPrevented &&
    !event.repeat &&
    !isImeKeyEvent(event)
  ) {
    if (interruptible.value) {
      event.preventDefault();
      pressEscInterrupt();
    }
    return;
  }
  if (isFindKeyEvent(event) && !anyOverlayOpen.value && turns.value.length > 0) {
    event.preventDefault();
    openTranscriptSearch();
    return;
  }
  if (isSelectAllKeyEvent(event) && !anyOverlayOpen.value && !isEditableTarget(event.target)) {
    event.preventDefault();
    selectAllRegion(event.target);
  }
}

onMounted(() => {
  document.addEventListener('selectionchange', onTranscriptSelectionChange);
  nextTick(() => {
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', onKeyDown);
      document.addEventListener('pointerdown', onDocumentPointerDown, true);
    }
  });
});

onUnmounted(() => {
  document.removeEventListener('selectionchange', onTranscriptSelectionChange);
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
  }
});

function focusComposer(): void {
  (dockedComposerRef.value ?? emptyComposerRef.value)?.focus();
}

function fillComposerDraft(value: string, mode: 'replace' | 'append' = 'replace'): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.fillDraft) return false;
  composer.fillDraft(value, mode);
  return true;
}

useComposerAutoFocus({
  sessionId: () => props.sessionId,
  mobile: () => props.mobile === true || props.covered === true,
  starting: () => starting.value,
  dockedComposer: dockedComposerRef,
  emptyComposer: emptyComposerRef,
});

function notifyUndone(): void {
  toast({ layout: 'bar', mode: 'replace', variant: 'success', title: t('conversation.undone'), duration: 3000 });
}

const showEmptyToggles = computed(
  () => !props.mobile && turns.value.length === 0 && !sessionLoading.value,
);

function revealMessage(messageId: string): void {
  void nextTick(() => (chatPaneRef.value as { revealMessage?: (id: string) => void } | null)?.revealMessage?.(messageId));
}

defineExpose({ revealMessage, sendAsUser, sendBlocked, sessionLoading, loadComposerForEdit, fillComposerDraft, insertComposerQuote, insertComposerPathMention, insertScreenshotAnnotation, addComposerFiles, hasInsertableComposer, isComposerEmpty, clearComposerAfterDispatch, focusComposer, openModelMenu: (targetSid?: string) => (dockedComposerRef.value ?? emptyComposerRef.value)?.openModelMenu?.(targetSid), notifyUndone, selectAllRegion, focusGoal, closeDockPanel, composerPopupOpen });
</script>

<template>
  <section class="con" :class="{ mobile, 'is-project': isProjectSession }">
    <ProjectChatHeader v-if="!mobile && isProjectSession" />
    <ChatHeader
      v-else-if="!mobile && !(turns.length === 0 && !sessionLoading)"
      :session-info-enabled="sessionInfoVisible"
      :debug-context-enabled="debugModeEnabled && Boolean(sessionId)"
      :debug-context-active="showDebugContext"
      :fork-enabled="!isProjectSession"
      @copy-all="(onCopied) => chatPaneRef?.copyConversation(onCopied)"
      @copy-final-summary="(onCopied) => chatPaneRef?.copyFinalSummary(onCopied)"
      @toggle-pin="(id) => emit('togglePin', id)"
      @toggle-session-info="toggleSessionInfo"
      @toggle-debug-context="toggleDebugContext"
    />
    <div
      v-else-if="!mobile"
      class="empty-drag"
      :class="{ 'macos-desktop': isMacosDesktop }"
    />
    <ViewToggles v-if="showEmptyToggles" class="empty-toggles" />

    <ConversationToc
      :items="conversationTocItems"
      :session-id="sessionId"
      :active-turn-id="activeTurnId"
      :mobile="mobile"
      :session-loading="sessionLoading"
      :window-history="!mobile && turns.length > 40"
      @select="scrollToTurn"
    />

    <div class="chat-layout">
      <div class="chat-main">
      <div
        :ref="bindChatPane"
        class="panes chat-scroll"
        :class="{
          'is-transcript': !isEmptyDraft,
          'is-following': following,
          scrolling: panesScrolling,
        }"
        @scroll.passive="onPanesScroll"
        @wheel.passive="onPanesWheel"
        @pointerdown.passive="onPanesPointerDown"
        @touchstart.passive="onPanesTouchStart"
        @touchmove.passive="onPanesTouchMove"
      >
        <div class="content-wrap" :class="[mobile ? 'align-mobile' : 'align-center']" :style="contentWrapStyle">
          <div v-if="firstSend && turns.length === 0" class="pending-first" role="status">
            <div class="pending-first-text">{{ firstSend.original?.text || t('composer.firstAttachments') }}</div>
            <span class="empty-hint-title is-starting">
              <Spinner size="sm" />
              {{ t('conversation.starting') }}
            </span>
          </div>
          <template v-else-if="isEmptyDraft">
            <div class="empty-spacer" />
            <WorkspaceHome
              v-if="showWorkspaceHome"
              :workspace-name="activeWorkspaceLabel"
              :workspace-root="panelRoots.root"
              :workspace-dirs="panelRoots.roots"
              :workspace-host-id="activeHostId"
            />
            <div v-else class="empty-hint">
              <KimiCodeWordmark v-if="!starting" class="empty-logo" />
              <span v-else class="empty-hint-title is-starting">
                <Spinner size="sm" />
                <span>{{ t('conversation.starting') }}</span>
              </span>
            </div>
            <div v-if="!starting" class="ws-pill-row">
              <div v-if="hasWorkspaces" class="ws-anchor">
                <Tooltip :text="t('conversation.switchWorkspace')">
                  <button
                    ref="wsChipRef"
                    type="button"
                    class="chip-trigger ws-chip"
                    :class="{ open: wsPickOpen }"
                    aria-haspopup="dialog"
                    :aria-expanded="wsPickOpen"
                    @click.stop="toggleWsPick"
                  >
                    <WorkspaceIcon :host-id="activeHostId" status="all" />
                    <span class="ws-chip-name">{{ activeWorkspaceLabel }}</span>
                    <Icon class="chip-trigger-chev" name="chevron-down" size="sm" />
                  </button>
                </Tooltip>
                <WorkspacePickMenu
                  v-if="wsPickOpen && !mobile"
                  class="ws-panel"
                  :class="{ up: wsPickUp }"
                  :style="wsPickMaxHeight ? { maxHeight: wsPickMaxHeight } : undefined"
                  :workspaces="workspaces"
                  :selected-id="activeWorkspaceId"
                  :label="t('conversation.switchWorkspace')"
                  :add-label="t('conversation.addWorkspace')"
                  @pick="pickWorkspace"
                  @add="closeWsPick(); emit('addWorkspace')"
                  @close="closeWsPick"
                />
              </div>
              <button v-else type="button" class="chip-trigger ws-chip ws-ghost" @click="emit('addWorkspace')">
                <Icon name="folder-plus" />
                <span>{{ t('conversation.addWorkspace') }}</span>
              </button>
              <template v-if="hasWorkspaces">
                <CreateEnvironmentPicker :workspace-id="activeWorkspaceId" />
                <CreateSourceBranchPicker :workspace-id="activeWorkspaceId" />
              </template>
              <HostNotice class="empty-host-notice" :host-id="activeHostId" />
              <KimiMascotPeek ref="mascotRef" class="ws-mascot" />
            </div>
            <TurnFailedCard v-if="emptyTurnBlocked && !starting" class="empty-turn-failed" :error="turnError" />
            <Composer
              ref="emptyComposerRef"
              :interrupt-armed="escInterruptArmed"
              class="empty-composer"
              hide-context
              :session-submit-blocked-reason="trustSubmitBlockedReason"
              :session-submit-blocked-tooltip="trustSubmitBlockedTooltip"
              :before-submit="gateSubmit"
              :defer-submit-reset="true"
              :extra-builtin-commands="feedbackCommands"
              v-bind="screenshotProps"
              v-on="composerEvents"
              @interrupt="handleInterrupt"
              @focus-goal="focusGoal"
            />
            <!-- Backdrop must live outside the composer card (container-type
                 captures position:fixed). -->
            <div v-if="wsPickOpen && !mobile" class="ws-backdrop" @click="closeWsPick()" />
            <!-- The lower spacer hosts the recent sessions: the hero keeps its
                 fixed vertical middle whether or not the list exists. -->
            <div class="empty-spacer empty-tail">
              <WorkspaceRecentSessions
                v-if="showWorkspaceHome && recentSessions.length > 0"
                :sessions="recentSessions"
              />
            </div>
          </template>
          <template v-else>
            <ErrorBoundary>
            <ChatPane
              ref="chatPaneRef"
              :key="sessionId ?? 'no-session'"
              :session-id="sessionId"
              :fork-enabled="sessionId !== undefined && !isProjectSession"
              :fork-pending="forkPending"
              :turns="turns"
              :window-history="true"
              :history-state="historyState"
              :render-all-history="historySelection"
              :search-open="transcriptSearchOpen"
              :pinned-row-key="searchPinnedRowKey"
              :cwd="status.cwd"
              :worktree="sessionWorktree"
              :approvals="approvals"
              :questions="questions"
              :turn-active="turnActive"
              :reveal-turn-id="revealTurnId"
              :working="working"
              :session-loading="sessionLoading"
              :compaction="compaction"
              :has-more-messages="hasMoreMessages"
              :loading-more="loadingMore"
              :loading-more-error="loadingMoreError"
              :is-following="following"
              :queued="queued"
              :pending-compaction="pendingCompaction"
              :interrupted-turn-id="interruptedTurnId"
              :turn-failed="turnFailed"
              :turn-error="turnError"
              :turn-retry="turnRetry"
              :model-context="modelContext"
              @resume-turn="handleResumeTurn"
              @fork-turn="handleForkTurn"
              @open-media="emit('openMedia', $event)"
              @edit-message="handleEditMessage"
              @quote-action="emit('quoteAction', $event)"
              @load-older-messages="handleLoadOlderMessages"
              @edit-queued="handleEditQueued"
              @reorder-queue="handleReorderQueue"
              @steer-queued="steerQueuedPrompt"
            >
              <template v-if="modelSwitches.size > 0" #after-turn="{ turn }">
                <ModelSwitchLine v-for="item in modelSwitches.get(turn.id)" :key="`${item.at}:${item.to}`" class="model-switch-line" :item="item" />
              </template>
              <template v-if="projectQuestion" #after-turns>
                <ProjectQuestionCard
                  ref="projectQuestionCard"
                  :key="projectQuestion.questionId"
                  :question="projectQuestion"
                  :busy-kind="questionBusyKind"
                  :bottom-inset="dockHeight"
                  @answer="handleQuestionAnswer"
                  @dismiss="dismissQuestion"
                  @reply-in-chat="focusComposer"
                  @visible="(shown, below) => { projectQuestionShown = shown; projectQuestionBelow = below; }"
                />
              </template>
              <template v-if="supportsReplyFeedback" #assistant-reply-actions="{ turn }">
                <TurnFeedbackActions :target="feedbackTurnTarget(sessionId, turn)" />
              </template>
              <template v-if="supportsReplyFeedback" #assistant-reply-status="{ turn }">
                <TurnFeedbackStatus :target="feedbackTurnTarget(sessionId, turn)" />
              </template>
            </ChatPane>
            </ErrorBoundary>
          </template>
        </div>
      </div>
      <ChatDock
        v-if="!isEmptyDraft"
        :ref="bindChatDock"
        :interrupt-armed="escInterruptArmed"
        :style="chatDockStyle"
        :session-plans="sessionPlans"
        :dock-panel="dockPanel"
        :bash-tasks="bashTasks"
        :subagent-tasks="subagentTasks"
        :bash-running="bashRunning"
        :subagent-running="subagentRunning"
        :todo-done-count="todoDoneCount"
        :has-dock-work="hasDockWork"
        :todos="todos"
        :pending-question="isProjectSession ? undefined : pendingQuestion"
        :answer-placeholder="projectQuestion && !projectQuestion.questions.some((item) => item.folderTrust) ? t('projects.thread.ownAnswer') : undefined"
        :send-through="projectQuestion ? sendOrReply : undefined"
        :question-busy-kind="questionBusyKind"
        :pending-approval="pendingApproval"
        :approval-busy="approvalBusy"
        :mobile="mobile"
        :session-submit-blocked-reason="trustSubmitBlockedReason"
        :session-submit-blocked-tooltip="trustSubmitBlockedTooltip"
        :before-submit="gateSubmit"
        :defer-submit-reset="true"
        :extra-builtin-commands="feedbackCommands"
        v-bind="screenshotProps"
        @toggle-dock-panel="toggleDockPanel($event)"
        @close-dock-panel="closeDockPanel()"
        @answer="handleQuestionAnswer"
        @approval="handleApproval"
        @dispatch="followAfterUserAction"
        @interrupt="handleInterrupt"
        @focus-goal="focusGoal"
      >
        <template #notice>
          <HostNotice class="dock-host-notice" :host-id="activeHostId" />
          <ProjectQuestionHint v-if="projectQuestion && !projectQuestionShown" :count="projectQuestionsOpen" :below="projectQuestionBelow" @show="projectQuestionCard?.reveal()" />
          <ProjectDock v-if="isProjectSession" />
        </template>
      </ChatDock>
      <JumpToBottomPill
        :show="showPill && turns.length > 0"
        :style="{ bottom: `${dockHeight + 12}px` }"
        :label="t('conversation.newMessages')"
        :aria-label="t('conversation.jumpToLatestAria')"
        @click="scrollToBottom(true)"
      />
      </div>
      <Transition name="session-info-slide" :css="sessionInfoAnimated" @enter="startSessionInfoEnter">
      <SessionInfoPanel
        v-if="sessionInfoVisible"
        :key="sessionInfoMode"
        :session-id="sessionInfoSessionId"
        :mode="sessionInfoMode"
        :ctx-used="status.ctxUsed"
        :ctx-max="status.ctxMax"
        :loop-control="config?.loopControl"
        :model-id="status.modelId"
        :running="activity !== 'idle'"
        :has-messages="turns.length > 0 || Boolean(working)"
        :compact-phase="compactPhase"
        :tabs="panelTabs ?? []"
        :available="availableTabs ?? []"
        @open-pr="(url) => emit('openPr', url)"
        @open-diff="(root) => emit('openDiff', root)"
        @activate="(id) => emit('activateTab', id)"
        @open="(type) => emit('openTab', type)"
        @show-tabs="emit('showTabs')"
        @compact="composerEvents.command({ cmd: '/compact', attachments: [], preserveDraft: true })"
        @cancel-compact="handleCancelScheduledCompact"
      />
      </Transition>
    </div>

    <WorkspaceTrustDialog
      :open="showTrustDialog"
      :busy="trustBusy"
      @trust="onTrustWorkspace"
      @reject="onRejectTrust"
    />

    <!-- Transcript find bar (Cmd/Ctrl+F) — floats over the transcript's
         top-right corner. -->
    <TranscriptSearch
      v-if="transcriptSearchOpen"
      ref="transcriptSearchRef"
      :pane="panesRef"
      :mobile="mobile"
      :session-id="sessionId"
      :turns="turns"
      :reveal="revealTranscriptRange"
      :reveal-turn="revealSearchTurn"
      :release-turn="releaseSearchTurn"
      :get-turn-search-index="getTurnSearchIndex"
      :get-turn-search-signature="getTurnSearchSignature"
      @close="closeTranscriptSearch"
    />

    <Teleport to="body">
      <BottomSheet
        class="m-ws-sheet"
        :model-value="Boolean(mobile) && wsPickOpen"
        :title="t('conversation.switchWorkspace')"
        @update:model-value="(open) => { if (!open) closeWsPick(); }"
      >
        <div class="m-ws-body">
          <label class="m-ws-search">
            <Icon name="search" size="sm" class="m-ws-search-icon" aria-hidden="true" />
            <input
              v-model="workspaceQuery"
              type="search"
              class="m-ws-search-input"
              :placeholder="t('workspace.projectSearchPlaceholder')"
              :aria-label="t('workspace.projectSearchPlaceholder')"
            />
          </label>
          <div class="m-ws-list" role="listbox" :aria-label="t('conversation.switchWorkspace')">
            <button
              v-for="w in filteredWorkspaces"
              :key="w.id"
              type="button"
              class="m-ws-row"
              role="option"
              :aria-selected="w.id === activeWorkspaceId"
              :disabled="hostsStore().blocked(w.hostId)"
              @click.stop="pickWorkspace(w.id)"
            >
              <Icon name="folder-closed" size="lg" class="m-ws-folder" />
              <span class="m-ws-main">
                <span class="m-ws-name">{{ w.name }}</span>
                <span class="m-ws-path">{{ hostsStore().workspacePathLabel(w, t) }}</span>
              </span>
              <Icon v-if="w.id === activeWorkspaceId" name="check" size="md" class="m-ws-check" />
            </button>
            <div v-if="filteredWorkspaces.length === 0" class="m-ws-empty">
              {{ t('workspace.projectSearchNoResults') }}
            </div>
          </div>
          <button type="button" class="m-ws-add" @click.stop="closeWsPick(); emit('addWorkspace')">
            <Icon name="folder-plus" size="md" class="m-ws-add-icon" />
            <span>{{ t('conversation.addWorkspace') }}</span>
          </button>
        </div>
      </BottomSheet>
    </Teleport>
  </section>
</template>

<style scoped src="../../features/lib/chip-trigger.css"></style>
<style scoped>
.con {
  --read-max: 760px;
  --transcript-gutter: 36px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  position: relative;
  container-type: inline-size;
}

.con.is-project {
  --transcript-gutter: 0px;
}

.model-switch-line { margin-top: 14px; }

.empty-drag {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: var(--panel-head-h, 48px);
}
.empty-drag.macos-desktop {
  -webkit-app-region: drag;
}

.empty-toggles {
  position: absolute;
  top: calc((var(--panel-head-h, 48px) - var(--icon-button-sm)) / 2);
  right: calc(var(--space-4) + var(--icon-button-sm) + var(--space-2));
  z-index: var(--z-sticky);
  -webkit-app-region: no-drag;
}
.app.right-panel-open .empty-toggles { right: var(--space-4); }

.panes {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-anchor: none;
  scrollbar-gutter: stable;
}
.panes.is-transcript {
  container-type: inline-size;
}
.con:not(.mobile) .panes.is-transcript {
  padding-inline: var(--transcript-gutter);
}

.panes::-webkit-scrollbar {
  width: var(--space-2);
}
.panes::-webkit-scrollbar-thumb {
  min-height: var(--space-6);
  border: var(--space-05) solid transparent;
  border-radius: var(--radius-full);
  background: transparent;
  background-clip: padding-box;
}
.panes:hover::-webkit-scrollbar-thumb,
.panes.scrolling::-webkit-scrollbar-thumb {
  background-color: var(--color-chat-scrollbar);
}
.panes::-webkit-scrollbar-thumb:hover,
.panes::-webkit-scrollbar-thumb:active {
  background-color: var(--color-chat-scrollbar-hover);
}

.chat-layout {
  display: flex;
  flex-direction: row;
  height: 100%;
  min-height: 0;
  position: relative;
}
.chat-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
@container (width < 320px) {
  .con:not(.mobile):not(:has(> .conversation-toc)) .chat-main {
    --transcript-gutter: 0px;
  }
}
@container (width < 840px) {
  .con.is-project > .conversation-toc {
    visibility: hidden;
  }
}
.chat-layout > .session-info-slide-enter-active.is-sidebar,
.chat-layout > .session-info-slide-leave-active.is-sidebar {
  overflow: hidden;
  transition: width var(--motion-layout);
}
.chat-layout > .session-info-slide-leave-active.is-sidebar {
  width: 0;
}
.chat-layout > .session-info-slide-enter-from.is-sidebar,
.chat-layout > .session-info-slide-leave-to.is-sidebar {
  width: 0;
}
.chat-scroll {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}

.content-wrap {
  width: 100%;
  max-width: var(--read-max);
  min-height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
.content-wrap.align-center { margin-left: auto; margin-right: auto; }
.content-wrap.align-left { margin-left: 0; margin-right: auto; }
.content-wrap.align-mobile { max-width: none; }
@media (max-width: 640px) {
  .con.mobile {
    min-width: 0;
    overflow: hidden;
  }
  .con.mobile .panes {
    scrollbar-gutter: auto;
    -webkit-overflow-scrolling: touch;
  }
  .content-wrap.align-mobile {
    width: 100%;
    min-width: 0;
  }
  .con.mobile .ws-pill-row {
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1-5);
    height: auto;
    padding: 0 var(--dock-inline-right, max(12px, var(--safe-right))) var(--space-1) var(--dock-inline-left, max(12px, var(--safe-left)));
  }
  .con.mobile .ws-pill-row :deep(.chip-trigger) {
    height: 32px;
    margin-bottom: 0;
    padding: 0 var(--space-3);
    font-size: var(--text-sm);
  }
  .con.mobile .ws-anchor,
  .con.mobile .ws-pill-row :deep(.wsb) {
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
  }
  .con.mobile .ws-mascot {
    display: none;
  }
  .con.mobile .empty-host-notice {
    flex: 1 1 100%;
    order: 1;
    margin: 0;
  }
}

.pending-first {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
  font-size: var(--text-sm);
  padding: var(--space-4) var(--space-3);
}
.pending-first-text {
  justify-self: end;
  max-width: 85%;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--color-surface);
  color: var(--color-text);
  user-select: text;
}
.pending-first .empty-hint-title { font-size: inherit; }
.empty-spacer { flex: 1; }
.empty-tail {
  min-height: 0;
  overflow-y: auto;
  padding-bottom: var(--space-4);
  box-sizing: border-box;
}

.empty-hint {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
  padding: 0 16px 16px;
  color: var(--color-text);
  font-family: var(--font-ui);
  user-select: none;
}
.empty-hint-title {
  font-size: calc(var(--text-base) + 16px);
  font-optical-sizing: auto;
  font-weight: 600;
}
.empty-hint-title.is-starting {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--color-text-muted);
  font-weight: 400;
}
.empty-logo {
  width: min(304px, 62vw);
}
.empty-composer { padding-top: 0; }
.empty-turn-failed {
  margin: 0 var(--dock-inline-right, 16px) var(--space-2) var(--dock-inline-left, 16px);
}
@media (max-width: 640px) {
  .empty-turn-failed {
    margin-inline: var(--dock-inline-left, max(12px, var(--safe-left))) var(--dock-inline-right, max(12px, var(--safe-right)));
  }
}
.empty-host-notice {
  flex: 0 1 auto;
  min-width: 0;
  margin: 0 var(--space-3) 4px var(--space-2);
}
.dock-host-notice {
  margin: 0 calc(var(--dock-inline-right, 16px) + var(--space-2)) var(--space-1) calc(var(--dock-inline-left, 16px) + var(--space-4));
}
.empty-composer :deep(.composer-card) { position: relative; z-index: var(--z-sticky); }
.empty-composer:not(.expanded) :deep(.ph) { min-height: 3lh; }
.ws-pill-row {
  box-sizing: border-box;
  display: flex;
  align-items: flex-end;
  gap: var(--space-1);
  height: 36px;
  padding: 0 var(--dock-inline-right, 16px) 0 calc(var(--dock-inline-left, 16px) + var(--space-4));
  font-family: var(--font-ui);
}
.ws-mascot {
  flex: none;
  width: 65px;
  height: 36px;
  margin-left: auto;
  margin-right: var(--space-8);
}
.ws-anchor {
  position: relative;
  display: flex;
  flex: 0 1 auto;
  min-width: 0;
}

.ws-chip > .kw-icon { flex: none; }
.ws-chip-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--weight-option-label);
}

.ws-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-sticky);
}

.ws-panel {
  position: absolute;
  box-sizing: border-box;
  left: 0;
  top: calc(100% + var(--space-1));
  z-index: var(--z-dropdown);
  width: max-content;
  max-width: min(calc(var(--space-8) * 12), calc(100vw - var(--space-8)));
  max-height: calc(var(--space-8) * 10);
  overflow: hidden;
  animation: ws-pop var(--duration-base) var(--ease-out);
}
.ws-panel.ui-menu { min-width: max(calc(var(--space-8) * 8), 100%); }
.ws-panel.up {
  top: auto;
  bottom: calc(100% + var(--space-1));
  animation-name: ws-pop-up;
}
@keyframes ws-pop {
  from { opacity: 0; transform: translateY(calc(-1 * var(--space-1))) scale(0.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes ws-pop-up {
  from { opacity: 0; transform: translateY(var(--space-1)) scale(0.99); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.con { background: var(--color-bg); }
</style>

<style>
.m-ws-sheet .m-ws-body {
  display: flex;
  flex-direction: column;
  padding: 0 var(--space-4) calc(var(--space-3) + var(--safe-bottom, 0px));
  font-family: var(--font-ui);
}
.m-ws-sheet .m-ws-search {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 38px;
  padding: 0 var(--space-3);
  margin-bottom: var(--space-2);
  border-radius: var(--radius-lg);
  background: var(--color-surface-sunken);
}
.m-ws-sheet .m-ws-search-icon {
  flex: none;
  color: var(--color-text-faint);
}
.m-ws-sheet .m-ws-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 15px;
}
.m-ws-sheet .m-ws-search-input::-webkit-search-cancel-button {
  display: none;
}
.m-ws-sheet .m-ws-search-input::placeholder {
  color: var(--color-text-faint);
}
.m-ws-sheet .m-ws-list {
  max-height: 46vh;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
}
.m-ws-sheet .m-ws-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-height: 60px;
  padding: var(--space-2) var(--space-2);
  border: none;
  border-radius: var(--radius-lg);
  background: transparent;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
  font-family: var(--font-ui);
}
.m-ws-sheet .m-ws-row:active {
  background: var(--color-hover);
}
.m-ws-sheet .m-ws-row:disabled {
  opacity: 0.5;
  cursor: default;
}
.m-ws-sheet .m-ws-folder {
  flex: none;
  color: var(--color-accent);
}
.m-ws-sheet .m-ws-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.m-ws-sheet .m-ws-name {
  font-size: 15px;
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.m-ws-sheet .m-ws-path {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.m-ws-sheet .m-ws-check {
  flex: none;
  color: var(--color-accent);
}
.m-ws-sheet .m-ws-empty {
  padding: var(--space-5) var(--space-3);
  text-align: center;
  font-size: var(--text-sm);
  color: var(--color-text-faint);
}
.m-ws-sheet .m-ws-add {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  height: 50px;
  margin-top: var(--space-2);
  padding: 0 var(--space-2);
  border: none;
  border-top: var(--p-hairline) solid var(--color-line);
  border-radius: 0;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: 15px;
  cursor: pointer;
  text-align: left;
}
.m-ws-sheet .m-ws-add:active {
  background: var(--color-hover);
}
.m-ws-sheet .m-ws-add-icon {
  color: var(--color-text-muted);
}
</style>
