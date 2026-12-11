<script setup lang="ts">
import { parseComposerSnapshot, type ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';
import { computed, inject, nextTick, onMounted, onUnmounted, provide, ref, watch, type ComponentPublicInstance } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ChatTurn, ConversationStatus, OpenMediaRequest, QueuedPromptView, TaskItem, TurnAttachment, UIQuestion } from '../../types';
import type { QuestionResponse } from '../../api/types';
import { useSidebarTabs } from '@moonshot-ai/app-core/composables';
import { ChatPane, JumpToBottomPill } from '@moonshot-ai/app-components';
import { HostNotice, resolveCompactPhase, WorkspaceIcon } from '@moonshot-ai/app-components/support';
import { hostsStore } from '@moonshot-ai/app-client/stores';
import { ErrorBoundary } from '@moonshot-ai/app-components';
import ChatHeader from './ChatHeader.vue';
import ViewToggles from './ViewToggles.vue';
import { Composer } from '@moonshot-ai/app-components';
import { WorkspaceTrustDialog } from '@moonshot-ai/app-components';
import ChatDock from './ChatDock.vue';
import PreviewChatOverlay from './PreviewChatOverlay.vue';
import SessionInfoPanel from './SessionInfoPanel.vue';
import { useSessionInfoLayout, useSessionInfoMotion } from '../../composables/useSessionInfoLayout';
import { toHtmlEl, useTranscriptScrollBinding } from '../../composables/useTranscriptScroll';
import { useTranscriptStabilityProbe } from '../../composables/useTranscriptStabilityProbe';
import WorkspaceHome from './WorkspaceHome.vue';
import SecuritiesHome from '../securities/SecuritiesHome.vue';
import { useSecurities } from '../securities/useSecurities';
import { securitiesRoles, type SecuritiesSkill } from '../securities/catalog';
import { WorkspaceRecentSessions } from '@moonshot-ai/app-components';
import { ConversationToc, type ConversationTocItem } from '@moonshot-ai/app-components';
import TranscriptSearch from './TranscriptSearch.vue';
import { KimiCodeWordmark, KimiMascotPeek } from '@moonshot-ai/app-components';
import { CreateEnvironmentPicker, CreateSourceBranchPicker } from '@moonshot-ai/app-components';
import { Dialog, Icon, Menu, MenuItem, MenuSearch, menuNavigationIndex, Spinner, Tooltip, UiDocumentKey, useImeComposition } from '@moonshot-ai/app-ui';
import { filterWorkspaces } from '@moonshot-ai/app-core/lib';
import { safeRemove, STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { osGlobalFailures, resolvedBindingKeys } from '../../composables/useShortcuts';
import { OpenShortcutSettingsKey } from '../../lib/shortcutSettings';
import { closestRegion, isEditableTarget, isSelectAllKeyEvent, selectContentsOf } from '@moonshot-ai/app-core/lib';
import { isFindKeyEvent } from '@moonshot-ai/app-core/lib';
import { reviveQuoteBlockLinks } from '@moonshot-ai/app-composer/model';
import type { AttachmentEntry } from '@moonshot-ai/app-composer/features/attachment';
import { FetchTurnFileChangesKey, ModelDisplayKey, ResolveAgentModelKey, ResolveAgentTaskIdKey, ResolveAgentTaskStateKey, ResolveDetachableTaskKey, SubagentEffortKey } from '@moonshot-ai/app-client/contracts';
import { sessionObservationOptions, toast, turnFileChangesFetcher } from '@moonshot-ai/app-client/client';
import { track } from '../../lib/track';
import { useComposerAutoFocus, useDebugContextOverlay, useEscInterrupt, useWorkspaceTrust } from '@moonshot-ai/app-client/composables';
import { useKimiWebClient } from '@moonshot-ai/app-client/client';
import { workspacesStore, sessionRuntimeStore } from '@moonshot-ai/app-client/stores';
import { useAppDialogs } from '@moonshot-ai/app-client/composables';
import type { SelectionActionPayload } from '@moonshot-ai/app-client/lib';
import type { PanelTab } from '@moonshot-ai/app-client/composables';
import type { PanelLauncherType } from '@moonshot-ai/app-client/panel';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import type { PanelLauncherItem } from '../../lib/panelLauncher';
import { turnHasOutput, turnTocTitle } from '@moonshot-ai/app-components';
import type {
  ComposerCommandPayload,
  ComposerSteerPayload,
  ComposerSubmitPayload,
  TurnFileChange,
} from '@moonshot-ai/app-components';
import type { SlashCommand } from '@moonshot-ai/app-core/lib';
import { feedbackTurnTarget } from '../../composables/useDesktopFeedback';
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
  mainView?: import('@moonshot-ai/app-client/client').MainView;
  panelTabs?: PanelTab[];
  availableTabs?: PanelLauncherItem[];
}>();

const feedbackCommands: readonly SlashCommand[] = [{ name: '/feedback', desc: 'feedback.send', noArgs: true }];

