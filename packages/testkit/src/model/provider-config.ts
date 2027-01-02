import type { KimiConfig } from '#/fixtures/config';
import type { FakeModel } from '#/model/fake-model';
import { KIMI_MODELS, kimiModelOptions } from '#/model/kimi-models';

export type FakeProviderType = 'kimi' | 'openai' | 'openai_responses' | 'anthropic' | 'google-genai';

export interface FakeProviderOptions {
  readonly type?: FakeProviderType;
  readonly alias?: string;
  readonly providerAlias?: string;
  readonly modelName?: string;
  readonly maxContextSize?: number;
  readonly capabilities?: readonly string[];
  readonly supportEfforts?: readonly string[];
  readonly defaultEffort?: string;
  readonly apiKey?: string;
}

export type FakeModelEndpoint = Pick<FakeModel, 'origin' | 'baseUrl'>;

const DEFAULT_KIMI_MODEL = kimiModelOptions('k3.1-pro');

/** Tests run on a model many Kimi users have, unless they are about another one. */
export const FAKE_PROVIDER_DEFAULTS = {
  type: 'kimi',
  alias: 'testkit',
  modelName: DEFAULT_KIMI_MODEL.modelName,
  maxContextSize: DEFAULT_KIMI_MODEL.maxContextSize,
  apiKey: 'sk-testkit',
} as const;

/** The model of a provider that is not Kimi, when the test does not name one. */
export const PLAIN_MODEL = { modelName: 'testkit-model', maxContextSize: 262_144 } as const satisfies FakeProviderOptions;

function modelOptionsOf(options: FakeProviderOptions): FakeProviderOptions & { readonly modelName: string } {
  const kimi = (options.type ?? FAKE_PROVIDER_DEFAULTS.type) === 'kimi';
  if (!kimi) return { ...PLAIN_MODEL, ...withoutUndefined(options) };
  const { modelName = DEFAULT_KIMI_MODEL.modelName } = options;
  const known = KIMI_MODELS.find(({ id }) => id === modelName);
  const defaults = known === undefined ? { maxContextSize: PLAIN_MODEL.maxContextSize } : kimiModelOptions(known.id);
  return { ...defaults, ...withoutUndefined(options), modelName };
}

function withoutUndefined(options: FakeProviderOptions): FakeProviderOptions {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

export function fakeModelConfig(model: FakeModelEndpoint, options: FakeProviderOptions = {}): KimiConfig {
  const type = options.type ?? FAKE_PROVIDER_DEFAULTS.type;
  const alias = options.alias ?? FAKE_PROVIDER_DEFAULTS.alias;
  const providerAlias = options.providerAlias ?? alias;
  const { modelName, maxContextSize, capabilities, supportEfforts, defaultEffort } = modelOptionsOf(options);
  return {
    defaultModel: alias,
    providers: {
      [providerAlias]: {
        type,
        baseUrl: type === 'google-genai' ? model.origin : model.baseUrl,
        apiKey: options.apiKey ?? FAKE_PROVIDER_DEFAULTS.apiKey,
      },
    },
    models: {
      [alias]: {
        provider: providerAlias,
        model: modelName,
        maxContextSize,
        capabilities,
        supportEfforts,
        defaultEffort,
      },
    },
  };
}
