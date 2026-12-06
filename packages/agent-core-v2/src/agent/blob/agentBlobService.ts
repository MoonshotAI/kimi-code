import { createDecorator } from '#/_base/di/instantiation';
import type { ContentPart } from '#human/llm/message';

export const BLOBREF_PROTOCOL = 'blobref:';
export const MISSING_MEDIA_PLACEHOLDER = '[media missing]';

export interface IAgentBlobService {
  readonly _serviceBrand: undefined;

  offloadParts(parts: readonly ContentPart[]): Promise<readonly ContentPart[]>;
  loadParts(parts: readonly ContentPart[], signal?: AbortSignal): Promise<readonly ContentPart[]>;
  isBlobRef(url: string): boolean;
}

export const IAgentBlobService = createDecorator<IAgentBlobService>('agentBlobService');
