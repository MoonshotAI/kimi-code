import type { MediaMetadata } from '#/llm/media-metadata';
import type { TokenUsage } from '#/llm/usage';

export type FinishReason =
  | 'completed'
  | 'tool_calls'
  | 'truncated'
  | 'filtered'
  | 'paused'
  | 'other';

export interface FinishInfo {
  readonly finishReason: FinishReason | null;
  readonly rawFinishReason: string | null;
}

export interface PromptOrigin {
  readonly kind: string;
}

export interface ToolDescription {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  deferred?: true;
}

export interface ContentPartMeta {
  readonly kind?: string;
  readonly [key: string]: unknown;
}

export type PassthroughFields = Record<string, Record<string, unknown>>;

export interface ContentPartBase {
  contentType?: string;
  meta?: ContentPartMeta;
  passthrough?: PassthroughFields;
}

export interface TextPart extends ContentPartBase {
  type: 'text';
  text: string;
}

export interface ThinkPart extends ContentPartBase {
  type: 'think';
  think: string;
  encrypted?: string;
  redacted?: boolean;
  detailsIndex?: number;
  hidden?: boolean;
  reasoningKey?: string;
}

export interface ImageURLPart {
  type: 'image_url';
  imageUrl: { url: string; id?: string; name?: string };
  omitted?: MediaPlaceholderReason;
  media?: MediaMetadata;
}

export interface AudioURLPart {
  type: 'audio_url';
  audioUrl: { url: string; id?: string };
  omitted?: MediaPlaceholderReason;
  media?: MediaMetadata;
}

export interface VideoURLPart {
  type: 'video_url';
  videoUrl: { url: string; id?: string; name?: string };
  omitted?: MediaPlaceholderReason;
  media?: MediaMetadata;
}

export type MediaPart = ImageURLPart | AudioURLPart | VideoURLPart;

export function isMediaPart(part: ContentPart): part is MediaPart {
  return part.type === 'image_url' || part.type === 'audio_url' || part.type === 'video_url';
}

export type MediaKind = 'image' | 'video' | 'audio';

export function mediaKindOfPart(part: MediaPart): MediaKind {
  if (part.type === 'image_url') return 'image';
  if (part.type === 'video_url') return 'video';
  return 'audio';
}

function mediaSourceOf(part: MediaPart): ImageURLPart['imageUrl'] | AudioURLPart['audioUrl'] | VideoURLPart['videoUrl'] {
  return part.type === 'image_url'
    ? part.imageUrl
    : part.type === 'audio_url'
      ? part.audioUrl
      : part.videoUrl;
}

export function mediaKeyOf(part: MediaPart): string {
  const media = mediaSourceOf(part);
  return `${part.type}\0${media.id ?? ''}\0${media.url}`;
}

export function mediaOmissionOf(part: MediaPart): MediaPlaceholderReason | undefined {
  return part.omitted;
}

export function omitMediaPart(part: MediaPart, reason: MediaPlaceholderReason): MediaPart {
  return { ...part, omitted: reason };
}

export type MediaPlaceholderReason =
  | 'degraded'
  | 'stripped'
  | 'budget'
  | 'unsupported'
  | 'protocol_unsupported'
  | 'unavailable';

const MEDIA_PLACEHOLDER_TEXT: Readonly<
  Record<MediaPlaceholderReason, Readonly<Record<MediaKind, string>>>
> = {
  degraded: {
    image: '[image omitted: dropped to fit the provider request size limit; re-read the file to view it]',
    audio: '[audio omitted: dropped to fit the provider request size limit; re-read the file to hear it]',
    video: '[video omitted: dropped to fit the provider request size limit; re-read the file to view it]',
  },
  stripped: {
    image: '[image omitted for provider compatibility; re-read the file to view it or get conversion guidance]',
    audio: '[audio omitted for provider compatibility; re-read the file to hear it]',
    video: '[video omitted for provider compatibility; re-read the file to view it]',
  },
  budget: {
    image: '[image omitted: dropped to fit the request media budget]',
    audio: '[audio omitted: dropped to fit the request media budget]',
    video: '[video omitted: dropped to fit the request media budget]',
  },
  unsupported: {
    image: '[image omitted: not supported by this model]',
    audio: '[audio omitted: not supported by this model]',
    video: '[video omitted: not supported by this model]',
  },
  protocol_unsupported: {
    image: '[image omitted: not supported by this provider]',
    audio: '[audio omitted: not supported by this provider]',
    video: '[video omitted: not supported by this provider]',
  },
  unavailable: {
    image: '[image omitted: media unavailable]',
    audio: '[audio omitted: media unavailable]',
    video: '[video omitted: media unavailable]',
  },
};

