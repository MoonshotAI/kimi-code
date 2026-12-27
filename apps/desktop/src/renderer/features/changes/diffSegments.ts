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
  const hasTokens = tokens !== null && tokens !== undefined && tokens.length > 0;
  if (!marks || marks.length === 0) {
    if (!hasTokens) return [{ text, color: undefined, marked: false }];
    const out: DiffTextSegment[] = new Array(tokens.length);
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      out[i] = { text: token.content, color: token.color, marked: false };
    }
    return out;
  }

  const source = hasTokens
    ? tokens
    : [{ content: text, color: undefined }];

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
