<script lang="ts">
import type { ComposerCommandPayload, ComposerSteerPayload, ComposerSubmitPayload } from '../../client/composables';
import type { ThinkingLevel } from '../../core/api';
import type { PermissionMode } from '../../core/client/types';

export type { ComposerCommandPayload, ComposerSteerPayload, ComposerSubmitPayload };
export type { ComposerThreadState } from './composerThread';

export type ComposerEmits = {
  submit: [payload: ComposerSubmitPayload];
  steer: [payload: ComposerSteerPayload];
  steerQueued: [promptId: string];
  command: [payload: ComposerCommandPayload];
  selectPermission: [mode: PermissionMode];
  selectModel: [modelId: string, thinking: ThinkingLevel | undefined];
  interrupt: [];
  focusGoal: [];
  login: [];
  configureModel: [];
};
</script>

<script setup lang="ts">
import { promptStore } from '../../client/stores/prompt';
import { firstPromptsFor, setFirstPromptComposition, takeFirstDraft, type FirstPrompt } from '../../client/lib/firstPromptDrafts';
import FirstPromptNotice from './FirstPromptNotice.vue';
import BrowserReferenceDetails from './BrowserReferenceDetails.vue';
import { useBrowserReferenceDetails } from './browserReferenceDetails';
import { useComposerBrowserReferenceHost, restoreBrowserCaptureBookmark, browserMentionReference, browserReferenceAnchor, type BrowserCaptureResource } from './browserReferences';
import type { BrowserCapture, BrowserReference } from '../../core/browserReference';
import { newAttId, type AttachmentEntry } from '../../editor/features/attachment';
import { composerSnapshotDocument, docToText, type ComposerDocumentSnapshot } from '../../editor/model';
import { v4 as randomUUID } from 'uuid';
import { computed, inject, nextTick, onMounted, onUnmounted, ref, useId, watch, watchEffect } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { analyzeLeadingSlashCommand, basename, buildSlashItems, formatShortcutText, type SlashCommand } from '../../core/lib';
import { placeholderText } from '../../core/lib';
import { openAgentSettings, openHostSettings, useInlineSlashTrigger, useInputHistory, useIsMobile, useRunningSendMode, useSlashMenu, useWorkspaceFiles, useWorkspaceViews, useSessionMentionSearch, useConversationStatus, useActiveSkills, usePromptPipeline, usePromptPrediction, useQueuedPrompts, useConversationViews, useSessionActivity, useActiveSession, useSessionModes } from '../../client/composables';
import { useMentionMenu, type MentionEntry } from '../../client/composables';
import type { ThreadMentionCandidate } from '../../client/lib';
import { useUiPlugins } from '../../client/plugins';
import { useComposerDraft } from '../../client/composables';
import { useAttachmentPreview, useAttachmentUpload, useComposerAttachments, useComposerSubmit, useSubmitDecision } from '../../client/composables';
import { hostsStore, configStore, warningsStore } from '../../client/stores';
import {
  createComposerEditor,
  discardStashedEditorState,
  registerLiveComposerEditor,
  type ComposerEditorApi,
} from '../../editor/runtime';
import { startMentionSelectionSync } from '../../editor/features/mention';
import { resolveComposerLinkTitle } from './linkTitleResolver';
import { mayStartWithSlashCommand, submitNormalizedText } from '../../editor/model';
import {
  attachmentKind,
  composerAttachmentStore,
  commandNeedsProjectTrust,
  planFolderAttachment,
} from '../../client/lib';
import { composerSessionScope, draftStorageKey, safeGetString } from '../../core/lib';
import {
  Icon,
  IconButton,
  Input,
  Spinner,
  Tooltip,
  trackMenuSurface,
} from '../../ui';
import { MobilePredictionHostKey, resolveComposerBinding } from '../../client/contracts';
import BottomSheet from '../dialogs/BottomSheet.vue';
import MediaLightbox from '../chat/MediaLightbox.vue';
import ComposerMediaRail from './ComposerMediaRail.vue';
import MentionMenu from './MentionMenu.vue';
import SlashMenu from './SlashMenu.vue';
import ComposerAddMenu, { type AddMenuItemId, type ComposerMode } from './ComposerAddMenu.vue';
import type { ComposerThreadState } from './composerThread';
import ComposerToolbar from './ComposerToolbar.vue';

const props = defineProps<{
  variant?: 'full' | 'side-chat' | 'thread';
  thread?: ComposerThreadState;
  workingOverride?: boolean;
  interruptArmed?: boolean;
  hideContext?: boolean;
  submitDisabled?: boolean;
  sessionSubmitBlockedReason?: string;
  sessionSubmitBlockedTooltip?: string;
  statusNote?: string;
  beforeSubmit?: () => boolean;
  deferSubmitReset?: boolean;
  draftScopeKey?: string;
  placeholderText?: string;
  idlePlaceholder?: string;
  answering?: boolean;
  builtinCommands?: readonly SlashCommand[];
  permissionModes?: readonly PermissionMode[];
  threadMentions?: readonly ThreadMentionCandidate[];
  extraBuiltinCommands?: readonly SlashCommand[];
  onCaptureScreenshot?: () => void;
  screenshotShortcutKeys?: string[];
  screenshotShortcutUnavailable?: boolean;
  screenshotShortcutFailureReason?: 'channel-disabled' | 'conflicted' | 'invalid';
  onConfigureScreenshotShortcut?: () => void;
}>();

const isSideChat = computed(() => props.variant === 'side-chat');
const isThread = computed(() => props.variant === 'thread');
const isSecondary = computed(() => isSideChat.value || isThread.value);
const composerStatusNote = computed(() => props.sessionSubmitBlockedReason ?? props.statusNote);

const { t, locale } = useI18n();
const { goal, activationBadges } = useConversationViews();
const { activity, inFlight, working, isStartingFirstPrompt: starting } = useSessionActivity();
const { activeSessionEnvironment, activeSessionId: sessionId } = useActiveSession();
const { uploadImage } = usePromptPipeline();
const {
  promptPrediction,
  promptPredictionHasTurn,
  promptPredictionPending,
  acceptPromptPrediction: acceptPrediction,
  handlePromptPredictionInput,
  handlePromptPredictionSubmit,
} = usePromptPrediction();
const { queued: sessionQueued } = useQueuedPrompts();
const queued = computed(() => (isThread.value ? props.thread?.queued ?? [] : sessionQueued.value));
const { planMode, planArmed, swarmMode, towerMode, goalMode, togglePlanMode, toggleSwarmMode, toggleTowerMode, toggleGoalMode } = useSessionModes();
const { skills, skillsLoaded } = useActiveSkills();
const { status } = useConversationStatus();
const { experimentalFlags } = storeToRefs(configStore());
const { pushWarning } = warningsStore();
const {
  sessionMentionsAvailable,
  sessionMentionCandidates,
  searchSessionMentions,
  sessionLinkTitle,
  loadSessionLinkTitle,
} = useSessionMentionSearch();
const { activeWorkspaceId, visibleWorkspace } = useWorkspaceViews();

const firstPrompts = computed(() => isSecondary.value ? [] : firstPromptsFor(
  activeWorkspaceId.value, sessionId.value, promptStore().draftEntryNonce,
));
const firstPrompt = computed(() => firstPrompts.value.find(item => item.status === 'pending'));
const scopeId = computed(() => props.draftScopeKey ?? firstPrompt.value?.id ?? sessionId.value);
const waitingToSend = computed(() =>
  firstPrompt.value !== undefined || (starting.value && (!sessionId.value || promptStore().isStartingWithoutDraft)),
);
const canEdit = computed(() => !waitingToSend.value || firstPrompt.value !== undefined);
const running = computed(() => (isThread.value ? Boolean(props.workingOverride) : activity.value !== 'idle'));
const stopButtonVisible = computed(() =>
  isSecondary.value
    ? Boolean(props.workingOverride)
    : working.value || activeSessionEnvironment.value === 'settingUp',
);
const sending = computed(() => !isSecondary.value && inFlight.value);
const { searchFiles } = useWorkspaceFiles();

const isMobile = useIsMobile();
const {
  runningSendMode,
  runningSendTipVisible,
  noteDefaultRunningSteerTriggered,
  dismissRunningSendTip,
} = useRunningSendMode();

function openRunningSendSettings(): void {
  dismissRunningSendTip();
  openAgentSettings(isMobile.value);
}

const modKeyLabel = computed(() => formatShortcutText(['mod'])[0] ?? 'Ctrl');

const placeholder = computed(() =>
  props.placeholderText !== undefined
    ? props.placeholderText
    : firstPrompt.value
      ? t('composer.draftWhileWaiting')
      : starting.value
      ? t('composer.starting')
      : running.value && !isSecondary.value
        ? runningSendMode.value === 'steer'
          ? isMobile.value
            ? t('composer.placeholderRunningSteerMobile')
            : t('composer.placeholderRunningSteer', { mod: modKeyLabel.value })
          : t(isMobile.value ? 'composer.placeholderRunningMobile' : 'composer.placeholderRunning')
        : goalMode.value
          ? t('status.goalPlaceholder')
          : planArmed.value || planMode.value
            ? t('status.planPlaceholder')
            : props.idlePlaceholder ?? t(isMobile.value || isSideChat.value ? 'composer.placeholder' : 'composer.placeholderHints')
);

const COMPOSER_MODES: readonly ComposerMode[] = ['goal', 'plan', 'swarm', 'tower'];
const offeredModes = computed<readonly ComposerMode[]>(() => {
  const commands = props.builtinCommands;
  return commands === undefined ? COMPOSER_MODES : COMPOSER_MODES.filter((mode) => commands.some((item) => item.name === `/${mode}`));
});

const emit = defineEmits<ComposerEmits>();

const browserReferenceHost = useComposerBrowserReferenceHost();
const browserDetails = useBrowserReferenceDetails(() => JSON.stringify([sessionId.value, activeWorkspaceId.value]));
const browserReferences = ref<BrowserReference[]>([]);
const browserCaptures = ref<BrowserCapture[]>([]);

