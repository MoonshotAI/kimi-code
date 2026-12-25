import { normalize, resolve } from 'pathe';

import { canonicalPath, isSameOrInsidePath } from './projectPaths';

export interface ShellScope {
  readonly cwd: string;
  readonly osHomeDir: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface ShellPath {
  readonly pattern: string;
  readonly written: boolean;
  readonly recursive: boolean;
}

export interface ShellReading {
  readonly text: string;
  readonly paths: readonly ShellPath[];
  readonly unanchored: readonly string[];
}

const ANY = '\u0001';
const ANY_SEGMENTS = `${ANY}${ANY}`;
const MAX_DEPTH = 4;
const WRITES_EVERY_ARGUMENT: ReadonlySet<string> = new Set([
  'rm', 'rmdir', 'unlink', 'mv', 'tee', 'touch', 'truncate', 'mkdir', 'chmod', 'chown', 'chflags',
  'shred', 'trash', 'patch', 'ed', 'ex', 'vi', 'vim', 'nano',
]);
const WRITES_LAST_ARGUMENT: ReadonlySet<string> = new Set(['cp', 'install', 'ln', 'rsync', 'scp', 'ditto', 'link']);
const EDITS_IN_PLACE: ReadonlySet<string> = new Set(['sed', 'gsed', 'perl', 'ruby', 'awk', 'gawk']);
const REACHES_BELOW: ReadonlySet<string> = new Set([
  'rm', 'mv', 'cp', 'rsync', 'scp', 'ditto', 'tar', 'zip', 'unzip', 'find', 'fd', 'fdfind', 'rg', 'ag', 'ack',
  'tree', 'du', 'ln', 'chmod', 'chown', 'chflags', 'trash', 'mount',
]);
const WALKS_FOLDER_WITHOUT: ReadonlyMap<string, number> = new Map([
  ['rg', 1], ['ag', 1], ['ack', 1], ['fd', 1], ['fdfind', 1], ['find', 0], ['tree', 0], ['du', 0], ['ls', 0], ['grep', 1], ['egrep', 1], ['fgrep', 1],
]);
const RECURSIVE_WITH_FLAG: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'ls', 'dir', 'diff']);
const WRAPPERS: ReadonlySet<string> = new Set([
  'sudo', 'env', 'command', 'exec', 'nohup', 'time', 'xargs', 'nice', 'builtin', 'then', 'do', 'else', 'if', 'while', '!',
]);

interface Token {
  readonly kind: 'word' | 'end' | 'redirect';
  readonly text: string;
}

interface ReaderState {
  readonly env: Record<string, string>;
  readonly osHomeDir: string;
  readonly bases: string[];
  readonly paths: ShellPath[];
  readonly unanchored: string[];
}

export function readShellPaths(command: string, scope: ShellScope): ShellReading {
  const state: ReaderState = {
    env: { ...scope.env, HOME: scope.osHomeDir, PWD: scope.cwd },
    osHomeDir: scope.osHomeDir,
    bases: [normalize(scope.cwd)],
    paths: [],
    unanchored: [],
  };
  readCommands(command, state, 0);
  return { text: command, paths: state.paths, unanchored: state.unanchored };
}

export async function shellReaches(
  reading: ShellReading,
  dir: string,
  opts: { readonly except?: readonly string[]; readonly writesOnly?: boolean; readonly named?: boolean } = {},
): Promise<boolean> {
  const except = opts.except ?? [];
  const forms = [...new Set([normalize(dir), await canonicalPath(dir)])];
  if (except.length === 0 && opts.writesOnly !== true && forms.some((form) => containsLiteral(reading.text, form))) {
    return true;
  }
  if (opts.named === true && reading.unanchored.some((word) => endsInto(word, dir))) return true;
  for (const path of reading.paths) {
    if (opts.writesOnly === true && !path.written) continue;
    const pattern = await canonicalPattern(path.pattern);
    for (const candidate of new Set([path.pattern, pattern])) {
      const place = forms.map((form) => compare(candidate, form));
      if (place.includes('inside')) {
        const fixed = fixedPart(candidate);
        if (except.some((kept) => isSameOrInsidePath(fixed, kept))) continue;
        return true;
      }
      if (path.recursive && place.includes('above')) return true;
    }
  }
  return false;
}

function readCommands(text: string, state: ReaderState, depth: number): void {
  if (depth > MAX_DEPTH) return;
  let words: string[] = [];
  let redirected: string[] = [];
  let afterRedirect: string | undefined;
  for (const token of [...tokens(text, state, depth), { kind: 'end', text: '' } as const]) {
    if (token.kind === 'redirect') {
      afterRedirect = token.text;
      continue;
    }
    if (token.kind === 'word') {
      if (afterRedirect === undefined) words.push(token.text);
      else if (afterRedirect.includes('>')) redirected.push(token.text);
      else words.push(token.text);
      afterRedirect = undefined;
      continue;
    }
    readCommand(words, redirected, state, depth);
    words = [];
    redirected = [];
    afterRedirect = undefined;
  }
}

