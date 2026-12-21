const MAX_SUMMARY_LENGTH = 120;
const SHORT_LEAD_LENGTH = 6;

const LEADING_MARKER = /^(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+[.)])\s+)/;
const LEADING_BOLD = /^(?:\*\*|__)(.+?)(?:\*\*|__)(?:\s*[:：]\s*|$)/;
const SENTENCE_END = /[。！？!?]|\.(?=\s+[A-Z0-9"'(\u4e00-\u9fff]|$)/g;

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,，。:：;!?！？]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstSentences(line: string): string {
  const ends: number[] = [];
  SENTENCE_END.lastIndex = 0;
  for (let match = SENTENCE_END.exec(line); match !== null; match = SENTENCE_END.exec(line)) {
    ends.push(match.index + match[0].length);
  }
  if (ends.length === 0) return line;
  const first = line.slice(0, ends[0]!).trim();
  if (first.length >= SHORT_LEAD_LENGTH || ends.length < 2) return first;
  return line.slice(0, ends[1]!).trim();
}

export function summarizeThinking(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return '';

  let line = firstLine;
  while (LEADING_MARKER.test(line)) line = line.replace(LEADING_MARKER, '').trim();
  if (!line) return '';

  const bold = LEADING_BOLD.exec(line);
  const candidate = bold?.[1] ? stripInlineMarkdown(bold[1]) : firstSentences(stripInlineMarkdown(line));
  if (!candidate) return '';
  return candidate.length > MAX_SUMMARY_LENGTH ? `${candidate.slice(0, MAX_SUMMARY_LENGTH).trimEnd()}…` : candidate;
}
