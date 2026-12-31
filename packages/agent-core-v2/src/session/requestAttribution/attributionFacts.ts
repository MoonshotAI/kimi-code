import { z } from 'zod';

import { llmErrorRequestId } from '@moonshot-ai/core/llm/response';
import { unwrapErrorCause } from '#/_base/errors/errors';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import {
  APIStatusError,
  errorDiagnostics,
  isLlmErrorMessage,
} from '#/features/providerCatalog/catalog/errors';

export const STEP_MODEL_ATTRIBUTION_TYPE = 'session.step_model_attribution';

export type TurnTrigger =
  | 'user'
  | 'skill'
  | 'plugin_command'
  | 'subagent_task'
  | 'swarm_retry'
  | 'goal_continuation'
  | 'cron'
  | 'background_task'
  | 'tower_inbox'
  | 'shell_background'
  | 'other';

export type StepReason = 'turn_start' | 'tool_results' | 'compact';

export function turnTriggerOf(origin: PromptOrigin | undefined): TurnTrigger {
  if (origin === undefined) return 'other';
  switch (origin.kind) {
    case 'user':
      return 'user';
    case 'skill_activation':
      return origin.trigger === 'user-slash' ? 'skill' : 'other';
    case 'plugin_command':
      return 'plugin_command';
    case 'system_trigger':
      if (origin.name === 'subagent') return 'subagent_task';
      if (origin.name === 'goal_continuation') return 'goal_continuation';
      return 'other';
    case 'retry':
      return 'swarm_retry';
    case 'cron_job':
    case 'cron_missed':
      return 'cron';
    case 'task':
      return 'background_task';
    case 'injection':
      if (origin.variant === 'tower_inbox') return 'tower_inbox';
      if (origin.variant === 'shell_command_backgrounded') return 'shell_background';
      return 'other';
    case 'compaction_summary':
    case 'hook_result':
    case 'shell_command':
      return 'other';
  }
}

export function userInputIdOf(
  origin: PromptOrigin | undefined,
  promptId: string | undefined,
): string | undefined {
  if (promptId === undefined || promptId.length === 0) return undefined;
  if (origin === undefined) return undefined;
  if (origin.kind === 'user') return promptId;
  if (origin.kind === 'skill_activation' && origin.trigger === 'user-slash') return promptId;
  if (origin.kind === 'plugin_command') return promptId;
  return undefined;
}

export function normalizeRequestId(requestId: unknown): string | undefined {
  if (typeof requestId !== 'string') return undefined;
  const trimmed = requestId.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function apiRequestId(error: unknown): string | undefined {
  const raw = unwrapErrorCause(error);
  const fromDiagnostics = normalizeRequestId(
    (errorDiagnostics(error) ?? errorDiagnostics(raw))?.['requestId'],
  );
  if (fromDiagnostics !== undefined) return fromDiagnostics;
  if (raw instanceof APIStatusError) return normalizeRequestId(raw.requestId);
  return isLlmErrorMessage(error) ? normalizeRequestId(llmErrorRequestId(error)) : undefined;
}

export const turnModelSchema = z.object({ provider: z.string(), model: z.string() });
export type TurnReplyModel = z.infer<typeof turnModelSchema>;

export const turnModelStepSchema = z.object({
  step: z.int(),
  role: z.enum(['step', 'subagent']),
  model: z.string(),
  provider: z.string(),
  isKfc: z.boolean(),
  requestId: z.string().optional(),
});
export type TurnModelStep = z.infer<typeof turnModelStepSchema>;
export type RequestModel = Pick<TurnModelStep, 'model' | 'provider' | 'isKfc'> & { readonly providerName?: string; readonly thinkingEffort?: string };
