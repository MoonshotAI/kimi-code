import { parsePartialArg } from './toolText';

export interface ShellCommandLabel {
  raw: string;
  display: string;
  program: string;
  argsPreview: string;
  cwd: string;
}

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const ENV_WRAPPER_PROGRAMS = new Set(['env', 'command', 'nice', 'nohup', 'time', 'timeout', 'stdbuf', 'sudo']);
const SHELL_BUILTIN_DIRECTIVES_RE = /^(?:cd|export|set|source|\.|umask|ulimit)\b/;
const LEADING_ENV_ASSIGNMENTS_RE = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S+)\s+)+(?=[A-Za-z_./~])/;
const ENV_ASSIGNMENT_LIST_RE = /^[A-Za-z_]\w*=\S+(?:\s+[A-Za-z_]\w*=\S+)*$/;
const SHELL_CONTROL_KEYWORD_RE = /^(?:for|while|until|if|case)\b/;

function escapeControlChars(text: string): string {
  return text.replace(CONTROL_CHARS_RE, (ch) => (ch === '\u007f' ? '␡' : String.fromCharCode(0x2400 + ch.charCodeAt(0))));
}

function hasUnclosedQuote(text: string): boolean {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    }
  }
  return quote !== null;
}

function stripOuterQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner && !hasUnclosedQuote(inner)) return inner;
  }
  return trimmed;
}

function stripShellWrapper(text: string, depth = 0): string {
  const trimmed = text.trim();
  if (!trimmed || depth > 3) return trimmed;

  const posixMatch = /^(?:"?(?:\/[\w./-]*\/)?(?:bash|sh|zsh|dash|ksh|fish)(?:\.exe)?"?)\s+(?:-[a-zA-Z]*c[a-zA-Z]*)\s+(?:"([\s\S]*)"|'([\s\S]*)'|(\S+))$/.exec(trimmed);
  if (posixMatch) {
    const inner = (posixMatch[1] ?? posixMatch[2] ?? posixMatch[3] ?? '').trim();
    if (inner && !hasUnclosedQuote(inner)) return stripShellWrapper(inner, depth + 1);
    return trimmed;
  }

  const cmdInner = /^(?:cmd(?:\.exe)?)\s+\/c\s+([\s\S]+)$/i.exec(trimmed)?.[1];
  if (cmdInner?.trim() && !hasUnclosedQuote(cmdInner)) {
    return stripShellWrapper(stripOuterQuotes(cmdInner), depth + 1);
  }

  const psPrefix = /^(?:powershell|pwsh)(?:\.exe)?\s+([\s\S]+)$/i.exec(trimmed);
  if (psPrefix?.[1]) {
    const flagsMatch = /^(?:-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\w+)\s+)*-(?:Command|c)\s+([\s\S]+)$/i.exec(psPrefix[1]);
    const inner = flagsMatch?.[1];
    if (inner?.trim() && !hasUnclosedQuote(inner)) {
      return stripShellWrapper(stripOuterQuotes(inner), depth + 1);
    }
  }
  return trimmed;
}

function splitFirstSeparator(text: string): { head: string; sep: string | null; tail: string | null } {
  let quote: string | null = null;
  let parens = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') parens++;
    else if (ch === ')') parens = Math.max(0, parens - 1);
    else if (parens === 0) {
      if (ch === '&' && text[i + 1] === '&') return { head: text.slice(0, i), sep: '&&', tail: text.slice(i + 2) };
      if (ch === '|' && text[i + 1] === '|') return { head: text.slice(0, i), sep: '||', tail: text.slice(i + 2) };
      if (ch === ';') return { head: text.slice(0, i), sep: ';', tail: text.slice(i + 1) };
      if (ch === '|') return { head: text.slice(0, i), sep: '|', tail: text.slice(i + 1) };
    }
  }
  return { head: text, sep: null, tail: null };
}

function stripLeadingDirectives(text: string): { command: string; cwd: string } {
  let rest = text.trim();
  let cwd = '';
  for (let i = 0; i < 8; i++) {
    const { head, sep, tail } = splitFirstSeparator(rest);
    if (!sep || !tail) break;
    const segment = head.trim();
    const cdMatch = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/.exec(segment);
    if (cdMatch) {
      cwd = cdMatch[1] ?? cdMatch[2] ?? cdMatch[3] ?? '';
      rest = tail.trim();
      continue;
    }
    if (SHELL_BUILTIN_DIRECTIVES_RE.test(segment) || ENV_ASSIGNMENT_LIST_RE.test(segment)) {
      rest = tail.trim();
      continue;
    }
    break;
  }
  return { command: rest.replace(LEADING_ENV_ASSIGNMENTS_RE, ''), cwd };
}

function basenameOfExe(token: string): string {
  return token.split(/[\\/]/).filter(Boolean).pop()?.replace(/\.exe$/i, '') ?? '';
}

