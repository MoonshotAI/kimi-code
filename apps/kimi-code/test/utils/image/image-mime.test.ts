import { describe, it, expect } from 'vitest';

import { parseImageMeta } from '#/utils/image/image-mime';

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes[16] = (width >>> 24) & 0xff;
  bytes[17] = (width >>> 16) & 0xff;
  bytes[18] = (width >>> 8) & 0xff;
  bytes[19] = width & 0xff;
  bytes[20] = (height >>> 24) & 0xff;
  bytes[21] = (height >>> 16) & 0xff;
  bytes[22] = (height >>> 8) & 0xff;
  bytes[23] = height & 0xff;
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const body = new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ]);
  return body;
}

function gif(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(10);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
  bytes[6] = width & 0xff;
  bytes[7] = (width >> 8) & 0xff;
  bytes[8] = height & 0xff;
  bytes[9] = (height >> 8) & 0xff;
  return bytes;
}

function webp(chunk: string, fill: (body: Buffer) => void): Uint8Array {
  const body = Buffer.alloc(10);
  fill(body);
  const head = Buffer.alloc(20);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(4 + 8 + body.length, 4);
  head.write('WEBP', 8, 'latin1');
  head.write(chunk, 12, 'latin1');
  head.writeUInt32LE(body.length, 16);
  return Buffer.concat([head, body]);
}

describe('parseImageMeta', () => {
  it('recognises PNG with correct dimensions', () => {
    const meta = parseImageMeta(png(640, 480));
    expect(meta).toEqual({ mime: 'image/png', width: 640, height: 480 });
  });

  it('recognises JPEG with correct dimensions', () => {
    const meta = parseImageMeta(jpeg(1280, 720));
    expect(meta).toEqual({ mime: 'image/jpeg', width: 1280, height: 720 });
  });

  it('transposes JPEG dimensions when EXIF orientation rotates by 90°/270°', () => {
    const raw = jpeg(120, 80);
    const withExif = (orientation: number): Uint8Array => {
      const exif = new Uint8Array([
        0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
        0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
        0x00, 0x01,
        0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01,
        (orientation >> 8) & 0xff, orientation & 0xff, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00,
      ]);
      const segLen = exif.length + 2;
      const app1 = new Uint8Array(4 + exif.length);
      app1.set([0xff, 0xe1, (segLen >> 8) & 0xff, segLen & 0xff], 0);
      app1.set(exif, 4);
      const out = new Uint8Array(2 + app1.length + raw.length - 2);
      out.set(raw.subarray(0, 2), 0);
      out.set(app1, 2);
      out.set(raw.subarray(2), 2 + app1.length);
      return out;
    };

    expect(parseImageMeta(withExif(6))).toEqual({ mime: 'image/jpeg', width: 80, height: 120 });
    expect(parseImageMeta(withExif(3))).toEqual({ mime: 'image/jpeg', width: 120, height: 80 });
  });

  it('recognises GIF (89a)', () => {
    const meta = parseImageMeta(gif(100, 200));
    expect(meta).toEqual({ mime: 'image/gif', width: 100, height: 200 });
  });

  it('recognises GIF (87a)', () => {
    const bytes = gif(50, 75);
    bytes[4] = 0x37;
    const meta = parseImageMeta(bytes);
    expect(meta).toEqual({ mime: 'image/gif', width: 50, height: 75 });
  });

  it.each([
    { kind: 'lossy', bytes: webp('VP8 ', (body) => {
      body.set([0x9d, 0x01, 0x2a], 3);
      body.writeUInt16LE(1920 | (1 << 14), 6);
      body.writeUInt16LE(1080 | (2 << 14), 8);
    }) },
    { kind: 'lossless', bytes: webp('VP8L', (body) => {
      body.writeUInt8(0x2f, 0);
      body.writeUInt32LE((1920 - 1) + (1080 - 1) * 2 ** 14, 1);
    }) },
    { kind: 'extended', bytes: webp('VP8X', (body) => {
      body.writeUIntLE(1920 - 1, 4, 3);
      body.writeUIntLE(1080 - 1, 7, 3);
    }) },
  ])('recognises $kind WebP with correct dimensions', ({ bytes }) => {
    expect(parseImageMeta(bytes)).toEqual({ mime: 'image/webp', width: 1920, height: 1080 });
  });

  it('reads the size of an extended WebP wider than 65535 pixels', () => {
    const bytes = webp('VP8X', (body) => {
      body.writeUIntLE(70_000 - 1, 4, 3);
      body.writeUIntLE(66_000 - 1, 7, 3);
    });
    expect(parseImageMeta(bytes)).toEqual({ mime: 'image/webp', width: 70_000, height: 66_000 });
  });

  it.each([
    { damage: 'cut off in the header', bytes: webp('VP8 ', () => {}).subarray(0, 29) },
    { damage: 'of an unknown kind', bytes: webp('ANIM', () => {}) },
    { damage: 'without a lossless signature', bytes: webp('VP8L', () => {}) },
    { damage: 'with no size', bytes: webp('VP8 ', () => {}) },
  ])('returns null for a WebP $damage', ({ bytes }) => {
    expect(parseImageMeta(bytes)).toBeNull();
  });

  it('finds the size of a JPEG with padding before it and with EXIF that names no orientation', () => {
    const raw = Buffer.from(jpeg(120, 80));
    const exif = (tiff: readonly number[]): Buffer => {
      const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(tiff)]);
      return Buffer.concat([Buffer.from([0xff, 0xe1, 0, body.length + 2]), body]);
    };
    const cameraMakeOnly = exif([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x0f, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]);
    const unknownByteOrder = exif([0x58, 0x58, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]);

    for (const middle of [cameraMakeOnly, unknownByteOrder, Buffer.concat([cameraMakeOnly, Buffer.from([0x00, 0x00])])]) {
      const bytes = Buffer.concat([raw.subarray(0, 2), middle, raw.subarray(2)]);
      expect(parseImageMeta(bytes)).toEqual({ mime: 'image/jpeg', width: 120, height: 80 });
    }
  });

  it('returns null for non-image bytes', () => {
    expect(parseImageMeta(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(parseImageMeta(new Uint8Array([]))).toBeNull();
  });

  it('returns null for truncated PNG', () => {
    const full = png(10, 10);
    expect(parseImageMeta(full.slice(0, 20))).toBeNull();
  });
});
