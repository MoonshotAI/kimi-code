import { describe, expect, expectTypeOf, it } from 'vitest';

import { parseMarketCsv } from '#/app/marketCards/marketCardCsv';
import { marketQueryDate, serializeMarketTable, validateMarketQuote } from '#/app/marketCards/marketCardData';
import type { MarketArtifact, MarketQuote, MarketQuoteCandidate, MarketRunCompletion, MarketSecurityBinding } from '#/app/marketCards/marketCard';

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

const binding: MarketSecurityBinding = {
  securityCode: 'DEMO.XY',
  marketTimezone: 'Asia/Shanghai',
  currency: 'CNY',
  unit: 'share',
  adjustment: 'unadjusted',
  adapterId: 'fixture-adapter',
  dataSourceName: 'Fixture datasource',
  actualSource: 'Demo, "Daily"',
};

const record = { kind: 'record', reference: 'example.test/fixture/row/1' } as const;
const contract = { kind: 'verified-contract', reference: 'example.test/fixture/contract/1' } as const;
const validRow: MarketQuoteCandidate = {
  securityCode: binding.securityCode,
  tradeDate: '2026-12-07',
  close: '128.40',
  currency: binding.currency,
  unit: binding.unit,
  adjustment: binding.adjustment,
  actualSource: binding.actualSource,
  finalized: true,
  evidence: {
    securityCode: record,
    tradeDate: record,
    close: record,
    currency: contract,
    unit: contract,
    adjustment: contract,
    actualSource: record,
    finalized: record,
  },
};

describe('parseMarketCsv', () => {
  it('reads all UTF-8 records including an initial BOM and multiline quoted fields', () => {
    expect(parseMarketCsv(bytes('\uFEFFcode,label,notes\r\nA,"中文, ""示例""","first\r\nsecond"\r\nB,,\r\n'))).toEqual([
      ['code', 'label', 'notes'],
      ['A', '中文, "示例"', 'first\r\nsecond'],
      ['B', '', ''],
    ]);
  });

  it('preserves an empty last field and the last row without a line ending', () => {
    expect(parseMarketCsv(bytes('a,b\nc,'))).toEqual([['a', 'b'], ['c', '']]);
    expect(parseMarketCsv(bytes('""'))).toEqual([['']]);
    expect(parseMarketCsv(bytes(''))).toEqual([]);
  });

  it('rejects malformed UTF-8', () => {
    expect(() => parseMarketCsv(Uint8Array.of(0x61, 0x2c, 0xc3, 0x28))).toThrow(/UTF-8/);
  });

  it.each([
    'a,"unfinished',
    'a,b"c',
    'a,"b"x',
    'a,b\rc,d',
    'a,b\nc',
  ])('rejects malformed CSV %j', (data) => {
    expect(() => parseMarketCsv(bytes(data))).toThrow(/CSV/);
  });
});

