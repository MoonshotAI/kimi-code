import {
  stripPrefixBoundSignatures,
  type ContentPart,
  type Message,
} from '@moonshot-ai/core/llm/message';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import { grandTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import {
  buildCompactionSummaryText,
  COMPACTION_SUFFIX_ELISION_VARIANT,
  isCompactionSummaryMessage,
} from '#/agent/contextMemory/compactionHandoff';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';

const PRESERVED_TAIL_MARKER =
  'The messages after this summary are the most recent step from before compaction, kept verbatim.';

export const POST_COMPACT_PRESERVED_TAIL_NOTE =
  `${PRESERVED_TAIL_MARKER} The summary excludes this step. Check its results before repeating any action.`;

export interface PostCompactionBoundary {
  readonly summaryIndex: number;
  readonly preservedAssistantIndex: number;
}

export interface PostCompactionUsageAnchor extends PostCompactionBoundary {
  readonly index: number;
}

export function buildCompactionSummaryWithTailNote(
  summary: string,
  hasPreservedTail: boolean,
): string {
  const base = buildCompactionSummaryText(summary);
  return hasPreservedTail ? `${base}\n\n${POST_COMPACT_PRESERVED_TAIL_NOTE}` : base;
}

export function isPartialAssistant(message: Message): boolean {
  if (message.role !== 'assistant') return false;
  return (message as ContextMessage).partial === true || message.attributes?.partial === true;
}

export function assistantUsageOf(message: Message | undefined): TokenUsage | undefined {
  if (message?.role !== 'assistant') return undefined;
  return (message as ContextMessage).usage ?? message.attributes?.usage;
}

export function assistantUsageTotal(message: Message): number | undefined {
  if (message.role !== 'assistant' || isPartialAssistant(message)) return undefined;
  const usage = assistantUsageOf(message);
  if (usage === undefined) return undefined;
  const total = grandTotal(usage);
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

export function findLatestCommittedAssistantIndex(messages: readonly Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'assistant' && !isPartialAssistant(messages[i]!)) return i;
  }
  return -1;
}

export function findPostCompactionBoundary(messages: readonly Message[]): PostCompactionBoundary {
  let summaryIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isCompactionSummaryMessage(messages[i]!)) {
      summaryIndex = i;
      break;
    }
  }
  if (summaryIndex < 0 || !hasPreservedTailNote(messages[summaryIndex]!.content)) {
    return { summaryIndex, preservedAssistantIndex: -1 };
  }
  for (let i = summaryIndex + 1; i < messages.length; i++) {
    const entry = messages[i]!;
    if (entry.role === 'assistant') {
      return {
        summaryIndex,
        preservedAssistantIndex: isPartialAssistant(entry) ? -1 : i,
      };
    }
    if (entry.role === 'user') {
      const origin = messageOrigin(entry);
      if (origin?.kind === 'injection' && origin.variant === COMPACTION_SUFFIX_ELISION_VARIANT) {
        continue;
      }
      break;
    }
  }
  return { summaryIndex, preservedAssistantIndex: -1 };
}

export function findLatestPostCompactionUsageIndex(
  messages: readonly Message[],
  end = messages.length,
): PostCompactionUsageAnchor {
  const { summaryIndex, preservedAssistantIndex } = findPostCompactionBoundary(messages);
  const floor = summaryIndex + 1;
  const limit = Math.min(end, messages.length);
  for (let i = limit - 1; i >= floor; i--) {
    if (i === preservedAssistantIndex) continue;
    if (assistantUsageTotal(messages[i]!) !== undefined) {
      return { index: i, summaryIndex, preservedAssistantIndex };
    }
  }
  return { index: -1, summaryIndex, preservedAssistantIndex };
}

export function projectPreservedCompactionMessage<T extends Message>(message: T): T {
  if (message.role !== 'assistant') return message;
  const stripped = stripPrefixBoundSignatures(message);
  if (stripped.role !== 'assistant') return stripped;
  const hasTopUsage = 'usage' in stripped && (stripped as ContextMessage).usage !== undefined;
  const attributes = stripped.attributes;
  const hasAttrUsage = attributes?.usage !== undefined;
  if (!hasTopUsage && !hasAttrUsage) return stripped;
  const next: Record<string, unknown> = { ...stripped };
  if (hasTopUsage) delete next['usage'];
  if (hasAttrUsage && attributes !== undefined) {
    const { usage: _usage, ...restAttributes } = attributes;
    if (Object.keys(restAttributes).length === 0) {
      delete next['attributes'];
    } else {
      next['attributes'] = restAttributes;
    }
  }
  return next as T;
}

export function projectCompactionBoundaryMessages<T extends Message>(
  messages: readonly T[],
): readonly T[] {
  const { preservedAssistantIndex } = findPostCompactionBoundary(messages);
  if (preservedAssistantIndex < 0) return messages;
  const target = messages[preservedAssistantIndex]!;
  const projected = projectPreservedCompactionMessage(target);
  if (projected === target) return messages;
  const copy = messages.slice();
  copy[preservedAssistantIndex] = projected;
  return copy;
}

export function createCompactionBoundaryResolver(): LlmResolver {
  return {
    id: 'compaction-boundary',
    recoveryRequest: 'resolved',
    resolve: (request) => {
      const messages = projectCompactionBoundaryMessages(request.content.messages);
      if (messages === request.content.messages) return Promise.resolve(request);
      return Promise.resolve({
        ...request,
        content: {
          ...request.content,
          messages: [...messages],
        },
      });
    },
  };
}

function hasPreservedTailNote(content: readonly ContentPart[]): boolean {
  for (const part of content) {
    if (part.type === 'text' && part.text.includes(PRESERVED_TAIL_MARKER)) {
      return true;
    }
  }
  return false;
}

function messageOrigin(message: Message): PromptOrigin | undefined {
  return (
    (message.attributes?.origin as PromptOrigin | undefined) ??
    (message as ContextMessage).origin
  );
}
