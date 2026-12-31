import { headerValue } from '#/llm/endpoint';

export function headersToRecord(headers: unknown): Record<string, string> | null {
  if (
    headers === null ||
    typeof headers !== 'object' ||
    typeof (headers as { forEach?: unknown }).forEach !== 'function'
  ) {
    return null;
  }
  const record: Record<string, string> = {};
  (headers as { forEach(callback: (value: string, key: string) => void): void }).forEach(
    (value, key) => {
      record[key] = value;
    },
  );
  return record;
}

export function requestIdFromHeader(
  name: string,
): (headers: Readonly<Record<string, string>>) => string | undefined {
  return (headers) => headerValue(headers, name);
}

const DELAY_SECONDS_RE = /^\d+(?:\.\d+)?$/;
const MONTHS: Readonly<Record<string, number>> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};
const IMF_FIXDATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s+(?:GMT|UTC)$/i;
const RFC850_DATE_RE =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s+(?:GMT|UTC)$/i;
const ASCTIME_DATE_RE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/i;

function toValidUtcMs(
  year: number,
  monthName: string,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number | null {
  const month = MONTHS[monthName.toLowerCase()];
  if (month === undefined || hour > 23 || minute > 59 || second > 59) return null;
  const timestamp = Date.UTC(year, month, day, hour, minute, second);
  if (!Number.isFinite(timestamp)) return null;
  const check = new Date(timestamp);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return timestamp;
}

function parseHttpDateMs(value: string): number | null {
  const imf = IMF_FIXDATE_RE.exec(value);
  if (imf !== null) {
    return toValidUtcMs(
      Number(imf[3]),
      imf[2]!,
      Number(imf[1]),
      Number(imf[4]),
      Number(imf[5]),
      Number(imf[6]),
    );
  }
  const rfc850 = RFC850_DATE_RE.exec(value);
  if (rfc850 !== null) {
    const yy = Number(rfc850[3]);
    const year = yy >= 70 ? 1900 + yy : 2000 + yy;
    return toValidUtcMs(
      year,
      rfc850[2]!,
      Number(rfc850[1]),
      Number(rfc850[4]),
      Number(rfc850[5]),
      Number(rfc850[6]),
    );
  }
  const asctime = ASCTIME_DATE_RE.exec(value);
  if (asctime !== null) {
    return toValidUtcMs(
      Number(asctime[6]),
      asctime[1]!,
      Number(asctime[2]),
      Number(asctime[3]),
      Number(asctime[4]),
      Number(asctime[5]),
    );
  }
  return null;
}

export function parseRetryAfterMs(headers: unknown): number | null {
  const raw =
    headers !== null && typeof headers === 'object'
      ? typeof (headers as { get?: unknown }).get === 'function'
        ? (headers as { get(name: string): string | null }).get('retry-after')
        : headerValue(headers as Readonly<Record<string, string>>, 'retry-after')
      : null;
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (DELAY_SECONDS_RE.test(trimmed)) {
    const ms = Math.round(Number(trimmed) * 1000);
    return Number.isFinite(ms) ? ms : null;
  }
  const timestamp = parseHttpDateMs(trimmed);
  if (timestamp === null) return null;
  return Math.max(0, timestamp - Date.now());
}
