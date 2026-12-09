export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median needs at least one value');
  if (!values.every(Number.isFinite)) throw new Error('median needs finite values');
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

export function ratio(value: number, baseline: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(baseline) || baseline <= 0) {
    throw new Error(`ratio needs finite values and a positive baseline, got ${value} / ${baseline}`);
  }
  return value / baseline;
}
