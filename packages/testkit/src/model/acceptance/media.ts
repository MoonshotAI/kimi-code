export interface StoredFile {
  readonly videoSeconds?: number;
}

export type StoredFileOf = (id: string) => StoredFile | undefined;

const IMAGE_MAGIC: readonly (readonly [mediaType: string, matches: (bytes: Buffer) => boolean])[] = [
  ['image/png', (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
  ['image/gif', (bytes) => /^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))],
  ['image/webp', (bytes) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'],
];

const DATA_URL = /^data:([^;,]*)(?:;[^,]*)?,/i;
const MVHD_BYTES = 32;

export function mediaTypeOf(url: string): string | undefined {
  return DATA_URL.exec(url)?.[1]?.toLowerCase();
}

export function imageTypeOf(base64: string): string | undefined {
  const bytes = Buffer.from(base64.slice(0, 64), 'base64');
  return IMAGE_MAGIC.find(([, matches]) => matches(bytes))?.[0];
}

export function inlineVideoSeconds(url: string): number | undefined {
  const head = DATA_URL.exec(url);
  return head === null ? undefined : mp4Seconds(Buffer.from(url.slice(head[0].length), 'base64'));
}

export function mp4Seconds(bytes: Uint8Array): number | undefined {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!buffer.includes('ftyp')) return undefined;
  const at = buffer.indexOf('mvhd') + 4;
  if (at < 4 || buffer.length < at + MVHD_BYTES) return undefined;
  const wide = buffer.readUInt8(at) === 1;
  const timescale = buffer.readUInt32BE(at + (wide ? 20 : 12));
  const duration = wide ? Number(buffer.readBigUInt64BE(at + 24)) : buffer.readUInt32BE(at + 16);
  return timescale === 0 ? undefined : duration / timescale;
}
