import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, say } from '@moonshot-ai/testkit/model';
import { Jimp } from 'jimp';
import { expect, test as base } from 'vitest';

import {
  permissionModeServices,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../harness';

const completed = expect.objectContaining({
  type: '[rpc]',
  event: 'core.loop.event',
  args: expect.objectContaining({ committed: expect.objectContaining({ reason: 'completed' }) }),
});

const visionCapabilities = {
  image_in: true,
  video_in: true,
  tool_use: true,
  thinking: false,
  maxContextSize: 1_000_000,
};

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

function withExifOrientation(jpeg: Uint8Array, orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  tiff.writeUInt32LE(0, 22);
  const exifBody = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1Header = Buffer.alloc(4);
  app1Header.writeUInt16BE(0xff_e1, 0);
  app1Header.writeUInt16BE(exifBody.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), app1Header, exifBody, jpeg.subarray(2)]);
}

async function halfRedHalfBlueJpeg(): Promise<Buffer> {
  const image = new Jimp({ width: 2200, height: 1100, color: 0xff0000ff });
  const data = image.bitmap.data;
  for (let y = 0; y < 1100; y++) {
    for (let x = 1100; x < 2200; x++) {
      const offset = (y * 2200 + x) * 4;
      data[offset] = 0x00;
      data[offset + 1] = 0x00;
      data[offset + 2] = 0xff;
    }
  }
  return withExifOrientation(await image.getBuffer('image/jpeg', { quality: 95 }), 6);
}

function sentJpegs(rawBody: string): Buffer[] {
  return [...rawBody.matchAll(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/g)].map((match) =>
    Buffer.from(match[1]!, 'base64'),
  );
}

function expectChannel(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThan(40);
}

test('sends the model an upright downscaled JPEG without EXIF when reading a large rotated photo', async ({ agent, model }) => {
  agent.configureRuntimeModel(
    {
      type: 'openai',
      apiKey: 'test-key',
      baseUrl: 'https://provider.example.test/v1',
      model: 'vision-model',
    },
    visionCapabilities,
  );
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-exif-'));
  try {
    const photoPath = join(tempDir, 'photo.jpg');
    writeFileSync(photoPath, await halfRedHalfBlueJpeg());

    model.script(call('ReadMediaFile', { path: photoPath }), say('photo inspected'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'inspect the photo' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const afterRead = model.requests('main')[1]!;
    const toolText = afterRead.texts('tool').join('\n');
    expect(toolText).toContain('Original dimensions: 1100x2200');
    expect(toolText).toContain('1000x2000');

    const jpegs = sentJpegs(afterRead.rawBody);
    expect(jpegs).toHaveLength(1);
    expect(jpegs[0]!.includes(Buffer.from('Exif\0\0', 'latin1'))).toBe(false);

    const decoded = await Jimp.fromBuffer(jpegs[0]!);
    expect(decoded.width).toBe(1000);
    expect(decoded.height).toBe(2000);
    const top = (Math.floor(decoded.height * 0.25) * decoded.width + Math.floor(decoded.width / 2)) * 4;
    const bottom = (Math.floor(decoded.height * 0.75) * decoded.width + Math.floor(decoded.width / 2)) * 4;
    expectChannel(decoded.bitmap.data[top]!, 0xff);
    expectChannel(decoded.bitmap.data[top + 2]!, 0x00);
    expectChannel(decoded.bitmap.data[bottom]!, 0x00);
    expectChannel(decoded.bitmap.data[bottom + 2]!, 0xff);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}, 20000);

test('crops a region in display-pixel coordinates of an EXIF-rotated photo', async ({ agent, model }) => {
  agent.configureRuntimeModel(
    {
      type: 'openai',
      apiKey: 'test-key',
      baseUrl: 'https://provider.example.test/v1',
      model: 'vision-model',
    },
    visionCapabilities,
  );
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-exif-region-'));
  try {
    const photoPath = join(tempDir, 'photo.jpg');
    writeFileSync(photoPath, await halfRedHalfBlueJpeg());

    model.script(
      call('ReadMediaFile', {
        path: photoPath,
        region: { x: 0, y: 1600, width: 400, height: 400 },
      }),
      say('region inspected'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'crop the bottom-left corner' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const afterRead = model.requests('main')[1]!;
    const jpegs = sentJpegs(afterRead.rawBody);
    expect(jpegs).toHaveLength(1);
    const decoded = await Jimp.fromBuffer(jpegs[0]!);
    expect(decoded.width).toBe(400);
    expect(decoded.height).toBe(400);
    const center = (200 * decoded.width + 200) * 4;
    expectChannel(decoded.bitmap.data[center]!, 0x00);
    expectChannel(decoded.bitmap.data[center + 2]!, 0xff);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}, 20000);
