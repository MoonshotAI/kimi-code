import { grandTotal, inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';

export const COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO = 0.02;

export function compactionRequestUsedTokens(input: {
  readonly anchorUsage: TokenUsage | undefined;
  readonly includeAnchorOutput?: boolean;
  readonly toolStubTokens: number;
  readonly instructionTokens: number;
  readonly estimatedRequestTokens: number;
  readonly maxTokens: number;
  readonly droppedCount: number;
}): number | undefined {
  if (!Number.isFinite(input.maxTokens) || input.maxTokens <= 0) return undefined;
  const margin = Math.ceil(input.maxTokens * COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO);
  if (input.droppedCount === 0 && input.anchorUsage !== undefined) {
    const measuredTotal =
      input.includeAnchorOutput === false
        ? inputTotal(input.anchorUsage)
        : grandTotal(input.anchorUsage);
    if (Number.isFinite(measuredTotal) && measuredTotal > 0) {
      return measuredTotal + input.toolStubTokens + input.instructionTokens + margin;
    }
  }
  if (!Number.isFinite(input.estimatedRequestTokens)) return undefined;
  return input.estimatedRequestTokens + margin;
}