const emit = defineEmits<{
  submit: [payload: ComposerSubmitPayload];
  steer: [payload: ComposerSteerPayload];
  command: [payload: ComposerCommandPayload];
  interrupt: [];
  continue: [];
  steerQueued: [index: number];
  login: [];
  configureModel: [];
  openMedia: [payload: OpenMediaRequest];
  editMessage: [payload: { text: string; attachments?: TurnAttachment[]; snapshot?: ComposerDocumentSnapshot; turnId: string }];
  quoteAction: [payload: SelectionActionPayload];
  screenshot: [];
  selectWorkspace: [workspaceId: string];
  addWorkspace: [];
  openWorkspaceFiles: [];
  openWorkspaceFile: [path: string];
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

const client = useKimiWebClient();
const securities = useSecurities();
const securitiesHome = computed(() => client.experimentalFlags.value['securities_workspace'] === true && !starting.value && !previewChatActive.value);
const securitiesRoleLabel = computed(() => securitiesRoles.find(item => item.id === securities.role.value)?.title);
const securitiesSelection = computed(() => securities.selectedByWorkspace.value[client.activeWorkspaceId.value ?? '']);
const securitiesContextOpen = ref(false);
const { anyOverlayOpen } = useAppDialogs();
const panelApi = inject(panelApiKey, undefined);
const chatActive = computed(() => (props.mainView ?? 'chat') === 'chat');
const previewChatActive = computed(() =>
  chatActive.value && !props.mobile &&
  panelApi?.isVisible() === true &&
  panelApi.isExpanded() &&
  panelApi.activeTabType() !== null &&
  panelApi.activeTabType() !== 'btw',
);
const previewChatHost = computed(() => panelApi?.pfcHost() ?? null);
const uiDocument = computed(() => previewChatActive.value ? previewChatHost.value?.ownerDocument ?? document : document);
provide(UiDocumentKey, uiDocument);
const previewChatRef = ref<InstanceType<typeof PreviewChatOverlay> | null>(null);
const { debugModeEnabled, showDebugContext, toggleDebugContext } = useDebugContextOverlay();

const turns = client.turns;
const historyTurnIds = computed(() => turns.value.map(turn => turn.id));
const modelContext = client.activeModelContext;
const approvals = client.pendingApprovals;
const tasks = client.tasks;
const todos = client.todos;
const goal = client.goal;
const sessionPlans = client.sessionPlans;
const questions = client.questions;
const turnActive = client.turnActive;
const starting = client.isStartingFirstPrompt;
const sessionLoading = client.sessionLoading;
const compaction = client.compaction;
const compactPhase = computed(() => resolveCompactPhase(compaction.value, props.queued));
const hasMoreMessages = client.hasMoreMessages;
const loadingMore = client.loadingMoreMessages;
const workspaces = client.workspacesView;
const activeWorkspaceId = client.activeWorkspaceId;
const draftEntry = client.draftEntry;
const workspaceName = computed(() => client.visibleWorkspace.value?.name);
const activeHostId = computed(() => client.visibleWorkspace.value?.hostId);
const hostBlocked = computed(() => hostsStore().blocked(activeHostId.value));
const panelRoots = computed(() => workspacesStore().activePanelRoots);
const sessionWorktree = client.activeSessionWorktree;
const interruptible = computed(
  () => props.working === true || client.activeSessionEnvironment.value === 'settingUp',
);
const turnError = computed(() => client.activeTurnError.value ?? null);
const turnRetry = computed(() => client.activeTurnRetry.value ?? null);
const turnEnd = client.activeTurnEnd;
const recentSessions = computed(() => client.recentSessionsForWorkspace(client.activeWorkspaceId.value));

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


const isEmptyDraft = computed(() => turns.value.length === 0 && !sessionLoading.value);
const showTrustDialog = computed(
  () => chatActive.value && trustDenied.value && (trustGateOpen.value || (isEmptyDraft.value && !trustRejected.value)),
);

const sessionInfoSessionId = computed(() => props.sessionId ?? '');
const sessionInfoEligible = computed(() =>
  !props.mobile && chatActive.value && !isEmptyDraft.value,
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
const wsPanelRef = ref<InstanceType<typeof Menu> | null>(null);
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
const wsSearchRef = ref<InstanceType<typeof MenuSearch> | null>(null);
const filteredWorkspaces = computed(() =>
  filterWorkspaces(workspaces.value, workspaceQuery.value, hostsStore().searchTerms),
);

watch(wsPickOpen, async (open) => {
  if (!open) {
    workspaceQuery.value = '';
    return;
  }
  await nextTick();
  wsSearchRef.value?.focus();
});

function closeWsPick(restoreFocus = false): void {
  wsPickOpen.value = false;
  if (restoreFocus) wsChipRef.value?.focus();
}

function wsPanelItems(): HTMLElement[] {
  return [...(wsPanelRef.value?.el?.querySelectorAll<HTMLElement>('.ui-menu-item:not(:disabled)') ?? [])];
}

function focusWsItem(key: string, shiftKey = false): boolean {
  const items = wsPanelItems();
  const current = items.indexOf(uiDocument.value.activeElement as HTMLElement);
  const next = menuNavigationIndex(key, shiftKey, current, items.length);
  if (next === null || next < 0) return false;
  items[next]?.focus();
  return true;
}

function onWsPanelKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeWsPick(true);
    return;
  }
  if (event.key === 'Tab') return;
  if (focusWsItem(event.key)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function toggleWsPick(event: MouseEvent): void {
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

function selectSecuritiesWorkspace(event: Event): void {
  const id = (event.target as HTMLSelectElement).value;
  if (client.openWorkspaceDraft(id)) securities.bindWorkspace(id);
}

safeRemove(STORAGE_KEYS.contentAlign);

const chatPaneRef = ref<InstanceType<typeof ChatPane> | null>(null);
const emptyComposerRef = ref<ComposerHandle | null>(null);
const mascotRef = ref<InstanceType<typeof KimiMascotPeek> | null>(null);
watch(client.draftEntryNonce, () => {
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
  previewChatRef.value?.reveal();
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

async function loadSecuritiesTask(skill: SecuritiesSkill, text: string): Promise<void> {
  if (!insertSecuritiesPrompt(skill.title, text)) return;
  await nextTick();
  emptyComposerRef.value?.submit?.();
}

function insertSecuritiesPrompt(title: string, text: string, materials = ''): boolean {
  if (!emptyComposerRef.value?.insertPrompt?.(text)) return false;
  securities.selectCapability(client.activeWorkspaceId.value ?? '', title, materials);
  return true;
}

function insertComposerQuote(quote: string, comment?: string, source?: string): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.insertQuote) return false;
  previewChatRef.value?.reveal();
  const ok = composer.insertQuote(quote, comment, source);
  return ok !== false;
}

function insertComposerPathMention(path: string, kind: 'file' | 'folder'): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.insertPathMention) return false;
  previewChatRef.value?.reveal();
  const ok = composer.insertPathMention(path, kind);
  return ok !== false;
}

function insertScreenshotAnnotation(file: File, comment: string): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.insertScreenshotAnnotation) return false;
  previewChatRef.value?.reveal();
  const ok = composer.insertScreenshotAnnotation(file, comment);
  return ok !== false;
}

