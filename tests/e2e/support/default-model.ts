import type { ModelConfig } from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS, kimiModelOptions, type FakeProviderOptions } from '@moonshot-ai/testkit/model';

const SCENARIO_CONTEXT_SIZE = FAKE_PROVIDER_DEFAULTS.maxContextSize;

/**
 * Scenarios run on a model Kimi users have, so that they take the paths those users take, the ones the product
 * keeps for a single model included. Only the context window is smaller than the real one, so that a scenario
 * can fill it; k3-256k has this size. To move the scenarios to a newer model, change the name here.
 */
export const DEFAULT_MODEL = { ...kimiModelOptions('k3.1-pro'), maxContextSize: SCENARIO_CONTEXT_SIZE };

/** Another model many Kimi users have, for a scenario that switches models or must not depend on the default one. */
export const OTHER_KIMI_MODEL = { ...kimiModelOptions('k3.2-flash'), maxContextSize: SCENARIO_CONTEXT_SIZE };

/** A model that is not from Kimi and gets every tool up front, as most models of other services do. */
export const MODEL_WITHOUT_TOOL_LOADING = {
  modelName: FAKE_PROVIDER_DEFAULTS.modelName,
  capabilities: ['tool_use'],
  supportEfforts: undefined,
  defaultEffort: undefined,
} as const satisfies FakeProviderOptions;

export function scenarioModel(options: FakeProviderOptions = {}): FakeProviderOptions {
  return (options.type ?? DEFAULT_MODEL.type) === DEFAULT_MODEL.type ? { ...DEFAULT_MODEL, ...options } : options;
}

/** The same model as an entry of `config.models`, for a scenario that changes one of its settings or adds a second model. */
export function modelConfig({ modelName, maxContextSize, capabilities, supportEfforts, defaultEffort }: typeof DEFAULT_MODEL | typeof OTHER_KIMI_MODEL): ModelConfig {
  return { provider: FAKE_PROVIDER_DEFAULTS.alias, model: modelName, maxContextSize, capabilities, supportEfforts, defaultEffort };
}
