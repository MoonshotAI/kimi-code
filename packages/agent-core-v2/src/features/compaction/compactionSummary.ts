import type { AssistantMessage } from '@moonshot-ai/core/llm/message';
import type { FinishInfo } from '@moonshot-ai/core/llm/response';

type ParsedCompactionSummary =
  | { readonly ok: true; readonly summary: string; readonly rawText: string }
  | { readonly ok: false; readonly reason: 'empty' | 'tool_calls' | 'malformed_summary' };

const lastClose = (text: string, from: number): number => {
  const idx = text.toLowerCase().lastIndexOf('</summary>');
  return idx >= from ? idx : -1;
};

export function parseCompactionSummary(message: AssistantMessage, finish: FinishInfo | undefined): ParsedCompactionSummary {
  if (message.toolCalls.length > 0 || finish?.finishReason === 'tool_calls') return { ok: false, reason: 'tool_calls' };
  const rawText = message.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('').trim();
  if (!rawText) return { ok: false, reason: 'empty' };
  const checkSlice = (start: number, end: number): ParsedCompactionSummary => {
    const summary = rawText.slice(start, end).trim();
    return summary ? { ok: true, summary, rawText } : { ok: false, reason: 'malformed_summary' };
  };
  const leading = /^<summary>\s*/i.exec(rawText);
  if (leading) {
    const end = lastClose(rawText, leading[0].length);
    return checkSlice(leading[0].length, end < 0 ? rawText.length : end);
  }
  const trailing = /<\/summary>$/i.exec(rawText);
  if (trailing) {
    const lineOpen = /(?:^|\r?\n)[ \t]*<summary>\s*/i.exec(rawText);
    if (lineOpen && lineOpen.index + lineOpen[0].length <= trailing.index) {
      return checkSlice(lineOpen.index + lineOpen[0].length, trailing.index);
    }
  }
  const open = /\r?\n<summary>[ \t]*(?:\r?\n|$)/i.exec(rawText);
  const fences = open ? rawText.slice(0, open.index).match(/^ {0,3}(?:```|~~~)/gm) : null;
  if (open && (!fences || fences.length % 2 === 0) && lastClose(rawText, open.index + open[0].length) < 0) {
    return checkSlice(open.index + open[0].length, rawText.length);
  }
  return { ok: true, summary: rawText, rawText };
}
