import { asArray, asRecord } from '#/model/protocols/json';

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

const DATA_URL = /^data:[^,]*,/i;
const BINARY = /[\u0000-\u0008\u000B\u000E-\u001A\u001C-\u001F]/;
const MVHD_BYTES = 32;

export function imageTypeOf(base64: string): string | undefined {
  const bytes = Buffer.from(base64.slice(0, 64), 'base64');
  return IMAGE_MAGIC.find(([, matches]) => matches(bytes))?.[0];
}

/** Why Kimi refuses the data of an image. It goes by the bytes and ignores the type that the URL names. */
export function kimiImageRefusal(url: string): string | undefined {
  const head = DATA_URL.exec(url);
  if (head === null) return undefined;
  const base64 = url.slice(head[0].length);
  const wrong = illegalBase64At(base64);
  if (wrong !== undefined) return `error, status code: 400, message: invalid base64 data: illegal base64 data at input byte ${wrong}`;
  if (imageTypeOf(base64) !== undefined) return undefined;
  const start = Buffer.from(base64.slice(0, 64), 'base64').toString('latin1');
  if (start.startsWith('BM') || /^....ftyp(?:hei|hev|mif1|msf1)/s.test(start)) return undefined;
  return `unsupported image format: ${BINARY.test(start) ? 'application/octet-stream' : 'text/plain; charset=utf-8'}`;
}

/** Line breaks are fine, missing padding is not. */
function illegalBase64At(base64: string): number | undefined {
  const at = base64.replace(/=+[\r\n]*$/, '').search(/[^A-Za-z0-9+/\r\n]/);
  if (at !== -1) return at;
  const odd = base64.replaceAll(/[\r\n]/g, '').length % 4;
  return odd === 0 ? undefined : base64.length - odd;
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

export interface MediaPart {
  readonly where: string;
  readonly url: string | undefined;
  readonly part: Record<string, unknown>;
}

/** The images or videos in the messages of a chat completions request. */
export function mediaPartsOf(messages: readonly Record<string, unknown>[], type: 'image_url' | 'video_url'): MediaPart[] {
  return messages.flatMap((message, index) =>
    asArray(message['content']).map(asRecord).flatMap((part, partIndex) => {
      if (part['type'] !== type) return [];
      const media = part[type];
      const url = typeof media === 'string' ? media : asRecord(media)['url'];
      return [{ where: `messages[${index}] (${String(message['role'])}) content[${partIndex}]`, url: typeof url === 'string' ? url : undefined, part }];
    }),
  );
}
