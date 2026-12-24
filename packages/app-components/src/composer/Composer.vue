<script lang="ts">
import type { PromptAttachment } from '@moonshot-ai/app-client/client';
import type { AttachmentEntry } from '@moonshot-ai/app-composer/features/attachment';
import type { ComposerDocumentSnapshot } from '@moonshot-ai/app-composer/model';

export interface ComposerSubmitPayload {
  text: string;
  restoreText: string;
  editText: string;
  attachments: PromptAttachment[];
  restoreEntries: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string }[];
  forceQueue?: boolean;
}

export interface ComposerSteerPayload {
  text: string;
  restoreText: string;
  editText: string;
  attachments: PromptAttachment[];
  restoreEntries: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  skills?: { name: string; path?: string }[];
}

export interface ComposerCommandPayload {
  cmd: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  skillName?: string;
  skillPath?: string;
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
  editText?: string;
  delivery?: 'steer' | 'queue';
  preserveDraft?: boolean;
}

export type ComposerEmits = {
  submit: [payload: ComposerSubmitPayload];
  steer: [payload: ComposerSteerPayload];
  steerQueued: [promptId: string];
  selectPermission: [mode: PermissionMode];
  command: [payload: ComposerCommandPayload];
  interrupt: [];
  focusGoal: [];
  login: [];
  configureModel: [];
};

let composerMenuSequence = 0;
</script>

<script setup lang="ts">
import { useComposerNativeMenuHost } from './nativeMenus';
import { applyModelMenuDraft } from './modelMenuDraft';
import BrowserReferenceDetails from './BrowserReferenceDetails.vue';
import { resolveContextUsageParts } from './ContextComposition.vue';
import ContextSummaryBody, { resolveCompactPhase } from './ContextSummaryBody.vue';
import { useBrowserReferenceDetails } from './browserReferenceDetails';
import { BrowserScreenshotRecovery } from '@moonshot-ai/app-client/lib';
import { useComposerBrowserReferenceHost, restoreBrowserCaptureBookmark, browserMentionReference, browserReferenceAnchor, type BrowserCaptureResource } from './browserReferences';
import type { BrowserCapture, BrowserReference } from '@moonshot-ai/app-core/browser-reference';
import { newAttId } from '@moonshot-ai/app-composer/features/attachment';
import { composerSnapshotDocument, docToText } from '@moonshot-ai/app-composer/model';
import type { NativeMenuItem } from '@moonshot-ai/app-core/native-menu';
import { measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';
import { v4 as randomUUID } from 'uuid';
import { computed, h, nextTick, onMounted, onUnmounted, ref, shallowRef, useId, watch, watchEffect } from 'vue';
import { useI18n } from 'vue-i18n';
import { MANAGED_KIMI_CODE_PROVIDER_ID, type AppModel, type ReadRequestOptions, type SessionContextSummary, type ThinkingLevel } from '@moonshot-ai/app-core/api';
import type { ModelSelectMenuAction, ModelSelectMenuPayload } from '@moonshot-ai/app-core/model-select-menu';
import { analyzeLeadingSlashCommand, basename, buildSlashItems, formatShortcutText, formatTokens, providerDisplayName, SLASH_COMMANDS, THREAD_SLASH_COMMANDS, type SlashCommand } from '@moonshot-ai/app-core/lib';
import { placeholderText } from '@moonshot-ai/app-core/lib';
import { useAppearance, useContextInspector } from '@moonshot-ai/app-core/composables';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import type { PermissionMode, ToolMedia, TurnAttachment } from '@moonshot-ai/app-core/client/types';
import {
  commitLevel,
  effectiveThinkingLevel,
  effortLabel,
  isThinkingOn,
  levelDeclaredBy,
  resolveEffortDescription,
  thinkingLevelForModelSwitch,
} from '@moonshot-ai/app-core/lib';
import { openAgentSettings, openHostSettings, useInlineSlashTrigger, useInputHistory, useIsMobile, useRunningSendMode, useSlashMenu, useWorkspaceFiles, useWorkspaceViews } from '@moonshot-ai/app-client/composables';
import { useMentionMenu, type MentionEntry } from '@moonshot-ai/app-client/composables';
import { useUiPlugins } from '@moonshot-ai/app-client/plugins';
import { useComposerDraft } from '@moonshot-ai/app-client/composables';
import { useAttachmentUpload, usePasteImageAutoMention } from '@moonshot-ai/app-client/composables';
import { useKimiWebClient } from '@moonshot-ai/app-client/client';
import { effortSwitchStore, hostsStore, projectsStore, sessionsStore, modelsStore } from '@moonshot-ai/app-client/stores';
import { threadMentionCandidates } from '@moonshot-ai/app-client/lib';
import {
  createComposerEditor,
  discardStashedEditorState,
  liveComposerEditorFor,
  registerLiveComposerEditor,
  type ComposerEditorApi,
} from '@moonshot-ai/app-composer/runtime';
import {
  adoptAttachment,
  attachmentReferenceName,
  rebaseAttachmentMediaOrdinals,
  type AttachmentInventoryState,
} from '@moonshot-ai/app-composer/features/attachment';
import { startMentionSelectionSync } from '@moonshot-ai/app-composer/features/mention';
import { resolveComposerLinkTitle } from './linkTitleResolver';
import { mayStartWithSlashCommand, parseAttachmentLinks, removeAttachmentLinks, rewriteAttachmentLinksForSubmit, serializeAttachment, stripAttachmentLinks, submitNormalizedText } from '@moonshot-ai/app-composer/model';
import {
  applyEntryPatch,
  attachmentKind,
  buildSubmitPayload,
  composerAttachmentStore,
  createVideoThumbnail,
  orderedModelProviders,
  providerModelsForMenu,
  recentModelsForMenu,
  insertsAttachmentReference,
  mediaReorderTargetIndex,
  mergePatchedDraftEntries,
  pillSubmitBlockers,
  decideComposerSubmit,
  decideSubmitKind,
  commandNeedsProjectTrust,
  isSessionBoundSubmit,
  planFileAttachment,
  planFolderAttachment,
  resetComposerAfterDispatch,
  retainAttachmentsForDeparture,
  rewriteInlineLinksForSubmit,
  seedEntriesForTurnAttachments,
  snapshotAttachmentEntries,
  unreferencedSeedFiles,
  type SubmitDecision,
  type AttachmentInputSource,
} from '@moonshot-ai/app-client/lib';
import { getClientApi, sessionObservationOptions } from '@moonshot-ai/app-client/client';
import { composerSessionScope } from '@moonshot-ai/app-core/lib';
import {
  ContextRing,
  Icon,
  IconButton,
  Input,
  Kbd,
  Menu,
  MenuItem,
  Spinner,
  Tooltip,
  trackMenuSurface,
} from '@moonshot-ai/app-ui';
import { resolveComposerBinding } from '@moonshot-ai/app-client/contracts';
import BottomSheet from '../dialogs/BottomSheet.vue';
import MediaLightbox from '../chat/MediaLightbox.vue';
import ComposerMediaRail from './ComposerMediaRail.vue';
import ComposerScreenshotShortcut from './ComposerScreenshotShortcut.vue';
import MentionMenu from './MentionMenu.vue';
import SlashMenu from './SlashMenu.vue';
import ModelSelectMenu from './ModelSelectMenu.vue';
import ModelSelectSheet from './ModelSelectSheet.vue';
import { clampModelMenuMaxHeight } from './modelMenuLayout';

const props = defineProps<{
  variant?: 'full' | 'side-chat' | 'thread';
  targetAgentId?: string;
  modelIdOverride?: string;
  thinkingOverride?: ThinkingLevel;
  ctxUsedOverride?: number;
  ctxMaxOverride?: number;
  compactingOverride?: boolean;
  compactQueuedOverride?: boolean;
  onSelectModelOverride?: (modelId: string, thinking?: ThinkingLevel) => void;
  workingOverride?: boolean;
  queuedOverride?: readonly { id: string }[];
  permissionOverride?: PermissionMode;
  readOnlyReason?: string;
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
const providerCatalog = modelsStore();
const client = useKimiWebClient();
const { activeWorkspaceId, visibleWorkspace } = useWorkspaceViews();

const sessionId = client.activeSessionId;
const activeSession = computed(() => {
  const id = sessionId.value;
  return id ? sessionsStore().sessions.find((session) => session.id === id) : undefined;
});
const isProjectSession = computed(() => Boolean(activeSession.value?.projectId));
const scopeId = computed(() => props.draftScopeKey ?? sessionId.value);
const running = computed(() =>
  isSecondary.value ? Boolean(props.workingOverride) : client.activity.value !== 'idle',
);
const working = client.working;
const stopButtonVisible = computed(() =>
  isSecondary.value
    ? Boolean(props.workingOverride)
    : working.value || client.activeSessionEnvironment.value === 'settingUp',
);
const starting = client.isStartingFirstPrompt;
const sending = computed(() => !isSecondary.value && client.inFlight.value);
const queued = computed<readonly { id: string }[]>(() => (isThread.value ? props.queuedOverride ?? [] : client.queued.value));
const compacting = computed(() =>
  isThread.value ? props.compactingOverride === true : client.compaction?.value?.status === 'running',
);
const compactPhase = computed(() =>
  isThread.value
    ? (compacting.value ? 'compacting' : props.compactQueuedOverride === true ? 'queued' : 'idle')
    : resolveCompactPhase(client.compaction?.value, client.pendingCompaction?.value),
);
const { searchFiles } = useWorkspaceFiles();
const uploadImage = client.uploadImage;
const status = client.status;
const thinking = client.thinking;
const planMode = client.planMode;
const planArmed = client.planArmed;
const swarmMode = client.swarmMode;
const towerMode = client.towerMode;
const goalMode = client.goalMode;
const goal = client.goal;
const activationBadges = client.activationBadges;
const models = client.models;
const recentIds = client.recentModelIds;
const skills = client.skills;
const skillsLoaded = client.skillsLoaded;
const gateVerdict = client.chatGateVerdict;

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

const projectName = computed(() => {
  const id = activeSession.value?.projectId;
  if (id === undefined) return undefined;
  return projectsStore().detailById[id]?.name ?? projectsStore().projects.find((project) => project.id === id)?.name;
});

const placeholder = computed(() =>
  props.placeholderText !== undefined
    ? props.placeholderText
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
            : projectName.value !== undefined && !isSecondary.value
              ? t('composer.messageProject', { name: projectName.value })
              : t(isMobile.value || isSecondary.value ? 'composer.placeholder' : 'composer.placeholderHints')
);

const emit = defineEmits<ComposerEmits>();

const browserReferenceHost = useComposerBrowserReferenceHost();
const browserDetails = useBrowserReferenceDetails(() => JSON.stringify([sessionId.value, activeWorkspaceId.value]));
const browserReferences = ref<BrowserReference[]>([]);
const browserCaptures = ref<BrowserCapture[]>([]);

const towerEnabled = computed(() => client.experimentalFlags.value['tower'] === true);
const uiPluginsEnabled = computed(() => client.experimentalFlags.value['ui_plugins'] === true);
const builtinPluginDevCommands = computed<readonly SlashCommand[]>(() =>
  uiPluginsEnabled.value ? [{ name: '/plugin-dev', desc: 'commands.pluginDev.desc', noArgs: true }] : [],
);

const attachmentEntries = ref<AttachmentEntry[]>([]);
const attachmentInventoryState = shallowRef<AttachmentInventoryState>({
  orderedIds: [],
  activeIds: new Set(),
  refCounts: new Map(),
  resourceRevision: 0,
});
const activeAttachmentEntries = computed(() => {
  const byAttId = new Map(attachmentEntries.value.map((entry) => [entry.attId, entry] as const));
  return attachmentInventoryState.value.orderedIds
    .map((attId) => byAttId.get(attId))
    .filter((entry): entry is AttachmentEntry => entry !== undefined);
});

const promptPredictionIdle = computed(() =>
  client.experimentalFlags.value['prompt_prediction'] === true &&
  client.promptPredictionHasTurn?.value === true &&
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
  const suggestion = client.promptPrediction?.value ?? null;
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

let insertedPromptPredictionRevision: string | undefined;
watch(promptPredictionSuggestion, (suggestion) => {
  if (suggestion?.accepted !== true) return;
  const revision = `${suggestion.predictionId}:${String(suggestion.acceptedRevision)}`;
  if (insertedPromptPredictionRevision === revision) return;
  insertedPromptPredictionRevision = revision;
  loadTextForEdit(suggestion.text);
  handleInput();
});

const highlightCommands = computed(() =>
  isThread.value
    ? THREAD_SLASH_COMMANDS
    : buildSlashItems([], {
        towerEnabled: towerEnabled.value,
        extraBuiltins: [...(props.extraBuiltinCommands ?? []), ...builtinPluginDevCommands.value],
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

let releaseAttachmentStore: (() => void) | null = null;
let inventoryReady = false;

function attachmentScope(sid = scopeId.value): string {
  return composerSessionScope(sid);
}

const activeMediaEntries = computed(() =>
  activeAttachmentEntries.value.filter(
    (entry): entry is AttachmentEntry & { kind: 'image' | 'video' } =>
      (entry.kind === 'image' || entry.kind === 'video') && entry.purpose !== 'browser-screenshot',
  ),
);
function referenceNameForAttachment(entry: AttachmentEntry): string {
  return attachmentReferenceName(entry, {
    image: t('composer.attachmentImage'),
    video: t('composer.attachmentVideo'),
  });
}
const attachmentMentionCandidates = computed(() =>
  activeAttachmentEntries.value.filter((entry) => entry.purpose !== 'browser-screenshot').map((entry) => ({
    entry,
    label: referenceNameForAttachment(entry),
  })),
);
const previewAttachmentId = ref<string | null>(null);
const previewAttachmentImg = ref<HTMLImageElement | null>(null);
function entryPreviewMedia(entry: AttachmentEntry & { kind: 'image' | 'video' }): ToolMedia {
  const local = entry.previewUrl?.startsWith('blob:') === true;
  return {
    kind: entry.kind,
    url: entry.previewUrl ?? '',
    name: entry.name,
    mimeType: entry.mediaType,
    bytes: entry.size,
    fileId: local ? undefined : entry.fileId,
    sessionId: local ? undefined : entry.sessionId,
  };
}
const previewMedia = computed<ToolMedia | null>(() => {
  const entry = activeMediaEntries.value.find((candidate) => candidate.attId === previewAttachmentId.value);
  return entry === undefined ? null : entryPreviewMedia(entry);
});
const previewImages = computed<ToolMedia[]>(() =>
  activeMediaEntries.value.filter((entry) => entry.kind === 'image').map(entryPreviewMedia),
);
const previewIndex = computed(() => {
  const entries = activeMediaEntries.value.filter((entry) => entry.kind === 'image');
  const index = entries.findIndex((entry) => entry.attId === previewAttachmentId.value);
  return index === -1 ? undefined : index;
});

function openMediaAttachment(entry: AttachmentEntry, img: HTMLImageElement | null): void {
  previewAttachmentId.value = entry.attId;
  previewAttachmentImg.value = img;
}

function closeMediaAttachment(): void {
  previewAttachmentId.value = null;
  previewAttachmentImg.value = null;
}

function removeMediaAttachment(attId: string): void {
  if (previewAttachmentId.value === attId) closeMediaAttachment();
  editor?.deactivateAttachment(attId);
}

function reorderMediaAttachment(attId: string, to: number): void {
  const mediaIds = activeMediaEntries.value.map((entry) => entry.attId);
  const targetIndex = mediaReorderTargetIndex(
    attachmentInventoryState.value.orderedIds,
    mediaIds,
    attId,
    to,
  );
  if (targetIndex !== null) editor?.reorderAttachment(attId, targetIndex);
}

function mentionMediaAttachment(entry: AttachmentEntry): void {
  const name = referenceNameForAttachment(entry);
  editor?.insertAttachment({
    attId: entry.attId,
    name,
    kind: entry.kind,
  });
}

function bindAttachmentStore(sid: string | undefined): AttachmentEntry[] {
  releaseAttachmentStore?.();
  const scope = attachmentScope(sid);
  const snapshot = loadRestorableDraftSnapshot(sid);
  const draft = snapshot?.attachments ?? loadDraftAttachments(sid);
  composerAttachmentStore.restore(scope, () => draft);
  releaseAttachmentStore = composerAttachmentStore.subscribe(scope, (entries) => {
    attachmentEntries.value = [...entries];
    if (!inventoryReady) return;
    const active = attachmentInventoryState.value.orderedIds
      .map((attId) => entries.find((entry) => entry.attId === attId))
      .filter((entry): entry is AttachmentEntry => entry !== undefined);
    saveDraftAttachments(sid, active);
    if (editor !== null && editorSessionScope === scope) saveDraftSnapshot(sid, editor.getSnapshot());
  });
  return draft.flatMap(({ attId }) => {
    const entry = composerAttachmentStore.entry(scope, attId);
    return entry === undefined ? [] : [entry];
  });
}

let historyEntrySnapshot: AttachmentEntry[] | null = null;
let restoringInputHistory = false;

function resetHistoryBrowse(): void {
  history.resetBrowsing();
  historyEntrySnapshot = null;
}

function restoreBrowsingDraftForDeparture(sid: string | undefined): void {
  history.restoreDraft(sid);
  if (historyEntrySnapshot !== null) {
    saveDraft(sid, text.value);
    saveDraftAttachments(sid, historyEntrySnapshot);
    historyEntrySnapshot = null;
  }
}

function handleInventoryChange(inventory: AttachmentInventoryState): void {
  if (editorSessionScope !== attachmentScope()) return;
  const previous = attachmentInventoryState.value;
  attachmentInventoryState.value = inventory;
  for (const attId of previous.activeIds) {
    if (!inventory.activeIds.has(attId)) composerAttachmentStore.abortUpload(attachmentScope(), attId);
  }
  let entries = composerAttachmentStore.entries(attachmentScope()).map((entry) => ({
    ...entry,
    refCount: inventory.refCounts.get(entry.attId) ?? 0,
  }));
  const rebasedEntries = rebaseAttachmentMediaOrdinals(entries, inventory.orderedIds);
  const mediaOrdinalsChanged = rebasedEntries.some(
    (entry, index) => entry.mediaOrdinal !== entries[index]?.mediaOrdinal,
  );
  entries = rebasedEntries;
  composerAttachmentStore.sync(attachmentScope(), entries);
  if (mediaOrdinalsChanged) queueMicrotask(() => editor?.refreshAttachmentLabels());
  composerAttachmentStore.releaseInactiveResources(attachmentScope(), inventory.activeIds);
  const activated = inventory.orderedIds.filter((attId) => !previous.activeIds.has(attId));
  if (activated.length > 0) {
    const activationScope = attachmentScope();
    queueMicrotask(() => {
      const ed = editor;
      if (ed === null || attachmentScope() !== activationScope) return;
      for (const attId of activated) {
        if (!ed.getAttachmentInventory().activeIds.has(attId)) continue;
        const entry = composerAttachmentStore.entry(attachmentScope(), attId);
        if (entry === undefined) continue;
        if (!ed.getAttachmentEntries().some((candidate) => candidate.attId === attId)) {
          ed.upsertAttachmentEntry(entry);
        }
        const source = composerAttachmentStore.source(attachmentScope(), attId);
        const remoteSource = composerAttachmentStore.remoteSource(attachmentScope(), attId);
        if (entry.fileId === undefined && source === undefined && remoteSource !== undefined && !composerAttachmentStore.uploadRunning(attachmentScope(), attId)) {
          upsertEditorAttachmentEntry({ ...entry, ...remoteSource });
          continue;
        }
        if (entry.purpose === 'browser-screenshot' && entry.fileId === undefined) {
          void recoverBrowserScreenshot(attId, true);
          continue;
        }
        if (entry.kind === 'video' && entry.thumbnailUrl === undefined && source !== undefined) {
          void mintVideoThumbnail(source, scopeId.value, attId, entry);
        }
        if (
          entry.uploading &&
          source !== undefined &&
          !composerAttachmentStore.uploadRunning(attachmentScope(), attId)
        ) {
          drivePillUpload(source, entry.name, scopeId.value, attId, uploadImage);
        }
      }
      remintMediaPreviews();
    });
  }
}

function upsertEditorAttachmentEntry(entry: AttachmentEntry): void {
  const destinationSid = scopeId.value;
  const destinationScope = attachmentScope(destinationSid);
  const foreignSession =
    entry.sessionId !== undefined && entry.sessionId !== destinationSid && entry.fileId !== undefined;
  if (!foreignSession) {
    composerAttachmentStore.upsert(destinationScope, entry);
    return;
  }
  const sourceSessionId = entry.sessionId!;
  const sourceFileId = entry.fileId!;
  const adopted: AttachmentEntry = {
    ...entry,
    uploading: true,
    uploadProgress: undefined,
    fileId: undefined,
    sessionId: undefined,
    error: undefined,
    previewUrl: undefined,
  };
  composerAttachmentStore.upsert(destinationScope, adopted);
  composerAttachmentStore.setRemoteSource(destinationScope, entry.attId, {
    sessionId: sourceSessionId, fileId: sourceFileId,
  });
  const adoptionTask = composerAttachmentStore.beginUpload(destinationScope, entry.attId);
  if (adoptionTask === null) return;
  const isCurrent = (): boolean =>
    composerAttachmentStore.uploadIsCurrent(destinationScope, entry.attId, adoptionTask.generation);
  const adoptionEntry = (): AttachmentEntry | undefined => {
    const current = composerAttachmentStore.entry(destinationScope, entry.attId);
    return current?.key === adopted.key && current.uploading === true ? current : undefined;
  };
  void getClientApi().getSessionMediaBlob(sourceSessionId, sourceFileId, { signal: adoptionTask.signal })
    .then((blob) => {
      if (!isCurrent() || adoptionEntry() === undefined) return;
      composerAttachmentStore.setSource(destinationScope, entry.attId, blob);
      patchPillEntry(destinationSid, entry.attId, {
        size: blob.size || entry.size,
        mediaType: entry.mediaType || blob.type || undefined,
        previewUrl: URL.createObjectURL(blob),
      });
      if (entry.kind === 'video') {
        const current = composerAttachmentStore.entry(destinationScope, entry.attId);
        if (current !== undefined && current.thumbnailUrl === undefined) {
          void mintVideoThumbnail(blob, destinationSid, entry.attId, current);
        }
      }
      if (isCurrent()) drivePillUpload(blob, entry.name, destinationSid, entry.attId, uploadImage);
    })
    .catch(() => {
      if (!isCurrent() || adoptionEntry() === undefined) return;
      patchPillEntry(destinationSid, entry.attId, {
        uploading: false,
        error: 'upload-interrupted',
      });
      if (isCurrent()) {
        composerAttachmentStore.settleUpload(destinationScope, entry.attId, adoptionTask.generation);
      }
    });
}

function clearDraftAttachments(): void {
  saveDraftAttachments(scopeId.value, []);
  composerAttachmentStore.clear(attachmentScope());
  editor?.setText('', { entries: [] });
  if (editor !== null) handleInventoryChange(editor.getAttachmentInventory());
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
    client.notify({ severity: 'warning', title: t('browserReference.missing') });
    return;
  }
  const originScope = attachmentScope();
  const originWorkspace = activeWorkspaceId.value;
  const ed = editor;
  const image = attachmentEntries.value.find((entry) => entry.attId === capture.screenshot?.attachmentId);
  const screenshotState = capture.screenshot === undefined ? undefined : image?.uploading ? 'uploading' : image?.fileId === undefined || image.error !== undefined ? 'failed' : undefined;
  const result = browserReferenceHost === null
    ? await browserDetails.open({ reference, capture, thumbnail: image?.thumbnailUrl, screenshotState, canRetry: image !== undefined && browserScreenshotRecovery.canRecover(originScope, image.attId, { readRemote: readRemoteBrowserScreenshot }) })
    : await browserReferenceHost.edit(reference, capture, image?.thumbnailUrl, false, screenshotState, browserReferenceAnchor(anchor));
  if (result === null || editor !== ed || originScope !== attachmentScope() || activeWorkspaceId.value !== originWorkspace) return;
  ed?.updateBrowserReference(id, result.comment, result.includeScreenshot);
  if (result.retryScreenshot && image !== undefined) await recoverBrowserScreenshot(image.attId, true);
  if (result.locate && browserReferenceHost !== null && !(await browserReferenceHost.locate(capture))) client.notify({ severity: 'warning', title: t('browserReference.stale') });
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
  window.addEventListener('online', recoverOnlineMedia);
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
      enabled: () => client.sessionMentionsAvailable.value,
      title: client.sessionLinkTitle,
      loadTitle: client.loadSessionLinkTitle,
    },
    recognizeSlashCommands: !isSideChat.value,
    slashCommands: highlightCommands.value,
    attachments: {
      initialEntries,
      onInventoryChange: handleInventoryChange,
      getEntries: () => composerAttachmentStore.entries(attachmentScope()),
      upsertEntry: upsertEditorAttachmentEntry,
      patchEntry: (attId, patch) => {
        composerAttachmentStore.patch(attachmentScope(), attId, patch);
      },
      referenceName: referenceNameForAttachment,
    },
  });
  inventoryReady = true;
  refreshBrowserReferences();
  releaseBrowserTarget = browserReferenceHost?.registerTarget({ editor: () => editor, accept: acceptBrowserCapture });
  handleInventoryChange(editor.getAttachmentInventory());
  editor.refreshAttachmentLabels();
  editor.setEditable(!starting.value);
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
    attachmentInventoryState.value = {
      orderedIds: [],
      activeIds: new Set(),
      refCounts: new Map(),
      resourceRevision: 0,
    };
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
    remintMediaPreviews();
    releaseLiveRegistration?.();
    releaseLiveRegistration = registerLiveComposerEditor(scope, editor);
  }

  restoreSessionState(scopeId.value);
  remintMediaPreviews();
  adoptStoredDrafts();

  watch(
    () => scopeId.value,
    (newSid, oldSid) => {
      if (!editor || newSid === oldSid) return;
      const previousScope = composerSessionScope(oldSid);
      if (editorSessionScope === previousScope) editor.stashState(previousScope);
      restoreSessionState(newSid);
      adoptStoredDrafts();
    },
  );

  watch(text, (value) => {
    if (editor && value !== editor.getText()) {
      const staged = pendingSeedEntries;
      pendingSeedEntries = null;
      const entries = staged !== null
        ? staged
        : history.isBrowsing()
          ? []
          : activeAttachmentEntries.value;
      editor.setText(value, { entries });
    }
  });

  watch(
    attachmentEntries,
    () => {
      const sid = sessionId.value;
      for (const entry of attachmentEntries.value) {
        if (entry.sessionId !== undefined && entry.sessionId !== sid && entry.error === undefined) {
          patchPillEntry(scopeId.value, entry.attId, { error: 'upload-interrupted' });
        }
      }
    },
    { deep: true },
  );

  watch(
    () => starting.value,
    (starting) => editor?.setEditable(!starting),
  );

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
  window.removeEventListener('online', recoverOnlineMedia);
  for (const timer of remintRetryTimers.values()) window.clearTimeout(timer);
  remintRetryTimers.clear();
  remintFailures.clear();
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
  releaseAttachmentStore?.();
  releaseAttachmentStore = null;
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
      if (scope === attachmentScope()) remintMediaPreviews();
    } finally {
      restoringInputHistory = false;
    }
  },
});

