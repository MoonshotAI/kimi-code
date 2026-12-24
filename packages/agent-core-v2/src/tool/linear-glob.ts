import picomatch from 'picomatch';

export interface LinearGlobOptions {
  readonly nocase?: boolean;
  readonly dot?: boolean;
  readonly nonegate?: boolean;
}

type CharPredicate = (code: number) => boolean;

type Assertion =
  | { readonly type: 'bol' }
  | { readonly type: 'eol' }
  | { readonly type: 'word' }
  | { readonly type: 'nonWord' }
  | { readonly type: 'lookahead'; readonly subIndex: number }
  | { readonly type: 'negLookahead'; readonly subIndex: number }
  | { readonly type: 'lookbehind'; readonly subIndex: number }
  | { readonly type: 'negLookbehind'; readonly subIndex: number };

type RegexAstNode =
  | { readonly kind: 'empty' }
  | { readonly kind: 'char'; readonly match: CharPredicate }
  | { readonly kind: 'assert'; readonly assertion: Assertion }
  | { readonly kind: 'seq'; readonly items: readonly RegexAstNode[] }
  | { readonly kind: 'alt'; readonly branches: readonly RegexAstNode[] }
  | {
      readonly kind: 'repeat';
      readonly child: RegexAstNode;
      readonly min: number;
      readonly max: number;
    };

interface AssertionEdge {
  readonly assertion: Assertion;
  readonly to: number;
}

interface CharEdge {
  readonly match: CharPredicate;
  readonly to: number;
}

interface Automaton {
  readonly stateCount: number;
  readonly start: number;
  readonly accept: number;
  readonly epsilons: readonly (readonly number[])[];
  readonly assertions: readonly (readonly AssertionEdge[])[];
  readonly charEdges: readonly (readonly CharEdge[])[];
  readonly revEpsilons: readonly (readonly number[])[];
  readonly revAssertions: readonly (readonly AssertionEdge[])[];
  readonly revCharEdges: readonly (readonly CharEdge[])[];
}

interface SubAutomatonEntry {
  readonly mode: 'ahead' | 'behind';
  readonly automaton: Automaton;
}

const MAX_COMPILED_GLOB_CACHE = 512;
const MAX_COUNTED_REPEAT = 64;
const COUNTED_QUANTIFIER_RE = /^\{(\d+)(?:,(\d*))?\}/;
const DECIMAL_ESCAPE_RE = /^\\([1-9]\d*)/;
const NONZERO_OCTAL_ESCAPE_RE = /^\\(?:[1-3][0-7]{2}|[1-7][0-7]?)/;
const ZERO_OCTAL_ESCAPE_RE = /^\\(?:0[0-3][0-7]{2}|0[0-7]{1,2}|0)/;
const HEX_ESCAPE_RE = /^\\x[0-9A-Fa-f]{2}/;
const UNICODE_ESCAPE_RE = /^\\u[0-9A-Fa-f]{4}/;
const CONTROL_ESCAPE_RE = /^\\c[A-Za-z]/;
const REGEX_ATOM_SPECIAL_RE = /[\\^$.*+?()[\]{}|/]/;

const compiledGlobCache = new Map<string, (value: string) => boolean>();

export function isLinearGlobMatch(
  value: string,
  pattern: string,
  options?: LinearGlobOptions,
): boolean {
  return compileLinearGlob(pattern, options)(value);
}

