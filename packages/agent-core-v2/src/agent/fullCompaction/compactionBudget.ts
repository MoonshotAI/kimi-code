import { grandTotal, inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';

export const COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO = 0.02;

export function compactionRequestUsedTokens(input: {
  readonly anchorUsage: TokenUsage | undefined;
  readonly instructionTokens: number;
  readonly estimatedRequestTokens: number;
  readonly maxTokens: number;
  readonly droppedCount: number;
}): number | undefined {
  if (!Number.isFinite(input.maxTokens) || input.maxTokens <= 0) return undefined;
  const margin = Math.ceil(input.maxTokens * COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO);
  if (input.droppedCount === 0 && input.anchorUsage !== undefined) {
    const measuredInput = inputTotal(input.anchorUsage);
    if (Number.isFinite(grandTotal(input.anchorUsage)) && measuredInput > 0) {
      return measuredInput + input.instructionTokens + margin;
    }
  }
  if (!Number.isFinite(input.estimatedRequestTokens)) return undefined;
  return input.estimatedRequestTokens + margin;
}