function armPlanMode(): void {
  if (planOn.value) return;
  if (goalMode.value) client.toggleGoalMode();
  client.togglePlanMode();
}
function armGoalMode(): void {
  if (goalActive.value) {
    emit('focusGoal');
    return;
  }
  if (goalMode.value) return;
  if (planOn.value) client.togglePlanMode();
  client.toggleGoalMode();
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

const NOT_FOR_THREADS: ReadonlySet<string> = new Set(
  SLASH_COMMANDS.filter((item) => !THREAD_SLASH_COMMANDS.includes(item)).map((item) => item.name),
);
const { inlineSlashTrigger } = useInlineSlashTrigger();
const {
  pluginDevMode,
  togglePluginDevMode,
  slashCommands: pluginSlashCommands,
  mentionSources: pluginMentionSources,
  findSlashCommand: findPluginSlashCommand,
  runSlashCommand: runPluginSlashCommand,
  searchMentionSource: searchPluginMentionSource,
} = useUiPlugins();

const mergedExtraBuiltinCommands = computed<readonly SlashCommand[]>(() => [
  ...(props.extraBuiltinCommands ?? []),
  ...builtinPluginDevCommands.value,
  ...pluginSlashCommands.value,
]);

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
  extraBuiltins: () => (isThread.value ? [] : mergedExtraBuiltinCommands.value),
  beforeExecute: (cmd) =>
    findPluginSlashCommand(cmd) !== undefined ||
    props.sessionSubmitBlockedReason === undefined ||
    !commandNeedsProjectTrust(cmd),
  emitCommand: (cmd) => {
    if (findPluginSlashCommand(cmd) !== undefined) {
      void runPluginSlashCommand(cmd).catch((error: unknown) => {
        client.notify({
          severity: 'warning',
          title: error instanceof Error ? error.message : String(error),
        });
      });
      return;
    }
    if (cmd === '/plan') {
      if (isProjectSession.value) return;
      armPlanMode();
      return;
    }
    if (cmd === '/goal') {
      if (isProjectSession.value) return;
      armGoalMode();
      return;
    }
    if (cmd === '/swarm') {
      if (isProjectSession.value) return;
      if (!swarmOn.value) void client.toggleSwarmMode();
      return;
    }
    if (cmd === '/tower') {
      if (isProjectSession.value) return;
      void client.toggleTowerMode();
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
  towerEnabled: () => towerEnabled.value && !isProjectSession.value && !isThread.value,
  excludedBuiltins: () =>
    isThread.value
      ? NOT_FOR_THREADS
      : isProjectSession.value
      ? new Set(['/plan', '/goal', '/swarm', '/tower', '/btw', '/fork'])
      : undefined,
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

const threadMentionList = computed(() => {
  const sid = sessionId.value;
  if (!sid || !isProjectSession.value) return [];
  return threadMentionCandidates(projectsStore().threadsFor(sid), {
    excludeThreadId: isThread.value ? props.targetAgentId : undefined,
  });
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
  sessions: () => client.sessionMentionCandidates.value,
  threads: () => threadMentionList.value,
  searchSessions: client.searchSessionMentions,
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
function onAddSheetClose(): void {
  closeAddMenu();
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
    client.handlePromptPredictionInput();
    updateSlashMenu();
    updateMentionMenu();
  }
  if (slashOpen.value || mentionOpen.value || addMenuOpen.value) closeAddMenu();
}

function insertFolderPaths(paths: string[]): void {
  const ed = editor;
  resetHistoryBrowse();
  if (!ed) return;
  if (visibleWorkspace.value?.hostId !== undefined) {
    client.notify({ severity: 'warning', title: t('composer.localFolderOnRemote') });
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

function drivePillUpload(
  file: Blob,
  name: string,
  sid: string | undefined,
  attId: string,
  upload: typeof uploadImage,
): void {
  const scope = attachmentScope(sid);
  composerAttachmentStore.setSource(scope, attId, file);
  const task = composerAttachmentStore.beginUpload(scope, attId);
  if (task === null) return;
  const isCurrent = (): boolean =>
    composerAttachmentStore.uploadIsCurrent(scope, attId, task.generation);
  let lastPercent = -1;
  let lastProgressAt = 0;
  const onProgress = (loaded: number, total: number): void => {
    if (!isCurrent()) return;
    if (total <= 0) return;
    const percent = Math.floor((loaded / total) * 100);
    const now = Date.now();
    if (percent === lastPercent) return;
    if (loaded < total && now - lastProgressAt < 120) return;
    lastPercent = percent;
    lastProgressAt = now;
    patchPillEntry(sid, attId, { uploadProgress: loaded / total });
  };
  void upload(file, name, onProgress, task.signal).then((result) => {
    if (!isCurrent()) return;
    patchPillEntry(sid, attId, result ? { fileId: result.fileId, mediaType: result.mediaType, uploading: false, error: undefined, uploadProgress: undefined } : { uploading: false, error: 'upload-failed', uploadProgress: undefined });
    composerAttachmentStore.settleUpload(scope, attId, task.generation);
  }).catch(() => {
    if (!isCurrent()) return;
    patchPillEntry(sid, attId, { uploading: false, error: 'upload-failed', uploadProgress: undefined });
    composerAttachmentStore.settleUpload(scope, attId, task.generation);
  });
}

function mintVideoThumbnail(
  source: Blob,
  sid: string | undefined,
  attId: string,
  expected: Pick<AttachmentEntry, 'key' | 'size' | 'lastModified'>,
): Promise<void> {
  const scope = attachmentScope(sid);
  return createVideoThumbnail(source).then((thumbnailUrl) => {
    if (thumbnailUrl === undefined) return;
    const current = composerAttachmentStore.entry(scope, attId);
    const active = liveComposerEditorFor(scope)?.getAttachmentInventory().activeIds.has(attId) === true;
    if (
      !active ||
      current?.kind !== 'video' ||
      current.key !== expected.key ||
      current.size !== expected.size ||
      current.lastModified !== expected.lastModified
    ) return;
    patchPillEntry(sid, attId, { thumbnailUrl });
  });
}

function insertFileAttachments(
  files: readonly { file: File; path: string | null }[],
  context: {
    source: AttachmentInputSource;
    at?: { clientX: number; clientY: number };
  },
): boolean[] {
  const ed = editor;
  const upload = uploadImage;
  if (!ed || !upload) return files.map(() => false);
  const { pasteImageAutoMention } = usePasteImageAutoMention();
  const items: { attrs: { attId: string; name: string; kind: 'file' | 'image' | 'video' }; pos?: number; reference: boolean }[] = [];
  const uploads: { file: File; attId: string }[] = [];
  let dropPointAvailable = context.at !== undefined;
  let referenceTaken = false;
  for (const { file, path } of files) {
    const kind = attachmentKind(file.type);
    const reference = insertsAttachmentReference(kind, context.source, pasteImageAutoMention.value);
    let pos: number | undefined;
    if (reference) {
      if (dropPointAvailable && context.at !== undefined) {
        pos = ed.textOffsetAtCoords({ left: context.at.clientX, top: context.at.clientY }) ?? ed.getText().length;
        dropPointAvailable = false;
      } else if (!referenceTaken) {
        pos = document.activeElement === ed.dom ? (ed.selectionStart ?? undefined) : ed.getText().length;
      }
      referenceTaken = true;
    }
    const plan = planFileAttachment(attachmentEntries.value, { name: file.name, size: file.size, path, mediaType: file.type || undefined, lastModified: file.lastModified || undefined, kind });
    const previewUrl = kind !== 'file' ? URL.createObjectURL(file) : undefined;
    if (plan.entry) {
      const entry = previewUrl !== undefined ? { ...plan.entry, previewUrl } : plan.entry;
      composerAttachmentStore.upsert(attachmentScope(), entry, file);
      ed.upsertAttachmentEntry(entry);
    } else if (plan.startUpload) {
      const existing = attachmentEntries.value.find((entry) => entry.attId === plan.attId);
      const entry = {
        ...existing!,
        key: existing!.path !== undefined ? existing!.key : `blob:${plan.attId}`,
        uploading: true,
        error: undefined,
        uploadProgress: undefined,
        fileId: plan.resetRemoteIdentity ? undefined : existing!.fileId,
        sessionId: undefined,
        thumbnailUrl: plan.resetRemoteIdentity ? undefined : existing!.thumbnailUrl,
        size: file.size,
        mediaType: file.type || undefined,
        lastModified: file.lastModified || undefined,
        ...(previewUrl !== undefined ? { previewUrl } : {}),
      };
      composerAttachmentStore.upsert(attachmentScope(), entry, file);
      ed.upsertAttachmentEntry(entry);
    } else if (previewUrl !== undefined) {
      URL.revokeObjectURL(previewUrl);
    }
    const storedEntry = composerAttachmentStore.entry(attachmentScope(), plan.attId);
    if (kind === 'video' && storedEntry !== undefined && storedEntry.thumbnailUrl === undefined) {
      void mintVideoThumbnail(file, scopeId.value, plan.attId, storedEntry);
    }
    const referenceName = storedEntry === undefined ? file.name : referenceNameForAttachment(storedEntry);
    items.push({
      attrs: {
        attId: plan.attId,
        name: referenceName,
        kind,
      },
      pos,
      reference,
    });
    if (plan.startUpload) uploads.push({ file, attId: plan.attId });
  }
  ed.insertAttachments(items, { focus: !isMobile.value });
  for (const item of uploads) {
    drivePillUpload(item.file, item.file.name, scopeId.value, item.attId, upload);
  }
  return files.map(() => true);
}

function insertFileAttachment(
  file: File,
  path: string | null,
  context: {
    source: AttachmentInputSource;
    at?: { clientX: number; clientY: number };
  },
): boolean {
  return insertFileAttachments([{ file, path }], context)[0] ?? false;
}

const browserScreenshotRecovery = new BrowserScreenshotRecovery(composerAttachmentStore);

function readRemoteBrowserScreenshot(source: { sessionId: string; fileId: string }, signal: AbortSignal): Promise<Blob> {
  return getClientApi().getSessionMediaBlob(source.sessionId, source.fileId, { signal });
}

function recoverBrowserScreenshot(attId: string, retry = false): Promise<boolean> {
  const sid = scopeId.value;
  const host = browserReferenceHost;
  return browserScreenshotRecovery.recover({
    scope: attachmentScope(sid), attId, retry,
    readAsset: host === null ? undefined : (id) => host.readAsset(id),
    readRemote: readRemoteBrowserScreenshot,
    patch: (patch) => patchPillEntry(sid, attId, patch),
    upload: (blob, name) => drivePillUpload(blob, name, sid, attId, uploadImage),
  });
}

function recoverOnlineMedia(): void {
  browserScreenshotRecovery.resetAttempts();
  remintMediaPreviews();
}

function insertScreenshotAnnotation(file: File, comment: string): boolean {
  const ed = editor;
  const upload = uploadImage;
  if (!ed || !upload) return false;
  const pos = document.activeElement === ed.dom ? (ed.selectionStart ?? undefined) : ed.getText().length;
  const kind = attachmentKind(file.type);
  const plan = planFileAttachment(attachmentEntries.value, {
    name: file.name,
    size: file.size,
    path: null,
    mediaType: file.type || undefined,
    lastModified: file.lastModified || undefined,
    kind,
  });
  const previewUrl = URL.createObjectURL(file);
  const entry = plan.entry === null
    ? undefined
    : { ...plan.entry, previewUrl };
  ed.insertAttachmentWithText(
    { attId: plan.attId, name: file.name, kind },
    comment,
    pos,
    entry,
  );
  if (entry === undefined) URL.revokeObjectURL(previewUrl);
  if (plan.startUpload) drivePillUpload(file, file.name, sessionId.value, plan.attId, upload);
  return true;
}

const remintInflight = new Set<string>();
const remintFailures = new Map<string, number>();
const remintRetryTimers = new Map<string, number>();
const MAX_REMINT_ATTEMPTS = 3;

function scheduleRemintRetry(inflightKey: string, destinationScope: string): void {
  const failures = (remintFailures.get(inflightKey) ?? 0) + 1;
  if (failures >= MAX_REMINT_ATTEMPTS) {
    remintFailures.delete(inflightKey);
    return;
  }
  remintFailures.set(inflightKey, failures);
  if (remintRetryTimers.has(inflightKey)) return;
  const timer = window.setTimeout(() => {
    remintRetryTimers.delete(inflightKey);
    if (editor !== null && attachmentScope() === destinationScope) remintMediaPreviews();
  }, 250 * (2 ** (failures - 1)));
  remintRetryTimers.set(inflightKey, timer);
}

function remintMediaPreviews(): void {
  if (editor === null) return;
  const api = getClientApi();
  const destinationSid = scopeId.value;
  const destinationScope = attachmentScope(destinationSid);
  const activeIds = new Set(attachmentInventoryState.value.activeIds);
  for (const entry of composerAttachmentStore.entries(destinationScope)) {
    if (activeIds.has(entry.attId) && entry.purpose === 'browser-screenshot' && entry.fileId === undefined) {
      void recoverBrowserScreenshot(entry.attId);
      continue;
    }
    const missingImagePreview = entry.kind === 'image' && entry.previewUrl === undefined;
    const missingVideoThumbnail = entry.kind === 'video' && entry.thumbnailUrl === undefined;
    if (!activeIds.has(entry.attId) || entry.fileId === undefined || (!missingImagePreview && !missingVideoThumbnail)) continue;
    const { attId, fileId, sessionId: resourceSessionId } = entry;
    const inflightKey = `${destinationScope} ${resourceSessionId ?? ''} ${attId} ${fileId}`;
    if (remintInflight.has(inflightKey)) continue;
    remintInflight.add(inflightKey);
    const remintTask = composerAttachmentStore.beginUpload(destinationScope, attId);
    if (remintTask === null) {
      remintInflight.delete(inflightKey);
      continue;
    }
    const isCurrent = (): boolean =>
      composerAttachmentStore.uploadIsCurrent(destinationScope, attId, remintTask.generation);
    const readOptions = {
      signal: remintTask.signal,
      ...(entry.kind === 'video' ? { prefixBytes: 2 * 1024 * 1024 } : {}),
    };
    const request = resourceSessionId !== undefined
      ? api.getSessionMediaBlob(resourceSessionId, fileId, readOptions)
      : api.getFileBlob(fileId, readOptions);
    void request
      .then(async (blob) => {
        if (!isCurrent()) return;
        const current = composerAttachmentStore.entry(destinationScope, attId);
        if (
          current === undefined ||
          current.fileId !== fileId ||
          current.sessionId !== resourceSessionId
        ) return;
        if (current.kind === 'image' && current.previewUrl === undefined) {
          patchPillEntry(destinationSid, attId, { previewUrl: URL.createObjectURL(blob) });
        } else if (current.kind === 'video' && current.thumbnailUrl === undefined) {
          await mintVideoThumbnail(blob, destinationSid, attId, current);
        }
        remintFailures.delete(inflightKey);
      })
      .catch(() => {
        if (isCurrent()) scheduleRemintRetry(inflightKey, destinationScope);
      })
      .finally(() => {
        const stale = !isCurrent();
        if (isCurrent()) {
          composerAttachmentStore.settleUpload(destinationScope, attId, remintTask.generation);
        }
        remintInflight.delete(inflightKey);
        if (stale) {
          queueMicrotask(() => {
            const target = liveComposerEditorFor(destinationScope);
            const current = composerAttachmentStore.entry(destinationScope, attId);
            if (
              target?.getAttachmentInventory().activeIds.has(attId) === true &&
              current?.fileId === fileId &&
              current.sessionId === resourceSessionId &&
              current.previewUrl === undefined &&
              !composerAttachmentStore.uploadRunning(destinationScope, attId)
            ) remintMediaPreviews();
          });
        }
      });
  }
}

let pendingSeedEntries: AttachmentEntry[] | null = null;

const pendingFileAdoptions: TurnAttachment[] = [];

function adoptFileAttachment(att: TurnAttachment, at?: number): void {
  const ed = editor;
  if (!att.fileId) return;
  if (!ed) {
    pendingFileAdoptions.push(att);
    return;
  }
  resetHistoryBrowse();
  adoptAttachment(ed, {
    kind: 'file',
    name: att.name ?? 'file',
    size: att.size,
    mediaType: att.mediaType,
    uploading: false,
    fileId: att.fileId,
  }, at);
}

function adoptMediaAttachment(att: TurnAttachment, at?: number): void {
  const ed = editor;
  if (!att.fileId || !ed) return;
  history.resetBrowsing();
  const kind = att.kind === 'video' ? 'video' : 'image';
  adoptAttachment(ed, {
    kind,
    name: att.name ?? kind,
    size: att.size,
    mediaType: att.mediaType,
    uploading: false,
    fileId: att.fileId,
    sessionId: att.sessionId,
    mediaName: (ordinal) => `${t(kind === 'video' ? 'composer.attachmentVideo' : 'composer.attachmentImage')} ${ordinal}`,
  }, at);
  remintMediaPreviews();
}

function fetchAndHydrateUnbackedMedia(att: TurnAttachment, attId: string): void {
  const ed = editor;
  const upload = uploadImage;
  if (!ed || !upload) return;
  history.resetBrowsing();
  const destinationSid = scopeId.value;
  const destinationScope = attachmentScope(destinationSid);
  const kind = att.kind === 'video' ? 'video' : 'image';
  if (att.url === '') {
    patchPillEntry(destinationSid, attId, { uploading: false, error: 'upload-interrupted' });
    return;
  }
  const adoptionKey = composerAttachmentStore.entry(destinationScope, attId)?.key;
  const adoptionTask = composerAttachmentStore.beginUpload(destinationScope, attId);
  if (adoptionKey === undefined || adoptionTask === null) return;
  const isCurrent = (): boolean =>
    composerAttachmentStore.uploadIsCurrent(destinationScope, attId, adoptionTask.generation);
  const adoptionEntry = (): AttachmentEntry | undefined => {
    const current = composerAttachmentStore.entry(destinationScope, attId);
    return current?.key === adoptionKey && current.uploading === true ? current : undefined;
  };
  const superseded = (): boolean =>
    !isCurrent() && composerAttachmentStore.uploadRunning(destinationScope, attId);
  void fetch(att.url)
    .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`media fetch ${res.status}`))))
    .then((blob) => {
      if (superseded() || adoptionEntry() === undefined) return;
      composerAttachmentStore.setSource(destinationScope, attId, blob);
      patchPillEntry(destinationSid, attId, {
        size: blob.size || att.size,
        mediaType: att.mediaType || blob.type || undefined,
        previewUrl: URL.createObjectURL(blob),
      });
      if (kind === 'video') {
        const current = composerAttachmentStore.entry(destinationScope, attId);
        if (current !== undefined && current.thumbnailUrl === undefined) {
          void mintVideoThumbnail(blob, destinationSid, attId, current);
        }
      }
      const target = liveComposerEditorFor(destinationScope);
      const targetInventory = target?.getAttachmentInventory();
      const active = targetInventory?.activeIds.has(attId) === true;
      if (isCurrent() || active) {
        drivePillUpload(blob, att.name ?? kind, destinationSid, attId, upload);
      } else {
        composerAttachmentStore.releaseInactiveResources(
          destinationScope,
          targetInventory?.activeIds ?? new Set(),
        );
      }
    })
    .catch(() => {
      if (superseded() || adoptionEntry() === undefined) return;
      patchPillEntry(destinationSid, attId, { uploading: false, error: 'upload-interrupted' });
      if (isCurrent()) {
        composerAttachmentStore.settleUpload(destinationScope, attId, adoptionTask.generation);
      }
    });
}

function patchPillEntry(
  sid: string | undefined,
  attId: string,
  patch: Parameters<ComposerEditorApi['updateAttachmentEntry']>[1],
): void {
  const scope = attachmentScope(sid);
  const live = liveComposerEditorFor(scope);
  if (live !== undefined) live.updateAttachmentEntry(attId, patch);
  else {
    const patched = composerAttachmentStore.patch(scope, attId, patch);
    saveDraftAttachments(sid, mergePatchedDraftEntries(loadDraftAttachments(sid), attId, patch, patched));
  }
  if (historyEntrySnapshot !== null && scope === attachmentScope()) {
    historyEntrySnapshot = applyEntryPatch(historyEntrySnapshot, attId, patch);
  }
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
  api: getClientApi(),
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

function loadAttachmentsForEdit(atts: TurnAttachment[]): void {
  const seedEntries = seedEntriesForTurnAttachments(atts);
  pendingSeedEntries = seedEntries;
  void nextTick(() => {
    const stagedEntries = pendingSeedEntries;
    pendingSeedEntries = null;
    const ed = editor;
    if (!ed) return;
    if (stagedEntries !== null) {
      ed.setText(text.value, {
        entries: stagedEntries,
      });
    }
    const referenced = new Set(ed.getOrderedAttachmentIds());
    const linkNames = new Map(parseAttachmentLinks(ed.getText()).map((link) => [link.attrs.attId, link.attrs.name] as const));
    for (const entry of seedEntries) {
      const linkedName = linkNames.get(entry.attId);
      ed.upsertAttachmentEntry(
        referenced.has(entry.attId) && linkedName !== undefined
          ? entry.kind === 'image' || entry.kind === 'video'
            ? entry
            : { ...entry, name: linkedName }
          : entry,
      );
    }
    remintMediaPreviews();
    const unreferencedFiles = new Map(unreferencedSeedFiles(atts, referenced).map(({ att, ordinal }) => [att, ordinal] as const));
    let mediaOrdinal = 0;
    for (const att of atts) {
      if (att.kind === 'image' || att.kind === 'video') {
        mediaOrdinal += 1;
        if (att.fileId === undefined) fetchAndHydrateUnbackedMedia(att, `m${mediaOrdinal}`);
        continue;
      }
      const ordinal = unreferencedFiles.get(att);
      if (ordinal !== undefined) {
        const anchor = parseAttachmentLinks(ed.getText()).find((link) => {
          const attIndex = Number(link.attrs.attId);
          return Number.isInteger(attIndex) && attIndex > ordinal;
        });
        const entry = seedEntries.find((candidate) => candidate.attId === String(ordinal));
        if (entry !== undefined) {
          ed.insertAttachment(
            { attId: entry.attId, name: entry.name, kind: entry.kind },
            anchor?.start,
          );
        }
      }
    }
  });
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
  remintMediaPreviews();
  void nextTick(() => editor?.focus());
}

function restoreDraftEntries(entries: AttachmentEntry[]): void {
  const restoredEntries = snapshotAttachmentEntries(entries);
  const ed = editor;
  if (!ed) {
    pendingSeedEntries = restoredEntries;
    return;
  }
  composerAttachmentStore.load(attachmentScope(), restoredEntries);
  ed.setText(text.value, { entries: restoredEntries });
  remintMediaPreviews();
}

const pillGate = computed(() => {
  void text.value;
  return pillSubmitBlockers(
    activeAttachmentEntries.value,
    editor?.getOrderedAttachmentIds() ?? [],
    { sessionId: sessionId.value },
  );
});

function submitAssembly(): { promptAttachments: PromptAttachment[]; fileAttIds: string[]; mediaAttIds: string[] } {
  const submit = buildSubmitPayload(
    attachmentInventoryState.value.orderedIds,
    activeAttachmentEntries.value,
    { sessionId: sessionId.value },
  );
  return {
    promptAttachments: submit.promptAttachments,
    fileAttIds: submit.fileAttIds,
    mediaAttIds: submit.mediaAttIds,
  };
}

function rewriteForSubmit(trimmed: string, indexes: { fileAttIds: readonly string[]; mediaAttIds: readonly string[] }): string {
  return rewriteAttachmentLinksForSubmit(trimmed, indexes, {
    resolveFolder: (attId) => attachmentEntries.value.find((e) => e.attId === attId)?.path,
    resolveMediaName: (attId, ordinal) => {
      const entry = attachmentEntries.value.find((candidate) => candidate.attId === attId);
      return entry === undefined ? undefined : referenceNameForAttachment({ ...entry, mediaOrdinal: ordinal });
    },
  });
}

function preserveAttachmentPills(): () => void {
  const ed = editor;
  if (!ed) return () => {};
  const byAttId = new Map(attachmentEntries.value.map((entry) => [entry.attId, entry] as const));
  const sequence = parseAttachmentLinks(ed.getText()).map((match) => match.attrs);
  if (sequence.length === 0) return () => {};
  return () => {
    void nextTick(() => {
      const target = editor;
      if (!target) return;
      const upserted = new Set<string>();
      for (const attrs of sequence) {
        const entry = byAttId.get(attrs.attId);
        if (entry === undefined) continue;
        target.insertAttachment({ ...attrs, attId: entry.attId, kind: entry.kind });
        if (!upserted.has(attrs.attId)) {
          target.upsertAttachmentEntry(entry);
          upserted.add(attrs.attId);
        }
      }
    });
  };
}

type AttachmentLinkAttrs = ReturnType<typeof parseAttachmentLinks>[number]['attrs'];

function persistPillsForDeparture(
  entries: readonly AttachmentEntry[],
  sequence: readonly AttachmentLinkAttrs[],
): void {
  const byAttId = new Map(entries.map((entry) => [entry.attId, entry] as const));
  const links: string[] = [];
  for (const attrs of sequence) {
    const entry = byAttId.get(attrs.attId);
    if (entry === undefined) continue;
    links.push(serializeAttachment({ ...attrs, attId: entry.attId, kind: entry.kind }));
  }
  const kept = retainAttachmentsForDeparture(entries, sequence.map((attrs) => attrs.attId));
  if (links.length === 0 && kept.length === 0) return;
  saveDraftAttachments(scopeId.value, kept);
  text.value = links.join(' ');
}

function submitCommandContext() {
  const context = {
    skillMentions: editor?.getSkillMentions() ?? [],
    skills: skills.value,
    skillsLoaded: skillsLoaded.value,
  };
  if (isThread.value) {
    return {
      ...context,
      working: false,
      running: false,
      queueLength: 0,
      goalMode: false,
      towerEnabled: false,
      builtins: THREAD_SLASH_COMMANDS,
    };
  }
  return {
    ...context,
    working: working.value,
    running: running.value,
    queueLength: queued.value.length,
    goalMode: goalMode.value,
    towerEnabled: towerEnabled.value,
    extraBuiltins: [...(props.extraBuiltinCommands ?? []), ...builtinPluginDevCommands.value],
  };
}

function currentSubmitDecision(): SubmitDecision {
  if (props.submitDisabled === true) return { kind: 'noop' };
  const trimmed = text.value.trim();
  const assembly = submitAssembly();
  if (isSideChat.value) {
    if (!trimmed && assembly.promptAttachments.length === 0) return { kind: 'noop' };
    if (pillGate.value.uploading || pillGate.value.errored || pillGate.value.missing) return { kind: 'noop' };
    const rewritten = rewriteForSubmit(trimmed, assembly);
    const historyText = trimmed !== '' && removeAttachmentLinks(trimmed).trim() === '' ? '' : stripAttachmentLinks(rewritten);
    return { kind: 'submit', text: rewriteInlineLinksForSubmit(rewritten).trim(), restoreText: trimmed, editText: rewritten, attachments: assembly.promptAttachments, historyText };
  }
  return decideComposerSubmit({
    text: trimmed,
    rewritten: rewriteForSubmit(trimmed, assembly),
    blocked: pillGate.value.uploading || pillGate.value.errored || pillGate.value.missing,
    assembly,
    ...submitCommandContext(),
  });
}

function isBlockedByProjectTrust(decision: SubmitDecision): boolean {
  return props.sessionSubmitBlockedReason !== undefined &&
    (isSessionBoundSubmit(decision) ||
      (decision.kind === 'builtin-command' && commandNeedsProjectTrust(decision.cmd)));
}

const canSend = computed(() => {
  if (props.submitDisabled === true) return false;
  const trimmed = text.value.trim();
  if (!isSecondary.value && findPluginSlashCommand(trimmed) !== undefined) {
    return true;
  }
  if (props.sessionSubmitBlockedReason !== undefined) {
    const decision = currentSubmitDecision();
    return decision.kind !== 'noop' && !isBlockedByProjectTrust(decision);
  }
  const assembly = submitAssembly();
  const blocked = pillGate.value.uploading || pillGate.value.errored || pillGate.value.missing;
  if (isSideChat.value) return (trimmed !== '' || assembly.promptAttachments.length > 0) && !blocked;
  return decideSubmitKind({
    text: trimmed,
    blocked,
    assembly,
    ...submitCommandContext(),
  }).kind !== 'noop';
});

const clearDispatchPolicy = {
  attachments: 'clear',
  mentionMenu: 'close',
} as const;
const preserveDispatchPolicy = {
  attachments: 'preserve',
  mentionMenu: 'preserve',
} as const;

function resetAfterDispatch(
  policy: typeof clearDispatchPolicy | typeof preserveDispatchPolicy,
): void {
  resetComposerAfterDispatch(
    {
      setText: (value) => {
        text.value = value;
      },
      clearDraft,
      clearDraftAttachments,
      closeSlashMenu,
      closeMentionMenu,
      collapse: collapseAndRefit,
    },
    policy,
  );
}

function clearAfterDispatch(expectedSnapshot?: ComposerDocumentSnapshot): void {
  if (props.deferSubmitReset === true && expectedSnapshot !== undefined) {
    const current = editor?.getSnapshot();
    if (
      current === undefined ||
      docToText(composerSnapshotDocument(current)) !== docToText(composerSnapshotDocument(expectedSnapshot)) ||
      JSON.stringify(current.attachmentOrder) !== JSON.stringify(expectedSnapshot.attachmentOrder) ||
      JSON.stringify(current.browserReferences ?? []) !== JSON.stringify(expectedSnapshot.browserReferences ?? [])
    ) return;
  }
  resetAfterDispatch(clearDispatchPolicy);
}

function passSubmitGate(): boolean {
  if (props.sessionSubmitBlockedReason !== undefined) return false;
  if (props.beforeSubmit !== undefined && props.beforeSubmit() === false) return false;
  if (hostSetupId.value !== undefined) {
    openHostSetup();
    return false;
  }
  return true;
}

function dispatchBuiltinCommand(
  decision: Extract<SubmitDecision, { kind: 'builtin-command' }>,
  snapshot: ComposerDocumentSnapshot | undefined,
  restoreEntries: AttachmentEntry[],
): void {
  const departurePills = decision.leave
    ? parseAttachmentLinks(editor?.getText() ?? '').map((match) => match.attrs)
    : [];
  resetAfterDispatch(preserveDispatchPolicy);
  if (decision.leave) {
    persistPillsForDeparture(restoreEntries, departurePills);
    emit('command', { cmd: decision.cmd, attachments: [], restoreText: decision.restoreText, restoreEntries, snapshot });
    return;
  }
  const restorePills = preserveAttachmentPills();
  restorePills();
  if (decision.cmd === '/plugin-dev') {
    togglePluginDevMode();
    return;
  }
  emit('command', { cmd: decision.cmd, attachments: [], restoreText: decision.restoreText, restoreEntries, snapshot, editText: decision.editText });
}

function executeInstantPluginCommandIfMatched(): boolean {
  if (isSecondary.value) return false;
  const trimmed = text.value.trim();
  if (findPluginSlashCommand(trimmed) === undefined) return false;
  const snapshot = editor?.getSnapshot();
  history.push(trimmed, snapshot);
  historyEntrySnapshot = null;
  const restorePills = preserveAttachmentPills();
  resetAfterDispatch(preserveDispatchPolicy);
  restorePills();
  void runPluginSlashCommand(trimmed).catch((error: unknown) => {
    client.notify({
      severity: 'warning',
      title: error instanceof Error ? error.message : String(error),
    });
  });
  return true;
}

function handleRunningSend(delivery: 'steer' | 'queue'): void {
  if (executeInstantPluginCommandIfMatched()) return;
  if (sending.value) return;
  const decision = currentSubmitDecision();
  if (isThread.value && ['skill-command', 'skill-activation', 'unresolved-skill-command'].includes(decision.kind)) {
    handleSubmit();
    return;
  }
  const isCompact = decision.kind === 'builtin-command' && (decision.cmd === '/compact' || decision.cmd.startsWith('/compact '));
  const isPluginDevToggle = decision.kind === 'builtin-command' && decision.cmd === '/plugin-dev';
  if (
    !isCompact &&
    !isPluginDevToggle &&
    decision.kind !== 'submit' &&
    decision.kind !== 'multi-skill-activation' &&
    !(decision.kind === 'prompt-command' && decision.target === 'main')
  ) {
    return;
  }
  if (isBlockedByProjectTrust(decision) || !passSubmitGate()) return;
  const snapshot = editor?.getSnapshot();
  const restoreEntries = snapshotAttachmentEntries(activeAttachmentEntries.value);
  history.push(decision.historyText, snapshot);
  historyEntrySnapshot = null;
  if (props.deferSubmitReset !== true || decision.kind === 'prompt-command') clearAfterDispatch();
  if (decision.kind === 'builtin-command') {
    dispatchBuiltinCommand(decision, snapshot, restoreEntries);
    return;
  }
  if (decision.kind === 'prompt-command') {
    emit('command', { cmd: decision.cmd, attachments: decision.attachments, restoreText: decision.restoreText, restoreEntries, snapshot, editText: decision.editText, delivery });
    return;
  }
  if (delivery === 'steer') {
    emit('steer', { text: decision.text, restoreText: decision.restoreText, editText: decision.editText, attachments: decision.attachments, restoreEntries, snapshot, ...(decision.kind === 'multi-skill-activation' ? { skills: decision.skills } : {}) });
    return;
  }
  emit('submit', { text: decision.text, restoreText: decision.restoreText, editText: decision.editText, attachments: decision.attachments, restoreEntries, snapshot, ...(decision.kind === 'multi-skill-activation' ? { skills: decision.skills } : {}), forceQueue: true });
}

function handleSteer(): void {
  handleRunningSend('steer');
}

function handleQueue(): void {
  handleRunningSend('queue');
}

function handleSubmit(): void {
  if (executeInstantPluginCommandIfMatched()) return;
  const decision = currentSubmitDecision();
  if (decision.kind === 'noop' || isBlockedByProjectTrust(decision)) return;
  if (decision.kind === 'invalid-command') {
    client.notify({ severity: 'warning', title: t('composer.noArgCommand', { cmd: decision.cmd }) });
    return;
  }
  if (isSessionBoundSubmit(decision) && !passSubmitGate()) return;
  if (!isSideChat.value) client.handlePromptPredictionSubmit(text.value);
  const snapshot = editor?.getSnapshot();
  const restoreEntries = snapshotAttachmentEntries(activeAttachmentEntries.value);
  history.push(decision.historyText, snapshot);
  historyEntrySnapshot = null;

  switch (decision.kind) {
    case 'mode': {
      const restorePills = preserveAttachmentPills();
      resetAfterDispatch(preserveDispatchPolicy);
      if (decision.mode === 'plan') armPlanMode();
      else if (decision.mode === 'goal') armGoalMode();
      else if (decision.mode === 'swarm') {
        if (!swarmOn.value) void client.toggleSwarmMode();
      } else if (decision.mode === 'tower') {
        if (!towerOn.value) void client.toggleTowerMode();
      }
      restorePills();
      return;
    }

    case 'skill-activation':
    case 'skill-command':
    case 'unresolved-skill-command': {
      resetAfterDispatch(clearDispatchPolicy);
      const skillName = decision.kind === 'unresolved-skill-command'
        ? undefined
        : decision.skillName;
      emit('command', {
        cmd: decision.cmd,
        attachments: decision.attachments,
        restoreText: decision.restoreText,
        ...(skillName !== undefined ? { skillName } : {}),
        skillPath: decision.kind === 'skill-activation' ? decision.skillPath : undefined,
        restoreEntries, snapshot,
      });
      return;
    }

    case 'prompt-command': {
      resetAfterDispatch(clearDispatchPolicy);
      const delivery =
        !isSideChat.value && running.value && decision.target === 'main'
          ? runningSendMode.value
          : undefined;
      if (delivery === 'steer') noteDefaultRunningSteerTriggered();
      emit('command', {
        cmd: decision.cmd,
        attachments: decision.attachments,
        restoreText: decision.restoreText,
        restoreEntries,
        snapshot,
        editText: decision.editText,
        ...(delivery !== undefined ? { delivery } : {}),
      });
      return;
    }

    case 'builtin-command': {
      dispatchBuiltinCommand(decision, snapshot, restoreEntries);
      return;
    }

    case 'submit':
    case 'multi-skill-activation': {
      const payload = {
        text: decision.text,
        restoreText: decision.restoreText,
        editText: decision.editText,
        attachments: decision.attachments,
        restoreEntries,
        snapshot,
        ...(decision.kind === 'multi-skill-activation' ? { skills: decision.skills } : {}),
      };
      if (props.deferSubmitReset !== true) clearAfterDispatch();
      if (!isSideChat.value && running.value) {
        if (runningSendMode.value === 'steer') {
          noteDefaultRunningSteerTriggered();
          emit('steer', payload);
          return;
        }
        emit('submit', { ...payload, forceQueue: true });
        return;
      }
      emit('submit', payload);
      return;
    }
  }
}

let isComposingText = false;
let compositionEndTimer: ReturnType<typeof setTimeout> | null = null;

function clearCompositionEndTimer(): void {
  if (compositionEndTimer !== null) {
    clearTimeout(compositionEndTimer);
    compositionEndTimer = null;
  }
}

function handleCompositionStart(): void {
  clearCompositionEndTimer();
  isComposingText = true;
}

function handleCompositionEnd(): void {
  clearCompositionEndTimer();
  compositionEndTimer = setTimeout(() => {
    compositionEndTimer = null;
    isComposingText = false;
  }, 0);
}

function isComposingKeyEvent(e: KeyboardEvent): boolean {
  return isComposingText || e.isComposing || e.keyCode === 229;
}

function acceptPromptPrediction(key: 'tab' | 'right'): boolean {
  if (!promptPredictionActionAvailable.value) return false;
  const prediction = client.acceptPromptPrediction(key);
  return prediction !== null || (client.promptPredictionPending?.value ?? null) !== null;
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
    if (addMenuOpen.value) {
      e.preventDefault();
      closeAddMenu();
      return true;
    }
    if (dropdownOpen.value) {
      e.preventDefault();
      closeDropdown();
      return true;
    }
    if (permDropdownOpen.value) {
      e.preventDefault();
      closePermDropdown();
      return true;
    }
    if (ctxCardOpen.value) {
      e.preventDefault();
      closeCtxCard();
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
      const head = queued.value[0];
      if (head !== undefined) emit('steerQueued', head.id);
      else handleSteer();
    }
    return true;
  }

  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && running.value && !isSideChat.value) {
    e.preventDefault();
    if (!e.repeat) {
      if (runningSendMode.value === 'steer') handleQueue();
      else handleSteer();
    }
    return true;
  }

  const slashMenuBlocking = slashOpen.value && slashItems.value.length > 0;
  if (!expanded.value && !slashMenuBlocking && !mentionOpen.value && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
    const browsing = history.isBrowsing();
    if (e.key === 'ArrowUp' && history.canRecallOlder()) {
      e.preventDefault();
      if (!browsing) {
        historyEntrySnapshot = activeAttachmentEntries.value.map((entry) => {
          const { previewUrl: _dropped, ...rest } = entry;
          return rest;
        });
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
        const snapshot = historyEntrySnapshot;
        historyEntrySnapshot = null;
        if (snapshot !== null && snapshot.length > 0) {
          pendingSeedEntries = snapshot;
          void nextTick(remintMediaPreviews);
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
    handleSubmit();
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

const sendLabel = computed(() => t('composer.send'));
const hasUpload = computed(() => !!uploadImage);

const dropdownOpen = ref(false);
const permDropdownOpen = ref(false);
const ctxCardOpen = ref(false);
const ctxCardPinned = ref(false);
let ctxHoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
const addMenuOpen = ref(false);
type MenuHandle = InstanceType<typeof Menu>;
const toolbarRef = ref<HTMLElement | null>(null);
const addMenuRef = ref<HTMLElement | null>(null);
const addSheetRef = ref<HTMLElement | null>(null);
const permPillRef = ref<HTMLElement | null>(null);
const ctxBtnRef = ref<HTMLElement | null>(null);
const ctxCardRef = ref<MenuHandle | null>(null);
const modelPillRef = ref<HTMLElement | null>(null);

const { contextInspectorEnabled } = useContextInspector();
const ctxSnapshot = shallowRef<SessionContextSummary | null>(null);
const ctxLoading = ref(false);
const ctxError = ref('');
const ctxCardLeft = ref('');
const ctxCardMaxWidth = ref('');
const ctxCardMaxHeight = ref('');
const ctxCardDropDown = ref(false);
const ctxCardStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {};
  if (ctxCardLeft.value) {
    style.left = ctxCardLeft.value;
    style.right = 'auto';
  }
  if (ctxCardMaxWidth.value) style.maxWidth = ctxCardMaxWidth.value;
  if (ctxCardMaxHeight.value) style.maxHeight = ctxCardMaxHeight.value;
  return style;
});
let ctxFetchToken = 0;

trackMenuSurface(addMenuOpen, addMenuRef);

function menuElement(menu: MenuHandle | null): HTMLElement | null {
  return menu?.el ?? null;
}

const addScrollRef = ref<HTMLElement | null>(null);
const addThumb = ref<{ top: number; height: number } | null>(null);
let addScrollObserver: ResizeObserver | null = null;

function updateAddScrollState(): void {
  const el = addScrollRef.value;
  if (!el) return;
  const { scrollTop, scrollHeight, clientHeight } = el;
  if (scrollHeight <= clientHeight + 1) {
    addThumb.value = null;
    return;
  }
  const menuStyle = getComputedStyle(el);
  const inset =
    parseFloat(menuStyle.getPropertyValue('--menu-scrollbar-track-inset')) || 0;
  const minThumb =
    parseFloat(menuStyle.getPropertyValue('--menu-scrollbar-thumb-min')) || 24;
  const track = clientHeight - inset * 2;
  const height = Math.max(minThumb, (clientHeight / scrollHeight) * track);
  const maxScroll = scrollHeight - clientHeight;
  const top = el.offsetTop + inset + (scrollTop / maxScroll) * (track - height);
  addThumb.value = { top, height };
}

function onAddMenuScroll(): void {
  updateAddScrollState();
}

watch(addMenuOpen, async (open) => {
  addScrollObserver?.disconnect();
  addScrollObserver = null;
  addThumb.value = null;
  if (!open) return;
  await nextTick();
  updateAddScrollState();
  if (typeof ResizeObserver === 'function' && addScrollRef.value) {
    addScrollObserver = new ResizeObserver(updateAddScrollState);
    addScrollObserver.observe(addScrollRef.value);
  }
});
onUnmounted(() => {
  addScrollObserver?.disconnect();
  addScrollObserver = null;
});
const modelMenuRight = ref('');
const modelMenuStyle = computed<Record<string, string>>(() => {
  const style: Record<string, string> = {};
  if (modelMenuRight.value) style.right = modelMenuRight.value;
  return style;
});

const anyPopupOpen = computed(
  () =>
    dropdownOpen.value ||
    permDropdownOpen.value ||
    ctxCardOpen.value ||
    addMenuOpen.value ||
    slashOpen.value ||
    mentionOpen.value,
);

function closeOverlays(): void {
  closeSlashMenu();
  closeMentionMenu();
  closeAddMenu();
  closeDropdown();
  closePermDropdown();
  closeCtxCard();
  closeMediaAttachment();
  browserDetails.close();
}

const isEmpty = () => text.value.trim().length === 0 && activeAttachmentEntries.value.length === 0;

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

defineExpose({ loadForEdit, fillDraft, rememberInHistory, insertQuote, insertScreenshotAnnotation, insertPathMention, addFiles, loadAttachmentsForEdit, restoreDraftEntries, focus, openModelMenu: (targetSid?: string) => { if (!dropdownOpen.value) toggleDropdown(targetSid); }, closeOverlays, anyPopupOpen, isEmpty, clearAfterDispatch });

function hasAnyToolbarMenuOpen(): boolean {
  return dropdownOpen.value || permDropdownOpen.value || ctxCardOpen.value || addMenuOpen.value;
}

function toggleDropdown(targetSid?: string): void {
  const opening = !dropdownOpen.value;
  if (opening) void client.refreshAllProviders();
  if (nativeModelMenu?.available && !isMobile.value && modelPillRef.value !== null) {
    closePermDropdown();
    closeCtxCard();
    closeAddMenu();
    if (opening) prepareModelMenu(targetSid);
    nativeModelMenu.toggle(modelPillRef.value, { initialFocus: 'first-item' });
    return;
  }
  if (opening) prepareModelMenu(targetSid);
  dropdownOpen.value = opening;
  if (opening) {
    if (!isMobile.value) {
      updateModelMenuPosition();
      document.addEventListener('click', onDocClick, true);
    }
    permDropdownOpen.value = false;
    closeCtxCard();
    addMenuOpen.value = false;
  } else if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function closeDropdown(): void {
  nativeModelMenu?.close();
  dropdownOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function togglePermDropdown(): void {
  if (nativePermissionMenu?.available && !isMobile.value && permPillRef.value !== null) {
    closeDropdown();
    closeCtxCard();
    closeAddMenu();
    nativePermissionMenu.toggle(permPillRef.value, { initialFocus: 'first-item' });
    return;
  }
  permDropdownOpen.value = !permDropdownOpen.value;
  if (permDropdownOpen.value) {
    updatePermissionMenuPosition();
    dropdownOpen.value = false;
    closeCtxCard();
    addMenuOpen.value = false;
    document.addEventListener('click', onDocClick, true);
  } else if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function closePermDropdown(): void {
  nativePermissionMenu?.close();
  permDropdownOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function clearCtxHoverCloseTimer(): void {
  if (ctxHoverCloseTimer !== null) {
    clearTimeout(ctxHoverCloseTimer);
    ctxHoverCloseTimer = null;
  }
}

function openCtxCard(pinned: boolean): void {
  clearCtxHoverCloseTimer();
  ctxCardPinned.value = pinned;
  if (!ctxCardOpen.value) {
    ctxCardOpen.value = true;
    closeDropdown();
    closePermDropdown();
    addMenuOpen.value = false;
    slashOpen.value = false;
    closeMentionMenu();
    document.addEventListener('click', onDocClick, true);
  }
}

function toggleCtxCard(): void {
  if (ctxCardOpen.value && ctxCardPinned.value) {
    closeCtxCard();
    return;
  }
  openCtxCard(true);
}

function ContextSummaryContent() {
  return h(ContextSummaryBody, {
    snapshot: ctxSnapshot.value,
    ctxUsed: effectiveCtxUsed.value,
    ctxMax: effectiveCtxMax.value,
    loopControl: client.config?.value?.loopControl,
    loading: ctxLoading.value,
    error: ctxError.value,
    canCompact: canCompactContext.value,
    compactPhase: compactPhase.value,
    showDivider: true,
    showActions: !isThread.value,
    onCompact: handleCompactFromCard,
    onCancelCompact: handleCancelScheduledCompact,
  });
}

function closeCtxCard(): void {
  clearCtxHoverCloseTimer();
  ctxCardPinned.value = false;
  ctxCardOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function onCtxTriggerPointerEnter(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return;
  clearCtxHoverCloseTimer();
  if (dropdownOpen.value || permDropdownOpen.value || addMenuOpen.value) return;
  if (!ctxCardOpen.value) openCtxCard(false);
}

function onCtxCardPointerEnter(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return;
  clearCtxHoverCloseTimer();
}

function onCtxSurfacePointerLeave(event: PointerEvent): void {
  if (event.pointerType !== 'mouse' || !ctxCardOpen.value || ctxCardPinned.value) return;
  clearCtxHoverCloseTimer();
  ctxHoverCloseTimer = setTimeout(() => {
    ctxHoverCloseTimer = null;
    if (!ctxCardPinned.value) closeCtxCard();
  }, 150);
}

function toggleAddMenu(): void {
  addMenuOpen.value = !addMenuOpen.value;
  if (addMenuOpen.value) {
    closeDropdown();
    closePermDropdown();
    closeCtxCard();
    closeSlashMenu();
    closeMentionMenu();
    document.addEventListener('click', onDocClick, true);
    void nextTick(() => {
      const root = isMobile.value ? addSheetRef.value : addMenuRef.value;
      root?.querySelector<HTMLElement>('.am-row')?.focus();
    });
  } else if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

function closeAddMenu(): void {
  addMenuOpen.value = false;
  if (!hasAnyToolbarMenuOpen()) {
    document.removeEventListener('click', onDocClick, true);
  }
}

const addItems = computed(() => {
  const items: { id: string; icon: IconName; nameKey: string; descKey?: string; shortcutKeys?: string[]; action: () => void }[] = [];
  if (hasUpload.value) {
    items.push({ id: 'files', icon: 'attachment', nameKey: 'composer.addFiles', descKey: 'composer.addFilesDesc', action: onAddFiles });
  }
  if (props.onCaptureScreenshot !== undefined) {
    items.push({ id: 'screenshot', icon: 'screenshot', nameKey: 'composer.addScreenshot', descKey: 'composer.addScreenshotDesc', shortcutKeys: props.screenshotShortcutKeys, action: onAddScreenshot });
  }
  if (isMobile.value) {
    items.push({ id: 'slash', icon: 'terminal', nameKey: 'composer.addSlash', descKey: 'composer.addSlashDesc', action: onAddSlashMenu });
    items.push({ id: 'mention', icon: 'at', nameKey: 'composer.addMention', descKey: 'composer.addMentionDesc', action: onAddMentionMenu });
  }
  if (!isProjectSession.value) {
    items.push({ id: 'goal', icon: 'target', nameKey: 'status.goalLabel', descKey: 'composer.addGoalDesc', action: onAddGoalMode });
    items.push({ id: 'plan', icon: 'file-edit', nameKey: 'status.planLabel', descKey: 'composer.addPlanDesc', action: onAddPlanMode });
    items.push({ id: 'swarm', icon: 'sparkles', nameKey: 'status.swarmLabel', descKey: 'composer.addSwarmDesc', action: onAddSwarmMode });
    if (towerEnabled.value) {
      items.push({ id: 'tower', icon: 'tower', nameKey: 'status.towerLabel', descKey: 'composer.addTowerDesc', action: onAddTowerMode });
    }
  }
  if (uiPluginsEnabled.value) {
    items.push({ id: 'plugin-dev', icon: 'plugin', nameKey: 'status.pluginDevLabel', descKey: 'composer.addPluginDevDesc', action: onAddPluginDevMode });
  }
  if (isSecondary.value) {
    return items.filter((item) => item.id === 'files');
  }
  return items;
});

function selectAddItem(item: { id?: string; action: () => void }): void {
  item.action();
  if (isMobile.value && item.id === 'files') return;
  focus();
}

function onAddMenuKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    closeAddMenu();
    focus();
    return;
  }
  if (e.key === 'Tab') {
    closeAddMenu();
    return;
  }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const root = isMobile.value ? addSheetRef.value : addMenuRef.value;
  const items = Array.from(root?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
  items[next]?.focus();
}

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
  if (!swarmOn.value) void client.toggleSwarmMode();
}

function onAddTowerMode(): void {
  closeAddMenu();
  if (!towerOn.value) void client.toggleTowerMode();
}

function onAddPluginDevMode(): void {
  closeAddMenu();
  if (!pluginDevOn.value) togglePluginDevMode();
}

function onDocClick(e: MouseEvent): void {
  const target = e.target as Node;
  const insideToolbar = toolbarRef.value?.contains(target) ?? false;
  const insideAddMenu = addMenuRef.value?.contains(target) ?? false;
  const insideCtxSheet = target instanceof Element && target.closest('.m-ctx-sheet-body') !== null;
  if (!insideToolbar && !insideAddMenu && !insideCtxSheet) {
    closeDropdown();
    closePermDropdown();
    closeCtxCard();
    closeAddMenu();
  }
}

onUnmounted(() => {
  clearCtxHoverCloseTimer();
  document.removeEventListener('click', onDocClick, true);
});

const effectiveCtxUsed = computed(() =>
  isThread.value ? (props.ctxUsedOverride ?? ctxSnapshot.value?.tokens.used ?? 0) : (status.value?.ctxUsed ?? 0),
);
const effectiveCtxMax = computed(() =>
  isThread.value ? (props.ctxMaxOverride ?? ctxSnapshot.value?.tokens.max ?? 0) : (status.value?.ctxMax ?? 0),
);
const showCtxBreakdown = computed(() => isThread.value || contextInspectorEnabled.value);

const pct = computed(() => {
  const max = effectiveCtxMax.value;
  if (max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.ceil((effectiveCtxUsed.value / max) * 100)));
});

const ctxCardUsage = computed(() =>
  resolveContextUsageParts(
    ctxSnapshot.value,
    effectiveCtxUsed.value,
    effectiveCtxMax.value,
    client.config?.value?.loopControl,
    {
      used: (n) => t('inspector.usedAmount', { n }),
      usedShare: (pct) => t('inspector.usedShare', { pct }),
      total: (n) => t('inspector.totalAmount', { n }),
    },
  ),
);

const ctxTooltip = computed(() => {
  const usedRaw = effectiveCtxUsed.value;
  const maxRaw = effectiveCtxMax.value;
  const used = formatTokens(usedRaw);
  const max = formatTokens(maxRaw);
  const base = showCtxBreakdown.value && maxRaw > 0
    ? t('inspector.ringTooltipWithMax', { used, remaining: formatTokens(Math.max(0, maxRaw - usedRaw)), max, pct: pct.value })
    : t('status.ctxTooltip', { used, max, pct: pct.value });
  if (compactPhase.value === 'queued') return `${t('inspector.compactQueued')} · ${base}`;
  if (compactPhase.value === 'compacting') return `${t('inspector.compactingContext')} · ${base}`;
  return base;
});

async function refreshCtxSnapshot(options?: ReadRequestOptions): Promise<void> {
  const sid = sessionId.value;
  const agentId = isThread.value ? props.targetAgentId : undefined;
  if (!ctxCardOpen.value || !sid) {
    ctxLoading.value = false;
    return;
  }
  if (ctxSnapshot.value && (ctxSnapshot.value.session_id !== sid || (agentId !== undefined && ctxSnapshot.value.agent_id !== agentId))) {
    ctxSnapshot.value = null;
  }
  const token = ++ctxFetchToken;
  ctxLoading.value = true;
  ctxError.value = '';
  try {
    const next = await getClientApi().getSessionContextSummary(sid, agentId, options);
    if (token !== ctxFetchToken || !ctxCardOpen.value || sessionId.value !== sid) return;
    ctxSnapshot.value = next;
  } catch (err) {
    if (token !== ctxFetchToken || !ctxCardOpen.value || sessionId.value !== sid) return;
    if (err instanceof Error && err.name === 'AbortError') return;
    ctxError.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (token === ctxFetchToken) ctxLoading.value = false;
  }
}

watch(sessionId, () => {
  ctxSnapshot.value = null;
  ctxError.value = '';
  ctxLoading.value = false;
  closeCtxCard();
});

const canCompactContext = computed(() => {
  if (!ctxCardOpen.value || !sessionId.value) return false;
  if (running.value || client.turns?.value === undefined) return true;
  return client.turns.value.length > 0;
});

watch(
  [ctxCardOpen, sessionId, () => status.value?.ctxUsed, () => running.value, compacting],
  ([open, sid, used, isRunning, isCompacting], [wasOpen, prevSid, prevUsed, wasRunning, wasCompacting]) => {
    if (!open) {
      ctxLoading.value = false;
      return;
    }
    if (
      wasOpen &&
      sid === prevSid &&
      used === prevUsed &&
      isRunning === wasRunning &&
      isCompacting &&
      !wasCompacting
    ) {
      return;
    }
    void refreshCtxSnapshot(wasOpen ? sessionObservationOptions(sid ?? undefined) : undefined).then(() => {
      if (ctxCardOpen.value) void nextTick(clampCtxCardToViewport);
    });
  },
);

function handleCompactFromCard(): void {
  closeCtxCard();
  emit('command', { cmd: '/compact', attachments: [], preserveDraft: true });
}

function handleCancelScheduledCompact(): void {
  closeCtxCard();
  void client.cancelScheduledCompaction?.();
}

function onCtxCardKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !ctxCardOpen.value) return;
  event.preventDefault();
  closeCtxCard();
  ctxBtnRef.value?.focus();
}

const effectiveModelId = computed(() =>
  isThread.value && props.modelIdOverride ? props.modelIdOverride : status.value?.modelId,
);
const effectiveThinking = computed<ThinkingLevel>(() =>
  isThread.value && props.thinkingOverride !== undefined ? props.thinkingOverride : (thinking.value ?? 'off'),
);
const currentModel = computed(() =>
  models.value?.find((m) => m.id === effectiveModelId.value),
);
const thinkingLevel = computed(() => effectiveThinkingLevel(currentModel.value, effectiveThinking.value));

function formatThinkingSuffix(model: AppModel | undefined, level: ThinkingLevel): string {
  if (!isThinkingOn(level)) return '';
  const hasEfforts = (model?.supportEfforts?.length ?? 0) > 0;
  if (hasEfforts && level !== 'on') return t('composer.thinkingSuffixEffort', { level: effortLabel(level) });
  return t('composer.thinkingSuffix');
}

const thinkingSuffix = computed(() => formatThinkingSuffix(currentModel.value, thinkingLevel.value));

const planOn = computed(() => planArmed.value === true || planMode.value === true);
const swarmOn = computed(() => swarmMode.value === true);
const towerOn = computed(() => towerMode.value === true);
const pluginDevOn = computed(() => pluginDevMode.value === true);
const goalStatus = computed(() => goal.value?.status ?? activationBadges.value?.goal?.status ?? null);
const goalActive = computed(() => goalStatus.value !== null && goalStatus.value !== 'complete');

const workMode = computed<'plan' | 'goal' | null>(() =>
  isSecondary.value || isProjectSession.value ? null : goalMode.value ? 'goal' : planArmed.value ? 'plan' : null,
);
function clearWorkMode(): void {
  if (workMode.value === 'goal') client.toggleGoalMode();
  else if (workMode.value === 'plan') client.togglePlanMode();
}

const PERM_MODES: { mode: PermissionMode; icon: IconName; color: string; labelKey: string; descKey: string }[] = [
  { mode: 'manual', icon: 'hand', color: 'var(--color-text)', labelKey: 'status.permissionManual', descKey: 'status.permissionManualDesc' },
  { mode: 'yolo', icon: 'shield-question', color: 'var(--color-warning)', labelKey: 'status.permissionYolo', descKey: 'status.permissionYoloDesc' },
  { mode: 'auto', icon: 'full-access', color: 'var(--color-danger)', labelKey: 'status.permissionAuto', descKey: 'status.permissionAutoDesc' },
];
const visiblePermModes = computed(() =>
  isProjectSession.value || isThread.value ? PERM_MODES.filter((opt) => opt.mode !== 'manual') : PERM_MODES,
);

const menuMeasureRef = ref<HTMLElement | null>(null);
const permissionDescriptionWidth = ref('');
const permissionMenuLeft = ref('');
const permissionMenuMaxWidth = ref('');
const permissionMenuMaxHeight = ref('');
const permMenuDropDown = ref(false);
function menuDescStyle(width: string): Record<string, string> {
  const style: Record<string, string> = {};
  if (width) style['--composer-menu-desc-width'] = width;
  return style;
}
const permissionMenuStyle = computed<Record<string, string>>(() => ({
  ...menuDescStyle(permissionDescriptionWidth.value),
  ...(permissionMenuLeft.value ? { left: permissionMenuLeft.value } : {}),
  ...(permissionMenuMaxWidth.value ? { maxWidth: permissionMenuMaxWidth.value } : {}),
  ...(permissionMenuMaxHeight.value ? { maxHeight: permissionMenuMaxHeight.value } : {}),
}));

function updatePermissionMenuPosition(): void {
  const anchor = permPillRef.value;
  const toolbar = toolbarRef.value;
  if (!anchor || !toolbar) {
    permissionMenuLeft.value = '';
    return;
  }
  permissionMenuLeft.value = `${Math.max(0, Math.round(anchor.getBoundingClientRect().left - toolbar.getBoundingClientRect().left))}px`;
}

function updateModelMenuPosition(): void {
  const anchor = modelPillRef.value;
  const toolbar = toolbarRef.value;
  if (!anchor || !toolbar) {
    modelMenuRight.value = '';
    return;
  }
  const anchorRect = anchor.getBoundingClientRect();
  modelMenuRight.value = `${Math.max(0, Math.round(toolbar.getBoundingClientRect().right - anchorRect.right))}px`;
  const viewportTop = window.visualViewport?.offsetTop ?? 0;
  webModelMenuMaxHeight.value = clampModelMenuMaxHeight(anchorRect.top - viewportTop);
}
let menuMeasureFrame: number | null = null;

function cssPx(value: string): number {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function canvasFont(style: CSSStyleDeclaration): string {
  return `${style.fontStyle || 'normal'} ${style.fontWeight || '400'} ${style.fontSize} ${style.fontFamily}`;
}

function letterSpacingPx(style: CSSStyleDeclaration): number {
  return style.letterSpacing === 'normal' ? 0 : cssPx(style.letterSpacing);
}

function measureTextWidth(text: string, style: CSSStyleDeclaration): number {
  if (!text) return 0;
  const prepared = prepareWithSegments(text, canvasFont(style), {
    letterSpacing: letterSpacingPx(style),
  });
  return measureNaturalWidth(prepared);
}

function measureMenuDescriptions(): void {
  const probe = menuMeasureRef.value?.querySelector<HTMLElement>('.pd-desc');
  if (!probe) return;
  const style = getComputedStyle(probe);
  const permissionWidth = Math.max(
    0,
    ...PERM_MODES.map((opt) => measureTextWidth(t(opt.descKey), style)),
  );
  permissionDescriptionWidth.value = permissionWidth > 0 ? `${Math.ceil(permissionWidth)}px` : '';
}

function scheduleMenuDescriptionMeasure(): void {
  if (typeof window === 'undefined') return;
  if (menuMeasureFrame !== null) {
    window.cancelAnimationFrame(menuMeasureFrame);
  }
  void nextTick(() => {
    menuMeasureFrame = window.requestAnimationFrame(() => {
      menuMeasureFrame = null;
      measureMenuDescriptions();
    });
  });
}

watch(
  locale,
  () => {
    scheduleMenuDescriptionMeasure();
    if (slashOpen.value) updateSlashMenu();
  },
  { immediate: true },
);

onMounted(() => {
  scheduleMenuDescriptionMeasure();
  void document.fonts?.ready.then(scheduleMenuDescriptionMeasure);
});

onUnmounted(() => {
  if (menuMeasureFrame !== null) {
    window.cancelAnimationFrame(menuMeasureFrame);
    menuMeasureFrame = null;
  }
});

const permissionMode = computed(() => (isThread.value ? props.permissionOverride : status.value?.permission));

const showsPermission = computed(() => (isThread.value ? props.permissionOverride !== undefined : Boolean(status.value) && !isSideChat.value));

function choosePermission(mode: PermissionMode): void {
  if (isThread.value) emit('selectPermission', mode);
  else client.setPermission(mode);
  closePermDropdown();
}

const permInfo = computed(() => PERM_MODES.find((p) => p.mode === permissionMode.value));
const permLabel = computed(() => (permInfo.value ? t(permInfo.value.labelKey) : ''));
const permIcon = computed<IconName>(() => permInfo.value?.icon ?? 'hand');

const toolbarLabelsCollapsed = ref(false);
const modelPillCollapsed = ref(false);
const modelPillGone = ref(false);
const mpNameRef = ref<HTMLElement | null>(null);
const toolbarRightRef = ref<HTMLElement | null>(null);
let labelsCollapsedAt = 0;
let modelCollapsedAt = 0;
let modelGoneAt = 0;

function toolbarCollapseTokens(): { valveFloor: number; expandMargin: number } {
  const style = toolbarRef.value ? getComputedStyle(toolbarRef.value) : null;
  return {
    valveFloor: style ? lengthToken(style, '--composer-valve-floor', 56) : 56,
    expandMargin: style ? lengthToken(style, '--composer-valve-expand-margin', 48) : 48,
  };
}

function rightClusterOverflows(right: HTMLElement): boolean {
  const boxLeft = right.getBoundingClientRect().left;
  for (const el of right.querySelectorAll('.ctx-group, .model-pill, .stop, .send')) {
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.left < boxLeft - 1) return true;
  }
  return false;
}

function lengthToken(style: CSSStyleDeclaration, name: string, fallback: number): number {
  const raw = style.getPropertyValue(name).trim();
  const value = parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  return raw.endsWith('em') ? value * parseFloat(style.fontSize) : value;
}

function textCrushed(el: HTMLElement): boolean {
  return (
    el.scrollWidth > el.clientWidth + 1 ||
    (el.clientWidth === 0 && (el.textContent?.length ?? 0) > 0)
  );
}

function measureToolbarCollapse(): void {
  if (isMobile.value) {
    if (modelPillCollapsed.value) modelPillCollapsed.value = false;
    if (toolbarLabelsCollapsed.value) toolbarLabelsCollapsed.value = false;
    if (modelPillGone.value) modelPillGone.value = false;
    return;
  }
  const toolbar = toolbarRef.value;
  if (!toolbar) return;
  const { valveFloor, expandMargin } = toolbarCollapseTokens();
  const width = toolbar.getBoundingClientRect().width;
  const right = toolbarRightRef.value;

  if (modelPillGone.value) {
    if (width > modelGoneAt + expandMargin) {
      modelPillGone.value = false;
      void nextTick(measureToolbarCollapse);
    }
    return;
  }
  if (modelPillCollapsed.value) {
    if (width > modelCollapsedAt + expandMargin) {
      modelPillCollapsed.value = false;
      void nextTick(measureToolbarCollapse);
      return;
    }
    if (right && rightClusterOverflows(right)) {
      modelGoneAt = width;
      modelPillGone.value = true;
      if (dropdownOpen.value) closeDropdown();
      void nextTick(measureToolbarCollapse);
    }
    return;
  }
  if (toolbarLabelsCollapsed.value && width > labelsCollapsedAt + expandMargin) {
    toolbarLabelsCollapsed.value = false;
    void nextTick(measureToolbarCollapse);
    return;
  }

  const nameEl = mpNameRef.value;
  const valveExhausted =
    nameEl !== null &&
    textCrushed(nameEl) &&
    nameEl.getBoundingClientRect().width < valveFloor;
  if (!valveExhausted) return;
  if (!toolbarLabelsCollapsed.value) {
    labelsCollapsedAt = width;
    toolbarLabelsCollapsed.value = true;
  } else {
    modelCollapsedAt = width;
    modelPillCollapsed.value = true;
  }
  void nextTick(measureToolbarCollapse);
}

let toolbarLabelObserver: ResizeObserver | null = null;
onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !toolbarRef.value) return;
  toolbarLabelObserver = new ResizeObserver(measureToolbarCollapse);
  toolbarLabelObserver.observe(toolbarRef.value);
});
onUnmounted(() => {
  toolbarLabelObserver?.disconnect();
  toolbarLabelObserver = null;
});
const { fontScale } = useAppearance();
const hostSetupId = computed(() => {
  const hostId = visibleWorkspace.value?.hostId;
  if (hostId === undefined || hostsStore().displayState(hostId) !== 'ready') return undefined;
  return hostsStore().needsLogin(hostId) ? hostId : undefined;
});

function openHostSetup(): void {
  const hostId = hostSetupId.value;
  if (hostId !== undefined) openHostSettings(hostId);
}

const currentProvider = computed(() => currentModel.value?.provider ?? '');
const menuProvider = ref('');
const recentModelsSnapshot = ref<AppModel[]>([]);
const providerModelsSnapshot = ref<AppModel[]>([]);
const webModelMenuMaxHeight = ref(480);
const modelDropdownRef = ref<InstanceType<typeof ModelSelectMenu> | null>(null);
const menuDraftModelId = ref<string | undefined>(status.value?.modelId);
const menuDraftEffortSegment = ref<string>();
let menuSelectionPicked = false;
let menuOpenedSessionId: string | null | undefined;
let menuTargetSessionId: string | null | undefined;
let menuAnchorModelId: string | undefined;
let menuOpenedInSheet = false;
let discardMenuDraftOnClose = false;

const menuModel = computed(() =>
  models.value?.find((model) => model.id === menuDraftModelId.value) ?? currentModel.value,
);
const menuDefaultThinkingLevel = computed(() =>
  effectiveThinkingLevel(
    menuModel.value,
    thinkingLevelForModelSwitch(
      menuModel.value,
      menuTargetSessionId === sessionId.value ? thinking.value : undefined,
      menuTargetSessionId !== sessionId.value || menuModel.value?.id !== currentModel.value?.id,
    ),
  ),
);
const menuThinkingLevel = computed(() =>
  menuDraftEffortSegment.value === undefined
    ? menuDefaultThinkingLevel.value
    : commitLevel(menuModel.value, menuDraftEffortSegment.value),
);

const previewingCurrentSession = computed(
  () => dropdownOpen.value && menuOpenedSessionId === sessionId.value && menuTargetSessionId === sessionId.value,
);
const pillModelLabel = computed(() => {
  if (previewingCurrentSession.value && menuModel.value !== undefined) {
    return menuModel.value.displayName || menuModel.value.model;
  }
  if (isThread.value) {
    return currentModel.value?.displayName || currentModel.value?.model || effectiveModelId.value || status.value?.model || '';
  }
  return status.value?.model ?? '';
});
const pillThinkingSuffix = computed(() =>
  previewingCurrentSession.value
    ? formatThinkingSuffix(menuModel.value, menuThinkingLevel.value)
    : thinkingSuffix.value,
);
const modelIconLabel = computed(() => `${pillModelLabel.value}${pillThinkingSuffix.value}`);

watch(
  [
    permLabel,
    swarmOn,
    towerOn,
    pluginDevOn,
    pillThinkingSuffix,
    pillModelLabel,
    () => stopButtonVisible.value,
    gateVerdict,
    hostSetupId,
    () => models.value?.length,
    fontScale,
    locale,
  ],
  () => {
    if (toolbarLabelsCollapsed.value) toolbarLabelsCollapsed.value = false;
    if (modelPillCollapsed.value) modelPillCollapsed.value = false;
    if (modelPillGone.value) modelPillGone.value = false;
    void nextTick(measureToolbarCollapse);
  },
);
onMounted(() => {
  void document.fonts?.ready.then(measureToolbarCollapse);
});

const menuProviders = computed(() =>
  orderedModelProviders(models.value ?? []).map((id) => ({ id, label: providerDisplayName(id, t, providerCatalog.activeProviders) })),
);

function syncModelMenuSnapshots(catalog: readonly AppModel[], anchorModelId: string | undefined): void {
  recentModelsSnapshot.value = recentModelsForMenu(catalog, recentIds.value ?? [], anchorModelId);
  providerModelsSnapshot.value = menuProvider.value
    ? providerModelsForMenu(catalog, menuProvider.value, anchorModelId)
    : [];
}

function prepareModelMenu(targetSid?: string): void {
  const catalog = models.value ?? [];
  menuOpenedSessionId = sessionId.value;
  menuTargetSessionId = typeof targetSid === 'string' ? targetSid : sessionId.value;
  menuOpenedInSheet = isMobile.value;
  discardMenuDraftOnClose = false;
  const isBackgroundTarget =
    menuTargetSessionId !== null && menuTargetSessionId !== undefined && menuTargetSessionId !== sessionId.value;
  const initialModelId = isBackgroundTarget
    ? sessionsStore().sessions.find((session) => session.id === menuTargetSessionId)?.model
    : effectiveModelId.value;
  const initialModel = catalog.find((model) => model.id === initialModelId);
  menuAnchorModelId = initialModelId;
  menuDraftModelId.value = initialModelId;
  menuDraftEffortSegment.value = undefined;
  menuSelectionPicked = false;
  menuProvider.value = initialModel?.provider || currentProvider.value || orderedModelProviders(catalog)[0] || '';
  syncModelMenuSnapshots(catalog, initialModelId);
}

watch(models, (catalog) => {
  if (!dropdownOpen.value) return;
  const nextCatalog = catalog ?? [];
  if (menuProvider.value === '' || !nextCatalog.some((model) => model.provider === menuProvider.value)) {
    menuProvider.value =
      nextCatalog.find((model) => model.id === menuAnchorModelId)?.provider ||
      currentProvider.value ||
      orderedModelProviders(nextCatalog)[0] ||
      '';
  }
  const draftModel =
    menuDraftModelId.value === undefined
      ? undefined
      : nextCatalog.find((model) => model.id === menuDraftModelId.value);
  if (menuDraftModelId.value !== undefined && draftModel === undefined) {
    menuDraftModelId.value = nextCatalog.some((model) => model.id === menuAnchorModelId)
      ? menuAnchorModelId
      : undefined;
    menuDraftEffortSegment.value = undefined;
  } else if (
    menuDraftEffortSegment.value !== undefined &&
    !levelDeclaredBy(draftModel, menuDraftEffortSegment.value)
  ) {
    menuDraftEffortSegment.value = undefined;
  }
  syncModelMenuSnapshots(nextCatalog, menuAnchorModelId);
});

const menuEffortDescriptions = computed<Record<string, string>>(() => {
  if (menuModel.value?.provider !== MANAGED_KIMI_CODE_PROVIDER_ID) return {};
  const config = effortSwitchStore().config;
  if (config?.descriptions?.enable !== true) return {};
  const lang = locale.value === 'zh' ? 'zh' : 'en';
  const descriptions: Record<string, string> = {};
  for (const effort of Object.keys(config.descriptions.items)) {
    const text = resolveEffortDescription(config, effort, lang);
    if (text !== undefined) descriptions[effort] = text;
  }
  return descriptions;
});

const modelSelectMenuPayload = computed<ModelSelectMenuPayload>(() => ({
  models: models.value ?? [],
  recentModels: recentModelsSnapshot.value,
  providerModels: providerModelsSnapshot.value,
  providers: menuProviders.value,
  activeProvider: menuProvider.value,
  activeProviderLabel: providerDisplayName(menuProvider.value, t, providerCatalog.activeProviders),
  ...(menuModel.value?.id === undefined ? {} : { currentModelId: menuModel.value.id }),
  ...(menuThinkingLevel.value === undefined ? {} : { currentEffort: menuThinkingLevel.value }),
  effortDescriptions: menuEffortDescriptions.value,
}));

function onModelSelectAction(action: ModelSelectMenuAction): void {
  const catalog = models.value ?? [];
  if (action.type === 'select-provider') {
    if (!catalog.some((model) => model.provider === action.providerId)) return;
    menuProvider.value = action.providerId;
    providerModelsSnapshot.value = providerModelsForMenu(catalog, action.providerId, menuDraftModelId.value);
    return;
  }
  if (action.type === 'select-effort') {
    if (!levelDeclaredBy(menuModel.value, action.effort)) return;
    menuDraftEffortSegment.value = action.effort;
    menuSelectionPicked = true;
    return;
  }
  if (action.type === 'select-option') return;
  const selected = catalog.find((model) => model.id === action.modelId);
  if (selected === undefined) return;
  menuSelectionPicked = true;
  if (selected.id !== menuDraftModelId.value) menuDraftEffortSegment.value = undefined;
  menuDraftModelId.value = selected.id;
  if (action.effort !== undefined) {
    menuDraftEffortSegment.value = levelDeclaredBy(selected, action.effort) ? action.effort : undefined;
  }
  if (action.fromSearch === true) {
    menuProvider.value = selected.provider;
    providerModelsSnapshot.value = providerModelsForMenu(catalog, selected.provider, selected.id);
  }
}

function commitModelMenuDraft(): void {
  if (discardMenuDraftOnClose) {
    discardMenuDraftOnClose = false;
    return;
  }
  const modelId = menuDraftModelId.value;
  const targetSid = menuTargetSessionId;
  if (modelId === undefined || sessionId.value !== menuOpenedSessionId) return;
  if (targetSid !== null && targetSid !== undefined && targetSid !== sessionId.value) {
    if (menuThinkingLevel.value !== undefined) void client.setSessionModel(targetSid, modelId, menuThinkingLevel.value);
    return;
  }
  const effort =
    menuDraftEffortSegment.value !== undefined && menuThinkingLevel.value !== menuDefaultThinkingLevel.value
      ? menuThinkingLevel.value
      : undefined;
  if (isThread.value) {
    if (menuSelectionPicked || modelId !== effectiveModelId.value || effort !== undefined) {
      props.onSelectModelOverride?.(modelId, effort ?? menuThinkingLevel.value);
    }
    return;
  }
  void applyModelMenuDraft(
    { modelId, ...(effort === undefined ? {} : { effort }), picked: menuSelectionPicked },
    {
      currentModelId: status.value?.modelId,
      currentSessionId: sessionId.value,
      getCurrentModelId: () => status.value?.modelId,
      getCurrentSessionId: () => sessionId.value,
      selectModel: (id) => client.selectModel(id),
      setThinking: (level) => client.setThinking(level),
      saveSelection: (id) => client.saveModelSelection(id),
    },
  );
}

function dismissModelMenu(): void {
  discardMenuDraftOnClose = true;
  closeDropdown();
}

const showSignIn = computed(() => gateVerdict.value === 'login');
const showPickModel = computed(() => gateVerdict.value === 'pick-model');
const showConfigureModel = computed(() => gateVerdict.value === 'configure-model');

const permDropdownRef = ref<MenuHandle | null>(null);

function clampToolbarPopupToViewport(options: {
  menu: HTMLElement | null;
  anchor: HTMLElement | null;
  align: 'left' | 'right' | 'center';
  setOffset: (value: string) => void;
  setMaxWidth: (value: string) => void;
  setMaxHeight: (value: string) => void;
  setDropDown: (value: boolean) => void;
}): void {
  const { menu, anchor, align, setOffset, setMaxWidth, setMaxHeight, setDropDown } = options;
  const toolbar = toolbarRef.value;
  if (!menu || !toolbar) return;
  const style = getComputedStyle(menu);
  const gap = cssPx(style.getPropertyValue('--space-1')) || 4;
  const margin = cssPx(style.getPropertyValue('--space-2')) || 8;
  const vv = window.visualViewport;
  const viewportTop = vv?.offsetTop ?? 0;
  const viewportBottom = viewportTop + (vv?.height ?? window.innerHeight);
  const rect = toolbar.getBoundingClientRect();
  if (rect.width > 0) {
    const viewportLeft = vv?.offsetLeft ?? 0;
    const viewportRight = viewportLeft + (vv?.width ?? window.innerWidth);
    const minLeft = Math.min(rect.right, Math.max(rect.left, viewportLeft + margin));
    const maxRight = Math.max(minLeft, Math.min(rect.right, viewportRight - margin));
    const availableWidth = Math.max(0, Math.floor(maxRight - minLeft));
    if (availableWidth > 0) {
      const maxWidthPx = `${availableWidth}px`;
      menu.style.maxWidth = maxWidthPx;
      setMaxWidth(maxWidthPx);
      if (anchor) {
        const anchorRect = anchor.getBoundingClientRect();
        if (anchorRect.width > 0) {
          if (align === 'right') {
            menu.style.right = '0px';
          } else {
            menu.style.left = '0px';
            menu.style.right = 'auto';
          }
          const menuW = Math.min(menu.offsetWidth, availableWidth);
          if (align === 'right') {
            const rightEdge = Math.min(Math.max(anchorRect.right, minLeft + menuW), maxRight);
            const offsetPx = `${Math.round(rect.right - rightEdge)}px`;
            menu.style.right = offsetPx;
            setOffset(offsetPx);
          } else if (align === 'center') {
            const centeredLeft = anchorRect.left + anchorRect.width / 2 - menuW / 2;
            const leftEdge = Math.max(Math.min(centeredLeft, maxRight - menuW), minLeft);
            const offsetPx = `${Math.round(leftEdge - rect.left)}px`;
            menu.style.left = offsetPx;
            setOffset(offsetPx);
          } else {
            const leftEdge = Math.max(Math.min(anchorRect.left, maxRight - menuW), minLeft);
            const offsetPx = `${Math.round(leftEdge - rect.left)}px`;
            menu.style.left = offsetPx;
            setOffset(offsetPx);
          }
        }
      }
    }
  }
  const above = rect.top - viewportTop - gap - margin;
  const below = viewportBottom - rect.bottom - gap - margin;
  if (menu.offsetHeight > above && below > above) {
    setDropDown(true);
    setMaxHeight(`${Math.max(Math.floor(below), 0)}px`);
  } else {
    setDropDown(false);
    setMaxHeight(`${Math.max(Math.floor(above), 0)}px`);
  }
}

function clampModelMenuToViewport(): void {
  updateModelMenuPosition();
}

function clampPermissionMenuToViewport(): void {
  clampToolbarPopupToViewport({
    menu: menuElement(permDropdownRef.value),
    anchor: permPillRef.value,
    align: 'left',
    setOffset: (value) => { permissionMenuLeft.value = value; },
    setMaxWidth: (value) => { permissionMenuMaxWidth.value = value; },
    setMaxHeight: (value) => { permissionMenuMaxHeight.value = value; },
    setDropDown: (value) => { permMenuDropDown.value = value; },
  });
}

function clampCtxCardToViewport(): void {
  if (isMobile.value) return;
  clampToolbarPopupToViewport({
    menu: menuElement(ctxCardRef.value),
    anchor: ctxBtnRef.value,
    align: 'center',
    setOffset: (value) => { ctxCardLeft.value = value; },
    setMaxWidth: (value) => { ctxCardMaxWidth.value = value; },
    setMaxHeight: (value) => { ctxCardMaxHeight.value = value; },
    setDropDown: (value) => { ctxCardDropDown.value = value; },
  });
}

function onViewportResize(): void {
  if (!isMobile.value) closeDropdown();
  closePermDropdown();
  closeCtxCard();
}

function addModelMenuViewportListeners(): void {
  window.addEventListener('resize', onViewportResize);
  window.visualViewport?.addEventListener('resize', onViewportResize);
}

function removeModelMenuViewportListeners(): void {
  window.removeEventListener('resize', onViewportResize);
  window.visualViewport?.removeEventListener('resize', onViewportResize);
}

watch([dropdownOpen, permDropdownOpen, ctxCardOpen], ([modelOpen, permOpen, ctxOpen]) => {
  if (modelOpen || permOpen || ctxOpen) addModelMenuViewportListeners();
  else removeModelMenuViewportListeners();
});

watch(ctxCardOpen, async (open) => {
  if (!open) return;
  ctxCardDropDown.value = false;
  ctxCardLeft.value = '';
  ctxCardMaxWidth.value = '';
  ctxCardMaxHeight.value = '';
  await nextTick();
  clampCtxCardToViewport();
});

watch(dropdownOpen, async (open) => {
  if (!open || isMobile.value) return;
  updateModelMenuPosition();
  await nextTick();
  modelDropdownRef.value?.el?.focus();
});

watch(permDropdownOpen, async (open) => {
  if (!open) return;
  permMenuDropDown.value = false;
  permissionMenuMaxWidth.value = '';
  permissionMenuMaxHeight.value = '';
  await nextTick();
  clampPermissionMenuToViewport();
});

watch(
  [
    pillThinkingSuffix,
    permissionDescriptionWidth,
    pillModelLabel,
    () => models.value?.length,
    () => recentModelsSnapshot.value.length,
    locale,
    fontScale,
  ],
  () => {
    if (dropdownOpen.value && !isMobile.value) void nextTick(clampModelMenuToViewport);
    if (permDropdownOpen.value) void nextTick(clampPermissionMenuToViewport);
  },
);

onUnmounted(() => {
  removeModelMenuViewportListeners();
});

const nativeMenuHost = useComposerNativeMenuHost();
const nativeMenuId = `composer-${++composerMenuSequence}`;
const nativePermissionItems = computed<NativeMenuItem[]>(() => visiblePermModes.value.map(option => ({
  kind: 'item', id: option.mode, label: t(option.labelKey), description: t(option.descKey), icon: option.icon,
  selected: option.mode === permissionMode.value,
  ...(option.mode === 'manual' ? {} : { tone: option.mode === 'auto' ? 'danger' as const : 'warning' as const }),
})));
const nativePermissionMenu = nativeMenuHost?.register({
  id: `${nativeMenuId}-permission`, width: 220, autoWidth: true, placement: 'top-start',
  items: () => nativePermissionItems.value,
  onSelect: id => { if (visiblePermModes.value.some(option => option.mode === id)) choosePermission(id as PermissionMode); },
});
const nativeModelMenu = nativeMenuHost?.register({
  id: `${nativeMenuId}-models`, width: 240, maxHeight: 480, placement: 'top-end',
  items: () => [],
  modelMenu: () => modelSelectMenuPayload.value,
  onSelect: () => {},
  onModelAction: onModelSelectAction,
  onClose: (payload) => { if (payload.reason !== 'escape') commitModelMenuDraft(); },
});
if (nativePermissionMenu !== undefined) watch(nativePermissionMenu.open, open => { permDropdownOpen.value = open; });
if (nativeModelMenu !== undefined) watch(nativeModelMenu.open, open => { dropdownOpen.value = open; });
watch(permDropdownOpen, open => { if (!open) nativePermissionMenu?.close(); });
watch(dropdownOpen, (open, wasOpen) => {
  if (open) return;
  nativeModelMenu?.close();
  if (wasOpen && (!nativeModelMenu?.available || menuOpenedInSheet)) commitModelMenuDraft();
});
watch(effectiveModelId, (modelId) => {
  if (!dropdownOpen.value) menuDraftModelId.value = modelId;
});
watchEffect(() => { if (nativePermissionMenu?.open.value) nativePermissionMenu.refresh(); });
watchEffect(() => { if (nativeModelMenu?.open.value) nativeModelMenu.refresh(); });
watch(() => client.activeSessionId.value, () => { closeDropdown(); closePermDropdown(); });
</script>

<template>
  <div
    class="composer"
    :class="{ 'drag-over': isDragOver, expanded }"
    @dragover="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
  >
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
    <div class="composer-card" :class="{ 'labels-collapsed': toolbarLabelsCollapsed, 'has-media': activeMediaEntries.length > 0 }">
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

        <Transition name="ui-menu-pop">
          <div v-if="addMenuOpen && !isMobile" ref="addMenuRef" class="add-menu" @click.stop @keydown="onAddMenuKeydown">
            <div ref="addScrollRef" class="am-scroll" role="menu" @scroll="onAddMenuScroll">
              <div v-for="item in addItems" :key="item.id" class="am-entry">
                <button
                  type="button"
                  class="am-row"
                  role="menuitem"
                  @mousedown.prevent
                  @click="selectAddItem(item)"
                >
                  <span class="am-icon"><Icon :name="item.icon" size="sm" /></span>
                  <span class="am-name">{{ t(item.nameKey) }}</span>
                  <span v-if="item.descKey" class="am-desc">{{ t(item.descKey) }}</span>
                </button>
                <ComposerScreenshotShortcut
                  v-if="item.id === 'screenshot' && props.onConfigureScreenshotShortcut"
                  class="am-shortcut"
                  :keys="item.shortcutKeys ?? []"
                  :unavailable="props.screenshotShortcutUnavailable"
                  :failure-reason="props.screenshotShortcutFailureReason"
                  @configure="onConfigureScreenshotShortcut"
                />
                <Kbd v-else-if="item.shortcutKeys?.length" class="am-shortcut" :keys="item.shortcutKeys" />
              </div>
            </div>
            <div v-if="addThumb" class="scroll-thumb" :style="{ top: `${addThumb.top}px`, height: `${addThumb.height}px` }" />
          </div>
        </Transition>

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

      <div ref="toolbarRef" class="toolbar" :inert="composerStatusNote !== undefined || undefined">
        <div ref="menuMeasureRef" class="menu-measure" aria-hidden="true">
          <span class="pd-desc" />
        </div>

        <div class="toolbar-left">
          <IconButton
            v-if="isSecondary && hasUpload"
            class="composer-attach"
            size="md"
            :label="t('composer.addFilesDesc')"
            :tooltip="t('composer.addFilesDesc')"
            @mousedown.prevent
            @click.stop="onAddFiles"
          >
            <Icon name="attachment" />
          </IconButton>
          <IconButton
            v-else-if="!isSecondary"
            class="composer-attach"
            size="md"
            :label="t('composer.addMenu')"
            :tooltip="t('composer.addMenu')"
            aria-haspopup="menu"
            :aria-expanded="addMenuOpen"
            @mousedown.prevent
            @click.stop="toggleAddMenu"
          >
            <Icon name="plus" />
          </IconButton>

          <Tooltip v-if="showsPermission" :text="toolbarLabelsCollapsed ? permLabel : null">
            <span
              ref="permPillRef"
              class="perm-pill"
              :class="['perm-' + permissionMode, { open: permDropdownOpen }]"
              role="button"
              tabindex="0"
              :aria-label="permLabel"
              @click.stop="togglePermDropdown"
              @keydown.enter="togglePermDropdown"
              @keydown.space.prevent="togglePermDropdown"
            >
              <Icon class="perm-pill-icon" :name="permIcon" size="md" />
              <span class="perm-pill-label">{{ permLabel }}</span>
            </span>
          </Tooltip>

          <Transition name="ui-menu-pop">
            <Menu
              v-if="permDropdownOpen && showsPermission && (!nativePermissionMenu?.available || isMobile)"
              ref="permDropdownRef"
              class="perm-dropdown"
              :class="{ 'flip-down': permMenuDropDown }"
              :style="permissionMenuStyle"
              @click.stop
            >
              <MenuItem
                v-for="opt in visiblePermModes"
                :key="opt.mode"
                class="pd-row"
                :class="{ 'is-current': opt.mode === permissionMode }"
                :active="opt.mode === permissionMode"
                role="menuitemradio"
                :aria-checked="opt.mode === permissionMode"
                @click="choosePermission(opt.mode)"
              >
                <span class="pd-icon"><Icon :name="opt.icon" size="md" :style="{ color: opt.color }" /></span>
                <span class="pd-info">
                  <span class="pd-name" :style="{ color: opt.color }">{{ t(opt.labelKey) }}</span>
                  <span class="pd-desc">{{ t(opt.descKey) }}</span>
                </span>
                <span class="pd-check"><Icon v-if="opt.mode === permissionMode" name="check" size="sm" style="color: var(--color-accent)" /></span>
              </MenuItem>
            </Menu>
          </Transition>

          <Tooltip v-if="readOnlyReason" :text="readOnlyReason">
            <span class="read-only-note" tabindex="0" role="note" :aria-label="`${t('composer.readOnly')}. ${readOnlyReason}`">
              <Icon name="eye" size="md" />
              <span class="read-only-label">{{ t('composer.readOnly') }}</span>
            </span>
          </Tooltip>

          <span v-if="swarmOn && !isSecondary && !isProjectSession" class="swarm-chip">
            <Tooltip :text="t('status.swarmTooltip')">
              <Icon class="swarm-ic" name="sparkles" size="md" />
              <span class="swarm-label">{{ t('status.swarmLabel') }}</span>
            </Tooltip>
            <IconButton
              class="swarm-x"
              size="sm"
              :label="t('status.swarmDismiss')"
              :tooltip="t('status.swarmDismiss')"
              @mousedown.prevent
              @click.stop="void client.toggleSwarmMode()"
            >
              <Icon name="close" size="sm" />
            </IconButton>
          </span>

          <span v-if="towerOn && towerEnabled && !isSecondary && !isProjectSession" class="tower-chip">
            <Icon class="tower-ic" name="tower" size="md" />
            <span class="tower-label">{{ t('status.towerLabel') }}</span>
            <IconButton
              class="tower-x"
              size="sm"
              :label="t('status.towerDismiss')"
              :tooltip="t('status.towerDismiss')"
              @mousedown.prevent
              @click.stop="void client.toggleTowerMode()"
            >
              <Icon name="close" size="sm" />
            </IconButton>
          </span>

          <span v-if="pluginDevOn && uiPluginsEnabled && !isSideChat" class="plugin-dev-chip">
            <Tooltip :text="t('status.pluginDevTooltip')">
              <Icon class="plugin-dev-ic" name="plugin" size="md" />
              <span class="plugin-dev-label">{{ t('status.pluginDevLabel') }}</span>
            </Tooltip>
            <IconButton
              class="plugin-dev-x"
              size="sm"
              :label="t('status.pluginDevDismiss')"
              :tooltip="t('status.pluginDevDismiss')"
              @mousedown.prevent
              @click.stop="togglePluginDevMode()"
            >
              <Icon name="close" size="sm" />
            </IconButton>
          </span>

        </div>

        <div ref="toolbarRightRef" class="toolbar-right">
          <template v-if="status && !hideContext && !isSideChat">
            <button
              v-if="showCtxBreakdown"
              ref="ctxBtnRef"
              type="button"
              class="ctx-group ctx-trigger"
              :class="{ open: ctxCardOpen, 'is-queued': compactPhase === 'queued' }"
              aria-haspopup="dialog"
              :aria-expanded="ctxCardOpen"
              :aria-label="ctxTooltip"
              @pointerenter="onCtxTriggerPointerEnter"
              @pointerleave="onCtxSurfacePointerLeave"
              @click.stop="toggleCtxCard"
              @keydown="onCtxCardKeydown"
            >
              <ContextRing :pct="pct" :indeterminate="compacting" />
              <Icon v-if="compactPhase === 'queued'" class="ctx-queued-icon" name="clock" size="sm" />
            </button>
            <Tooltip v-else :text="ctxTooltip">
              <span
                class="ctx-group"
                role="img"
                tabindex="0"
                :aria-label="ctxTooltip"
              >
                <ContextRing :pct="pct" :indeterminate="compacting" />
              </span>
            </Tooltip>
          </template>

          <Tooltip v-if="status && !isSideChat && hostSetupId" :text="modelPillCollapsed ? t('login.configureHostModelsAction') : null">
          <button
            type="button"
            class="model-pill login-pill"
            :class="{ 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
            :aria-label="modelPillCollapsed ? t('login.configureHostModelsAction') : undefined"
            @click.stop="openHostSetup"
          >
            <Icon v-if="modelPillCollapsed" name="bolt" size="md" />
            <template v-else>
              <Icon name="bolt" size="sm" />
              <span ref="mpNameRef" class="mp-name">{{ t('login.configureHostModelsAction') }}</span>
            </template>
          </button>
          </Tooltip>
          <Tooltip v-else-if="status && !isSideChat && (gateVerdict === 'ok' || (gateVerdict === 'upgrade' && currentModel))" :text="modelPillCollapsed ? modelIconLabel : null">
          <button
            ref="modelPillRef"
            type="button"
            class="model-pill"
            :class="{ open: dropdownOpen, 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
            :aria-haspopup="isMobile ? 'dialog' : 'menu'"
            :aria-expanded="dropdownOpen"
            :aria-label="modelPillCollapsed ? modelIconLabel : undefined"
            @click.stop="toggleDropdown()"
          >
            <Icon v-if="modelPillCollapsed" name="model" size="md" />
            <template v-else>
              <span ref="mpNameRef" class="mp-name">{{ pillModelLabel }}</span>
              <span v-if="pillThinkingSuffix" class="think-suffix">{{ pillThinkingSuffix }}</span>
              <Icon class="cv" name="chevron-down" size="sm" />
            </template>
          </button>
          </Tooltip>
          <Tooltip v-else-if="status && !isSideChat && (showPickModel || (gateVerdict === 'upgrade' && !currentModel))" :text="modelPillCollapsed ? t('login.pickModelAction') : null">
          <button
            ref="modelPillRef"
            type="button"
            class="model-pill"
            :class="{ open: dropdownOpen, 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
            :aria-haspopup="isMobile ? 'dialog' : 'menu'"
            :aria-expanded="dropdownOpen"
            :aria-label="modelPillCollapsed ? t('login.pickModelAction') : undefined"
            @click.stop="toggleDropdown()"
          >
            <Icon v-if="modelPillCollapsed" name="model" size="md" />
            <template v-else>
              <Icon name="model" size="sm" />
              <span ref="mpNameRef" class="mp-name">{{ t('login.pickModelAction') }}</span>
              <Icon class="cv" name="chevron-down" size="sm" />
            </template>
          </button>
          </Tooltip>
          <Tooltip v-else-if="status && !isSideChat && showConfigureModel" :text="modelPillCollapsed ? t('login.configureModelsAction') : null">
          <button
            type="button"
            class="model-pill login-pill"
            :class="{ 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
            :aria-label="modelPillCollapsed ? t('login.configureModelsAction') : undefined"
            @click.stop="emit('configureModel')"
          >
            <Icon v-if="modelPillCollapsed" name="bolt" size="md" />
            <template v-else>
              <Icon name="bolt" size="sm" />
              <span ref="mpNameRef" class="mp-name">{{ t('login.configureModelsAction') }}</span>
            </template>
          </button>
          </Tooltip>
          <!-- Signed out / no models — the pill slot becomes the sign-in entry
               (deep-links into the settings account tab). It plays the model
               pill's role in the collapse: its name is the same valve, and it
               sheds to its bare icon (then yields entirely) on the same stages. -->
          <Tooltip v-else-if="status && !isSideChat && showSignIn" :text="modelPillCollapsed ? t('login.action') : null">
          <button
            type="button"
            class="model-pill login-pill"
            :class="{ 'icon-only': modelPillCollapsed, 'model-gone': modelPillGone }"
            :aria-label="modelPillCollapsed ? t('login.action') : undefined"
            @click.stop="emit('login')"
          >
            <Icon v-if="modelPillCollapsed" name="log-in" size="md" />
            <template v-else>
              <Icon name="log-in" size="sm" />
              <span ref="mpNameRef" class="mp-name">{{ t('login.action') }}</span>
            </template>
          </button>
          </Tooltip>
          <Tooltip v-if="stopButtonVisible" :text="t(interruptArmed ? 'composer.interruptConfirm' : 'composer.interruptTitle')">
            <button
              class="stop"
              :class="{ 'is-armed': interruptArmed }"
              :aria-label="t(interruptArmed ? 'composer.interruptConfirm' : 'composer.interrupt')"
              @click="emit('interrupt')"
            >
              <span v-if="interruptArmed" class="stop-esc" aria-hidden="true">ESC</span>
              <Icon v-else name="stop" size="sm" />
            </button>
          </Tooltip>
          <Tooltip :text="sendLabel">
          <button
            class="send"
            :class="{ 'is-starting': starting }"
            :aria-label="sendLabel"
            :disabled="starting || !canSend"
            @click="handleSubmit()"
          >
            <Spinner v-if="starting" size="sm" />
            <Icon v-else name="send" size="sm" />
          </button>
          </Tooltip>
        </div>

        <Transition name="ui-menu-pop">
          <ModelSelectMenu
            v-if="dropdownOpen && status && !nativeModelMenu?.available && !isMobile"
            ref="modelDropdownRef"
            class="model-dropdown"
            :style="modelMenuStyle"
            :payload="modelSelectMenuPayload"
            :max-height="webModelMenuMaxHeight"
            @click.stop
            @action="onModelSelectAction"
            @dismiss="dismissModelMenu"
          />
        </Transition>

        <Transition name="ui-menu-pop">
          <Menu
            v-if="!isMobile && ctxCardOpen && status && !isSideChat"
            ref="ctxCardRef"
            role="dialog"
            class="ctx-card"
            :class="{ 'flip-down': ctxCardDropDown }"
            :style="ctxCardStyle"
            :aria-label="t('inspector.title')"
            @pointerenter="onCtxCardPointerEnter"
            @pointerleave="onCtxSurfacePointerLeave"
            @click.stop
            @keydown="onCtxCardKeydown"
          >
            <div class="ctx-card-head">
              <span class="ctx-card-title">{{ t('inspector.title') }}</span>
              <span v-if="ctxCardUsage" class="ctx-card-usage">
                <span>{{ ctxCardUsage.used }}</span>
                <span v-if="ctxCardUsage.detail">{{ ctxCardUsage.detail }}</span>
              </span>
            </div>

            <ContextSummaryContent />
          </Menu>
        </Transition>
      </div>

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

  <Teleport to="body">
    <ModelSelectSheet
      v-if="status && isMobile"
      :model-value="dropdownOpen"
      :payload="modelSelectMenuPayload"
      @update:model-value="(open) => { if (!open) closeDropdown(); }"
      @action="onModelSelectAction"
      @dismiss="dismissModelMenu"
    />
  </Teleport>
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
  <Teleport to="body">
    <BottomSheet
      :model-value="isMobile && addMenuOpen"
      :restore-focus-on-close="false"
      @update:model-value="onAddSheetClose"
    >
      <div ref="addSheetRef" class="msheet-add" role="menu" @keydown="onAddMenuKeydown">
        <div v-for="item in addItems" :key="item.id" class="am-entry">
          <button
            type="button"
            class="am-row"
            role="menuitem"
            @click="selectAddItem(item)"
          >
            <span class="am-icon"><Icon :name="item.icon" size="sm" /></span>
            <span class="am-name">{{ t(item.nameKey) }}</span>
            <span v-if="item.descKey" class="am-desc">{{ t(item.descKey) }}</span>
          </button>
          <ComposerScreenshotShortcut
            v-if="item.id === 'screenshot' && props.onConfigureScreenshotShortcut"
            class="am-shortcut"
            :keys="item.shortcutKeys ?? []"
            :unavailable="props.screenshotShortcutUnavailable"
            :failure-reason="props.screenshotShortcutFailureReason"
            @configure="onConfigureScreenshotShortcut"
          />
          <Kbd v-else-if="item.shortcutKeys?.length" class="am-shortcut" :keys="item.shortcutKeys" />
        </div>
      </div>
    </BottomSheet>
    <BottomSheet
      :model-value="isMobile && ctxCardOpen && Boolean(status) && !isSideChat"
      :title="t('inspector.title')"
      @update:model-value="(open) => { if (!open) closeCtxCard(); }"
    >
      <div v-if="status" class="m-ctx-sheet-body">
        <ContextSummaryContent />
      </div>
    </BottomSheet>
  </Teleport>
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
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--color-bg) 72%, transparent);
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transition:
    opacity var(--duration-base) ease,
    visibility var(--duration-base);
}
.drop-overlay.show {
  opacity: 1;
  visibility: visible;
}
.drop-card {
  padding: var(--space-4) var(--space-6);
}

