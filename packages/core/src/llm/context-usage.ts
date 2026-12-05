import { sniffMediaMetadataFromDataUrl, type MediaMetadata } from '#/llm/media-metadata';
import {
  isMediaPart,
  mediaKindOfPart,
  mediaPlaceholderText,
  type MediaPart,
  type Message,
  type ToolDescription,
} from '#/llm/message';
import { mediaUrlOf } from '#/llm/protocol/kit/media';
import type { LlmRequest } from '#/llm/request';
import { emptyUsage, grandTotal, type TokenUsage } from '#/llm/usage';

export const BASE_REQUEST_SCAFFOLD_TOKENS = 7;
export const SYSTEM_MESSAGE_ENVELOPE_TOKENS = 12;
export const USER_TOOL_MESSAGE_ENVELOPE_TOKENS = 11;
export const ASSISTANT_MESSAGE_ENVELOPE_TOKENS = 17;
export const TOOL_CALL_ENVELOPE_TOKENS = 30;
export const TOOLS_PREAMBLE_TOKENS = 16;

export type EstimatorProfileId = 'kimi-k3' | 'kimi-1120' | 'anthropic' | 'generic';

export interface CharWeights {
  readonly asciiWord: number;
  readonly asciiPunct: number;
  readonly cjkIdeo: number;
  readonly fullPunct: number;
  readonly other: number;
}

export interface EstimatorProfile {
  readonly id: EstimatorProfileId;
  readonly grid: number;
  readonly weights: CharWeights;
}

export const KIMI_CHAR_WEIGHTS: CharWeights = Object.freeze({
  asciiWord: 0.17,
  asciiPunct: 0.63,
  cjkIdeo: 0.65,
  fullPunct: 1.75,
  other: 0.97,
});

export const CLAUDE_CHAR_WEIGHTS: CharWeights = Object.freeze({
  asciiWord: 0.35,
  asciiPunct: 0.83,
  cjkIdeo: 1.05,
  fullPunct: 2.7,
  other: 0.43,
});

export const GENERIC_CHAR_WEIGHTS: CharWeights = Object.freeze({
  asciiWord: 0.25,
  asciiPunct: 0.25,
  cjkIdeo: 1,
  fullPunct: 1,
  other: 1,
});

export const EMPTY_CHAR_WEIGHTS: CharWeights = Object.freeze({
  asciiWord: 0,
  asciiPunct: 0,
  cjkIdeo: 0,
  fullPunct: 0,
  other: 0,
});

export function addCharCounts(a: CharWeights, b: CharWeights): CharWeights {
  return {
    asciiWord: a.asciiWord + b.asciiWord,
    asciiPunct: a.asciiPunct + b.asciiPunct,
    cjkIdeo: a.cjkIdeo + b.cjkIdeo,
    fullPunct: a.fullPunct + b.fullPunct,
    other: a.other + b.other,
  };
}

const PROFILES: Readonly<Record<EstimatorProfileId, EstimatorProfile>> = Object.freeze({
  'kimi-k3': Object.freeze({ id: 'kimi-k3', grid: 28, weights: KIMI_CHAR_WEIGHTS }),
  'kimi-1120': Object.freeze({ id: 'kimi-1120', grid: 42, weights: KIMI_CHAR_WEIGHTS }),
  anthropic: Object.freeze({ id: 'anthropic', grid: 28, weights: CLAUDE_CHAR_WEIGHTS }),
  generic: Object.freeze({ id: 'generic', grid: 28, weights: GENERIC_CHAR_WEIGHTS }),
});

export interface ContextUsagePrefix {
  systemPrompt?: string;
  tools?: readonly ToolDescription[];
}

export interface MessageTokenEstimateOptions {
  readonly keepThinking?: boolean;
}

const textTokenEstimateCache = new Map<string, number>();
const TEXT_CACHE_MAX_ENTRIES = 2048;
const TEXT_CACHE_MAX_CHARS = 4096;
const messageTokenEstimateCache = new WeakMap<Message, number>();

