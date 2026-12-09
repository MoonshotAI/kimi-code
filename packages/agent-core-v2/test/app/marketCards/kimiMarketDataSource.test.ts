import { access, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createTestHome, deferred } from '@moonshot-ai/testkit/fixtures';
import { expect, it, onTestFinished, vi } from 'vitest';
import '#/index';
import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { bootstrap } from '#/app/bootstrap/bootstrap';
import { KimiDatasourceConnection, MarketSourceError } from '#/app/marketCards/kimiDatasource';
import { IMarketDataSource } from '#/app/marketCards/marketCardService';
import { validateMarketQuote } from '#/app/marketCards/marketCardData';
import type { MarketAdjustment } from '#/app/marketCards/marketCard';
import { IHostClock } from '#/os/interface/hostClock';
import { stubClientIdentity } from '../bootstrap/stubs';

const metadataHeader = 'thscode,stock_code,listed_mkt,security_type,listed_status';
const metadataRow = 'EX.O,EX,美国NASDAQ证券交易所,海外普通股,正常上市';
const priceHeader = 'open,high,low,close,volume,thscode,time,currency';
const priceRow = '127,130,126,128.40,100,EX.O,20261208,USD';

function spark() {
  return {
    spark: {
      error: null,
      result: [{ symbol: 'EX', response: [{ meta: {
        symbol: 'EX', currency: 'USD', instrumentType: 'EQUITY', exchangeName: 'NMS', fullExchangeName: 'NasdaqGS',
        exchangeTimezoneName: 'America/New_York', regularMarketPrice: 128.4,
        regularMarketTime: Date.parse('2026-12-08T21:00:01Z') / 1000,
        currentTradingPeriod: { regular: { start: Date.parse('2026-12-08T14:30:00Z') / 1000, end: Date.parse('2026-12-08T21:00:00Z') / 1000 } },
      } }] }],
    },
  };
}

async function setup(now = '2026-12-09T02:00:00Z') {
  const home = await createTestHome('market-source');
  const app = bootstrap({ homeDir: home.home, clientIdentity: stubClientIdentity }, [
    ...logSeed(resolveLoggingConfig({ homeDir: home.home, env: { KIMI_LOG_LEVEL: 'off' } })),
    [IHostClock, { _serviceBrand: undefined, now: () => new Date(now), timeZone: () => 'UTC' }],
  ]).app;
  onTestFinished(async () => {
    app.dispose();
    await app.instantiation.disposeAsync();
    await home.remove();
  });
  const fixture = {
    metadata: `${metadataHeader}\n${metadataRow}\n`,
    price: `${priceHeader}\n${priceRow}\n`,
    empty: false,
    contradictoryEmpty: false,
  };
  const calls: { apiName: string; parameters: Record<string, string> }[] = [];
  const call = vi.spyOn(KimiDatasourceConnection.prototype, 'withTool').mockImplementation(async (_workspace, _tool, signal, run) => run({
    signal,
    call: async (args) => {
      signal.throwIfAborted();
      const apiName = args['api_name'] as string;
      const parameters = args['params'] as Record<string, string>;
      calls.push({ apiName, parameters });
      if (apiName === 'stock_finance_data_get_price' && fixture.empty) {
        if (fixture.contradictoryEmpty) await writeFile(parameters['file_path']!, fixture.price);
        throw new MarketSourceError('Datasource tool returned an error', {
          responseText: 'empty evidence', pluginToolCallId: 'example-empty-call', providerRequestId: 'example-empty-request',
        }, 'EMPTY_DATA');
      }
      await writeFile(parameters['file_path']!, apiName === 'stock_finance_data_get_stock_info' ? fixture.metadata : fixture.price);
      return { text: 'Example source response', pluginToolCallId: 'example-call', providerRequestId: 'example-request' };
    },
  }));
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(spark())));
  vi.stubGlobal('fetch', fetchMock);
  onTestFinished(() => call.mockRestore());
  const source = app.accessor.get(IMarketDataSource);
  const outputDir = join(home.workspace, 'output');
  await mkdir(outputDir);
  const signal = new AbortController().signal;
  const resolve = (adjustment: MarketAdjustment = 'unadjusted') => source.resolveSecurity('workspace', {
    securityCode: 'EX.O', requestedDate: '2026-12-08', adjustment, idempotencyKey: 'create',
  }, signal);
  return { source, fixture, calls, fetchMock, outputDir, signal, resolve };
}

