import { VideoUploadUnsupportedError } from '#/features/providerCatalog/catalog/errors';
import type { MediaMetadata } from '@moonshot-ai/core/llm/media-metadata';
import { errorStatusCode } from '@moonshot-ai/core/llm/protocol/errors';
import type { VideoURLPart } from '@moonshot-ai/core/llm/message';
import type { Protocol } from '#/features/providerCatalog/catalog/protocol/protocol';
import { ProtocolErrors } from '#/features/providerCatalog/catalog/protocol/errors';

export function isMediaUploadAuthError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ((error as { code?: unknown }).code === ProtocolErrors.codes.PROVIDER_AUTH_ERROR) return true;
  const status = errorStatusCode(error);
  return status === 401 || status === 403;
}

/**
 * The service turned the file itself down: 400 for an empty one, 413 for one that is too large. Sending it again cannot
 * help. A 400 for too many files on the account is not about this file, and goes away when the user deletes some.
 */
export function isMediaUploadRejectedError(error: unknown): boolean {
  const status = errorStatusCode(error);
  if (status === 400) return !/too many uploaded files/i.test(String(error));
  return status === 413;
}

export function isVideoUploadUnsupportedError(error: unknown): error is VideoUploadUnsupportedError {
  return error instanceof VideoUploadUnsupportedError;
}

export function inlineVideoSupportedForProtocol(protocol: Protocol): boolean {
  return protocol !== 'openai' && protocol !== 'openai_responses';
}

export function inlineVideoPart(
  data: Uint8Array,
  mimeType: string,
  media?: MediaMetadata,
): VideoURLPart {
  const base64 = Buffer.from(data).toString('base64');
  return {
    type: 'video_url',
    videoUrl: { url: `data:${mimeType};base64,${base64}` },
    ...(media === undefined ? {} : { media }),
  };
}
