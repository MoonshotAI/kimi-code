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
  if (requested === undefined) return fallback;
  if (requested === 'off') return alwaysThinking ? fallback : 'off';
  if ((model?.thinking?.supportEfforts?.length ?? 0) === 0) return requested;
  if (requested === 'on') return fallback;
  return modelSupportsThinking(model) && modelSupportsThinkingEffort(requested, model, true) ? requested : fallback;
}

export function defaultThinkingConfigFor(
  effort: ThinkingEffort,
  model: LlmModelSpec | undefined,
): { readonly enabled: boolean; readonly effort?: string } {
  if (effort === 'off') return { enabled: false };
  if (effort === 'on') return { enabled: true };
  const efforts = model?.thinking?.supportEfforts;
  if (efforts !== undefined && efforts.includes(effort)) {
    const declared = model?.thinking?.defaultEffort;
    const ceiling =
      declared !== undefined && efforts.includes(declared) ? efforts.indexOf(declared) : efforts.length - 2;
    if (ceiling < 0) return { enabled: true };
    if (efforts.indexOf(effort) > ceiling) return { enabled: true, effort: efforts[ceiling]! };
  }
  return { enabled: true, effort };
}
