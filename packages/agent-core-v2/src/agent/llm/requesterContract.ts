import type { LlmRequestAttributes } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequestPart } from '@moonshot-ai/core/llm/requester';
import type { ProfileModelContext } from '#/agent/profile/profile';
import type { AgentLLMRequestLogFields, AgentLLMRequestSource } from '#/features/usage/agent/usage';

export const KIMI_CODE_INFINITE_RETRY_ENV = 'KIMI_CODE_INFINITE_RETRY';

export interface RequestConfigSnapshot {
  readonly resolved: ProfileModelContext;
  readonly params: InitializedLlmRequestPart;
  readonly systemPrompt: string;
  readonly maxCompletionTokensCap?: number;
}

export function requestSourceOf(attributes: LlmRequestAttributes | undefined): AgentLLMRequestSource {
  const logFields = attributes?.logFields as AgentLLMRequestLogFields | undefined;
  if (attributes?.kind === 'loop') {
    return {
      type: 'turn',
      turnId: attributes.turnId ?? 0,
      ...(attributes.step === undefined ? {} : { step: attributes.step }),
      ...(logFields === undefined ? {} : { logFields }),
    };
  }
  const kind = attributes?.kind;
  const requestKind = kind === 'compaction'
    ? 'full_compaction'
    : kind === 'prediction'
      ? 'prompt_prediction'
      : kind;
  return {
    type: 'operation',
    ...(attributes?.turnId === undefined ? {} : { turnId: attributes.turnId }),
    ...(requestKind === undefined ? {} : { requestKind }),
    ...(logFields === undefined ? {} : { logFields }),
  };
}

export function requestKindForTelemetry(source: AgentLLMRequestSource): string {
  return source.type === 'turn' ? 'turn' : source.requestKind ?? 'operation';
}

export function agentLLMRequestLogFields(source: AgentLLMRequestSource | undefined): AgentLLMRequestLogFields {
  switch (source?.type) {
    case 'turn':
      return {
        ...source.logFields,
        ...(source.step === undefined
          ? {}
          : { turnStep: `${String(source.turnId)}.${String(source.step)}` }),
      };
    case 'operation':
      return {
        ...source.logFields,
        ...(source.requestKind === undefined ? {} : { requestKind: source.requestKind }),
      };
    case undefined:
      return {};
  }
}
