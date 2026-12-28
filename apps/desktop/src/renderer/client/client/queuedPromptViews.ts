import type { AppMessage, AppQueuedInput, KimiWebApi } from '../../core/api';
import type { QueuedPromptView } from '../../core/client/types';
import { promptAttachmentToTurnAttachment, queuedContentAttachment } from './attachmentsToContent';
import type { QueuedPrompt } from './types';

type MediaApi = Pick<KimiWebApi, 'getFileUrl' | 'getSessionMediaUrl'>;

function heldPromptView(api: MediaApi, prompt: QueuedPrompt): QueuedPromptView {
  return {
    id: prompt.id ?? prompt.text,
    text: prompt.text,
    attachmentCount: prompt.attachments?.length ?? 0,
    attachments: prompt.attachments?.map((attachment) => promptAttachmentToTurnAttachment(api, attachment)),
    editText: prompt.editText,
    snapshot: prompt.snapshot,
    editable: true,
  };
}

function inputView(api: MediaApi, sid: string, input: Omit<AppQueuedInput, 'createdAt'>): QueuedPromptView {
  const attachments = input.content.flatMap((part) => queuedContentAttachment(api, sid, part));
  const displayText = input.clientMetadata?.['display_text'];
  const editText = input.clientMetadata?.['edit_text'];
  return {
    id: input.promptId,
    text: typeof displayText === 'string'
      ? displayText
      : input.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
    attachmentCount: attachments.length,
    attachments,
    editText: typeof editText === 'string' ? editText : undefined,
    snapshot: input.clientMetadata?.['kimi_code_composer'],
    editable: input.clientMetadata?.['kimi_code_composer'] !== undefined
      || ((input.skills?.length ?? 0) === 0 && attachments.every((attachment) => attachment.fileId !== undefined)),
  };
}

function sendingMessageView(api: MediaApi, sid: string, message: AppMessage): QueuedPromptView {
  const clientMetadata = message.metadata?.['kimiWeb.clientMetadata'] as Record<string, unknown> | undefined;
  const namesFilesInText = clientMetadata?.['kimi_code_composer'] !== undefined;
  return {
    ...inputView(api, sid, {
      promptId: message.metadata?.['kimiWeb.promptId'] as string,
      content: namesFilesInText ? message.content.filter((part) => part.type !== 'file') : message.content,
      clientMetadata,
    }),
    editable: false,
    sending: true,
  };
}

export function queuedPromptViews(
  api: MediaApi,
  sid: string,
  prompts: {
    held: readonly QueuedPrompt[];
    confirmed: readonly AppQueuedInput[];
    sending: readonly AppMessage[];
  },
): QueuedPromptView[] {
  return [
    ...prompts.held.map((prompt) => heldPromptView(api, prompt)),
    ...prompts.confirmed.flatMap((input) => (input.steer === 'checking' ? [] : [inputView(api, sid, input)])),
    ...prompts.sending.map((message) => sendingMessageView(api, sid, message)),
  ];
}