function addComposerFiles(files: File[]): boolean {
  const composer = dockedComposerRef.value ?? emptyComposerRef.value;
  if (!composer?.addFiles) return false;
  previewChatRef.value?.reveal();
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
  securities.clearCapability(client.activeWorkspaceId.value ?? '');
}

const backgroundTasks = computed(() => tasks.value.filter((t) => t.runInBackground === true));
const bashTasks = computed(() =>
  backgroundTasks.value.filter(
    (t) => t.kind === 'bash' || (t.kind === 'tool' && !t.id.startsWith('question-')),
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

const pendingQuestion = computed<UIQuestion | undefined>(() =>
  questions.value.length > 0 ? questions.value[0] : undefined,
);

const questionBusyKind = computed<'answer' | 'dismiss' | undefined>(() => {
  const q = pendingQuestion.value;
  if (!q) return undefined;
  return props.pendingQuestionActions?.[q.questionId];
});

const pendingApproval = computed(() =>
  approvals.value.length > 0 ? approvals.value[0] : undefined,
);

const approvalBusy = computed<boolean>(() => {
  const a = pendingApproval.value;
  if (!a) return false;
  return !!props.pendingApprovalActions?.[a.approvalId];
});

const transcriptSearchOpen = ref(false);
const historySelection = ref(false);
const historyState = new Map<string, unknown>();

const transcriptSearchRef = ref<InstanceType<typeof TranscriptSearch> | null>(null);
let searchPreFocus: Element | null = null;

function openTranscriptSearch(): void {
  if (turns.value.length === 0) return;
  if (transcriptSearchOpen.value) {
    transcriptSearchRef.value?.focusInput();
    return;
  }
  searchPreFocus = uiDocument.value.activeElement;
  transcriptSearchOpen.value = true;
  track('search_opened', {});
}

function closeTranscriptSearch(): void {
  if (searchPreFocus instanceof HTMLElement && searchPreFocus.isConnected) {
    searchPreFocus.focus();
  }
  searchPreFocus = null;
  transcriptSearchOpen.value = false;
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
  loadOlderMessages: (sessionId) => client.loadOlderMessages(sessionId),
  keyScrollBlocked: (event) => isComposingKeyEvent(event) || anyOverlayOpen.value || composerPopupOpen(),
});
useTranscriptStabilityProbe(panesRef);
type ComposerHandle = {
  loadForEdit: (value: string, snapshot?: ComposerDocumentSnapshot) => boolean | void;
  insertPrompt?: (value: string) => boolean;
  submit?: () => void;
  insertQuote?: (quote: string, comment?: string, source?: string) => boolean | void;
  insertPathMention?: (path: string, kind: 'file' | 'folder') => boolean | void;
  insertScreenshotAnnotation?: (file: File, comment: string) => boolean | void;
  addFiles?: (files: File[]) => boolean | void;
  hasInsertableComposer?: () => boolean;
  loadAttachmentsForEdit: (atts: TurnAttachment[]) => void;
  restoreDraftEntries?: (entries: AttachmentEntry[]) => void;
  focus: () => void;
  openModelMenu?: (targetSid?: string) => void;
  closeOverlays?: () => void;
  clearAfterDispatch: (expectedSnapshot?: ComposerDocumentSnapshot) => void;
  anyPopupOpen?: boolean;
  needsAttention?: boolean;
  isEmpty?: () => boolean;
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
      get needsAttention(): boolean {
        return 'needsAttention' in el && el.needsAttention === true;
      },
      isEmpty:
        'isEmpty' in el && typeof el.isEmpty === 'function' ? el.isEmpty.bind(el) : undefined,
    };
  } else {
    dockedComposerRef.value = null;
  }
  bindDock(node);
}