export function resolveEstimatorProfile(
  modelName?: string,
  protocolName?: string,
): EstimatorProfile {
  const name = (modelName ?? '').toLowerCase();
  if (protocolName === 'anthropic' || name.includes('claude')) return PROFILES.anthropic;
  if (/1120|k2[.-]/.test(name)) return PROFILES['kimi-1120'];
  if (
    name.includes('k3') ||
    name.includes('kimi') ||
    /coding-model|1124|1127|1201/.test(name)
  ) {
    return PROFILES['kimi-k3'];
  }
  return PROFILES.generic;
}

export function resolveRequestEstimatorProfile(request: LlmRequest): EstimatorProfile {
  return resolveEstimatorProfile(request.model.spec.name, request.protocol.name);
}

export function calculateContextTokens(usage: TokenUsage): number {
  return grandTotal(usage);
}

export function countTokenChars(text: string): CharWeights {
  let asciiWord = 0;
  let asciiPunct = 0;
  let cjkIdeo = 0;
  let fullPunct = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 127) {
      if ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122) || cp === 32 || cp === 10 || cp === 9) {
        asciiWord++;
      } else {
        asciiPunct++;
      }
    } else if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af)
    ) {
      cjkIdeo++;
    } else if ((cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xff00 && cp <= 0xffef)) {
      fullPunct++;
    } else {
      other++;
    }
  }
  return { asciiWord, asciiPunct, cjkIdeo, fullPunct, other };
}

export function tokensForCharCounts(
  counts: CharWeights,
  weights: CharWeights = GENERIC_CHAR_WEIGHTS,
): number {
  return Math.ceil(
    counts.asciiWord * weights.asciiWord +
      counts.asciiPunct * weights.asciiPunct +
      counts.cjkIdeo * weights.cjkIdeo +
      counts.fullPunct * weights.fullPunct +
      counts.other * weights.other,
  );
}

export function estimateTextTokens(
  text: string,
  profile: EstimatorProfile = PROFILES.generic,
): number {
  if (text.length === 0) return 0;
  const cacheable = profile.id === 'generic' && text.length <= TEXT_CACHE_MAX_CHARS;
  if (cacheable) {
    const cached = textTokenEstimateCache.get(text);
    if (cached !== undefined) return cached;
  }
  const tokens = tokensForCharCounts(countTokenChars(text), profile.weights);
  if (cacheable) {
    if (textTokenEstimateCache.size >= TEXT_CACHE_MAX_ENTRIES) {
      const oldest = textTokenEstimateCache.keys().next().value;
      if (oldest !== undefined) textTokenEstimateCache.delete(oldest);
    }
    textTokenEstimateCache.set(text, tokens);
  }
  return tokens;
}

export function estimateToolsTokens(
  tools: readonly ToolDescription[],
  profile: EstimatorProfile = PROFILES.generic,
): number {
  if (tools.length === 0) return 0;
  let total = TOOLS_PREAMBLE_TOKENS;
  for (const tool of tools) {
    total += 4;
    total += estimateTextTokens(tool.name, profile);
    total += estimateTextTokens(tool.description, profile);
    total += estimateTextTokens(JSON.stringify(tool.parameters), profile);
  }
  return total;
}

export function estimateMediaPartTokens(
  part: MediaPart,
  profile: EstimatorProfile = PROFILES.generic,
): number {
  if (part.omitted !== undefined) {
    return estimateTextTokens(mediaPlaceholderText(mediaKindOfPart(part), part.omitted), profile);
  }
  const kind = mediaKindOfPart(part);
  const meta = part.media ?? sniffMediaMetadataFromDataUrl(mediaUrlOf(part), kind);
  if (kind === 'image') return estimateImageTokens(meta, profile);
  if (kind === 'video') return estimateVideoTokens(meta, profile);
  return estimateAudioTokens(meta);
}

