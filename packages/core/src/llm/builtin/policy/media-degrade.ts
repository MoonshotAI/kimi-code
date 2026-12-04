import {
  isMediaPart,
  mediaKeyOf,
  mediaOmissionOf,
  mediaPlaceholderText,
  omitMediaPart,
  type ContentPart,
  type MediaPart,
  type Message,
} from '#/llm/message';
import type {
  LlmRecovery,
  LlmRecoveryEntry,
  LlmRequestRewrite,
} from '#/llm/policy/recovery';
import { isRequestTooLargeStatusError } from '#/llm/protocol/rules/status';
import type { LlmErrorMessage } from '#/llm/response';
import { sha256Hex } from '#/utils/hash';

export const MEDIA_DEGRADE_KEEP_RECENT = 2;

export const MEDIA_DEGRADED_PLACEHOLDERS = {
  image_url: mediaPlaceholderText('image', 'degraded'),
  audio_url: mediaPlaceholderText('audio', 'degraded'),
  video_url: mediaPlaceholderText('video', 'degraded'),
} as const;

export const MEDIA_STRIPPED_PLACEHOLDERS = {
  image_url: mediaPlaceholderText('image', 'stripped'),
  audio_url: mediaPlaceholderText('audio', 'stripped'),
  video_url: mediaPlaceholderText('video', 'stripped'),
} as const;

export type MediaReplacement = (part: MediaPart) => ContentPart | undefined;

function isDegradableMediaPart(part: ContentPart): part is MediaPart {
  return isMediaPart(part) && mediaOmissionOf(part) === undefined;
}

function mapMediaParts(
  messages: readonly Message[],
  shouldReplace: (part: MediaPart) => boolean,
  replace: (part: MediaPart) => ContentPart,
): readonly Message[] {
  let changed = false;
  const result = messages.map((message) => {
    let messageChanged = false;
    const content = message.content.map((part): ContentPart => {
      if (!isDegradableMediaPart(part) || !shouldReplace(part)) return part;
      changed = true;
      messageChanged = true;
      return replace(part);
    });
    return messageChanged ? { ...message, content } : message;
  });
  return changed ? result : messages;
}

function replaceMediaParts(
  messages: readonly Message[],
  placeholders: Record<MediaPart['type'], string>,
  shouldReplace: (part: MediaPart) => boolean,
  replacement?: MediaReplacement,
): readonly Message[] {
  return mapMediaParts(
    messages,
    shouldReplace,
    (part) => replacement?.(part) ?? { type: 'text', text: placeholders[part.type] },
  );
}

export function countMediaParts(messages: readonly Message[]): number {
  return messages.reduce(
    (count, message) => count + message.content.filter(isDegradableMediaPart).length,
    0,
  );
}

export function degradeLeadingMediaParts(
  messages: readonly Message[],
  count: number,
  replacement?: MediaReplacement,
): readonly Message[] {
  let toDegrade = count;
  return replaceMediaParts(
    messages,
    MEDIA_DEGRADED_PLACEHOLDERS,
    () => {
      if (toDegrade === 0) return false;
      toDegrade -= 1;
      return true;
    },
    replacement,
  );
}

export function degradeOlderMediaParts(
  messages: readonly Message[],
  keepRecent: number,
  replacement?: MediaReplacement,
): readonly Message[] {
  return degradeLeadingMediaParts(
    messages,
    Math.max(0, countMediaParts(messages) - keepRecent),
    replacement,
  );
}

export function captureMediaKeys(messages: readonly Message[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const message of messages) {
    for (const part of message.content) {
      if (isDegradableMediaPart(part)) keys.add(mediaKeyOf(part));
    }
  }
  return keys;
}

export function stripMediaParts(
  messages: readonly Message[],
  keys: ReadonlySet<string> = captureMediaKeys(messages),
  replacement?: MediaReplacement,
): readonly Message[] {
  return replaceMediaParts(
    messages,
    MEDIA_STRIPPED_PLACEHOLDERS,
    (part) => keys.has(mediaKeyOf(part)),
    replacement,
  );
}

const MEDIA_RECOVERY_ID = 'media-degrade';
const IMAGE_FORMAT_PROVIDER_MESSAGE_PATTERNS = [
  /unsupported media type for base64 image/i,
  /invalid data url for image/i,
] as const;

