import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService, type ILogger } from '#/_base/log/log';
import { LifecycleScope } from '#/app/scopes';
import { KimiFiles, kimiFilesBaseUrl, type KimiFilesFetch } from '#human/llm-kimi/files';
import type { ProviderMediaContribution } from '#human/llm/media/upload';
import type { LlmModel } from '#human/llm/model';
import type { ProtocolBase } from '#human/llm/protocol/base';
import type { ProviderConnection } from '#human/llm/protocol/connection';
import type { ProtocolTraitFor } from '#human/llm/provider/definition';
import { anthropicBase, anthropicBetaBase } from '#human/llm/requester/bases/anthropic/requester';
import { antigravityBase } from '#human/llm/requester/bases/antigravity/requester';
import {
  createGoogleGenAIBase,
  googleGenAIBase,
} from '#human/llm/requester/bases/google-genai/requester';
import { openAIResponsesBase } from '#human/llm/requester/bases/openai-responses/requester';
import { openAIBase } from '#human/llm/requester/bases/openai/requester';
import type { OpenAITrait } from '#human/llm/requester/bases/openai/trait';
import type { LlmErrorClassifier } from '#human/llm/requester/requester';
import type { ModelThinkingMetadata } from '#human/llm/thinking';

import { UNKNOWN_CAPABILITY, toLlmCapability, type ModelCapability } from '../contract/capability';
import type { Model } from '../model/catalog';
import type { ResolvedLlmModel } from '../model/model-requester-impl';
import {
  anthropicConnection,
  geminiConnection,
  getProviderDefinition,
  openAIConnection,
  resolveProviderDefinition,
  vertexConnection,
} from '../provider/provider-definition';
import { IProtocolAdapterRegistry, type Protocol } from './protocol';
import { getProtocolBase, listProtocolBases, type ProtocolBaseId } from './protocol-base';

const vertexGenAIBase = createGoogleGenAIBase({ vertexai: true });

const kimiMedia: ProviderMediaContribution = kimiMediaContribution();

function kimiFiles(model: LlmModel, mediaFetch?: KimiFilesFetch): KimiFiles {
  return new KimiFiles({
    apiKey: model.apiKey,
    baseUrl: kimiFilesBaseUrl(model),
    defaultHeaders: model.defaultHeaders === undefined ? undefined : { ...model.defaultHeaders },
    ...(mediaFetch === undefined ? {} : { fetch: mediaFetch }),
  });
}

function kimiMediaContribution(mediaFetch?: KimiFilesFetch): ProviderMediaContribution {
  return {
    uploadVideo: (video, { model, signal }) =>
      kimiFiles(model, mediaFetch).uploadVideo(video, { signal }),
    uploadImage: (image, { model, signal }) =>
      kimiFiles(model, mediaFetch).uploadImage(image, { signal }),
    checkUploadFailed: (id, { model, signal }) =>
      kimiFiles(model, mediaFetch).hasFailed(id, { signal }),
  };
}

function mediaFor(mediaFetch?: KimiFilesFetch): ProviderMediaContribution {
  return mediaFetch === undefined ? kimiMedia : kimiMediaContribution(mediaFetch);
}

interface AdapterRoute {
  readonly base: ProtocolBase<ProtocolTraitFor<Protocol>>;
  readonly trait?: ProtocolTraitFor<Protocol>;
  readonly connection?: ProviderConnection;
  readonly classifyError?: LlmErrorClassifier;
  readonly providerId: string;
  readonly media?: ProviderMediaContribution;
}

function openAIReasoningTraitFor(model: Model): OpenAITrait | undefined {
  const reasoningKey = model.providerOptions?.reasoningKey ?? model.reasoningKey;
  const toolMessageConversion = model.providerOptions?.toolMessageConversion;
  if (reasoningKey === undefined && toolMessageConversion === undefined) return undefined;
  return { reasoningKey, toolMessageConversion };
}

