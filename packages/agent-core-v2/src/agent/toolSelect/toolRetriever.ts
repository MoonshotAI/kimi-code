import { isRecord } from '#/_base/utils/guards';
import type { ToolInfo } from '#/tool/toolContract';

export interface ToolSearchHit {
  readonly name: string;
  readonly description: string;
  readonly score: number;
}

const K1 = 1.2;
const B = 0.75;
const NAME_TOKEN_BOOST = 4;
const EXACT_NAME_BOOST = 100;
const MAX_QUERY_TOKENS = 256;
const MAX_QUERY_CHARS = 4_096;
const MAX_DOCUMENT_TOKENS = 512;
const MAX_PARAMETER_NAMES = 32;
const MIN_SCORE_RATIO = 0.15;
const HAS_UPPER = /[A-Z]/;
const IDENTIFIER_OR_HAN = /[A-Za-z0-9]+|\p{Script=Han}+/gu;
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'for',
  'from',
  'in',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'that',
  'the',
  'these',
  'this',
  'those',
  'to',
  'tool',
  'tools',
  'use',
  'using',
  'with',
  'you',
  'your',
]);

export function rankToolsByQuery(
  entries: readonly ToolInfo[],
  query: string,
  limit: number,
): readonly ToolSearchHit[] {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  if (entries.length === 0) return [];
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return entries.slice(0, safeLimit).map((entry) => toHit(entry, 0));
  }
  const serverPrefix = matchMcpServerQuery(trimmed);
  if (serverPrefix !== undefined) {
    const serverHits = entries
      .filter((entry) => entry.name.toLowerCase().startsWith(serverPrefix))
      .toSorted((left, right) => left.name.localeCompare(right.name))
      .slice(0, safeLimit)
      .map((entry) => toHit(entry, 1));
    if (serverHits.length > 0) return serverHits;
  }
  const queryTokens = tokenize(query.slice(0, MAX_QUERY_CHARS))
    .filter((term) => !STOPWORDS.has(term))
    .slice(0, MAX_QUERY_TOKENS);
  if (queryTokens.length === 0) {
    return entries.slice(0, safeLimit).map((entry) => toHit(entry, 0));
  }
  const documents = entries.map((entry) => ({
    entry,
    tokens: documentTokens(entry).slice(0, MAX_DOCUMENT_TOKENS),
    nameTokens: new Set(tokenize(entry.name).filter((term) => !STOPWORDS.has(term))),
  }));
  const documentFrequency = new Map<string, number>();
  for (const document of documents) {
    for (const term of new Set(document.tokens)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const averageLength =
    documents.reduce((total, document) => total + document.tokens.length, 0) / documents.length;
  const queryFrequency = new Map<string, number>();
  for (const term of queryTokens) {
    queryFrequency.set(term, (queryFrequency.get(term) ?? 0) + 1);
  }
  const normalizedQuery = trimmed.toLowerCase();
  const maxIdf = Math.log(1 + (documents.length + 0.5) / 0.5);
  const hits: ToolSearchHit[] = [];
  for (const document of documents) {
    const termFrequency = new Map<string, number>();
    for (const term of document.tokens) {
      termFrequency.set(term, (termFrequency.get(term) ?? 0) + 1);
    }
    let score = 0;
    for (const [term, queryCount] of queryFrequency) {
      const frequency = termFrequency.get(term) ?? 0;
      if (frequency === 0) continue;
      const containing = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (documents.length - containing + 0.5) / (containing + 0.5));
      const denominator =
        frequency + K1 * (1 - B + (B * document.tokens.length) / Math.max(1, averageLength));
      score += ((idf * (frequency * (K1 + 1))) / denominator) * queryCount;
    }
    if (document.entry.name.toLowerCase() === normalizedQuery) {
      score += EXACT_NAME_BOOST;
    }
    if (score > 0) {
      for (const term of queryFrequency.keys()) {
        if (!document.nameTokens.has(term)) continue;
        const containing = documentFrequency.get(term) ?? 0;
        const idf = Math.log(1 + (documents.length - containing + 0.5) / (containing + 0.5));
        score += (NAME_TOKEN_BOOST * idf) / maxIdf;
      }
      hits.push(toHit(document.entry, score));
    }
  }
  const ranked = hits.toSorted(
    (left, right) => right.score - left.score || left.name.localeCompare(right.name),
  );
  const best = ranked[0]?.score;
  if (best === undefined) return [];
  return ranked.filter((hit) => hit.score >= best * MIN_SCORE_RATIO).slice(0, safeLimit);
}

export function matchMcpServerQuery(query: string): string | undefined {
  const match = /^(mcp__[a-z0-9_-]+?)(?:__\*?)?$/i.exec(query.trim());
  if (match === null || match[1] === undefined) return undefined;
  return `${match[1].toLowerCase()}__`;
}

function toHit(entry: ToolInfo, score: number): ToolSearchHit {
  return { name: entry.name, description: entry.description, score };
}

function documentTokens(entry: ToolInfo): string[] {
  const tokens = [entry.name, entry.name, entry.description, entry.source];
  for (const parameter of parameterNames(entry.parameters)) tokens.push(parameter);
  return tokens.flatMap((part) => tokenize(part)).filter((term) => !STOPWORDS.has(term));
}

function parameterNames(parameters: Record<string, unknown> | undefined): string[] {
  if (!isRecord(parameters)) return [];
  const properties = parameters['properties'];
  if (!isRecord(properties)) return [];
  return Object.keys(properties).slice(0, MAX_PARAMETER_NAMES);
}

function splitIdentifier(segment: string): string[] {
  const camel = segment
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (const part of camel) {
    out.push(part.toLowerCase());
    if (!HAS_UPPER.test(part)) continue;
    const alphaDigit = part
      .replaceAll(/([A-Za-z])([0-9])/g, '$1 $2')
      .replaceAll(/([0-9])([A-Za-z])/g, '$1 $2')
      .split(/\s+/)
      .filter(Boolean);
    if (alphaDigit.length > 1) {
      for (const sub of alphaDigit) out.push(sub.toLowerCase());
    }
  }
  return out;
}

function tokenize(text: string): string[] {
  const normalized = text.normalize('NFKC');
  const runs = normalized.match(IDENTIFIER_OR_HAN) ?? [];
  const tokens: string[] = [];
  for (const run of runs) {
    if (/\p{Script=Han}/u.test(run)) {
      const chars = Array.from(run);
      for (const ch of chars) tokens.push(ch);
      for (let index = 0; index + 1 < chars.length; index += 1) {
        const left = chars[index];
        const right = chars[index + 1];
        if (left !== undefined && right !== undefined) tokens.push(`${left}${right}`);
      }
      continue;
    }
    for (const part of splitIdentifier(run)) {
      tokens.push(part.toLowerCase());
    }
  }
  return tokens;
}
