import type { ContentPart } from '@moonshot-ai/core/llm/message';

import { daemonFileRefFromPart } from '#/agent/media/mediaRef';
import { fromCorePart } from '#/human/message';

export type MessageRole = 'user' | 'assistant' | 'tool' | 'system';

export interface TextContent {
  type: 'text';
  text: string;
}

export interface ToolUseContent {
  type: 'tool_use';
  tool_call_id: string;
  tool_name: string;
  input: unknown;
}

export interface ToolResultContent {
  type: 'tool_result';
  tool_call_id: string;
  output: unknown;
  is_error?: boolean;
}

export type ImageSource =
  | {
      kind: 'url';
      url: string;
      id?: string;
    }
  | {
      kind: 'base64';
      media_type: string;
      data: string;
    }
  | { kind: 'file'; file_id: string }
  | { kind: 'session_media'; file_id: string }
  | { kind: 'path'; path: string };

export interface ImageContent {
  type: 'image';
  source: ImageSource;
  name?: string;
}

export interface VideoContent {
  type: 'video';
  source: ImageSource;
  name?: string;
}

export interface AudioContent {
  type: 'audio';
  source: ImageSource;
  name?: string;
}

export interface FileContent {
  type: 'file';
  file_id?: string;
  path?: string;
  name?: string;
  media_type?: string;
  size?: number;
}

export interface ThinkingContent {
  type: 'thinking';
  thinking: string;
  signature?: string;
}

export type MessageContent =
  | TextContent
  | ToolUseContent
  | ToolResultContent
  | ImageContent
  | VideoContent
  | AudioContent
  | FileContent
  | ThinkingContent;

export function projectPromptContentParts(
  content: readonly ContentPart[],
  options?: { readonly includeAudio?: boolean },
): MessageContent[] {
  const parts: MessageContent[] = [];
  const includeAudio = options?.includeAudio === true;
  for (const part of content) {
    const daemonRef = daemonFileRefFromPart(part);
    const legacy = fromCorePart(part);
    if (daemonRef !== undefined) {
      if (daemonRef.kind === 'audio') {
        if (includeAudio) {
          parts.push({
            type: 'audio',
            source: { kind: 'session_media', file_id: daemonRef.ref.fileId },
          });
        }
        continue;
      }
      parts.push({
        type: daemonRef.kind,
        source: { kind: 'session_media', file_id: daemonRef.ref.fileId },
        name:
          legacy.type === 'image_url'
            ? legacy.imageUrl.name
            : legacy.type === 'video_url'
              ? legacy.videoUrl.name
              : undefined,
      });
      continue;
    }
    if (legacy.type === 'text') parts.push({ type: 'text', text: legacy.text });
    else if (legacy.type === 'image_url') {
      const match = /^data:([^;]+);base64,(.*)$/.exec(legacy.imageUrl.url);
      parts.push(match === null
        ? { type: 'image', source: { kind: 'url', url: legacy.imageUrl.url, id: legacy.imageUrl.id }, name: legacy.imageUrl.name }
        : { type: 'image', source: { kind: 'base64', media_type: match[1]!, data: match[2]! }, name: legacy.imageUrl.name });
    } else if (legacy.type === 'video_url') {
      const match = /^data:([^;]+);base64,(.*)$/.exec(legacy.videoUrl.url);
      parts.push(match === null
        ? { type: 'video', source: { kind: 'url', url: legacy.videoUrl.url, id: legacy.videoUrl.id }, name: legacy.videoUrl.name }
        : { type: 'video', source: { kind: 'base64', media_type: match[1]!, data: match[2]! }, name: legacy.videoUrl.name });
    } else if (legacy.type === 'audio_url' && includeAudio) {
      const match = /^data:([^;,]+)((?:;[^;,]*)*);base64,([\s\S]*)$/i.exec(legacy.audioUrl.url);
      parts.push(match === null
        ? { type: 'audio', source: { kind: 'url', url: legacy.audioUrl.url, id: legacy.audioUrl.id } }
        : { type: 'audio', source: { kind: 'base64', media_type: match[1]!, data: match[3]! } });
    }
  }
  return parts;
}
