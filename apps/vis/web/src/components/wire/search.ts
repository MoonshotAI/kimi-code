import type { WireEntry } from '../../types';

/**
 * Lowercased JSON of every record, built once per wire instead of on every
 * keystroke: stringifying a whole session's records per character froze the
 * tab on large wires.
 */
export function buildWireSearchIndex(entries: readonly WireEntry[]): string[] {
  return entries.map((entry) => {
    try {
      return JSON.stringify(entry.data).toLowerCase();
    } catch {
      return '';
    }
  });
}

/** Filters `entries` against a needle using the prebuilt `searchIndex`. */
export function filterWireEntries(
  entries: readonly WireEntry[],
  searchIndex: readonly string[],
  search: string,
): WireEntry[] {
  if (search.length === 0) return [...entries];
  const needle = search.toLowerCase();
  const out: WireEntry[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (e === undefined) continue;
    if (e.data.type.toLowerCase().includes(needle)) {
      out.push(e);
      continue;
    }
    if ((searchIndex[i] ?? '').includes(needle)) out.push(e);
  }
  return out;
}
