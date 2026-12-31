import { mp4Header } from '@moonshot-ai/testkit/fixtures';

import { MAX_IMAGE_EDGE_PX, READ_IMAGE_BYTE_BUDGET } from '#/features/media/image-compress';
import type { IImageLimitsService } from '#/features/media/imageLimits';

export function stubImageLimits(
  limits: { readonly maxEdgePx?: number; readonly readByteBudget?: number } = {},
): IImageLimitsService {
  return {
    _serviceBrand: undefined,
    maxEdgePx: () => limits.maxEdgePx ?? MAX_IMAGE_EDGE_PX,
    readByteBudget: () => limits.readByteBudget ?? READ_IMAGE_BYTE_BUDGET,
  };
}

function mp4Box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, 'ascii');
  return Buffer.concat([header, body]);
}

export function mp4WithDuration(seconds: number, tag = 0): Buffer {
  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(320 << 16, 76);
  tkhd.writeUInt32BE(240 << 16, 80);
  const mdhd = Buffer.alloc(24);
  mdhd.writeUInt32BE(1000, 12);
  mdhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  return Buffer.concat([
    mp4Header(),
    mp4Box('moov', mp4Box('trak', mp4Box('tkhd', tkhd), mp4Box('mdia', mp4Box('mdhd', mdhd)))),
    mp4Box('free', Buffer.from([tag])),
  ]);
}