function readCommand(
  words: readonly string[],
  redirected: readonly string[],
  state: ReaderState,
  depth: number,
): void {
  let start = 0;
  for (; start < words.length; start += 1) {
    const word = words[start]!;
    const assignment = /^([A-Za-z_]\w*)=(.*)$/s.exec(word);
    if (assignment !== null) state.env[assignment[1]!] = expandHome(assignment[2]!, state);
    else if (!WRAPPERS.has(word)) break;
  }
  const name = (words[start] ?? '').split('/').at(-1)!;
  const args = words.slice(start + 1);
  if (name === 'export' || name === 'declare' || name === 'local' || name === 'readonly') {
    for (const word of args) {
      const assignment = /^([A-Za-z_]\w*)=(.*)$/s.exec(word);
      if (assignment !== null) state.env[assignment[1]!] = expandHome(assignment[2]!, state);
    }
  }
  const flags = args.filter((word) => word.startsWith('-'));
  const operands = args.filter((word) => !word.startsWith('-'));
  const recursive =
    REACHES_BELOW.has(name) ||
    (RECURSIVE_WITH_FLAG.has(name) && flags.some((flag) => /^-[A-Za-z]*[rR]|^--(?:dereference-)?recursive/.test(flag)));
  const writesAll =
    WRITES_EVERY_ARGUMENT.has(name) ||
    (EDITS_IN_PLACE.has(name) && flags.some((flag) => /^-[A-Za-z]*i|^--in-place/.test(flag)));

  for (const [index, word] of words.entries()) {
    const isTarget = index > start;
    const written =
      (isTarget && writesAll) ||
      (isTarget && WRITES_LAST_ARGUMENT.has(name) && (word === operands.at(-1) || flags.includes('-t'))) ||
      (name === 'dd' && word.startsWith('of='));
    addWord(word, { written, recursive }, state);
    if (/[\s;|&<>()'"`]/.test(word)) readCommands(word, state, depth + 1);
  }
  for (const word of redirected) addWord(word, { written: true, recursive: false }, state);
  if (recursive && operands.length <= (WALKS_FOLDER_WITHOUT.get(name) ?? -1)) {
    for (const base of state.bases) state.paths.push({ pattern: base, written: false, recursive: true });
  }
  if (name === 'cd' || name === 'pushd' || name === 'chdir') {
    const target = operands[0] ?? state.osHomeDir;
    state.bases.push(...state.bases.map((base) => toPattern(base, expandHome(target, state))));
  }
  for (const [index, word] of args.entries()) {
    if (word !== '-C' && word !== '--directory') continue;
    const target = args[index + 1];
    if (target !== undefined) {
      state.bases.push(...state.bases.map((base) => toPattern(base, expandHome(target, state))));
    }
  }
}

function addWord(
  word: string,
  use: { readonly written: boolean; readonly recursive: boolean },
  state: ReaderState,
): void {
  const parts = new Set([word, ...word.split(/[=:,]/)]);
  const attached = /^-[^/~]*([/~].*)$/s.exec(word);
  if (attached !== null) parts.add(attached[1]!);
  for (const part of parts) {
    if (part.length === 0 || part.startsWith('-')) continue;
    const expanded = expandHome(part, state);
    if (expanded.startsWith(ANY_SEGMENTS)) {
      if (expanded !== ANY_SEGMENTS) state.unanchored.push(expanded);
      continue;
    }
    for (const alternative of braces(expanded)) {
      for (const base of new Set(state.bases)) {
        state.paths.push({ pattern: toPattern(base, alternative), ...use });
      }
    }
  }
}

function toPattern(base: string, path: string): string {
  return resolve(base, path);
}

function expandHome(word: string, state: ReaderState): string {
  return word === '~' || word.startsWith('~/') ? `${state.osHomeDir}${word.slice(1)}` : word;
}

function braces(word: string, depth = 0): readonly string[] {
  const match = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(word);
  if (match === null || depth > 4) return [word];
  return match[2]!.split(',').flatMap((choice) => braces(`${match[1]!}${choice}${match[3]!}`, depth + 1));
}

function tokens(text: string, state: ReaderState, depth: number): Token[] {
  const out: Token[] = [];
  let word: string | undefined;
  const endWord = (): void => {
    if (word !== undefined) out.push({ kind: 'word', text: word });
    word = undefined;
  };
  const end = (): void => {
    endWord();
    out.push({ kind: 'end', text: '' });
  };
  let index = 0;
  const readVariable = (): string => {
    const next = text[index + 1];
    if (next === '(') {
      const close = closing(text, index + 1);
      readCommands(text.slice(index + 2, close), state, depth + 1);
      index = close + 1;
      return ANY_SEGMENTS;
    }
    if (next === '{') {
      const close = text.indexOf('}', index);
      const name = text.slice(index + 2, close === -1 ? undefined : close);
      index = close === -1 ? text.length : close + 1;
      return state.env[name] ?? ANY_SEGMENTS;
    }
    if (next === "'") {
      index += 1;
      return '';
    }
    const name = /^\w+/.exec(text.slice(index + 1))?.[0];
    index += 1 + (name?.length ?? (next === undefined ? 0 : 1));
    return name === undefined ? ANY_SEGMENTS : (assigned(out, name) ?? state.env[name] ?? ANY_SEGMENTS);
  };
  const readBacktick = (): string => {
    const close = text.indexOf('`', index + 1);
    readCommands(text.slice(index + 1, close === -1 ? undefined : close), state, depth + 1);
    index = close === -1 ? text.length : close + 1;
    return ANY_SEGMENTS;
  };
  while (index < text.length) {
    const char = text[index]!;
    if (char === '\\') {
      if (text[index + 1] !== '\n') word = (word ?? '') + (text[index + 1] ?? '');
      index += 2;
    } else if (char === "'") {
      const close = text.indexOf("'", index + 1);
      word = (word ?? '') + text.slice(index + 1, close === -1 ? undefined : close);
      index = close === -1 ? text.length : close + 1;
    } else if (char === '"') {
      index += 1;
      word ??= '';
      while (index < text.length && text[index] !== '"') {
        if (text[index] === '\\') {
          word += text[index + 1] ?? '';
          index += 2;
        } else if (text[index] === '$') word += readVariable();
        else if (text[index] === '`') word += readBacktick();
        else {
          word += text[index]!;
          index += 1;
        }
      }
      index += 1;
    } else if (char === '$') {
      word = (word ?? '') + readVariable();
    } else if (char === '`') {
      word = (word ?? '') + readBacktick();
    } else if (char === '<' || char === '>') {
      const operator = /^[<>&|]+/.exec(text.slice(index))![0];
      endWord();
      out.push({ kind: 'redirect', text: operator });
      index += operator.length;
    } else if (/[;|&()\n]/.test(char)) {
      end();
      index += 1;
    } else if (/\s/.test(char)) {
      endWord();
      index += 1;
    } else {
      word = (word ?? '') + (char === '*' || char === '?' ? (char === '*' ? ANY : '?') : char);
      index += 1;
    }
  }
  endWord();
  return out;
}

function assigned(read: readonly Token[], name: string): string | undefined {
  const prefix = `${name}=`;
  return read.findLast((token) => token.kind === 'word' && token.text.startsWith(prefix))?.text.slice(prefix.length);
}

function closing(text: string, open: number): number {
  let level = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') level += 1;
    else if (text[index] === ')') {
      level -= 1;
      if (level === 0) return index;
    }
  }
  return text.length;
}

function fixedPart(pattern: string): string {
  const segments = pattern.split('/');
  const first = segments.findIndex(isGlob);
  return first === -1 ? pattern : segments.slice(0, first).join('/') || '/';
}

async function canonicalPattern(pattern: string): Promise<string> {
  const fixed = fixedPart(pattern);
  return `${await canonicalPath(fixed)}${pattern.slice(fixed.length)}`;
}

function compare(pattern: string, dir: string): 'inside' | 'above' | undefined {
  const wanted = pattern.toLowerCase().split('/').filter((part) => part.length > 0);
  const segments = dir.toLowerCase().split('/').filter((part) => part.length > 0);
  const walk = (at: number, depth: number): 'inside' | 'above' | undefined => {
    if (depth === segments.length) return 'inside';
    if (at === wanted.length) return 'above';
    const segment = wanted[at]!;
    if (segment.includes(ANY_SEGMENTS)) {
      for (let next = depth; next <= segments.length; next += 1) {
        if (walk(at + 1, next) === 'inside') return 'inside';
      }
      return undefined;
    }
    return matchesSegment(segment, segments[depth]!) ? walk(at + 1, depth + 1) : undefined;
  };
  return walk(0, 0);
}

function endsInto(word: string, dir: string): boolean {
  const name = dir.toLowerCase().split('/').at(-1)!;
  return word
    .toLowerCase()
    .split('/')
    .some((segment) => segment.replaceAll(/[\u0001*?]|\[[^\]]*\]/g, '').length > 2 && matchesSegment(segment, name));
}

function isGlob(segment: string): boolean {
  return segment.includes(ANY) || /[?[*]/.test(segment);
}

function matchesSegment(pattern: string, segment: string): boolean {
  if (!isGlob(pattern)) return pattern === segment;
  const source = pattern
    .split(/(\u0001+|\*|\?|\[[^\]]*\])/)
    .map((part) => {
      if (part.startsWith(ANY) || part === '*') return '.*';
      if (part === '?') return '.';
      if (/^\[[^\]]+\]$/.test(part)) return `[${part.slice(1, -1).replace(/^!/, '^').replaceAll('\\', '\\\\')}]`;
      return part.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
    })
    .join('');
  try {
    return new RegExp(`^${source}$`, 's').test(segment);
  } catch {
    return true;
  }
}

function containsLiteral(text: string, dir: string): boolean {
  const escaped = dir.toLowerCase().replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const literal = new RegExp(`${escaped}(?![\\w.-])`);
  const unquoted = text.replaceAll(/["']/g, '').toLowerCase();
  return [unquoted.replaceAll('\\', ''), unquoted.replaceAll('\\', '/')].some((reading) =>
    literal.test(reading.replaceAll(/\/(?:\.?\/)+/g, '/')),
  );
}