const towerEnabled = computed(() => experimentalFlags.value['tower'] === true);
const uiPluginsEnabled = computed(() => experimentalFlags.value['ui_plugins'] === true);
const builtinPluginDevCommands = computed<readonly SlashCommand[]>(() =>
  uiPluginsEnabled.value ? [{ name: '/plugin-dev', desc: 'commands.pluginDev.desc', noArgs: true }] : [],
);

const promptPredictionIdle = computed(() =>
  experimentalFlags.value['prompt_prediction'] === true &&
  promptPredictionHasTurn.value === true &&
  props.placeholderText === undefined &&
  !starting.value &&
  !isSecondary.value &&
  !running.value &&
  !goalMode.value &&
  !planArmed.value &&
  !planMode.value &&
  text.value.trim().length === 0 &&
  activeAttachmentEntries.value.length === 0
);
const promptPredictionSuggestion = computed(() => {
  const suggestion = promptPrediction.value ?? null;
  if (!promptPredictionIdle.value || suggestion === null || suggestion.sessionId !== sessionId.value) return undefined;
  return suggestion;
});
const promptPredictionText = computed(() => promptPredictionSuggestion.value?.text);
const promptPredictionPlaceholderActive = computed(
  () => !isMobile.value && (promptPredictionIdle.value || promptPredictionText.value !== undefined),
);
const promptPredictionPlaceholder = computed(() =>
  (!isMobile.value ? promptPredictionText.value : undefined) ?? placeholder.value,
);
const promptPredictionActionAvailable = computed(() => promptPredictionIdle.value);
const mobilePredictionHost = inject(MobilePredictionHostKey, undefined);
const mobilePredictionTarget = computed(() => mobilePredictionHost?.value ?? null);
const mobilePredictionDismissedId = ref<string | null>(null);
const mobilePredictionText = computed(() => {
  if (!isMobile.value) return undefined;
  const suggestion = promptPredictionSuggestion.value;
  if (suggestion === undefined || suggestion.predictionId === mobilePredictionDismissedId.value) return undefined;
  return suggestion.text;
});
const promptPredictionA11yId = useId();
const promptPredictionA11yText = computed(() => {
  if (isMobile.value) return '';
  const prediction = promptPredictionText.value;
  return prediction === undefined ? '' : t('composer.promptPredictionHint', { prediction });
});

const { text, editorRef, loadForEdit: loadTextForEdit, clearDraft, loadDraftAttachments, saveDraftAttachments, saveDraft, loadRestorableDraftSnapshot, saveDraftSnapshot } = useComposerDraft({
  sessionId: () => scopeId.value,
  onBeforeSessionSave: (sid) => {
    restoreBrowsingDraftForDeparture(sid);
    if (editor !== null && editorSessionScope === composerSessionScope(sid)) saveDraftSnapshot(sid, editor.getSnapshot());
  },
});

let inventoryReady = false;
const {
  attachmentEntries,
  inventoryState,
  activeEntries: activeAttachmentEntries,
  attachmentMentionCandidates,
  pillGate,
  scopeOf: attachmentScope,
  referenceName,
  bindAttachmentStore,
  releaseStore: releaseAttachmentStore,
  resetInventory,
  editorBindings,
  handleInventoryChange,
  watchForeignEntries,
  clearDraftAttachments,
  insertFileAttachments,
  insertFileAttachment,
  insertScreenshotAnnotation,
  adoptFileAttachment,
  adoptMediaAttachment,
  loadAttachmentsForEdit,
  restoreDraftEntries,
  stageEntries,
  takeStagedEntries,
  resetHistoryBrowse,
  rememberEntriesForHistory,
  takeEntriesForHistory,
  forgetEntriesForHistory,
  submitAssembly,
  rewriteForSubmit,
  preserveAttachmentPills,
  persistPillsForDeparture,
  canRecoverScreenshot,
  recoverScreenshot,
  remintPreviews,
} = useComposerAttachments({
  uploadImage,
  text,
  sessionId: () => sessionId.value,
  scopeId: () => scopeId.value,
  editor: () => editor,
  editorScope: () => editorSessionScope,
  inventoryReady: () => inventoryReady,
  isMobile: () => isMobile.value,
  mediaLabel: (kind) => t(kind === 'video' ? 'composer.attachmentVideo' : 'composer.attachmentImage'),
  draft: { loadDraftAttachments, saveDraftAttachments, loadRestorableDraftSnapshot, saveDraftSnapshot },
  resetHistoryBrowsing: () => history.resetBrowsing(),
  readScreenshotAsset: browserReferenceHost === null ? undefined : (id) => browserReferenceHost.readAsset(id),
});
const {
  activeMediaEntries,
  previewAttachmentImg,
  previewMedia,
  previewImages,
  previewIndex,
  openMediaAttachment,
  closeMediaAttachment,
  removeMediaAttachment,
  reorderMediaAttachment,
  mentionMediaAttachment,
} = useAttachmentPreview({ editor: () => editor, activeEntries: activeAttachmentEntries, inventoryState, referenceName });

let insertedPromptPredictionRevision: string | undefined;
watch(promptPredictionSuggestion, (suggestion) => {
  if (suggestion?.accepted !== true) return;
  const revision = `${suggestion.predictionId}:${String(suggestion.acceptedRevision)}`;
  if (insertedPromptPredictionRevision === revision) return;
  insertedPromptPredictionRevision = revision;
  loadTextForEdit(suggestion.text, { focus: !isMobile.value });
  handleInput();
});

const highlightCommands = computed(() =>
  buildSlashItems([], {
    towerEnabled: towerEnabled.value,
    extraBuiltins: isThread.value ? [] : [...(props.extraBuiltinCommands ?? []), ...builtinPluginDevCommands.value],
    builtins: props.builtinCommands,
  }),
);

const pendingCommandArgument = computed(() => {
  if (isSideChat.value || !mayStartWithSlashCommand(text.value)) return null;
  const match = analyzeLeadingSlashCommand(submitNormalizedText(text.value), highlightCommands.value);
  if (!match?.item.argHint) return null;
  const hasArgument = text.value.slice(match.argumentRange.start, match.argumentRange.end).trim() !== '';
  return hasArgument ? null : { command: match.item.name, hint: t(match.item.argHint) };
});

const commandArgumentPlaceholder = computed(() => pendingCommandArgument.value?.hint ?? '');

const commandArgumentDescription = computed(() => {
  const pending = pendingCommandArgument.value;
  return pending ? t('composer.commandArgumentHint', { command: pending.command, argument: pending.hint }) : '';
});

const commandArgumentDescriptionId = useId();

let restoringInputHistory = false;

function restoreBrowsingDraftForDeparture(sid: string | undefined): void {
  history.restoreDraft(sid);
  const entries = takeEntriesForHistory();
  if (entries === null) return;
  saveDraft(sid, text.value);
  saveDraftAttachments(sid, entries);
}

const editorHostRef = ref<HTMLElement | null>(null);
let editor: ComposerEditorApi | null = null;
let pendingDocumentSnapshot: ComposerDocumentSnapshot | undefined;
let editorSessionScope = composerSessionScope(scopeId.value);
let stopMentionSelectionSync: (() => void) | null = null;
let releaseLiveRegistration: (() => void) | null = null;

function refreshBrowserReferences(): void {
  if (editor === null) return;
  const snapshot = editor.getSnapshot();
  const captures = snapshot.browserCaptures ?? [];
  if (inventoryReady) browserReferenceHost?.syncMarkers(editor, captures);
  browserReferences.value = snapshot.browserReferences ?? [];
  browserCaptures.value = captures;
}

async function showBrowserReference(id: string, anchor?: HTMLElement): Promise<void> {
  const reference = browserReferences.value.find((entry) => entry.id === id);
  const capture = browserCaptures.value.find((entry) => entry.id === reference?.captureId);
  if (reference === undefined || capture === undefined) {
    pushWarning({ severity: 'warning', title: t('browserReference.missing') });
    return;
  }
  const originScope = attachmentScope();
  const originWorkspace = activeWorkspaceId.value;
  const ed = editor;
  const image = attachmentEntries.value.find((entry) => entry.attId === capture.screenshot?.attachmentId);
  const screenshotState = capture.screenshot === undefined ? undefined : image?.uploading ? 'uploading' : image?.fileId === undefined || image.error !== undefined ? 'failed' : undefined;
  const result = browserReferenceHost === null
    ? await browserDetails.open({ reference, capture, thumbnail: image?.thumbnailUrl, screenshotState, canRetry: image !== undefined && canRecoverScreenshot(originScope, image.attId) })
    : await browserReferenceHost.edit(reference, capture, image?.thumbnailUrl, false, screenshotState, browserReferenceAnchor(anchor));
  if (result === null || editor !== ed || originScope !== attachmentScope() || activeWorkspaceId.value !== originWorkspace) return;
  ed?.updateBrowserReference(id, result.comment, result.includeScreenshot);
  if (result.retryScreenshot && image !== undefined) await recoverScreenshot(image.attId, true);
  if (result.locate && browserReferenceHost !== null && !(await browserReferenceHost.locate(capture))) pushWarning({ severity: 'warning', title: t('browserReference.stale') });
}

async function acceptBrowserCapture(resource: BrowserCaptureResource, comment: string, bookmark: string, signal: AbortSignal, includeScreenshot = true): Promise<boolean> {
  const ed = editor;
  if (ed === null || signal.aborted) return false;
  const scope = attachmentScope();
  const capture = structuredClone(resource.capture);
  if (capture.screenshot !== undefined && resource.assetId === undefined) return false;
  if (!restoreBrowserCaptureBookmark(ed, bookmark, signal)) return false;
  if (resource.assetId !== undefined && capture.screenshot !== undefined) {
    const attId = newAttId();
    const entry: AttachmentEntry = {
      attId, key: `blob:${attId}`, kind: 'image', name: `browser-${resource.assetId}.png`, mediaType: 'image/png',
      size: resource.size, uploading: true, refCount: 0, purpose: 'browser-screenshot',
      browserAssetId: resource.assetId, thumbnailUrl: resource.thumbnail,
    };
    capture.screenshot.attachmentId = attId;
    composerAttachmentStore.upsert(scope, entry);
  }
  ed.insertBrowserReference(capture, { id: `br_${randomUUID()}`, captureId: capture.id, comment: comment || undefined, includeScreenshot: capture.target.kind === 'region' || includeScreenshot });
  ed.focus();
  return true;
}

