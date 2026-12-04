import { createDecorator } from '#/_base/di/instantiation';
import type { Message } from '@moonshot-ai/core/llm/message';
import type { LlmRequest } from '@moonshot-ai/core/llm/request';
import type { RequestModel } from '#/provider-catalog/requester';

export interface IAgentMediaResolverService {
  readonly _serviceBrand: undefined;

  resolve(
    messages: readonly Message[],
    request: LlmRequest,
    signal?: AbortSignal,
  ): Promise<readonly Message[]>;
  recoverFailedUploads(
    messages: readonly Message[],
    request: LlmRequest,
    signal?: AbortSignal,
    fallbackOnGeneric400?: boolean,
  ): Promise<boolean>;
  persistRejectedMedia(messages: readonly Message[], model: RequestModel): Promise<void>;
  commitInlineOnlyUploads(signal?: AbortSignal): Promise<void>;
  discardInlineOnlyUploads(signal?: AbortSignal): void;
  drainMarkerWrites(): Promise<void>;
}

export const IAgentMediaResolverService = createDecorator<IAgentMediaResolverService>(
  'agentVideoResolverService',
);