export function estimateImageTokens(
  meta: MediaMetadata | undefined,
  profile: EstimatorProfile = PROFILES.generic,
): number {
  const width = meta?.width ?? 0;
  const height = meta?.height ?? 0;
  if (width > 0 && height > 0) {
    if (profile.id === 'anthropic') {
      const scale = Math.min(1, 1568 / Math.max(width, height), Math.sqrt(1_150_000 / (width * height)));
      const scaledWidth = Math.max(1, Math.floor(width * scale));
      const scaledHeight = Math.max(1, Math.floor(height * scale));
      return Math.ceil((scaledWidth * scaledHeight) / 750);
    }
    return Math.ceil(width / profile.grid) * Math.ceil(height / profile.grid) + 2;
  }
  const bytes = meta?.byteLength ?? 0;
  if (bytes <= 0) return 1024;
  return Math.min(4096, Math.max(64, Math.round(bytes / 200)));
}

export function estimateVideoTokens(
  meta: MediaMetadata | undefined,
  profile: EstimatorProfile = PROFILES.generic,
): number {
  const width = meta?.width ?? 0;
  const height = meta?.height ?? 0;
  const duration = meta?.durationSeconds ?? 0;
  if (width > 0 && height > 0 && duration > 0) {
    const fps = meta?.fps !== undefined && meta.fps > 0 ? Math.min(meta.fps, 8) : 2;
    const sampledFrames = Math.max(1, Math.round(duration * fps));
    const temporalGroups = Math.max(1, Math.ceil(sampledFrames / 4));
    const spatialPerGroup = Math.ceil(width / profile.grid) * Math.ceil(height / profile.grid) + 7;
    return temporalGroups * spatialPerGroup + 2;
  }
  const bytes = meta?.byteLength ?? 0;
  if (bytes <= 0) return 2048;
  return Math.min(16384, Math.max(128, Math.round(bytes / 100)));
}

export function estimateAudioTokens(meta: MediaMetadata | undefined): number {
  const duration = meta?.durationSeconds ?? 0;
  if (duration > 0) return Math.max(1, Math.ceil(duration * 25));
  const bytes = meta?.byteLength ?? 0;
  if (bytes <= 0) return 512;
  return Math.max(50, Math.ceil(bytes / 3200));
}

export function isEmptyMessageForTokens(message: Message, keepThinking: boolean): boolean {
  if (message.role === 'assistant' && message.toolCalls.length > 0) return false;
  if (message.role === 'system' && message.tools !== undefined && message.tools.length > 0) return false;
  return !message.content.some((part) => {
    if (part.type === 'text') return part.text.length > 0;
    if (part.type === 'think') return (keepThinking || part.encrypted !== undefined) && part.think.length > 0;
    return true;
  });
}

export function estimateMessageTokens(
  message: Message,
  profile: EstimatorProfile = PROFILES.generic,
  options: MessageTokenEstimateOptions = {},
): number {
  const keepThinking = options.keepThinking ?? false;
  const cacheable = profile.id === 'generic' && !keepThinking && !messageHasInlineDataMedia(message);
  if (cacheable) {
    const cached = messageTokenEstimateCache.get(message);
    if (cached !== undefined) return cached;
  }
  const tokens = computeMessageTokens(message, profile, keepThinking);
  if (cacheable) messageTokenEstimateCache.set(message, tokens);
  return tokens;
}

export function estimateMessagesTokens(
  messages: readonly Message[],
  profile: EstimatorProfile = PROFILES.generic,
  options: MessageTokenEstimateOptions = {},
): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message, profile, options);
  return total;
}

export function estimateRequestInputTokens(
  request: LlmRequest,
  profile: EstimatorProfile = resolveRequestEstimatorProfile(request),
): number {
  const keepThinking =
    request.model.thinking?.keep === 'all' && request.model.thinking.effort !== 'off';
  let total = BASE_REQUEST_SCAFFOLD_TOKENS;
  if (request.profile?.systemPrompt !== undefined && request.profile.systemPrompt.length > 0) {
    total += SYSTEM_MESSAGE_ENVELOPE_TOKENS + estimateTextTokens(request.profile.systemPrompt, profile);
  }
  if (request.profile?.tools !== undefined) {
    total += estimateToolsTokens(request.profile.tools, profile);
  }
  for (const message of request.content.messages) {
    total += estimateMessageTokens(message, profile, { keepThinking });
  }
  return total;
}