let releaseBrowserTarget: (() => void) | undefined;

onMounted(() => {
  const host = editorHostRef.value;
  if (!host) return;
  editorSessionScope = attachmentScope();
  const initialEntries = bindAttachmentStore(scopeId.value);
  editor = createComposerEditor(host, {
    initialText: text.value,
    initialSnapshot: pendingDocumentSnapshot ?? loadRestorableDraftSnapshot(scopeId.value) ?? undefined,
    onChange: (value) => {
      text.value = value;
      if (!restoringInputHistory) handleInput();
    },
    onSnapshotChange: (snapshot) => {
      if (inventoryReady && editorSessionScope === attachmentScope()) saveDraftSnapshot(scopeId.value, snapshot);
    },
    onBrowserReferenceOpen: (id, anchor) => { void showBrowserReference(id, anchor); },
    onBrowserReferencesChange: refreshBrowserReferences,
    handleKeyDown: (e) => handleKeydown(e),
    onBlur: handleEditorBlur,
    onWorkModeDismiss: clearWorkMode,
    onCompositionStart: handleCompositionStart,
    onCompositionEnd: handleCompositionEnd,
    pastedTextMeta: (lineCount) => t('composer.pastedTextLines', { n: lineCount }, lineCount),
    resolveLinkTitle: resolveComposerLinkTitle,
    sessionLinks: {
      enabled: () => sessionMentionsAvailable.value,
      title: sessionLinkTitle,
      loadTitle: loadSessionLinkTitle,
    },
    recognizeSlashCommands: !isSideChat.value,
    slashCommands: highlightCommands.value,
    attachments: editorBindings(initialEntries),
  });
  inventoryReady = true;
  refreshBrowserReferences();
  releaseBrowserTarget = browserReferenceHost?.registerTarget({ editor: () => editor, accept: acceptBrowserCapture });
  handleInventoryChange(editor.getAttachmentInventory());
  editor.refreshAttachmentLabels();
  editor.setEditable(canEdit.value);
  editorRef.value = editor;
  stopMentionSelectionSync = startMentionSelectionSync(() => editorHostRef.value);

  watchEffect(() => {
    editor?.setWorkMode(
      workMode.value
        ? {
            mode: workMode.value,
            label: workMode.value === 'goal' ? t('status.goalLabel') : t('status.planLabel'),
            dismissLabel: t('status.workModeDismiss'),
          }
        : null,
    );
  });
  watchEffect(() => {
    editor?.setPlaceholder(commandArgumentPlaceholder.value || promptPredictionPlaceholder.value, {
      allowWhitespace: commandArgumentPlaceholder.value === '' && promptPredictionPlaceholderActive.value,
    });
  });

  function restoreSessionState(sid: string | undefined): void {
    if (!editor) return;
    inventoryReady = false;
    resetInventory();
    const scope = composerSessionScope(sid);
    const entries = bindAttachmentStore(sid);
    const snapshot = loadRestorableDraftSnapshot(sid);
    if (editor.restoreState(scope)) {
      const restored = editor.getText();
      if (restored !== text.value) text.value = restored;
    } else if (snapshot !== null) {
      editor.setSnapshot(snapshot);
    } else {
      editor.setText(text.value, { entries });
    }
    editorSessionScope = composerSessionScope(sid);
    inventoryReady = true;
    refreshBrowserReferences();
    handleInventoryChange(editor.getAttachmentInventory());
    remintPreviews();
    releaseLiveRegistration?.();
    releaseLiveRegistration = registerLiveComposerEditor(scope, editor);
  }

  restoreSessionState(scopeId.value);
  if (firstPrompt.value && !sessionId.value && !isMobile.value) editor.focus();
  remintPreviews();
  adoptStoredDrafts();

  watch(
    () => scopeId.value,
    (newSid, oldSid) => {
      if (!editor || newSid === oldSid) return;
      const previousScope = composerSessionScope(oldSid);
      if (editorSessionScope === previousScope) {
        if (firstPrompt.value && firstPrompt.value.id === newSid && !oldSid) discardStashedEditorState(previousScope);
        else editor.stashState(previousScope);
      }
      restoreSessionState(newSid);
      adoptStoredDrafts();
    },
  );

  watch(text, (value) => {
    if (editor && value !== editor.getText()) {
      const staged = takeStagedEntries();
      const entries = staged !== null
        ? staged
        : history.isBrowsing()
          ? []
          : activeAttachmentEntries.value;
      editor.setText(value, { entries });
    }
  });

  watchForeignEntries();

  watch(canEdit, editable => editor?.setEditable(editable));

  watch(highlightCommands, (commands) => editor?.setSlashCommands(commands));

  watchEffect(() => {
    const dom = editor?.dom;
    if (!dom) return;
    dom.setAttribute('aria-label', t('composer.inputLabel'));
    dom.setAttribute('aria-placeholder', placeholderText(commandArgumentPlaceholder.value || promptPredictionPlaceholder.value));
    const descriptionIds = [
      commandArgumentDescription.value ? commandArgumentDescriptionId : '',
      promptPredictionA11yText.value ? promptPredictionA11yId : '',
    ].filter((id) => id !== '').join(' ');
    if (descriptionIds) dom.setAttribute('aria-describedby', descriptionIds);
    else dom.removeAttribute('aria-describedby');
    dom.setAttribute('aria-expanded', String(!!menuAriaControls.value));
    const controls = menuAriaControls.value;
    if (controls) dom.setAttribute('aria-controls', controls);
    else dom.removeAttribute('aria-controls');
    const activeDescendant = menuAriaActiveDescendant.value;
    if (activeDescendant) dom.setAttribute('aria-activedescendant', activeDescendant);
    else dom.removeAttribute('aria-activedescendant');
  });
});

onUnmounted(() => {
  releaseBrowserTarget?.();
  const liveScope = attachmentScope();
  if (editorSessionScope === liveScope) restoreBrowsingDraftForDeparture(scopeId.value);
  if (editor && editorSessionScope === liveScope) {
    if (text.value !== editor.getText()) {
      editor.setText(text.value, { entries: editor.getAttachmentEntries() });
    }
    editor.stashState(liveScope);
    saveDraftSnapshot(scopeId.value, editor.getSnapshot());
  }
  releaseLiveRegistration?.();
  releaseLiveRegistration = null;
  releaseAttachmentStore();
  stopMentionSelectionSync?.();
  editor?.destroy();
  editor = null;
  editorRef.value = null;
});

const expanded = ref(false);
function toggleExpand(): void {
  expanded.value = !expanded.value;
  void nextTick(() => {
    recomputeGrown();
    editor?.focus();
  });
}

function collapseAndRefit(): void {
  if (!expanded.value) return;
  expanded.value = false;
  void nextTick(recomputeGrown);
}

const RESTING_HEIGHT_FALLBACK_PX = 36;
function restingHeightPx(el: HTMLElement): number {
  if (typeof getComputedStyle === 'undefined') return RESTING_HEIGHT_FALLBACK_PX;
  const min = Number.parseFloat(getComputedStyle(el).minHeight);
  return Number.isFinite(min) && min > 0 ? min : RESTING_HEIGHT_FALLBACK_PX;
}
const isGrown = ref(false);
function recomputeGrown(): void {
  const el = editorHostRef.value;
  isGrown.value = !!el && el.scrollHeight > restingHeightPx(el);
}
watch(text, () => {
  void nextTick(recomputeGrown);
});
watch(locale, () => {
  editor?.refreshAttachmentLabels();
  if (slashOpen.value) updateSlashMenu();
});

const history = useInputHistory({
  text, editorRef, sessionId: () => scopeId.value,
  workspaceId: () => activeWorkspaceId.value ?? undefined,
  hasAttachments: () => activeAttachmentEntries.value.length > 0,
  getSnapshot: () => editor?.getSnapshot(),
  onRecall: (value, snapshot, sid) => {
    const ed = editor;
    const scope = composerSessionScope(sid);
    if (ed === null || editorSessionScope !== scope) return;
    restoringInputHistory = true;
    try {
      if (snapshot === undefined) ed.setText(value, { entries: [] });
      else {
        composerAttachmentStore.load(scope, snapshot.attachments);
        ed.setSnapshot(snapshot);
      }
      if (scope === attachmentScope()) remintPreviews();
    } finally {
      restoringInputHistory = false;
    }
  },
});

function armPlanMode(): void {
  if (planOn.value) return;
  if (goalMode.value) toggleGoalMode();
  togglePlanMode();
}
function armGoalMode(): void {
  if (goalActive.value) {
    emit('focusGoal');
    return;
  }
  if (goalMode.value) return;
  if (planOn.value) togglePlanMode();
  toggleGoalMode();
}

function insertMentionEntry(entry: MentionEntry, range: { start: number; end: number }): void {
  if (entry.kind === 'browser') {
    const capture = browserCaptures.value.find((candidate) => candidate.id === entry.captureId);
    if (capture !== undefined) editor?.insertBrowserReference(capture, browserMentionReference(capture.id, browserReferences.value, `br_${randomUUID()}`), range);
    return;
  }
  if (entry.kind === 'attachment') {
    editor?.insertAttachment(
      {
        attId: entry.attId,
        name: entry.name,
        kind: entry.attachmentKind,
      },
      range,
    );
    return;
  }
  editor?.insertMention(
    entry.kind === 'skill'
      ? { kind: 'skill', name: entry.name, path: entry.path }
      : { kind: entry.kind, name: entry.name, path: entry.path },
    range,
  );
}