const NON_MEDIA_BAD_REQUEST_MESSAGE_PATTERNS = [
  /\bmax_(?:output_|completion_)?tokens?\b/i,
  /\b(?:temperature|top_p|top_k|frequency_penalty|presence_penalty|logprobs|seed|sampling)\b[\s\S]*(?:invalid|range|between|must|exceed|supported)/i,
  /\bunsupported\s+sampling\b/i,
  /\b(?:response_format|json[_ ]?schema|tool_choice)\b/i,
  /\b(?:tools?|functions?)\b[\s\S]*\b(?:schema|parameters|definition)\b/i,
  /\b(?:schema|parameters)\b[\s\S]*\b(?:tools?|functions?)\b/i,
  /\b(?:tools|functions)\b[\s\S]*\b(?:invalid|missing|required)\b|\b(?:invalid|missing|required)\b[\s\S]*\b(?:tools|functions)\b/i,
  /(?:reasoning|thinking|output_config)[_ .-]?effort|(?:unsupported|invalid)[\s\S]*effort/i,
] as const;

const NON_MEDIA_MODEL_STATUS_MESSAGE_PATTERN =
  /\bmodel\b[\s\S]*\b(?:not found|does not exist|unsupported|invalid|no access|not supported|deprecated)|\b(?:invalid|unsupported)\s+model\b/i;
const NON_MEDIA_AUTH_MESSAGE_PATTERN =
  /\b(?:invalid|incorrect|missing|expired|revoked)[\s_-]*(?:api[\s_-]?key|access[\s_-]?token|bearer[\s_-]?token|token|credential)s?\b|\b(?:authentication|authorization)[\s_-]*(?:failed|error|required|missing)\b|\b(?:unauthenticated|unauthorized|forbidden|permission denied|access denied)\b|\b(?:insufficient[\s_-]*(?:quota|balance)|quota[\s_-]*exceeded|exceeded[\s\S]*\bquota)\b/i;
const NON_MEDIA_RATE_LIMIT_MESSAGE_PATTERN =
  /\brate[\s_-]?limit(?:ing|ed)?\b|\btoo many requests\b|\brequests per (?:second|minute|hour|day)\b/i;
const NON_MEDIA_TOOL_MESSAGE_PATTERN =
  /\btool\s+(?:message|result|output)\b[\s\S]*\b(?:invalid|missing|required)\b|\b(?:invalid|missing|required)\b[\s\S]*\btool\s+(?:message|result|output)\b/i;
const UNSUPPORTED_PARAMETER_MESSAGE_PATTERN = /\bunsupported\s+(?:parameter|option|field)\b/i;
const MEDIA_FIELD_PATTERN =
  /\b(?:image|video|audio|media|file)(?:_url|_data|s)?\b|\b(?:inline_data|input_image|input_audio|input_video)\b/i;

const NON_MEDIA_STRICT_BAD_REQUEST_CODES = new Set([
  'invalid_api_key',
  'insufficient_quota',
  'rate_limit',
  'rate_limit_error',
  'rate_limit_exceeded',
  'too_many_requests',
]);
const NON_MEDIA_MODEL_BAD_REQUEST_CODES = new Set([
  'model_not_found',
  'invalid_model',
]);

function namesMediaField(message: string, rawError?: unknown): boolean {
  if (MEDIA_FIELD_PATTERN.test(message)) return true;
  if (typeof rawError !== 'object' || rawError === null) return false;
  const body = (rawError as { error?: unknown }).error;
  if (typeof body !== 'object' || body === null) return false;
  const { param } = body as { param?: unknown };
  return typeof param === 'string' && MEDIA_FIELD_PATTERN.test(param);
}

function isMediaSizeBadRequest(error: LlmErrorMessage): boolean {
  return (
    error.kind === 'request_too_large' ||
    (error.kind === 'status' &&
      error.statusCode === 400 &&
      isRequestTooLargeStatusError(413, error.message))
  );
}

