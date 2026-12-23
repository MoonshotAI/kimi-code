import type { ContentPart, Message, ThinkPart } from '#/llm/message';
import type { LlmRecovery, LlmRecoveryEntry } from '#/llm/policy/recovery';
import { isThinkingSignatureError } from '#/llm/protocol/rules/status';
import type { LlmRequest } from '#/llm/request';
import { sha256Hex } from '#/utils/hash';

export const THINKING_SIGNATURE_RECOVERY_STRATEGY = 'thinking-signature';

function thinkPartKey(part: ThinkPart): string {
  return sha256Hex(
    new TextEncoder().encode(
      `${part.redacted === true ? '1' : '0'}\0${part.encrypted ?? ''}\0${part.think}`,
    ),
  );
}

function collectThinkKeys(messages: readonly Message[]): string[] {
  const keys = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.content) {
      if (part.type === 'think') keys.add(thinkPartKey(part));
    }
  }
  return [...keys];
}

function stripSelectedThinkParts(
  messages: readonly Message[],
  selected: ReadonlySet<string>,
): readonly Message[] {
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== 'assistant') return message;
    let partChanged = false;
    const content: ContentPart[] = [];
    for (const part of message.content) {
      if (part.type === 'think' && selected.has(thinkPartKey(part))) {
        partChanged = true;
        continue;
      }
      content.push(part);
    }
    if (!partChanged) return message;
    changed = true;
    return { ...message, content };
  });
  return changed ? next : messages;
}

export function createThinkingSignatureRecovery(): LlmRecovery {
  return {
    propose: ({ error, request }): LlmRecoveryEntry | undefined => {
      if (!isThinkingSignatureError(error)) return undefined;
      const keys = collectThinkKeys(request.content.messages);
      if (keys.length === 0) return undefined;
      const selected = new Set(keys);
      const reuseKey = sha256Hex(
        new TextEncoder().encode(JSON.stringify(['strip', [...selected].toSorted()])),
      );
      return {
        strategy: THINKING_SIGNATURE_RECOVERY_STRATEGY,
        action: 'strip',
        rewrite: (current: LlmRequest) => {
          const messages = stripSelectedThinkParts(current.content.messages, selected);
          return messages === current.content.messages
            ? current
            : { ...current, content: { ...current.content, messages } };
        },
        reuse: { key: reuseKey },
      };
    },
  };
}
