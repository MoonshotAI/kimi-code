const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

function maskFencedLines(source: string): { openStart: number; prose: string } {
  const lines = source.split('\n');
  const prose: string[] = [];
  let openChar = '';
  let openLen = 0;
  let openStart = -1;
  let offset = 0;
  for (const line of lines) {
    const match = FENCE_LINE.exec(line);
    if (openChar === '') {
      if (match !== null && !(match[2][0] === '`' && match[3].includes('`'))) {
        openChar = match[2][0];
        openLen = match[2].length;
        openStart = offset;
        prose.push(' '.repeat(line.length));
      } else {
        prose.push(line);
      }
    } else {
      prose.push(' '.repeat(line.length));
      if (match !== null && match[2][0] === openChar && match[2].length >= openLen && match[3].trim() === '') {
        openChar = '';
        openLen = 0;
        openStart = -1;
      }
    }
    offset += line.length + 1;
  }
  return { openStart, prose: prose.join('\n') };
}

function isBlankLineAfter(text: string, index: number): boolean {
  const next = text.indexOf('\n', index + 1);
  return text.slice(index + 1, next === -1 ? text.length : next).trim() === '';
}

function firstUnclosedInline(text: string): number {
  const stack: Array<{ index: number; char: string }> = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n') {
      if (isBlankLineAfter(text, i)) stack.length = 0;
      i += 1;
      continue;
    }
    if (ch === '`') {
      let runEnd = i;
      while (runEnd < n && text[runEnd] === '`') runEnd += 1;
      const runLen = runEnd - i;
      let close = -1;
      let k = runEnd;
      while (k < n) {
        if (text[k] === '`') {
          let l = k;
          while (l < n && text[l] === '`') l += 1;
          if (l - k === runLen) {
            close = l;
            break;
          }
          k = l;
        } else {
          k += 1;
        }
      }
      if (close === -1) return i;
      i = close;
      continue;
    }
    if (ch === '$') {
      if (i + 1 >= n || /\s/u.test(text[i + 1])) {
        i += 1;
        continue;
      }
      const lineEnd = text.indexOf('\n', i);
      const isLastLine = lineEnd === -1;
      const limit = isLastLine ? n : lineEnd;
      let close = -1;
      let k = i + 1;
      while (k < limit) {
        if (text[k] === '$' && text[k - 1] !== '\\' && !/\s/u.test(text[k - 1])) {
          close = k;
          break;
        }
        k += 1;
      }
      if (close !== -1) {
        i = close + 1;
        continue;
      }
      if (isLastLine) return i;
      i += 1;
      continue;
    }
    if (ch === '*' || ch === '_') {
      let runEnd = i;
      while (runEnd < n && text[runEnd] === ch) runEnd += 1;
      const before = i > 0 ? text[i - 1] : ' ';
      const after = runEnd < n ? text[runEnd] : ' ';
      const beforeSpace = /\s/u.test(before);
      const afterSpace = /\s/u.test(after);
      const beforePunct = /[\p{P}\p{S}]/u.test(before);
      const afterPunct = /[\p{P}\p{S}]/u.test(after);
      const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
      const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
      let canOpen: boolean;
      let canClose: boolean;
      if (ch === '_') {
        canOpen = leftFlanking && (!rightFlanking || beforePunct);
        canClose = rightFlanking && (!leftFlanking || afterPunct);
      } else {
        canOpen = leftFlanking;
        canClose = rightFlanking;
      }
      let closed = false;
      if (canClose) {
        for (let s = stack.length - 1; s >= 0; s -= 1) {
          if (stack[s].char === ch) {
            stack.splice(s, 1);
            closed = true;
            break;
          }
        }
      }
      if (!closed) {
        const atTail = runEnd >= n;
        const tailCanOpen = atTail && !beforeSpace && (ch === '*' || !/[\p{L}\p{N}]/u.test(before));
        if (canOpen || tailCanOpen) stack.push({ index: i, char: ch });
      }
      i = runEnd;
      continue;
    }
    i += 1;
  }
  return stack.length === 0 ? -1 : stack[0].index;
}

export function streamSafeMarkdown(source: string): string {
  const { openStart, prose } = maskFencedLines(source);
  if (openStart !== -1) return source.slice(0, openStart);
  const inline = firstUnclosedInline(prose);
  return inline === -1 ? source : source.slice(0, inline);
}
