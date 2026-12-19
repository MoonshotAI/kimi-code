export interface MediaMetadata {
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
  readonly fps?: number;
  readonly byteLength?: number;
}

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
  readonly transposed?: boolean;
}

const MAX_BOX_VISITS = 4096;
const HEAD_SNIFF_BYTES = 128 * 1024;
const TAIL_SNIFF_BYTES = 256 * 1024;
const VIDEO_SAMPLE_FORMATS = new Set([
  'avc1',
  'avc3',
  'hvc1',
  'hev1',
  'encv',
  'mp4v',
  'vp08',
  'vp09',
  'av01',
  'dvh1',
  'dvhe',
]);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}
BASE64_LOOKUP['-'.charCodeAt(0)] = 62;
BASE64_LOOKUP['_'.charCodeAt(0)] = 63;

export function decodeBase64Bytes(input: string): Uint8Array {
  let clean = input;
  if (/[\r\n\s]/.test(clean)) clean = clean.replace(/[\r\n\s]+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const byteLength = Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
  const out = new Uint8Array(byteLength);
  let acc = 0;
  let bits = 0;
  let offset = 0;
  for (let i = 0; i < clean.length && offset < byteLength; i++) {
    const code = clean.charCodeAt(i);
    if (code === 61) break;
    const value = code < 128 ? BASE64_LOOKUP[code]! : -1;
    if (value < 0) continue;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[offset++] = (acc >>> bits) & 0xff;
    }
  }
  return out;
}

