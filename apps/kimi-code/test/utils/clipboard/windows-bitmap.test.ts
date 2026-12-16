import { PNG } from 'pngjs';
import { describe, expect, it, vi } from 'vitest';

import { readClipboardMedia } from '#/utils/clipboard/clipboard-image';

const top = [12, 45, 77, 255, 85, 35, 210, 255];
const bottom = [42, 99, 88, 255, 26, 64, 89, 255];

function dibV5(repeated: boolean, topDown = false): Buffer {
  const offset = 14 + 124;
  const pixels = Buffer.from(topDown ? [...top, ...bottom] : [...bottom, ...top]);
  const bmp = Buffer.alloc(offset + (repeated ? 12 : 0) + pixels.length);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(offset, 10);
  bmp.writeUInt32LE(124, 14);
  bmp.writeInt32LE(2, 18);
  bmp.writeInt32LE(topDown ? -2 : 2, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(32, 28);
  bmp.writeUInt32LE(3, 30);
  bmp.writeUInt32LE(pixels.length, 34);
  const masks = Buffer.from('0000ff0000ff0000ff000000', 'hex');
  masks.copy(bmp, 54);
  if (repeated) masks.copy(bmp, offset);
  for (let i = 0; i < pixels.length; i += 4) {
    const start = bmp.length - pixels.length + i;
    bmp.set([pixels[i + 2]!, pixels[i + 1]!, pixels[i]!, pixels[i + 3]!], start);
  }
  return bmp;
}

function fixture(bmp: Buffer, formats = ['CF_BITMAP', 'CF_DIB', 'CF_DIBV5']) {
  return {
    availableFormats: () => formats,
    hasImage: () => true,
    getBitmap: vi.fn(async () => bmp),
    getImageBinary: vi.fn(async () => [1, 2, 3]),
  };
}

describe('Windows clipboard bitmaps', () => {
  it.each([false, true])('preserves every pixel when the V5 masks are repeated before the pixel array (top down: %s)', async topDown => {
    const clipboard = fixture(dibV5(true, topDown));
    const media = await readClipboardMedia({ platform: 'win32', clipboard });
    expect(clipboard.getImageBinary).not.toHaveBeenCalled();
    if (media?.kind !== 'image') throw new Error('Expected an image.');
    const png = PNG.sync.read(Buffer.from(media.bytes));
    expect([png.width, png.height]).toEqual([2, 2]);
    expect(Array.from(png.data)).toEqual([...top, ...bottom]);
  });

  it('preserves a declared alpha channel and leaves the input untouched', async () => {
    const bmp = dibV5(true, true);
    bmp.writeUInt32LE(0xff000000, 66);
    bmp[bmp.length - 1] = 123;
    const original = Buffer.from(bmp);
    const media = await readClipboardMedia({ platform: 'win32', clipboard: fixture(bmp) });
    if (media?.kind !== 'image') throw new Error('Expected an image.');
    expect(PNG.sync.read(Buffer.from(media.bytes)).data.at(-1)).toBe(123);
    expect(bmp).toEqual(original);
  });

  it.each([
    [14, 40], [18, 0x7fffffff], [22, 0], [30, 0], [34, 0], [54, 0], [126, 150], [138, 0],
  ])('leaves unrelated or inconsistent bitmaps to the native decoder (field %i)', async (offset, value) => {
    const bmp = dibV5(true);
    bmp.writeUInt32LE(value, offset);
    const clipboard = fixture(bmp);
    await readClipboardMedia({ platform: 'win32', clipboard });
    expect(clipboard.getImageBinary).toHaveBeenCalledOnce();
  });

  it.each([
    [0, 0], [2, 160], [10, 150], [26, 2], [28, 24], [46, 1], [66, 0x00ff0000],
  ])('does not repair a bitmap with a different header field at %i', async (offset, value) => {
    const bmp = dibV5(true);
    if (offset === 26 || offset === 28) bmp.writeUInt16LE(value, offset);
    else bmp.writeUInt32LE(value, offset);
    const clipboard = fixture(bmp);
    await readClipboardMedia({ platform: 'win32', clipboard });
    expect(clipboard.getImageBinary).toHaveBeenCalledOnce();
  });

  it('does not discard actual red, green and blue pixels in an ordinary bitmap', async () => {
    const bmp = dibV5(false);
    bmp.copy(bmp, 138, 54, 66);
    const clipboard = fixture(bmp);
    await readClipboardMedia({ platform: 'win32', clipboard });
    expect(clipboard.getImageBinary).toHaveBeenCalledOnce();
  });

  it('uses the native decoder if the clipboard already offers PNG', async () => {
    const clipboard = fixture(dibV5(true), ['PNG', 'CF_DIBV5']);
    await readClipboardMedia({ platform: 'win32', clipboard });
    expect(clipboard.getBitmap).not.toHaveBeenCalled();
    expect(clipboard.getImageBinary).toHaveBeenCalledOnce();
  });

  it('falls back on an incomplete bitmap or a failed raw read', async () => {
    const clipboard = fixture(dibV5(true).subarray(0, 151));
    await readClipboardMedia({ platform: 'win32', clipboard });
    clipboard.getBitmap.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    await readClipboardMedia({ platform: 'win32', clipboard });
    expect(clipboard.getImageBinary).toHaveBeenCalledTimes(2);
  });
});
