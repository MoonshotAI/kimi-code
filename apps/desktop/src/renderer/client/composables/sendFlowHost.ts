import type { AttachmentEntry } from '../../editor/features/attachment';
import type { ComposerDocumentSnapshot } from '../../editor/model';
import type { TurnAttachment } from '../../core/client/types';
import type { PromptEnvelopeContent } from '../client/types';
import type { PendingWorkspaceSubmit } from './useAppDialogs';

export interface SendFlowComposer {
  loadComposerForEdit: (
    text: string,
    attachments?: TurnAttachment[],
    restoreEntries?: AttachmentEntry[],
    snapshot?: ComposerDocumentSnapshot,
  ) => boolean;
  isComposerEmpty: () => boolean;
  draftText?: () => string;
  clearComposerAfterDispatch: (expectedSnapshot?: ComposerDocumentSnapshot) => void;
  notifyUndone: () => void;
}

export interface SendFlowHost {
  composer: () => SendFlowComposer | null;
  openLogin: () => void;
  openModelPicker: (sessionId?: string) => void;
  openProviderSettings: () => void;
  openWorkspaceDialog: () => void;
  holdSubmitForWorkspace: (pending: PendingWorkspaceSubmit) => void;
  dropHeldSubmit: () => void;
  openFeedback: () => void;
  startNewSession: () => void;
  toggleSideChat: () => void;
  armSideChatFocus: () => { focusWhenReady: () => void };
  openSideChat: (prompt: PromptEnvelopeContent) => Promise<{ sessionId: string | null; sent: boolean }>;
}

let currentHost: SendFlowHost | null = null;

export function registerSendFlowHost(host: SendFlowHost): void {
  currentHost = host;
}

export function sendFlowHost(): SendFlowHost {
  if (currentHost === null) throw new Error('send flow host is not registered');
  return currentHost;
}

export function peekSendFlowComposer(): SendFlowComposer | null {
  return currentHost?.composer() ?? null;
}
