import { pick } from 'radashi';

import type {
  LlmModelSpec,
  LlmRequestModel,
  LlmSampling,
  ResponseFormat,
} from '#/llm/request';

import { InsufficientOutputBudgetError, SyntaxRequestFormatError } from '../errors';
import type { PassContext } from '../pipeline';
import type { LlmModule, Protocol } from '../protocol';

export function withProtocolCapabilities(
  spec: LlmModelSpec,
  protocol: Pick<Protocol, 'capability'>,
): LlmModelSpec {
  const inferredCapabilities = protocol.capability?.(spec.name);
  if (inferredCapabilities === undefined) return spec;

  const explicitCapabilities = spec.capability;
  return {
    ...spec,
    capability: {
      ...inferredCapabilities,
      ...explicitCapabilities,
    },
  };
}

export interface ModelLegality {
  readonly sampling: readonly (keyof LlmSampling)[];
  readonly responseFormats?: readonly ResponseFormat['type'][];
  readonly minOutputTokens?: number;
  readonly clampMaxOutputTokens?: (maxOutputTokens: number, model: LlmModelSpec) => number;
  readonly clampToRemainingWindow?: boolean;
  readonly fillMaxOutputTokens?: (model: LlmModelSpec, usedTokens: number | undefined) => number | undefined;
  readonly verify?: (model: LlmRequestModel, ctx: PassContext) => void;
}

export function legalizeModel(
  module: LlmModule,
  legality: ModelLegality,
  keepCacheKey: boolean,
  ctx: PassContext,
): LlmRequestModel {
  const { model } = module;
  const format = model.responseFormat?.type;
  if (format !== undefined && legality.responseFormats !== undefined && !legality.responseFormats.includes(format)) {
    throw new SyntaxRequestFormatError(`The '${format}' response format is not supported by this protocol.`);
  }
  const legal: LlmRequestModel = {
    ...model,
    cacheKey: keepCacheKey ? model.cacheKey : undefined,
    sampling: model.sampling === undefined ? undefined : pick(model.sampling, [...legality.sampling]),
    maxOutputTokens: legalOutputCap(module, legality),
  };
  legality.verify?.(legal, ctx);
  return legal;
}

function legalOutputCap(module: LlmModule, legality: ModelLegality): number | undefined {
  const { maxOutputTokens, spec } = module.model;
  if (maxOutputTokens === 'none') return undefined;
  const { usedTokens } = module.content;
  const explicit = maxOutputTokens === undefined || maxOutputTokens <= 0 ? undefined : maxOutputTokens;
  const requested = explicit ?? legality.fillMaxOutputTokens?.(spec, usedTokens);
  if (requested === undefined) return undefined;
  const window = spec.maxContextSize;
  const minimum = legality.minOutputTokens;
  if (minimum !== undefined && requested < minimum) {
    throw new SyntaxRequestFormatError(`The output token limit must be at least ${minimum}, got ${requested}.`);
  }
  let cap = requested;
  if (legality.clampToRemainingWindow !== false && window !== undefined && window > 0 && usedTokens !== undefined) {
    const room = window - usedTokens;
    if (minimum !== undefined && room < minimum) {
      throw new InsufficientOutputBudgetError(
        `This request needs at least ${minimum} output tokens, but only ${room} tokens remain in the context window.`,
        Math.min(window - minimum, spec.maxInputSize ?? window),
      );
    }
    cap = Math.max(1, Math.min(requested, room));
  }
  return legality.clampMaxOutputTokens?.(cap, spec) ?? cap;
}
