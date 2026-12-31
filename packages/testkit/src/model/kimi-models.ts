import type { FakeProviderOptions } from '#/model/provider-config';

export interface KimiModel {
  readonly id: string;
  readonly display_name: string;
  readonly limit: { readonly context: number };
  readonly modalities: { readonly input: readonly ('text' | 'image' | 'video')[]; readonly output: readonly ['text'] };
  readonly reasoning: { readonly type: 'only'; readonly effort?: { readonly valid: readonly string[]; readonly default: string } };
  readonly tools: { readonly dynamic_load: boolean };
  readonly fold: boolean;
}

const EFFORTS = { type: 'only', effort: { valid: ['low', 'high', 'max'], default: 'high' } } as const;
const SEES_VIDEO = { input: ['text', 'image', 'video'], output: ['text'] } as const;

/**
 * The models Kimi users get, with the fields the product reads, as `GET https://api.kimi.com/coding/v1/models`
 * listed them on 2026-12-30. This is the only copy: tests take a model from here, so that they run with the name,
 * the thinking, the input types and the tool loading of a real one. When the service lists a new model, add it here.
 */
export const KIMI_MODELS = [
  { id: 'kimi-for-coding', display_name: 'K2.8 Preview (Retiring Jan 12, 2027)', limit: { context: 1_048_576 }, modalities: SEES_VIDEO, reasoning: EFFORTS, tools: { dynamic_load: true }, fold: true },
  { id: 'kimi-for-coding-highspeed', display_name: 'K2.7 Code Highspeed (Retiring Jan 12, 2027)', limit: { context: 262_144 }, modalities: SEES_VIDEO, reasoning: { type: 'only' }, tools: { dynamic_load: false }, fold: true },
  { id: 'k3', display_name: 'K3', limit: { context: 1_048_576 }, modalities: SEES_VIDEO, reasoning: EFFORTS, tools: { dynamic_load: true }, fold: false },
  { id: 'k3-256k', display_name: 'K3-256k', limit: { context: 262_144 }, modalities: { input: ['text', 'image'], output: ['text'] }, reasoning: EFFORTS, tools: { dynamic_load: true }, fold: false },
  { id: 'k3.1-pro', display_name: 'K3.1 Pro', limit: { context: 1_048_576 }, modalities: SEES_VIDEO, reasoning: EFFORTS, tools: { dynamic_load: true }, fold: false },
  { id: 'k3.1-pro-highspeed', display_name: 'K3.1 Pro Highspeed 2x Usage Cost', limit: { context: 1_048_576 }, modalities: SEES_VIDEO, reasoning: EFFORTS, tools: { dynamic_load: true }, fold: false },
  { id: 'k3.2-flash', display_name: 'K3.2 Flash', limit: { context: 1_048_576 }, modalities: SEES_VIDEO, reasoning: EFFORTS, tools: { dynamic_load: true }, fold: false },
] as const satisfies readonly KimiModel[];

export type KimiModelId = (typeof KIMI_MODELS)[number]['id'];

export function kimiModel(id: KimiModelId): KimiModel {
  return KIMI_MODELS.find((model) => model.id === id)!;
}

/** The config of a Kimi model, the same the product writes for it after a sign-in. */
export function kimiModelOptions(id: KimiModelId) {
  const { limit, modalities, reasoning, tools } = kimiModel(id);
  return {
    type: 'kimi',
    modelName: id,
    maxContextSize: limit.context,
    capabilities: [
      'thinking',
      'always_thinking',
      ...(modalities.input.includes('image') ? ['image_in'] : []),
      ...(modalities.input.includes('video') ? ['video_in'] : []),
      'tool_use',
      ...(tools.dynamic_load ? ['dynamically_loaded_tools'] : []),
    ],
    supportEfforts: reasoning.effort?.valid,
    defaultEffort: reasoning.effort?.default,
  } as const satisfies FakeProviderOptions;
}
