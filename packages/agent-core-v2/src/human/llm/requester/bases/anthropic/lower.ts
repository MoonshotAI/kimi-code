import type { AssistantMessage, ContentPart, Message, TextPart, ToolCall } from '#/llm/message';
import { SyntaxRequestFormatError } from '#/llm/syntax-errors';

import type { AnthropicWireContentBlock, AnthropicWireMessage } from './contract';

type AnthropicWireImageBlock = Extract<AnthropicWireContentBlock, { type: 'image' }>;

type AnthropicWireVideoBlock = Extract<AnthropicWireContentBlock, { type: 'video' }>;

type AnthropicWireDocumentBlock = Extract<AnthropicWireContentBlock, { type: 'document' }>;

const SUPPORTED_B64_VIDEO_TYPES = new Set([
  'video/mp4',
  'video/mpeg',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/x-msvideo',
  'video/x-flv',
  'video/3gpp',
]);

function imageUrlPartToAnthropic(
  url: string,
  acceptedMimes: ReadonlySet<string>,
): AnthropicWireImageBlock {
  if (url.startsWith('data:')) {
    const withoutScheme = url.slice(5);
    const parts = withoutScheme.split(';base64,', 2);
    if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) {
      throw new SyntaxRequestFormatError(`Invalid data URL for image: ${url}`);
    }
    const mediaType = parts[0];
    const data = parts[1];
    if (!acceptedMimes.has(mediaType)) {
      throw new SyntaxRequestFormatError(
        `Unsupported media type for base64 image: ${mediaType}, url: ${url}`,
      );
    }
    return {
      type: 'image',
      source: { type: 'base64', data, media_type: mediaType },
    };
  }
  return {
    type: 'image',
    source: { type: 'url', url },
  };
}

function videoUrlPartToAnthropic(url: string): AnthropicWireVideoBlock {
  if (url.startsWith('data:')) {
    const withoutScheme = url.slice(5);
    const parts = withoutScheme.split(';base64,', 2);
    if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) {
      throw new SyntaxRequestFormatError(`Invalid data URL for video: ${url}`);
    }
    const mediaType = parts[0];
    const data = parts[1];
    if (!SUPPORTED_B64_VIDEO_TYPES.has(mediaType)) {
      throw new SyntaxRequestFormatError(
        `Unsupported media type for base64 video: ${mediaType}, url: ${url}`,
      );
    }
    return {
      type: 'video',
      source: { type: 'base64', media_type: mediaType, data },
    };
  }

  return {
    type: 'video',
    source: { type: 'url', url },
  };
}

function documentUrlPartToAnthropic(url: string, mimeType: string): AnthropicWireDocumentBlock {
  if (url.startsWith('data:')) {
    const withoutScheme = url.slice(5);
    const parts = withoutScheme.split(';base64,', 2);
    if (parts.length !== 2 || parts[0] === undefined || parts[1] === undefined) {
      throw new SyntaxRequestFormatError(`Invalid data URL for document: ${url}`);
    }
    const declared = parts[0].trim();
    return {
      type: 'document',
      source: {
        type: 'base64',
        media_type: declared.length > 0 ? declared : mimeType,
        data: parts[1],
      },
    };
  }

  return {
    type: 'document',
    source: { type: 'url', url },
  };
}

function parseToolArguments(args: string | null): unknown {
  if (args === null || args.trim() === '') {
    return {};
  }
  try {
    return JSON.parse(args);
  } catch {
    return {};
  }
}