function handleComposerSubmit(payload: ComposerSubmitPayload): void {
  followAfterUserAction();
  emit('submit', payload);
}

function handleComposerSteer(payload: ComposerSteerPayload): void {
  followAfterUserAction();
  emit('steer', payload);
}

function handleComposerCommand(payload: ComposerCommandPayload): void {
  if (payload.delivery !== undefined || payload.cmd === '/compact' || payload.cmd.startsWith('/compact ')) {
    followAfterUserAction();
  }
  emit('command', payload);
}

function handleEditMessage(payload: {
  text: string;
  attachments?: TurnAttachment[];
  snapshot?: ComposerDocumentSnapshot;
  turnId: string;
}): void {
  followAfterUserAction();
  emit('editMessage', { ...payload, text: reviveQuoteBlockLinks(payload.text) });
}

function handleEditQueued(index: number): void {
  const item = props.queued?.[index];
  const text = item?.editText ?? item?.text ?? '';
  const loaded = loadComposerForEdit(text, item?.attachments, undefined, parseComposerSnapshot(item?.snapshot) ?? undefined);
  if (loaded) client.unqueue(index);
}

function handleReorderQueue(payload: { from: number; to: number }): void {
  void client.reorderQueue(payload.from, payload.to);
}

function handleQuestionAnswer(qid: string, resp: QuestionResponse): void {
  followAfterUserAction();
  void client.respondQuestion(qid, resp);
}

function handleApproval(
  id: string | undefined,
  response: { decision: 'approved' | 'rejected' | 'cancelled'; scope?: 'session'; feedback?: string } | undefined,
): void {
  if (!id || !response) return;
  void client.respondApproval(id, response);
}

const interruptedTurnId = computed<string | null>(() => {
  if (turnEnd.value?.outcome !== 'interrupted' || props.working || turnActive.value) return null;
  const last = turns.value[turns.value.length - 1];
  return last?.role === 'assistant' && turnHasOutput(last) ? last.id : null;
});

const turnFailed = computed<boolean>(
  () =>
    turnEnd.value?.outcome === 'failed' &&
    turnEnd.value.end_reason !== 'blocked' &&
    !props.working &&
    !turnActive.value &&
    turns.value.length > 0,
);

function handleResumeTurn(): void {
  if (!gateSubmit()) return;
  followAfterUserAction();
  emit('continue');
}

function handleForkTurn(payload: { turnIndex: number }): void {
  if (!props.sessionId) return;
  void client.forkSession(props.sessionId, payload.turnIndex);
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
  emit('interrupt');
}

function composerPopupOpen(): boolean {
  return (dockedComposerRef.value?.anyPopupOpen ?? emptyComposerRef.value?.anyPopupOpen) === true;
}

const { handleCompositionStart, handleCompositionEnd, isComposingKeyEvent } = useImeComposition();

let lastPointerTarget: EventTarget | null = null;
function onDocumentPointerDown(event: PointerEvent): void {
  lastPointerTarget = event.target;
}

function onTranscriptSelectionChange(): void {
  const selection = uiDocument.value.getSelection();
  if (!selection || selection.isCollapsed) historySelection.value = false;
}

async function selectAllRegion(target: EventTarget | null): Promise<void> {
  const attended = target instanceof Element && target !== uiDocument.value.body ? target : lastPointerTarget;
  const previewChat = closestRegion(attended, '[data-preview-chat-open="true"]');
  const panel = previewChat ? null : closestRegion(attended, '.global-preview');
  if (panel) {
    const content = [...panel.querySelectorAll('[data-panel-content]')].find(element => !element.closest('[aria-hidden="true"], [inert]'));
    const body = panel.querySelector('.pt-body');
    const unmarkedContent = body === null ? panel : [...body.children].find(element => !element.closest('[aria-hidden="true"], [inert]'));
    const selectionTarget = content ?? unmarkedContent;
    if (selectionTarget) selectContentsOf(selectionTarget);
    else uiDocument.value.getSelection()?.removeAllRanges();
    return;
  }
  historySelection.value = true;
  await nextTick();
  const chat = panesRef.value?.querySelector('.chat');
  if (chat) selectContentsOf(chat);
}

