import { describe, expect, it } from 'vitest';

import {
  NATIVE_ASSET_MANIFEST_VERSION,
  buildManifestKey,
} from '../../../scripts/native/manifest.mjs';

describe('NATIVE_ASSET_MANIFEST_VERSION', () => {
  it('is a positive integer', () => {
    expect(Number.isInteger(NATIVE_ASSET_MANIFEST_VERSION)).toBe(true);
    expect(NATIVE_ASSET_MANIFEST_VERSION).toBeGreaterThan(0);
  });
});

describe('buildManifestKey', () => {
  it('namespaces by target', () => {
    expect(buildManifestKey('darwin-arm64')).toBe('native/darwin-arm64/manifest.json');
    expect(buildManifestKey('linux-x64')).toBe('native/linux-x64/manifest.json');
  });
});
