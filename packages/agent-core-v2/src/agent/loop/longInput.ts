import type { ContentPart, TextPart } from '@moonshot-ai/core/llm/message';
import { isSkillActivationPart } from '@moonshot-ai/core/llm/origin';
import { codePointBoundaryStart, sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import { isUserPromptSubmitHookPart } from '#/agent/contextMemory/hookParts';
import type { ISessionMediaStore } from '#/agent/media/sessionMediaStore';

const MAX_INLINE_INPUT_CHARS = 50_000;
const PREVIEW_CHARS = 2_000;

export function isLongInput(part: ContentPart): part is TextPart {
  return part.type === 'text' && part.text.length > MAX_INLINE_INPUT_CHARS &&
    !isSkillActivationPart(part) && !isUserPromptSubmitHookPart(part);
}

export async function attachLongInput(
  parts: readonly ContentPart[],
  store: ISessionMediaStore,
  signal: AbortSignal,
): Promise<ContentPart[]> {
  const result: ContentPart[] = [];
  for (const part of parts) {
    if (!isLongInput(part)) {
      result.push(part);
      continue;
    }
    const { text } = part;
    const path = await store.put({ bytes: Buffer.from(text), filename: 'user-input.txt', mimeType: 'text/plain', signal });
    const head = sliceOnCodePointBoundary(text, PREVIEW_CHARS);
    const tail = text.slice(codePointBoundaryStart(text, text.length - PREVIEW_CHARS));
    const omitted = text.length - head.length - tail.length;
    const notice = `[User input excerpt. ${String(omitted)} characters omitted. Use Read on ${path} for the full text.]`;
    result.push({ ...part, text: `${head}\n${notice}\n${tail}` });
  }
  return result;
}
