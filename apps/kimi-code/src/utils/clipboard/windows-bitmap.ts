import { PNG } from 'pngjs';

import { DEFAULT_MAX_BUFFER_BYTES } from './clipboard-common';

const FILE_HEADER = 14;
const V5_HEADER = 124;
const BI_BITFIELDS = 3;
const RGB_MASKS = Buffer.from('0000ff0000ff0000ff000000', 'hex');

export async function decodeRepeatedMaskBitmap(raw: Uint8Array | null | undefined): Promise<Buffer | undefined> {
  const offset = FILE_HEADER + V5_HEADER;
  const start = offset + RGB_MASKS.length;
  if (!raw || raw.length < start || raw.length > DEFAULT_MAX_BUFFER_BYTES) return undefined;
  const bmp = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  if (bmp.toString('ascii', 0, 2) !== 'BM' || bmp.readUInt32LE(2) !== bmp.length || bmp.readUInt32LE(10) !== offset) return undefined;

  const dib = bmp.subarray(FILE_HEADER, offset);
  if (dib.readUInt32LE(0) !== V5_HEADER || dib.readUInt16LE(12) !== 1 || dib.readUInt16LE(14) !== 32) return undefined;
  if (dib.readUInt32LE(16) !== BI_BITFIELDS || dib.readUInt32LE(32) !== 0 || dib.readUInt32LE(112) !== 0) return undefined;
  if (!dib.subarray(40, 52).equals(RGB_MASKS) || !bmp.subarray(offset, start).equals(RGB_MASKS)) return undefined;
  const alpha = dib.readUInt32LE(52);
  if (alpha !== 0 && alpha !== 0xff000000) return undefined;

  const width = dib.readInt32LE(4);
  const signedHeight = dib.readInt32LE(8);
  const height = Math.abs(signedHeight);
  const size = width * height * 4;
  if (width <= 0 || height === 0 || size !== dib.readUInt32LE(20) || size !== bmp.length - start) return undefined;

  const image = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const row = signedHeight < 0 ? y : height - 1 - y;
    let source = start + row * width * 4;
    let destination = y * width * 4;
    for (let x = 0; x < width; x++, source += 4, destination += 4) {
      image.data[destination] = bmp[source + 2]!;
      image.data[destination + 1] = bmp[source + 1]!;
      image.data[destination + 2] = bmp[source]!;
      image.data[destination + 3] = alpha ? bmp[source + 3]! : 255;
    }
  }
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    image.on('data', (chunk: Buffer) => chunks.push(chunk));
    image.once('error', reject);
    image.once('end', () => resolve(Buffer.concat(chunks)));
    image.pack();
  });
}