export function mediaPlaceholderText(kind: MediaKind, reason: MediaPlaceholderReason): string {
  return MEDIA_PLACEHOLDER_TEXT[reason][kind];
}

export type ContentPart = TextPart | ThinkPart | ImageURLPart | AudioURLPart | VideoURLPart;

function isPassthroughRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergePassthroughRecords(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const merged = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const previous = merged[key];
    merged[key] = isPassthroughRecord(previous) && isPassthroughRecord(value)
      ? mergePassthroughRecords(previous, value)
      : structuredClone(value);
  }
  return merged;
}

export function mergePassthrough(
  target: PassthroughFields | undefined,
  source: PassthroughFields | undefined,
): PassthroughFields | undefined {
  if (target === undefined) return source === undefined ? undefined : structuredClone(source);
  if (source === undefined) return target;
  const merged = { ...target };
  for (const [modelKey, fields] of Object.entries(source)) {
    const previous = merged[modelKey];
    merged[modelKey] = previous === undefined
      ? structuredClone(fields)
      : mergePassthroughRecords(previous, fields);
  }
  return merged;
}

export function hasPassthrough(passthrough: PassthroughFields | undefined, modelKey?: string): boolean {
  if (passthrough === undefined) return false;
  if (modelKey !== undefined) return Object.keys(passthrough[modelKey] ?? {}).length > 0;
  return Object.values(passthrough).some((fields) => Object.keys(fields).length > 0);
}

export interface ToolCall {
  type: 'function';
  id: string;
  name: string;
  arguments: string | null;
  argumentsError?: string;
  extras?: Record<string, unknown>;
  passthrough?: PassthroughFields;
  rawId?: string;
  _streamIndex?: number | string;
}

export interface ToolCallPart {
  type: 'tool_call_part';
  argumentsPart: string | null;
  index?: number | string;
  readonly toolCallId?: string;
}

export type StreamedMessagePart = ContentPart | ToolCall | ToolCallPart;

export interface MessageAttributes {
  source?: string;
  key?: string;
  origin?: PromptOrigin;
  partial?: true;
  blocked?: true;
  llmTiming?: {
    llmFirstTokenLatencyMs?: number;
    llmStreamDurationMs?: number;
  };
  note?: string;
  durationMs?: number;
}

export type SystemMessageAttributes = MessageAttributes;

export interface UserMessageAttributes extends MessageAttributes {
  promptId?: string;
  origin?: PromptOrigin;
  createdAt?: string;
  userMessageId?: string;
  toolCallId?: string;
  bypassMaxSteps?: boolean;
  promptOnly?: true;
}

export interface ToolMessageAttributes extends MessageAttributes {
  isError?: true;
  stopTurn?: true;
  detached?: true;
  durationMs?: number;
}

export interface AssistantMessageAttributes extends MessageAttributes {
  model?: { provider: string; model: string };
  usage?: TokenUsage;
  headers?: Record<string, string>;
  finish?: FinishInfo;
  messageId?: string;
}

export interface SystemMessage {
  readonly role: 'system';
  content: ContentPart[];
  readonly tools?: ToolDescription[];
  attributes?: SystemMessageAttributes;
}

export interface UserMessage {
  readonly role: 'user';
  content: ContentPart[];
  attributes?: UserMessageAttributes;
}

export interface AssistantMessage {
  readonly role: 'assistant';
  content: ContentPart[];
  toolCalls: ToolCall[];
  attributes?: AssistantMessageAttributes;
}

