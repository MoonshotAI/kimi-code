import { parse as parseTomlValue, stringify as stringifyToml } from 'smol-toml';
import { type AST, parseTOML, traverseNodes } from 'toml-eslint-parser';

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

export interface MaskedConfigSecrets {
  readonly maskedText: string;
  readonly tokenValues: ReadonlyMap<string, string>;
  readonly placeholderCount: number;
  readonly nonce: string;
}

export type RestoreConfigSecretsResult =
  | { readonly ok: true; readonly text: string; readonly resolvedCount: number }
  | { readonly ok: false; readonly error: string };

const EXEMPT_KEY_WORDS = new Set(['env', 'file', 'path', 'dir', 'sock', 'socket']);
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
    regex: /([?&](?:api[-_]?key|key|token|access[-_]?token|auth[-_]?token|secret|password|passwd|sig|signature|credential)=)([^&#\s]*)/gi,
    span: prefixedSecretSpan,
  },
  {
    priority: 3,
    regex: /((?:^|[\s"'])--?(?:api[-_]?key|auth[-_]?token|access[-_]?token|token|secret|password)=)([^\s"']+)/gi,
    span: prefixedSecretSpan,
  },
  {
    priority: 4,
    regex: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{6,})/gi,
    span: prefixedSecretSpan,
  },
  {
    priority: 5,
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 6,
    regex: /\bsk-[A-Za-z0-9_-]{12,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 7,
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 8,
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 9,
    regex: /\bglpat-[A-Za-z0-9_-]{15,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 10,
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 11,
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    span: wholeMatchSpan,
  },
  {
    priority: 12,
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
  text: string,
  options?: { readonly nonce?: string },
): MaskedConfigSecrets {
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
  let nextTokenId = 1;
  let placeholderCount = 0;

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
    return { maskedText: text, tokenValues, placeholderCount: 0, nonce };
  }

  const ast = parseTOML(text, { tomlVersion: '1.0' });
  const edits: TextEdit[] = [];

  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== 'TOMLValue' || node.kind !== 'string') return;
      const value = decodeTomlStringText(text.slice(node.range[0], node.range[1]), node.value);
      if (value.length === 0) return;
      const keyPath = enclosingKeyPath(node.parent);
      let replacement: string | undefined;
      if (shouldMaskWholeValue(keyPath)) {
        replacement = serializeTomlString(tokenFor(value));
      } else {
        const masked = maskContentSubstrings(value, tokenFor);
        if (masked !== value) replacement = serializeTomlString(masked);
      }
      if (replacement !== undefined) {
        edits.push({ start: node.range[0], end: node.range[1], text: replacement });
        placeholderCount += 1;
      }
    },
    leaveNode() {},
  });

  return {
    maskedText: applyTextEdits(text, edits),
    tokenValues,
    placeholderCount,
    nonce,
  };
}

export function restoreConfigSecrets(
  draftText: string,
  tokenValues: ReadonlyMap<string, string>,
  nonce = 'local',
): RestoreConfigSecretsResult {
  let ast: AST.TOMLProgram;
  try {
    ast = parseTOML(draftText, { tomlVersion: '1.0' });
  } catch (error) {
    return { ok: false, error: `Candidate is not valid TOML: ${formatConfigTomlParseError(error)}` };
  }

  const tokenSource = `${escapeRegExp(noncePrefix(nonce))}\\d+__`;
  for (const match of draftText.matchAll(new RegExp(tokenSource, 'g'))) {
    if (!tokenValues.has(match[0])) {
      return {
        ok: false,
        error: `Unknown secret placeholder ${match[0]} in candidate. Re-run the draft command and keep its placeholders unchanged.`,
      };
    }
  }

  const edits: TextEdit[] = [];
  let resolvedCount = 0;

  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== 'TOMLValue' || node.kind !== 'string') return;
      const value = decodeTomlStringText(draftText.slice(node.range[0], node.range[1]), node.value);
      const tokens = value.match(new RegExp(tokenSource, 'g'));
      if (tokens === null || tokens.length === 0) return;
      resolvedCount += tokens.length;
      const next = value.replaceAll(
        new RegExp(tokenSource, 'g'),
        (token) => tokenValues.get(token) ?? token,
      );
      edits.push({ start: node.range[0], end: node.range[1], text: serializeTomlString(next) });
    },
    leaveNode() {},
  });

  return { ok: true, text: applyTextEdits(draftText, edits), resolvedCount };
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

  if (
    words.includes('password') ||
    words.includes('passwd') ||
    words.includes('passphrase') ||
    words.includes('secret') ||
    words.includes('authorization') ||
    words.includes('cookie') ||
    words.includes('cookies') ||
    words.includes('credential') ||
    words.includes('credentials')
  ) {
    return true;
  }
  if (words.at(-1) === 'token') return true;
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i] === 'api' && words[i + 1] === 'key') return true;
  }
  const last = words.at(-1);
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

function maskContentSubstrings(value: string, tokenFor: (secret: string) => string): string {
  const candidates: SecretSpan[] = [];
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
  if (accepted.length === 0) return value;

  let out = '';
  let pos = 0;
  for (const span of accepted) {
    out += value.slice(pos, span.start) + tokenFor(span.secret);
    pos = span.end;
  }
  return out + value.slice(pos);
}

export function formatSecretPreview(secret: string): string {
  const chars = Array.from(secret);
  const sepIndex = chars.findIndex((ch) => ch === '-' || ch === '_');
  const prefix = sepIndex >= 1 && sepIndex <= 3 ? chars.slice(0, sepIndex + 1).join('') : '';
  const hiddenCount = chars.length - Array.from(prefix).length - 4;
  if (hiddenCount < 8) return '********';
  return `${prefix}...${chars.slice(-4).join('')}`;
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