it.each(['unadjusted', 'forward', 'backward'] as const)('uses the explicit %s source contract for a completed historical date', async (adjustment) => {
  const { source, fixture, resolve, calls, fetchMock, outputDir, signal } = await setup('2026-12-09T12:00:00Z');
  const binding = await resolve(adjustment);
  const result = await source.query('workspace', binding, '2026-12-08', outputDir, signal);
  expect(binding).toEqual({
    securityCode: 'EX.O', marketTimezone: 'America/New_York', currency: 'USD', unit: 'share', adjustment,
    adapterId: 'stock-finance-daily-v1:NASDAQ:EX', dataSourceName: 'stock_finance_data', actualSource: 'stock_finance_data',
  });
  expect(validateMarketQuote(binding, '2026-12-08', result.candidates)).toMatchObject({ kind: 'success', quote: { close: '128.40', adjustment } });
  expect(Buffer.from(result.rawCsv).toString()).toBe(fixture.price);
  expect(result).toMatchObject({ pluginToolCallId: 'example-call', providerRequestId: 'example-request' });
  expect(JSON.parse(result.responseText)).toMatchObject({
    metadata: { record: { stock_code: 'EX', thscode: 'EX.O' }, csvSha256: expect.stringMatching(/^[a-f0-9]{64}$/u) },
    finalization: { method: 'historical-daily-close', requestedDate: '2026-12-08', observedMarketDate: '2026-12-09' },
  });
  expect(calls[2]?.parameters).toMatchObject({
    ticker: 'EX.O', start_date: '2026-12-08', end_date: '2026-12-08', interval: 'D',
    adjust: adjustment === 'unadjusted' ? 'none' : adjustment, format: 'json', file_path: join(outputDir, 'quotes.csv'),
  });
  for (const request of calls.filter((item) => item.apiName === 'stock_finance_data_get_stock_info')) {
    await expect(access(dirname(request.parameters['file_path']!))).rejects.toThrow();
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  { exchange: 'NMS', name: 'NasdaqGS', date: '2026-12-08', start: '2026-12-08T14:30:00Z', end: '2026-12-08T21:00:00Z', now: '2026-12-09T02:00:00Z' },
  { exchange: 'NGM', name: 'NasdaqGM', date: '2026-11-27', start: '2026-11-27T14:30:00Z', end: '2026-11-27T18:00:00Z', now: '2026-11-27T19:00:00Z' },
  { exchange: 'NCM', name: 'NasdaqCM', date: '2026-06-01', start: '2026-06-01T13:30:00Z', end: '2026-06-01T20:00:00Z', now: '2026-06-01T22:00:00Z' },
])('certifies $exchange current-day close using its actual regular session, including early close and DST', async ({ exchange, name, date, start, end, now }) => {
  const { source, fixture, resolve, fetchMock, outputDir, signal } = await setup(now);
  fixture.price = `${priceHeader}\n${priceRow.replace('20261208', date.replaceAll('-', ''))}\n`;
  const response = spark();
  const meta = response.spark.result[0]!.response[0]!.meta;
  Object.assign(meta, { exchangeName: exchange, fullExchangeName: name, regularMarketTime: Date.parse(end) / 1000 + 1 });
  meta.currentTradingPeriod.regular = { start: Date.parse(start) / 1000, end: Date.parse(end) / 1000 };
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(response)));
  const binding = await resolve();
  const result = await source.query('workspace', binding, date, outputDir, signal);
  expect(validateMarketQuote(binding, date, result.candidates)).toMatchObject({ kind: 'success' });
  expect(JSON.parse(result.responseText)).toMatchObject({ finalization: {
    method: 'independent-current-day-close', verification: { source: 'Yahoo Finance', meta: { symbol: 'EX', regularMarketTime: meta.regularMarketTime } },
  } });
  const [url, options] = fetchMock.mock.calls[0]!;
  if (!(url instanceof URL)) throw new Error('Expected a URL for the verification request');
  expect(url.href).toBe('https://query1.finance.yahoo.com/v7/finance/spark?includePrePost=true&includeTimestamps=false&indicators=close&interval=5m&range=24h&symbols=EX&usePreMarketChartPreviousClose=true&lang=en-US&region=US');
  expect(options).toMatchObject({ credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal) });
});

