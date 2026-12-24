import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getNativeWebAssetsDir,
  getWebAssetCacheRoot,
  WEB_ASSET_MANIFEST_VERSION,
  type WebAssetManifest,
  type WebAssetSource,
} from '#/native/web-assets';

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function fakeWebAssets(files: Record<string, string>): {
  manifest: WebAssetManifest;
  source: WebAssetSource;
} {
  const manifest: WebAssetManifest = {
    version: WEB_ASSET_MANIFEST_VERSION,
    target: 'test-target',
    root: 'web-dist',
    files: Object.entries(files).map(([relativePath, content]) => ({
      assetKey: `web/test-target/web-dist/${relativePath}`,
      relativePath,
      sha256: sha256(content),
    })),
  };
  const assets = new Map<string, Buffer>([
    ['web/test-target/manifest.json', Buffer.from(JSON.stringify(manifest))],
    ...Object.entries(files).map(([relativePath, content]) => [
      `web/test-target/web-dist/${relativePath}`,
      Buffer.from(content),
    ] as const),
  ]);
  return {
    manifest,
    source: {
      getAssetKeys: () => [...assets.keys()],
      getRawAsset: (assetKey) => {
        const asset = assets.get(assetKey);
        if (asset === undefined) throw new Error(`missing test asset: ${assetKey}`);
        return asset;
      },
    },
  };
}

describe('web assets', () => {
  it('extracts embedded web assets into a web-dist cache directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-web-assets-runtime-'));
    try {
      const { manifest, source } = fakeWebAssets({
        'index.html': '<div id="app"></div>\n',
        'assets/app.js': 'console.log("ok");\n',
      });

      const webDir = getNativeWebAssetsDir({
        cacheBase: dir,
        manifest,
        source,
        version: 'test',
      });

      expect(webDir).toBe(getWebAssetCacheRoot(manifest, { cacheBase: dir, version: 'test' }));
      expect(readFileSync(join(webDir ?? '', 'index.html'), 'utf-8')).toBe('<div id="app"></div>\n');
      expect(readFileSync(join(webDir ?? '', 'assets', 'app.js'), 'utf-8')).toBe(
        'console.log("ok");\n',
      );
      expect(existsSync(join(dir, 'web', 'test', 'test-target'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('repairs corrupted extracted files on the next lookup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-web-assets-repair-'));
    try {
      const { manifest, source } = fakeWebAssets({
        'index.html': '<html></html>',
      });

      const webDir = getNativeWebAssetsDir({
        cacheBase: dir,
        manifest,
        source,
        version: 'test',
      });
      writeFileSync(join(webDir ?? '', 'index.html'), 'broken');

      const repairedDir = getNativeWebAssetsDir({
        cacheBase: dir,
        manifest,
        source,
        version: 'test',
      });

      expect(repairedDir).toBe(webDir);
      expect(readFileSync(join(repairedDir ?? '', 'index.html'), 'utf-8')).toBe('<html></html>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when no SEA web asset source is available', () => {
    expect(getNativeWebAssetsDir({ source: null })).toBeNull();
  });
});

describe('web assets embedded in the native program', () => {
  const target = `${process.platform}-${process.arch}`;
  const page = '<div id="app"></div>\n';
  const manifest = {
    version: WEB_ASSET_MANIFEST_VERSION,
    target,
    root: 'web-dist',
    files: [{ assetKey: 'page', relativePath: 'index.html', sha256: sha256(page) }],
  };
  let cacheBase: string;

  beforeEach(() => {
    cacheBase = mkdtempSync(join(tmpdir(), 'kimi-web-embedded-'));
  });

  afterEach(() => {
    rmSync(cacheBase, { recursive: true, force: true });
  });

  function embedded(entries: Record<string, string>): WebAssetSource {
    return {
      getAssetKeys: () => Object.keys(entries),
      getRawAsset: (assetKey) => new TextEncoder().encode(entries[assetKey]).buffer as ArrayBuffer,
    };
  }

  function unpack(changes: Record<string, unknown> = {}, content = page): string | null {
    const source = embedded({
      [`web/${target}/manifest.json`]: JSON.stringify({ ...manifest, ...changes }),
      page: content,
    });
    return getNativeWebAssetsDir({ cacheBase, source, version: 'test' });
  }

  it('unpacks the pages built for this platform', () => {
    expect(readFileSync(join(String(unpack()), 'index.html'), 'utf-8')).toBe(page);
  });

  it('finds no pages when the program carries none for this platform', () => {
    const source = embedded({ 'web/other-target/manifest.json': JSON.stringify(manifest), page });

    expect(getNativeWebAssetsDir({ cacheBase, source, version: 'test' })).toBeNull();
    expect(readdirSync(cacheBase)).toEqual([]);
  });

  it.each([
    { problem: 'a newer manifest version', changes: { version: 99 }, message: 'Unsupported web asset manifest version: 99' },
    { problem: 'pages of another platform', changes: { target: 'other-target' }, message: `Web asset manifest target mismatch: other-target !== ${target}` },
    { problem: 'another root folder', changes: { root: 'public' }, message: 'Unsupported web asset root: public' },
    {
      problem: 'a path outside the cache',
      changes: { files: [{ ...manifest.files[0], relativePath: '../../index.html' }] },
      message: 'Invalid web asset relative path: ../../index.html',
    },
  ])('refuses $problem and writes nothing', ({ changes, message }) => {
    expect(() => unpack(changes)).toThrow(message);
    expect(readdirSync(cacheBase)).toEqual([]);
  });

  it('refuses a page whose content does not match its checksum and writes nothing', () => {
    expect(() => unpack({}, 'tampered')).toThrow(
      `Web asset checksum mismatch for page: ${sha256('tampered')} !== ${sha256(page)}`,
    );
    expect(readdirSync(cacheBase)).toEqual([]);
  });
});
