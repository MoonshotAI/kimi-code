export interface InlineEsmModuleMapPayload {
  readonly entry?: unknown;
  readonly modules?: unknown;
  readonly linkedEntryBase64?: unknown;
}

export interface InlineEsmLinkerApi {
  readonly extractRelativeSpecifiers: (sourceText: string) => string[];
  readonly linkDecodedModules: (
    entryPath: string,
    decodedModules: ReadonlyMap<string, string>,
  ) => string | null;
  readonly buildLinkedEntrySourceFromModuleMap: (payload: unknown) => string | null;
}

export function createInlineEsmLinker(): InlineEsmLinkerApi {
  type TokenKind =
    | 'ident'
    | 'punct'
    | 'string'
    | 'template'
    | 'number'
    | 'regex'
    | 'ws'
    | 'comment'
    | 'other';

  interface JsToken {
    readonly kind: TokenKind;
    readonly value: string;
    readonly start: number;
    readonly end: number;
    readonly braceDepth: number;
    readonly parenDepth: number;
    readonly bracketDepth: number;
    readonly isObjectBrace?: boolean;
  }

  interface PatchOp {
    readonly start: number;
    readonly end: number;
    readonly text: string;
  }

  const REGEX_PRECEDING_KEYWORDS = new Set([
    'return',
    'throw',
    'case',
    'delete',
    'void',
    'typeof',
    'instanceof',
    'in',
    'of',
    'new',
    'yield',
    'await',
    'else',
    'do',
  ]);

  const OBJECT_BRACE_PRECEDING_KEYWORDS = new Set([
    'return',
    'throw',
    'case',
    'delete',
    'void',
    'typeof',
    'in',
    'of',
    'new',
    'yield',
    'await',
  ]);

  const OBJECT_BRACE_PRECEDING_PUNCTS = new Set([
    '=',
    '(',
    '[',
    '{',
    ',',
    ':',
    '?',
    '=>',
    '&&',
    '||',
    '??',
    '!',
    '+',
    '-',
    '==',
    '===',
    '!=',
    '!==',
  ]);

  const MULTI_CHAR_PUNCTS = [
    '===',
    '!==',
    '>>>',
    '...',
    '&&=',
    '||=',
    '??=',
    '**=',
    '<<=',
    '>>=',
    '=>',
    '?.',
    '??',
    '&&',
    '||',
    '==',
    '!=',
    '<=',
    '>=',
    '++',
    '--',
    '**',
    '<<',
    '>>',
    '+=',
    '-=',
    '*=',
    '/=',
    '%=',
    '&=',
    '|=',
    '^=',
  ];

  function isIdentStart(ch: number): boolean {
    return (
      (ch >= 65 && ch <= 90) ||
      (ch >= 97 && ch <= 122) ||
      ch === 95 ||
      ch === 36 ||
      ch >= 0x80
    );
  }

  function isIdentPart(ch: number): boolean {
    return isIdentStart(ch) || (ch >= 48 && ch <= 57);
  }

  function isValidIdentifierName(name: string): boolean {
    if (name.length === 0) return false;
    if (!isIdentStart(name.charCodeAt(0))) return false;
    for (let i = 1; i < name.length; i += 1) {
      if (!isIdentPart(name.charCodeAt(i))) return false;
    }
    return true;
  }

  function normalizePosixRelPath(rawPath: unknown): string | null {
    if (typeof rawPath !== 'string') return null;
    const parts = rawPath.replaceAll('\\', '/').split('/');
    const out: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (out.length === 0) return null;
        out.pop();
        continue;
      }
      out.push(part);
    }
    return out.length > 0 ? out.join('/') : null;
  }

  function resolveRelativeModuleSpec(fromModulePath: string, rawSpec: string): string | null {
    const cleanSpec = rawSpec.split('?', 1)[0]!.split('#', 1)[0]!;
    if (!cleanSpec.startsWith('./') && !cleanSpec.startsWith('../')) return null;
    const slashIdx = fromModulePath.lastIndexOf('/');
    const baseParts = slashIdx >= 0 ? fromModulePath.slice(0, slashIdx).split('/') : [];
    for (const seg of cleanSpec.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (baseParts.length === 0) return null;
        baseParts.pop();
        continue;
      }
      baseParts.push(seg);
    }
    return baseParts.length > 0 ? baseParts.join('/') : null;
  }

  function unquoteStringLiteral(raw: string): string {
    if (raw.length < 2) return '';
    const quote = raw[0];
    if (quote !== '"' && quote !== "'") return raw;
    const body = raw.slice(1, -1);
    if (!body.includes('\\')) return body;
    let out = '';
    for (let i = 0; i < body.length; i += 1) {
      const ch = body[i]!;
      if (ch !== '\\' || i + 1 >= body.length) {
        out += ch;
        continue;
      }
      i += 1;
      const next = body[i]!;
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else out += next;
    }
    return out;
  }

  function canStartRegex(prevSig: JsToken | null): boolean {
    if (prevSig === null) return true;
    if (prevSig.kind === 'ident') {
      return REGEX_PRECEDING_KEYWORDS.has(prevSig.value);
    }
    if (prevSig.kind === 'punct') {
      return prevSig.value !== ')' && prevSig.value !== ']' && prevSig.value !== '++' && prevSig.value !== '--';
    }
    return false;
  }

  function isObjectLiteralOpenBrace(prevSig: JsToken | null): boolean {
    if (prevSig === null) return false;
    if (prevSig.kind === 'ident') {
      return OBJECT_BRACE_PRECEDING_KEYWORDS.has(prevSig.value);
    }
    if (prevSig.kind === 'punct') {
      return OBJECT_BRACE_PRECEDING_PUNCTS.has(prevSig.value);
    }
    return false;
  }

  function scanTemplateChunk(code: string, startIndex: number): { end: number; hasExpr: boolean } {
    let i = startIndex;
    const len = code.length;
    while (i < len) {
      const ch = code.charCodeAt(i);
      if (ch === 92) {
        i += 2;
        continue;
      }
      if (ch === 96) {
        return { end: i + 1, hasExpr: false };
      }
      if (ch === 36 && i + 1 < len && code.charCodeAt(i + 1) === 123) {
        return { end: i + 2, hasExpr: true };
      }
      i += 1;
    }
    return { end: len, hasExpr: false };
  }

  function tokenizeJs(code: string): JsToken[] {
    const tokens: JsToken[] = [];
    const len = code.length;
    let i = 0;
    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    let prevSig: JsToken | null = null;
    const templateBraceStack: number[] = [];
    const braceIsObjectStack: boolean[] = [];

    const pushTok = (tok: JsToken): void => {
      tokens.push(tok);
      if (tok.kind !== 'ws' && tok.kind !== 'comment') {
        prevSig = tok;
      }
    };

    const consumeTemplatePart = (startPos: number): number => {
      const scanned = scanTemplateChunk(code, startPos + 1);
      pushTok({
        kind: 'template',
        value: code.slice(startPos, scanned.end),
        start: startPos,
        end: scanned.end,
        braceDepth,
        parenDepth,
        bracketDepth,
      });
      if (scanned.hasExpr) {
        templateBraceStack.push(braceDepth);
        braceIsObjectStack.push(false);
        braceDepth += 1;
      }
      return scanned.end;
    };

    while (i < len) {
      const ch = code.charCodeAt(i);

      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 11 || ch === 0xfeff) {
        const start = i;
        i += 1;
        while (i < len) {
          const c = code.charCodeAt(i);
          if (c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11) i += 1;
          else break;
        }
        pushTok({
          kind: 'ws',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      if (ch === 47 && i + 1 < len && code.charCodeAt(i + 1) === 47) {
        const start = i;
        i += 2;
        while (i < len && code.charCodeAt(i) !== 10 && code.charCodeAt(i) !== 13) {
          i += 1;
        }
        pushTok({
          kind: 'comment',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      if (ch === 47 && i + 1 < len && code.charCodeAt(i + 1) === 42) {
        const start = i;
        i += 2;
        while (i < len) {
          if (code.charCodeAt(i) === 42 && i + 1 < len && code.charCodeAt(i + 1) === 47) {
            i += 2;
            break;
          }
          i += 1;
        }
        pushTok({
          kind: 'comment',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      if (ch === 39 || ch === 34) {
        const quote = ch;
        const start = i;
        i += 1;
        while (i < len) {
          const c = code.charCodeAt(i);
          if (c === 92) {
            i += 2;
            continue;
          }
          i += 1;
          if (c === quote) break;
        }
        pushTok({
          kind: 'string',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      if (ch === 96) {
        i = consumeTemplatePart(i);
        continue;
      }

      if (
        ch === 125 &&
        templateBraceStack.length > 0 &&
        braceDepth - 1 === templateBraceStack[templateBraceStack.length - 1]
      ) {
        templateBraceStack.pop();
        braceIsObjectStack.pop();
        braceDepth -= 1;
        i = consumeTemplatePart(i);
        continue;
      }

      if (ch === 47 && canStartRegex(prevSig)) {
        const start = i;
        i += 1;
        let inCharClass = false;
        while (i < len) {
          const c = code.charCodeAt(i);
          if (c === 92) {
            i += 2;
            continue;
          }
          if (c === 10 || c === 13) break;
          if (c === 91) inCharClass = true;
          else if (c === 93) inCharClass = false;
          else if (c === 47 && !inCharClass) {
            i += 1;
            while (i < len && isIdentPart(code.charCodeAt(i))) i += 1;
            break;
          }
          i += 1;
        }
        pushTok({
          kind: 'regex',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      if (ch >= 48 && ch <= 57) {
        const start = i;
        i += 1;
        while (i < len) {
          const c = code.charCodeAt(i);
          if (isIdentPart(c) || c === 46) {
            i += 1;
          } else if (
            (c === 43 || c === 45) &&
            (code.charCodeAt(i - 1) === 101 || code.charCodeAt(i - 1) === 69)
          ) {
            i += 1;
          } else {
            break;
          }
        }
        pushTok({
          kind: 'number',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      if (isIdentStart(ch)) {
        const start = i;
        i += 1;
        while (i < len && isIdentPart(code.charCodeAt(i))) {
          i += 1;
        }
        pushTok({
          kind: 'ident',
          value: code.slice(start, i),
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      let matchedMulti = '';
      for (const candidate of MULTI_CHAR_PUNCTS) {
        if (code.startsWith(candidate, i)) {
          matchedMulti = candidate;
          break;
        }
      }
      if (matchedMulti.length > 0) {
        const start = i;
        i += matchedMulti.length;
        pushTok({
          kind: 'punct',
          value: matchedMulti,
          start,
          end: i,
          braceDepth,
          parenDepth,
          bracketDepth,
        });
        continue;
      }

      const single = code[i]!;
      let tokBrace = braceDepth;
      let tokParen = parenDepth;
      let tokBracket = bracketDepth;
      let objBrace: boolean | undefined;

      if (single === '{') {
        objBrace = isObjectLiteralOpenBrace(prevSig);
        braceIsObjectStack.push(objBrace);
        braceDepth += 1;
      } else if (single === '}') {
        objBrace = braceIsObjectStack.pop();
        if (braceDepth > 0) braceDepth -= 1;
        tokBrace = braceDepth;
      } else if (single === '(') {
        parenDepth += 1;
      } else if (single === ')') {
        if (parenDepth > 0) parenDepth -= 1;
        tokParen = parenDepth;
      } else if (single === '[') {
        bracketDepth += 1;
      } else if (single === ']') {
        if (bracketDepth > 0) bracketDepth -= 1;
        tokBracket = bracketDepth;
      }

      pushTok({
        kind: 'punct',
        value: single,
        start: i,
        end: i + 1,
        braceDepth: tokBrace,
        parenDepth: tokParen,
        bracketDepth: tokBracket,
        ...(objBrace !== undefined ? { isObjectBrace: objBrace } : {}),
      });
      i += 1;
    }

    return tokens;
  }

  function nextSigIndex(tokens: readonly JsToken[], fromIndex: number): number {
    for (let idx = fromIndex; idx < tokens.length; idx += 1) {
      const k = tokens[idx]!.kind;
      if (k !== 'ws' && k !== 'comment') return idx;
    }
    return -1;
  }

  function hasLineBreakBetween(
    tokens: readonly JsToken[],
    fromExclusive: number,
    toExclusive: number,
  ): boolean {
    for (let idx = fromExclusive + 1; idx < toExclusive; idx += 1) {
      const val = tokens[idx]!.value;
      if (val.includes('\n') || val.includes('\r')) return true;
    }
    return false;
  }

  function isTopLevelToken(tok: JsToken): boolean {
    return tok.braceDepth === 0 && tok.parenDepth === 0 && tok.bracketDepth === 0;
  }

  function consumeOptionalImportAttributesAndSemi(
    tokens: readonly JsToken[],
    afterStringIdx: number,
  ): number {
    let cursor = afterStringIdx;
    const maybeAttr = nextSigIndex(tokens, cursor);
    if (
      maybeAttr !== -1 &&
      isTopLevelToken(tokens[maybeAttr]!) &&
      tokens[maybeAttr]!.kind === 'ident' &&
      (tokens[maybeAttr]!.value === 'with' || tokens[maybeAttr]!.value === 'assert') &&
      !hasLineBreakBetween(tokens, afterStringIdx - 1, maybeAttr)
    ) {
      const braceOpen = nextSigIndex(tokens, maybeAttr + 1);
      if (braceOpen !== -1 && tokens[braceOpen]!.value === '{') {
        const targetDepth = tokens[braceOpen]!.braceDepth;
        let k = braceOpen + 1;
        while (k < tokens.length) {
          if (tokens[k]!.value === '}' && tokens[k]!.braceDepth === targetDepth) {
            cursor = k + 1;
            break;
          }
          k += 1;
        }
      }
    }
    const maybeSemi = nextSigIndex(tokens, cursor);
    if (maybeSemi !== -1 && isTopLevelToken(tokens[maybeSemi]!) && tokens[maybeSemi]!.value === ';') {
      return maybeSemi + 1;
    }
    return cursor;
  }

  function parseNamedSpecifiersList(
    tokens: readonly JsToken[],
    openBraceIdx: number,
    closeBraceIdx: number,
  ): Array<{ readonly left: string; readonly right: string }> {
    const items: Array<{ readonly left: string; readonly right: string }> = [];
    let cursor = nextSigIndex(tokens, openBraceIdx + 1);
    while (cursor !== -1 && cursor < closeBraceIdx) {
      const first = tokens[cursor]!;
      if (first.value === ',') {
        cursor = nextSigIndex(tokens, cursor + 1);
        continue;
      }
      const leftName =
        first.kind === 'string' ? unquoteStringLiteral(first.value) : first.value;
      let rightName = leftName;
      const afterFirst = nextSigIndex(tokens, cursor + 1);
      if (
        afterFirst !== -1 &&
        afterFirst < closeBraceIdx &&
        tokens[afterFirst]!.kind === 'ident' &&
        tokens[afterFirst]!.value === 'as'
      ) {
        const aliasIdx = nextSigIndex(tokens, afterFirst + 1);
        if (aliasIdx !== -1 && aliasIdx < closeBraceIdx) {
          const aliasTok = tokens[aliasIdx]!;
          rightName =
            aliasTok.kind === 'string' ? unquoteStringLiteral(aliasTok.value) : aliasTok.value;
          cursor = nextSigIndex(tokens, aliasIdx + 1);
        } else {
          cursor = afterFirst + 1;
        }
      } else {
        cursor = afterFirst;
      }
      if (leftName.length > 0 && rightName.length > 0) {
        items.push({ left: leftName, right: rightName });
      }
      if (cursor !== -1 && cursor < closeBraceIdx && tokens[cursor]!.value === ',') {
        cursor = nextSigIndex(tokens, cursor + 1);
      }
    }
    return items;
  }

  function collectBindingPatternIdents(
    tokens: readonly JsToken[],
    startIdx: number,
    endIdx: number,
    out: string[],
  ): void {
    const idx = nextSigIndex(tokens, startIdx);
    if (idx === -1 || idx >= endIdx) return;
    const tok = tokens[idx]!;

    if (tok.value === '...') {
      const restTarget = nextSigIndex(tokens, idx + 1);
      if (restTarget !== -1 && restTarget < endIdx) {
        collectBindingPatternIdents(tokens, restTarget, endIdx, out);
      }
      return;
    }

    if (tok.kind === 'ident') {
      out.push(tok.value);
      return;
    }

    if (tok.value === '[') {
      const baseBracket = tok.bracketDepth + 1;
      const baseBrace = tok.braceDepth;
      const baseParen = tok.parenDepth;
      let elemStart = idx + 1;
      let k = idx + 1;
      let eqAtElemLevel = -1;
      let closeIdx = endIdx;
      while (k < endIdx) {
        const t = tokens[k]!;
        if (
          t.value === ']' &&
          t.bracketDepth === tok.bracketDepth &&
          t.braceDepth === baseBrace &&
          t.parenDepth === baseParen
        ) {
          closeIdx = k;
          break;
        }
        const atElemLevel =
          t.bracketDepth === baseBracket &&
          t.braceDepth === baseBrace &&
          t.parenDepth === baseParen;
        if (atElemLevel && t.value === '=' && eqAtElemLevel === -1) {
          eqAtElemLevel = k;
        } else if (atElemLevel && t.value === ',') {
          const patEnd = eqAtElemLevel !== -1 ? eqAtElemLevel : k;
          collectBindingPatternIdents(tokens, elemStart, patEnd, out);
          elemStart = k + 1;
          eqAtElemLevel = -1;
        }
        k += 1;
      }
      const lastEnd = eqAtElemLevel !== -1 ? eqAtElemLevel : closeIdx;
      collectBindingPatternIdents(tokens, elemStart, lastEnd, out);
      return;
    }

    if (tok.value === '{') {
      const baseBrace = tok.braceDepth + 1;
      const baseBracket = tok.bracketDepth;
      const baseParen = tok.parenDepth;
      const props: Array<{ readonly from: number; readonly to: number }> = [];
      let propStart = idx + 1;
      let k = idx + 1;
      let closeIdx = endIdx;
      while (k < endIdx) {
        const t = tokens[k]!;
        if (
          t.value === '}' &&
          t.braceDepth === tok.braceDepth &&
          t.bracketDepth === baseBracket &&
          t.parenDepth === baseParen
        ) {
          closeIdx = k;
          break;
        }
        if (
          t.value === ',' &&
          t.braceDepth === baseBrace &&
          t.bracketDepth === baseBracket &&
          t.parenDepth === baseParen
        ) {
          props.push({ from: propStart, to: k });
          propStart = k + 1;
        }
        k += 1;
      }
      props.push({ from: propStart, to: closeIdx });
      for (const prop of props) {
        const pFirst = nextSigIndex(tokens, prop.from);
        if (pFirst === -1 || pFirst >= prop.to) continue;
        if (tokens[pFirst]!.value === '...') {
          collectBindingPatternIdents(tokens, pFirst, prop.to, out);
          continue;
        }
        let colonIdx = -1;
        let eqIdx = -1;
        for (let m = pFirst; m < prop.to; m += 1) {
          const mt = tokens[m]!;
          const atPropLevel =
            mt.braceDepth === baseBrace &&
            mt.bracketDepth === baseBracket &&
            mt.parenDepth === baseParen;
          if (!atPropLevel) continue;
          if (mt.value === ':' && colonIdx === -1 && eqIdx === -1) {
            colonIdx = m;
          } else if (mt.value === '=' && eqIdx === -1) {
            eqIdx = m;
          }
        }
        if (colonIdx !== -1) {
          const targetEnd = eqIdx !== -1 && eqIdx > colonIdx ? eqIdx : prop.to;
          collectBindingPatternIdents(tokens, colonIdx + 1, targetEnd, out);
        } else {
          const targetEnd = eqIdx !== -1 ? eqIdx : prop.to;
          collectBindingPatternIdents(tokens, pFirst, targetEnd, out);
        }
      }
    }
  }

  function extractVarDeclarationNames(
    tokens: readonly JsToken[],
    varKeywordIdx: number,
  ): { readonly names: string[]; readonly endIdx: number } {
    const names: string[] = [];
    let cursor = varKeywordIdx + 1;
    let lhsStart = cursor;
    let seenEqInDeclarator = false;
    let lastSigIdx = varKeywordIdx;

    const CONTINUATION_PUNCTS = new Set([
      '+',
      '-',
      '*',
      '/',
      '%',
      '=',
      ',',
      '.',
      '?.',
      '?',
      ':',
      '&&',
      '||',
      '??',
      '==',
      '===',
      '!=',
      '!==',
      '<',
      '<=',
      '>',
      '>=',
      '&',
      '|',
      '^',
      '=>',
    ]);

    while (cursor < tokens.length) {
      const tok = tokens[cursor]!;
      if (tok.kind === 'ws' || tok.kind === 'comment') {
        cursor += 1;
        continue;
      }
      if (isTopLevelToken(tok)) {
        if (tok.value === ';') {
          if (!seenEqInDeclarator) {
            collectBindingPatternIdents(tokens, lhsStart, cursor, names);
          }
          return { names, endIdx: cursor + 1 };
        }
        if (
          seenEqInDeclarator &&
          hasLineBreakBetween(tokens, lastSigIdx, cursor) &&
          !CONTINUATION_PUNCTS.has(tokens[lastSigIdx]!.value) &&
          !CONTINUATION_PUNCTS.has(tok.value) &&
          tok.value !== '(' &&
          tok.value !== '[' &&
          tok.kind !== 'template'
        ) {
          return { names, endIdx: cursor };
        }
        if (tok.value === '=' && !seenEqInDeclarator) {
          collectBindingPatternIdents(tokens, lhsStart, cursor, names);
          seenEqInDeclarator = true;
        } else if (tok.value === ',') {
          if (!seenEqInDeclarator) {
            collectBindingPatternIdents(tokens, lhsStart, cursor, names);
          }
          lhsStart = cursor + 1;
          seenEqInDeclarator = false;
        }
      }
      lastSigIdx = cursor;
      cursor += 1;
    }

    if (!seenEqInDeclarator) {
      collectBindingPatternIdents(tokens, lhsStart, tokens.length, names);
    }
    return { names, endIdx: tokens.length };
  }

  function findTopLevelFromClause(
    tokens: readonly JsToken[],
    startIdx: number,
    stopAfterLocalExportBrace: boolean,
  ): { readonly fromIdx: number; readonly specIdx: number } | null {
    for (let k = startIdx; k < tokens.length; k += 1) {
      const kt = tokens[k]!;
      if (!isTopLevelToken(kt)) continue;
      if (kt.value === ';') return null;
      if (kt.kind === 'ident' && kt.value === 'from') {
        const sIdx = nextSigIndex(tokens, k + 1);
        if (sIdx !== -1 && tokens[sIdx]!.kind === 'string') {
          return { fromIdx: k, specIdx: sIdx };
        }
        return null;
      }
      if (stopAfterLocalExportBrace && k > startIdx && kt.value === '}') {
        const afterClose = nextSigIndex(tokens, k + 1);
        if (
          afterClose === -1 ||
          !isTopLevelToken(tokens[afterClose]!) ||
          tokens[afterClose]!.kind !== 'ident' ||
          tokens[afterClose]!.value !== 'from'
        ) {
          return null;
        }
      }
    }
    return null;
  }

  function extractRelativeSpecifiers(sourceText: string): string[] {
    const tokens = tokenizeJs(sourceText);
    const specs: string[] = [];
    const addSpec = (rawLiteral: string): void => {
      const spec = unquoteStringLiteral(rawLiteral);
      if ((spec.startsWith('./') || spec.startsWith('../')) && !specs.includes(spec)) {
        specs.push(spec);
      }
    };

    for (const [idx, tok] of tokens.entries()) {
      if (tok.kind !== 'ident') continue;
      if (tok.value !== 'import' && tok.value !== 'export') continue;
      const n1 = nextSigIndex(tokens, idx + 1);
      if (n1 === -1) continue;
      const t1 = tokens[n1]!;

      if (tok.value === 'import') {
        if (t1.value === '(') {
          const argIdx = nextSigIndex(tokens, n1 + 1);
          if (argIdx !== -1 && tokens[argIdx]!.kind === 'string') {
            addSpec(tokens[argIdx]!.value);
          }
        } else if (isTopLevelToken(tok)) {
          if (t1.kind === 'string') {
            addSpec(t1.value);
          } else {
            const clause = findTopLevelFromClause(tokens, n1, false);
            if (clause !== null) addSpec(tokens[clause.specIdx]!.value);
          }
        }
      } else if (isTopLevelToken(tok) && (t1.value === '*' || t1.value === '{')) {
        const clause = findTopLevelFromClause(tokens, n1, t1.value === '{');
        if (clause !== null) addSpec(tokens[clause.specIdx]!.value);
      }
    }

    return specs;
  }

  interface CompiledSingleModule {
    readonly factoryCode: string;
    readonly directExportNames: readonly string[];
    readonly starReexportTargets: readonly string[];
    readonly externalTopImports: readonly string[];
  }

  function compileSingleModule(
    modPath: string,
    rawCode: string,
    decodedSources: ReadonlyMap<string, string>,
  ): CompiledSingleModule | null {
    const tokens = tokenizeJs(rawCode);
    const patches: PatchOp[] = [];
    const removedTokenFlags = new Uint8Array(tokens.length);
    const markRemovedTokens = (fromTokIdx: number, endCharPos: number): void => {
      for (let k = fromTokIdx; k < tokens.length && tokens[k]!.start < endCharPos; k += 1) {
        removedTokenFlags[k] = 1;
      }
    };

    let depSeq = 0;
    const depVarByTarget = new Map<string, string>();
    const orderedLoads: Array<{
      readonly depVar: string;
      readonly targetPath: string;
      readonly reexportAll?: boolean;
    }> = [];
    const importedBindings = new Map<string, string>();
    const exportGetters = new Map<string, string>();
    const starReexportTargets: string[] = [];
    const externalTopImports: string[] = [];

    const ensureInternalDepVar = (targetPath: string, reexportAll = false): string => {
      let depVar = depVarByTarget.get(targetPath);
      if (!depVar) {
        depVar = `__kimi_dep_${depSeq++}`;
        depVarByTarget.set(targetPath, depVar);
        orderedLoads.push({ depVar, targetPath, ...(reexportAll ? { reexportAll: true } : {}) });
      } else if (reexportAll) {
        orderedLoads.push({ depVar, targetPath, reexportAll: true });
      }
      return depVar;
    };

    for (let idx = 0; idx < tokens.length; idx += 1) {
      if (removedTokenFlags[idx] === 1) continue;
      const tok = tokens[idx]!;
      if (tok.kind !== 'ident') continue;

      if (tok.value === 'import') {
        const n1 = nextSigIndex(tokens, idx + 1);
        if (n1 === -1) continue;
        const t1 = tokens[n1]!;

        if (t1.value === '(') {
          const n2 = nextSigIndex(tokens, n1 + 1);
          const n3 = n2 !== -1 ? nextSigIndex(tokens, n2 + 1) : -1;
          if (
            n2 !== -1 &&
            n3 !== -1 &&
            tokens[n2]!.kind === 'string' &&
            (tokens[n3]!.value === ')' || tokens[n3]!.value === ',')
          ) {
            const spec = unquoteStringLiteral(tokens[n2]!.value);
            const target = resolveRelativeModuleSpec(modPath, spec);
            if (target !== null && decodedSources.has(target)) {
              let closeParen = n3;
              if (tokens[n3]!.value === ',') {
                const targetParenDepth = t1.parenDepth;
                for (let p = n3 + 1; p < tokens.length; p += 1) {
                  if (tokens[p]!.value === ')' && tokens[p]!.parenDepth === targetParenDepth) {
                    closeParen = p;
                    break;
                  }
                }
              }
              if (tokens[closeParen]?.value === ')') {
                const endPos = tokens[closeParen]!.end;
                patches.push({
                  start: tok.start,
                  end: endPos,
                  text: `__load(${JSON.stringify(target)})`,
                });
                markRemovedTokens(idx, endPos);
              }
            }
          }
          continue;
        }

        if (t1.value === '.') {
          continue;
        }

        if (!isTopLevelToken(tok)) continue;

        if (t1.kind === 'string') {
          const spec = unquoteStringLiteral(t1.value);
          const stmtEndTokIdx = consumeOptionalImportAttributesAndSemi(tokens, n1 + 1);
          const endPos =
            stmtEndTokIdx < tokens.length ? tokens[stmtEndTokIdx - 1]!.end : rawCode.length;
          const target = resolveRelativeModuleSpec(modPath, spec);
          if (target !== null && decodedSources.has(target)) {
            ensureInternalDepVar(target);
          } else {
            externalTopImports.push(rawCode.slice(tok.start, endPos));
          }
          patches.push({ start: tok.start, end: endPos, text: '' });
          markRemovedTokens(idx, endPos);
          continue;
        }

        let fromIdx = -1;
        let specIdx = -1;
        for (let k = n1; k < tokens.length; k += 1) {
          const kt = tokens[k]!;
          if (!isTopLevelToken(kt)) continue;
          if (kt.kind === 'ident' && kt.value === 'from') {
            const candidateSpec = nextSigIndex(tokens, k + 1);
            if (candidateSpec !== -1 && tokens[candidateSpec]!.kind === 'string') {
              fromIdx = k;
              specIdx = candidateSpec;
              break;
            }
          }
        }
        if (fromIdx === -1 || specIdx === -1) return null;

        const spec = unquoteStringLiteral(tokens[specIdx]!.value);
        const stmtEndTokIdx = consumeOptionalImportAttributesAndSemi(tokens, specIdx + 1);
        const endPos =
          stmtEndTokIdx <= tokens.length && stmtEndTokIdx > 0
            ? tokens[stmtEndTokIdx - 1]!.end
            : rawCode.length;
        const target = resolveRelativeModuleSpec(modPath, spec);
        if (target === null || !decodedSources.has(target)) {
          externalTopImports.push(rawCode.slice(tok.start, endPos));
          patches.push({ start: tok.start, end: endPos, text: '' });
          markRemovedTokens(idx, endPos);
          continue;
        }

        const depVar = ensureInternalDepVar(target);
        let clauseCursor = n1;
        if (tokens[clauseCursor]!.kind === 'ident') {
          const defLocal = tokens[clauseCursor]!.value;
          importedBindings.set(defLocal, `${depVar}["default"]`);
          clauseCursor = nextSigIndex(tokens, clauseCursor + 1);
          if (clauseCursor !== -1 && clauseCursor < fromIdx && tokens[clauseCursor]!.value === ',') {
            clauseCursor = nextSigIndex(tokens, clauseCursor + 1);
          }
        }
        if (clauseCursor !== -1 && clauseCursor < fromIdx) {
          if (tokens[clauseCursor]!.value === '*') {
            const asIdx = nextSigIndex(tokens, clauseCursor + 1);
            const nsIdx = asIdx !== -1 ? nextSigIndex(tokens, asIdx + 1) : -1;
            if (
              asIdx === -1 ||
              nsIdx === -1 ||
              tokens[asIdx]!.value !== 'as' ||
              tokens[nsIdx]!.kind !== 'ident'
            ) {
              return null;
            }
            importedBindings.set(tokens[nsIdx]!.value, depVar);
          } else if (tokens[clauseCursor]!.value === '{') {
            let closeBrace = -1;
            for (let b = clauseCursor + 1; b < fromIdx; b += 1) {
              if (tokens[b]!.value === '}' && tokens[b]!.braceDepth === 0) {
                closeBrace = b;
                break;
              }
            }
            if (closeBrace === -1) return null;
            const namedList = parseNamedSpecifiersList(tokens, clauseCursor, closeBrace);
            for (const item of namedList) {
              importedBindings.set(item.right, `${depVar}[${JSON.stringify(item.left)}]`);
            }
          }
        }

        patches.push({ start: tok.start, end: endPos, text: '' });
        markRemovedTokens(idx, endPos);
        continue;
      }

      if (tok.value === 'export' && isTopLevelToken(tok)) {
        const n1 = nextSigIndex(tokens, idx + 1);
        if (n1 === -1) return null;
        const t1 = tokens[n1]!;

        if (t1.value === '*') {
          let cursor = nextSigIndex(tokens, n1 + 1);
          let nsExportName: string | null = null;
          if (cursor !== -1 && tokens[cursor]!.kind === 'ident' && tokens[cursor]!.value === 'as') {
            const aliasIdx = nextSigIndex(tokens, cursor + 1);
            if (aliasIdx === -1) return null;
            const aliasTok = tokens[aliasIdx]!;
            nsExportName =
              aliasTok.kind === 'string' ? unquoteStringLiteral(aliasTok.value) : aliasTok.value;
            cursor = nextSigIndex(tokens, aliasIdx + 1);
          }
          if (cursor === -1 || tokens[cursor]!.value !== 'from') return null;
          const specIdx = nextSigIndex(tokens, cursor + 1);
          if (specIdx === -1 || tokens[specIdx]!.kind !== 'string') return null;
          const spec = unquoteStringLiteral(tokens[specIdx]!.value);
          const target = resolveRelativeModuleSpec(modPath, spec);
          if (target === null || !decodedSources.has(target)) return null;
          const stmtEndTokIdx = consumeOptionalImportAttributesAndSemi(tokens, specIdx + 1);
          const endPos = tokens[stmtEndTokIdx - 1]!.end;
          if (nsExportName !== null) {
            const depVar = ensureInternalDepVar(target);
            exportGetters.set(nsExportName, `() => ${depVar}`);
          } else {
            ensureInternalDepVar(target, true);
            starReexportTargets.push(target);
          }
          patches.push({ start: tok.start, end: endPos, text: '' });
          markRemovedTokens(idx, endPos);
          continue;
        }

        if (t1.value === '{') {
          let closeBrace = -1;
          for (let b = n1 + 1; b < tokens.length; b += 1) {
            if (tokens[b]!.value === '}' && tokens[b]!.braceDepth === 0) {
              closeBrace = b;
              break;
            }
          }
          if (closeBrace === -1) return null;
          const specList = parseNamedSpecifiersList(tokens, n1, closeBrace);
          const afterClose = nextSigIndex(tokens, closeBrace + 1);
          if (
            afterClose !== -1 &&
            isTopLevelToken(tokens[afterClose]!) &&
            tokens[afterClose]!.kind === 'ident' &&
            tokens[afterClose]!.value === 'from'
          ) {
            const specIdx = nextSigIndex(tokens, afterClose + 1);
            if (specIdx === -1 || tokens[specIdx]!.kind !== 'string') return null;
            const spec = unquoteStringLiteral(tokens[specIdx]!.value);
            const target = resolveRelativeModuleSpec(modPath, spec);
            if (target === null || !decodedSources.has(target)) return null;
            const depVar = ensureInternalDepVar(target);
            for (const item of specList) {
              exportGetters.set(item.right, `() => ${depVar}[${JSON.stringify(item.left)}]`);
            }
            const stmtEndTokIdx = consumeOptionalImportAttributesAndSemi(tokens, specIdx + 1);
            const endPos = tokens[stmtEndTokIdx - 1]!.end;
            patches.push({ start: tok.start, end: endPos, text: '' });
            markRemovedTokens(idx, endPos);
            continue;
          }

          for (const item of specList) {
            const mappedLocal = importedBindings.get(item.left) ?? item.left;
            exportGetters.set(item.right, `() => (${mappedLocal})`);
          }
          let endPos = tokens[closeBrace]!.end;
          if (afterClose !== -1 && isTopLevelToken(tokens[afterClose]!) && tokens[afterClose]!.value === ';') {
            endPos = tokens[afterClose]!.end;
          }
          patches.push({ start: tok.start, end: endPos, text: '' });
          markRemovedTokens(idx, endPos);
          continue;
        }

        if (t1.kind === 'ident' && t1.value === 'default') {
          const d1Idx = nextSigIndex(tokens, n1 + 1);
          if (d1Idx === -1) return null;
          const d1 = tokens[d1Idx]!;
          const d2Idx = nextSigIndex(tokens, d1Idx + 1);
          const d2 = d2Idx !== -1 ? tokens[d2Idx]! : null;

          const isAsyncFn =
            d1.kind === 'ident' &&
            d1.value === 'async' &&
            d2 !== null &&
            d2.kind === 'ident' &&
            d2.value === 'function' &&
            !hasLineBreakBetween(tokens, d1Idx, d2Idx);
          const isPlainFn = d1.kind === 'ident' && d1.value === 'function';

          if (isAsyncFn || isPlainFn) {
            const fnTokIdx = isAsyncFn ? d2Idx : d1Idx;
            let afterFnIdx = nextSigIndex(tokens, fnTokIdx + 1);
            if (afterFnIdx !== -1 && tokens[afterFnIdx]!.value === '*') {
              afterFnIdx = nextSigIndex(tokens, afterFnIdx + 1);
            }
            if (afterFnIdx !== -1 && tokens[afterFnIdx]!.kind === 'ident') {
              const fnName = tokens[afterFnIdx]!.value;
              exportGetters.set('default', `() => ${fnName}`);
              patches.push({ start: tok.start, end: d1.start, text: '' });
              markRemovedTokens(idx, d1.start);
            } else if (afterFnIdx !== -1) {
              exportGetters.set('default', '() => __kimi_default');
              patches.push({
                start: tok.start,
                end: tokens[afterFnIdx]!.start,
                text: `${rawCode.slice(d1.start, tokens[afterFnIdx]!.start)} __kimi_default `,
              });
              markRemovedTokens(idx, tokens[afterFnIdx]!.start);
            }
            continue;
          }

          if (d1.kind === 'ident' && d1.value === 'class') {
            const afterClsIdx = nextSigIndex(tokens, d1Idx + 1);
            if (
              afterClsIdx !== -1 &&
              tokens[afterClsIdx]!.kind === 'ident' &&
              tokens[afterClsIdx]!.value !== 'extends'
            ) {
              const clsName = tokens[afterClsIdx]!.value;
              exportGetters.set('default', `() => ${clsName}`);
              patches.push({ start: tok.start, end: d1.start, text: '' });
              markRemovedTokens(idx, d1.start);
            } else {
              exportGetters.set('default', '() => __kimi_default');
              patches.push({
                start: tok.start,
                end: d1.end,
                text: 'class __kimi_default',
              });
              markRemovedTokens(idx, d1.end);
            }
            continue;
          }

          exportGetters.set('default', '() => __kimi_default');
          patches.push({ start: tok.start, end: t1.end, text: 'const __kimi_default =' });
          markRemovedTokens(idx, t1.end);
          continue;
        }

        if (t1.kind === 'ident' && (t1.value === 'const' || t1.value === 'let' || t1.value === 'var')) {
          const extracted = extractVarDeclarationNames(tokens, n1);
          for (const vName of extracted.names) {
            exportGetters.set(vName, `() => ${vName}`);
          }
          patches.push({ start: tok.start, end: t1.start, text: '' });
          markRemovedTokens(idx, t1.start);
          continue;
        }

        const n2Idx = nextSigIndex(tokens, n1 + 1);
        const isExportAsyncFn =
          t1.kind === 'ident' &&
          t1.value === 'async' &&
          n2Idx !== -1 &&
          tokens[n2Idx]!.kind === 'ident' &&
          tokens[n2Idx]!.value === 'function';
        const isExportFn = t1.kind === 'ident' && t1.value === 'function';
        const isExportClass = t1.kind === 'ident' && t1.value === 'class';

        if (isExportAsyncFn || isExportFn || isExportClass) {
          const kwIdx = isExportAsyncFn ? n2Idx : n1;
          let nameIdx = nextSigIndex(tokens, kwIdx + 1);
          if (!isExportClass && nameIdx !== -1 && tokens[nameIdx]!.value === '*') {
            nameIdx = nextSigIndex(tokens, nameIdx + 1);
          }
          if (nameIdx === -1 || tokens[nameIdx]!.kind !== 'ident') return null;
          const declName = tokens[nameIdx]!.value;
          exportGetters.set(declName, `() => ${declName}`);
          patches.push({ start: tok.start, end: t1.start, text: '' });
          markRemovedTokens(idx, t1.start);
          continue;
        }
      }
    }

    if (importedBindings.size > 0) {
      const localScopes: Array<Set<string>> = [new Set()];
      let pendingBlockBindings: string[] = [];
      const exprArrowScopes: Array<{
        readonly names: Set<string>;
        readonly braceDepth: number;
        readonly parenDepth: number;
        readonly bracketDepth: number;
      }> = [];
      const objectBraceFlags: boolean[] = [];
      const ternaryStack: number[] = [0];

      for (let idx = 0; idx < tokens.length; idx += 1) {
        if (removedTokenFlags[idx] === 1) continue;
        const tok = tokens[idx]!;
        if (tok.kind === 'ws' || tok.kind === 'comment') continue;

        while (exprArrowScopes.length > 0) {
          const topArrow = exprArrowScopes[exprArrowScopes.length - 1]!;
          const sameDepth =
            tok.braceDepth === topArrow.braceDepth &&
            tok.parenDepth === topArrow.parenDepth &&
            tok.bracketDepth === topArrow.bracketDepth;
          const shallower =
            tok.braceDepth < topArrow.braceDepth ||
            tok.parenDepth < topArrow.parenDepth ||
            tok.bracketDepth < topArrow.bracketDepth;
          if (
            shallower ||
            (sameDepth &&
              tok.kind === 'punct' &&
              (tok.value === ',' || tok.value === ';' || tok.value === ')' || tok.value === ']' || tok.value === '}'))
          ) {
            exprArrowScopes.pop();
          } else {
            break;
          }
        }

        if (tok.kind === 'punct') {
          if (tok.value === '=>') {
            let prevIdx = idx - 1;
            while (prevIdx >= 0 && (tokens[prevIdx]!.kind === 'ws' || tokens[prevIdx]!.kind === 'comment')) {
              prevIdx -= 1;
            }
            const arrowParams: string[] = [];
            if (prevIdx >= 0 && tokens[prevIdx]!.kind === 'ident') {
              arrowParams.push(tokens[prevIdx]!.value);
              const paramTok = tokens[prevIdx]!;
              for (let p = patches.length - 1; p >= 0; p -= 1) {
                if (patches[p]!.start === paramTok.start && patches[p]!.end === paramTok.end) {
                  patches.splice(p, 1);
                  break;
                }
              }
            } else if (prevIdx >= 0 && tokens[prevIdx]!.value === ')') {
              const targetDepth = tokens[prevIdx]!.parenDepth;
              let openParen = prevIdx - 1;
              while (openParen >= 0) {
                if (tokens[openParen]!.value === '(' && tokens[openParen]!.parenDepth === targetDepth) {
                  break;
                }
                openParen -= 1;
              }
              if (openParen >= 0) {
                const openStart = tokens[openParen]!.start;
                const closeEnd = tokens[prevIdx]!.end;
                for (let p = patches.length - 1; p >= 0; p -= 1) {
                  if (patches[p]!.start >= openStart && patches[p]!.end <= closeEnd) {
                    patches.splice(p, 1);
                  }
                }
                for (let k = openParen + 1; k < prevIdx; k += 1) {
                  const pt = tokens[k]!;
                  if (pt.kind === 'ident' && pt.parenDepth === targetDepth + 1) {
                    let prevK = k - 1;
                    while (
                      prevK > openParen &&
                      (tokens[prevK]!.kind === 'ws' || tokens[prevK]!.kind === 'comment')
                    ) {
                      prevK -= 1;
                    }
                    const prevVal = tokens[prevK]!.value;
                    if (prevVal === '(' || prevVal === ',' || prevVal === '...') {
                      arrowParams.push(pt.value);
                    }
                  }
                }
              }
            }
            if (arrowParams.length > 0) {
              const afterArrow = nextSigIndex(tokens, idx + 1);
              if (afterArrow !== -1 && tokens[afterArrow]!.value === '{') {
                pendingBlockBindings.push(...arrowParams);
              } else {
                exprArrowScopes.push({
                  names: new Set(arrowParams),
                  braceDepth: tok.braceDepth,
                  parenDepth: tok.parenDepth,
                  bracketDepth: tok.bracketDepth,
                });
              }
            }
          } else if (tok.value === '{') {
            const nextScope = new Set<string>(pendingBlockBindings);
            pendingBlockBindings = [];
            localScopes.push(nextScope);
            objectBraceFlags.push(tok.isObjectBrace === true);
            ternaryStack.push(0);
          } else if (tok.value === '}') {
            if (localScopes.length > 1) localScopes.pop();
            objectBraceFlags.pop();
            if (ternaryStack.length > 1) ternaryStack.pop();
          } else if (tok.value === '(' || tok.value === '[') {
            ternaryStack.push(0);
          } else if (tok.value === ')' || tok.value === ']') {
            if (ternaryStack.length > 1) ternaryStack.pop();
          } else if (tok.value === '?') {
            ternaryStack[ternaryStack.length - 1]! += 1;
          } else if (tok.value === ':' && ternaryStack[ternaryStack.length - 1]! > 0) {
            ternaryStack[ternaryStack.length - 1]! -= 1;
          }
          continue;
        }

        if (tok.kind === 'ident') {
          if (
            (tok.value === 'const' || tok.value === 'let' || tok.value === 'var') &&
            localScopes.length > 1
          ) {
            const nextId = nextSigIndex(tokens, idx + 1);
            if (nextId !== -1 && tokens[nextId]!.kind === 'ident') {
              localScopes[localScopes.length - 1]!.add(tokens[nextId]!.value);
            }
            continue;
          }
          if (tok.value === 'function' || tok.value === 'catch') {
            let pIdx = nextSigIndex(tokens, idx + 1);
            if (tok.value === 'function' && pIdx !== -1 && tokens[pIdx]!.value === '*') {
              pIdx = nextSigIndex(tokens, pIdx + 1);
            }
            if (tok.value === 'function' && pIdx !== -1 && tokens[pIdx]!.kind === 'ident') {
              localScopes[localScopes.length - 1]!.add(tokens[pIdx]!.value);
              pIdx = nextSigIndex(tokens, pIdx + 1);
            }
            if (pIdx !== -1 && tokens[pIdx]!.value === '(') {
              const targetDepth = tokens[pIdx]!.parenDepth;
              const paramNames: string[] = [];
              let k = pIdx + 1;
              while (k < tokens.length) {
                const pt = tokens[k]!;
                if (pt.value === ')' && pt.parenDepth === targetDepth) break;
                if (pt.kind === 'ident' && pt.parenDepth === targetDepth + 1) {
                  let prevK = k - 1;
                  while (prevK > pIdx && (tokens[prevK]!.kind === 'ws' || tokens[prevK]!.kind === 'comment')) {
                    prevK -= 1;
                  }
                  const prevVal = tokens[prevK]!.value;
                  if (prevVal === '(' || prevVal === ',' || prevVal === '...') {
                    paramNames.push(pt.value);
                  }
                }
                k += 1;
              }
              pendingBlockBindings.push(...paramNames);
            }
            continue;
          }

          const mappedExpr = importedBindings.get(tok.value);
          if (mappedExpr === undefined) continue;
          const isShadowed =
            pendingBlockBindings.includes(tok.value) ||
            localScopes.some((s) => s.has(tok.value)) ||
            exprArrowScopes.some((s) => s.names.has(tok.value));
          if (isShadowed) continue;

          let prevSigIdx = idx - 1;
          while (
            prevSigIdx >= 0 &&
            (tokens[prevSigIdx]!.kind === 'ws' || tokens[prevSigIdx]!.kind === 'comment')
          ) {
            prevSigIdx -= 1;
          }
          const prevTok =
            prevSigIdx >= 0 && removedTokenFlags[prevSigIdx] === 0 ? tokens[prevSigIdx]! : null;
          if (prevTok !== null && (prevTok.value === '.' || prevTok.value === '?.')) {
            continue;
          }

          const nextIdx = nextSigIndex(tokens, idx + 1);
          const nextTok =
            nextIdx !== -1 && removedTokenFlags[nextIdx] === 0 ? tokens[nextIdx]! : null;

          const activeTernary = ternaryStack[ternaryStack.length - 1]! > 0;
          if (nextTok !== null && nextTok.value === ':' && !activeTernary) {
            continue;
          }

          const inImmediateObjectBrace =
            objectBraceFlags.length > 0 &&
            objectBraceFlags[objectBraceFlags.length - 1] === true &&
            tok.braceDepth === objectBraceFlags.length;

          if (
            inImmediateObjectBrace &&
            prevTok !== null &&
            (prevTok.value === '{' || prevTok.value === ',') &&
            nextTok !== null &&
            (nextTok.value === ',' || nextTok.value === '}')
          ) {
            patches.push({
              start: tok.start,
              end: tok.end,
              text: `${tok.value}: (${mappedExpr})`,
            });
            continue;
          }

          if (nextTok !== null && nextTok.value === '(') {
            patches.push({
              start: tok.start,
              end: tok.end,
              text: `(0, ${mappedExpr})`,
            });
            continue;
          }

          patches.push({
            start: tok.start,
            end: tok.end,
            text: `(${mappedExpr})`,
          });
        }
      }
    }

    const sortedPatches = patches.toSorted((a, b) => a.start - b.start);
    let cursorPos = 0;
    let bodyText = '';
    for (const patch of sortedPatches) {
      if (patch.start < cursorPos) continue;
      bodyText += rawCode.slice(cursorPos, patch.start) + patch.text;
      cursorPos = patch.end;
    }
    bodyText += rawCode.slice(cursorPos);

    const headerLines: string[] = [];
    if (depVarByTarget.size > 0) {
      headerLines.push(`let ${[...depVarByTarget.values()].join(', ')};`);
    }
    if (exportGetters.size > 0) {
      const getterEntries = [...exportGetters.entries()].map(
        ([expKey, getterFn]) => `${JSON.stringify(expKey)}: ${getterFn}`,
      );
      headerLines.push(`__def(__exports, { ${getterEntries.join(', ')} });`);
    }
    for (const loadOp of orderedLoads) {
      headerLines.push(`${loadOp.depVar} = await __load(${JSON.stringify(loadOp.targetPath)});`);
      if (loadOp.reexportAll === true) {
        headerLines.push(`__reexport(__exports, ${loadOp.depVar});`);
      }
    }

    const factoryCode = [
      'async function(__exports, __load, __def, __reexport) {',
      ...headerLines,
      bodyText,
      '}',
    ].join('\n');

    return {
      factoryCode,
      directExportNames: [...exportGetters.keys()],
      starReexportTargets,
      externalTopImports,
    };
  }

  function linkDecodedModules(
    entryPath: string,
    decodedModules: ReadonlyMap<string, string>,
  ): string | null {
    const entryKey = normalizePosixRelPath(entryPath);
    if (!entryKey || !decodedModules.has(entryKey)) return null;

    const compiledByPath = new Map<string, CompiledSingleModule>();
    for (const [modPath, source] of decodedModules.entries()) {
      const compiled = compileSingleModule(modPath, source, decodedModules);
      if (compiled === null) return null;
      compiledByPath.set(modPath, compiled);
    }

    const collectModuleExportNames = (
      modPath: string,
      visited = new Set<string>(),
    ): Set<string> => {
      const names = new Set<string>();
      if (visited.has(modPath)) return names;
      visited.add(modPath);
      const compiled = compiledByPath.get(modPath);
      if (!compiled) return names;
      for (const direct of compiled.directExportNames) {
        names.add(direct);
      }
      for (const starTarget of compiled.starReexportTargets) {
        for (const inherited of collectModuleExportNames(starTarget, visited)) {
          if (inherited !== 'default') {
            names.add(inherited);
          }
        }
      }
      return names;
    };

    const entryExports = collectModuleExportNames(entryKey);
    const hoistedExternalImports: string[] = [];
    for (const mod of compiledByPath.values()) {
      for (const extImp of mod.externalTopImports) {
        if (!hoistedExternalImports.includes(extImp)) {
          hoistedExternalImports.push(extImp);
        }
      }
    }

    const moduleTableEntries = [...compiledByPath.entries()].map(
      ([modPath, mod]) => `${JSON.stringify(modPath)}: ${mod.factoryCode}`,
    );

    const exportLines: string[] = [];
    let aliasSeq = 0;
    for (const expName of entryExports) {
      if (expName === 'default') {
        exportLines.push('export default __kimiEntry["default"];');
      } else if (isValidIdentifierName(expName)) {
        exportLines.push(`export const ${expName} = __kimiEntry[${JSON.stringify(expName)}];`);
      } else {
        const tmpVar = `__kimi_exp_${aliasSeq++}`;
        exportLines.push(`const ${tmpVar} = __kimiEntry[${JSON.stringify(expName)}];`);
        exportLines.push(`export { ${tmpVar} as ${JSON.stringify(expName)} };`);
      }
    }

    return [
      ...hoistedExternalImports,
      `const __kimiModules = {\n${moduleTableEntries.join(',\n')}\n};`,
      'const __kimiRegistry = new Map();',
      'function __kimiDef(target, getters) {',
      '  for (const [key, getter] of Object.entries(getters)) {',
      '    if (!Object.prototype.hasOwnProperty.call(target, key)) {',
      '      Object.defineProperty(target, key, { enumerable: true, configurable: true, get: getter });',
      '    }',
      '  }',
      '}',
      'function __kimiReexport(target, source) {',
      '  if (!source) return;',
      '  for (const key of Object.keys(source)) {',
      '    if (key === "default" || Object.prototype.hasOwnProperty.call(target, key)) continue;',
      '    Object.defineProperty(target, key, { enumerable: true, configurable: true, get: () => source[key] });',
      '  }',
      '}',
      'async function __kimiLoad(modId, ancestors = new Set()) {',
      '  let rec = __kimiRegistry.get(modId);',
      '  if (!rec) {',
      '    const factory = __kimiModules[modId];',
      '    if (typeof factory !== "function") {',
      '      throw new TypeError("Missing inline plugin module: " + modId);',
      '    }',
      '    const ns = Object.create(null);',
      '    Object.defineProperty(ns, Symbol.toStringTag, { value: "Module" });',
      '    rec = { exports: ns, loaded: false, promise: null };',
      '    __kimiRegistry.set(modId, rec);',
      '  }',
      '  if (rec.loaded || ancestors.has(modId)) {',
      '    return rec.exports;',
      '  }',
      '  if (rec.promise !== null) {',
      '    return rec.promise;',
      '  }',
      '  const nextAncestors = new Set(ancestors);',
      '  nextAncestors.add(modId);',
      '  const factory = __kimiModules[modId];',
      '  rec.promise = (async () => {',
      '    await factory(rec.exports, (depId) => __kimiLoad(depId, nextAncestors), __kimiDef, __kimiReexport);',
      '    rec.loaded = true;',
      '    return rec.exports;',
      '  })();',
      '  return rec.promise;',
      '}',
      `const __kimiEntry = await __kimiLoad(${JSON.stringify(entryKey)});`,
      ...exportLines,
      '',
    ].join('\n');
  }

  function decodeBase64Utf8(b64: string): string {
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      return Buffer.from(b64, 'base64').toString('utf8');
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function buildLinkedEntrySourceFromModuleMap(payload: unknown): string | null {
    if (!payload || typeof payload !== 'object') return null;
    const obj = payload as InlineEsmModuleMapPayload;
    if (typeof obj.linkedEntryBase64 === 'string' && obj.linkedEntryBase64.length > 0) {
      return decodeBase64Utf8(obj.linkedEntryBase64);
    }
    const entryKey = normalizePosixRelPath(obj.entry);
    const rawModules = obj.modules;
    if (!entryKey || !rawModules || typeof rawModules !== 'object') return null;
    const decodedSources = new Map<string, string>();
    for (const [key, b64] of Object.entries(rawModules as Record<string, unknown>)) {
      const norm = normalizePosixRelPath(key);
      if (norm && typeof b64 === 'string') {
        decodedSources.set(norm, decodeBase64Utf8(b64));
      }
    }
    return linkDecodedModules(entryKey, decodedSources);
  }

  return {
    extractRelativeSpecifiers,
    linkDecodedModules,
    buildLinkedEntrySourceFromModuleMap,
  };
}

const sharedInlineEsmLinker = createInlineEsmLinker();

export const extractRelativeEsmSpecifiers = sharedInlineEsmLinker.extractRelativeSpecifiers;
export const linkInlinePluginModules = sharedInlineEsmLinker.linkDecodedModules;
export const buildLinkedEntrySourceFromModuleMap =
  sharedInlineEsmLinker.buildLinkedEntrySourceFromModuleMap;