it.each([
  { name: 'earlier intraday trade', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.regularMarketTime -= 3600; } },
  { name: 'future trade timestamp', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.regularMarketTime += 86400; } },
  { name: 'next day session', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.currentTradingPeriod.regular.end += 86400; } },
  { name: 'different security', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.symbol = 'OTHER'; } },
  { name: 'different currency', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.currency = 'CAD'; } },
  { name: 'different exchange', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.exchangeName = 'NYQ'; } },
  { name: 'different security type', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.instrumentType = 'ETF'; } },
  { name: 'different timezone', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.exchangeTimezoneName = 'Asia/Shanghai'; } },
  { name: 'invalid regular session', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.currentTradingPeriod.regular.start = meta.currentTradingPeriod.regular.end; } },
  { name: 'mismatched close', mutate: (meta: ReturnType<typeof spark>['spark']['result'][number]['response'][number]['meta']) => { meta.regularMarketPrice = 128.41; } },
])('preserves raw evidence without publishing a current quote with $name', async ({ mutate }) => {
  const { source, fixture, resolve, fetchMock, outputDir, signal } = await setup();
  const response = spark();
  mutate(response.spark.result[0]!.response[0]!.meta);
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(response)));
  const binding = await resolve();
  const result = await source.query('workspace', binding, '2026-12-08', outputDir, signal);
  expect(validateMarketQuote(binding, '2026-12-08', result.candidates)).toMatchObject({ kind: 'invalid' });
  expect(Buffer.from(result.rawCsv).toString()).toBe(fixture.price);
  expect(JSON.parse(result.responseText).validation).toMatchObject({ kind: 'invalid', reason: expect.any(String) });
});

