export function pickHeader(headers: Record<string, unknown>, name: string): string | undefined {
  const v = headers[name];
  if (v === undefined) return undefined;
  return Array.isArray(v) ? (v[0] as string | undefined) : (v as string);
}

const DIGITS = /^\d+$/;

export function parseRangeHeader(
  raw: string | undefined,
  size: number,
): { start: number; end: number; length: number } | null {
  if (raw === undefined) return null;
  const header = raw.trim();
  if (!/^bytes=/i.test(header)) return null;
  const spec = header.slice('bytes='.length);
  if (spec.includes(',')) return null;
  const dash = spec.indexOf('-');
  if (dash < 0) return null;
  const leftRaw = spec.slice(0, dash);
  const rightRaw = spec.slice(dash + 1);
  if (leftRaw === '' && rightRaw === '') return null;
  if (leftRaw !== '' && !DIGITS.test(leftRaw)) return null;
  if (rightRaw !== '' && !DIGITS.test(rightRaw)) return null;
  let start: number;
  let end: number;
  if (leftRaw === '') {
    const suffix = Number(rightRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    const a = Number(leftRaw);
    if (!Number.isSafeInteger(a) || a < 0) return null;
    start = a;
    if (rightRaw === '') {
      end = size - 1;
    } else {
      const b = Number(rightRaw);
      if (!Number.isSafeInteger(b) || b < a) return null;
      end = Math.min(b, size - 1);
    }
  }
  if (start >= size || start > end) return null;
  return { start, end, length: end - start + 1 };
}
