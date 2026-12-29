import { grandTotal, inputTotal, type TokenUsage } from '@moonshot-ai/core/llm/usage';

export const COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO = 0.02;

export function compactionRequestBudget(input: {
  readonly anchorUsage: TokenUsage | undefined;
  readonly includeAnchorOutput?: boolean;
  readonly toolStubTokens: number;
  readonly instructionTokens: number;
  readonly estimatedRequestTokens: number;
  readonly maxTokens: number;
  readonly droppedCount: number;
}) {
  let measured: number | undefined;
  if (input.droppedCount === 0 && input.anchorUsage !== undefined) {
    const prefix = input.includeAnchorOutput === false
      ? inputTotal(input.anchorUsage)
      : grandTotal(input.anchorUsage);
    if (Number.isFinite(prefix) && prefix > 0) {
      measured = prefix + input.toolStubTokens + input.instructionTokens;
    }
  }
  const completionBase = measured ?? input.estimatedRequestTokens;
  const estimatedTokens = Math.max(completionBase, input.estimatedRequestTokens);
  const usedTokens = Number.isFinite(input.maxTokens) && input.maxTokens > 0 && Number.isFinite(completionBase)
    ? completionBase + Math.ceil(input.maxTokens * COMPACTION_COMPLETION_BUDGET_MARGIN_RATIO)
    : undefined;
  return { estimatedTokens, usedTokens };
}
