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

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));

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