describe('validateMarketQuote', () => {
  it('returns exactly one verified close and keeps its decimal spelling', () => {
    expect(validateMarketQuote(binding, '2026-12-07', [validRow])).toEqual({
      kind: 'success',
      quote: {
        securityCode: 'DEMO.XY',
        tradeDate: '2026-12-07',
        close: '128.40',
        currency: 'CNY',
        unit: 'share',
        adjustment: 'unadjusted',
        actualSource: 'Demo, "Daily"',
        finalized: true,
      },
    });
    expect(validateMarketQuote(binding, '2026-12-08', [])).toEqual({ kind: 'empty' });
  });

  it('rejects stale rows and never picks a preferred row from multiple candidates', () => {
    expect(validateMarketQuote(binding, '2026-12-08', [validRow])).toMatchObject({ kind: 'invalid', reason: expect.stringMatching(/date/i) });
    expect(validateMarketQuote(binding, '2026-12-07', [validRow, validRow])).toMatchObject({ kind: 'invalid', reason: expect.stringMatching(/row/i) });
    expect(validateMarketQuote(binding, '2026-12-07', [{ ...validRow, securityCode: 'OTHER.XY' }, validRow])).toMatchObject({
      kind: 'invalid',
      reason: expect.stringMatching(/row/i),
    });
  });

  it.each<[Partial<MarketQuoteCandidate>, RegExp]>([
    [{ securityCode: 'OTHER.XY' }, /security/i],
    [{ currency: 'USD' }, /currency/i],
    [{ unit: 'lot' }, /unit/i],
    [{ adjustment: 'forward' }, /adjustment/i],
    [{ actualSource: 'Other source' }, /source/i],
    [{ close: '' }, /close/i],
    [{ close: null }, /close/i],
    [{ close: 'NaN' }, /close/i],
    [{ close: 'Infinity' }, /close/i],
    [{ close: '0.00' }, /close/i],
    [{ close: '-1.00' }, /close/i],
    [{ close: '1e2' }, /close/i],
    [{ finalized: false }, /finalized/i],
    [{ evidence: {} }, /evidence/i],
    [{ evidence: { ...validRow.evidence, finalized: { kind: 'record', reference: ' ' } } }, /evidence/i],
    [{ evidence: { ...validRow.evidence, close: null } }, /evidence/i],
  ])('rejects unverified candidate %j', (overrides, reason) => {
    expect(validateMarketQuote(binding, '2026-12-07', [{ ...validRow, ...overrides }])).toMatchObject({
      kind: 'invalid',
      reason: expect.stringMatching(reason),
    });
  });

  it.each(['2025-02-29', '2026-02-30', '2026-2-03', '2026-12-07\n'])('rejects invalid calendar date %j even if returned by the source', (tradeDate) => {
    expect(validateMarketQuote(binding, tradeDate, [{ ...validRow, tradeDate }])).toMatchObject({
      kind: 'invalid',
      reason: expect.stringMatching(/date/i),
    });
  });

  it('accepts leap day as a valid explicit date', () => {
    expect(validateMarketQuote(binding, '2028-02-29', [{ ...validRow, tradeDate: '2028-02-29' }])).toMatchObject({
      kind: 'success',
      quote: { tradeDate: '2028-02-29' },
    });
  });
});

describe('marketQueryDate', () => {
  it.each([
    ['2026-12-07T15:59:59Z', 'Asia/Shanghai', '2026-12-07'],
    ['2026-12-07T16:00:00Z', 'Asia/Shanghai', '2026-12-08'],
    ['2026-12-07T00:00:00Z', 'America/New_York', '2026-12-06'],
    ['2028-02-28T16:00:00Z', 'Asia/Shanghai', '2028-02-29'],
    ['2026-12-06T00:00:00Z', 'Asia/Shanghai', '2026-12-06'],
  ])('uses the calendar date for %s in %s', (instant, timezone, date) => {
    expect(marketQueryDate(new Date(instant), timezone)).toBe(date);
  });
});

