const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const PASSTHROUGH = new Set(['env', 'command', 'nice', 'nohup', 'time', 'timeout', 'stdbuf', 'sudo']);
const BUILTIN_PREFIX = /^(?:cd|export|set|source|\.|umask|ulimit)\b/;

export interface ShellCommandLabel {
  raw: string;
  display: string;
  program: string;
  argsPreview: string;
  cwd: string;
}

function visibleControlChars(text: string): string {
  return text.replace(CONTROL_CHARS, (ch) =>
    ch === '\u007f' ? '␡' : String.fromCharCode(0x2400 + ch.charCodeAt(0)),
  );
}

function basenameOf(bin: string): string {
  return bin.split(/[\\/]/).filter(Boolean).pop()?.replace(/\.exe$/i, '') ?? '';
}

function hasUnbalancedQuote(s: string): boolean {
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') {
      quote = c;
    }
  }
  return quote !== null;
}

function unwrapOuterQuotes(input: string): string {
  const t = input.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    const inner = t.slice(1, -1).trim();
    if (inner && !hasUnbalancedQuote(inner)) return inner;
  }
  return t;
}

function withoutShellWrapper(raw: string, depth = 0): string {
  const s = raw.trim();
  if (!s || depth > 3) return s;
  const unix = /^(?:"?(?:\/[\w./-]*\/)?(?:bash|sh|zsh|dash|ksh|fish)(?:\.exe)?"?)\s+(?:-[a-zA-Z]*c[a-zA-Z]*)\s+(?:"([\s\S]*)"|'([\s\S]*)'|(\S+))$/.exec(s);
  if (unix) {
    const inner = (unix[1] ?? unix[2] ?? unix[3] ?? '').trim();
    if (inner && !hasUnbalancedQuote(inner)) return withoutShellWrapper(inner, depth + 1);
    return s;
  }
  const cmd = /^(?:cmd(?:\.exe)?)\s+\/c\s+([\s\S]+)$/i.exec(s);
  const cmdScript = cmd?.[1];
  if (cmdScript?.trim() && !hasUnbalancedQuote(cmdScript)) return withoutShellWrapper(unwrapOuterQuotes(cmdScript), depth + 1);
  const pwsh = /^(?:powershell|pwsh)(?:\.exe)?\s+(?:-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\w+)\s+)*-(?:Command|c)\s+([\s\S]+)$/i.exec(s);
  const pwshScript = pwsh?.[1];
  if (pwshScript?.trim() && !hasUnbalancedQuote(pwshScript)) return withoutShellWrapper(unwrapOuterQuotes(pwshScript), depth + 1);
  return s;
}

function splitFirstChain(s: string): { head: string; sep: string | null; tail: string | null } {
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (c === '&' && s[i + 1] === '&') return { head: s.slice(0, i), sep: '&&', tail: s.slice(i + 2) };
      if (c === '|' && s[i + 1] === '|') return { head: s.slice(0, i), sep: '||', tail: s.slice(i + 2) };
      if (c === ';') return { head: s.slice(0, i), sep: ';', tail: s.slice(i + 1) };
      if (c === '|') return { head: s.slice(0, i), sep: '|', tail: s.slice(i + 1) };
    }
  }
  return { head: s, sep: null, tail: null };
}

function stripLeadingContext(cmd: string): { command: string; cwd: string } {
  let rest = cmd.trim();
  let cwd = '';
  for (let guard = 0; guard < 8; guard++) {
    const { head, sep, tail } = splitFirstChain(rest);
    if (!sep || !tail) break;
    const h = head.trim();
    const cd = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/.exec(h);
    if (cd) {
      cwd = cd[1] ?? cd[2] ?? cd[3] ?? '';
      rest = tail.trim();
      continue;
    }
    if (BUILTIN_PREFIX.test(h) || /^[A-Za-z_]\w*=\S+(?:\s+[A-Za-z_]\w*=\S+)*$/.test(h)) {
      rest = tail.trim();
      continue;
    }
    break;
  }
  rest = rest.replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S+)\s+)+(?=[A-Za-z_./~])/, '');
  return { command: rest, cwd };
}

function firstTokens(s: string, max = 12): { value: string; end: number }[] {
  const out: { value: string; end: number }[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) && out.length < max) out.push({ value: m[1] ?? m[2] ?? m[3] ?? '', end: re.lastIndex });
  return out;
}

export function parseShellCommandLabel(rawInput: string): ShellCommandLabel {
  const raw = rawInput.trim();
  let command = withoutShellWrapper(raw);
  let cwd = '';
  for (let pass = 0; pass < 3; pass++) {
    const stripped = stripLeadingContext(command);
    const unwrapped = withoutShellWrapper(stripped.command);
    if (stripped.cwd) cwd = stripped.cwd;
    if (unwrapped === command) break;
    command = unwrapped;
  }
  const display = visibleControlChars(command);
  const { head } = splitFirstChain(command);
  const trimmedHead = head.trim();
  const tokens = firstTokens(trimmedHead);
  const words = tokens.map((t) => t.value);
  let program = '';
  let compound = false;
  let programEnd = 0;

  if (/^(for|while|until|if|case)\b/.test(trimmedHead) || (/[;\n]/.test(command) && words.length > 10)) {
    program = 'shell';
    compound = true;
  } else {
    let idx = 0;
    while (idx < words.length && PASSTHROUGH.has(basenameOf(words[idx] ?? ''))) idx++;
    const bin = basenameOf(words[idx] ?? '');
    const sub = words[idx + 1] ?? '';
    const sub2 = words[idx + 2] ?? '';
    if ((bin === 'pnpm' || bin === 'yarn') && (sub === 'exec' || sub === 'dlx') && sub2) {
      program = basenameOf(sub2);
      programEnd = tokens[idx + 2]?.end ?? 0;
    } else if (bin === 'npx' && sub) {
      const progIdx = sub.startsWith('-') ? idx + 2 : idx + 1;
      program = basenameOf(words[progIdx] ?? '');
      programEnd = tokens[progIdx]?.end ?? 0;
    } else if ((bin === 'node' || bin === 'bun') && sub && !sub.startsWith('-') && /[\\/]/.test(sub)) {
      program = basenameOf(sub).replace(/\.(mjs|cjs|js|ts)$/i, '') || bin;
      programEnd = tokens[idx + 1]?.end ?? 0;
    } else {
      program = bin;
      programEnd = tokens[idx]?.end ?? 0;
    }
  }

  let argsPreview = '';
  if (!compound && display.length <= 56 && program && programEnd > 0) {
    argsPreview = display.slice(programEnd).trim();
    if (argsPreview.length > 44) argsPreview = `${argsPreview.slice(0, 43)}…`;
  }
  return { raw, display, program, argsPreview, cwd };
}
