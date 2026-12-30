
export interface ReadOutput {
  contents: string[];
  lineNumbers: number[];
}

const LINE_RE = /^(\d+)\t(.*)$/;

export function parseReadOutput(lines: string[]): ReadOutput | null {
  const rows = lines.at(-1) === '' ? lines.slice(0, -1) : lines;
  if (rows.length === 0) return null;
  const contents: string[] = [];
  const lineNumbers: number[] = [];
  for (const line of rows) {
    const m = LINE_RE.exec(line);
    if (!m) return null;
    lineNumbers.push(Number(m[1]));
    contents.push(m[2] ?? '');
  }
  return { contents, lineNumbers };
}

export interface ReadLineRange {
  startLine?: number;
  range: string;
}

/**
 * The lines of a partial read: the ones in its output once `lineNumbers` are known, else the ones it asked for.
 * They differ when the file ends earlier, and a negative `line_offset` counts from the end of the file.
 */
export function readLineRange(args: Record<string, unknown> | null, lineNumbers: readonly number[] = []): ReadLineRange {
  const offset = args?.line_offset;
  const count = args?.n_lines;
  if (typeof offset !== 'number' && typeof count !== 'number') return { range: '' };
  const startLine = lineNumbers[0] ?? (typeof offset === 'number' ? offset : 1);
  if (startLine < 1) return { range: '' };
  const endLine = lineNumbers.at(-1) ?? (typeof count === 'number' ? startLine + count - 1 : undefined);
  return { startLine, range: endLine === undefined || endLine === startLine ? `:${startLine}` : `:${startLine}-${endLine}` };
}