.m-pred-chip {
  display: flex;
  align-items: center;
  width: fit-content;
  max-width: 100%;
  margin: 0 0 var(--space-2) auto;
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

.model-pill.model-gone { display: none; }

.composer-attach {
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  border-radius: var(--radius-full);
  flex: none;
}

.add-menu {
  position: absolute;
  bottom: calc(100% + var(--space-2));
  left: 0;
  right: 0;
  z-index: var(--z-dropdown);
  background: var(--color-menu-bg-frost);
  -webkit-backdrop-filter: var(--p-menu-backdrop);
  backdrop-filter: var(--p-menu-backdrop);
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-menu);
  padding: var(--space-1-5) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--menu-rows-seam);
  font-family: var(--font-ui);
  transform-origin: bottom left;
}
.am-scroll {
  max-height: var(--p-add-menu-h);
  margin: 0 calc(-1 * var(--menu-row-hug));
  padding: 0 var(--menu-row-hug);
  overflow-y: auto;
  scrollbar-width: none;
  display: flex;
  flex-direction: column;
  gap: var(--menu-rows-seam);
}
.am-scroll::-webkit-scrollbar { display: none; }
.scroll-thumb {
  position: absolute;
  right: var(--menu-scrollbar-edge);
  width: var(--menu-scrollbar-width);
  border-radius: var(--radius-full);
  background: var(--color-menu-scrollbar);
  transition: background var(--duration-base) var(--ease-out);
  pointer-events: none;
  z-index: var(--z-raised);
}
.add-menu:hover .scroll-thumb {
  background: var(--color-menu-scrollbar-hover);
}

