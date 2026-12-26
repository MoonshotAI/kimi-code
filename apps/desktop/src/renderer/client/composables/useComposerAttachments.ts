import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch, type Ref } from 'vue';
import type { TurnAttachment } from '../../core/client/types';
import { composerSessionScope } from '../../core/lib';
import {
  adoptAttachment,
  attachmentReferenceName,
  rebaseAttachmentMediaOrdinals,
  type AttachmentEntry,
  type AttachmentInventoryState,
} from '../../editor/features/attachment';
import { parseAttachmentLinks, rewriteAttachmentLinksForSubmit, serializeAttachment } from '../../editor/model';
import type { ComposerEditorApi } from '../../editor/runtime';
import {
  applyEntryPatch,
  attachmentKind,
  buildSubmitPayload,
  composerAttachmentStore,
  insertsAttachmentReference,
  pillSubmitBlockers,
  planFileAttachment,
  retainAttachmentsForDeparture,
  seedEntriesForTurnAttachments,
  snapshotAttachmentEntries,
  unreferencedSeedFiles,
  type AttachmentInputSource,
} from '../lib';
import type { PromptAttachment } from '../client/types';
import { useAttachmentTransfers, type AttachmentPatch, type AttachmentTransfersDeps } from './useAttachmentTransfers';
import type { useComposerDraft } from './useComposerDraft';
import { usePasteImageAutoMention } from './usePasteImageAutoMention';

type AttachmentLinkAttrs = ReturnType<typeof parseAttachmentLinks>[number]['attrs'];

export interface ComposerAttachmentsDeps extends Pick<AttachmentTransfersDeps, 'uploadImage' | 'readScreenshotAsset'> {
  text: Ref<string>;
  sessionId: () => string | undefined;
  scopeId: () => string | undefined;
  editor: () => ComposerEditorApi | null;
  editorScope: () => string;
  inventoryReady: () => boolean;
  isMobile: () => boolean;
  mediaLabel: (kind: 'image' | 'video') => string;
  draft: Pick<
    ReturnType<typeof useComposerDraft>,
    'loadDraftAttachments' | 'saveDraftAttachments' | 'loadRestorableDraftSnapshot' | 'saveDraftSnapshot'
  >;
  resetHistoryBrowsing: () => void;
}

function emptyInventory(): AttachmentInventoryState {
  return { orderedIds: [], activeIds: new Set(), refCounts: new Map(), resourceRevision: 0 };
}