export function sniffImageDimensions(data: Uint8Array): ImageDimensions | null {
  const view = viewOf(data);
  if (matchesAscii(data, 0, '\x89PNG\r\n\x1a\n') && data.length >= 24) {
    return validDimensions(view.getUint32(16), view.getUint32(20));
  }
  if ((matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) && data.length >= 10) {
    return validDimensions(view.getUint16(6, true), view.getUint16(8, true));
  }
  if (matchesAscii(data, 0, 'BM') && data.length >= 26) {
    return validDimensions(view.getInt32(18, true), Math.abs(view.getInt32(22, true)));
  }
  if (matchesAscii(data, 0, 'RIFF') && data.length >= 30) {
    const chunk = asciiOf(data, 12, 4);
    if (chunk === 'VP8 ') {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    if (chunk === 'VP8L' && data.length >= 25) {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') {
      const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
      const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
      return { width, height };
    }
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    return sniffJpegDimensions(data, view);
  }
  return null;
}

export function sniffMp4Metadata(data: Uint8Array): MediaMetadata | null {
  const moov = findTopLevelBox(data, 'moov') ?? findEmbeddedBox(data, 'moov');
  if (moov === null) return null;
  const tracks: MediaMetadata[] = [];
  let visits = 0;
  walkBoxes(data, moov.start, moov.end, (type, start, end) => {
    if (visits >= MAX_BOX_VISITS || type !== 'trak') return;
    visits++;
    const track = parseVideoTrack(data, start, end);
    if (track !== null) tracks.push(track);
  });
  let best: MediaMetadata | undefined;
  for (const track of tracks) {
    if (best === undefined || (track.durationSeconds ?? 0) > (best.durationSeconds ?? 0)) best = track;
  }
  return best ?? null;
}

export function sniffMediaMetadataFromBytes(
  bytes: Uint8Array,
  kind: 'image' | 'video' | 'audio',
): MediaMetadata | undefined {
  if (kind === 'image') {
    const dims = sniffImageDimensions(bytes);
    return dims === null
      ? undefined
      : { width: dims.width, height: dims.height, byteLength: bytes.byteLength };
  }
  if (kind === 'video') {
    const meta = sniffMp4Metadata(bytes);
    return meta === null ? undefined : { ...meta, byteLength: bytes.byteLength };
  }
  return undefined;
}

export function sniffMediaMetadataFromDataUrl(
  url: string,
  kind: 'image' | 'video' | 'audio',
): MediaMetadata | undefined {
  if (!url.startsWith('data:')) return undefined;
  const comma = url.indexOf(',');
  if (comma < 0) return undefined;
  const header = url.slice(5, comma);
  if (!header.includes(';base64')) return { byteLength: url.length - comma - 1 };
  const payload = url.slice(comma + 1);
  const byteLength = base64ByteLength(payload);
  if (kind === 'image') {
    const head = decodeBase64Bytes(payload.slice(0, Math.ceil((HEAD_SNIFF_BYTES * 4) / 3) + 4));
    const dims = sniffImageDimensions(head);
    return dims === null ? { byteLength } : { width: dims.width, height: dims.height, byteLength };
  }
  if (kind === 'video') {
    const headChars = Math.ceil((HEAD_SNIFF_BYTES * 4) / 3) + 4;
    const head = decodeBase64Bytes(payload.slice(0, headChars));
    const fromHead = sniffMp4Metadata(head);
    if (fromHead !== null) return { ...fromHead, byteLength };
    if (payload.length > headChars) {
      const tailChars = Math.ceil((TAIL_SNIFF_BYTES * 4) / 3) + 4;
      const alignedStart = Math.floor((payload.length - tailChars) / 4) * 4;
      const tail = decodeBase64Bytes(payload.slice(Math.max(0, alignedStart)));
      const fromTail = sniffMp4Metadata(tail);
      if (fromTail !== null) return { ...fromTail, byteLength };
    }
  }
  return { byteLength };
}

function base64ByteLength(payload: string): number {
  let end = payload.length;
  while (end > 0 && /\s/.test(payload[end - 1]!)) end--;
  const padding = payload[end - 1] === '=' ? (payload[end - 2] === '=' ? 2 : 1) : 0;
  return Math.max(0, Math.floor((end * 3) / 4) - padding);
}

function sniffJpegDimensions(data: Uint8Array, view: DataView): ImageDimensions | null {
  let orientation: number | null = null;
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = data[offset + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = view.getUint16(offset + 5);
      const width = view.getUint16(offset + 7);
      return orientation !== null && orientation >= 5
        ? { width: height, height: width, transposed: true }
        : { width, height };
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = view.getUint16(offset + 2);
    if (segmentLength < 2) break;
    if (marker === 0xe1 && orientation === null) {
      orientation = readExifOrientation(data, offset + 4, offset + 2 + segmentLength);
    }
    offset += 2 + segmentLength;
  }
  return null;
}

function readExifOrientation(data: Uint8Array, start: number, end: number): number | null {
  const boundedEnd = Math.min(end, data.length);
  if (start + 6 > boundedEnd || !matchesAscii(data, start, 'Exif\0\0')) return null;
  const tiff = start + 6;
  if (tiff + 8 > boundedEnd) return null;
  const order = asciiOf(data, tiff, 2);
  const le = order === 'II';
  if (!le && order !== 'MM') return null;
  const view = viewOf(data);
  if (view.getUint16(tiff + 2, le) !== 42) return null;
  const ifd = tiff + view.getUint32(tiff + 4, le);
  if (ifd + 2 > boundedEnd) return null;
  const count = view.getUint16(ifd, le);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > boundedEnd) return null;
    if (view.getUint16(entry, le) === 0x0112) {
      const value = view.getUint16(entry + 8, le);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

interface BoxRange {
  readonly start: number;
  readonly end: number;
}

function walkBoxes(
  data: Uint8Array,
  start: number,
  end: number,
  visit: (type: string, payloadStart: number, payloadEnd: number) => void,
): void {
  const view = viewOf(data);
  let offset = start;
  let guard = 0;
  while (offset + 8 <= end && guard < MAX_BOX_VISITS) {
    guard++;
    const smallSize = view.getUint32(offset);
    const type = asciiOf(data, offset + 4, 4);
    let headerSize = 8;
    let boxSize = smallSize;
    if (smallSize === 1) {
      if (offset + 16 > end) return;
      boxSize = Number(view.getBigUint64(offset + 8));
      headerSize = 16;
    } else if (smallSize === 0) {
      boxSize = end - offset;
    }
    if (!Number.isSafeInteger(boxSize) || boxSize < headerSize || offset + boxSize > end) return;
    visit(type, offset + headerSize, offset + boxSize);
    offset += boxSize;
  }
}

function findTopLevelBox(data: Uint8Array, target: string): BoxRange | null {
  let found: BoxRange | null = null;
  walkBoxes(data, 0, data.length, (type, start, end) => {
    if (found === null && type === target) found = { start, end };
  });
  return found;
}

function findEmbeddedBox(data: Uint8Array, target: string): BoxRange | null {
  const view = viewOf(data);
  for (let i = 4; i + 4 <= data.length; i++) {
    if (asciiOf(data, i, 4) !== target) continue;
    const size = view.getUint32(i - 4);
    if (size >= 8 && i - 4 + size <= data.length) return { start: i + 4, end: i - 4 + size };
  }
  return null;
}

function parseVideoTrack(data: Uint8Array, start: number, end: number): MediaMetadata | null {
  let tkhdWidth = 0;
  let tkhdHeight = 0;
  let timescale = 0;
  let duration = 0;
  let stsdWidth = 0;
  let stsdHeight = 0;
  let frameCount = 0;
  let visits = 0;
  walkBoxes(data, start, end, (type, childStart, childEnd) => {
    if (type === 'tkhd') {
      const dims = readTkhdDimensions(data, childStart, childEnd);
      tkhdWidth = dims.width;
      tkhdHeight = dims.height;
      return;
    }
    if (type !== 'mdia') return;
    walkBoxes(data, childStart, childEnd, (mdiaType, mdiaStart, mdiaEnd) => {
      if (mdiaType === 'mdhd') {
        const timing = readMdhdTiming(data, mdiaStart, mdiaEnd);
        timescale = timing.timescale;
        duration = timing.duration;
        return;
      }
      if (mdiaType !== 'minf') return;
      walkBoxes(data, mdiaStart, mdiaEnd, (minfoType, minfoStart, minfoEnd) => {
        if (minfoType !== 'stbl') return;
        walkBoxes(data, minfoStart, minfoEnd, (stblType, stblStart, stblEnd) => {
          if (visits++ > MAX_BOX_VISITS) return;
          if (stblType === 'stsd') {
            const dims = readStsdDimensions(data, stblStart, stblEnd);
            stsdWidth = dims.width;
            stsdHeight = dims.height;
          } else if (stblType === 'stts') {
            frameCount = readSttsFrameCount(data, stblStart, stblEnd);
          }
        });
      });
    });
  });
  const width = stsdWidth > 0 ? stsdWidth : tkhdWidth;
  const height = stsdHeight > 0 ? stsdHeight : tkhdHeight;
  if (width <= 0 || height <= 0) return null;
  if (timescale <= 0 || duration <= 0) return { width, height };
  const durationSeconds = duration / timescale;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return { width, height };
  const fps = frameCount > 0 ? frameCount / durationSeconds : undefined;
  return { width, height, durationSeconds, ...(fps === undefined ? {} : { fps }) };
}

function readTkhdDimensions(data: Uint8Array, start: number, end: number): { width: number; height: number } {
  if (start + 4 > end) return { width: 0, height: 0 };
  const view = viewOf(data);
  const version = data[start]!;
  const offset = version === 1 ? start + 88 : start + 76;
  if (offset + 8 > end) return { width: 0, height: 0 };
  return { width: view.getUint32(offset) >>> 16, height: view.getUint32(offset + 4) >>> 16 };
}

function readMdhdTiming(data: Uint8Array, start: number, end: number): { timescale: number; duration: number } {
  if (start + 4 > end) return { timescale: 0, duration: 0 };
  const view = viewOf(data);
  const version = data[start]!;
  if (version === 1) {
    if (start + 32 > end) return { timescale: 0, duration: 0 };
    return { timescale: view.getUint32(start + 20), duration: Number(view.getBigUint64(start + 24)) };
  }
  if (start + 20 > end) return { timescale: 0, duration: 0 };
  return { timescale: view.getUint32(start + 12), duration: view.getUint32(start + 16) };
}

function readStsdDimensions(data: Uint8Array, start: number, end: number): { width: number; height: number } {
  if (start + 16 > end) return { width: 0, height: 0 };
  const view = viewOf(data);
  const count = view.getUint32(start + 4);
  let offset = start + 8;
  for (let i = 0; i < count && offset + 36 <= end; i++) {
    const size = view.getUint32(offset);
    if (size < 36 || offset + size > end) break;
    const format = asciiOf(data, offset + 4, 4);
    if (VIDEO_SAMPLE_FORMATS.has(format)) {
      return { width: view.getUint16(offset + 32), height: view.getUint16(offset + 34) };
    }
    offset += size;
  }
  return { width: 0, height: 0 };
}

function readSttsFrameCount(data: Uint8Array, start: number, end: number): number {
  if (start + 8 > end) return 0;
  const view = viewOf(data);
  const count = view.getUint32(start + 4);
  const available = Math.min(count, Math.floor((end - start - 8) / 8));
  let total = 0;
  for (let i = 0; i < available; i++) {
    total += view.getUint32(start + 8 + i * 8);
  }
  return total;
}

function validDimensions(width: number, height: number, transposed?: boolean): ImageDimensions | null {
  if (width <= 0 || height <= 0) return null;
  return transposed === undefined ? { width, height } : { width, height, transposed };
}

function viewOf(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function matchesAscii(data: Uint8Array, offset: number, expected: string): boolean {
  if (offset + expected.length > data.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (data[offset + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

function asciiOf(data: Uint8Array, offset: number, length: number): string {
  if (offset + length > data.length) return '';
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(data[offset + i]!);
  return out;
}
