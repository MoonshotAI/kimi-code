export type SupportedImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ImageMeta {
  mime: SupportedImageMime;
  width: number;
  height: number;
}

export function parseImageMeta(bytes: Uint8Array): ImageMeta | null {
  if (isPng(bytes)) return parsePng(bytes);
  if (isJpeg(bytes)) return parseJpeg(bytes);
  if (isGif(bytes)) return parseGif(bytes);
  if (isWebp(bytes)) return parseWebp(bytes);
  return null;
}

function isPng(b: Uint8Array): boolean {
  return (
    b.length >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  );
}

function parsePng(b: Uint8Array): ImageMeta | null {
  if (b.length < 24) return null;
  const width = readUInt32BE(b, 16);
  const height = readUInt32BE(b, 20);
  if (width <= 0 || height <= 0) return null;
  return { mime: 'image/png', width, height };
}

function isJpeg(b: Uint8Array): boolean {
  return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function parseJpeg(b: Uint8Array): ImageMeta | null {
  let i = 2;
  let dims: { width: number; height: number } | null = null;
  let orientation: number | null = null;
  while (i < b.length) {
    if (b[i] !== 0xff) {
      i += 1;
      continue;
    }
    while (i < b.length && b[i] === 0xff) i += 1;
    if (i >= b.length) break;
    const marker = b[i]!;
    i += 1;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (i + 1 >= b.length) break;
    const segLen = readUInt16BE(b, i);
    if (segLen < 2) break;
    if (marker === 0xe1 && orientation === null) {
      orientation = parseExifOrientation(b, i + 2, Math.min(b.length, i + segLen));
    } else if (dims === null && isSofMarker(marker)) {
      if (i + 7 >= b.length) return null;
      const height = readUInt16BE(b, i + 3);
      const width = readUInt16BE(b, i + 5);
      if (width <= 0 || height <= 0) return null;
      dims = { width, height };
    }
    if (dims !== null && orientation !== null) break;
    i += segLen;
  }
  if (dims === null) return null;
  return orientation !== null && orientation >= 5 && orientation <= 8
    ? { mime: 'image/jpeg', width: dims.height, height: dims.width }
    : { mime: 'image/jpeg', width: dims.width, height: dims.height };
}

function parseExifOrientation(b: Uint8Array, start: number, end: number): number | null {
  if (
    start + 14 > end ||
    b[start] !== 0x45 ||
    b[start + 1] !== 0x78 ||
    b[start + 2] !== 0x69 ||
    b[start + 3] !== 0x66 ||
    b[start + 4] !== 0x00 ||
    b[start + 5] !== 0x00
  ) {
    return null;
  }
  const tiff = start + 6;
  const littleEndian = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
  const bigEndian = b[tiff] === 0x4d && b[tiff + 1] === 0x4d;
  if (!littleEndian && !bigEndian) return null;
  const read16 = littleEndian ? readUInt16LE : readUInt16BE;
  const read32 = littleEndian ? readUInt32LE : readUInt32BE;
  if (read16(b, tiff + 2) !== 42) return null;
  const ifdOffset = read32(b, tiff + 4);
  const ifd = tiff + ifdOffset;
  if (ifd < tiff || ifd + 2 > end) return null;
  const entries = read16(b, ifd);
  for (let idx = 0; idx < entries; idx += 1) {
    const entry = ifd + 2 + idx * 12;
    if (entry + 12 > end) return null;
    if (read16(b, entry) === 0x0112) {
      const value = read16(b, entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

function isSofMarker(marker: number): boolean {
  if (marker < 0xc0 || marker > 0xcf) return false;
  return marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function isGif(b: Uint8Array): boolean {
  return (
    b.length >= 6 &&
    b[0] === 0x47 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x38 &&
    (b[4] === 0x37 || b[4] === 0x39) &&
    b[5] === 0x61
  );
}

function parseGif(b: Uint8Array): ImageMeta | null {
  if (b.length < 10) return null;
  const width = readUInt16LE(b, 6);
  const height = readUInt16LE(b, 8);
  if (width <= 0 || height <= 0) return null;
  return { mime: 'image/gif', width, height };
}

function isWebp(b: Uint8Array): boolean {
  return (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  );
}

function parseWebp(b: Uint8Array): ImageMeta | null {
  if (b.length < 30) return null;
  const chunk = String.fromCodePoint(b[12]!, b[13]!, b[14]!, b[15]!);
  if (chunk === 'VP8 ') {
    const widthRaw = readUInt16LE(b, 26);
    const heightRaw = readUInt16LE(b, 28);
    const width = widthRaw & 0x3fff;
    const height = heightRaw & 0x3fff;
    if (width <= 0 || height <= 0) return null;
    return { mime: 'image/webp', width, height };
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const b1 = b[21]!;
    const b2 = b[22]!;
    const b3 = b[23]!;
    const b4 = b[24]!;
    const width = 1 + (((b2 & 0x3f) << 8) | b1);
    const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
    if (width <= 0 || height <= 0) return null;
    return { mime: 'image/webp', width, height };
  }
  if (chunk === 'VP8X') {
    const width = 1 + readUInt24LE(b, 24);
    const height = 1 + readUInt24LE(b, 27);
    if (width <= 0 || height <= 0) return null;
    return { mime: 'image/webp', width, height };
  }
  return null;
}

function readUInt16BE(b: Uint8Array, off: number): number {
  return (b[off]! << 8) | b[off + 1]!;
}
function readUInt16LE(b: Uint8Array, off: number): number {
  return b[off]! | (b[off + 1]! << 8);
}
function readUInt24LE(b: Uint8Array, off: number): number {
  return b[off]! | (b[off + 1]! << 8) | (b[off + 2]! << 16);
}
function readUInt32LE(b: Uint8Array, off: number): number {
  return Math.trunc(
    b[off]! + (b[off + 1]! << 8) + (b[off + 2]! << 16) + b[off + 3]! * 0x100_0000,
  );
}
function readUInt32BE(b: Uint8Array, off: number): number {
  return Math.trunc(
    b[off]! * 0x100_0000 + (b[off + 1]! << 16) + (b[off + 2]! << 8) + b[off + 3]!,
  );
}