export function compileLinearGlob(
  pattern: string,
  options?: LinearGlobOptions,
): (value: string) => boolean {
  if (pattern === '') {
    throw new TypeError('Expected pattern to be a non-empty string');
  }
  const key = `${options?.nocase === true ? 'i' : ''}:${options?.dot === true ? 'd' : ''}:${options?.nonegate === true ? 'n' : ''}\0${pattern}`;
  const cached = compiledGlobCache.get(key);
  if (cached !== undefined) {
    compiledGlobCache.delete(key);
    compiledGlobCache.set(key, cached);
    return cached;
  }

  const regex = picomatch.makeRe(pattern, options);
  const sourceInfo = analyzeRegexSource(regex.source, regex.flags);
  const linearMatcher = tryCompileLinearRegex(
    regex,
    sourceInfo.totalCaptures,
    sourceInfo.hasNamedCaptures,
  );
  const safeFallback =
    linearMatcher === null && sourceInfo.isDeterministicFallback ? regex : undefined;

  const matcher = (value: string): boolean => {
    if (value === '') return false;
    if (value === pattern) return true;
    if (linearMatcher !== null) return linearMatcher(value);
    return safeFallback !== undefined ? safeFallback.test(value) : false;
  };

  if (compiledGlobCache.size >= MAX_COMPILED_GLOB_CACHE) {
    const oldest = compiledGlobCache.keys().next().value;
    if (oldest !== undefined) compiledGlobCache.delete(oldest);
  }
  compiledGlobCache.set(key, matcher);
  return matcher;
}

function tryCompileLinearRegex(
  regex: RegExp,
  totalCaptures: number,
  hasNamedCaptures: boolean,
): ((input: string) => boolean) | null {
  const source = regex.source;
  const flags = regex.flags;
  if (flags !== '' && flags !== 'i') return null;

  const subAutomata: SubAutomatonEntry[] = [];
  const parser = new RegexSourceParser(
    source,
    flags,
    totalCaptures,
    hasNamedCaptures,
    subAutomata,
  );
  const rootAst = parser.parseRoot();
  if (rootAst === null) return null;

  const rootAutomaton = buildAutomaton(rootAst);
  let maxStates = rootAutomaton.stateCount;
  for (const sub of subAutomata) {
    if (sub.automaton.stateCount > maxStates) maxStates = sub.automaton.stateCount;
  }

  return (input: string): boolean => {
    const scratch = createScratch(maxStates);
    const subTables: Uint8Array[] = [];
    for (const sub of subAutomata) {
      subTables.push(
        sub.mode === 'ahead'
          ? evaluateLookaheadTable(sub.automaton, input, subTables, scratch)
          : evaluateLookbehindTable(sub.automaton, input, subTables, scratch),
      );
    }
    return evaluateRootAutomaton(rootAutomaton, input, subTables, scratch);
  };
}

interface SimulationScratch {
  current: Int32Array;
  next: Int32Array;
  readonly visited: Uint32Array;
  stamp: number;
}

function createScratch(maxStates: number): SimulationScratch {
  return {
    current: new Int32Array(maxStates),
    next: new Int32Array(maxStates),
    visited: new Uint32Array(maxStates),
    stamp: 0,
  };
}

function expandClosure(
  scratch: SimulationScratch,
  currentLen: number,
  seedState: number,
  epsilons: readonly (readonly number[])[],
  assertions: readonly (readonly AssertionEdge[])[],
  input: string,
  pos: number,
  subTables: readonly Uint8Array[],
): number {
  scratch.stamp += 1;
  const stamp = scratch.stamp;
  const visited = scratch.visited;
  const current = scratch.current;
  let write = 0;

  for (let i = 0; i < currentLen; i++) {
    const state = current[i]!;
    if (visited[state] !== stamp) {
      visited[state] = stamp;
      current[write++] = state;
    }
  }
  if (visited[seedState] !== stamp) {
    visited[seedState] = stamp;
    current[write++] = seedState;
  }

  let read = 0;
  while (read < write) {
    const state = current[read++]!;
    for (const target of epsilons[state]!) {
      if (visited[target] !== stamp) {
        visited[target] = stamp;
        current[write++] = target;
      }
    }
    for (const edge of assertions[state]!) {
      if (
        visited[edge.to] !== stamp &&
        assertionHolds(edge.assertion, input, pos, subTables)
      ) {
        visited[edge.to] = stamp;
        current[write++] = edge.to;
      }
    }
  }
  return write;
}