function tokenize(text: string, limit = 12): Array<{ value: string; end: number }> {
  const tokens: Array<{ value: string; end: number }> = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) && tokens.length < limit) {
    tokens.push({ value: match[1] ?? match[2] ?? match[3] ?? '', end: re.lastIndex });
  }
  return tokens;
}

export function parseShellCommandLabel(input: string): ShellCommandLabel {
  const raw = (input ?? '').trim();
  let current = stripShellWrapper(raw);
  let cwd = '';
  for (let i = 0; i < 3; i++) {
    const stripped = stripLeadingDirectives(current);
    const next = stripShellWrapper(stripped.command);
    if (stripped.cwd) cwd = stripped.cwd;
    if (next === current) break;
    current = next;
  }

  const display = escapeControlChars(current);
  const { head } = splitFirstSeparator(display);
  const tokens = tokenize(head.trim());
  const values = tokens.map((t) => t.value);
  let program = '';
  let programEnd = 0;

  if (SHELL_CONTROL_KEYWORD_RE.test(head.trim()) || (/[;\n]/.test(display) && values.length > 10)) {
    program = 'shell';
  } else {
    let idx = 0;
    while (idx < values.length) {
      const v = values[idx] ?? '';
      if (!ENV_WRAPPER_PROGRAMS.has(v) && !/^[A-Za-z_]\w*=/.test(v)) break;
      idx++;
    }
    const first = basenameOfExe(values[idx] ?? '');
    const second = values[idx + 1] ?? '';
    const third = values[idx + 2] ?? '';
    if ((first === 'pnpm' || first === 'yarn') && (second === 'exec' || second === 'dlx') && third) {
      program = basenameOfExe(third);
      programEnd = tokens[idx + 2]?.end ?? 0;
    } else if (first === 'npx' && second) {
      const argIdx = second.startsWith('-') ? idx + 2 : idx + 1;
      program = basenameOfExe(values[argIdx] ?? '');
      programEnd = tokens[argIdx]?.end ?? 0;
    } else if ((first === 'node' || first === 'bun') && second && !second.startsWith('-') && /[\\/]/.test(second)) {
      program = basenameOfExe(second).replace(/\.(?:mjs|cjs|js|ts)$/i, '') || first;
      programEnd = tokens[idx + 1]?.end ?? 0;
    } else {
      program = first;
      programEnd = tokens[idx]?.end ?? 0;
    }
  }

  let argsPreview = '';
  if (program !== 'shell' && program && display.length <= 56 && programEnd > 0) {
    argsPreview = display.slice(programEnd).trim();
    if (argsPreview.length > 44) argsPreview = `${argsPreview.slice(0, 43)}…`;
  }

  return { raw, display, program, argsPreview, cwd };
}

export function bashCommandTextFromArg(arg: string): string {
  const data = parsePartialArg(arg);
  if (data) {
    for (const key of ['command', 'cmd', 'script', 'CommandLine']) {
      const v = data[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  const trimmed = (arg ?? '').trim();
  return trimmed.startsWith('{') ? '' : trimmed;
}

export function programFromShellCommand(input: string): string {
  return parseShellCommandLabel(input).program;
}

export function programFromBashArg(arg: string): string {
  return parseShellCommandLabel(bashCommandTextFromArg(arg)).program;
}

const BENIGN_EXIT_ONE_PROGRAMS = new Set(['diff', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'cmp', 'test', '[']);
const BENIGN_GIT_SUBCOMMANDS = new Set(['diff', 'grep', 'diff-files', 'diff-index', 'diff-tree']);
const EXIT_ONE_OUTPUT_RE = /(?:Command failed with exit code:\s*1\b|Process exited with code\s+1\b|Failed with exit code:\s*1\b)/i;
const BENIGN_BLOCKERS_RE = /(?:exit(?:ed)?(?:\s+with)?\s+code:?\s*(?!1\b)\d+|command not found|not a git repository|fatal:|syntax error|no such file or directory|permission denied)/i;

function gitSubcommand(command: string): string {
  const match = /(?:^|[\s;&|"'])git\s+([\s\S]*)$/.exec(command);
  if (!match) return '';
  const parts = (match[1] ?? '').trim().split(/\s+/);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined) continue;
    if (part === '-C' || part === '-c' || part === '--git-dir' || part === '--work-tree') {
      i++;
      continue;
    }
    if (!part.startsWith('-')) return part;
  }
  return '';
}

export function isBenignExitOne(command: string, output: readonly string[]): boolean {
  if (!command.trim()) return false;
  const text = output.join('\n');
  if (!EXIT_ONE_OUTPUT_RE.test(text) || BENIGN_BLOCKERS_RE.test(text)) return false;
  const parsed = parseShellCommandLabel(command);
  if (BENIGN_EXIT_ONE_PROGRAMS.has(parsed.program)) return true;
  return parsed.program === 'git' && BENIGN_GIT_SUBCOMMANDS.has(gitSubcommand(parsed.display));
}
