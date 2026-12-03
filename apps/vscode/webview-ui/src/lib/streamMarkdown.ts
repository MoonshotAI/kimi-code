function openFenceStartIndex(source: string): number {
  const fence = /^(?:\s{0,3})(`{3,}|~{3,}).*$/;
  let open = '';
  let lineStart = -1;
  let offset = 0;
  for (const line of source.split('\n')) {
    const match = fence.exec(line);
    if (match) {
      const marker = match[1];
      if (open === '') {
        open = marker;
        lineStart = offset;
      } else if (line.trimStart().startsWith(marker)) {
        open = '';
        lineStart = -1;
      }
    }
    offset += line.length + 1;
  }
  return open !== '' ? lineStart : -1;
}

function unresolvedEmphasisIndex(text: string): number {
  const runs: Array<{ start: number; marker: string }> = [];
  const re = /(\*{1,3}|_{1,3})/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const marker = match[1];
    const last = runs[runs.length - 1];
    if (last && last.marker === marker) {
      runs.pop();
    } else {
      runs.push({ start: match.index, marker });
    }
  }
  return runs.length > 0 ? runs[runs.length - 1].start : -1;
}

function unresolvedMathIndex(text: string): number {
  const re = /(^|[^\\])\$/g;
  let count = 0;
  let index = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    count += 1;
    index = match.index + match[1].length;
  }
  return count % 2 === 1 ? index : -1;
}

export function streamSafeMarkdown(source: string): string {
  const fenceStart = openFenceStartIndex(source);
  if (fenceStart !== -1) {
    return source.slice(0, fenceStart);
  }

  const mathIndex = unresolvedMathIndex(source);
  if (mathIndex !== -1) {
    return source.slice(0, mathIndex);
  }

  const emphasisIndex = unresolvedEmphasisIndex(source);
  if (emphasisIndex !== -1) {
    return source.slice(0, emphasisIndex);
  }

  return source;
}