const { inlineSlashTrigger } = useInlineSlashTrigger();
const {
  pluginDevMode,
  togglePluginDevMode,
  slashCommands: pluginSlashCommands,
  mentionSources: pluginMentionSources,
  findSlashCommand: findUiPluginSlashCommand,
  runSlashCommand: runPluginSlashCommand,
  searchMentionSource: searchPluginMentionSource,
} = useUiPlugins();

function findPluginSlashCommand(cmd: string): ReturnType<typeof findUiPluginSlashCommand> {
  return isThread.value ? undefined : findUiPluginSlashCommand(cmd);
}

const mergedExtraBuiltinCommands = computed<readonly SlashCommand[]>(() =>
  isThread.value
    ? []
    : [
        ...(props.extraBuiltinCommands ?? []),
        ...builtinPluginDevCommands.value,
        ...pluginSlashCommands.value,
      ],
);

const {
  open: slashOpen,
  items: slashItems,
  ranges: slashRanges,
  active: slashActive,
  query: slashQuery,
  update: updateSlashMenu,
  syncCaret: syncSlashCaret,
  close: closeSlashMenu,
  dismiss: dismissSlashMenu,
  primeInline: primeInlineSlashMenu,
  select: selectSlashCommand,
  complete: completeSlashCommand,
  getToken: getSlashToken,
} = useSlashMenu({
  text,
  editorRef,
  skills: () => skills.value,
  currentDir: () => status.value.cwd || visibleWorkspace.value?.root,
  inlineSlashEnabled: () => inlineSlashTrigger.value,
  insertSkillMention: insertMentionEntry,
  replaceText: (value, range) => editor?.replaceTextRange(range, value),
  extraBuiltins: () => mergedExtraBuiltinCommands.value,
  builtins: () => props.builtinCommands,
  beforeExecute: (cmd) =>
    findPluginSlashCommand(cmd) !== undefined ||
    props.sessionSubmitBlockedReason === undefined ||
    !commandNeedsProjectTrust(cmd),
  emitCommand: (cmd) => {
    if (findPluginSlashCommand(cmd) !== undefined) {
      void runPluginSlashCommand(cmd).catch((error: unknown) => {
        pushWarning({
          severity: 'warning',
          title: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    if (cmd === '/plan') {
      armPlanMode();
      return;
    }
    if (cmd === '/goal') {
      armGoalMode();
      return;
    }
    if (cmd === '/swarm') {
      if (!swarmOn.value) void toggleSwarmMode();
      return;
    }
    if (cmd === '/tower') {
      void toggleTowerMode();
      return;
    }
    if (cmd === '/plugin-dev') {
      togglePluginDevMode();
      return;
    }
    emit('command', { cmd, attachments: [] });
  },
  historyPush: (entry) => history.push(entry),
  clearDraft,
  towerEnabled: () => towerEnabled.value,
  resolveDesc: (item) => (item.isSkill ? item.desc : t(item.desc)),
});

const menuAriaControls = computed(() => {
  if (slashOpen.value) return 'composer-slash-menu';
  if (mentionOpen.value) return 'composer-mention-menu';
  return undefined;
});
const menuAriaActiveDescendant = computed(() => {
  if (slashOpen.value && slashItems.value.length > 0) return `composer-slash-option-${slashActive.value}`;
  if (mentionOpen.value && mentionItems.value.length > 0) return `composer-mention-option-${mentionActive.value}`;
  return undefined;
});

const {
  open: mentionOpen,
  items: mentionItems,
  active: mentionActive,
  loading: mentionLoading,
  query: mentionQuery,
  sessionMenuOpen: mentionSessionMenuOpen,
  pluginSubmenuSource: mentionPluginSubmenu,
  submenuOpen: mentionSubmenuOpen,
  update: updateMentionMenu,
  close: closeMentionMenu,
  dismiss: dismissMentionMenu,
  select: selectMentionItem,
  complete: completeMentionItem,
  navigate: mentionNavigate,
  leaveSessionMenu: leaveMentionSessionMenu,
  getToken: getMentionToken,
} = useMentionMenu({
  text,
  editorRef,
  searchFiles: () => searchFiles,
  skills: () => skills.value,
  sessions: () => sessionMentionCandidates.value,
  threads: () => props.threadMentions ?? [],
  searchSessions: searchSessionMentions,
  pluginSources: () => pluginMentionSources.value,
  searchPluginSource: searchPluginMentionSource,
  attachments: () => attachmentMentionCandidates.value,
  browsers: () => browserCaptures.value.map((capture) => ({
    captureId: capture.id, label: capture.label, title: capture.page.title, url: capture.page.url,
    thumbnail: attachmentEntries.value.find((entry) => entry.attId === capture.screenshot?.attachmentId)?.thumbnailUrl,
  })),
  insertMention: insertMentionEntry,
  completeMention: (completion, range) => {
    editor?.replaceTextRange(range, completion, { focus: !(isMobile.value && mentionOpen.value) });
    if (isMobile.value && mentionOpen.value) {
      mentionSearchRef.value?.focus();
    }
  },
});

const mentionSubmenuTitle = computed(() =>
  mentionPluginSubmenu.value?.title ??
  (mentionSessionMenuOpen.value ? t('mention.sessions') : undefined),
);

const slashSheetQuery = computed<string>({
  get: () => slashQuery.value,
  set: (v) => {
    const token = getSlashToken();
    if (token !== null && editor) {
      editor.replaceTextRange({ start: token.start, end: token.end }, `/${v}`, { focus: false });
      return;
    }
    text.value = `/${v}`;
    updateSlashMenu();
  },
});
const mentionSheetQuery = computed<string>({
  get: () => mentionQuery.value,
  set: (v) => {
    const range = getMentionToken();
    if (range !== null && editor) {
      editor.replaceTextRange({ start: range.start, end: range.end }, `@${v}`, { focus: false });
      return;
    }
    text.value = `@${v}`;
    updateMentionMenu();
  },
});
const slashSearchRef = ref<InstanceType<typeof Input> | null>(null);
const mentionSearchRef = ref<InstanceType<typeof Input> | null>(null);
let skipNextMobileMenuSearchFocus = false;
watch(slashOpen, (open) => {
  if (open && isMobile.value) {
    if (skipNextMobileMenuSearchFocus) {
      skipNextMobileMenuSearchFocus = false;
    } else {
      void nextTick(() => slashSearchRef.value?.focus());
    }
  }
});
watch(mentionOpen, (open) => {
  if (open && isMobile.value) {
    if (skipNextMobileMenuSearchFocus) {
      skipNextMobileMenuSearchFocus = false;
    } else {
      void nextTick(() => mentionSearchRef.value?.focus());
    }
  }
});
function onSlashSheetClose(): void {
  closeSlashMenu();
}
function onMentionSheetClose(): void {
  closeMentionMenu();
}
const slashMenuRef = ref<InstanceType<typeof SlashMenu> | null>(null);
const mentionMenuRef = ref<InstanceType<typeof MentionMenu> | null>(null);
const slashMenuEl = computed(() => slashMenuRef.value?.el ?? null);
const mentionMenuEl = computed(() => mentionMenuRef.value?.el ?? null);
trackMenuSurface(slashOpen, slashMenuEl);
trackMenuSurface(mentionOpen, mentionMenuEl);

function onTokenMenuOutsidePointerDown(e: PointerEvent): void {
  const target = e.target as Node;
  const inside = [editorHostRef.value, slashMenuEl.value, mentionMenuEl.value].some((el) => el?.contains(target) === true);
  if (inside) return;
  closeSlashMenu();
  closeMentionMenu();
}

function onEditorSelectionChange(): void {
  syncSlashCaret();
}

watch(
  () => !isMobile.value && slashOpen.value,
  (open) => {
    if (open) document.addEventListener('selectionchange', onEditorSelectionChange);
    else document.removeEventListener('selectionchange', onEditorSelectionChange);
  },
);

watch(
  () => !isMobile.value && (slashOpen.value || mentionOpen.value),
  (open) => {
    if (open) document.addEventListener('pointerdown', onTokenMenuOutsidePointerDown, true);
    else document.removeEventListener('pointerdown', onTokenMenuOutsidePointerDown, true);
  },
);

onUnmounted(() => {
  document.removeEventListener('pointerdown', onTokenMenuOutsidePointerDown, true);
  document.removeEventListener('selectionchange', onEditorSelectionChange);
});

watch(() => scopeId.value, () => {
  expanded.value = false;
  closeSlashMenu();
  closeMentionMenu();
});

function handleEditorBlur(): void {
  if (isMobile.value && (slashOpen.value || mentionOpen.value)) return;
  closeSlashMenu();
  closeMentionMenu();
}

function handleInput(): void {
  resetHistoryBrowse();
  if (!isSideChat.value) {
    handlePromptPredictionInput();
    updateSlashMenu();
    updateMentionMenu();
  }
  if (slashOpen.value || mentionOpen.value || toolbar.value?.addMenuOpen === true) closeAddMenu();
}

function insertFolderPaths(paths: string[]): void {
  const ed = editor;
  resetHistoryBrowse();
  if (!ed) return;
  if (visibleWorkspace.value?.hostId !== undefined) {
    pushWarning({ severity: 'warning', title: t('composer.localFolderOnRemote') });
    return;
  }
  let firstPos: number | undefined =
    document.activeElement === ed.dom ? (ed.selectionStart ?? undefined) : ed.getText().length;
  for (const path of paths) {
    const plan = planFolderAttachment(attachmentEntries.value, path);
    ed.insertAttachment({ attId: plan.attId, name: plan.name, kind: 'folder' }, firstPos);
    firstPos = undefined;
    if (plan.entry) ed.upsertAttachmentEntry(plan.entry);
  }
  closeSlashMenu();
  closeMentionMenu();
}

function insertPathMention(path: string, kind: 'file' | 'folder'): void {
  const ed = editor;
  resetHistoryBrowse();
  if (!ed) return;
  const pos = document.activeElement === ed.dom ? (ed.selectionStart ?? ed.getText().length) : ed.getText().length;
  ed.insertMention({ kind, name: basename(path) || path, path }, { start: pos, end: pos });
  closeSlashMenu();
  closeMentionMenu();
  ed.focus({ preventScroll: true });
}

const {
  fileInputRef,
  isDragOver,
  openFilePicker,
  addFiles,
  handleFileInputChange,
  handleDragOver,
  handleDragLeave,
  handleDrop,
  adoptStoredDrafts,
} = useAttachmentUpload({
  uploadImage: () => uploadImage,
  sessionId: () => scopeId.value,
  windowDrop: () => !isSideChat.value,
  dropSurfaceVisible: () => (editorHostRef.value?.closest('.composer')?.getClientRects().length ?? 0) > 0,
  insertFolderPaths,
  insertFileAttachment,
  insertFileAttachments,
  adoptFileAttachment,
  adoptMediaAttachment,
  pasteTarget: () => {
    const active = document.activeElement;
    if (active === editor?.dom) return 'editor';
    const composer = editorHostRef.value?.closest('.composer');
    return active instanceof Node && composer?.contains(active) ? 'composer' : 'ignore';
  },
});

void fileInputRef;

onMounted(() => {
  if (text.value) {
    void nextTick(recomputeGrown);
  }
});

onUnmounted(() => {
  clearCompositionEndTimer();
});

function focus(): void {
  editor?.focus({ preventScroll: true });
}

function insertQuote(quote: string, comment?: string, source?: string): void {
  editor?.insertQuote({ text: quote, ...(source !== undefined && source.length > 0 ? { source } : {}) }, comment);
}

function loadForEdit(value: string, snapshot?: ComposerDocumentSnapshot): void {
  discardStashedEditorState(attachmentScope());
  if (snapshot === undefined) {
    loadTextForEdit(value);
    return;
  }
  composerAttachmentStore.load(attachmentScope(), snapshot.attachments);
  if (editor === null) {
    pendingDocumentSnapshot = snapshot;
    loadTextForEdit(docToText(composerSnapshotDocument(snapshot)));
    saveDraftSnapshot(scopeId.value, snapshot);
    return;
  }
  editor.setSnapshot(snapshot);
  remintPreviews();
  void nextTick(() => editor?.focus());
}

function passHostGate(): boolean {
  if (props.beforeSubmit !== undefined && props.beforeSubmit() === false) return false;
  if (hostSetupId.value !== undefined) {
    openHostSetup();
    return false;
  }
  return true;
}

function enterMode(mode: 'plan' | 'goal' | 'swarm' | 'tower'): void {
  if (mode === 'plan') armPlanMode();
  else if (mode === 'goal') armGoalMode();
  else if (mode === 'swarm') {
    if (!swarmOn.value) void toggleSwarmMode();
  } else if (!towerOn.value) void toggleTowerMode();
}

const { currentSubmitDecision, isBlockedByProjectTrust, canSend } = useSubmitDecision({
  text,
  editor: () => editor,
  isSideChat: () => isSideChat.value,
  submitDisabled: () => waitingToSend.value || props.submitDisabled === true,
  sessionBlocked: () => props.sessionSubmitBlockedReason !== undefined,
  context: () => ({
    skills: skills.value,
    skillsLoaded: skillsLoaded.value,
    ...(isThread.value
      ? { working: false, running: false, queueLength: 0, goalMode: false, towerEnabled: false }
      : {
          working: working.value,
          running: running.value,
          queueLength: queued.value.length,
          goalMode: goalMode.value,
          towerEnabled: towerEnabled.value,
          extraBuiltins: [...(props.extraBuiltinCommands ?? []), ...builtinPluginDevCommands.value],
        }),
    builtins: props.builtinCommands,
  }),
  findPluginSlashCommand,
  pillGate,
  submitAssembly,
  rewriteForSubmit,
});
const { submitComposer, sendWhileRunning, clearAfterDispatch } = useComposerSubmit({
  text,
  editor: () => editor,
  isSideChat: () => isSideChat.value,
  running: () => running.value && props.answering !== true,
  skillsWhileRunning: () => isThread.value,
  sending: () => sending.value,
  blocked: () => waitingToSend.value,
  runningSendMode: () => runningSendMode.value,
  sessionBlocked: () => props.sessionSubmitBlockedReason !== undefined,
  deferReset: () => props.deferSubmitReset === true,
  beforeDispatch: passHostGate,
  resetEffects: { clearDraft, closeSlashMenu, closeMentionMenu, collapse: collapseAndRefit },
  pushHistory: (entry, snapshot) => history.push(entry, snapshot),
  notePredictionSubmit: handlePromptPredictionSubmit,
  noteDefaultRunningSteerTriggered,
  enterMode,
  togglePluginDevMode,
  findPluginSlashCommand,
  runPluginSlashCommand,
  pushWarning,
  invalidCommandMessage: (cmd) => t('composer.noArgCommand', { cmd }),
  unknownSkillMessage: (cmd) => t('composer.unknownSkillCommand', { cmd }),
  needsIdleMessage: (cmd) => t('composer.commandNeedsIdle', { cmd }),
  dispatch: {
    submit: (payload) => emit('submit', payload),
    steer: (payload) => emit('steer', payload),
    command: (payload) => emit('command', payload),
  },
  activeEntries: activeAttachmentEntries,
  clearDraftAttachments,
  forgetEntriesForHistory,
  persistPillsForDeparture,
  preserveAttachmentPills,
  currentSubmitDecision,
  isBlockedByProjectTrust,
});

let isComposingText = false;
let compositionEndTimer: ReturnType<typeof setTimeout> | null = null;

function clearCompositionEndTimer(): void {
  if (compositionEndTimer !== null) {
    clearTimeout(compositionEndTimer);
    compositionEndTimer = null;
  }
}

let composingFirst: string | undefined;
function finishFirstComposition(): void {
  if (composingFirst) setFirstPromptComposition(composingFirst, false);
  composingFirst = undefined;
}

onUnmounted(finishFirstComposition);

function handleCompositionStart(): void {
  composingFirst = firstPrompt.value?.id;
  if (composingFirst) setFirstPromptComposition(composingFirst, true);
  clearCompositionEndTimer();
  isComposingText = true;
}

function handleCompositionEnd(): void {
  clearCompositionEndTimer();
  compositionEndTimer = setTimeout(() => {
    compositionEndTimer = null;
    isComposingText = false;
    finishFirstComposition();
  }, 0);
}

function isComposingKeyEvent(e: KeyboardEvent): boolean {
  return isComposingText || e.isComposing || e.keyCode === 229;
}

function acceptPromptPrediction(key: 'tab' | 'right'): boolean {
  if (!promptPredictionActionAvailable.value) return false;
  const prediction = acceptPrediction(key);
  return prediction !== null || (promptPredictionPending.value ?? null) !== null;
}

function dismissMobilePrediction(): void {
  const suggestion = promptPredictionSuggestion.value;
  if (suggestion !== undefined) mobilePredictionDismissedId.value = suggestion.predictionId;
}

function applyMobilePrediction(): void {
  const suggestion = promptPredictionSuggestion.value;
  if (!isMobile.value || suggestion === undefined) return;
  mobilePredictionDismissedId.value = suggestion.predictionId;
  acceptPromptPrediction('tab');
}

function handleKeydown(e: KeyboardEvent): boolean {
  if (isComposingKeyEvent(e)) return false;

  if (workMode.value && e.key === 'Backspace' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    const sel = editorRef.value;
    if (sel?.selectionStart === 0 && sel.selectionEnd === 0) {
      e.preventDefault();
      clearWorkMode();
      return true;
    }
  }

  if (e.key === 'Escape') {
    if (toolbar.value?.closeTopMenu() === true) {
      e.preventDefault();
      return true;
    }
  }

  if (slashOpen.value) {
    if (e.key === 'Escape') {
      e.preventDefault();
      dismissSlashMenu();
      return true;
    }
    if (e.key === 'Tab' && slashItems.value.length === 0) {
      closeSlashMenu();
      return false;
    }
  }
  if (slashOpen.value && slashItems.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      slashActive.value = (slashActive.value + 1) % slashItems.value.length;
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      slashActive.value = (slashActive.value - 1 + slashItems.value.length) % slashItems.value.length;
      return true;
    }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      const item = slashItems.value[slashActive.value];
      if (item) selectSlashCommand(item);
      return true;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const item = slashItems.value[slashActive.value];
      if (item) completeSlashCommand(item);
      return true;
    }
  }

  if (mentionOpen.value) {
    if (e.key === 'Escape') {
      e.preventDefault();
      dismissMentionMenu();
      return true;
    }
    if (e.key === 'Backspace' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && mentionSubmenuOpen.value && getMentionToken()?.token === '') {
      e.preventDefault();
      leaveMentionSessionMenu();
      return true;
    }
    if (e.key === 'Tab' && mentionItems.value.length === 0) {
      closeMentionMenu();
      return false;
    }
    if (e.key === 'Enter' && mentionItems.value.length === 0 && mentionLoading.value) {
      e.preventDefault();
      return true;
    }
    if (mentionItems.value.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        mentionNavigate((mentionActive.value + 1) % mentionItems.value.length);
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        mentionNavigate((mentionActive.value - 1 + mentionItems.value.length) % mentionItems.value.length);
        return true;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const item = mentionItems.value[mentionActive.value];
        if (item) selectMentionItem(item);
        return true;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const item = mentionItems.value[mentionActive.value];
        if (item) completeMentionItem(item);
        return true;
      }
    }
  }

  if (
    (e.key === 'Tab' || e.key === 'ArrowRight') &&
    !e.shiftKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    acceptPromptPrediction(e.key === 'Tab' ? 'tab' : 'right')
  ) {
    e.preventDefault();
    return true;
  }

  if (e.key === 's' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    if (!isSideChat.value && !e.repeat && running.value) {
      const head = queued.value.find((item) => item.sending !== true);
      if (head !== undefined) emit('steerQueued', head.id);
      else sendWhileRunning('steer');
    }
    return true;
  }

  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && running.value && !isSideChat.value) {
    e.preventDefault();
    if (!e.repeat) {
      if (runningSendMode.value === 'steer') sendWhileRunning('queue');
      else sendWhileRunning('steer');
    }
    return true;
  }

  const slashMenuBlocking = slashOpen.value && slashItems.value.length > 0;
  if (!expanded.value && !slashMenuBlocking && !mentionOpen.value && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    const browsing = history.isBrowsing();
    if (e.key === 'ArrowUp' && history.canRecallOlder()) {
      e.preventDefault();
      if (!browsing) {
        rememberEntriesForHistory();
      }
      history.recallOlder();
      closeSlashMenu();
      return true;
    }
    if (e.key === 'ArrowDown' && browsing) {
      e.preventDefault();
      history.recallNewer();
      closeSlashMenu();
      if (!history.isBrowsing()) {
        const snapshot = takeEntriesForHistory();
        if (snapshot !== null && snapshot.length > 0) {
          stageEntries(snapshot);
          void nextTick(remintPreviews);
        }
      }
      return true;
    }
  }

  const keyCtx = { expanded: expanded.value };
  const newlineBinding = resolveComposerBinding('newline', keyCtx);
  if (newlineBinding !== null && newlineBinding.matches(e)) {
    e.preventDefault();
    insertNewlineAtCaret();
    return true;
  }
  const sendBinding = resolveComposerBinding('send', keyCtx);
  if (sendBinding !== null && sendBinding.matches(e)) {
    e.preventDefault();
    submitComposer();
    return true;
  }
  const swallowBinding = resolveComposerBinding('swallow', keyCtx);
  if (swallowBinding !== null && swallowBinding.matches(e)) {
    e.preventDefault();
    return true;
  }
  return false;
}

function insertNewlineAtCaret(): void {
  if (!editor) {
    text.value += '\n';
    handleInput();
    return;
  }
  editor.insertNewlineAtCaret();
}

const hasUpload = computed(() => !!uploadImage);

const toolbar = ref<InstanceType<typeof ComposerToolbar> | null>(null);
const addMenu = ref<InstanceType<typeof ComposerAddMenu> | null>(null);

const addMenuProps = computed(() => ({
  open: toolbar.value?.addMenuOpen === true,
  hasUpload: hasUpload.value,
  canCaptureScreenshot: props.onCaptureScreenshot !== undefined,
  canConfigureShortcut: props.onConfigureScreenshotShortcut !== undefined,
  shortcutKeys: props.screenshotShortcutKeys,
  shortcutUnavailable: props.screenshotShortcutUnavailable,
  shortcutFailureReason: props.screenshotShortcutFailureReason,
  modes: offeredModes.value,
}));

function closeAddMenu(): void {
  toolbar.value?.closeAddMenu();
}

function dismissAddMenu(): void {
  closeAddMenu();
  focus();
}

function closeTokenMenus(): void {
  closeSlashMenu();
  closeMentionMenu();
}

function onContextUsageOpened(): void {
  slashOpen.value = false;
  closeMentionMenu();
}

function compactContext(): void {
  emit('command', { cmd: '/compact', attachments: [], preserveDraft: true });
}

const anyPopupOpen = computed(
  () =>
    toolbar.value?.anyMenuOpen === true ||
    slashOpen.value ||
    mentionOpen.value,
);

function closeOverlays(): void {
  closeSlashMenu();
  closeMentionMenu();
  toolbar.value?.closeMenus();
  closeMediaAttachment();
  browserDetails.close();
}

const isEmpty = () => text.value.trim().length === 0 && activeAttachmentEntries.value.length === 0;
const ownsFocus = (target: EventTarget | null) => target instanceof Node && editorHostRef.value?.contains(target) === true;

function restoreFirstInput(first: FirstPrompt, field: 'original' | 'followUp'): void {
  const saved = first[field];
  if (!saved || !editor || firstPrompt.value || !isEmpty() || editor.getText() || !firstPrompts.value.includes(first)) return;
  loadForEdit(saved.text, saved.snapshot);
  if (saved.snapshot) saveDraftSnapshot(scopeId.value, saved.snapshot);
  else saveDraft(scopeId.value, saved.text);
  const copied = saved.snapshot
    ? JSON.stringify(loadRestorableDraftSnapshot(scopeId.value)) === JSON.stringify(saved.snapshot)
    : safeGetString(draftStorageKey(scopeId.value)) === saved.text;
  if (copied) takeFirstDraft(first, field);
  else first.storageError = true;
}

function restoreAfterFirst(): void {
  if (firstPrompt.value || !editor) return;
  for (const item of firstPrompts.value) {
    if (item.entry === undefined || item.status === 'pending') continue;
    if (sessionId.value ? item.session !== sessionId.value : item.entry !== promptStore().draftEntryNonce) continue;
    item.entry = undefined;
    if (item.followUp) restoreFirstInput(item, 'followUp');
    else if (item.status === 'failed') restoreFirstInput(item, 'original');
  }
}

onMounted(restoreAfterFirst);
watch(firstPrompts, restoreAfterFirst, { flush: 'post' });
watch(firstPrompt, restoreAfterFirst, { flush: 'post' });

function rememberInHistory(text: string, snapshot?: ComposerDocumentSnapshot): void {
  history.push(text, snapshot);
}

function fillDraft(value: string, mode: 'replace' | 'append' = 'replace'): void {
  const next =
    mode === 'append' && text.value.length > 0
      ? `${text.value}${text.value.endsWith(' ') || text.value.endsWith('\n') ? '' : ' '}${value}`
      : value;
  loadForEdit(next);
}

defineExpose({ loadForEdit, fillDraft, rememberInHistory, insertQuote, insertScreenshotAnnotation, insertPathMention, addFiles, loadAttachmentsForEdit, restoreDraftEntries, focus, openModelMenu: (targetSid?: string) => { toolbar.value?.openModelMenu(targetSid); }, closeOverlays, anyPopupOpen, isEmpty, ownsFocus, clearAfterDispatch });

function onAddFiles(): void {
  if (isMobile.value && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  closeAddMenu();
  openFilePicker();
}

function onAddScreenshot(): void {
  closeAddMenu();
  props.onCaptureScreenshot?.();
}

function onConfigureScreenshotShortcut(): void {
  closeAddMenu();
  props.onConfigureScreenshotShortcut?.();
}

function primeComposerToken(token: '/' | '@'): void {
  closeAddMenu();
  skipNextMobileMenuSearchFocus = true;
  const ed = editor;
  if (!ed) {
    text.value = token;
    void nextTick(() => {
      const end = text.value.length;
      editorRef.value?.setSelectionRange(end, end);
      if (token === '/') updateSlashMenu();
      else updateMentionMenu();
    });
    return;
  }
  const start = ed.selectionStart ?? text.value.length;
  const end = ed.selectionEnd ?? start;
  const before = start > 0 ? text.value[start - 1] : undefined;
  const prefix = before !== undefined && !/\s/.test(before) ? ' ' : '';
  ed.replaceTextRange({ start, end }, `${prefix}${token}`, { focus: false });
  void nextTick(() => {
    if (!isMobile.value) ed.focus();
  });
}
function onAddSlashMenu(): void {
  primeInlineSlashMenu();
  primeComposerToken('/');
}
function onAddMentionMenu(): void {
  primeComposerToken('@');
}

function onAddGoalMode(): void {
  closeAddMenu();
  if (!goalMode.value) armGoalMode();
}

function onAddPlanMode(): void {
  closeAddMenu();
  if (!planOn.value) armPlanMode();
}

function onAddSwarmMode(): void {
  closeAddMenu();
  if (!swarmOn.value) void toggleSwarmMode();
}

function onAddTowerMode(): void {
  closeAddMenu();
  if (!towerOn.value) void toggleTowerMode();
}

function onAddPluginDevMode(): void {
  closeAddMenu();
  if (!pluginDevOn.value) togglePluginDevMode();
}

const addActions: Record<AddMenuItemId, () => void> = {
  files: onAddFiles,
  screenshot: onAddScreenshot,
  slash: onAddSlashMenu,
  mention: onAddMentionMenu,
  goal: onAddGoalMode,
  plan: onAddPlanMode,
  swarm: onAddSwarmMode,
  tower: onAddTowerMode,
  'plugin-dev': onAddPluginDevMode,
};

function pickAddItem(id: AddMenuItemId): void {
  addActions[id]();
  if (isMobile.value && id === 'files') return;
  focus();
}

const planOn = computed(() => planArmed.value === true || planMode.value === true);
const swarmOn = computed(() => swarmMode.value === true);
const towerOn = computed(() => towerMode.value === true);
const pluginDevOn = computed(() => pluginDevMode.value === true);
const goalStatus = computed(() => goal.value?.status ?? activationBadges.value?.goal?.status ?? null);
const goalActive = computed(() => goalStatus.value !== null && goalStatus.value !== 'complete');

const workMode = computed<'plan' | 'goal' | null>(() =>
  isSideChat.value
    ? null
    : goalMode.value && offeredModes.value.includes('goal')
      ? 'goal'
      : planArmed.value && offeredModes.value.includes('plan') ? 'plan' : null,
);
function clearWorkMode(): void {
  if (workMode.value === 'goal') toggleGoalMode();
  else if (workMode.value === 'plan') togglePlanMode();
}

const hostSetupId = computed(() => {
  const hostId = visibleWorkspace.value?.hostId;
  if (hostId === undefined || hostsStore().displayState(hostId) !== 'ready') return undefined;
  return hostsStore().needsLogin(hostId) ? hostId : undefined;
});

function openHostSetup(): void {
  const hostId = hostSetupId.value;
  if (hostId !== undefined) openHostSettings(hostId);
}
</script>

<template>
  <div
    class="composer"
    :class="{ 'drag-over': isDragOver, expanded }"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
  >
    <FirstPromptNotice
      v-for="item in firstPrompts"
      :key="item.id"
      :item="item"
      :can-restore="!firstPrompt && isEmpty()"
      @restore="restoreFirstInput(item, $event)"
      @dismiss="takeFirstDraft(item, $event)"
    />
    <BrowserReferenceDetails :state="browserDetails.state.value" @resolve="browserDetails.finish" />
    <MediaLightbox
      v-if="previewMedia"
      :media="previewMedia"
      :origin-img="previewAttachmentImg"
      :images="previewImages"
      :index="previewIndex"
      @close="closeMediaAttachment"
    />
    <div v-if="runningSendTipVisible && !isSecondary" class="composer-tip" role="status">
      <Icon name="info" size="sm" class="composer-tip-icon" aria-hidden="true" />
      <span class="composer-tip-text">{{ t('composer.runningSteerTipLead') }}<button type="button" class="composer-tip-link" @click="openRunningSendSettings">{{ t('composer.runningSteerTipSettings') }}</button>{{ t('composer.runningSteerTipTail') }}</span>
      <IconButton
        class="composer-tip-close"
        size="sm"
        :label="t('composer.runningSteerTipDismiss')"
        :tooltip="t('composer.runningSteerTipDismiss')"
        @click="dismissRunningSendTip"
      >
        <Icon name="close" size="sm" />
      </IconButton>
    </div>
    <Teleport :to="mobilePredictionTarget" :disabled="mobilePredictionTarget === null">
      <button
        v-if="mobilePredictionText !== undefined"
        type="button"
        class="m-pred-chip"
        :aria-label="t('composer.promptPredictionChipLabel', { prediction: mobilePredictionText })"
        @mousedown.prevent
        @click="applyMobilePrediction"
      >
        <Icon name="sparkling" size="md" class="m-pred-spark" aria-hidden="true" />
        <span class="m-pred-text">{{ mobilePredictionText }}</span>
        <Icon name="key-tab" size="md" class="m-pred-tab" aria-hidden="true" />
      </button>
    </Teleport>
    <div class="composer-card" :class="{ 'has-media': activeMediaEntries.length > 0 }">
      <ComposerMediaRail
        v-if="activeMediaEntries.length > 0"
        :entries="activeMediaEntries"
        @activate="openMediaAttachment"
        @mention="mentionMediaAttachment"
        @remove="removeMediaAttachment"
        @reorder="reorderMediaAttachment"
      />
      <div class="cin-wrap">
        <SlashMenu
          v-if="slashOpen && !isMobile"
          ref="slashMenuRef"
          :items="slashItems"
          :ranges="slashRanges"
          :active-index="slashActive"
          :query="slashQuery"
          @select="selectSlashCommand"
          @hover="slashActive = $event"
        />

        <MentionMenu
          v-if="mentionOpen && !isMobile"
          ref="mentionMenuRef"
          :items="mentionItems"
          :active-index="mentionActive"
          :loading="mentionLoading"
          :query="mentionQuery"
          :submenu-title="mentionSubmenuTitle"
          @select="selectMentionItem"
          @hover="mentionNavigate"
          @back="leaveMentionSessionMenu"
        />

        <ComposerAddMenu
          v-if="!isSecondary && !isMobile"
          ref="addMenu"
          v-bind="addMenuProps"
          @pick="pickAddItem"
          @close="closeAddMenu"
          @dismiss="dismissAddMenu"
          @configure-shortcut="onConfigureScreenshotShortcut"
        />

        <div class="input-row">
          <div
            ref="editorHostRef"
            class="ph"
            :data-empty="text.length === 0"
            :data-wm="workMode ? 'true' : 'false'"
            @focusin="dismissMobilePrediction"
          ></div>
          <span :id="commandArgumentDescriptionId" class="composer-sr-only" role="status">{{ commandArgumentDescription }}</span>
          <span :id="promptPredictionA11yId" class="composer-sr-only" role="status">{{ promptPredictionA11yText }}</span>
          <Tooltip :text="expanded ? t('composer.collapseTitle') : t('composer.expandTitle')">
          <button
            v-if="expanded || isGrown"
            class="expand-btn"
            type="button"
            :aria-label="expanded ? t('composer.collapseTitle') : t('composer.expandTitle')"
            @click="toggleExpand"
          >
            <Icon v-if="expanded" name="collapse" size="sm" />
            <Icon v-else name="expand" size="sm" />
          </button>
          </Tooltip>
        </div>
      </div>

      <input
        v-if="hasUpload"
        ref="fileInputRef"
        type="file"
        multiple
        class="file-input-hidden"
        @change="handleFileInputChange"
      />

      <ComposerToolbar
        ref="toolbar"
        :inert="composerStatusNote !== undefined || undefined"
        :is-side-chat="isSideChat"
        :thread="isThread ? props.thread : undefined"
        :modes="offeredModes"
        :permission-modes="props.permissionModes"
        :has-upload="hasUpload"
        :hide-context="props.hideContext"
        :host-setup-id="hostSetupId"
        :stop-button-visible="stopButtonVisible"
        :interrupt-armed="props.interruptArmed"
        :starting="waitingToSend"
        :can-send="canSend"
        :is-inside-add-menu="(target) => addMenu?.el?.contains(target) ?? false"
        @add-files="onAddFiles"
        @add-menu-opened="closeTokenMenus"
        @context-opened="onContextUsageOpened"
        @compact="compactContext"
        @host-setup="openHostSetup"
        @configure-model="emit('configureModel')"
        @login="emit('login')"
        @interrupt="emit('interrupt')"
        @select-permission="(mode) => emit('selectPermission', mode)"
        @select-model="(modelId, thinking) => emit('selectModel', modelId, thinking)"
        @send="submitComposer()"
      />

      <Transition name="trust-overlay">
        <div
          v-if="composerStatusNote"
          class="trust-overlay"
          role="status"
          :aria-label="sessionSubmitBlockedTooltip ?? composerStatusNote"
        >
          <div class="trust-overlay-pill">
            <Spinner size="sm" class="trust-overlay-spinner" />
            <span class="trust-overlay-text">{{ composerStatusNote }}</span>
          </div>
        </div>
      </Transition>
  </div>

  <!-- Optional footer (empty-session workspace picker) — a sibling of the
       card, so the attachment can tuck under the complete card shell. -->
  <div v-if="$slots.footer" class="composer-footer">
    <slot name="footer" />
  </div>
  <!-- Full-window drop target affordance: shown while files are dragged anywhere
       over the app (document-level listeners in useAttachmentUpload). Pure CSS
       show/hide — a Vue <Transition> can strand an invisible node when the drag
       ends before the enter transition starts. -->
  <div class="drop-overlay" :class="{ show: isDragOver }" aria-hidden="true">
    <div class="drop-card">
      <Icon name="file-plus" size="lg" />
      <span>{{ t('composer.dropToAttach') }}</span>
    </div>
  </div>

  <!-- Mobile menu sheets: the slash / mention / add popups as grab-handle
       bottom sheets (the inline popups' viewport clamp is unreliable under
       the iOS software keyboard). Teleported to <body> — the composer card's
       container-type would otherwise capture the sheet's fixed positioning.
       Each sheet's search box edits the same /token or @token as the
       composer's text, so filtering and selection semantics are shared. -->
  <Teleport to="body">
    <BottomSheet
      :model-value="isMobile && slashOpen"
      :title="t('composer.slashSheetTitle')"
      @update:model-value="onSlashSheetClose"
    >
      <div class="msheet-search">
        <Input
          ref="slashSearchRef"
          v-model="slashSheetQuery"
          :placeholder="t('composer.slashSearchPlaceholder')"
          autocomplete="off"
          spellcheck="false"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          :aria-expanded="!!menuAriaControls"
          :aria-controls="menuAriaControls"
          :aria-activedescendant="menuAriaActiveDescendant"
          @keydown="handleKeydown"
          @compositionstart="handleCompositionStart"
          @compositionend="handleCompositionEnd"
        />
      </div>
      <SlashMenu
        layout="sheet"
        :items="slashItems"
        :ranges="slashRanges"
        :active-index="slashActive"
        :query="slashSheetQuery"
        @select="selectSlashCommand"
        @hover="slashActive = $event"
      />
    </BottomSheet>
  </Teleport>
  <Teleport to="body">
    <BottomSheet
      :model-value="isMobile && mentionOpen"
      :title="t('composer.mentionSheetTitle')"
      @update:model-value="onMentionSheetClose"
    >
      <div class="msheet-search">
        <Input
          ref="mentionSearchRef"
          v-model="mentionSheetQuery"
          :placeholder="t('composer.mentionSearchPlaceholder')"
          autocomplete="off"
          spellcheck="false"
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          :aria-expanded="!!menuAriaControls"
          :aria-controls="menuAriaControls"
          :aria-activedescendant="menuAriaActiveDescendant"
          @keydown="handleKeydown"
          @compositionstart="handleCompositionStart"
          @compositionend="handleCompositionEnd"
        />
      </div>
      <MentionMenu
        layout="sheet"
        :items="mentionItems"
        :active-index="mentionActive"
        :loading="mentionLoading"
        :query="mentionQuery"
        :submenu-title="mentionSubmenuTitle"
        @select="selectMentionItem"
        @hover="mentionNavigate"
        @back="leaveMentionSessionMenu"
      />
    </BottomSheet>
  </Teleport>
  <ComposerAddMenu
    v-if="!isSecondary && isMobile"
    v-bind="addMenuProps"
    @pick="pickAddItem"
    @close="closeAddMenu"
    @dismiss="dismissAddMenu"
    @configure-shortcut="onConfigureScreenshotShortcut"
  />
</div>
</template>

<style scoped>
.composer {
  padding: 7px var(--dock-inline-right, 16px) 12px var(--dock-inline-left, 16px);
  background: transparent;
  transition: background 0.12s;
}

.composer.drag-over {
  background: var(--color-accent-soft);
}

.drop-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
}
.drop-card {
  padding: var(--space-4) var(--space-6);
}

.m-pred-chip {
  display: flex;
  align-items: center;
  width: fit-content;
  max-width: 100%;
  margin: var(--space-1) 0 var(--space-2) auto;
  padding: var(--space-2) var(--space-3);
  gap: var(--space-2);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 20px;
  color: var(--color-text);
  background: var(--color-surface-raised);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-xs);
  text-align: left;
  cursor: pointer;
  user-select: none;
}
.m-pred-chip:active {
  background: var(--color-surface);
}
.m-pred-spark {
  flex: none;
  color: var(--color-accent);
}
.m-pred-text {
  flex: 0 1 auto;
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: break-word;
}
.m-pred-tab {
  flex: none;
  color: var(--color-text-muted);
}
.composer-tip {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0 0 var(--space-2);
  padding: var(--space-1-5) var(--space-2) var(--space-1-5) var(--space-3);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
  animation: composer-tip-in var(--duration-base) var(--ease-out);
}
.composer-tip-icon {
  flex: none;
  color: var(--color-accent);
}
.composer-tip-text {
  flex: 1;
  min-width: 0;
}
.composer-tip-link {
  border: 0;
  padding: 0 2px;
  background: none;
  color: var(--color-accent);
  font: inherit;
  font-weight: var(--weight-medium);
  cursor: pointer;
}
.composer-tip-link:hover {
  color: var(--color-accent-hover);
  text-decoration: underline;
}
.composer-tip-link:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
  border-radius: var(--radius-xs);
}
.composer-tip-close {
  flex: none;
}
@keyframes composer-tip-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .composer-tip {
    animation: none;
  }
}

