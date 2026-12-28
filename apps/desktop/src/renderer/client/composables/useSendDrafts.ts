import type { AttachmentEntry } from '../../editor/features/attachment';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import type { TurnAttachment } from '../../core/client/types';
import { getClientApi } from '../client/api';
import { promptAttachmentToTurnAttachment } from '../client/attachmentsToContent';
import type { PromptAttachment } from '../client/types';
import { restoreSendDraftAtOrigin } from '../lib/draftRestore';
import { sendFlowHost, type SendFlowHost } from './sendFlowHost';
import { useActiveSession } from './useActiveSession';

export interface SendDraft {
  text: string;
  attachments: PromptAttachment[];
  restoreText?: string;
  restoreEntries?: AttachmentEntry[];
  snapshot?: ComposerDocumentSnapshot;
}

export interface SendDraftsDeps {
  host: () => Pick<SendFlowHost, 'composer'>;
}

function toEditableAttachments(attachments: PromptAttachment[]): TurnAttachment[] {
  const api = getClientApi();
  return attachments.map((attachment) => promptAttachmentToTurnAttachment(api, attachment));
}

export function createSendDrafts({ host }: SendDraftsDeps) {
  const { activeSessionId } = useActiveSession();
  let sendGeneration = 0;

  function currentGeneration(): number {
    return sendGeneration;
  }

  function nextGeneration(): number {
    sendGeneration += 1;
    return sendGeneration;
  }

  function loadIntoComposer(draft: SendDraft): void {
    host().composer()?.loadComposerForEdit(
      draft.restoreText ?? draft.text,
      toEditableAttachments(draft.attachments),
      draft.restoreEntries,
      draft.snapshot,
    );
  }

  function clearAfterDispatch(snapshot?: ComposerDocumentSnapshot): void {
    host().composer()?.clearComposerAfterDispatch(snapshot);
  }

  function restoreAtOrigin(originSid: string | undefined, draft: SendDraft): void {
    const { text, attachments, restoreText, restoreEntries, snapshot } = draft;
    restoreSendDraftAtOrigin(originSid || undefined, { text: restoreText ?? text, attachments, restoreEntries, snapshot }, {
      activeSessionId: () => activeSessionId.value || undefined,
      composer: () => {
        const composer = host().composer();
        if (!composer) return null;
        return {
          isComposerEmpty: () => composer.isComposerEmpty(),
          loadRecoveredDraft: (recovered) => composer.loadComposerForEdit(
            recovered.text,
            toEditableAttachments(recovered.attachments ?? []),
            recovered.restoreEntries,
            recovered.snapshot,
          ),
        };
      },
    });
  }

  function restoreUnsent(generation: number, originSid: string | undefined, draft: SendDraft): void {
    if (generation !== sendGeneration) return;
    restoreAtOrigin(originSid, draft);
  }

  return { currentGeneration, nextGeneration, loadIntoComposer, clearAfterDispatch, restoreAtOrigin, restoreUnsent };
}

export type SendDrafts = ReturnType<typeof createSendDrafts>;

let sharedDrafts: SendDrafts | undefined;

export function useSendDrafts(): SendDrafts {
  sharedDrafts ??= createSendDrafts({ host: sendFlowHost });
  return sharedDrafts;
}