function stepCharEdges(
  scratch: SimulationScratch,
  currentLen: number,
  charEdges: readonly (readonly CharEdge[])[],
  code: number,
): number {
  scratch.stamp += 1;
  const stamp = scratch.stamp;
  const visited = scratch.visited;
  const current = scratch.current;
  const next = scratch.next;
  let nextLen = 0;

  for (let i = 0; i < currentLen; i++) {
    const state = current[i]!;
    for (const edge of charEdges[state]!) {
      if (visited[edge.to] !== stamp && edge.match(code)) {
        visited[edge.to] = stamp;
        next[nextLen++] = edge.to;
      }
    }
  }

  scratch.current = next;
  scratch.next = current;
  return nextLen;
}

function evaluateLookaheadTable(
  automaton: Automaton,
  input: string,
  subTables: readonly Uint8Array[],
  scratch: SimulationScratch,
): Uint8Array {
  const table = new Uint8Array(input.length + 1);
  let currentLen = 0;
  for (let pos = input.length; pos >= 0; pos--) {
    currentLen = expandClosure(
      scratch,
      currentLen,
      automaton.accept,
      automaton.revEpsilons,
      automaton.revAssertions,
      input,
      pos,
      subTables,
    );
    if (scratch.visited[automaton.start] === scratch.stamp) {
      table[pos] = 1;
    }
    if (pos > 0) {
      currentLen = stepCharEdges(
        scratch,
        currentLen,
        automaton.revCharEdges,
        input.charCodeAt(pos - 1),
      );
    }
  }
  return table;
}

function runForwardAutomaton(
  automaton: Automaton,
  input: string,
  subTables: readonly Uint8Array[],
  scratch: SimulationScratch,
  onAcceptedAt: (pos: number) => boolean,
): boolean {
  let currentLen = 0;
  for (let pos = 0; pos <= input.length; pos++) {
    currentLen = expandClosure(
      scratch,
      currentLen,
      automaton.start,
      automaton.epsilons,
      automaton.assertions,
      input,
      pos,
      subTables,
    );
    if (scratch.visited[automaton.accept] === scratch.stamp && onAcceptedAt(pos)) {
      return true;
    }
    if (pos < input.length) {
      currentLen = stepCharEdges(
        scratch,
        currentLen,
        automaton.charEdges,
        input.charCodeAt(pos),
      );
    }
  }
  return false;
}

function evaluateLookbehindTable(
  automaton: Automaton,
  input: string,
  subTables: readonly Uint8Array[],
  scratch: SimulationScratch,
): Uint8Array {
  const table = new Uint8Array(input.length + 1);
  runForwardAutomaton(automaton, input, subTables, scratch, (pos) => {
    table[pos] = 1;
    return false;
  });
  return table;
}

function evaluateRootAutomaton(
  automaton: Automaton,
  input: string,
  subTables: readonly Uint8Array[],
  scratch: SimulationScratch,
): boolean {
  return runForwardAutomaton(automaton, input, subTables, scratch, () => true);
}

function assertionHolds(
  assertion: Assertion,
  input: string,
  pos: number,
  subTables: readonly Uint8Array[],
): boolean {
  switch (assertion.type) {
    case 'bol':
      return pos === 0;
    case 'eol':
      return pos === input.length;
    case 'word':
      return isAsciiWordAt(input, pos - 1) !== isAsciiWordAt(input, pos);
    case 'nonWord':
      return isAsciiWordAt(input, pos - 1) === isAsciiWordAt(input, pos);
    case 'lookahead':
    case 'lookbehind':
      return subTables[assertion.subIndex]?.[pos] === 1;
    case 'negLookahead':
    case 'negLookbehind':
      return subTables[assertion.subIndex]?.[pos] === 0;
  }
}

