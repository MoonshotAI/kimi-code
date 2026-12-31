import type { ContentPart, MediaPart, PromptOrigin as CorePromptOrigin, TextPart } from '@moonshot-ai/core/llm/message';
import { annotateBundledSkillParts, isSkillActivationPart } from '@moonshot-ai/core/llm/origin';
import { mediaFileIdOf, mediaUrlOf } from '@moonshot-ai/core/llm/protocol/kit/media';

import type { PromptOrigin } from '#/agent/contextMemory/types';
import { parseDaemonFileUrl } from '#/features/media/mediaRef';

export interface TurnPromptAttachmentFile {
  readonly kind: 'file';
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly path: string;
}

export type TurnPromptAttachment =
  | { readonly kind: 'image' | 'video' | 'audio'; readonly fileId: string; readonly name?: string }
  | TurnPromptAttachmentFile;

type SummaryOrigin = PromptOrigin | CorePromptOrigin;

export function turnPromptText(
  input: readonly ContentPart[],
  origin?: SummaryOrigin,
): string | undefined {
  const bundledActivations =
    origin?.kind === 'user'
      ? ((origin as Extract<PromptOrigin, { kind: 'user' }>).skillActivations ?? [])
      : [];
  const text = annotateBundledSkillParts(input, bundledActivations)
    .filter((part): part is TextPart => part.type === 'text' && !isSkillActivationPart(part))
    .map((part) => part.text)
    .join('');
  return text.length > 0 ? text : undefined;
}

export function turnPromptAttachments(
  input: readonly ContentPart[],
  origin?: SummaryOrigin,
): readonly TurnPromptAttachment[] | undefined {
  const attachments: TurnPromptAttachment[] = [];
  const promptMediaFileId = (part: MediaPart): string | undefined => {
    const fileId = parseDaemonFileUrl(mediaUrlOf(part))?.fileId;
    const id = mediaFileIdOf(part);
    if (id === undefined) return fileId;
    return fileId === id ? id : undefined;
  };
  for (const part of input) {
    if (part.type === 'image_url') {
      const fileId = promptMediaFileId(part);
      if (fileId !== undefined) {
        attachments.push({ kind: 'image', fileId, ...(part.imageUrl.name === undefined ? {} : { name: part.imageUrl.name }) });
      }
    } else if (part.type === 'video_url') {
      const fileId = promptMediaFileId(part);
      if (fileId !== undefined) {
        attachments.push({ kind: 'video', fileId, ...(part.videoUrl.name === undefined ? {} : { name: part.videoUrl.name }) });
      }
    } else if (part.type === 'audio_url') {
      const fileId = promptMediaFileId(part);
      if (fileId !== undefined) attachments.push({ kind: 'audio', fileId });
    }
  }
  if (origin?.kind === 'user' || origin?.kind === 'skill_activation') {
    const withFiles = origin as Extract<PromptOrigin, { kind: 'user' | 'skill_activation' }>;
    for (const attachment of withFiles.attachments ?? []) {
      attachments.push({ kind: 'file', ...attachment });
    }
  }
  return attachments.length > 0 ? attachments : undefined;
}