export function estimateUsedContextTokens(
  history: readonly Message[],
  prefix?: ContextUsagePrefix,
  profile: EstimatorProfile = PROFILES.generic,
): number {
  let lastUsageIndex = -1;
  let usageTokens = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]!;
    if (message.role !== 'assistant') continue;
    const tokens = calculateContextTokens(message.attributes?.usage ?? emptyUsage());
    if (tokens !== undefined && Number.isFinite(tokens) && tokens > 0) {
      lastUsageIndex = i;
      usageTokens = tokens;
      break;
    }
  }
  let tokens = usageTokens;
  for (let i = lastUsageIndex + 1; i < history.length; i++) {
    tokens += estimateMessageTokens(history[i]!, profile);
  }
  if (lastUsageIndex === -1 && prefix !== undefined) {
    tokens += BASE_REQUEST_SCAFFOLD_TOKENS;
    if (prefix.systemPrompt !== undefined && prefix.systemPrompt.length > 0) {
      tokens += SYSTEM_MESSAGE_ENVELOPE_TOKENS + estimateTextTokens(prefix.systemPrompt, profile);
    }
    if (prefix.tools !== undefined) {
      tokens += estimateToolsTokens(prefix.tools, profile);
    }
  }
  return tokens;
}

export function truncateTextToTokens(
  text: string,
  maxTokens: number,
  fromEnd = false,
  profile: EstimatorProfile = PROFILES.generic,
): string {
  if (maxTokens <= 0) return '';
  if (estimateTextTokens(text, profile) <= maxTokens) return text;
  const chars = Array.from(text);
  const total = chars.length;
  let counts: CharWeights = { asciiWord: 0, asciiPunct: 0, cjkIdeo: 0, fullPunct: 0, other: 0 };
  let kept = 0;
  for (let step = 0; step < total; step++) {
    const index = fromEnd ? total - 1 - step : step;
    const next = countTokenChars(chars[index]!);
    const candidate: CharWeights = {
      asciiWord: counts.asciiWord + next.asciiWord,
      asciiPunct: counts.asciiPunct + next.asciiPunct,
      cjkIdeo: counts.cjkIdeo + next.cjkIdeo,
      fullPunct: counts.fullPunct + next.fullPunct,
      other: counts.other + next.other,
    };
    if (tokensForCharCounts(candidate, profile.weights) > maxTokens) break;
    counts = candidate;
    kept++;
  }
  if (kept === 0) return '';
  return fromEnd ? chars.slice(total - kept).join('') : chars.slice(0, kept).join('');
}

function computeMessageTokens(
  message: Message,
  profile: EstimatorProfile,
  keepThinking: boolean,
): number {
  if (isEmptyMessageForTokens(message, keepThinking)) return 0;
  const envelope =
    message.role === 'assistant'
      ? ASSISTANT_MESSAGE_ENVELOPE_TOKENS
      : message.role === 'system'
        ? SYSTEM_MESSAGE_ENVELOPE_TOKENS
        : USER_TOOL_MESSAGE_ENVELOPE_TOKENS;
  let total = envelope;
  for (const part of message.content) {
    if (part.type === 'text') {
      total += estimateTextTokens(part.text, profile);
    } else if (part.type === 'think') {
      if (keepThinking || part.encrypted !== undefined) {
        total += estimateTextTokens(part.think, profile);
      }
    } else if (isMediaPart(part)) {
      total += estimateMediaPartTokens(part, profile);
    }
  }
  if (message.role === 'system' && message.tools !== undefined) {
    total += estimateToolsTokens(message.tools, profile);
  }
  if (message.role === 'assistant') {
    for (const call of message.toolCalls) {
      total += TOOL_CALL_ENVELOPE_TOKENS;
      total += estimateTextTokens(call.name, profile);
      total += estimateTextTokens(call.arguments ?? '', profile);
    }
  }
  return total;
}

function messageHasInlineDataMedia(message: Message): boolean {
  return message.content.some((part) => isMediaPart(part) && part.media === undefined);
}