describe('serializeMarketTable', () => {
  it('writes the canonical seven columns and preserves original CSV bytes', () => {
    const raw = bytes('\uFEFFfixture field\r\n"example, ""close"""\r\n');
    const original = raw.slice();
    expect(parseMarketCsv(raw)).toEqual([['fixture field'], ['example, "close"']]);
    const result = validateMarketQuote(binding, '2026-12-07', [validRow]);
    if (result.kind !== 'success') throw new Error('Expected a verified quote');

    expect(parseMarketCsv(serializeMarketTable(result.quote))).toEqual([
      ['security_code', 'trade_date', 'close', 'currency', 'unit', 'adjustment', 'source'],
      ['DEMO.XY', '2026-12-07', '128.40', 'CNY', 'share', 'unadjusted', 'Demo, "Daily"'],
    ]);
    expect(raw).toEqual(original);
  });

  it.each([
    { name: 'underflows to zero in binary64', close: `0.${'0'.repeat(323)}1` },
    { name: 'overflows to infinity in binary64', close: '9'.repeat(309) },
    { name: 'rounds in binary64', close: '9007199254740993.01' },
  ])('preserves the exact finite decimal that $name', ({ close }) => {
    const result = validateMarketQuote(binding, '2026-12-07', [{ ...validRow, close }]);
    expect(result).toMatchObject({ kind: 'success', quote: { close } });
    if (result.kind !== 'success') throw new Error('Expected a verified positive decimal');
    expect(parseMarketCsv(serializeMarketTable(result.quote))[1]?.[2]).toBe(close);
  });

  it.each(['Demo\uD800', 'Demo\uDC00'])('rejects source text with an isolated surrogate %j', (actualSource) => {
    expect(validateMarketQuote({ ...binding, actualSource }, '2026-12-07', [{ ...validRow, actualSource }])).toMatchObject({
      kind: 'invalid',
      reason: expect.stringMatching(/unicode/i),
    });
    const valid = validateMarketQuote(binding, '2026-12-07', [validRow]);
    if (valid.kind !== 'success') throw new Error('Expected a verified quote');
    expect(() => serializeMarketTable({ ...valid.quote, actualSource })).toThrow(/unicode/i);
  });

  it('round-trips supplementary characters in a verified source', () => {
    const actualSource = 'Demo, "数据📈"';
    const result = validateMarketQuote({ ...binding, actualSource }, '2026-12-07', [{ ...validRow, actualSource }]);
    expect(result).toMatchObject({ kind: 'success', quote: { actualSource } });
    if (result.kind !== 'success') throw new Error('Expected a verified quote');
    expect(parseMarketCsv(serializeMarketTable(result.quote))[1]?.[6]).toBe(actualSource);
  });

  it.each([
    ['securityCode', '=1+1'],
    ['actualSource', ' \uFEFF@SUM(1,2)'],
    ['actualSource', '\tDemo'],
    ['actualSource', '\rDemo'],
    ['actualSource', '\u200B\tDemo'],
    ['actualSource', '＋1+1'],
  ] as const)('rejects spreadsheet formula text in %s', (field, value) => {
    const unsafeBinding = { ...binding, [field]: value };
    const unsafeRow = { ...validRow, [field]: value };
    expect(validateMarketQuote(unsafeBinding, '2026-12-07', [unsafeRow])).toMatchObject({
      kind: 'invalid',
      reason: expect.stringMatching(/formula/i),
    });
    const valid = validateMarketQuote(binding, '2026-12-07', [validRow]);
    if (valid.kind !== 'success') throw new Error('Expected a verified quote');
    expect(() => serializeMarketTable({ ...valid.quote, [field]: value })).toThrow(/formula/i);
  });
});

describe('MarketRunCompletion', () => {
  it('permits existing failure evidence and requires reasons for failed runs', () => {
    type Run = Pick<MarketRunCompletion, 'runId' | 'finishedAt' | 'queryParameters'>;
    type InvalidRun = Run & { state: 'invalid'; error: string };
    expectTypeOf<InvalidRun & { artifacts: { raw: MarketArtifact; response: MarketArtifact } }>().toExtend<MarketRunCompletion>();
    expectTypeOf<InvalidRun & { artifacts: { response: MarketArtifact } }>().toExtend<MarketRunCompletion>();
    expectTypeOf<InvalidRun & { artifacts: { table: MarketArtifact } }>().not.toExtend<MarketRunCompletion>();
    expectTypeOf<InvalidRun & { quote: MarketQuote }>().not.toExtend<MarketRunCompletion>();
    expectTypeOf<Run & { state: 'invalid' }>().not.toExtend<MarketRunCompletion>();
    expectTypeOf<Run & { state: 'error' }>().not.toExtend<MarketRunCompletion>();
    expectTypeOf<Run & { state: 'interrupted' }>().not.toExtend<MarketRunCompletion>();
    expectTypeOf<Run & { state: 'empty' }>().toExtend<MarketRunCompletion>();
    expectTypeOf<Run & { state: 'success'; quote: MarketQuote; artifacts: { raw: MarketArtifact; table: MarketArtifact } }>().not.toExtend<MarketRunCompletion>();
  });
});
