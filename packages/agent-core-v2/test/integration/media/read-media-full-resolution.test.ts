import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, say } from '@moonshot-ai/testkit/model';
import { Jimp } from 'jimp';
import { expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { READ_IMAGE_BYTE_BUDGET } from '#/features/media/image-compress';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { mp4WithDuration } from '../../features/media/stubs';
import {
  configServices,
  permissionModeServices,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../harness';

const completed = expect.objectContaining({
  type: '[rpc]',
  event: 'agent.loop.event',
  args: expect.objectContaining({ event: expect.objectContaining({ type: 'turn.ended', outcome: expect.objectContaining({ type: 'done' }) }) }),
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
const inlineBudgetTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    configServices(() => ({
      providers: {
        inline: { type: 'anthropic', apiKey: 'test-key', baseUrl: 'https://127.0.0.1:9' },
      },
      models: {
        'mock-model': {
          provider: 'inline',
          model: 'mock-model',
          maxContextSize: 1_000_000,
          capabilities: ['image_in', 'tool_use'],
        },
      },
      defaultProvider: 'inline',
      defaultModel: 'mock-model',
      image: { readByteBudget: SCREENSHOT_READ_BUDGET },
    })),
  ),
);

inlineBudgetTest(
  'gives the model an over-budget opaque screenshot at native resolution re-encoded as JPEG',
  async ({ agent, model }) => {
    const tempDir = mkdtempSync(join(tmpdir(), 'read-media-native-resolution-'));
    try {
      const png = await screenshotPng(1920, 1080);
      expect(png.length).toBeGreaterThan(SCREENSHOT_READ_BUDGET);
      const pngPath = join(tempDir, 'screenshot.png');
      writeFileSync(pngPath, png);

      model.script(call('Read', { path: pngPath }), say('image read'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the screenshot' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const toolText = model.requests('main')[1]!.texts('tool').join('\n');
      expect(toolText).toContain('Original dimensions: 1920x1080 pixels.');
      expect(toolText).toMatch(
        /Image compressed to fit model limits: original 1920x1080 image\/png \([^)]+\) -> sent 1920x1080 image\/jpeg \(\d+ KB\)\./,
      );
      expect(toolText).not.toMatch(/downsampled/i);
      const images = inlineImages(model.requests('main')[1]!.rawBody);
      expect(images).toHaveLength(1);
      expect(images[0]!.mediaType).toBe('image/jpeg');
      expect(images[0]!.bytes).toBeLessThanOrEqual(SCREENSHOT_READ_BUDGET);
      expect(model.uploads()).toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  },
  30_000,
);

inlineBudgetTest(
  'compresses an oversized image once against the true original without emitting conflicting system notes',
  async ({ agent, model }) => {
    const tempDir = mkdtempSync(join(tmpdir(), 'read-media-single-pass-'));
    try {
      const png = await screenshotPng(2400, 1350);
      expect(png.length).toBeGreaterThan(SCREENSHOT_READ_BUDGET);
      const pngPath = join(tempDir, 'hidpi.png');
      writeFileSync(pngPath, png);

      model.script(call('Read', { path: pngPath }), say('image read'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the hidpi screenshot' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const toolText = model.requests('main')[1]!.texts('tool').join('\n');
      expect(toolText).toContain('Original dimensions: 2400x1350 pixels.');
      expect(toolText).toMatch(
        /Image compressed to fit model limits: original 2400x1350 image\/png \([^)]+\) -> sent \d+x\d+ image\/(?:png|jpeg) \([^)]+\)\./,
      );
      expect(toolText.match(/Image compressed to fit model limits:/g)).toHaveLength(1);
      expect(toolText).not.toContain('The attached image was');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  },
  30_000,
);

test('gives the model an image above the read byte budget at native resolution when it asks for full resolution', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  agent.get(IAgentLoopService).update({ disallowedTools: ['Read'] });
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

function inlineImages(rawBody: string): Array<{ readonly mediaType: string; readonly bytes: number }> {
  const found: Array<{ readonly mediaType: string; readonly bytes: number }> = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const record = value as Record<string, unknown>;
    const source = record['source'] as { type?: unknown; media_type?: unknown; data?: unknown } | undefined;
    if (
      record['type'] === 'image' &&
      source?.type === 'base64' &&
      typeof source.media_type === 'string' &&
      typeof source.data === 'string'
    ) {
      found.push({ mediaType: source.media_type, bytes: Buffer.from(source.data, 'base64').length });
    }
    Object.values(record).forEach(visit);
  };
  visit(JSON.parse(rawBody));
  return found;
}

test('uploads an image above the inline read budget untouched when the model uploads images', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-upload-budget-'));
  try {
    const png = await noisePng(700);
    expect(png.length).toBeGreaterThan(READ_IMAGE_BYTE_BUDGET);
    const pngPath = join(tempDir, 'photo.png');
    writeFileSync(pngPath, png);

    model.script(call('Read', { path: pngPath }), say('image read'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the photo' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const afterRead = model.requests('main')[1]!;
    const toolText = afterRead.texts('tool').join('\n');
    expect(toolText).toContain(`Size: ${String(png.length)} bytes. Original dimensions: 700x700 pixels.`);
    expect(toolText).not.toMatch(/compressed|downsampled|re-encoded/);
    expect(model.uploads()).toMatchObject([{ id: 'file-0', fileContentType: 'image/png', state: 'stored' }]);
    expect(afterRead.rawBody).toContain('"url":"ms://file-0"');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const switchTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    configServices(() => ({
      providers: {
        inline: { type: 'anthropic', apiKey: 'test-key', baseUrl: 'https://127.0.0.1:9' },
        upload: { type: 'kimi', apiKey: 'test-key', baseUrl: 'https://127.0.0.1:9/v1' },
      },
      models: {
        'mock-model': {
          provider: 'inline',
          model: 'mock-model',
          maxContextSize: 1_000_000,
          capabilities: ['image_in', 'tool_use'],
        },
        'upload-model': {
          provider: 'upload',
          model: 'upload-model',
          maxContextSize: 1_000_000,
          capabilities: ['image_in', 'tool_use'],
        },
      },
      defaultProvider: 'inline',
      defaultModel: 'mock-model',
    })),
  ),
);

switchTest(
  'fits every read image to the inline read budget once the session switches to a model that takes images inline',
  async ({ agent, model }) => {
    const tempDir = mkdtempSync(join(tmpdir(), 'read-media-switch-budget-'));
    try {
      const first = await noisePng(700);
      const second = await noisePng(700);
      expect(first.length).toBeGreaterThan(READ_IMAGE_BYTE_BUDGET);
      const firstPath = join(tempDir, 'first.png');
      const secondPath = join(tempDir, 'second.png');
      writeFileSync(firstPath, first);
      writeFileSync(secondPath, second);

      await agent.rpc.setModel({ model: 'upload-model' });
      model.script(call('Read', { path: firstPath }), say('read on upload model'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the first photo' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      expect(model.requests('main')[1]!.texts('tool').join('\n')).not.toMatch(/compressed|re-encoded/);
      expect(model.uploads()).toMatchObject([{ id: 'file-0', fileContentType: 'image/png', state: 'stored' }]);

      await agent.rpc.setModel({ model: 'mock-model' });
      model.script(call('Read', { path: secondPath }), say('read on inline model'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the second photo' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const inlineTurn = model.requests('main')[3]!;
      const images = inlineImages(inlineTurn.rawBody);
      expect(images).toHaveLength(2);
      for (const image of images) {
        expect(image.mediaType).toBe('image/jpeg');
        expect(image.bytes).toBeLessThanOrEqual(READ_IMAGE_BYTE_BUDGET);
      }
      const captions = inlineTurn
        .texts('tool')
        .join('\n')
        .match(/Image compressed to fit model limits: original 700x700 image\/png/g);
      expect(captions).toHaveLength(2);
      expect(model.uploads()).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  },
  30_000,
);

switchTest(
  'uploads user-attached session images untouched and fits them once when switching to an inline model',
  async ({ agent, model }) => {
    const png = await noisePng(700);
    expect(png.length).toBeGreaterThan(READ_IMAGE_BYTE_BUDGET);
    const store = agent.get(ISessionMediaStore);
    const reference = await store.put({ bytes: png, mimeType: 'image/png', filename: 'pasted.png' });

    await agent.rpc.setModel({ model: 'upload-model' });
    model.script(say('saw attachment'));
    await agent.rpc.prompt({
      input: [
        { type: 'text', text: 'inspect the attached image' },
        { type: 'image_url', imageUrl: { url: reference, name: 'pasted.png' } },
      ],
    });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    expect(model.uploads()).toMatchObject([{ id: 'file-0', fileContentType: 'image/png', state: 'stored' }]);
    expect(model.requests('main')[0]!.texts('user').join('\n')).not.toContain('Image compressed');

    await agent.rpc.setModel({ model: 'mock-model' });
    model.script(say('inline now'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'look again' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const inlineTurn = model.requests('main')[1]!;
    const images = inlineImages(inlineTurn.rawBody);
    expect(images).toHaveLength(1);
    expect(images[0]!.mediaType).toBe('image/jpeg');
    expect(images[0]!.bytes).toBeLessThanOrEqual(READ_IMAGE_BYTE_BUDGET);
    expect(inlineTurn.texts('user').join('\n')).toContain(
      `The uncompressed original is saved at "${reference}".`,
    );
    expect(model.uploads()).toHaveLength(1);
  },
  30_000,
);

inlineBudgetTest(
  'fits a plain region crop at request time and omits an over-ceiling full-resolution crop inline',
  async ({ agent, model }) => {
    agent.get(IAgentLoopService).update({ disallowedTools: ['Read'] });
    const tempDir = mkdtempSync(join(tmpdir(), 'read-media-region-resolver-'));
    try {
      const png = await screenshotPng(2400, 1350);
      const pngPath = join(tempDir, 'screen.png');
      writeFileSync(pngPath, png);

      model.script(
        call('ReadMediaFile', { path: pngPath, region: { x: 0, y: 0, width: 2400, height: 1350 } }),
        say('region read'),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the full-frame region' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const afterCrop = model.requests('main')[1]!;
      const cropToolText = afterCrop.texts('tool').join('\n');
      expect(cropToolText).toContain(
        'Showing region (x=0, y=0, width=2400, height=1350) of the original image.',
      );
      expect(cropToolText).not.toContain('at native resolution');
      expect(cropToolText).toContain('scale by the region size (2400x1350)');
      expect(cropToolText.match(/Image compressed to fit model limits:/g)).toHaveLength(1);
      const cropImages = inlineImages(afterCrop.rawBody);
      expect(cropImages).toHaveLength(1);
      expect(cropImages[0]!.bytes).toBeLessThanOrEqual(SCREENSHOT_READ_BUDGET);

      const huge = await noisePng(1160);
      expect(huge.length).toBeGreaterThan(3_932_160);
      const hugePath = join(tempDir, 'noise.png');
      writeFileSync(hugePath, huge);

      model.script(
        call('ReadMediaFile', {
          path: hugePath,
          region: { x: 0, y: 0, width: 1160, height: 1160 },
          full_resolution: true,
        }),
        say('native region read'),
      );
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'inspect noise crop at native resolution' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const afterNativeCrop = model.requests('main')[3]!;
      expect(afterNativeCrop.texts('tool').join('\n')).toContain(
        'bytes is over the inline delivery limit (limit 3932160 bytes).',
      );
      expect(inlineImages(afterNativeCrop.rawBody)).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  },
  30_000,
);

test('uploads a full_resolution image above the baseline inline ceiling untouched', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  agent.get(IAgentLoopService).update({ disallowedTools: ['Read'] });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-full-resolution-upload-'));
  try {
    const png = await noisePng(1160);
    expect(png.length).toBeGreaterThan(3_932_160);
    const pngPath = join(tempDir, 'large.png');
    writeFileSync(pngPath, png);

    model.script(call('ReadMediaFile', { path: pngPath, full_resolution: true }), say('image read'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the large image at full resolution' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const afterRead = model.requests('main')[1]!;
    expect(afterRead.texts('tool').join('\n')).toContain('Shown at native resolution; no downscaling applied.');
    expect(model.uploads()).toMatchObject([
      { id: 'file-0', filename: 'large.png', fileContentType: 'image/png', state: 'stored' },
    ]);
    expect(afterRead.rawBody).toContain('"url":"ms://file-0"');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}, 30_000);

test('omits the older video from the wire request when two read videos exceed 500 seconds in total', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-video-duration-'));
  try {
    const firstPath = join(tempDir, 'first.mp4');
    const secondPath = join(tempDir, 'second.mp4');
    writeFileSync(firstPath, mp4WithDuration(300, 1));
    writeFileSync(secondPath, mp4WithDuration(300, 2));

    model.script(call('Read', { path: firstPath }), say('saw first'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the first clip' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[1]!.rawBody).toContain('"url":"ms://file-0"');

    model.expectCacheBreak('video duration budget omits the older clip once total duration exceeds 500 seconds', { at: 'history' });
    model.script(call('Read', { path: secondPath }), say('saw second'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read the second clip' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const afterSecond = model.requests('main')[3]!;
    expect(afterSecond.rawBody).not.toContain('"url":"ms://file-0"');
    expect(afterSecond.rawBody).toContain('"url":"ms://file-1"');
    expect(afterSecond.texts('tool').join('\n')).toContain(
      '[video omitted: total video duration per request exceeds the 500s limit.',
    );
    expect(model.uploads()).toMatchObject([
      { id: 'file-0', filename: 'first.mp4', fileContentType: 'video/mp4', state: 'stored' },
      { id: 'file-1', filename: 'second.mp4', fileContentType: 'video/mp4', state: 'stored' },
    ]);

    model.script(say('still have second'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'summarize the clips' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const followUp = model.requests('main')[4]!;
    expect(followUp.rawBody).not.toContain('"url":"ms://file-0"');
    expect(followUp.rawBody).toContain('"url":"ms://file-1"');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}, 30_000);