function onKeyDown(event: KeyboardEvent): void {
  if (!chatActive.value) return;
  if (event.target instanceof Element && event.target.closest('.terminal-host') !== null) {
    return;
  }
  onTranscriptKeyDown(event);
  if (
    event.key === 'Escape' &&
    !anyOverlayOpen.value &&
    !composerPopupOpen() &&
    !event.defaultPrevented &&
    !event.repeat &&
    !isComposingKeyEvent(event)
  ) {
    if (interruptible.value) {
      event.preventDefault();
      pressEscInterrupt();
    }
    return;
  }
  if (isFindKeyEvent(event) && !previewChatActive.value && !anyOverlayOpen.value && turns.value.length > 0) {
    event.preventDefault();
    openTranscriptSearch();
    return;
  }
  if (isSelectAllKeyEvent(event) && !anyOverlayOpen.value && !isEditableTarget(event.target)) {
    event.preventDefault();
    selectAllRegion(event.target);
  }
}

watch(uiDocument, (doc, _previous, onCleanup) => {
  doc.addEventListener('selectionchange', onTranscriptSelectionChange);
  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('pointerdown', onDocumentPointerDown, true);
  doc.addEventListener('compositionstart', handleCompositionStart);
  doc.addEventListener('compositionend', handleCompositionEnd);
  onCleanup(() => {
    doc.removeEventListener('selectionchange', onTranscriptSelectionChange);
    doc.removeEventListener('keydown', onKeyDown);
    doc.removeEventListener('pointerdown', onDocumentPointerDown, true);
    doc.removeEventListener('compositionstart', handleCompositionStart);
    doc.removeEventListener('compositionend', handleCompositionEnd);
  });
}, { immediate: true, flush: 'post' });

async function locateTaskRecord(sessionId: string, target: { turnNumber?: number; toolId?: string }, current: () => boolean): Promise<boolean> {
  const turnId = await client.findTaskTurn(sessionId, target, current);
  await nextTick();
  if (!turnId || !current()) return false;
  const row = turns.value.findLast(turn => turn.conversationTurnIds?.includes(turnId)
    && (!target.toolId || turn.tools?.some(tool => tool.id === target.toolId)));
  if (!row) return false;
  const element = await chatPaneRef.value?.revealRecord(row.id, target.toolId);
  if (!element?.isConnected || !current()) return false;
  element.scrollIntoView({ block: 'center' });
  return true;
}

function focusComposer(): void {
  if (previewChatActive.value) {
    previewChatRef.value?.reveal();
    void nextTick(() => (dockedComposerRef.value ?? emptyComposerRef.value)?.focus());
  } else {
    (dockedComposerRef.value ?? emptyComposerRef.value)?.focus();
  }
}

watch([previewChatActive, chatActive], () => {
  if (!chatActive.value) emptyComposerRef.value?.closeOverlays?.();
  closeWsPick();
  if (transcriptSearchOpen.value) closeTranscriptSearch();
});

