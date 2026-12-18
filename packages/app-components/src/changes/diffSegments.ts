export interface DiffTextSegment {
  text: string;
  color?: string;
  marked: boolean;
}

export function buildLineSegments(
  text: string,
  tokens: readonly { content: string; color?: string }[] | null | undefined,
  marks: readonly (readonly [number, number])[] | undefined,
): DiffTextSegment[] {
  const source = tokens && tokens.length > 0
    ? tokens.map((token) => ({ content: token.content, color: token.color }))
    : [{ content: text, color: undefined }];
  if (!marks || marks.length === 0) {
    return source.map((seg) => ({ text: seg.content, color: seg.color, marked: false }));
  }

  const out: DiffTextSegment[] = [];
  let offset = 0;
  for (const seg of source) {
    const segStart = offset;
    const segEnd = offset + seg.content.length;
    offset = segEnd;
    let cursor = segStart;
    for (const [markStart, markEnd] of marks) {
      if (markEnd <= cursor) continue;
      if (markStart >= segEnd) break;
      const plainEnd = Math.min(segEnd, markStart);
      if (plainEnd > cursor) {
        out.push({ text: seg.content.slice(cursor - segStart, plainEnd - segStart), color: seg.color, marked: false });
      }
      const hitStart = Math.max(cursor, markStart);
      const hitEnd = Math.min(segEnd, markEnd);
      if (hitEnd > hitStart) {
        out.push({ text: seg.content.slice(hitStart - segStart, hitEnd - segStart), color: seg.color, marked: true });
      }
      cursor = hitEnd;
    }
    if (cursor < segEnd) {
      out.push({ text: seg.content.slice(cursor - segStart), color: seg.color, marked: false });
    }
  }
  return out;
}
