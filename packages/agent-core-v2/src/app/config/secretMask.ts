import { parse as parseTomlValue, stringify as stringifyToml } from 'smol-toml';
import { type AST, parseTOML, traverseNodes } from 'toml-eslint-parser';

import { withoutByteOrderMark } from '../../_base/text/encoding';
import { describeTomlSyntaxError } from './toml';
import { enclosingKeyPath } from './tomlWriteback';

type PathSegment = string | number;

interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface SecretSpan {
  readonly start: number;
  readonly end: number;
  readonly secret: string;
  readonly priority: number;
}

interface StringLeaf {
  readonly start: number;
  readonly end: number;
  readonly whole: boolean;
  readonly raw: string;
  readonly value: string;
}

export interface MaskedConfigSecrets {
  readonly maskedText: string;
  readonly tokenValues: ReadonlyMap<string, string>;
  readonly tokenLiterals: ReadonlyMap<string, string>;
  readonly placeholderCount: number;
  readonly nonce: string;
  readonly originalText: string;
}

export type RestoreConfigSecretsResult =
  | { readonly ok: true; readonly text: string; readonly resolvedCount: number }
  | { readonly ok: false; readonly error: string };

const EXEMPT_KEY_WORDS = new Set(['env', 'file', 'path', 'dir', 'sock', 'socket']);
const HEADER_CONTAINERS = new Set(['custom_headers', 'customheaders', 'headers']);
const KEY_PREV_WORDS = new Set([
  'private',
  'signing',
  'secret',
  'access',
  'auth',
  'encryption',
  'master',
  'client',
  'session',
  'ssh',
]);