.composer-card {
  --composer-control-size: var(--space-8);
  --composer-send-size: var(--composer-control-size);
  --composer-control-inset: var(--space-2);
  --composer-valve-floor: 4em;
  --composer-valve-expand-margin: 3.4em;
  position: relative;
  border: var(--p-hairline) solid var(--color-composer-line);
  border-radius: var(--radius-composer);
  corner-shape: var(--corner-shape-composer);
  background: var(--color-composer-bg);
  box-shadow: var(--shadow-input);
  user-select: none;
  container-type: inline-size;
}
.composer-card::after {
  content: '';
  position: absolute;
  inset: 0;
  border: inherit;
  border-color: var(--color-composer-focus-line);
  border-radius: var(--radius-composer);
  corner-shape: var(--corner-shape-composer);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-slow) var(--ease-in-out);
}
.composer-card:focus-within::after {
  opacity: 1;
}

.file-input-hidden {
  display: none;
}

.cin-wrap {
  position: relative;
  padding: 14px 16px 8px;
}
.composer-card.has-media .cin-wrap {
  padding-top: var(--p-composer-media-inset);
}

.input-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.expand-btn {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  padding: 0;
  transition: background 0.12s, color 0.12s;
}

.expand-btn:hover {
  background: var(--panel2);
  color: var(--color-text);
}

