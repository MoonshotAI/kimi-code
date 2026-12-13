import { MAX_IMAGE_EDGE_PX, READ_IMAGE_BYTE_BUDGET } from '#/agent/media/image-compress';
import type { IImageLimitsService } from '#/agent/media/imageLimits';

export function stubImageLimits(
  limits: { readonly maxEdgePx?: number; readonly readByteBudget?: number } = {},
): IImageLimitsService {
  return {
    _serviceBrand: undefined,
    maxEdgePx: () => limits.maxEdgePx ?? MAX_IMAGE_EDGE_PX,
    readByteBudget: () => limits.readByteBudget ?? READ_IMAGE_BYTE_BUDGET,
  };
}
