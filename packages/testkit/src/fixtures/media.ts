import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

export const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

export function solidPng(width: number, height: number, rgba: readonly [number, number, number, number] = [255, 0, 0, 255]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4).fill(Buffer.from(rgba))]);
  return pngFile(width, height, 6, deflateSync(Buffer.concat(Array.from({ length: height }, () => row))));
}

/** A picture whose first rows do not compress, like a page with a photo at the top: 90 of them make a 1440x900 one about 400 KB. */
export function photoPng(width: number, height: number, photoRows: number, seed: number): Buffer {
  const row = width * 3 + 1;
  const pixels = Buffer.alloc(row * height, 200 + (seed % 50));
  let noise = createHash('sha256').update(String(seed)).digest();
  for (let y = 0; y < height; y += 1) pixels[y * row] = 0;
  for (let y = 0; y < photoRows; y += 1) {
    for (let x = 1; x < row; x += noise.length) {
      noise = createHash('sha256').update(noise).digest();
      noise.copy(pixels, y * row + x, 0, Math.min(noise.length, row - x));
    }
  }
  return pngFile(width, height, 2, deflateSync(pixels, { level: 1 }));
}

function pngFile(width: number, height: number, colourType: 2 | 6, data: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(colourType, 9);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', data),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function mp4Header(): Buffer {
  const brands = ['isom', 'iso2', 'mp41'];
  const box = Buffer.alloc(16 + brands.length * 4);
  box.writeUInt32BE(box.length, 0);
  box.write('ftyp', 4, 'ascii');
  box.write('isom', 8, 'ascii');
  box.writeUInt32BE(0x200, 12);
  brands.forEach((brand, index) => box.write(brand, 16 + index * 4, 'ascii'));
  return box;
}

export function mp4Video(seconds: number): Buffer {
  const timing = Buffer.alloc(20);
  timing.writeUInt32BE(1000, 12);
  timing.writeUInt32BE(seconds * 1000, 16);
  const track = Buffer.alloc(84);
  track.writeUInt32BE(320 * 0x10000, 76);
  track.writeUInt32BE(240 * 0x10000, 80);
  const movie = mp4Box('moov', mp4Box('mvhd', Buffer.concat([timing, Buffer.alloc(80)])), mp4Box('trak', mp4Box('tkhd', track), mp4Box('mdia', mp4Box('mdhd', Buffer.concat([timing, Buffer.alloc(4)])))));
  return Buffer.concat([mp4Header(), movie]);
}

/** A screen recording of a Mac or a video of an iPhone: the boxes of an `.mp4`, but the header names the QuickTime format. */
export function quickTimeVideo(seconds: number): Buffer {
  const video = mp4Video(seconds);
  video.write('qt  ', 8, 'ascii');
  return video;
}

function mp4Box(type: string, ...content: readonly Buffer[]): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(head.length + content.reduce((total, part) => total + part.length, 0), 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, ...content]);
}

export function dataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString('base64')}`;
}

export const BROKEN_DATA_URLS = {
  badBase64: 'data:image/png;base64,@@not-base64@@',
  missingComma: 'data:image/png;base64',
  textAsImage: `data:image/png;base64,${Buffer.from('not an image').toString('base64')}`,
  unknownMediaType: `data:application/x-testkit;base64,${ONE_PIXEL_PNG_BASE64}`,
} as const;

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, checksum]);
}
