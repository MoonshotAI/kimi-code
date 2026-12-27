import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getCompileCacheRoot, pruneUnusedCompileCaches } from '#/native/compile-cache';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('compile cache', () => {
  let cacheBase: string;

  beforeEach(() => {
    cacheBase = mkdtempSync(join(tmpdir(), 'kimi-compile-cache-'));
  });

  afterEach(() => {
    rmSync(cacheBase, { recursive: true, force: true });
  });

  function makeCache(name: string, daysAgo: number): string {
    const path = join(cacheBase, 'compile', name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, '1a2b3c4d'), 'code');
    const time = new Date(Date.now() - daysAgo * DAY_MS);
    utimesSync(path, time, time);
    return path;
  }

  it('lives in the cache folder of the CLI', () => {
    expect(getCompileCacheRoot({ env: { KIMI_CODE_CACHE_DIR: cacheBase } })).toBe(join(cacheBase, 'compile'));
  });

  it('removes what other CLI versions left unused for a week', async () => {
    const old = makeCache('2.10.0', 8);
    const recent = makeCache('2.11.0-canary.1', 6);
    const current = makeCache('2.11.0', 60);

    expect(await pruneUnusedCompileCaches('2.11.0', { cacheBase })).toEqual([old]);

    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(join(current, '1a2b3c4d'))).toBe(true);
    expect(Date.now() - statSync(current).mtimeMs).toBeLessThan(DAY_MS);
  });

  it('leaves alone folders not named after a version, and links', async () => {
    const mine = makeCache('notes', 90);
    const outside = mkdtempSync(join(tmpdir(), 'kimi-compile-cache-outside-'));
    try {
      writeFileSync(join(outside, 'keep.txt'), 'keep');
      const time = new Date(Date.now() - 90 * DAY_MS);
      utimesSync(outside, time, time);
      symlinkSync(outside, join(cacheBase, 'compile', '2.10.0'), 'junction');

      expect(await pruneUnusedCompileCaches('2.11.0', { cacheBase })).toEqual([]);

      expect(existsSync(mine)).toBe(true);
      expect(existsSync(join(outside, 'keep.txt'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