function isAsciiWordAt(input: string, index: number): boolean {
  if (index < 0 || index >= input.length) return false;
  const code = input.charCodeAt(index);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

interface Fragment {
  readonly start: number;
  readonly accept: number;
}

function buildAutomaton(root: RegexAstNode): Automaton {
  const epsilons: number[][] = [];
  const assertions: AssertionEdge[][] = [];
  const charEdges: CharEdge[][] = [];

  const addState = (): number => {
    const id = epsilons.length;
    epsilons.push([]);
    assertions.push([]);
    charEdges.push([]);
    return id;
  };

  const compile = (node: RegexAstNode): Fragment => {
    switch (node.kind) {
      case 'empty': {
        const state = addState();
        return { start: state, accept: state };
      }
      case 'char': {
        const start = addState();
        const accept = addState();
        charEdges[start]!.push({ match: node.match, to: accept });
        return { start, accept };
      }
      case 'assert': {
        const start = addState();
        const accept = addState();
        assertions[start]!.push({ assertion: node.assertion, to: accept });
        return { start, accept };
      }
      case 'seq': {
        if (node.items.length === 0) {
          const state = addState();
          return { start: state, accept: state };
        }
        let current = compile(node.items[0]!);
        for (let i = 1; i < node.items.length; i++) {
          const next = compile(node.items[i]!);
          epsilons[current.accept]!.push(next.start);
          current = { start: current.start, accept: next.accept };
        }
        return current;
      }
      case 'alt': {
        const start = addState();
        const accept = addState();
        for (const branch of node.branches) {
          const compiled = compile(branch);
          epsilons[start]!.push(compiled.start);
          epsilons[compiled.accept]!.push(accept);
        }
        return { start, accept };
      }
      case 'repeat':
        return compileRepeat(node.child, node.min, node.max);
    }
  };

  const compileOptional = (child: RegexAstNode): Fragment => {
    const start = addState();
    const accept = addState();
    const body = compile(child);
    epsilons[start]!.push(body.start, accept);
    epsilons[body.accept]!.push(accept);
    return { start, accept };
  };

  const compileStar = (child: RegexAstNode): Fragment => {
    const start = addState();
    const accept = addState();
    const body = compile(child);
    epsilons[start]!.push(body.start, accept);
    epsilons[body.accept]!.push(body.start, accept);
    return { start, accept };
  };

  const compilePlus = (child: RegexAstNode): Fragment => {
    const start = addState();
    const accept = addState();
    const body = compile(child);
    epsilons[start]!.push(body.start);
    epsilons[body.accept]!.push(body.start, accept);
    return { start, accept };
  };

  const compileRepeat = (child: RegexAstNode, min: number, max: number): Fragment => {
    if (max === 0) {
      const state = addState();
      return { start: state, accept: state };
    }
    if (min === 0 && max === 1) return compileOptional(child);
    if (min === 0 && max === Number.POSITIVE_INFINITY) return compileStar(child);
    if (min === 1 && max === Number.POSITIVE_INFINITY) return compilePlus(child);

    let chain: Fragment | undefined;
    const appendFragment = (next: Fragment): void => {
      if (chain === undefined) {
        chain = next;
      } else {
        epsilons[chain.accept]!.push(next.start);
        chain = { start: chain.start, accept: next.accept };
      }
    };

    for (let i = 0; i < min; i++) {
      appendFragment(compile(child));
    }
    if (max === Number.POSITIVE_INFINITY) {
      appendFragment(compileStar(child));
    } else {
      for (let i = min; i < max; i++) {
        appendFragment(compileOptional(child));
      }
    }
    if (chain !== undefined) return chain;
    const state = addState();
    return { start: state, accept: state };
  };

  const fragment = compile(root);
  const stateCount = epsilons.length;
  const revEpsilons: number[][] = Array.from({ length: stateCount }, () => []);
  const revAssertions: AssertionEdge[][] = Array.from({ length: stateCount }, () => []);
  const revCharEdges: CharEdge[][] = Array.from({ length: stateCount }, () => []);

  for (let from = 0; from < stateCount; from++) {
    for (const to of epsilons[from]!) {
      revEpsilons[to]!.push(from);
    }
    for (const edge of assertions[from]!) {
      revAssertions[edge.to]!.push({ assertion: edge.assertion, to: from });
    }
    for (const edge of charEdges[from]!) {
      revCharEdges[edge.to]!.push({ match: edge.match, to: from });
    }
  }

  return {
    stateCount,
    start: fragment.start,
    accept: fragment.accept,
    epsilons,
    assertions,
    charEdges,
    revEpsilons,
    revAssertions,
    revCharEdges,
  };
}

class RegexSourceParser {
  private index = 0;

  constructor(
    private readonly source: string,
    private readonly flags: string,
    private readonly totalCaptures: number,
    private readonly hasNamedCaptures: boolean,
    private readonly subAutomata: SubAutomatonEntry[],
  ) {}

  parseRoot(): RegexAstNode | null {
    const node = this.parseDisjunction();
    return node !== null && this.index === this.source.length ? node : null;
  }

  private parseDisjunction(): RegexAstNode | null {
    const first = this.parseAlternative();
    if (first === null) return null;
    if (this.source[this.index] !== '|') return first;
    const branches: RegexAstNode[] = [first];
    while (this.source[this.index] === '|') {
      this.index += 1;
      const next = this.parseAlternative();
      if (next === null) return null;
      branches.push(next);
    }
    return { kind: 'alt', branches };
  }

  private parseAlternative(): RegexAstNode | null {
    const items: RegexAstNode[] = [];
    while (this.index < this.source.length) {
      const ch = this.source[this.index];
      if (ch === '|' || ch === ')') break;
      const term = this.parseTerm();
      if (term === null) return null;
      items.push(term);
    }
    if (items.length === 0) return { kind: 'empty' };
    if (items.length === 1) return items[0]!;
    return { kind: 'seq', items };
  }

  private parseTerm(): RegexAstNode | null {
    let node = this.parseAtom();
    if (node === null) return null;

    while (this.index < this.source.length) {
      const ch = this.source[this.index];
      if (ch === '*') {
        this.index += 1;
        if (this.source[this.index] === '?') this.index += 1;
        node = { kind: 'repeat', child: node, min: 0, max: Number.POSITIVE_INFINITY };
        continue;
      }
      if (ch === '+') {
        this.index += 1;
        if (this.source[this.index] === '?') this.index += 1;
        node = { kind: 'repeat', child: node, min: 1, max: Number.POSITIVE_INFINITY };
        continue;
      }
      if (ch === '?') {
        this.index += 1;
        if (this.source[this.index] === '?') this.index += 1;
        node = { kind: 'repeat', child: node, min: 0, max: 1 };
        continue;
      }
      if (ch === '{') {
        const match = COUNTED_QUANTIFIER_RE.exec(this.source.slice(this.index));
        if (match === null) break;
        const min = Number(match[1]);
        const max =
          match[2] === undefined
            ? min
            : match[2] === ''
              ? Number.POSITIVE_INFINITY
              : Number(match[2]);
        if (
          min > MAX_COUNTED_REPEAT ||
          (max !== Number.POSITIVE_INFINITY && max > MAX_COUNTED_REPEAT)
        ) {
          return null;
        }
        this.index += match[0].length;
        if (this.source[this.index] === '?') this.index += 1;
        node = { kind: 'repeat', child: node, min, max };
        continue;
      }
      break;
    }

    return node;
  }

  private parseAtom(): RegexAstNode | null {
    const ch = this.source[this.index];
    if (ch === undefined || ch === ')' || ch === '|') return null;
    if (ch === '^') {
      this.index += 1;
      return { kind: 'assert', assertion: { type: 'bol' } };
    }
    if (ch === '$') {
      this.index += 1;
      return { kind: 'assert', assertion: { type: 'eol' } };
    }
    if (ch === '.') {
      this.index += 1;
      return { kind: 'char', match: matchDot };
    }
    if (ch === '[') {
      return this.parseCharacterClass();
    }
    if (ch === '(') {
      return this.parseGroup();
    }
    if (ch === '\\') {
      return this.parseEscape();
    }
    if (ch === '*' || ch === '+' || ch === '?') {
      return null;
    }
    this.index += 1;
    return { kind: 'char', match: compileLiteralChar(ch, this.flags) };
  }

  private parseCharacterClass(): RegexAstNode | null {
    const start = this.index;
    this.index += 1;
    while (this.index < this.source.length) {
      const ch = this.source[this.index];
      if (ch === '\\') {
        this.index += 2;
        continue;
      }
      if (ch === ']') {
        this.index += 1;
        return {
          kind: 'char',
          match: compileCharAtom(this.source.slice(start, this.index), this.flags),
        };
      }
      this.index += 1;
    }
    return null;
  }

  private parseGroup(): RegexAstNode | null {
    let groupKind:
      | 'group'
      | 'lookahead'
      | 'negLookahead'
      | 'lookbehind'
      | 'negLookbehind' = 'group';

    if (this.source.startsWith('(?:', this.index)) {
      this.index += 3;
    } else if (this.source.startsWith('(?=', this.index)) {
      groupKind = 'lookahead';
      this.index += 3;
    } else if (this.source.startsWith('(?!', this.index)) {
      groupKind = 'negLookahead';
      this.index += 3;
    } else if (this.source.startsWith('(?<=', this.index)) {
      groupKind = 'lookbehind';
      this.index += 4;
    } else if (this.source.startsWith('(?<!', this.index)) {
      groupKind = 'negLookbehind';
      this.index += 4;
    } else if (this.source.startsWith('(?<', this.index)) {
      const closeName = this.source.indexOf('>', this.index + 3);
      if (closeName === -1) return null;
      this.index = closeName + 1;
    } else if (this.source[this.index + 1] === '?') {
      return null;
    } else {
      this.index += 1;
    }

    const inner = this.parseDisjunction();
    if (inner === null || this.source[this.index] !== ')') return null;
    this.index += 1;

    if (groupKind === 'group') return inner;

    const subIndex = this.subAutomata.length;
    this.subAutomata.push({
      mode: groupKind === 'lookahead' || groupKind === 'negLookahead' ? 'ahead' : 'behind',
      automaton: buildAutomaton(inner),
    });
    return {
      kind: 'assert',
      assertion: { type: groupKind, subIndex },
    };
  }

  private parseEscape(): RegexAstNode | null {
    const next = this.source[this.index + 1];
    if (next === undefined) return null;
    if (next === 'b') {
      this.index += 2;
      return { kind: 'assert', assertion: { type: 'word' } };
    }
    if (next === 'B') {
      this.index += 2;
      return { kind: 'assert', assertion: { type: 'nonWord' } };
    }
    if (next === 'k' && this.hasNamedCaptures) {
      return null;
    }

    const rest = this.source.slice(this.index);
    if (next >= '1' && next <= '9') {
      const decimalMatch = DECIMAL_ESCAPE_RE.exec(rest);
      if (decimalMatch !== null && Number(decimalMatch[1]) <= this.totalCaptures) {
        return null;
      }
      if (next === '8' || next === '9') {
        const raw = this.source.slice(this.index, this.index + 2);
        this.index += 2;
        return { kind: 'char', match: compileCharAtom(raw, this.flags) };
      }
      const octalMatch = NONZERO_OCTAL_ESCAPE_RE.exec(rest);
      if (octalMatch === null) return null;
      this.index += octalMatch[0].length;
      return { kind: 'char', match: compileCharAtom(octalMatch[0], this.flags) };
    }

    if (next === '0') {
      const octalMatch = ZERO_OCTAL_ESCAPE_RE.exec(rest);
      if (octalMatch === null) return null;
      this.index += octalMatch[0].length;
      return { kind: 'char', match: compileCharAtom(octalMatch[0], this.flags) };
    }

    if (next === 'x') {
      const hexMatch = HEX_ESCAPE_RE.exec(rest);
      const len = hexMatch === null ? 2 : 4;
      const raw = this.source.slice(this.index, this.index + len);
      this.index += len;
      return { kind: 'char', match: compileCharAtom(raw, this.flags) };
    }

    if (next === 'u') {
      const unicodeMatch = UNICODE_ESCAPE_RE.exec(rest);
      const len = unicodeMatch === null ? 2 : 6;
      const raw = this.source.slice(this.index, this.index + len);
      this.index += len;
      return { kind: 'char', match: compileCharAtom(raw, this.flags) };
    }

    if (next === 'c') {
      const controlMatch = CONTROL_ESCAPE_RE.exec(rest);
      if (controlMatch !== null) {
        this.index += 3;
        return { kind: 'char', match: compileCharAtom(controlMatch[0], this.flags) };
      }
      this.index += 1;
      return { kind: 'char', match: matchExactCode(92) };
    }

    const raw = this.source.slice(this.index, this.index + 2);
    this.index += 2;
    if (this.flags === '' && !'dDwWsStrnvf'.includes(next)) {
      return { kind: 'char', match: matchExactCode(next.charCodeAt(0)) };
    }
    return { kind: 'char', match: compileCharAtom(raw, this.flags) };
  }
}

function matchDot(code: number): boolean {
  return code !== 10 && code !== 13 && code !== 0x2028 && code !== 0x2029;
}

function matchNotSlash(code: number): boolean {
  return code !== 47;
}

function matchNotDotOrSlash(code: number): boolean {
  return code !== 46 && code !== 47;
}

function matchAnySlash(code: number): boolean {
  return code === 47 || code === 92;
}

function matchNotAnySlash(code: number): boolean {
  return code !== 47 && code !== 92;
}

function matchExactCode(expected: number): CharPredicate {
  return (code: number) => code === expected;
}

function compileLiteralChar(ch: string, flags: string): CharPredicate {
  const code = ch.charCodeAt(0);
  if (flags === '') return matchExactCode(code);
  const raw = REGEX_ATOM_SPECIAL_RE.test(ch) ? `\\${ch}` : ch;
  return compileCharAtom(raw, flags);
}

function compileCharAtom(rawAtom: string, flags: string): CharPredicate {
  if (flags === '') {
    if (rawAtom === '[^/]') return matchNotSlash;
    if (rawAtom === '[^./]') return matchNotDotOrSlash;
    if (rawAtom === '[\\\\/]') return matchAnySlash;
    if (rawAtom === '[^\\\\/]') return matchNotAnySlash;
  }
  const re = new RegExp(`^(?:${rawAtom})$`, flags);
  const ascii = new Uint8Array(128);
  for (let code = 0; code < 128; code++) {
    if (re.test(String.fromCharCode(code))) {
      ascii[code] = 1;
    }
  }
  return (code: number) =>
    code < 128 ? ascii[code] === 1 : re.test(String.fromCharCode(code));
}

function analyzeRegexSource(
  source: string,
  flags: string,
): {
  readonly totalCaptures: number;
  readonly hasNamedCaptures: boolean;
  readonly isDeterministicFallback: boolean;
} {
  let totalCaptures = 0;
  let hasNamedCaptures = false;
  let isDeterministicFallback = (flags === '' || flags === 'i') && source.startsWith('^');
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '[' && !inClass) {
      inClass = true;
      continue;
    }
    if (ch === ']' && inClass) {
      inClass = false;
      continue;
    }
    if (inClass) continue;
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{' || ch === '|') {
      isDeterministicFallback = false;
      continue;
    }
    if (ch !== '(') continue;
    if (source[i + 1] !== '?') {
      totalCaptures += 1;
    } else if (source[i + 2] === ':') {
      i += 2;
    } else if (source[i + 2] === '<' && source[i + 3] !== '=' && source[i + 3] !== '!') {
      totalCaptures += 1;
      hasNamedCaptures = true;
      const closeName = source.indexOf('>', i + 3);
      if (closeName !== -1) {
        i = closeName;
      } else {
        isDeterministicFallback = false;
      }
    } else {
      isDeterministicFallback = false;
    }
  }
  return { totalCaptures, hasNamedCaptures, isDeterministicFallback };
}
