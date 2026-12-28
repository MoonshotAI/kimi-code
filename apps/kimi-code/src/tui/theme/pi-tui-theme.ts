import type { MarkdownTheme, EditorTheme } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';

import { highlightLines, splitPlainLines } from '#/tui/components/media/code-highlight';

import { currentTheme } from './theme';

const HEADING_HASH_PREFIX = /^((?:\u001B\[[0-9;]*m)*)#{1,6}[ \t]+/;

export interface KimiMarkdownTheme extends MarkdownTheme {
  transient?: boolean;
}

export function createMarkdownTheme(options?: { transient?: boolean }): KimiMarkdownTheme {
  const transient = options?.transient === true;
  const stripHash = (text: string): string => text.replace(HEADING_HASH_PREFIX, '$1');

  return {
    transient,
    heading: (text) => currentTheme.boldFg('text', stripHash(text)),
    link: (text) => currentTheme.fg('primary', text),
    linkUrl: (text) => currentTheme.fg('textMuted', text),
    code: (text) => currentTheme.fg('primary', text),
    codeBlock: (text) => text,
    codeBlockBorder: (text) => currentTheme.fg('textMuted', text),
    quote: (text) => currentTheme.fg('textDim', text),
    quoteBorder: (text) => currentTheme.fg('textDim', text),
    hr: (text) => currentTheme.fg('border', text),
    listBullet: (text) => currentTheme.fg('text', text.replace(/^-/, '•')),
    bold: (text) => chalk.bold(text),
    italic: (text) => chalk.italic(text),
    strikethrough: (text) => chalk.strikethrough(text),
    underline: (text) => chalk.underline(text),
    highlightCode: (code: string, lang?: string) => {
      if (transient) return splitPlainLines(code);
      return highlightLines(code, lang);
    },
  };
}

export function createEditorTheme(): EditorTheme {
  return {
    borderColor: (s) => currentTheme.fg('border', s),
    selectList: {
      selectedPrefix: (s) => currentTheme.fg('primary', s),
      selectedText: (s) => currentTheme.fg('primary', s),
      description: (s) => currentTheme.fg('textMuted', s),
      scrollInfo: (s) => currentTheme.fg('textMuted', s),
      noMatch: (s) => currentTheme.fg('textMuted', s),
    },
  };
}
