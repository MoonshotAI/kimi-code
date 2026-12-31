import type { ContentPart } from '@moonshot-ai/core/llm/message';
import { matchSingleMediaPathTag } from '#/features/media/mediaRef';
import { matchSingleMentionTag, mentionLabel } from '#/agent/prompt/mentionTag';
import { extractImageCompressionCaptions } from '#/features/media/image-compress';

const MAX_TITLE_LENGTH = 200;
const MAX_LAST_PROMPT_LENGTH = 4000;
const MAX_URL_LENGTH = 2000;

export function titleFromPromptMetadataText(text: string): string {
  return text.slice(0, MAX_TITLE_LENGTH);
}

export function promptMetadataTextFromContentParts(
  parts: readonly ContentPart[],
  clientMetadata?: unknown,
): string | undefined {
  if (Array.isArray(clientMetadata) && clientMetadata.length > 0) {
    const displayTexts = clientMetadata.map((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) return undefined;
      const text = (entry as { display_text?: unknown }).display_text;
      return typeof text === 'string' ? text : undefined;
    });
    if (displayTexts.every((text) => text !== undefined)) return promptMetadataTextFromText(displayTexts.join('\n'));
  }
  return promptMetadataTextFromText(promptDisplayTextFromContentParts(parts));
}

export function promptDisplayTextFromContentParts(parts: readonly ContentPart[]): string {
  const texts: string[] = [];
  for (const part of parts) {
    const text = promptPartText(part);
    if (text !== undefined) texts.push(text);
  }
  return texts.join('\n');
}

/** Tells a long path from a key that happens to contain slashes: folder names are made of short words, keys are not. */
function isFilePath(run: string, before: string, after: string): boolean {
  const names = run.split('/');
  if (names.length === 1 || /[+=]/.test(run)) return false;
  const hasExtension = /^\.[A-Za-z]{1,5}\b/.test(after);
  const looksLikeNames = names.every((name, index) =>
    (hasExtension && index === names.length - 1 && name.length < 20) || name.split(/[_-]/).every(isWord));
  return looksLikeNames && !isInUrl(before);
}

function isInUrl(before: string): boolean {
  const start = before.slice(-MAX_URL_LENGTH).split(/\s/).at(-1) ?? '';
  return start.length === MAX_URL_LENGTH || start.includes('://');
}

function isWord(text: string): boolean {
  if (text.length >= 30) return false;
  return /^[A-Z]?[a-z]*(?:[A-Z][a-z]+)*\d{0,2}$/.test(text) || /^(?:[a-z0-9]{1,6}|\d{1,8})$/.test(text);
}

export function promptMetadataTextFromText(text: string): string | undefined {
  const sanitized = text
    .replaceAll(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,
      '[redacted]',
    )
    .replaceAll(/\b(authorization)\s*:\s*bearer\s+\S+/gi, '$1: Bearer [redacted]')
    .replaceAll(
      /\b(api[_-]?key|token|secret|password|passwd|pwd)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1=[redacted]',
    )
    .replaceAll(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replaceAll(/\b[A-Za-z0-9][A-Za-z0-9+/=_-]{39,}\b/g, (run, offset: number, whole: string) =>
      isFilePath(run, whole.slice(0, offset), whole.slice(offset + run.length)) ? run : '[redacted]')
    .replaceAll(/\p{Cc}+/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

  if (sanitized.length === 0) return undefined;
  return sanitized.slice(0, MAX_LAST_PROMPT_LENGTH);
}

function promptPartText(part: ContentPart): string | undefined {
  switch (part.type) {
    case 'text': {
      if (matchSingleMediaPathTag(part.text) !== undefined) return undefined;
      const mention = matchSingleMentionTag(part.text);
      if (mention !== undefined) return mentionLabel(mention);
      const { text } = extractImageCompressionCaptions(part.text);
      return text.trim().length === 0 ? undefined : text;
    }
    case 'image_url':
      return '[image]';
    case 'audio_url':
      return '[audio]';
    case 'video_url':
      return '[video]';
    case 'think':
      return undefined;
  }
}