const CONTENT_RULES: readonly {
  readonly priority: number;
  readonly regex: RegExp;
  readonly span: (match: RegExpMatchArray) => { start: number; end: number; secret: string } | undefined;
}[] = [
  {
    priority: 0,
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    span: wholeMatchSpan,
  },
  {
    priority: 1,
    regex: /([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#\s@]*:)([^@/?#\s]+)@/g,
    span: prefixedSecretSpan,
  },
  {
    priority: 2,
    regex: /([?&#](?:api[-_]?key|key|token|access[-_]?token|auth[-_]?token|secret|password|passwd|sig|signature|credential)=)([^&#\s]*)/gi,
    span: prefixedSecretSpan,
  },
  {
    priority: 3,
    regex: /((?:^|[\s"'])--?(?:api[-_]?key|auth[-_]?token|access[-_]?token|token|secret|password)=)([^\s"']+)/gi,
    span: prefixedSecretSpan,
  },
  {
    priority: 4,
    regex: /((?:^|[\s"'])--?(?:api[-_]?key|auth[-_]?token|access[-_]?token|token|password|passwd|secret)[\t ]+)([A-Za-z0-9._~+/][A-Za-z0-9._~+/=-]{5,})/g,
    span: prefixedSecretSpan,
  },
  {
    priority: 5,
    regex: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{6,})/gi,
    span: prefixedSecretSpan,
  },
  {
    priority: 6,
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 7,
    regex: /\bsk-[A-Za-z0-9_-]{12,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 8,
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 9,
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 10,
    regex: /\bglpat-[A-Za-z0-9_-]{15,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 11,
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 12,
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 13,
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    span: wholeMatchSpan,
  },
];

function prefixedSecretSpan(
  m: RegExpMatchArray,
): { start: number; end: number; secret: string } | undefined {
  const prefix = m[1] ?? '';
  const secret = m[2] ?? '';
  if (secret.length === 0) return undefined;
  const start = (m.index ?? 0) + prefix.length;
  return { start, end: start + secret.length, secret };
}

function wholeMatchSpan(m: RegExpMatchArray): { start: number; end: number; secret: string } {
  const text = m[0];
  const index = m.index ?? 0;
  return { start: index, end: index + text.length, secret: text };
}

export function formatConfigTomlParseError(error: unknown): string {
  const base = describeTomlSyntaxError(error);
  if (typeof error === 'object' && error !== null) {
    const lineNumber = 'lineNumber' in error ? (error as { lineNumber?: unknown }).lineNumber : undefined;
    const column = 'column' in error ? (error as { column?: unknown }).column : undefined;
    if (
      typeof lineNumber === 'number' &&
      typeof column === 'number' &&
      !base.includes('(line ')
    ) {
      return `${base} (line ${String(lineNumber)}, column ${String(column)})`;
    }
  }
  return base;
}

export function maskConfigSecrets(
  rawText: string,
  options?: { readonly nonce?: string },
): MaskedConfigSecrets {
  const text = withoutByteOrderMark(rawText);
  const baseNonce = options?.nonce ?? 'local';
  let nonce = baseNonce;
  let suffix = 0;
  while (text.includes(noncePrefix(nonce))) {
    suffix += 1;
    nonce = `${baseNonce}_${String(suffix)}`;
  }
  const prefix = noncePrefix(nonce);
  const byValue = new Map<string, string>();
  const tokenValues = new Map<string, string>();
  const tokenLiterals = new Map<string, string>();
  let nextTokenId = 1;

  const tokenFor = (secret: string): string => {
    const existing = byValue.get(secret);
    if (existing !== undefined) return existing;
    const candidate = `${prefix}${String(nextTokenId)}__`;
    nextTokenId += 1;
    byValue.set(secret, candidate);
    tokenValues.set(candidate, secret);
    return candidate;
  };

  if (text.trim().length === 0) {
    return { maskedText: text, tokenValues, tokenLiterals, placeholderCount: 0, nonce, originalText: text };
  }

  const ast = parseTOML(text, { tomlVersion: '1.1' });
  const leaves: StringLeaf[] = [];
  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== 'TOMLValue' || node.kind !== 'string') return;
      const keyPath = enclosingKeyPath(node.parent);
      leaves.push({
        start: node.range[0],
        end: node.range[1],
        whole: shouldMaskWholeValue(keyPath),
        raw: text.slice(node.range[0], node.range[1]),
        value: decodeTomlStringText(text.slice(node.range[0], node.range[1]), node.value),
      });
    },
    leaveNode() {},
  });

  for (const leaf of leaves) {
    if (leaf.value.length > 0 && leaf.whole) {
      const token = tokenFor(leaf.value);
      if (!tokenLiterals.has(token)) tokenLiterals.set(token, leaf.raw);
    }
  }

  const knownSecrets = [...tokenValues.values()]
    .filter((secret) => secret.length >= 4)
    .toSorted((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  const knownSpans = (value: string): SecretSpan[] => findKnownSecretSpans(value, knownSecrets);

  const edits: TextEdit[] = [];
  let placeholderCount = 0;
  for (const leaf of leaves) {
    if (leaf.value.length === 0) continue;
    if (leaf.whole) {
      const token = tokenFor(leaf.value);
      edits.push({ start: leaf.start, end: leaf.end, text: serializeTomlString(token) });
      placeholderCount += 1;
      continue;
    }
    const masked = maskContentSubstrings(leaf.value, tokenFor, knownSpans(leaf.value));
    if (masked.text !== leaf.value) {
      edits.push({ start: leaf.start, end: leaf.end, text: serializeTomlString(masked.text) });
      placeholderCount += masked.count;
    }
  }

  for (const comment of ast.comments) {
    const raw = text.slice(comment.range[0], comment.range[1]);
    const masked = maskContentSubstrings(raw, tokenFor, knownSpans(raw));
    if (masked.text !== raw) {
      edits.push({ start: comment.range[0], end: comment.range[1], text: masked.text });
      placeholderCount += masked.count;
    }
  }

  return {
    maskedText: applyTextEdits(text, edits),
    tokenValues,
    tokenLiterals,
    placeholderCount,
    nonce,
    originalText: text,
  };
}

export function restoreConfigSecrets(
  rawDraftText: string,
  source: Pick<MaskedConfigSecrets, 'tokenValues' | 'tokenLiterals' | 'nonce' | 'originalText'>,
): RestoreConfigSecretsResult {
  const prefix = noncePrefix(source.nonce);
  for (const token of source.tokenValues.keys()) {
    if (!token.startsWith(prefix)) {
      return { ok: false, error: 'Secret placeholder values do not match the draft nonce.' };
    }
  }
  for (const token of source.tokenLiterals.keys()) {
    if (!source.tokenValues.has(token)) {
      return { ok: false, error: 'Secret placeholder literals do not match placeholder values.' };
    }
  }

  const draftText = withoutByteOrderMark(rawDraftText);
  let ast: AST.TOMLProgram;
  try {
    ast = parseTOML(draftText, { tomlVersion: '1.1' });
  } catch (error) {
    return { ok: false, error: `Candidate is not valid TOML: ${formatConfigTomlParseError(error)}` };
  }

  const tokenPattern = `${escapeRegExp(prefix)}\\d+__`;
  const edits: TextEdit[] = [];
  let resolvedCount = 0;

  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== 'TOMLValue' || node.kind !== 'string') return;
      const raw = draftText.slice(node.range[0], node.range[1]);
      const value = decodeTomlStringText(raw, node.value);
      const literal = source.tokenLiterals.get(value);
      if (literal !== undefined) {
        resolvedCount += 1;
        edits.push({ start: node.range[0], end: node.range[1], text: literal });
        return;
      }
      const tokens = value.match(new RegExp(tokenPattern, 'g'));
      if (tokens === null || tokens.length === 0) return;
      resolvedCount += tokens.length;
      const next = value.replaceAll(
        new RegExp(tokenPattern, 'g'),
        (token) => source.tokenValues.get(token) ?? token,
      );
      edits.push({ start: node.range[0], end: node.range[1], text: serializeTomlString(next) });
    },
    leaveNode() {},
  });

  for (const comment of ast.comments) {
    const raw = draftText.slice(comment.range[0], comment.range[1]);
    const tokens = raw.match(new RegExp(tokenPattern, 'g'));
    if (tokens === null || tokens.length === 0) continue;
    resolvedCount += tokens.length;
    const next = raw.replaceAll(
      new RegExp(tokenPattern, 'g'),
      (token) => source.tokenValues.get(token) ?? token,
    );
    edits.push({ start: comment.range[0], end: comment.range[1], text: next });
  }

  const restoredText = applyTextEdits(draftText, edits);
  const allowedOriginalLiterals = new Set(
    source.originalText.match(/__KIMI_SECRET_[A-Za-z0-9_]+_\d+__/g) ?? [],
  );
  for (const match of restoredText.matchAll(/__KIMI_SECRET_[A-Za-z0-9_]+_\d+__/g)) {
    if (!allowedOriginalLiterals.has(match[0])) {
      return {
        ok: false,
        error: `Unresolved or unknown secret placeholder ${match[0]} in candidate. Re-run the draft command and apply your edits without placeholders from older drafts.`,
      };
    }
  }

  try {
    parseTOML(restoredText, { tomlVersion: '1.1' });
  } catch (error) {
    return {
      ok: false,
      error: `Restored candidate is not valid TOML: ${formatConfigTomlParseError(error)}`,
    };
  }

  return { ok: true, text: restoredText, resolvedCount };
}

export function redactSecretValues(text: string, secrets: Iterable<string>): string {
  const unique = [...new Set([...secrets].filter((secret) => secret.length > 0))].toSorted(
    (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0),
  );
  let out = text;
  for (const secret of unique) {
    out = out.replaceAll(secret, '[redacted]');
  }
  return out;
}

export function formatSecretPreview(secret: string): string {
  const chars = Array.from(secret);
  const sepIndex = chars.findIndex((ch) => ch === '-' || ch === '_');
  const prefix = sepIndex >= 1 && sepIndex <= 3 ? chars.slice(0, sepIndex + 1).join('') : '';
  const hiddenCount = chars.length - Array.from(prefix).length - 4;
  if (hiddenCount < 8) return '********';
  return `${prefix}...${chars.slice(-4).join('')}`;
}

function noncePrefix(nonce: string): string {
  return `__KIMI_SECRET_${nonce}_`;
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function shouldMaskWholeValue(keyPath: readonly PathSegment[]): boolean {
  const stringKeys = keyPath.filter((segment): segment is string => typeof segment === 'string');
  const key = stringKeys.at(-1);
  if (key === undefined) return false;
  const words = keyWords(key);
  if (words.length === 0 || words.some((word) => EXEMPT_KEY_WORDS.has(word))) return false;

  const parent = stringKeys.length >= 2 ? stringKeys.at(-2)!.toLowerCase() : '';
  if (HEADER_CONTAINERS.has(parent) && (words.includes('auth') || words.at(-1) === 'key')) {
    return true;
  }

  const compact = words.join('');
  if (
    compact.includes('password') ||
    compact.includes('passwd') ||
    compact.includes('passphrase') ||
    compact.endsWith('pwd') ||
    compact === 'pgpass' ||
    words.includes('secret') ||
    words.includes('authorization') ||
    words.includes('cookie') ||
    words.includes('cookies') ||
    words.includes('credential') ||
    words.includes('credentials')
  ) {
    return true;
  }
  const last = words.at(-1);
  if (last === 'token' || last === 'pass') return true;
  if (compact.includes('apikey')) return true;
  const prev = words.at(-2);
  return last === 'key' && prev !== undefined && KEY_PREV_WORDS.has(prev);
}

function keyWords(key: string): string[] {
  const spaced = key.replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll(/([A-Z]+)([A-Z][a-z])/g, '$1_$2');
  return spaced
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

function findKnownSecretSpans(value: string, knownSecrets: readonly string[]): SecretSpan[] {
  const spans: SecretSpan[] = [];
  for (const secret of knownSecrets) {
    let from = 0;
    for (;;) {
      const index = value.indexOf(secret, from);
      if (index === -1) break;
      spans.push({ start: index, end: index + secret.length, secret, priority: -1 });
      from = index + secret.length;
    }
  }
  return spans;
}

function maskContentSubstrings(
  value: string,
  tokenFor: (secret: string) => string,
  extraSpans: readonly SecretSpan[],
): { text: string; count: number } {
  const candidates: SecretSpan[] = [...extraSpans];
  for (const rule of CONTENT_RULES) {
    for (const match of value.matchAll(rule.regex)) {
      const span = rule.span(match);
      if (span !== undefined && span.secret.length > 0) {
        candidates.push({ ...span, priority: rule.priority });
      }
    }
  }
  candidates.sort((a, b) => a.start - b.start || a.priority - b.priority || b.end - a.end);

  const accepted: SecretSpan[] = [];
  let cursor = 0;
  for (const candidate of candidates) {
    if (candidate.start < cursor || candidate.end <= candidate.start) continue;
    accepted.push(candidate);
    cursor = candidate.end;
  }
  if (accepted.length === 0) return { text: value, count: 0 };

  let out = '';
  let pos = 0;
  for (const span of accepted) {
    out += value.slice(pos, span.start) + tokenFor(span.secret);
    pos = span.end;
  }
  return { text: out + value.slice(pos), count: accepted.length };
}

function decodeTomlStringText(raw: string, fallback: string): string {
  try {
    const parsed = parseTomlValue(`value = ${raw}`) as { value?: unknown };
    return typeof parsed.value === 'string' ? parsed.value : fallback;
  } catch {
    return fallback;
  }
}

function serializeTomlString(value: string): string {
  if (value.includes('\n') || value.includes('\r')) {
    return `"""\n${escapeMultilineBody(value)}"""`;
  }
  const serialized = stringifyToml({ value });
  if (!serialized.startsWith('value = ')) {
    throw new Error('Failed to serialize TOML string value');
  }
  return serialized.slice('value = '.length).replace(/\n$/, '');
}

function escapeMultilineBody(value: string): string {
  let out = '';
  for (const ch of value) {
    if (ch === '\\') out += '\\\\';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\n') out += '\n';
    else if (ch === '\t') out += '\t';
    else if (ch.codePointAt(0)! < 0x20 || ch === '\u007f') {
      out += `\\u${ch.codePointAt(0)!.toString(16).padStart(4, '0')}`;
    } else {
      out += ch;
    }
  }
  out = out.replaceAll(/"{2,}/g, (run) => run.replaceAll('"', '\\"'));
  if (out.endsWith('"')) out = `${out.slice(0, -1)}\\"`;
  return out;
}

function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
  const ordered = edits.toSorted((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const edit of ordered) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}
