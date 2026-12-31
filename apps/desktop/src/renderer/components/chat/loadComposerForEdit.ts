import type { ComposerDocumentSnapshot } from '../../editor/model';
import type { AttachmentEntry } from '../../editor/features/attachment';
import type { TurnAttachment } from '../../types';

export interface EditableComposerTarget {
  loadForEdit: (value: string, snapshot?: ComposerDocumentSnapshot) => boolean | void;
  getUnsentDraft?: () => { text: string; snapshot?: ComposerDocumentSnapshot } | null;
  rememberInHistory?: (text: string, snapshot?: ComposerDocumentSnapshot) => boolean | void;
  restoreDraftEntries?: (entries: AttachmentEntry[]) => void;
  loadAttachmentsForEdit: (atts: TurnAttachment[]) => void;
}

export function backupUnsentDraftToHistory(
  composer: Pick<EditableComposerTarget, 'getUnsentDraft' | 'rememberInHistory'> | null | undefined,
): boolean {
  if (!composer) return false;
  const unsent = composer.getUnsentDraft?.();
  if (unsent === null || unsent === undefined) return true;
  if (!composer.rememberInHistory) return false;
  return composer.rememberInHistory(unsent.text, unsent.snapshot) !== false;
}

export function loadComposerTargetForEdit(
  composer: EditableComposerTarget | null | undefined,
  value: string,
  attachments?: TurnAttachment[],
  restoreEntries?: AttachmentEntry[],
  snapshot?: ComposerDocumentSnapshot,
): boolean {
  if (!composer) return false;
  if (!backupUnsentDraftToHistory(composer)) return false;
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