export interface SettledAssistantMessageAttributes extends AssistantMessageAttributes {
  readonly usage: TokenUsage;
}

export interface SettledAssistantMessage extends AssistantMessage {
  readonly attributes: SettledAssistantMessageAttributes;
}

export interface ToolMessage {
  readonly role: 'tool';
  content: ContentPart[];
  readonly toolCallId: string;
  attributes?: ToolMessageAttributes;
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

export const TOOL_LIFECYCLE_PART_KIND = 'tool_lifecycle';

export interface ToolLifecycleContentPartMeta extends ContentPartMeta {
  readonly kind: typeof TOOL_LIFECYCLE_PART_KIND;
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export function readToolLifecycleMeta(part: ContentPart): ToolLifecycleContentPartMeta | undefined {
  if (part.type !== 'text') return undefined;
  const meta = part.meta;
  if (meta?.kind !== TOOL_LIFECYCLE_PART_KIND) return undefined;
  if (!Array.isArray(meta['added']) || !meta['added'].every((name) => typeof name === 'string')) {
    return undefined;
  }
  if (!Array.isArray(meta['removed']) || !meta['removed'].every((name) => typeof name === 'string')) {
    return undefined;
  }
  return meta as ToolLifecycleContentPartMeta;
}

export interface ToolDeclarationScan {
  readonly visible: ReadonlyMap<string, ToolDescription>;
  readonly droppedProfileIndexes: ReadonlySet<number>;
  readonly droppedMessageToolIndexes: ReadonlyMap<number, ReadonlySet<number>>;
  readonly duplicates: ReadonlyMap<string, { readonly kept: string; readonly dropped: number }>;
}

export function scanToolDeclarations(
  profileTools: readonly ToolDescription[],
  messages: readonly Message[],
): ToolDeclarationScan {
  const visible = new Map<string, ToolDescription>();
  const unloaded = new Set<string>();
  const seen = new Map<string, string>();
  const duplicates = new Map<string, { kept: string; dropped: number }>();
  const droppedProfileIndexes = new Set<number>();
  const droppedMessageToolIndexes = new Map<number, Set<number>>();
  const drop = (name: string): void => {
    const kept = seen.get(name)!;
    duplicates.set(name, { kept, dropped: (duplicates.get(name)?.dropped ?? 0) + 1 });
  };
  for (let index = profileTools.length - 1; index >= 0; index -= 1) {
    const tool = profileTools[index]!;
    if (seen.has(tool.name)) {
      droppedProfileIndexes.add(index);
      drop(tool.name);
      continue;
    }
    seen.set(tool.name, `profile.tools[${index}]`);
    visible.set(tool.name, tool);
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === 'system' && message.tools !== undefined) {
      for (let toolIndex = message.tools.length - 1; toolIndex >= 0; toolIndex -= 1) {
        const tool = message.tools[toolIndex]!;
        if (visible.has(tool.name) || unloaded.has(tool.name)) continue;
        visible.set(tool.name, tool);
      }
    }
    for (const part of message.content) {
      const lifecycle = readToolLifecycleMeta(part);
      if (lifecycle === undefined) continue;
      for (const name of lifecycle.removed) {
        seen.delete(name);
        if (!visible.has(name)) unloaded.add(name);
      }
    }
    if (message.role !== 'system' || message.tools === undefined) continue;
    for (let toolIndex = message.tools.length - 1; toolIndex >= 0; toolIndex -= 1) {
      const tool = message.tools[toolIndex]!;
      if (seen.has(tool.name)) {
        let dropped = droppedMessageToolIndexes.get(index);
        if (dropped === undefined) {
          dropped = new Set();
          droppedMessageToolIndexes.set(index, dropped);
        }
        dropped.add(toolIndex);
        drop(tool.name);
        continue;
      }
      seen.set(tool.name, `messages[${index}].tools[${toolIndex}]`);
    }
  }
  return { visible, droppedProfileIndexes, droppedMessageToolIndexes, duplicates };
}

function partPassthrough(part: ContentPart): PassthroughFields | undefined {
  if (part === null || typeof part !== 'object') return undefined;
  return part.type === 'text' || part.type === 'think' ? part.passthrough : undefined;
}

export function isVacuousContentPart(part: ContentPart): boolean {
  if (part === null || typeof part !== 'object') return false;
  if (hasPassthrough(partPassthrough(part))) return false;
  switch (part.type) {
    case 'text':
      return part.meta?.['thought_signature_b64'] === undefined && typeof part.text === 'string' && part.text.trim().length === 0;
    case 'think':
      return part.encrypted === undefined && part.hidden !== true && typeof part.think === 'string' && part.think.trim().length === 0;
    case 'image_url':
    case 'audio_url':
    case 'video_url':
      return false;
    default:
      return false;
  }
}

export function extractText(message: { readonly content: readonly ContentPart[] }, sep: string = ''): string {
  return message.content
    .filter((part): part is TextPart => part.type === 'text')
    .map((part) => part.text)
    .join(sep);
}

export function createSystemMessage(
  content: string | ContentPart[],
  attributes?: SystemMessageAttributes,
  tools?: ToolDescription[],
): SystemMessage {
  return {
    role: 'system',
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    ...(tools === undefined ? {} : { tools }),
    ...(attributes === undefined ? {} : { attributes }),
  };
}

export function createUserMessage(
  content: string | ContentPart[],
  attributes?: UserMessageAttributes,
): UserMessage {
  return {
    role: 'user',
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    ...(attributes === undefined ? {} : { attributes }),
  };
}

export function createAssistantMessage(
  content: ContentPart[],
  toolCalls: ToolCall[] | undefined,
  attributes: SettledAssistantMessageAttributes,
): SettledAssistantMessage;
export function createAssistantMessage(
  content: ContentPart[],
  toolCalls?: ToolCall[],
  attributes?: AssistantMessageAttributes,
): AssistantMessage;
export function createAssistantMessage(
  content: ContentPart[],
  toolCalls?: ToolCall[],
  attributes?: AssistantMessageAttributes,
): AssistantMessage {
  return {
    role: 'assistant',
    content,
    toolCalls: toolCalls ?? [],
    ...(attributes === undefined ? {} : { attributes }),
  };
}

export function createToolMessage(
  toolCallId: string,
  output: string | ContentPart[],
  attributes?: ToolMessageAttributes,
): ToolMessage {
  const content: ContentPart[] =
    typeof output === 'string' ? [{ type: 'text', text: output }] : output;
  return {
    role: 'tool',
    content,
    toolCallId,
    ...(attributes === undefined ? {} : { attributes }),
  };
}

const TOOL_ERROR_STATUS = '<system>ERROR: Tool execution failed.</system>';
const TOOL_EMPTY_STATUS = '<system>Tool output is empty.</system>';
const TOOL_EMPTY_ERROR_STATUS = '<system>ERROR: Tool execution failed. Tool output is empty.</system>';
const TOOL_OUTPUT_EMPTY_TEXT = 'Tool output is empty.';

export interface RenderableToolResult {
  readonly output: string | readonly ContentPart[];
  readonly isError?: boolean;
  readonly note?: string;
  readonly durationMs?: number;
}

export function renderToolResultForModel(result: RenderableToolResult): ContentPart[] {
  const rendered = renderToolResultStatus({
    output: toolOutputWithNote(result.output, result.note),
    isError: result.isError,
  });
  if (result.durationMs === undefined) return rendered;
  const header = `Wall time: ${(result.durationMs / 1000).toFixed(3)} seconds`;
  const [first, ...rest] = rendered;
  if (first?.type !== 'text') return [{ type: 'text', text: header }, ...rendered];
  return [{ ...first, text: `${header}\n${first.text}` }, ...rest];
}

function toolOutputWithNote(
  output: RenderableToolResult['output'],
  note: string | undefined,
): RenderableToolResult['output'] {
  if (note === undefined || note.length === 0) return output;
  const parts = typeof output === 'string' ? [{ type: 'text' as const, text: output }] : output;
  const empty = parts.every((part) => part.type === 'text' && part.text.length === 0);
  return [
    ...(empty ? [{ type: 'text' as const, text: TOOL_OUTPUT_EMPTY_TEXT }] : parts),
    { type: 'text', text: note },
  ];
}

function renderToolResultStatus(result: {
  readonly output: string | readonly ContentPart[];
  readonly isError?: boolean;
}): ContentPart[] {
  const output = result.output;
  const sourcePart = typeof output === 'string' ? undefined : output[0];
  const single =
    typeof output === 'string'
      ? output
      : output.length === 1 && sourcePart?.type === 'text'
        ? sourcePart.text
        : undefined;
  if (single !== undefined) {
    if (result.isError === true) {
      if (single.length === 0) return [{ type: 'text', text: TOOL_EMPTY_ERROR_STATUS }];
      return [{ type: 'text', text: `${TOOL_ERROR_STATUS}\n${single}` }];
    }
    const trimmed = single.trim();
    if (trimmed.length === 0 || trimmed === TOOL_OUTPUT_EMPTY_TEXT) {
      return [{ type: 'text', text: TOOL_EMPTY_STATUS }];
    }
    return [sourcePart ?? { type: 'text', text: single }];
  }
  const parts = output as readonly ContentPart[];
  if (parts.every((part) => part.type === 'text' && part.text.trim().length === 0)) {
    return [{ type: 'text', text: result.isError === true ? TOOL_EMPTY_ERROR_STATUS : TOOL_EMPTY_STATUS }];
  }
  if (result.isError === true) return [{ type: 'text', text: TOOL_ERROR_STATUS }, ...parts];
  return [...parts];
}

export function isContentPart(part: StreamedMessagePart): part is ContentPart {
  const t = part.type;
  return (
    t === 'text' || t === 'think' || t === 'image_url' || t === 'audio_url' || t === 'video_url'
  );
}

export function isToolCall(part: StreamedMessagePart): part is ToolCall {
  return part.type === 'function';
}

export function isToolCallPart(part: StreamedMessagePart): part is ToolCallPart {
  return part.type === 'tool_call_part';
}

function samePartIdentity(target: ContentPartBase, source: ContentPartBase): boolean {
  if (hasPassthrough(target.passthrough) || hasPassthrough(source.passthrough)) return false;
  if (
    source.contentType !== undefined &&
    target.contentType !== undefined &&
    source.contentType !== target.contentType
  ) {
    return false;
  }
  if (source.meta !== undefined && target.meta !== undefined && source.meta !== target.meta) {
    if (source.meta.kind !== target.meta.kind) return false;
    const sourceKeys = Object.keys(source.meta);
    const targetKeys = Object.keys(target.meta);
    if (sourceKeys.length !== targetKeys.length) return false;
    for (const key of sourceKeys) {
      if (source.meta[key] !== target.meta[key]) return false;
    }
  }
  return true;
}

export function mergeInPlace(target: StreamedMessagePart, source: StreamedMessagePart): boolean {
  if (target.type === 'text' && source.type === 'text') {
    if (
      target.meta?.['thought_signature_b64'] !== undefined ||
      source.meta?.['thought_signature_b64'] !== undefined
    ) {
      return false;
    }
    if (!samePartIdentity(target, source)) return false;
    target.text += source.text;
    target.contentType ??= source.contentType;
    target.meta ??= source.meta;
    return true;
  }

  if (target.type === 'think' && source.type === 'think') {
    if (target.encrypted !== undefined) return false;
    if (target.redacted !== source.redacted) return false;
    if (target.detailsIndex !== source.detailsIndex) return false;
    if (target.hidden !== source.hidden) return false;
    if (target.reasoningKey !== source.reasoningKey) return false;
    if (!samePartIdentity(target, source)) return false;
    target.think += source.think;
    if (source.encrypted !== undefined) target.encrypted = source.encrypted;
    target.contentType ??= source.contentType;
    target.meta ??= source.meta;
    return true;
  }

  if (target.type === 'function' && source.type === 'tool_call_part') {
    if (source.argumentsPart !== null) {
      target.arguments =
        target.arguments === null
          ? source.argumentsPart
          : target.arguments + source.argumentsPart;
    }
    return true;
  }

  return false;
}

export function salvageInterruptedMessage(message: AssistantMessage): AssistantMessage | null {
  const content = message.content.filter((part) => !isVacuousContentPart(part));
  if (content.length === 0) return null;
  return {
    role: 'assistant',
    content,
    toolCalls: [],
    ...(message.attributes === undefined ? {} : { attributes: message.attributes }),
  };
}

export interface MessageAccumulator {
  push(part: StreamedMessagePart): { part: StreamedMessagePart; block: number | undefined };
  toolCallEnd(index?: number | string): ToolCall | undefined;
  finish(): AssistantMessage;
}

export function createMessageAccumulator(): MessageAccumulator {
  const message = createAssistantMessage([]);
  const toolCallIndexMap = new Map<number | string, number>();
  let pending: StreamedMessagePart | null = null;
  let pendingBlock: number | undefined;
  let deferredThink: ThinkPart | null = null;
  const open = (part: StreamedMessagePart) => {
    const opened = structuredClone(part);
    pending = opened;
    pendingBlock = isContentPart(opened) ? message.content.length : undefined;
    return { part: opened, block: pendingBlock };
  };
  const flush = () => {
    if (pending !== null) {
      if (isContentPart(pending)) {
        message.content.push(pending);
      } else if (isToolCall(pending)) {
        const ordinal = message.toolCalls.length;
        const toolCall: ToolCall = {
          type: 'function',
          id: pending.id,
          name: pending.name,
          arguments: pending.arguments,
        };
        if (pending.extras !== null && pending.extras !== undefined) toolCall.extras = pending.extras;
        if (pending.passthrough !== undefined) toolCall.passthrough = pending.passthrough;
        if (pending.argumentsError !== undefined) toolCall.argumentsError = pending.argumentsError;
        if (pending.rawId !== undefined) toolCall.rawId = pending.rawId;
        message.toolCalls.push(toolCall);
        if (pending._streamIndex !== undefined) {
          toolCallIndexMap.set(pending._streamIndex, ordinal);
        }
      }
      pending = null;
    }
    if (deferredThink !== null) {
      message.content.push(deferredThink);
      deferredThink = null;
    }
  };
  return {
    push(part: StreamedMessagePart) {
      if (
        isToolCallPart(part) &&
        part.index !== undefined &&
        !(pending !== null && isToolCall(pending) && pending._streamIndex === part.index)
      ) {
        const arrayIndex = toolCallIndexMap.get(part.index);
        if (arrayIndex !== undefined) {
          const target = message.toolCalls[arrayIndex];
          if (target !== undefined && part.argumentsPart !== null) {
            target.arguments =
              target.arguments === null
                ? part.argumentsPart
                : target.arguments + part.argumentsPart;
          }
          return { part, block: undefined };
        }
      }
      if (part.type === 'text') deferredThink = null;
      if (pending === null) return open(part);
      if (pending.type === 'text' && part.type === 'think' && isVacuousContentPart(part)) {
        deferredThink = structuredClone(part);
        return { part: deferredThink, block: undefined };
      }
      if (!mergeInPlace(pending, part)) {
        flush();
        return open(part);
      }
      return { part: pending, block: pendingBlock };
    },
    toolCallEnd(index) {
      if (
        pending === null ||
        !isToolCall(pending) ||
        (index !== undefined && pending._streamIndex !== index)
      ) {
        return undefined;
      }
      flush();
      return message.toolCalls.at(-1);
    },
    finish(): AssistantMessage {
      flush();
      return message;
    },
  };
}

const THOUGHT_SIGNATURE_KEY = 'thought_signature_b64';
const REASONING_DETAILS_KEY = 'reasoning_details';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function omitKey<T extends Record<string, unknown>>(record: T | undefined, key: string): T | undefined {
  if (record === undefined || !(key in record)) return record;
  const { [key]: _omitted, ...rest } = record;
  return Object.keys(rest).length === 0 ? undefined : (rest as T);
}

function stripPassthroughSignatures(passthrough: PassthroughFields | undefined): PassthroughFields | undefined {
  if (passthrough === undefined) return undefined;
  let changed = false;
  const next: Record<string, Record<string, unknown>> = {};
  for (const [modelKey, fields] of Object.entries(passthrough)) {
    const extraContent = fields['extra_content'];
    const google = isPlainRecord(extraContent) ? extraContent['google'] : undefined;
    if (!isPlainRecord(extraContent) || !isPlainRecord(google) || !('thought_signature' in google)) {
      next[modelKey] = fields;
      continue;
    }
    changed = true;
    const nextGoogle = omitKey(google, 'thought_signature');
    const nextExtra = nextGoogle === undefined
      ? omitKey(extraContent, 'google')
      : { ...extraContent, google: nextGoogle };
    const nextFields = nextExtra === undefined
      ? omitKey(fields, 'extra_content')
      : { ...fields, extra_content: nextExtra };
    if (nextFields !== undefined) next[modelKey] = nextFields;
  }
  if (!changed) return passthrough;
  return Object.keys(next).length === 0 ? undefined : next;
}

export function stripPrefixBoundSignatures<T extends Message>(message: T): T {
  if (message.role !== 'assistant') return message;
  let contentChanged = false;
  const content: ContentPart[] = [];
  for (const part of message.content) {
    if (part.type === 'think') {
      const passthrough = stripPassthroughSignatures(part.passthrough);
      const hasIndexedDetails =
        part.detailsIndex !== undefined || part.reasoningKey === REASONING_DETAILS_KEY;
      if (
        part.redacted === true ||
        part.encrypted !== undefined ||
        hasIndexedDetails ||
        passthrough !== part.passthrough
      ) {
        contentChanged = true;
        if (
          part.redacted !== true &&
          (part.think.trim().length > 0 || part.hidden === true || hasPassthrough(passthrough))
        ) {
          const {
            encrypted: _e,
            redacted: _r,
            detailsIndex: _d,
            passthrough: _p,
            reasoningKey,
            ...rest
          } = part;
          content.push({
            ...rest,
            ...(reasoningKey !== undefined && reasoningKey !== REASONING_DETAILS_KEY
              ? { reasoningKey }
              : {}),
            ...(passthrough === undefined ? {} : { passthrough }),
          });
        }
        continue;
      }
    }
    if (part.type === 'text') {
      const hasMetaSig = part.meta !== undefined && THOUGHT_SIGNATURE_KEY in part.meta;
      const passthrough = stripPassthroughSignatures(part.passthrough);
      if (hasMetaSig || passthrough !== part.passthrough) {
        contentChanged = true;
        const meta = hasMetaSig ? omitKey(part.meta, THOUGHT_SIGNATURE_KEY) : part.meta;
        if (part.text.length > 0 || meta !== undefined || hasPassthrough(passthrough)) {
          const { meta: _m, passthrough: _p, ...rest } = part;
          content.push({
            ...rest,
            ...(meta === undefined ? {} : { meta }),
            ...(passthrough === undefined ? {} : { passthrough }),
          });
        }
        continue;
      }
    }
    content.push(part);
  }
  let callsChanged = false;
  const toolCalls = message.toolCalls.map((call) => {
    const hasExtrasSig = call.extras !== undefined && THOUGHT_SIGNATURE_KEY in call.extras;
    const passthrough = stripPassthroughSignatures(call.passthrough);
    if (!hasExtrasSig && passthrough === call.passthrough) return call;
    callsChanged = true;
    const extras = hasExtrasSig ? omitKey(call.extras, THOUGHT_SIGNATURE_KEY) : call.extras;
    const { extras: _e, passthrough: _p, ...rest } = call;
    return {
      ...rest,
      ...(extras === undefined ? {} : { extras }),
      ...(passthrough === undefined ? {} : { passthrough }),
    };
  });
  return !contentChanged && !callsChanged
    ? message
    : { ...message, content: contentChanged ? content : message.content, toolCalls: callsChanged ? toolCalls : message.toolCalls };
}
