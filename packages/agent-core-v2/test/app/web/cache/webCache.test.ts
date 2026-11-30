import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';

import { WebCache } from '#/app/web/cache/webCache';

const STALE_URL = 'https://example.com/replaced';
const STALE_TERM = 'zebra';

describe('WebCache FTS5 external-content index', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function open(now?: () => number): { dbPath: string; cache: WebCache } {
    dir = mkdtempSync(join(tmpdir(), 'web-cache-fts-'));
    const dbPath = join(dir, 'cache.sqlite');
    return { dbPath, cache: new WebCache(now === undefined ? { dbPath } : { dbPath, now }) };
  }

  it('drops the indexed terms of a page that INSERT OR REPLACE overwrote', () => {
    const { dbPath, cache } = open();
    cache.put({ url: STALE_URL, content: `${STALE_TERM} stale body`, kind: 'extracted' });
    cache.put({ url: STALE_URL, content: 'fresh body', kind: 'extracted' });
    cache.close();

    const db = new Database(dbPath);
    const orphans = db
      .query('SELECT rowid FROM pages_fts WHERE pages_fts MATCH ?1')
      .all(`"${STALE_TERM}"`);
    const fresh = db.query('SELECT rowid FROM pages_fts WHERE pages_fts MATCH ?1').all('"fresh"');
    db.close();

    expect(orphans).toEqual([]);
    expect(fresh.length).toBe(1);
  });

  it('does not match a stale term against an unrelated page that reused its rowid', () => {
    let clock = 1_000;
    const { cache } = open(() => clock);

    cache.put({ url: STALE_URL, content: `${STALE_TERM} stale body`, kind: 'extracted', ttlMs: 10 });
    cache.put({ url: STALE_URL, content: 'fresh body', kind: 'extracted', ttlMs: 10 });

    clock += 100;
    for (let i = 0; i < 16; i += 1) {
      clock += 1;
      cache.put({
        url: `https://example.com/filler-${i}`,
        content: `filler body ${i}`,
        kind: 'extracted',
      });
    }

    const hits = cache.searchPassages(STALE_TERM, 50);
    cache.close();

    expect(hits.some((hit) => hit.url === 'https://example.com/filler-0')).toBe(false);
  });
});
