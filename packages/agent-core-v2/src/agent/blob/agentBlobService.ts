import type { ContentPart } from '@moonshot-ai/core/llm/message';

import { createDecorator } from "#/_base/di/instantiation";

export const BLOBREF_PROTOCOL = 'blobref:';
export const MISSING_MEDIA_PLACEHOLDER = '[media missing]';

export interface PendingBlob {
  readonly hash: string;
  readonly data: Uint8Array;
}

export interface DehydratedParts {
  readonly parts: readonly ContentPart[];
  readonly blobs: readonly PendingBlob[];
}

export interface IAgentBlobService {
  readonly _serviceBrand: undefined;

  dehydrateParts(parts: readonly ContentPart[]): DehydratedParts;
  writeBlobs(blobs: readonly PendingBlob[]): Promise<void>;
  loadParts(parts: readonly ContentPart[], signal?: AbortSignal): Promise<readonly ContentPart[]>;
  isBlobRef(url: string): boolean;
}

export const IAgentBlobService = createDecorator<IAgentBlobService>(
  'agentBlobService',
);
