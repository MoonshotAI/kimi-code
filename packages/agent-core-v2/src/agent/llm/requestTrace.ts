import { llmErrorRequestId } from '@moonshot-ai/core/llm/response';

import { unwrapErrorCause } from '#/errors';
import {
  APIStatusError,
  errorDiagnostics,
  isLlmErrorMessage,
} from '#/features/providerCatalog/catalog/errors';

export interface LLMRequestTrace {
  readonly requestId: string | undefined;
}

export function apiRequestId(error: unknown): string | undefined {
  const raw = unwrapErrorCause(error);
  const fromDiagnostics = nonEmptyRequestId((errorDiagnostics(error) ?? errorDiagnostics(raw))?.['requestId']);
  if (fromDiagnostics !== undefined) return fromDiagnostics;
  if (raw instanceof APIStatusError) return nonEmptyRequestId(raw.requestId);
  return isLlmErrorMessage(error) ? nonEmptyRequestId(llmErrorRequestId(error)) : undefined;
}

function nonEmptyRequestId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
