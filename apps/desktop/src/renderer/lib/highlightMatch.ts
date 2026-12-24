import { escapeRegExp } from '../core/lib/searchHighlight';

export interface HighlightMatchSegment {
  text: string;
  match: boolean;
}

export function splitSearchMatches(text: string, query: string): HighlightMatchSegment[] {
  const needle = query.trim();
  if (needle.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(escapeRegExp(needle), 'giu');
  const segments: HighlightMatchSegment[] = [];
  let cursor = 0;
  for (const hit of text.matchAll(pattern)) {
    if (hit.index > cursor) segments.push({ text: text.slice(cursor, hit.index), match: false });
    segments.push({ text: hit[0], match: true });
    cursor = hit.index + hit[0].length;
  }
  if (cursor < text.length || segments.length === 0) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}