function routeFor(model: Model, mediaFetch: KimiFilesFetch | undefined): AdapterRoute {
  const definition = resolveProviderDefinition(
    model.providerType,
    model.providerName,
    model.protocol,
  );
  const routeMedia = definition?.modelSource === 'oauth-catalog' ? mediaFor(mediaFetch) : undefined;
  const custom =
    definition !== undefined &&
    (definition.base !== undefined ||
      definition.trait !== undefined ||
      definition.connection !== undefined ||
      definition.classifyError !== undefined)
      ? definition
      : undefined;
  switch (model.protocol) {
    case 'openai':
      return custom !== undefined
        ? {
            base: custom.base ?? openAIBase,
            trait: custom.trait ?? openAIReasoningTraitFor(model),
            connection: custom.connection,
            classifyError: custom.classifyError,
            providerId: 'openai',
            media: routeMedia,
          }
        : {
            base: openAIBase,
            trait: openAIReasoningTraitFor(model),
            connection: openAIConnection,
            providerId: 'openai',
          };
    case 'openai_responses': {
      const toolMessageConversion = model.providerOptions?.toolMessageConversion;
      const trait =
        toolMessageConversion === undefined
          ? custom?.trait
          : { ...custom?.trait, toolMessageConversion };
      return custom !== undefined
        ? {
            base: custom.base ?? openAIResponsesBase,
            trait,
            connection: custom.connection,
            classifyError: custom.classifyError,
            providerId: 'openai-responses',
            media: routeMedia,
          }
        : {
            base: openAIResponsesBase,
            trait,
            connection: openAIConnection,
            providerId: 'openai-responses',
          };
    }
    case 'anthropic': {
      const base =
        custom?.base ??
        (model.providerOptions?.betaApi === true ? anthropicBetaBase : anthropicBase);
      return custom !== undefined
        ? {
            base,
            trait: custom.trait,
            connection: custom.connection,
            classifyError: custom.classifyError,
            providerId: 'anthropic',
            media: routeMedia,
          }
        : { base, connection: anthropicConnection, providerId: 'anthropic' };
    }
    case 'google-genai':
      return model.providerOptions?.vertexai === true
        ? {
            base: vertexGenAIBase,
            connection: vertexConnection,
            providerId: 'google_genai',
          }
        : {
            base: googleGenAIBase,
            connection: geminiConnection,
            providerId: 'google_genai',
          };
    case 'antigravity':
      return { base: antigravityBase, providerId: 'antigravity' };
  }
}

export class ProtocolAdapterRegistry implements IProtocolAdapterRegistry {
  declare readonly _serviceBrand: undefined;

  constructor(
    @ILogService private readonly log?: ILogger,
    private readonly mediaFetch?: KimiFilesFetch,
  ) {}

  supportedProtocols(): readonly Protocol[] {
    return listProtocolBases().map((base) => base.id);
  }

  resolveAdapterIdentity(protocol: Protocol, providerType?: string) {
    const definition =
      providerType === undefined ? undefined : getProviderDefinition(providerType, protocol);
    const baseId: ProtocolBaseId = definition?.baseProtocol ?? protocol;
    return { baseId, trait: definition?.trait };
  }

  resolveProviderBaseId(protocol: Protocol, providerType?: string): ProtocolBaseId {
    const definition =
      providerType === undefined ? undefined : getProviderDefinition(providerType, protocol);
    return definition?.baseProtocol ?? protocol;
  }

  resolveCapability(
    protocol: Protocol,
    modelName: string,
    providerType?: string,
    providerId?: string,
  ): ModelCapability {
    const definition = resolveProviderDefinition(providerType, providerId, protocol);
    const hooked = definition?.capability?.(modelName);
    if (hooked !== undefined) {
      return toV2Capability(hooked);
    }
    const baseId: ProtocolBaseId = definition?.baseProtocol ?? protocol;
    const baseCapability = getProtocolBase(baseId)?.base.capability?.(modelName);
    if (baseCapability !== undefined) {
      return toV2Capability(baseCapability);
    }
    return UNKNOWN_CAPABILITY;
  }

  resolve(model: Model): ResolvedLlmModel {
    const route = routeFor(model, this.mediaFetch);
    const requester = route.base.createRequester({
      connection: route.connection,
      trait: route.trait,
      classifyError: route.classifyError,
      log: this.log,
    });
    const llmModel: LlmModel & ModelThinkingMetadata = {
      provider: route.providerId,
      model: model.name,
      capability: toLlmCapability(model.capabilities),
      maxContextSize: model.maxContextSize > 0 ? model.maxContextSize : undefined,
      maxInputSize: model.maxInputSize,
      baseUrl: model.baseUrl,
      defaultHeaders: Object.keys(model.headers).length > 0 ? { ...model.headers } : undefined,
      supportEfforts: model.supportEfforts,
      defaultEffort: model.defaultEffort,
      offEffort: model.providerOptions?.offEffort,
      alwaysThinking: model.alwaysThinking,
      adaptiveThinking: model.providerOptions?.adaptiveThinking,
    };
    return { requester, protocol: model.protocol, model: llmModel, media: route.media };
  }
}

function toV2Capability(
  capability: import('#human/llm/capability').ModelCapability,
): ModelCapability {
  return {
    image_in: capability.image_in,
    video_in: capability.video_in,
    audio_in: capability.audio_in,
    thinking: capability.thinking,
    tool_use: capability.tool_use,
    pdf_in: capability.pdf_in,
    max_context_tokens: 0,
    dynamically_loaded_tools: capability.dynamically_loaded_tools,
  };
}

registerScopedService(
  LifecycleScope.App,
  IProtocolAdapterRegistry,
  ProtocolAdapterRegistry,
  ScopeActivation.OnScopeCreated,
  'provider',
);
