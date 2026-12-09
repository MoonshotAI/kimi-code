import type { MarketQuote, MarketQuoteCandidate, MarketQuoteValidation, MarketSecurityBinding } from './marketCard';

const marketTableColumns = {
  securityCode: 'security_code',
  tradeDate: 'trade_date',
  close: 'close',
  currency: 'currency',
  unit: 'unit',
  adjustment: 'adjustment',
  actualSource: 'source',
} as const satisfies Record<Exclude<keyof MarketQuote, 'finalized'>, string>;

const marketTableFields = Object.keys(marketTableColumns) as (keyof typeof marketTableColumns)[];

function marketTableError(quote: MarketQuote): string | undefined {
  for (const field of marketTableFields) {
    const value = quote[field];
    if (/\p{Surrogate}/u.test(value)) return `Market quote ${field} contains invalid Unicode`;
    if (/^[\p{C}\p{White_Space}]*[=+\-@＝＋－＠\t\r\n]/u.test(value)) {
      return `Market quote ${field} has an unsafe spreadsheet formula prefix`;
    }
  }
}

export function validMarketDate(value: string): boolean {
  if (value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function validateMarketQuote(
  binding: MarketSecurityBinding,
  requestedDate: string,
  rows: readonly MarketQuoteCandidate[],
): MarketQuoteValidation {
  if (!validMarketDate(requestedDate)) return { kind: 'invalid', reason: 'Invalid requested date' };
  if (rows.length === 0) return { kind: 'empty' };
  const row = rows[0];
  if (rows.length !== 1 || !row) return { kind: 'invalid', reason: 'Expected exactly one market quote row' };

  for (const field of ['securityCode', 'currency', 'unit', 'adjustment', 'actualSource'] as const) {
    const value = row[field];
    if (typeof value !== 'string' || value.trim().length === 0 || value !== binding[field]) {
      return { kind: 'invalid', reason: `Market quote ${field} does not match the verified binding` };
    }
  }
  if (row.tradeDate !== requestedDate) return { kind: 'invalid', reason: 'Market quote trade date does not match the requested date' };
  const { close } = row;
  if (typeof close !== 'string' || !/^\d+(?:\.\d+)?$/u.test(close) || !/[1-9]/u.test(close)) {
    return { kind: 'invalid', reason: 'Market quote close must be a positive finite decimal' };
  }
  if (typeof row.finalized !== 'boolean' || !row.finalized) return { kind: 'invalid', reason: 'Market quote is not finalized' };
  for (const field of [...marketTableFields, 'finalized'] as const) {
    const evidence = row.evidence?.[field];
    if ((evidence?.kind !== 'record' && evidence?.kind !== 'verified-contract') ||
        typeof evidence.reference !== 'string' || evidence.reference.trim().length === 0) {
      return { kind: 'invalid', reason: `Missing verified market quote evidence for ${field}` };
    }
  }

  const quote: MarketQuote = {
    securityCode: binding.securityCode,
    tradeDate: row.tradeDate,
    close,
    currency: binding.currency,
    unit: binding.unit,
    adjustment: binding.adjustment,
    actualSource: binding.actualSource,
    finalized: true,
  };
  const reason = marketTableError(quote);
  if (reason) return { kind: 'invalid', reason };
  return { kind: 'success', quote };
}

export function marketQueryDate(now: Date, marketTimezone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: marketTimezone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find(({ type }) => type === 'year')?.value;
  const month = parts.find(({ type }) => type === 'month')?.value;
  const day = parts.find(({ type }) => type === 'day')?.value;
  if (!year || !month || !day) throw new RangeError('Unable to determine market query date');
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

export function serializeMarketTable(quote: MarketQuote): Uint8Array {
  const reason = marketTableError(quote);
  if (reason) throw new Error(reason);
  const header = marketTableFields.map((field) => marketTableColumns[field]).join(',');
  const row = marketTableFields.map((field) => {
    const value = quote[field];
    return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  }).join(',');
  return new TextEncoder().encode(`${header}\r\n${row}\r\n`);
}
