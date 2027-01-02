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
    const result = await undo(turnId);
    if (result === null) return;
    await nextTick();
    host().composer()?.loadComposerForEdit(text, attachments, undefined, snapshot);
    host().composer()?.notifyUndone();
  }

  return { editMessage };
}

let sharedEdit: ReturnType<typeof createMessageEdit> | undefined;

export function useMessageEdit() {
  sharedEdit ??= createMessageEdit({ host: sendFlowHost, undo: useSessionActions().undo });
  return sharedEdit;
}
