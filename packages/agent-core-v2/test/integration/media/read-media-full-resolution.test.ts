import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, say } from '@moonshot-ai/testkit/model';
import { Jimp } from 'jimp';
import { expect, test as base } from 'vitest';

import { READ_IMAGE_BYTE_BUDGET } from '#/agent/media/image-compress';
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

async function noisePng(edge: number): Promise<Buffer> {
  const image = new Jimp({ width: edge, height: edge, color: 0x000000ff });
  let state = 0x2545f491;
  for (let offset = 0; offset < image.bitmap.data.length; offset += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      image.bitmap.data[offset + channel] = state >>> 24;
    }
  }
  return Buffer.from(await image.getBuffer('image/png'));
}

async function screenshotPng(width: number, height: number): Promise<Buffer> {
  const image = new Jimp({ width, height, color: 0xfafafaff });
  const data = image.bitmap.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const wave = Math.sin(x * 0.013) * Math.cos(y * 0.017);
      const grain = (((x * 73_856_093) ^ (y * 19_349_663)) >>> 0) % 7;
      const textBand = y % 22 > 5 && y % 22 < 17 && x % 180 < 130 && x > 290;
      data[i] = (textBand ? 40 + wave * 30 : 228 + wave * 24) + grain;
      data[i + 1] = (textBand ? 50 + wave * 20 : 232 + wave * 22) + grain;
      data[i + 2] = (textBand ? 90 + wave * 40 : 240 + wave * 15) + grain;
    }
  }
  return Buffer.from(await image.getBuffer('image/png'));
}

const SCREENSHOT_READ_BUDGET = 256 * 1024;

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));
const budgetTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(permissionModeServices('yolo'), {
    initialConfig: { image: { readByteBudget: SCREENSHOT_READ_BUDGET } },
  }),
);

budgetTest(
  'gives the model an over-budget opaque screenshot at native resolution re-encoded as JPEG',
  async ({ agent, model }) => {
    agent.configure({ modelCapabilities: visionCapabilities });
    const tempDir = mkdtempSync(join(tmpdir(), 'read-media-native-resolution-'));
    try {
      const png = await screenshotPng(1920, 1080);
      expect(png.length).toBeGreaterThan(SCREENSHOT_READ_BUDGET);
      const pngPath = join(tempDir, 'screenshot.png');
      writeFileSync(pngPath, png);

      model.script(call('ReadMediaFile', { path: pngPath }), say('image read'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the screenshot' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const toolText = model.requests('main')[1]!.texts('tool').join('\n');
      expect(toolText).toContain('Original dimensions: 1920x1080 pixels.');
      expect(toolText).toMatch(
        /The attached image was re-encoded as image\/jpeg \(\d+ KB\) at its original resolution to fit model limits;/,
      );
      expect(toolText).not.toMatch(/downsampled/i);
      expect(model.uploads()).toMatchObject([
        { id: 'file-0', fileContentType: 'image/jpeg', state: 'stored' },
      ]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  },
  30_000,
);

test('gives the model an image above the read byte budget at native resolution when it asks for full resolution', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-full-resolution-'));
  try {
    const png = await noisePng(512);
    expect(png.length).toBeGreaterThan(READ_IMAGE_BYTE_BUDGET);
    const pngPath = join(tempDir, 'screenshot.png');
    writeFileSync(pngPath, png);

    model.script(call('ReadMediaFile', { path: pngPath, full_resolution: true }), say('image read'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the screenshot at full resolution' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const afterRead = model.requests('main')[1]!;
    expect(afterRead.texts('tool').join('\n')).toContain(
      `Size: ${String(png.length)} bytes. Original dimensions: 512x512 pixels. ` +
        'Shown at native resolution; no downscaling applied.',
    );
    expect(model.uploads()).toMatchObject([
      { id: 'file-0', filename: 'screenshot.png', fileContentType: 'image/png', state: 'stored' },
    ]);
    expect(afterRead.rawBody).toContain('"url":"ms://file-0"');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