.expand-btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.ph {
  --ph-leading: 1.5;
  --ph-line-height: calc(var(--content-font-size) * var(--ph-leading));
  color: var(--color-text-quaternary);
  caret-color: var(--color-text);
  position: relative;
  flex: 1;
  border: none;
  outline: none;
  font-family: var(--font-ui);
  font-size: var(--content-font-size);
  text-autospace: normal;
  background: transparent;
  min-height: 36px;
  max-height: calc(var(--app-height, 100dvh) / 4);
  overflow-y: auto;
  scrollbar-width: none;
  line-height: var(--ph-leading);
  margin-bottom: 6px;
  user-select: text;
}

.ph::-webkit-scrollbar {
  display: none;
}

.ph:not([data-empty='true']) {
  color: var(--color-text);
}

.ph :deep(.ProseMirror) {
  outline: none;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  min-height: inherit;
}

.ph :deep(.ProseMirror p) {
  margin: 0;
}

.ph :deep(.ProseMirror p:first-child) {
  text-indent: var(--wm-pill-inline-reserve, 0px);
  padding-top: var(--wm-pill-block-reserve, 0px);
}

.ph :deep(.mention-pill),
.ph :deep(.attachment-pill),
.ph :deep(.quote-pill) {
  text-indent: 0;
}