export function isGenericMediaBadRequest(error: LlmErrorMessage, rawError?: unknown): boolean {
  if (error.kind !== 'status' || error.statusCode !== 400 || error.retryable) return false;
  if (isMediaSizeBadRequest(error)) return false;
  if (
    NON_MEDIA_BAD_REQUEST_MESSAGE_PATTERNS.some((pattern) => pattern.test(error.message)) ||
    NON_MEDIA_AUTH_MESSAGE_PATTERN.test(error.message) ||
    NON_MEDIA_RATE_LIMIT_MESSAGE_PATTERN.test(error.message)
  ) {
    return false;
  }
  const namesMedia = namesMediaField(error.message, rawError);
  if (
    (NON_MEDIA_MODEL_STATUS_MESSAGE_PATTERN.test(error.message) ||
      UNSUPPORTED_PARAMETER_MESSAGE_PATTERN.test(error.message) ||
      NON_MEDIA_TOOL_MESSAGE_PATTERN.test(error.message)) &&
    !namesMedia
  ) {
    return false;
  }
  if (typeof rawError !== 'object' || rawError === null) return true;
  const body = (rawError as { error?: unknown }).error;
  if (typeof body !== 'object' || body === null) return true;
  const { param, code } = body as { param?: unknown; code?: unknown };
  if (typeof code === 'string') {
    if (NON_MEDIA_STRICT_BAD_REQUEST_CODES.has(code)) return false;
    if (NON_MEDIA_MODEL_BAD_REQUEST_CODES.has(code) && !namesMedia) return false;
  }
  if (typeof param === 'string' && param.trim().length > 0 && !MEDIA_FIELD_PATTERN.test(param)) {
    return false;
  }
  return true;
}

function rewriteMessages(
  rewrite: (messages: readonly Message[]) => readonly Message[],
): LlmRequestRewrite {
  return (request) => {
    const messages = rewrite(request.content.messages);
    return messages === request.content.messages
      ? request
      : { ...request, content: { ...request.content, messages } };
  };
}

function mediaParts(messages: readonly Message[]): readonly MediaPart[] {
  return messages.flatMap((message) => message.content.filter(isDegradableMediaPart));
}

function recoveryMediaKey(part: MediaPart): string {
  return sha256Hex(new TextEncoder().encode(mediaKeyOf(part)));
}

function recoveryEntry(
  action: 'degraded' | 'stripped',
  parts: readonly MediaPart[],
  reusable = true,
): LlmRecoveryEntry | undefined {
  if (parts.length === 0) return undefined;
  const occurrences = new Map<string, number>();
  const selected = new Set<string>();
  for (const part of parts) {
    const mediaKey = recoveryMediaKey(part);
    const occurrence = occurrences.get(mediaKey) ?? 0;
    occurrences.set(mediaKey, occurrence + 1);
    selected.add(action === 'degraded' ? `${mediaKey}:${String(occurrence)}` : mediaKey);
  }
  const reuseKey = sha256Hex(new TextEncoder().encode(JSON.stringify([
    action,
    [...selected].toSorted(),
  ])));
  return {
    strategy: MEDIA_RECOVERY_ID,
    action,
    rewrite: rewriteMessages((current) => {
      const currentOccurrences = new Map<string, number>();
      return mapMediaParts(
        current,
        (part) => {
          const mediaKey = recoveryMediaKey(part);
          const occurrence = currentOccurrences.get(mediaKey) ?? 0;
          currentOccurrences.set(mediaKey, occurrence + 1);
          return selected.has(action === 'degraded' ? `${mediaKey}:${String(occurrence)}` : mediaKey);
        },
        (part) => omitMediaPart(part, action),
      );
    }),
    ...(reusable ? { reuse: { key: reuseKey } } : {}),
  };
}

function degradeEntry(messages: readonly Message[]): LlmRecoveryEntry | undefined {
  const count = Math.max(0, countMediaParts(messages) - MEDIA_DEGRADE_KEEP_RECENT);
  return recoveryEntry('degraded', mediaParts(messages).slice(0, count));
}

function stripEntry(messages: readonly Message[], reusable = true): LlmRecoveryEntry | undefined {
  return recoveryEntry('stripped', mediaParts(messages), reusable);
}

export function createMediaDegradeRecovery(): LlmRecovery {
  return {
    propose: ({ error, request, appliedRecoveries, rawError }) => {
      const imageFormat =
        error.kind === 'image_format' ||
        ((error.kind === 'provider' || error.kind === 'syntax') &&
          IMAGE_FORMAT_PROVIDER_MESSAGE_PATTERNS.some((pattern) => pattern.test(error.message)));
      const requestTooLarge = isMediaSizeBadRequest(error);
      const genericBadRequest = !requestTooLarge && isGenericMediaBadRequest(error, rawError);
      if (!requestTooLarge && !imageFormat && !genericBadRequest) return undefined;
      const messages = request.content.messages;
      const stripped = appliedRecoveries.some(
        (recovery) => recovery.strategy === MEDIA_RECOVERY_ID && recovery.action === 'stripped',
      );
      if (genericBadRequest) {
        if (stripped) return undefined;
        return stripEntry(messages, false);
      }
      if (requestTooLarge && !stripped) {
        const degraded = degradeEntry(messages);
        if (degraded !== undefined) return degraded;
      }
      return stripEntry(messages);
    },
  };
}