.msheet-search {
  padding: 0 var(--space-4) var(--space-2);
}
.msheet-add {
  display: flex;
  flex-direction: column;
  gap: var(--menu-rows-seam);
  padding: 0 var(--menu-row-hug);
  font-family: var(--font-ui);
}
.am-entry {
  display: flex;
  align-items: center;
  margin: 0 calc(-1 * var(--menu-row-hug));
  border-radius: var(--radius-menu-row);
  transition: background var(--duration-base) var(--ease-out);
}
.am-entry:hover:not(:has(.am-shortcut button:hover)) { background: var(--color-hover); }
.am-row {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: var(--menu-row-gap-icon);
  padding: var(--menu-row-padding-block) var(--menu-row-padding-inline);
  border: none;
  border-radius: var(--radius-menu-row);
  background: none;
  cursor: pointer;
  font-size: var(--text-base);
  color: var(--color-text);
  text-align: left;
  transition: background var(--duration-base) var(--ease-out);
}
.am-row:focus-visible { background: var(--color-selected); outline: none; }
@media (hover: none) {
  .am-row {
    padding-top: var(--menu-row-touch-padding-block);
    padding-bottom: var(--menu-row-touch-padding-block);
  }
}
.am-entry:hover:not(:has(.am-shortcut button:hover)) .am-icon,
.am-row:focus-visible .am-icon { color: var(--color-text); }
.am-icon {
  flex: none;
  width: var(--p-ic-sm);
  display: flex;
  justify-content: center;
  color: var(--color-text-muted);
  transition: color var(--duration-base) var(--ease-out);
}
.am-name {
  flex: none;
  font-weight: var(--weight-medium);
}
.am-desc {
  min-width: 0;
  margin-left: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.am-shortcut {
  flex: none;
  margin-right: var(--menu-row-padding-inline);
  color: var(--color-text-muted);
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

.send {
  width: var(--composer-send-size);
  height: var(--composer-send-size);
  border-radius: var(--radius-full);
  background: var(--color-send-bg);
  color: var(--color-send-icon);
  border: none;
  box-shadow: var(--shadow-send);
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-slow) var(--ease-out), transform var(--duration-fast) var(--ease-out), box-shadow var(--duration-slow) var(--ease-out);
  position: relative;
}

.send:hover:not(:disabled) {
  background: var(--color-send-bg-hover);
  box-shadow: var(--shadow-send-hover);
}

.send:active {
  transform: scale(0.92);
}

.send:disabled {
  cursor: not-allowed;
  background: var(--color-send-bg-disabled);
  color: var(--color-send-icon-disabled);
  opacity: var(--opacity-send-disabled);
}

.send:disabled:active {
  transform: none;
}

.send.is-starting:disabled {
  background: var(--color-send-bg);
  color: var(--color-send-icon);
}
.send.is-starting :deep(.ui-spinner) {
  color: var(--color-send-icon);
}

.send.is-starting :deep(.ui-spinner__track) {
  stroke: color-mix(in srgb, var(--color-send-icon) 32%, transparent);
}

.send svg {
  flex: none;
  width: var(--composer-send-icon-size);
  height: var(--composer-send-icon-size);
}

.stop {
  width: var(--composer-send-size);
  height: var(--composer-send-size);
  border-radius: var(--radius-full);
  background: var(--color-subtle);
  color: var(--color-stop-glyph);
  border: none;
  box-shadow: var(--shadow-xs);
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.16s ease, color 0.16s ease, transform 0.12s ease;
}
.stop.is-armed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}
.stop:hover {
  background: var(--color-danger);
  color: var(--color-text-on-accent);
}
.stop:active {
  transform: scale(0.92);
}
.stop svg {
  flex: none;
  width: var(--composer-send-icon-size);
  height: var(--composer-send-icon-size);
}
.stop-esc {
  font-family: var(--font-ui);
  font-size: 12px;
  font-weight: var(--weight-semibold);
  letter-spacing: 0.02em;
  line-height: 1;
  transform: scale(0.72);
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1) var(--composer-control-inset) var(--composer-control-inset);
  position: relative;
}
@container (width < 220px) {
  .toolbar {
    flex-wrap: wrap;
  }
}

