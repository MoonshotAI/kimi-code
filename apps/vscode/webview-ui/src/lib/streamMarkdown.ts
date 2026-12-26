const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

function maskFencedLines(source: string): string {
  const lines = source.split('\n');
  const prose: string[] = [];
  let openChar = '';
  let openLen = 0;
  for (const line of lines) {
    const match = FENCE_LINE.exec(line);
    if (openChar === '') {
      if (match !== null && !(match[2][0] === '`' && match[3].includes('`'))) {
        openChar = match[2][0];
        openLen = match[2].length;
        prose.push(' '.repeat(line.length));
      } else {
        prose.push(line);
      }
    } else {
      prose.push(' '.repeat(line.length));
      if (match !== null && match[2][0] === openChar && match[2].length >= openLen && match[3].trim() === '') {
        openChar = '';
        openLen = 0;
      }
    }
  }
  return prose.join('\n');
}

function isBlankLineAfter(text: string, index: number): boolean {
  const next = text.indexOf('\n', index + 1);
  return text.slice(index + 1, next === -1 ? text.length : next).trim() === '';
}

function findMathClose(text: string, fromIndex: number, runLen: number): number {
  const n = text.length;
  let k = fromIndex;
  while (k < n) {
    if (text[k] === '$') {
      let l = k;
      while (l < n && text[l] === '$') l += 1;
      const candidateRunLen = l - k;
      if (candidateRunLen === runLen && k > fromIndex) {
        return k;
      }
      k = l;
    } else {
      k += 1;
    }
  }
  return -1;
}

function firstUnclosedInline(text: string): number {
  const stack: Array<{ index: number; char: string; len: number }> = [];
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
      let runEnd = i;
      while (runEnd < n && text[runEnd] === '$') runEnd += 1;
      const runLen = runEnd - i;
      if (runEnd >= n || /\s/u.test(text[runEnd])) {
        i = runEnd;
        continue;
      }
      const close = findMathClose(text, runEnd, runLen);
      if (close !== -1) {
        i = close + runLen;
        continue;
      }
      return i;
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
      let runLen = runEnd - i;
      let closed = false;
      if (canClose) {
        for (let s = stack.length - 1; s >= 0; s -= 1) {
          const entry = stack[s];
          if (entry.char === ch) {
            const consumed = Math.min(runLen, entry.len);
            entry.len -= consumed;
            runLen -= consumed;
            if (entry.len === 0) stack.splice(s, 1);
            if (runLen === 0) {
              closed = true;
              break;
            }
          }
        }
      }
      if (!closed && runLen > 0) {
        const atTail = runEnd >= n;
        const tailCanOpen = atTail && !beforeSpace && (ch === '*' || !/[\p{L}\p{N}]/u.test(before));
        if (canOpen || tailCanOpen) stack.push({ index: i, char: ch, len: runLen });
      }
      i = runEnd;
      continue;
    }
    i += 1;
  }
  return stack.length === 0 ? -1 : stack[0].index;
}

export function streamSafeMarkdown(source: string): string {
  const prose = maskFencedLines(source);
  const inline = firstUnclosedInline(prose);
  return inline === -1 ? source : source.slice(0, inline);
}