export function useComposerAttachments(deps: ComposerAttachmentsDeps) {
  const { uploadImage, text, sessionId, scopeId, editor, editorScope, inventoryReady, isMobile, mediaLabel, draft, resetHistoryBrowsing, readScreenshotAsset } = deps;
  let releaseAttachmentStore: (() => void) | null = null;
  let historyEntrySnapshot: AttachmentEntry[] | null = null;
  let pendingSeedEntries: AttachmentEntry[] | null = null;

  function scopeOf(sid = scopeId()): string {
    return composerSessionScope(sid);
  }

  const attachmentEntries = ref<AttachmentEntry[]>([]);
  const inventoryState = shallowRef<AttachmentInventoryState>(emptyInventory());

  const {
    patchEntry,
    driveUpload,
    mintVideoThumbnail,
    upsertEntry,
    hydrateUnbackedMedia,
    canRecoverScreenshot,
    recoverScreenshot,
    recoverOnlineMedia,
    remintPreviews,
    stopRetries,
  } = useAttachmentTransfers({
    uploadImage,
    scopeId,
    editor,
    inventory: () => inventoryState.value,
    draft,
    resetHistoryBrowsing,
    onEntryPatched: (attId, patch) => {
      if (historyEntrySnapshot !== null) historyEntrySnapshot = applyEntryPatch(historyEntrySnapshot, attId, patch);
    },
    readScreenshotAsset,
  });

  const activeEntries = computed(() => {
    const byAttId = new Map(attachmentEntries.value.map((entry) => [entry.attId, entry] as const));
    return inventoryState.value.orderedIds
      .map((attId) => byAttId.get(attId))
      .filter((entry): entry is AttachmentEntry => entry !== undefined);
  });

  const attachmentMentionCandidates = computed(() =>
    activeEntries.value.filter((entry) => entry.purpose !== 'browser-screenshot').map((entry) => ({
      entry,
      label: referenceName(entry),
    })),
  );

  function referenceName(entry: AttachmentEntry): string {
    return attachmentReferenceName(entry, {
      image: mediaLabel('image'),
      video: mediaLabel('video'),
    });
  }

  function bindAttachmentStore(sid: string | undefined): AttachmentEntry[] {
    releaseAttachmentStore?.();
    const scope = scopeOf(sid);
    const snapshot = draft.loadRestorableDraftSnapshot(sid);
    const stored = snapshot?.attachments ?? draft.loadDraftAttachments(sid);
    composerAttachmentStore.restore(scope, () => stored);
    releaseAttachmentStore = composerAttachmentStore.subscribe(scope, (entries) => {
      attachmentEntries.value = [...entries];
      if (!inventoryReady()) return;
      const active = inventoryState.value.orderedIds
        .map((attId) => entries.find((entry) => entry.attId === attId))
        .filter((entry): entry is AttachmentEntry => entry !== undefined);
      draft.saveDraftAttachments(sid, active);
      const ed = editor();
      if (ed !== null && editorScope() === scope) draft.saveDraftSnapshot(sid, ed.getSnapshot());
    });
    return stored.flatMap(({ attId }) => {
      const entry = composerAttachmentStore.entry(scope, attId);
      return entry === undefined ? [] : [entry];
    });
  }

  function resetHistoryBrowse(): void {
    resetHistoryBrowsing();
    historyEntrySnapshot = null;
  }

  function handleInventoryChange(inventory: AttachmentInventoryState): void {
    if (editorScope() !== scopeOf()) return;
    const previous = inventoryState.value;
    inventoryState.value = inventory;
    for (const attId of previous.activeIds) {
      if (!inventory.activeIds.has(attId)) composerAttachmentStore.abortUpload(scopeOf(), attId);
    }
    let entries = composerAttachmentStore.entries(scopeOf()).map((entry) => ({
      ...entry,
      refCount: inventory.refCounts.get(entry.attId) ?? 0,
    }));
    const rebasedEntries = rebaseAttachmentMediaOrdinals(entries, inventory.orderedIds);
    const mediaOrdinalsChanged = rebasedEntries.some(
      (entry, index) => entry.mediaOrdinal !== entries[index]?.mediaOrdinal,
    );
    entries = rebasedEntries;
    composerAttachmentStore.sync(scopeOf(), entries);
    if (mediaOrdinalsChanged) queueMicrotask(() => editor()?.refreshAttachmentLabels());
    composerAttachmentStore.releaseInactiveResources(scopeOf(), inventory.activeIds);
    const activated = inventory.orderedIds.filter((attId) => !previous.activeIds.has(attId));
    if (activated.length > 0) {
      const activationScope = scopeOf();
      queueMicrotask(() => {
        const ed = editor();
        if (ed === null || scopeOf() !== activationScope) return;
        for (const attId of activated) {
          if (!ed.getAttachmentInventory().activeIds.has(attId)) continue;
          const entry = composerAttachmentStore.entry(scopeOf(), attId);
          if (entry === undefined) continue;
          if (!ed.getAttachmentEntries().some((candidate) => candidate.attId === attId)) {
            ed.upsertAttachmentEntry(entry);
          }
          const source = composerAttachmentStore.source(scopeOf(), attId);
          const remoteSource = composerAttachmentStore.remoteSource(scopeOf(), attId);
          if (entry.fileId === undefined && source === undefined && remoteSource !== undefined && !composerAttachmentStore.uploadRunning(scopeOf(), attId)) {
            upsertEntry({ ...entry, ...remoteSource });
            continue;
          }
          if (entry.purpose === 'browser-screenshot' && entry.fileId === undefined) {
            void recoverScreenshot(attId, true);
            continue;
          }
          if (entry.kind === 'video' && entry.thumbnailUrl === undefined && source !== undefined) {
            void mintVideoThumbnail(source, scopeId(), attId, entry);
          }
          if (
            entry.uploading &&
            source !== undefined &&
            !composerAttachmentStore.uploadRunning(scopeOf(), attId)
          ) {
            driveUpload(source, entry.name, scopeId(), attId);
          }
        }
        remintPreviews();
      });
    }
  }

  function clearDraftAttachments(): void {
    draft.saveDraftAttachments(scopeId(), []);
    composerAttachmentStore.clear(scopeOf());
    const ed = editor();
    if (ed === null) return;
    ed.setText('', { entries: [] });
    handleInventoryChange(ed.getAttachmentInventory());
  }

  function insertFileAttachments(
    files: readonly { file: File; path: string | null }[],
    context: {
      source: AttachmentInputSource;
      at?: { clientX: number; clientY: number };
    },
  ): boolean[] {
    const ed = editor();
    if (!ed) return files.map(() => false);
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
        composerAttachmentStore.upsert(scopeOf(), entry, file);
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
        composerAttachmentStore.upsert(scopeOf(), entry, file);
        ed.upsertAttachmentEntry(entry);
      } else if (previewUrl !== undefined) {
        URL.revokeObjectURL(previewUrl);
      }
      const storedEntry = composerAttachmentStore.entry(scopeOf(), plan.attId);
      if (kind === 'video' && storedEntry !== undefined && storedEntry.thumbnailUrl === undefined) {
        void mintVideoThumbnail(file, scopeId(), plan.attId, storedEntry);
      }
      const name = storedEntry === undefined ? file.name : referenceName(storedEntry);
      items.push({
        attrs: {
          attId: plan.attId,
          name,
          kind,
        },
        pos,
        reference,
      });
      if (plan.startUpload) uploads.push({ file, attId: plan.attId });
    }
    ed.insertAttachments(items, { focus: !isMobile() });
    for (const item of uploads) {
      driveUpload(item.file, item.file.name, scopeId(), item.attId);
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

  function insertScreenshotAnnotation(file: File, comment: string): boolean {
    const ed = editor();
    if (!ed) return false;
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
    if (plan.startUpload) driveUpload(file, file.name, sessionId(), plan.attId);
    return true;
  }

  function adoptFileAttachment(att: TurnAttachment, at?: number): void {
    const ed = editor();
    if (!att.fileId || !ed) return;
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
    const ed = editor();
    if (!att.fileId || !ed) return;
    resetHistoryBrowsing();
    const kind = att.kind === 'video' ? 'video' : 'image';
    adoptAttachment(ed, {
      kind,
      name: att.name ?? kind,
      size: att.size,
      mediaType: att.mediaType,
      uploading: false,
      fileId: att.fileId,
      sessionId: att.sessionId,
      mediaName: (ordinal) => `${mediaLabel(kind)} ${ordinal}`,
    }, at);
    remintPreviews();
  }

  function loadAttachmentsForEdit(atts: TurnAttachment[]): void {
    const seedEntries = seedEntriesForTurnAttachments(atts);
    pendingSeedEntries = seedEntries;
    void nextTick(() => {
      const stagedEntries = pendingSeedEntries;
      pendingSeedEntries = null;
      const ed = editor();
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
      remintPreviews();
      const unreferencedFiles = new Map(unreferencedSeedFiles(atts, referenced).map(({ att, ordinal }) => [att, ordinal] as const));
      let mediaOrdinal = 0;
      for (const att of atts) {
        if (att.kind === 'image' || att.kind === 'video') {
          mediaOrdinal += 1;
          if (att.fileId === undefined) hydrateUnbackedMedia(att, `m${mediaOrdinal}`);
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

  function restoreDraftEntries(entries: AttachmentEntry[]): void {
    const restoredEntries = snapshotAttachmentEntries(entries);
    const ed = editor();
    if (!ed) {
      pendingSeedEntries = restoredEntries;
      return;
    }
    composerAttachmentStore.load(scopeOf(), restoredEntries);
    ed.setText(text.value, { entries: restoredEntries });
    remintPreviews();
  }

  function orderedIdsIn(_text: string): string[] {
    return editor()?.getOrderedAttachmentIds() ?? [];
  }

  const pillGate = computed(() => {
    const orderedIds = inventoryState.value.orderedIds;
    const docOnlyIds = orderedIdsIn(text.value).filter((attId) => !orderedIds.includes(attId));
    return pillSubmitBlockers(
      activeEntries.value,
      docOnlyIds.length === 0 ? orderedIds : [...orderedIds, ...docOnlyIds],
      { sessionId: sessionId() },
    );
  });

  function submitAssembly(): { promptAttachments: PromptAttachment[]; fileAttIds: string[]; mediaAttIds: string[] } {
    const submit = buildSubmitPayload(
      inventoryState.value.orderedIds,
      activeEntries.value,
      { sessionId: sessionId() },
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
        return entry === undefined ? undefined : referenceName({ ...entry, mediaOrdinal: ordinal });
      },
    });
  }

  function preserveAttachmentPills(): () => void {
    const ed = editor();
    if (!ed) return () => {};
    const byAttId = new Map(attachmentEntries.value.map((entry) => [entry.attId, entry] as const));
    const sequence = parseAttachmentLinks(ed.getText()).map((match) => match.attrs);
    if (sequence.length === 0) return () => {};
    return () => {
      void nextTick(() => {
        const target = editor();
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
    draft.saveDraftAttachments(scopeId(), kept);
    text.value = links.join(' ');
  }

  function watchForeignEntries(): void {
    watch(
      attachmentEntries,
      () => {
        const sid = sessionId();
        for (const entry of attachmentEntries.value) {
          if (entry.sessionId !== undefined && entry.sessionId !== sid && entry.error === undefined) {
            patchEntry(scopeId(), entry.attId, { error: 'upload-interrupted' });
          }
        }
      },
      { deep: true },
    );
  }

  function releaseStore(): void {
    releaseAttachmentStore?.();
    releaseAttachmentStore = null;
  }

  function resetInventory(): void {
    inventoryState.value = emptyInventory();
  }

  function editorBindings(initialEntries: AttachmentEntry[]) {
    return {
      initialEntries,
      onInventoryChange: handleInventoryChange,
      getEntries: () => composerAttachmentStore.entries(scopeOf()),
      upsertEntry,
      patchEntry: (attId: string, patch: AttachmentPatch) => {
        composerAttachmentStore.patch(scopeOf(), attId, patch);
      },
      referenceName,
    };
  }

  function stageEntries(entries: AttachmentEntry[]): void {
    pendingSeedEntries = entries;
  }

  function takeStagedEntries(): AttachmentEntry[] | null {
    const staged = pendingSeedEntries;
    pendingSeedEntries = null;
    return staged;
  }

  function rememberEntriesForHistory(): void {
    historyEntrySnapshot = activeEntries.value.map((entry) => {
      const { previewUrl: _dropped, ...rest } = entry;
      return rest;
    });
  }

  function forgetEntriesForHistory(): void {
    historyEntrySnapshot = null;
  }

  function takeEntriesForHistory(): AttachmentEntry[] | null {
    const remembered = historyEntrySnapshot;
    historyEntrySnapshot = null;
    return remembered;
  }

  onMounted(() => window.addEventListener('online', recoverOnlineMedia));
  onUnmounted(() => {
    window.removeEventListener('online', recoverOnlineMedia);
    stopRetries();
  });

  return {
    attachmentEntries,
    inventoryState,
    activeEntries,
    attachmentMentionCandidates,
    pillGate,
    scopeOf,
    referenceName,
    bindAttachmentStore,
    releaseStore,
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
    forgetEntriesForHistory,
    takeEntriesForHistory,
    submitAssembly,
    rewriteForSubmit,
    preserveAttachmentPills,
    persistPillsForDeparture,
    canRecoverScreenshot,
    recoverScreenshot,
    remintPreviews,
  };
}