.ph :deep(.quote-pill) {
  box-sizing: border-box;
  max-width: 100%;
}

.ph :deep(img.ProseMirror-separator) {
  display: inline !important;
  border: none !important;
  margin: 0 !important;
}

.ph :deep(.ProseMirror-trailingBreak:not(:only-child)) {
  display: none;
}

.ph :deep(.mention-pill:not(.mention-missing).ProseMirror-selectednode),
.ph :deep(.attachment-pill:not(.attachment-missing):not(.attachment-error).ProseMirror-selectednode),
.ph :deep(.quote-pill.ProseMirror-selectednode) {
  color: var(--color-link-hover);
}

.composer-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.ph :deep(.composer-command-token) {
  color: var(--p-pill-fg);
}

.ph :deep(.composer-placeholder-overlay[data-command-argument='true']) {
  color: var(--color-text-faint);
}

.ph :deep(.composer-placeholder-overlay[data-command-argument='true'][data-needs-separator='true']) {
  margin-left: var(--space-1);
}

.ph :deep(.wm-pill) {
  --wm-pill-lane: inline;
  position: absolute;
  z-index: var(--z-raised);
  top: 0;
  left: 0;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  vertical-align: top;
  height: var(--ph-line-height);
  margin-left: calc(-1 * var(--space-05));
  margin-right: var(--space-1-5);
  padding: 0 calc((var(--ph-line-height) - var(--wm-x-size)) / 2) 0 var(--space-2);
  border: none;
  border-radius: var(--radius-full);
  background: var(--color-selected);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--ph-line-height);
  white-space: nowrap;
  user-select: none;
}

