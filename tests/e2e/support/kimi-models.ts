import type { ModelConfig } from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS, kimiModelOptions, PLAIN_MODEL, type FakeProviderOptions } from '@moonshot-ai/testkit/model';

/**
 * The two models most Kimi users work with. A scenario runs on one of them, which the Playwright project picks: the
 * surfaces share the engine, so every behavior meets both models without running twice. A scenario about something
 * that depends on the model, such as the request prefix, runs once for each of them on every surface.
 */
export const COMMON_KIMI_MODELS = ['k3.1-pro', 'k3.2-flash'] as const;

export type CommonKimiModel = (typeof COMMON_KIMI_MODELS)[number];

type ScenarioModel = ModelConfig & { readonly maxContextSize: number };

/** The model a scenario runs on, and the other common one for a scenario that needs a second. */
export interface ScenarioModels {
  readonly main: ScenarioModel;
  readonly other: ScenarioModel;
}

/** A model that is not from Kimi and gets every tool up front, as most models of other services do. */
export const MODEL_WITHOUT_TOOL_LOADING = { ...PLAIN_MODEL, capabilities: ['tool_use'] } as const satisfies FakeProviderOptions;

export function scenarioModels(picked: CommonKimiModel, provider: FakeProviderOptions = {}): ScenarioModels {
  const main = COMMON_KIMI_MODELS.find((model) => model === provider.modelName) ?? picked;
  return { main: modelConfig(main), other: modelConfig(main === 'k3.1-pro' ? 'k3.2-flash' : 'k3.1-pro') };
}

export function scenarioProvider(picked: CommonKimiModel, provider: FakeProviderOptions = {}): FakeProviderOptions {
  return isKimi(provider) && provider.modelName === undefined ? { ...kimiModelOptions(picked), ...provider } : provider;
}

/** The context window of the model a scenario starts with, when it does not set one itself. */
export function scenarioWindow(provider: FakeProviderOptions = {}): number {
  return provider.maxContextSize ?? (isKimi(provider) ? FAKE_PROVIDER_DEFAULTS : PLAIN_MODEL).maxContextSize;
}

function isKimi({ type = FAKE_PROVIDER_DEFAULTS.type }: FakeProviderOptions): boolean {
  return type === 'kimi';
}

function modelConfig(id: CommonKimiModel): ScenarioModel {
  const { modelName, maxContextSize, capabilities, supportEfforts, defaultEffort } = kimiModelOptions(id);
  return { provider: FAKE_PROVIDER_DEFAULTS.alias, model: modelName, maxContextSize, capabilities, supportEfforts, defaultEffort };
}
