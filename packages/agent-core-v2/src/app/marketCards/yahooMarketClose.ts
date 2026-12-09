import type { ReadableStreamReadResult } from 'node:stream/web';
import { z } from 'zod';
import { MarketDataError } from './kimiDatasource';
import { marketQueryDate } from './marketCardData';

const marketTimezone = 'America/New_York';
const exchanges = { NMS: 'NasdaqGS', NGM: 'NasdaqGM', NCM: 'NasdaqCM' } as const;
const epoch = z.number().int().positive().max(8_640_000_000_000);
const sparkSchema = z.object({
  spark: z.object({
    error: z.null(),
    result: z.array(z.object({
      symbol: z.string(),
      response: z.array(z.object({
        meta: z.object({
          symbol: z.string(),
          currency: z.literal('USD'),
          instrumentType: z.literal('EQUITY'),
          exchangeName: z.enum(['NMS', 'NGM', 'NCM']),
          fullExchangeName: z.string(),
          exchangeTimezoneName: z.literal(marketTimezone),
          regularMarketPrice: z.number().positive(),
          regularMarketTime: epoch,
          currentTradingPeriod: z.object({ regular: z.object({ start: epoch, end: epoch }) }),
        }),
      })).length(1),
    })).length(1),
  }),
});

function decimal(value: string): string | undefined {
  if (!/^\d+(?:\.\d+)?$/u.test(value) || !/[1-9]/u.test(value)) return;
  const [whole, fractional = ''] = value.split('.');
  const fraction = fractional.replace(/0+$/u, '');
  return (whole ?? '').replace(/^0+(?=\d)/u, '') + (fraction ? '.' + fraction : '');
}

export async function verifyYahooMarketClose(
  symbol: string,
  requestedDate: string,
  close: string,
  now: Date,
  signal: AbortSignal,
) {
  if (!/^[A-Z][A-Z0-9.-]{0,29}$/u.test(symbol)) throw new MarketDataError('Unsupported Nasdaq security symbol');
  const url = new URL('https://query1.finance.yahoo.com/v7/finance/spark');
  url.search = new URLSearchParams({
    includePrePost: 'true', includeTimestamps: 'false', indicators: 'close', interval: '5m', range: '24h',
    symbols: symbol, usePreMarketChartPreviousClose: 'true', lang: 'en-US', region: 'US',
  }).toString();
  const querySignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  let data: unknown;
  try {
    const response = await fetch(url, {
      signal: querySignal, redirect: 'error', credentials: 'omit', headers: { accept: 'application/json' },
    });
    if (!response.ok || !response.body) throw new MarketDataError('Independent closing-price verification is unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk: ReadableStreamReadResult<unknown> = await reader.read();
        if (chunk.done) break;
        const value = chunk.value;
        if (!(value instanceof Uint8Array)) throw new MarketDataError('Independent closing-price verification has invalid response bytes');
        size += value.byteLength;
        if (size > 1024 * 1024) throw new MarketDataError('Independent closing-price verification response is too large');
        chunks.push(value);
      }
      data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof MarketDataError) throw error;
    throw new MarketDataError('Independent closing-price verification is unavailable');
  }
  signal.throwIfAborted();
  const parsed = sparkSchema.safeParse(data);
  if (!parsed.success) throw new MarketDataError('Independent closing-price verification has invalid security or session data');
  const result = parsed.data.spark.result[0]!;
  const meta = result.response[0]!.meta;
  if (result.symbol !== symbol || meta.symbol !== symbol || meta.fullExchangeName !== exchanges[meta.exchangeName]) {
    throw new MarketDataError('Independent closing-price verification identifies a different security');
  }
  const { start, end } = meta.currentTradingPeriod.regular;
  const timestamps = [start, end, meta.regularMarketTime];
  if (start >= end || meta.regularMarketTime < end || meta.regularMarketTime * 1000 > now.valueOf() ||
    timestamps.some((time) => marketQueryDate(new Date(time * 1000), marketTimezone) !== requestedDate)) {
    throw new MarketDataError('The requested market date does not have a verified completed regular session');
  }
  const expected = decimal(close);
  if (!expected || expected !== decimal(String(meta.regularMarketPrice))) {
    throw new MarketDataError('The source closing price does not match independent closing-price verification');
  }
  return { source: 'Yahoo Finance', url: url.toString(), checkedAt: now.toISOString(), meta };
}
