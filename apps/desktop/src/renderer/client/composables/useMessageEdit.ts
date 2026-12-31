import { nextTick } from 'vue';
import type { TurnAttachment } from '../../core/client/types';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import { sendFlowHost, type SendFlowHost } from './sendFlowHost';
import { useSessionActions } from './useSessionActions';

export interface MessageEdit {
  text: string;
  attachments?: TurnAttachment[];
  snapshot?: ComposerDocumentSnapshot;
  turnId: string;
}

export interface MessageEditDeps {
  host: () => Pick<SendFlowHost, 'composer'>;
  undo: ReturnType<typeof useSessionActions>['undo'];
}

export function createMessageEdit({ host, undo }: MessageEditDeps) {
  async function editMessage({ text, attachments, snapshot, turnId }: MessageEdit): Promise<void> {
    const current = host().composer();
    if (current && !current.isComposerEmpty() && current.backupComposerDraftForEdit?.() === false) {
      return;
    }
    const result = await undo(turnId);
    if (result === null) return;
    await nextTick();
    if (host().composer()?.loadComposerForEdit(text, attachments, undefined, snapshot) === false) {
      return;
    }
    host().composer()?.notifyUndone();
  }

  return { editMessage };
}

let sharedEdit: ReturnType<typeof createMessageEdit> | undefined;

export function useMessageEdit() {
  sharedEdit ??= createMessageEdit({ host: sendFlowHost, undo: useSessionActions().undo });
  return sharedEdit;
}
