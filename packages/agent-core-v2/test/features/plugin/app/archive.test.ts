import { readFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { zipArchive } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { extractZip } from '#/features/plugin/app/archive';

describe('plugin archive extraction', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plugin-archive-test-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('extracts a zip and detects a nested plugin root', async () => {
    const zipPath = join(dir, 'plugin.zip');
    await writeFile(zipPath, zipArchive({
      'plugin/': '',
      'plugin/kimi.plugin.json': JSON.stringify({ name: 'zip-demo' }),
    }));

    const outDir = join(dir, 'out');
    const detectedRoot = await extractZip(await readFile(zipPath), outDir);

    expect(detectedRoot).toBe(join(outDir, 'plugin'));
    await expect(readFile(join(detectedRoot, 'kimi.plugin.json'), 'utf8')).resolves.toContain('zip-demo');
  });

  it.skipIf(process.platform === 'win32')('keeps the programs of a plugin executable after installation', async () => {
    const archive = zipArchive({
      'kimi.plugin.json': JSON.stringify({ name: 'zip-demo' }),
      'bin/server': '#!/bin/sh\n',
      'bin/data': 'data',
    });
    const outDir = join(dir, 'out');

    const root = await extractZip(
      patchEntry(archive, 'bin/server', (header) => header.setUint32(38, 0o100755 * 0x10000, true)),
      outDir,
    );

    expect((await stat(join(root, 'bin', 'server'))).mode & 0o777).toBe(0o755);
    expect((await stat(join(root, 'bin', 'data'))).mode & 0o111).toBe(0);
  });

  it('refuses an archive entry that points outside the plugin and writes nothing there', async () => {
    const outDir = join(dir, 'plugin', 'out');
    const archive = zipArchive({ '../escaped.txt': 'secret', 'kimi.plugin.json': '{}' });

    await expect(extractZip(Buffer.from(archive), outDir)).rejects.toThrow('../escaped.txt');
    await expect(stat(join(dir, 'plugin', 'escaped.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    {
      label: 'uses a compression this version cannot read',
      archive: () =>
        patchEntry(zipArchive({ 'kimi.plugin.json': '{}' }), 'kimi.plugin.json', (header) => header.setUint16(10, 99, true)),
      message: /^Failed to read kimi\.plugin\.json from archive: /,
    },
    {
      label: 'was cut off while downloading',
      archive: () => Buffer.from(zipArchive({ 'kimi.plugin.json': '{}' })).subarray(0, 40),
      message: /^Failed to open zip: /,
    },
    {
      label: 'stores files under another file',
      archive: () => Buffer.from(zipArchive({ plugin: 'file', 'plugin/kimi.plugin.json': '{}' })),
      message: /EEXIST|ENOTDIR/,
    },
    {
      label: 'stores a folder where a file already is',
      archive: () => Buffer.from(zipArchive({ plugin: 'file', 'plugin/': '' })),
      message: /EEXIST|ENOTDIR/,
    },
  ])('stops with the reason when the archive $label', async ({ archive, message }) => {
    await expect(extractZip(archive(), join(dir, 'out'))).rejects.toThrow(message);
  });
});

function patchEntry(archive: Uint8Array, name: string, patch: (header: DataView) => void): Buffer {
  const buffer = Buffer.from(archive);
  const nameOffset = buffer.lastIndexOf(name);
  patch(new DataView(buffer.buffer, buffer.byteOffset + nameOffset - 46));
  return buffer;
}