.ph :deep(.wm-icon) {
  display: inline-flex;
}

.ph :deep(.wm-x) {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--wm-x-size);
  height: var(--wm-x-size);
  padding: 0;
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: var(--motion-hover);
}
.ph :deep(.wm-x:hover) {
  background: var(--color-hover);
  color: var(--color-text);
}
.ph :deep(.wm-x:focus-visible) {
  outline: none;
  box-shadow: var(--p-focus-ring);
  background: var(--color-hover);
  color: var(--color-text);
}
.ph :deep(.wm-x)::before {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--wm-x-ring));
}

.ph[data-wm='true'] :deep(.ProseMirror) {
  padding-left: var(--space-05);
}

.ph :deep(.composer-placeholder-overlay) {
  position: absolute;
  z-index: 1;
  top: 0;
  left: 0;
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--color-text-faint);
  pointer-events: none;
  user-select: none;
}

.ph :deep(.composer-placeholder-overlay[hidden]) {
  display: none;
}

.ph :deep(.composer-placeholder-overlay kbd) {
  vertical-align: top;
  margin-top: max(0px, calc((var(--ph-line-height) - var(--kbd-height)) / 2));
}

@supports (text-box: trim-both cap alphabetic) {
  .ph :deep(.composer-placeholder-overlay kbd) {
    display: inline-block;
    padding-top: calc((var(--kbd-height) - 1cap) / 2 - var(--p-hairline));
    text-align: center;
    text-box: trim-both cap alphabetic;
  }
}

.composer.expanded .ph {
  min-height: calc(var(--app-height, 100dvh) * 0.7);
  max-height: calc(var(--app-height, 100dvh) * 0.7);
}

.msheet-search {
  padding: 0 var(--space-4) var(--space-2);
}

.trust-overlay {
  position: absolute;
  inset: 0;
  z-index: var(--z-raised);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-3);
  border-radius: inherit;
  corner-shape: inherit;
  background: color-mix(in srgb, var(--color-composer-bg) 60%, transparent);
  pointer-events: none;
  user-select: none;
}
.trust-overlay-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  max-width: 100%;
  min-height: var(--composer-control-size);
  padding: var(--space-1-5) var(--space-4);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-full);
  background: var(--color-surface-raised);
  box-shadow: var(--shadow-xs);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 1.4;
}
.trust-overlay-spinner {
  flex: none;
  color: var(--color-accent);
}
.trust-overlay-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trust-overlay-enter-active {
  transition: opacity var(--duration-base) var(--ease-out) 150ms;
}
.trust-overlay-leave-active {
  transition: opacity var(--duration-fast) var(--ease-out);
}
.trust-overlay-enter-from,
.trust-overlay-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .trust-overlay-enter-active,
  .trust-overlay-leave-active {
    transition: none;
  }
}

@media (max-width: 640px) {
  .composer {
    padding:
      9px
      var(--dock-inline-right, max(12px, var(--safe-right)))
      max(24px, var(--safe-bottom))
      var(--dock-inline-left, max(12px, var(--safe-left)));
  }
  .composer-card {
    --composer-control-size: 36px;
    --composer-mobile-input-size: 16px;
    max-width: 100%;
  }
  .input-row {
    gap: 6px;
    min-width: 0;
  }

  .ph :deep(.wm-pill) {
    height: calc(var(--composer-mobile-input-size) * 1.5);
    line-height: calc(var(--composer-mobile-input-size) * 1.5);
    padding-right: calc((var(--composer-mobile-input-size) * 1.5 - var(--wm-x-size)) / 2);
  }

  .ph {
    font-size: var(--composer-mobile-input-size);
  }
}

@media (hover: none) {
  .ph[data-wm='true'] :deep(.ProseMirror) {
    padding-top: var(--space-3);
  }
  .ph :deep(.wm-pill) {
    --wm-pill-lane: block;
    display: flex;
    width: max-content;
    margin-right: 0;
    margin-bottom: var(--space-3);
    padding-right: calc((var(--touch-target-min) - var(--wm-x-size)) / 2);
  }
  .ph :deep(.wm-x)::before {
    inset: calc((var(--wm-x-size) - var(--touch-target-min)) / 2);
  }
  .ph[data-wm='true'] {
    min-height: calc(36px + var(--space-3));
  }
}

@media (max-width: 640px) and (hover: none) {
  .expand-btn {
    position: relative;
  }
  .expand-btn::before {
    content: "";
    position: absolute;
    inset: -6px;
  }
  .expand-btn::before {
    inset: -11px;
  }
}
</style>

<style scoped src="../lib/drop-card.css"></style>
