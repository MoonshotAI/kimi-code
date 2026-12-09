import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks';

import type { SessionSummary } from '@moonshot-ai/agent-core-v2';

import { drainGlobalSearchDisposals, type GlobalSearchService } from '../../src/search/searchService';
import { makeService, medianMs, staticIndex, writeCorpus } from './benchSupport';


describe('baseline: synthetic corpus', () => {
  let home: string | undefined;
  const services: GlobalSearchService[] = [];

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-kap-search-baseline-'));
  });

  afterEach(async () => {
    for (const service of services.splice(0)) service.dispose();
    await drainGlobalSearchDisposals();
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  it('indexing and search latency scale within a linear budget from 100 to 400 sessions', async () => {
    const all: SessionSummary[] = [];
    const service = makeService(home!, staticIndex(all));
    services.push(service);

    all.push(...(await writeCorpus(home!, 0, 100)));
    const t0 = performance.now();
    await service.reindex();
    const index100 = performance.now() - t0;
    const terms100 = await medianMs(() => service.search({ query: 'compaction' }));
    const literal100 = await medianMs(() =>
      service.search({ query: 'message 3 about', mode: 'literal' }),
    );

    all.push(...(await writeCorpus(home!, 100, 400)));
    const t1 = performance.now();
    await service.reindex();
    const index400 = performance.now() - t1;
    const terms400 = await medianMs(() => service.search({ query: 'compaction' }));
    const literal400 = await medianMs(() =>
      service.search({ query: 'message 3 about', mode: 'literal' }),
    );

    const hits = await service.search({ query: 'compaction' });
    expect(hits.items.length).toBeGreaterThan(0);
    expect(
      (await service.search({ query: 'message 3 about', mode: 'literal' })).items.length,
    ).toBeGreaterThan(0);

    console.log(
      `[baseline] searchService ${JSON.stringify({
        sessions: [100, 400],
        reindexMs: [index100, index400],
        termsMedianMs: [terms100, terms400],
        literalMedianMs: [literal100, literal400],
      })}`,
    );
    expect(index400).toBeLessThan(index100 * 10 + 2000);
    expect(terms400).toBeLessThan(terms100 * 10 + 100);
    expect(literal400).toBeLessThan(literal100 * 10 + 100);
  }, 120_000);

  it('stage-4: deep keyset pages cost like the first page, with a bounded event-loop pause', async () => {
    const all: SessionSummary[] = [];
    const service = makeService(home!, staticIndex(all));
    services.push(service);
    all.push(...(await writeCorpus(home!, 0, 400)));
    await service.reindex();

    const eld: IntervalHistogram = monitorEventLoopDelay();
    eld.enable();
    try {
      const tokens: (string | undefined)[] = [undefined];
      let page = await service.search({ query: 'message', sort: 'time_desc', pageSize: 20 });
      for (let p = 1; p < 10; p++) {
        tokens.push(page.pageToken);
        page = await service.search({
          query: 'message',
          sort: 'time_desc',
          pageSize: 20,
          pageToken: page.pageToken,
        });
      }
      expect(page.items.length).toBe(20);

      const page1Ms = await medianMs(() =>
        service.search({ query: 'message', sort: 'time_desc', pageSize: 20 }),
      );
      const page10Ms = await medianMs(() =>
        service.search({ query: 'message', sort: 'time_desc', pageSize: 20, pageToken: tokens[9] }),
      );
      const literalMs = await medianMs(() =>
        service.search({ query: 'message 3 about', mode: 'literal' }),
      );

      const eldMaxMs = eld.max / 1e6;
      const eldP99Ms = eld.percentile(99) / 1e6;
      console.log(
        `[baseline] stage4 ${JSON.stringify({
          sessions: 400,
          page1MedianMs: page1Ms,
          page10MedianMs: page10Ms,
          literalMedianMs: literalMs,
          eventLoopDelayMs: { p99: eldP99Ms, max: eldMaxMs },
        })}`,
      );
      expect(page10Ms).toBeLessThan(page1Ms * 5 + 50);
      expect(eldMaxMs).toBeLessThan(500);
    } finally {
      eld.disable();
    }
  }, 120_000);
});