useComposerAutoFocus({
  sessionId: () => props.sessionId,
  mobile: () => props.mobile === true,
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

defineExpose({ loadComposerForEdit, insertSecuritiesPrompt, insertComposerQuote, insertComposerPathMention, insertScreenshotAnnotation, addComposerFiles, hasInsertableComposer, isComposerEmpty, clearComposerAfterDispatch, focusComposer, locateTaskRecord, openModelMenu: (targetSid?: string) => (dockedComposerRef.value ?? emptyComposerRef.value)?.openModelMenu?.(targetSid), notifyUndone, selectAllRegion, focusGoal, closeDockPanel, composerPopupOpen });
</script>

<template>
  <section class="con conversation-layout" :class="{ mobile }">
    <ChatHeader
      v-if="chatActive && !mobile && !(turns.length === 0 && !sessionLoading)"
      :session-info-enabled="sessionInfoVisible"
      :debug-context-enabled="debugModeEnabled && Boolean(sessionId)"
      :debug-context-active="showDebugContext"
      @copy-all="(onCopied) => chatPaneRef?.copyConversation(onCopied)"
      @copy-final-summary="(onCopied) => chatPaneRef?.copyFinalSummary(onCopied)"
      @toggle-pin="(id) => emit('togglePin', id)"
      @toggle-session-info="toggleSessionInfo"
      @toggle-debug-context="toggleDebugContext"
    />
    <div
      v-else-if="!mobile"
      class="conversation-top-drag"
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

    <PreviewChatOverlay
      ref="previewChatRef"
      :active="previewChatActive"
      :host="previewChatHost"
      :attention="pendingQuestion !== undefined || pendingApproval !== undefined || dockedComposerRef?.needsAttention === true"
      :working="working || starting"
      :has-messages="turns.length > 0 || sessionLoading"
      :label="t('panel.previewChatOpen')"
      :title="t('panel.previewChatTitle')"
      :collapse-label="t('panel.previewChatCollapse')"
      :attention-label="t('panel.previewChatAttention')"
      :composer-popup-open="composerPopupOpen()"
      @expand="focusComposer"
    >
    <div class="chat-layout" :class="{ 'preview-chat-layout': previewChatActive, 'preview-chat-layout--empty': previewChatActive && turns.length === 0 && !sessionLoading }">
      <div class="chat-main">
      <div
        :ref="bindChatPane"
        class="panes chat-scroll conversation-scroll"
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
        <div class="content-wrap" :class="[mobile ? 'align-mobile' : 'align-center', { 'securities-start': securitiesHome && isEmptyDraft }]" :style="previewChatActive && turns.length === 0 && !sessionLoading ? { paddingBottom: '0px' } : contentWrapStyle">
          <template v-if="turns.length === 0 && !sessionLoading">
            <div v-if="!previewChatActive && !securitiesHome" class="empty-spacer" />
            <div v-if="securitiesHome" class="securities-brand"><h1>华泰证券 · 研序</h1><p>让专业有据，让工作有序。</p></div>
            <WorkspaceHome
              v-if="showWorkspaceHome && !previewChatActive && !securitiesHome"
              :workspace-name="activeWorkspaceLabel"
              :workspace-root="panelRoots.root"
              :workspace-dirs="panelRoots.roots"
              :workspace-host-id="activeHostId"
            />
            <div v-else-if="!previewChatActive && !securitiesHome" class="empty-hint">
              <KimiCodeWordmark v-if="!starting" class="empty-logo" />
              <span v-else class="empty-hint-title is-starting">
                <Spinner size="sm" />
                <span>{{ t('conversation.starting') }}</span>
              </span>
            </div>
            <div v-if="!starting && !previewChatActive && !securitiesHome" class="ws-pill-row">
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
                <Menu
                  v-if="wsPickOpen"
                  ref="wsPanelRef"
                  class="ws-panel"
                  :class="{ up: wsPickUp }"
                  :style="wsPickMaxHeight ? { maxHeight: wsPickMaxHeight } : undefined"
                  role="dialog"
                  :aria-label="t('conversation.switchWorkspace')"
                  @keydown="onWsPanelKeydown"
                >
                  <MenuSearch
                    ref="wsSearchRef"
                    v-model="workspaceQuery"
                    class="ws-search"
                    divider
                    :placeholder="t('workspace.projectSearchPlaceholder')"
                    @navigate="focusWsItem"
                    @escape="closeWsPick(true)"
                    @click.stop
                    @keydown.stop
                  />
                  <div class="ws-list" role="listbox" :aria-label="t('conversation.switchWorkspace')">
                    <MenuItem
                      v-for="w in filteredWorkspaces"
                      :key="w.id"
                      class="ws-row"
                      role="option"
                      :selected="w.id === activeWorkspaceId"
                      :description="hostsStore().workspacePathLabel(w, t)"
                      :disabled="hostsStore().blocked(w.hostId)"
                      @click.stop="pickWorkspace(w.id)"
                    >
                      <template #icon><WorkspaceIcon :host-id="w.hostId" status="all" /></template>
                      <span class="ws-name">{{ w.name }}</span>
                    </MenuItem>
                    <div v-if="filteredWorkspaces.length === 0" class="ws-empty">
                      {{ t('workspace.projectSearchNoResults') }}
                    </div>
                  </div>
                  <MenuItem separator />
                  <MenuItem role="button" @click.stop="closeWsPick(); emit('addWorkspace')">
                    <Icon name="folder-plus" />
                    <span>{{ t('conversation.addWorkspace') }}</span>
                  </MenuItem>
                </Menu>
              </div>
              <button v-else type="button" class="chip-trigger ws-chip ws-ghost" @click="emit('addWorkspace')">
                <Icon name="folder-plus" />
                <span>{{ t('conversation.addWorkspace') }}</span>
              </button>
              <template v-if="chatActive && hasWorkspaces">
                <CreateEnvironmentPicker :workspace-id="activeWorkspaceId" />
                <CreateSourceBranchPicker :workspace-id="activeWorkspaceId" />
              </template>
              <HostNotice class="empty-host-notice" :host-id="activeHostId" />
              <KimiMascotPeek v-if="!securitiesHome" ref="mascotRef" class="ws-mascot" />
            </div>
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
              :placeholder-text="securitiesHome ? (securities.role.value === 'research' ? '整理行业情报，或检查报告中的数字与引用…' : '整理客户回访，或解释账户中的资金与持仓变化…') : undefined"
              v-bind="screenshotProps"
              @submit="handleComposerSubmit"
              @steer="handleComposerSteer"
              @steer-queued="emit('steerQueued', $event)"
              @command="handleComposerCommand"
              @interrupt="handleInterrupt"
              @focus-goal="focusGoal"
              @login="emit('login')"
              @configure-model="emit('configureModel')"
            />
            <template v-if="securitiesHome">
              <div class="securities-context">
                <button type="button" @click="emit('addWorkspace')"><Icon name="folder-plus" aria-hidden="true" />新建项目</button>
                <button type="button" @click="client.openCapabilities()"><Icon name="plugin" aria-hidden="true" />插件</button>
                <button type="button" :disabled="!activeWorkspaceId" @click="emit('openWorkspaceFiles')"><Icon name="file-text" aria-hidden="true" />资料库</button>
                <button
                  class="securities-context-summary"
                  type="button"
                  aria-label="查看工作上下文"
                  :title="`${activeWorkspaceLabel || '请选择工作台'} · 资料范围 · ${securitiesSelection?.materials || '当前工作台与已添加材料'} · 已选能力 · ${securitiesSelection?.title || '通用对话'}`"
                  @click="securitiesContextOpen = true"
                >{{ securitiesRoleLabel }} · {{ securitiesSelection?.title || '同一工作台内对话共享数据' }}<Icon name="chevron-down" size="sm" aria-hidden="true" /></button>
              </div>
              <Dialog :open="securitiesContextOpen" title="工作上下文" @close="securitiesContextOpen = false">
                <div class="securities-context-details">
                  <label>当前岗位<span>{{ securitiesRoleLabel }}</span></label>
                  <label>工作台<select :value="activeWorkspaceId ?? ''" aria-label="当前工作台" @change="selectSecuritiesWorkspace">
                    <option disabled value="">请选择工作台</option>
                    <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">{{ workspace.name }}</option>
                  </select></label>
                  <label>运行环境<span v-if="activeWorkspaceId" class="securities-environment"><CreateEnvironmentPicker :workspace-id="activeWorkspaceId" /><CreateSourceBranchPicker :workspace-id="activeWorkspaceId" /></span><span v-else>选择工作台后设置</span></label>
                  <label>资料范围<span>{{ securitiesSelection?.materials || '当前工作台与已添加材料' }}</span></label>
                  <label>已选能力<span>{{ securitiesSelection?.title || '通用对话' }}</span></label>
                </div>
                <template #foot><button class="securities-context-confirm" type="button" @click="securitiesContextOpen = false">完成</button></template>
              </Dialog>
              <SecuritiesHome @prompt="loadSecuritiesTask" @capabilities="client.openCapabilities()" @dashboard="client.openDashboard()" @files="emit('openWorkspaceFiles')" @file="emit('openWorkspaceFile', $event)" @add-workspace="emit('addWorkspace')" />
            </template>
            <!-- Backdrop must live outside the composer card (container-type
                 captures position:fixed). -->
            <div v-if="wsPickOpen" class="ws-backdrop" @click="closeWsPick()" />
            <!-- The lower spacer hosts the recent sessions: the hero keeps its
                 fixed vertical middle whether or not the list exists. -->
            <div v-if="!previewChatActive && !securitiesHome" class="empty-spacer empty-tail">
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
              :fork-enabled="sessionId !== undefined"
              :fork-pending="forkPending"
              :turns="turns"
              :history-turn-ids="historyTurnIds"
              :window-history="true"
              :history-state="historyState"
              :render-all-history="transcriptSearchOpen || historySelection"
              :cwd="status.cwd"
              :worktree="sessionWorktree"
              :approvals="approvals"
              :questions="questions"
              :turn-active="turnActive"
              :working="working"
              :session-loading="sessionLoading"
              :compaction="compaction"
              :has-more-messages="hasMoreMessages"
              :loading-more="loadingMore"
              :loading-more-error="loadingMoreError"
              :is-following="following"
              :queued="queued"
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
              @steer-queued="emit('steerQueued', $event)"
            >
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
        v-if="!(turns.length === 0 && !sessionLoading)"
        :ref="bindChatDock"
        :inactive="!chatActive"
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
        :pending-question="pendingQuestion"
        :question-busy-kind="questionBusyKind"
        :pending-approval="pendingApproval"
        :approval-busy="approvalBusy"
        :mobile="mobile"
        :inline="previewChatActive"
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
        @submit="handleComposerSubmit"
              @steer="handleComposerSteer"
        @steer-queued="emit('steerQueued', $event)"
        @command="handleComposerCommand"
        @interrupt="handleInterrupt"
        @focus-goal="focusGoal"
        @login="emit('login')"
        @configure-model="emit('configureModel')"
      >
        <template #notice>
          <HostNotice class="dock-host-notice" :host-id="activeHostId" />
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
      <Transition name="session-info-slide" :css="sessionInfoAnimated">
      <SessionInfoPanel
        v-if="sessionInfoVisible && !previewChatActive"
        :key="sessionInfoMode"
        :session-id="sessionInfoSessionId"
        :mode="sessionInfoMode"
        :ctx-used="status.ctxUsed"
        :ctx-max="status.ctxMax"
        :model-id="status.modelId"
        :running="client.activity.value !== 'idle'"
        :has-messages="turns.length > 0 || Boolean(working)"
        :compact-phase="compactPhase"
        :tabs="panelTabs ?? []"
        :available="availableTabs ?? []"
        @open-pr="(url) => emit('openPr', url)"
        @open-diff="(root) => emit('openDiff', root)"
        @activate="(id) => emit('activateTab', id)"
        @open="(type) => emit('openTab', type)"
        @show-tabs="emit('showTabs')"
        @compact="handleComposerCommand({ cmd: '/compact', attachments: [], preserveDraft: true })"
      />
      </Transition>
    </div>
    </PreviewChatOverlay>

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
      :reveal="revealTranscriptRange"
      @close="closeTranscriptSearch"
    />
  </section>
</template>

<style scoped src="@moonshot-ai/app-components/chip-trigger.css"></style>
<style scoped src="./conversation-layout.css"></style>
<style scoped>
.con {
  --read-max: 760px;
  --transcript-gutter: 36px;
  container-type: inline-size;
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
.preview-chat-layout {
  --read-max: 760px;
  height: min(520px, calc(var(--preview-chat-viewport-height, 100vh) * 0.6));
  max-height: calc(var(--preview-chat-viewport-height, 100dvh) - 180px);
}
.preview-chat-layout .content-wrap {
  min-height: 0;
}
.preview-chat-layout--empty.preview-chat-layout {
  height: auto;
}
.preview-chat-layout--empty .panes {
  flex: 0 1 auto;
}
.preview-chat-layout .empty-composer:not(.expanded) :deep(.ph) {
  min-height: 1lh;
}
.preview-chat-layout :deep(.chat) {
  padding-top: var(--space-2);
}
.preview-chat-layout :deep(.chat-dock::before) {
  display: none;
}
.chat-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
.chat-layout > .session-info-slide-enter-active.is-sidebar,
.chat-layout > .session-info-slide-leave-active.is-sidebar {
  overflow: hidden;
  transition: width var(--motion-layout);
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

.empty-spacer { flex: 1; }
.securities-start { min-height: 100%; padding: 5vh 32px 30px; }
.securities-brand { flex: none; padding: 20px 0 30px; text-align: center; }
.securities-brand h1 { margin: 0; color: #172c26; font-size: clamp(28px, 4cqw, 48px); font-weight: 600; line-height: 1.25; letter-spacing: 2px; }
.securities-brand p { margin: 15px 0 0; color: #8b938b; font-size: 13px; letter-spacing: .4px; }
.securities-start .empty-composer { width: min(760px, 100%); padding: 0; }
.securities-start .empty-composer :deep(.composer-card) { border-color: #e2e5e1; border-radius: 18px; box-shadow: 0 5px 20px #1c2a1d0c; }
.securities-start .empty-composer:not(.expanded) :deep(.ph) { min-height: 74px; font-size: 15px; }
.securities-start .empty-composer :deep(.send) { background: #265c4d; color: #fff; border-radius: 6px; }
.securities-context { display: flex; align-items: center; gap: 17px; width: min(760px, 100%); min-height: 44px; padding: 0 20px; border-radius: 0 0 18px 18px; background: #f5f6f5; color: #737b74; font-size: 12px; box-sizing: border-box; }
.securities-context button { display: inline-flex; align-items: center; gap: 5px; padding: 7px 0; border: 0; background: none; color: #626b64; font: inherit; white-space: nowrap; cursor: pointer; }
.securities-context button:disabled { opacity: .5; cursor: default; }
.securities-context button:hover:not(:disabled) { color: #315b46; }
.securities-context button > .kw-icon { width: 13px; height: 13px; flex: none; }
.securities-context .securities-context-summary { margin-left: auto; color: #9aa199; font-size: 10px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.securities-context-details { display: grid; gap: 20px; color: #3d4d40; }
.securities-context-details label { display: grid; grid-template-columns: 72px minmax(0, 1fr); align-items: start; gap: 14px; font-size: 12px; line-height: 1.7; }
.securities-context-details label > span { color: #7c877e; overflow-wrap: anywhere; }
.securities-context-details select { width: 100%; padding: 7px 10px; border: 1px solid #e2e6df; border-radius: 6px; background: #fff; color: #3d4d40; font: inherit; }
.securities-environment { display: flex; gap: 8px; flex-wrap: wrap; }
.securities-context-confirm { padding: 8px 20px; border: 1px solid #244d42; border-radius: 6px; background: #244d42; color: #fff; font: inherit; cursor: pointer; }
@media (max-width: 650px) { .securities-context { gap: 12px; padding: 0 12px; }.securities-context-summary { max-width: 45%; }.securities-context-details label { grid-template-columns: 60px minmax(0, 1fr); } }
@media (max-width: 650px) { .securities-start { padding: 30px 16px; }.securities-brand { padding: 10px 0 24px; }.securities-brand h1 { font-size: 28px; } }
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

.ws-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.ws-empty {
  padding: var(--space-3) var(--space-2);
  color: var(--color-text-faint);
  font-size: var(--text-sm);
  text-align: center;
  user-select: none;
}

</style>
