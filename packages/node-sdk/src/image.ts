import type { ITelemetryService } from '@moonshot-ai/agent-core-v2/app/telemetry/telemetry';
import {
  compressBase64ForModel as v2CompressBase64ForModel,
  compressImageForModel as v2CompressImageForModel,
} from '@moonshot-ai/agent-core-v2/features/media/image-compress';
import type {
  CompressBase64Result,
  CompressImageResult,
  ImageCompressionCaptionInput,
} from '@moonshot-ai/agent-core-v2/features/media/image-compress';
import type { IImageLimitsService } from '@moonshot-ai/agent-core-v2/features/media/imageLimits';

import type { TelemetryClient, TelemetryProperties } from '#/telemetry';

export type { CompressBase64Result, CompressImageResult, ImageCompressionCaptionInput };

export interface ImageCompressionTelemetry {
  readonly client: TelemetryClient;
  readonly source: string;
}

export interface CompressImageOptions {
  readonly maxEdge?: number;
  readonly byteBudget?: number;
  readonly maxDecodeBytes?: number;
  readonly telemetry?: ImageCompressionTelemetry;
}

export type ImageLimitsReader = Pick<IImageLimitsService, 'maxEdgePx' | 'readByteBudget'>;

export function compressImageForModel(
  bytes: Uint8Array,
  mimeType: string,
  options: CompressImageOptions = {},
): Promise<CompressImageResult> {
  const { telemetry, ...rest } = options;
  return v2CompressImageForModel(bytes, mimeType, {
    ...rest,
    telemetry: toV2TelemetryService(telemetry),
    telemetrySource: telemetry?.source,
  });
}

export function compressBase64ForModel(
  base64: string,
  mimeType: string,
  options: CompressImageOptions = {},
): Promise<CompressBase64Result> {
  const { telemetry, ...rest } = options;
  return v2CompressBase64ForModel(base64, mimeType, {
    ...rest,
    telemetry: toV2TelemetryService(telemetry),
    telemetrySource: telemetry?.source,
  });
}

function toV2TelemetryService(
  telemetry: ImageCompressionTelemetry | undefined,
): ITelemetryService | undefined {
  if (telemetry === undefined) return undefined;
  const client = telemetry.client;
  return {
    track2: (event: string, properties?: TelemetryProperties) => {
      client.track(event, properties);
    },
  } as unknown as ITelemetryService;
}
