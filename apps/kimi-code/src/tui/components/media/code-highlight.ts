import { extname } from 'node:path';

import chalk from 'chalk';
import { DEFAULT_THEME, highlight, supportsLanguage } from 'cli-highlight';

import { codeHighlightTheme } from '#/tui/theme/highlight-theme';
import { currentTheme } from '#/tui/theme/theme';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

const EXT_LANG_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  css: 'css',
  html: 'html',
  sql: 'sql',
  c: 'c',
  cpp: 'cpp',
  h: 'c',
  hpp: 'cpp',
};

const PLAIN_LANGUAGES = new Set(['text', 'txt', 'plaintext']);

const HIGHLIGHT_CACHE_MAX_ENTRIES = 128;
const HIGHLIGHT_CACHE_MAX_CHARS = 1024 * 1024;
const HIGHLIGHT_CACHE_MAX_ENTRY_CHARS = 512 * 1024;

interface HighlightCacheEntry {
  readonly lang: string;
  readonly code: string;
  readonly highlighted: string;
  readonly chars: number;
}

const highlightCacheByLang = new Map<string, Map<string, HighlightCacheEntry>>();
const highlightCacheLru = new Set<HighlightCacheEntry>();
let highlightCacheChars = 0;
let highlightCacheStyleKey = '';

export function splitPlainLines(code: string): string[] {
  return code.includes('\r') ? code.replaceAll(/\r\n?/g, '\n').split('\n') : code.split('\n');
}

export function clearHighlightCache(): void {
  highlightCacheByLang.clear();
  highlightCacheLru.clear();
  highlightCacheChars = 0;
  highlightCacheStyleKey = '';
}

export function highlightStyleKey(): string {
  const cliColorEnabled = (DEFAULT_THEME?.keyword?.('x') ?? 'x') !== 'x' ? '1' : '0';
  return `${cliColorEnabled}:${String(chalk.level)}:${currentTheme.color('diffAdded')}:${currentTheme.color('diffRemoved')}`;
}

function syncHighlightCacheStyle(): void {
  const nextStyleKey = highlightStyleKey();
  if (nextStyleKey === highlightCacheStyleKey) return;
  highlightCacheByLang.clear();
  highlightCacheLru.clear();
  highlightCacheChars = 0;
  highlightCacheStyleKey = nextStyleKey;
}

function writeHighlightCache(
  lang: string,
  code: string,
  highlighted: string,
  chars: number,
): void {
  if (chars > HIGHLIGHT_CACHE_MAX_ENTRY_CHARS) return;
  let byCode = highlightCacheByLang.get(lang);
  if (byCode === undefined) {
    byCode = new Map<string, HighlightCacheEntry>();
    highlightCacheByLang.set(lang, byCode);
  }
  const existing = byCode.get(code);
  if (existing !== undefined) {
    highlightCacheLru.delete(existing);
    highlightCacheChars -= existing.chars;
  }
  const entry: HighlightCacheEntry = { lang, code, highlighted, chars };
  byCode.set(code, entry);
  highlightCacheLru.add(entry);
  highlightCacheChars += chars;
  while (
    highlightCacheLru.size > HIGHLIGHT_CACHE_MAX_ENTRIES ||
    highlightCacheChars > HIGHLIGHT_CACHE_MAX_CHARS
  ) {
    const oldest = highlightCacheLru.values().next().value;
    if (oldest === undefined) break;
    highlightCacheLru.delete(oldest);
    highlightCacheChars -= oldest.chars;
    const oldestBucket = highlightCacheByLang.get(oldest.lang);
    if (oldestBucket !== undefined) {
      oldestBucket.delete(oldest.code);
      if (oldestBucket.size === 0) highlightCacheByLang.delete(oldest.lang);
    }
  }
}

export function langFromPath(filePath: string): string | undefined {
  const ext = extname(filePath).slice(1).toLowerCase();
  if (ext.length === 0) return undefined;
  const lang = EXT_LANG_MAP[ext] ?? ext;
  return supportsLanguage(lang) ? lang : undefined;
}

export function highlightLines(code: string, lang: string | undefined): string[] {
  const normalizedLang = lang?.trim().toLowerCase();
  if (
    !normalizedLang ||
    PLAIN_LANGUAGES.has(normalizedLang) ||
    !supportsLanguage(normalizedLang)
  ) {
    return splitPlainLines(code);
  }
  const cacheEnabled = isRenderCacheEnabled();
  if (cacheEnabled) {
    syncHighlightCacheStyle();
    const cached = highlightCacheByLang.get(normalizedLang)?.get(code);
    if (cached !== undefined) {
      highlightCacheLru.delete(cached);
      highlightCacheLru.add(cached);
      return cached.highlighted.split('\n');
    }
  }
  try {
    const highlighted = highlight(code, {
      language: normalizedLang,
      ignoreIllegals: true,
      theme: codeHighlightTheme,
    });
    if (cacheEnabled) {
      writeHighlightCache(normalizedLang, code, highlighted, code.length + highlighted.length);
    }
    return highlighted.split('\n');
  } catch {
    return splitPlainLines(code);
  }
}