function contentPartToAnthropic(
  part: ContentPart,
  acceptedMimes: ReadonlySet<string>,
): AnthropicWireContentBlock | undefined {
  if (part.type === 'think') {
    if (part.redacted === true && part.encrypted !== undefined) {
      return { type: 'redacted_thinking', data: part.encrypted };
    }
    if (part.encrypted !== undefined) {
      return { type: 'thinking', thinking: part.think, signature: part.encrypted };
    }
    return { type: 'thinking', thinking: part.think };
  }
  if (part.type === 'text') {
    return part.text.trim().length > 0 ? { type: 'text', text: part.text } : undefined;
  }
  if (part.type === 'image_url') {
    return imageUrlPartToAnthropic(part.imageUrl.url, acceptedMimes);
  }
  if (part.type === 'video_url') {
    return videoUrlPartToAnthropic(part.videoUrl.url);
  }
  if (part.type === 'document_url') {
    return documentUrlPartToAnthropic(part.documentUrl.url, part.documentUrl.mimeType);
  }
  return undefined;
}

function toolCallToAnthropic(toolCall: ToolCall): AnthropicWireContentBlock {
  return {
    type: 'tool_use',
    id: toolCall.id,
    name: toolCall.name,
    input: parseToolArguments(toolCall.arguments),
  };
}

function orderedAssistantContent(
  message: AssistantMessage,
  acceptedMimes: ReadonlySet<string>,
): AnthropicWireContentBlock[] | undefined {
  if (message.toolCalls.length === 0) return undefined;
  if (
    !message.content.every((part) => typeof part.blockIndex === 'number') ||
    !message.toolCalls.every((call) => typeof call.blockIndex === 'number')
  ) {
    return undefined;
  }
  const blocks: { blockIndex: number; block: AnthropicWireContentBlock }[] = [];
  for (const part of message.content) {
    const block = contentPartToAnthropic(part, acceptedMimes);
    if (block !== undefined) blocks.push({ blockIndex: part.blockIndex!, block });
  }
  for (const toolCall of message.toolCalls) {
    blocks.push({ blockIndex: toolCall.blockIndex!, block: toolCallToAnthropic(toolCall) });
  }
  blocks.sort((left, right) => left.blockIndex - right.blockIndex);
  return blocks.map((entry) => entry.block);
}

export function messageContent(message: AnthropicWireMessage): AnthropicWireContentBlock[] {
  return Array.isArray(message.content) ? message.content : [];
}

export function isAnthropicWireMessageEmpty(message: AnthropicWireMessage): boolean {
  return messageContent(message).length === 0;
}

export function lowerMessage(
  message: Message,
  acceptedMimes: ReadonlySet<string>,
): AnthropicWireMessage[] {
  const content: AnthropicWireContentBlock[] = [];
  if (message.role === 'system') {
    const text = message.content
      .filter((part): part is TextPart => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    content.push({ type: 'text', text: `<system>${text}</system>` });
  } else if (message.role === 'tool') {
    const blocks: AnthropicWireContentBlock[] = [];
    for (const part of message.content) {
      if (part.type === 'text') {
        if (part.text) {
          blocks.push({ type: 'text', text: part.text });
        }
      } else if (part.type === 'image_url') {
        blocks.push(imageUrlPartToAnthropic(part.imageUrl.url, acceptedMimes));
      } else if (part.type === 'video_url') {
        blocks.push(videoUrlPartToAnthropic(part.videoUrl.url));
      } else if (part.type === 'document_url') {
        blocks.push(documentUrlPartToAnthropic(part.documentUrl.url, part.documentUrl.mimeType));
      }
    }
    content.push({
      type: 'tool_result',
      tool_use_id: message.toolCallId,
      content: blocks,
    });
  } else {
    const ordered =
      message.role === 'assistant' ? orderedAssistantContent(message, acceptedMimes) : undefined;
    if (ordered !== undefined) {
      content.push(...ordered);
    } else {
      for (const part of message.content) {
        const block = contentPartToAnthropic(part, acceptedMimes);
        if (block !== undefined) content.push(block);
      }
      if (message.role === 'assistant') {
        for (const toolCall of message.toolCalls) {
          content.push(toolCallToAnthropic(toolCall));
        }
      }
    }
  }
  const converted: AnthropicWireMessage = {
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content,
  };
  return [converted];
}