it.each([
  `${priceHeader}\n${priceRow.replace('EX.O', 'OTHER.O')}\n`,
  `${priceHeader}\n${priceRow.replace('20261208', '20261207')}\n`,
  `${priceHeader}\n${priceRow.replace('USD', 'CNY')}\n`,
  `${priceHeader}\n${priceRow}\n${priceRow}\n`,
  `${priceHeader}\n${priceRow.replace('128.40', '')}\n`,
  `${priceHeader},close\n${priceRow},128.40\n`,
  'thscode,time,currency\nEX.O,20261208,USD\n',
])('rejects malformed or mismatched source rows before independent lookup %#', async (csv) => {
  const { source, fixture, resolve, fetchMock, outputDir, signal } = await setup();
  fixture.price = csv;
  const binding = await resolve();
  const result = await source.query('workspace', binding, '2026-12-08', outputDir, signal);
  expect(validateMarketQuote(binding, '2026-12-08', result.candidates)).toMatchObject({ kind: 'invalid' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  metadataRow.replace('EX.O', 'OTHER.O'),
  metadataRow.replace('海外普通股', '存托凭证'),
  metadataRow.replace('正常上市', '退市'),
  metadataRow.replace('美国NASDAQ证券交易所', '美国纽约证券交易所'),
  metadataRow.replace(',EX,', ',../EX,'),
  `${metadataRow}\n${metadataRow}`,
])('rejects an unverified metadata binding %#', async (csv) => {
  const { fixture, resolve } = await setup();
  fixture.metadata = `${metadataHeader}\n${csv}\n`;
  await expect(resolve()).rejects.toThrow(/security|Nasdaq|symbol/u);
});

it('rejects a changed native symbol after a card has been bound', async () => {
  const { source, fixture, resolve, outputDir, signal } = await setup();
  const binding = await resolve();
  fixture.metadata = `${metadataHeader}\n${metadataRow.replace(',EX,', ',OTHER,')}\n`;
  await expect(source.query('workspace', binding, '2026-12-08', outputDir, signal)).rejects.toThrow(/no longer matches/u);
});

it.each(['forward', 'backward'] as const)('keeps %s current-day prices unverified without inventing cross-request finality', async (adjustment) => {
  const { source, resolve, outputDir, signal, calls, fetchMock } = await setup();
  const binding = await resolve(adjustment);
  await expect(source.query('workspace', binding, '2026-12-08', outputDir, signal)).rejects.toThrow(/Current-day adjusted closes/u);
  expect(calls).toHaveLength(1);
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['2026-12-09', '2026-02-30', '2026-1-1'])('rejects a future or invalid requested date %s', async (date) => {
  const { source, resolve, outputDir, signal } = await setup();
  await expect(source.query('workspace', await resolve(), date, outputDir, signal)).rejects.toThrow(/date/u);
});

it('returns the source empty result with trace evidence and no invented CSV', async () => {
  const { source, fixture, resolve, outputDir, signal } = await setup();
  fixture.empty = true;
  const result = await source.query('workspace', await resolve(), '2026-12-06', outputDir, signal);
  expect(result).toMatchObject({ candidates: [], rawCsv: new Uint8Array(), pluginToolCallId: 'example-empty-call', providerRequestId: 'example-empty-request' });
  expect(JSON.parse(result.responseText).result).toContain('no price CSV');
});

it('does not accept an empty response that also wrote price data', async () => {
  const { source, fixture, resolve, outputDir, signal } = await setup();
  fixture.empty = true;
  fixture.contradictoryEmpty = true;
  await expect(source.query('workspace', await resolve(), '2026-12-06', outputDir, signal)).rejects.toThrow(/unexpected output/u);
});

it.each([
  () => new Response('Unavailable', { status: 429 }),
  () => new Response(null, { status: 204 }),
  () => new Response('Not JSON'),
  () => new Response(' '.repeat(1024 * 1024 + 1)),
  () => { const response = spark(); response.spark.result.push(response.spark.result[0]!); return new Response(JSON.stringify(response)); },
])('keeps a current price unverified when independent evidence is unavailable or ambiguous %#', async (response) => {
  const { source, resolve, outputDir, signal, fetchMock } = await setup();
  fetchMock.mockResolvedValueOnce(response());
  const result = await source.query('workspace', await resolve(), '2026-12-08', outputDir, signal);
  expect(result.candidates[0]?.finalized).toBe(false);
  expect(JSON.parse(result.responseText).validation).toMatchObject({ kind: 'invalid' });
});

it('propagates cancellation during independent verification', async () => {
  const { source, resolve, outputDir, fetchMock } = await setup();
  const entered = deferred();
  fetchMock.mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
    entered.resolve();
    options?.signal?.addEventListener('abort', () => {
      const reason: unknown = options.signal?.reason;
      reject(reason instanceof Error ? reason : new Error('Verification aborted'));
    }, { once: true });
  }));
  const controller = new AbortController();
  const result = source.query('workspace', await resolve(), '2026-12-08', outputDir, controller.signal);
  await entered.promise;
  controller.abort(new Error('Example cancellation'));
  await expect(result).rejects.toThrow('Example cancellation');
});

it('does not round an unequal source price into an apparent match', async () => {
  const { source, fixture, resolve, outputDir, signal, fetchMock } = await setup();
  fixture.price = `${priceHeader}\n${priceRow.replace('128.40', '128.400000000000000001')}\n`;
  const result = await source.query('workspace', await resolve(), '2026-12-08', outputDir, signal);
  expect(result.candidates[0]?.finalized).toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
