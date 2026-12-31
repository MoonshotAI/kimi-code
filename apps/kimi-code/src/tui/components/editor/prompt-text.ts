import type { PasteBurst } from '@moonshot-ai/pi-tui';
import type { TextArea } from '@moonshot-ai/pi-tui/dom';

import { PASTE_MARKER_RE } from './custom-editor';
import type { TextPoint } from './prompt-input';

const FOLDED_PASTE_LINES = 10;
const FOLDED_PASTE_CHARS = 1000;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface TextChange extends TextRange {
  readonly text: string;
}

export function pointAt(text: string, offset: number): TextPoint {
  const before = text.slice(0, offset);
  let line = 0;
  for (let newline = before.indexOf('\n'); newline !== -1; newline = before.indexOf('\n', newline + 1)) {
    line += 1;
  }
  return { line, col: before.length - 1 - before.lastIndexOf('\n') };
}

export function offsetOf(lines: readonly string[], { line, col }: TextPoint): number {
  return lines.slice(0, line).reduce((offset, before) => offset + before.length + 1, col);
}

export function cleanText(text: string): string {
  return text
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll('\t', '    ')
    .replaceAll(/(?!\n)\p{Cc}/gu, '');
}

export function foldedPasteLabel(text: string, id: number): string | undefined {
  const lines = text.split('\n').length;
  if (lines > FOLDED_PASTE_LINES) return `[paste #${String(id)} +${String(lines)} lines]`;
  if (text.length > FOLDED_PASTE_CHARS) return `[paste #${String(id)} ${String(text.length)} chars]`;
  return undefined;
}

export function textToPaste({ value, selectionStart }: TextArea, pasted: string): string {
  const text = cleanText(pasted);
  const followsWord = /\w/.test(value[selectionStart - 1] ?? '');
  return followsWord && /^[/~.]/.test(text) ? ` ${text}` : text;
}

export function backslashAtCaret({
  value,
  selectionStart,
  selectionEnd: end,
}: TextArea): TextRange | undefined {
  const start = end - 1;
  return selectionStart === end && value[start] === '\\' ? { start, end } : undefined;
}

export function newlineInsteadOfSubmit(
  area: TextArea,
  burst: PasteBurst | undefined,
): TextRange | undefined {
  const backslash = backslashAtCaret(area);
  if (backslash !== undefined) return backslash;
  if (burst?.shouldInsertNewlineInsteadOfSubmit(Date.now()) !== true) return undefined;
  burst.extendWindow(Date.now());
  return { start: area.selectionStart, end: area.selectionEnd };
}

export interface PasteLabel extends TextRange {
  readonly id: number;
}

export function findPasteLabels(text: string): PasteLabel[] {
  return Array.from(text.matchAll(PASTE_MARKER_RE), ({ 0: label, 1: id, index }) => ({
    id: Number(id),
    start: index,
    end: index + label.length,
  }));
}

export function changeBetween(
  before: string,
  after: string,
  units: readonly TextRange[],
): TextChange | undefined {
  if (before === after) return undefined;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const whole = [...graphemes.segment(before)].map(({ index, segment }) => ({
    start: index,
    end: index + segment.length,
  }));
  const changed = { start: head, end: before.length - tail };
  const { start, end } = widen(widen(changed, whole), units);
  return { start, end, text: after.slice(start, after.length - (before.length - end)) };
}

function widen(range: TextRange, units: readonly TextRange[]): TextRange {
  const cutBy = (offset: number): TextRange | undefined =>
    units.find((unit) => unit.start < offset && offset < unit.end);
  return {
    start: cutBy(range.start)?.start ?? range.start,
    end: cutBy(range.end)?.end ?? range.end,
  };
}