.menu-measure {
  position: absolute;
  width: max-content;
  height: 0;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
}

.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}
.toolbar-left { flex: none; overflow: hidden; }
.toolbar-right {
  flex: 1 1 auto;
  justify-content: flex-end;
}

.perm-pill,
.swarm-chip,
.tower-chip,
.plugin-dev-chip,
.model-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--composer-control-size);
  padding: 0 var(--space-3);
  border: var(--p-hairline) solid transparent;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  transition: background var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out);
}
.perm-pill {
  font-size: var(--text-sm);
}
.perm-pill::after,
.swarm-chip::after,
.tower-chip::after,
.plugin-dev-chip::after,
.model-pill::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: var(--radius-full);
  background: var(--color-hover);
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
  pointer-events: none;
}
.perm-pill:hover::after,
.swarm-chip:hover::after,
.tower-chip:hover::after,
.plugin-dev-chip:hover::after,
.model-pill:hover::after {
  opacity: 1;
}
.perm-pill.open,
.model-pill.open {
  background: var(--color-accent-soft);
}
.swarm-chip,
.tower-chip,
.plugin-dev-chip {
  cursor: default;
}
.swarm-x,
.tower-x,
.plugin-dev-x {
  margin-right: calc(var(--composer-control-size) / 2 - var(--space-3) - var(--icon-button-sm) / 2);
  color: inherit;
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
}
.swarm-chip .swarm-x,
.tower-chip .tower-x,
.plugin-dev-chip .plugin-dev-x {
  border-radius: var(--radius-full);
}
.swarm-chip:hover .swarm-x,
.swarm-x:focus-visible,
.tower-chip:hover .tower-x,
.tower-x:focus-visible,
.plugin-dev-chip:hover .plugin-dev-x,
.plugin-dev-x:focus-visible {
  opacity: 1;
}
@media (hover: none) {
  .toolbar-left {
    padding-right: var(--space-2);
  }
  .swarm-chip,
  .tower-chip,
  .plugin-dev-chip {
    margin-right: calc((var(--touch-target-min) - var(--icon-button-sm)) / 2 - var(--space-1));
  }
  .swarm-x,
  .tower-x,
  .plugin-dev-x {
    opacity: 1;
    position: relative;
  }
  .swarm-x::before,
  .tower-x::before,
  .plugin-dev-x::before {
    content: '';
    position: absolute;
    inset: calc(-1 * (var(--touch-target-min) - var(--icon-button-sm)) / 2);
  }
}

