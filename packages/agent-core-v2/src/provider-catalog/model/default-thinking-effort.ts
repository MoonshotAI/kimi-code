import {
  defaultThinkingEffortForModel,
  modelSupportsThinking,
  modelSupportsThinkingEffort,
  normalizeRequestedThinkingEffort,
} from '@moonshot-ai/core/llm/thinking';
import type { LlmModelSpec, ThinkingEffort } from '@moonshot-ai/core/llm/request';

export interface DefaultThinkingConfig {
  readonly enabled?: boolean;
  readonly effort?: string;
}

export function resolveDefaultThinkingEffort(
  config: DefaultThinkingConfig | undefined,
  model: LlmModelSpec | undefined,
  isDefaultModel: boolean,
): ThinkingEffort {
  const fallback = defaultThinkingEffortForModel(model);
  if (!isDefaultModel) return fallback;
  const alwaysThinking = model?.thinking?.alwaysThinking === true;
  const configured = normalizeRequestedThinkingEffort(config?.effort);
  const requested = config?.enabled === false && !alwaysThinking ? 'off' : configured;
  if (requested === undefined || requested === 'on') return fallback;
  if (requested === 'off') return alwaysThinking ? fallback : 'off';
  const declaresEfforts = (model?.thinking?.supportEfforts?.length ?? 0) > 0;
  return modelSupportsThinking(model) && declaresEfforts && modelSupportsThinkingEffort(requested, model, true)
    ? requested
    : fallback;
}
