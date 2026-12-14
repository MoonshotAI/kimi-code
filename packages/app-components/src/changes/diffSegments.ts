export interface DiffTextSegment {
  text: string;
  color?: string;
  marked: boolean;
}

export function buildLineSegments(
  text: string,
  tokens: readonly { content: string; color?: string }[] | null | undefined,
  mark: readonly [number, number] | undefined,
): DiffTextSegment[] {
  const source = tokens && tokens.length > 0
    ? tokens.map((token) => ({ content: token.content, color: token.color }))
    : [{ content: text, color: undefined }];
  if (!mark) return source.map((seg) => ({ text: seg.content, color: seg.color, marked: false }));

  const [markStart, markEnd] = mark;
  const out: DiffTextSegment[] = [];
  let offset = 0;
  for (const seg of source) {
    const segStart = offset;
    const segEnd = offset + seg.content.length;
    offset = segEnd;
    if (segEnd <= markStart || segStart >= markEnd) {
      out.push({ text: seg.content, color: seg.color, marked: false });
      continue;
    }
    const localStart = Math.max(0, markStart - segStart);
    const localEnd = Math.min(seg.content.length, markEnd - segStart);
    if (localStart > 0) out.push({ text: seg.content.slice(0, localStart), color: seg.color, marked: false });
    if (localEnd > localStart) out.push({ text: seg.content.slice(localStart, localEnd), color: seg.color, marked: true });
    if (localEnd < seg.content.length) out.push({ text: seg.content.slice(localEnd), color: seg.color, marked: false });
  }
  return out;
}
