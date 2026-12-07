import {
  mediaPlaceholderText,
  type MediaKind,
  type MediaPlaceholderReason,
} from '@moonshot-ai/core/llm/message';

export interface EstimablePart {
  readonly type: string;
  readonly text?: string;
  readonly think?: string;
  readonly encrypted?: string;
  readonly imageUrl?: { readonly url: string };
  readonly audioUrl?: { readonly url: string };
  readonly videoUrl?: { readonly url: string };
  readonly omitted?: MediaPlaceholderReason;
}

export interface EstimableMessage {
  readonly content: readonly EstimablePart[];
  readonly toolCalls?: readonly { readonly arguments: string | null }[];
}

function byteLength(value: string | null | undefined): number {
  return value === null || value === undefined ? 0 : Buffer.byteLength(value, 'utf8');
}

function mediaKindOf(type: string): MediaKind {
  if (type === 'image_url') return 'image';
  if (type === 'video_url') return 'video';
  return 'audio';
}

function omittedMediaBytes(part: EstimablePart): number | undefined {
  if (part.type !== 'image_url' && part.type !== 'audio_url' && part.type !== 'video_url') {
    return undefined;
  }
  if (part.omitted === undefined) return undefined;
  return byteLength(mediaPlaceholderText(mediaKindOf(part.type), part.omitted));
}

export function estimateLlmRequestBytes(messages: readonly EstimableMessage[]): number {
  let total = 0;
  for (const message of messages) {
    for (const part of message.content) {
      const omitted = omittedMediaBytes(part);
      if (omitted !== undefined) {
        total += omitted;
        continue;
      }
      if (part.type === 'text') total += byteLength(part.text);
      else if (part.type === 'think') total += byteLength(part.think) + byteLength(part.encrypted);
      else if (part.type === 'image_url') total += byteLength(part.imageUrl?.url);
      else if (part.type === 'audio_url') total += byteLength(part.audioUrl?.url);
      else if (part.type === 'video_url') total += byteLength(part.videoUrl?.url);
    }
    for (const call of message.toolCalls ?? []) total += byteLength(call.arguments);
  }
  return total;
}