.perm-pill.perm-manual {
  color: var(--color-text-muted);
}
.perm-pill.perm-yolo {
  color: var(--color-warning);
}
.perm-pill.perm-auto {
  color: var(--color-danger);
}
.perm-pill-icon {
  flex: none;
}

.perm-pill,
.swarm-chip,
.tower-chip,
.plugin-dev-chip {
  flex: none;
  padding-left: var(--space-2);
}
.swarm-ic,
.swarm-x,
.tower-ic,
.tower-x,
.plugin-dev-ic,
.plugin-dev-x {
  flex: none;
}

.labels-collapsed .perm-pill {
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  justify-content: center;
  flex: none;
}
.labels-collapsed .perm-pill-label,
.labels-collapsed .read-only-label { display: none; }
.read-only-note {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: var(--composer-control-size);
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
  white-space: nowrap;
  cursor: default;
}
.read-only-note:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.labels-collapsed .swarm-chip,
.labels-collapsed .tower-chip,
.labels-collapsed .plugin-dev-chip {
  position: relative;
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  justify-content: center;
  flex: none;
}
.labels-collapsed .swarm-label,
.labels-collapsed .tower-label,
.labels-collapsed .plugin-dev-label { display: none; }
.labels-collapsed .swarm-ic,
.labels-collapsed .tower-ic,
.labels-collapsed .plugin-dev-ic { transition: opacity var(--duration-base) var(--ease-out); }
.labels-collapsed .swarm-chip:hover .swarm-ic,
.labels-collapsed .tower-chip:hover .tower-ic,
.labels-collapsed .plugin-dev-chip:hover .plugin-dev-ic { opacity: 0; }
.labels-collapsed .swarm-x,
.labels-collapsed .tower-x,
.labels-collapsed .plugin-dev-x {
  position: absolute;
  inset: 0;
  width: auto;
  height: auto;
  margin-right: 0;
}
@media (hover: none) {
  .labels-collapsed .swarm-chip,
  .labels-collapsed .tower-chip,
  .labels-collapsed .plugin-dev-chip {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
  }
  .labels-collapsed .swarm-chip:hover .swarm-ic,
  .labels-collapsed .tower-chip:hover .tower-ic,
  .labels-collapsed .plugin-dev-chip:hover .plugin-dev-ic { opacity: 1; }
  .labels-collapsed .swarm-x,
  .labels-collapsed .tower-x,
  .labels-collapsed .plugin-dev-x {
    inset: 0;
    width: auto;
    height: auto;
    opacity: 1;
    background: transparent;
  }
  .labels-collapsed .swarm-x::before,
  .labels-collapsed .tower-x::before,
  .labels-collapsed .plugin-dev-x::before {
    inset: auto;
    top: 0;
    right: 0;
    width: var(--p-ic-md);
    height: var(--p-ic-md);
    border-radius: var(--radius-full);
    background: var(--color-selected);
  }
  .labels-collapsed .swarm-x :deep(svg),
  .labels-collapsed .tower-x :deep(svg),
  .labels-collapsed .plugin-dev-x :deep(svg) {
    position: absolute;
    top: calc(var(--space-1-5) / 2);
    right: calc(var(--space-1-5) / 2);
    width: calc(var(--p-ic-md) - var(--space-1-5));
    height: calc(var(--p-ic-md) - var(--space-1-5));
  }
}

.ctx-group {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 2px 0;
  border-radius: var(--radius-xs);
}
.ctx-group:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.ctx-trigger {
  display: inline-flex;
  justify-content: center;
  gap: var(--space-1);
  padding: var(--space-1);
  border: 0;
  background: transparent;
  border-radius: var(--radius-full);
  cursor: pointer;
  transition: background var(--duration-base) var(--ease-out);
}
.ctx-trigger:hover {
  background: var(--color-hover);
}
.ctx-trigger.open {
  background: var(--color-accent-soft);
}
.ctx-trigger.is-queued {
  padding-right: var(--space-1-5);
  padding-left: var(--space-1-5);
  border-radius: var(--radius-md);
  background: var(--color-fill-1);
}
.ctx-queued-icon {
  color: var(--color-text-muted);
}
.ctx-trigger:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.ctx-card {
  position: absolute;
  bottom: calc(100% + var(--space-1));
  right: calc(var(--composer-control-inset) + var(--composer-send-size) + var(--space-1));
  z-index: var(--z-dropdown);
  width: 268px;
  max-width: calc(100vw - var(--space-8));
  padding: var(--space-3);
  gap: var(--space-2);
  transform-origin: bottom center;
  font-family: var(--font-ui);
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.ctx-card.flip-down {
  top: calc(100% + var(--space-1));
  bottom: auto;
  transform-origin: top center;
}

.ctx-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.ctx-card-title {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.ctx-card-usage {
  font-size: var(--text-xs);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.model-pill {
  gap: var(--space-1);
  line-height: var(--leading-normal);
  overflow: hidden;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 320px;
  transition:
    background var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out),
    transform var(--duration-fast) var(--ease-out);
}
.model-pill:active {
  transform: scale(0.97);
}
.model-pill:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.model-pill .mp-name {
  flex: 0 8 auto;
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.model-pill .think-suffix {
  color: var(--color-accent);
  font-weight: var(--weight-medium);
  flex: none;
}
.model-pill .cv {
  color: var(--color-text-quaternary);
  flex: none;
  transition:
    transform var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out);
}
.model-pill:hover .cv,
.model-pill.open .cv {
  color: var(--color-text-muted);
}
.model-pill.open .cv {
  transform: rotate(180deg);
}

.model-pill.icon-only {
  width: var(--composer-control-size);
  height: var(--composer-control-size);
  padding: 0;
  justify-content: center;
  flex: none;
}

.model-pill.login-pill {
  color: var(--color-accent);
}
.model-pill.login-pill .mp-name {
  color: var(--color-accent);
}

.model-dropdown {
  position: absolute;
  bottom: calc(100% + var(--space-2));
  right: calc(var(--composer-control-inset) + var(--composer-send-size) + var(--space-1));
  z-index: var(--z-dropdown);
  transform-origin: bottom right;
}

.add-menu,
.model-dropdown,
.perm-dropdown,
.ctx-card {
  --menu-pop-shift: 2px;
}
.perm-dropdown.flip-down,
.ctx-card.flip-down {
  --menu-pop-shift: -2px;
}

.perm-dropdown {
  position: absolute;
  bottom: calc(100% + var(--space-1));
  left: var(--composer-control-inset);
  z-index: var(--z-dropdown);
  min-width: min(220px, 100%);
  width: max-content;
  max-width: 100%;
  box-sizing: border-box;
  padding: var(--space-1);
  gap: 1px;
  transform-origin: bottom left;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.perm-dropdown.flip-down {
  top: calc(100% + var(--space-1));
  bottom: auto;
  transform-origin: top left;
}

.pd-row {
  display: grid;
  grid-template-columns: var(--p-ic-md) minmax(0, var(--composer-menu-desc-width, max-content)) var(--p-ic-sm);
  column-gap: 7px;
  row-gap: 2px;
  align-items: start;
  padding: 6px 7px;
  border-radius: var(--radius-dropdown-row);
}
.pd-row.is-current { background: var(--color-hover); }

.pd-icon {
  grid-column: 1;
  grid-row: 1;
  width: var(--p-ic-md);
  min-height: 1lh;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: var(--leading-tight);
}
.pd-row .pd-icon :deep(svg) {
  width: var(--p-ic-md);
  height: var(--p-ic-md);
  color: inherit;
}

.pd-check {
  grid-column: 3;
  grid-row: 1;
  width: var(--p-ic-sm);
  min-height: 1lh;
  color: var(--color-accent);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: var(--leading-tight);
}
.pd-row .pd-check :deep(svg) {
  width: var(--p-ic-sm);
  height: var(--p-ic-sm);
  color: inherit;
}

.pd-info {
  display: contents;
}

.pd-name {
  grid-column: 2;
  grid-row: 1;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  line-height: var(--leading-tight);
}

.pd-desc {
  grid-column: 2;
  grid-row: 2;
  width: var(--composer-menu-desc-width, auto);
  max-width: 100%;
  overflow-wrap: break-word;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  font-weight: var(--weight-caption);
  color: var(--color-text-faint);
  line-height: var(--leading-tight);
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
  .send {
    width: var(--composer-send-size);
    height: var(--composer-send-size);
    min-width: var(--composer-send-size);
    padding: 0;
    border-radius: var(--radius-full);
    font-size: 0;
    align-self: flex-end;
    position: relative;
  }
  .stop {
    width: var(--composer-send-size);
    height: var(--composer-send-size);
    min-width: var(--composer-send-size);
    padding: 0;
    border-radius: var(--radius-full);
    font-size: 0;
    align-self: flex-end;
    position: relative;
  }

  .ph :deep(.wm-pill) {
    height: calc(var(--composer-mobile-input-size) * 1.5);
    line-height: calc(var(--composer-mobile-input-size) * 1.5);
    padding-right: calc((var(--composer-mobile-input-size) * 1.5 - var(--wm-x-size)) / 2);
  }

  .model-dropdown {
    right: var(--composer-control-inset);
    left: auto;
  }

  .ph {
    font-size: var(--composer-mobile-input-size);
  }
  .model-pill,
  .attach-btn {
    font-size: var(--text-base);
  }
  .toolbar {
    gap: 6px;
    min-width: 0;
  }
  .toolbar-left,
  .toolbar-right {
    min-width: 0;
  }
  .model-pill {
    max-width: min(52vw, 220px);
  }
  .model-pill .mp-name {
    max-width: min(40vw, 170px);
  }
  .pd-name {
    font-size: var(--text-base);
  }
  .pd-desc {
    font-size: var(--text-xs);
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
  .send,
  .stop,
  .attach-btn,
  .expand-btn,
  .model-pill {
    position: relative;
  }
  .send::before,
  .stop::before,
  .attach-btn::before,
  .expand-btn::before,
  .model-pill::before {
    content: "";
    position: absolute;
    inset: -6px;
  }
  .expand-btn::before {
    inset: -11px;
  }
  .perm-pill {
    height: var(--touch-target-min);
  }
  .labels-collapsed .perm-pill {
    width: var(--touch-target-min);
    height: var(--touch-target-min);
  }
}
</style>

<style scoped>
.m-ctx-sheet-body {
  padding: var(--space-1) var(--space-4) calc(var(--space-4) + var(--safe-bottom, 0px));
  font-family: var(--font-ui);
  color: var(--color-text);
}
</style>

<style scoped src="../lib/drop-card.css"></style>
