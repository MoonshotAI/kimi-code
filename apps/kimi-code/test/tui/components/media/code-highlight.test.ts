import { createRequire } from 'node:module';
import { dirname } from 'node:path';

import chalk from 'chalk';
import * as cliHighlight from 'cli-highlight';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearHighlightCache,
  highlightLines,
  langFromPath,
} from '#/tui/components/media/code-highlight';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { codeHighlightTheme } from '#/tui/theme/highlight-theme';
import { currentTheme } from '#/tui/theme/theme';
import { setRenderCacheEnabled } from '#/tui/utils/render-cache';

import { captureProcessWrite } from '../../../helpers/process';

vi.mock('cli-highlight', async () => {
  const actual = await vi.importActual<typeof import('cli-highlight')>('cli-highlight');
  return {
    ...actual,
    highlight: vi.fn(actual.highlight),
  };
});

const ESC = String.fromCodePoint(27);

describe('code-highlight', () => {
  beforeEach(() => {
    clearHighlightCache();
    vi.mocked(cliHighlight.highlight).mockClear();
  });

  it('maps known file extensions to supported highlight languages', () => {
    expect(langFromPath('src/foo.ts')).toBe('typescript');
    expect(langFromPath('src/foo.TS')).toBe('typescript');
  });

  it('treats unsupported file extensions as plain text', () => {
    expect(langFromPath('src/foo.abcxyz')).toBeUndefined();
  });

  it('does not call cli-highlight for unsupported languages', () => {
    const stderr = captureProcessWrite('stderr');
    try {
      expect(highlightLines('hello\nworld', 'abcxyz')).toEqual(['hello', 'world']);
      expect(stderr.text()).not.toContain('Could not find the language');
      expect(vi.mocked(cliHighlight.highlight)).not.toHaveBeenCalled();
    } finally {
      stderr.restore();
    }
  });

  it.each([undefined, '', '  ', 'text', 'TEXT', 'txt', 'plaintext'])(
    'skips cli-highlight for plain language %j',
    (lang) => {
      expect(highlightLines('line 1\nline 2', lang)).toEqual(['line 1', 'line 2']);
      expect(vi.mocked(cliHighlight.highlight)).not.toHaveBeenCalled();
    },
  );

  it('resets string and regexp tokens to plain styling', () => {
    for (const token of ['string', 'regexp'] as const) {
      expect(codeHighlightTheme[token]?.('code')).toBe('code');
    }
  });

  it('emits no red SGR for strings and regexps', () => {
    const req = createRequire(import.meta.url);
    const chalkV4 = req(
      req.resolve('chalk', { paths: [dirname(req.resolve('cli-highlight'))] }),
    ) as { level: number };
    const prevLevel = chalkV4.level;
    chalkV4.level = 1;
    try {
      const js = highlightLines("const s = 'str';\nconst r = /re+/g;", 'javascript').join('\n');
      expect(js).not.toContain(`${ESC}[31m`);
      expect(js).toContain(`${ESC}[34m`);
    } finally {
      chalkV4.level = prevLevel;
    }
  });

  it('colors diff deletions and additions with the palette diff colors', () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      expect(highlightLines('- removed\n+ added', 'diff')).toEqual([
        chalk.hex(currentTheme.color('diffRemoved'))('- removed'),
        chalk.hex(currentTheme.color('diffAdded'))('+ added'),
      ]);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('caches repeated highlights and returns isolated arrays', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const code = 'export const answer = 42;\nexport const next = answer + 1;';

    const first = highlightLines(code, 'typescript');
    expect(highlightSpy).toHaveBeenCalledTimes(1);

    first[0] = 'mutated';
    first.push('extra');

    const second = highlightLines(code, 'typescript');
    expect(highlightSpy).toHaveBeenCalledTimes(1);
    expect(second).toHaveLength(2);
    expect(second[0]).not.toBe('mutated');
  });

  it('re-highlights when palette, chalk level, or cli-highlight color level changes', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    const previousPalette = currentTheme.palette;
    const previousLevel = chalk.level;
    const req = createRequire(import.meta.url);
    const chalkV4 = req(
      req.resolve('chalk', { paths: [dirname(req.resolve('cli-highlight'))] }),
    ) as { level: number };
    const previousV4Level = chalkV4.level;
    try {
      chalk.level = 3;
      currentTheme.setPalette(darkColors);
      const darkDiff = highlightLines('- old\n+ new', 'diff');
      expect(darkDiff).toEqual([
        chalk.hex(darkColors.diffRemoved)('- old'),
        chalk.hex(darkColors.diffAdded)('+ new'),
      ]);
      expect(highlightSpy).toHaveBeenCalledTimes(1);

      currentTheme.setPalette(lightColors);
      const lightDiff = highlightLines('- old\n+ new', 'diff');
      expect(lightDiff).toEqual([
        chalk.hex(lightColors.diffRemoved)('- old'),
        chalk.hex(lightColors.diffAdded)('+ new'),
      ]);
      expect(highlightSpy).toHaveBeenCalledTimes(2);

      chalk.level = 0;
      expect(highlightLines('- old\n+ new', 'diff')).toEqual(['- old', '+ new']);
      expect(highlightSpy).toHaveBeenCalledTimes(3);

      chalkV4.level = 0;
      const plainTs = highlightLines('const x = 1;', 'typescript');
      expect(plainTs).toEqual(['const x = 1;']);

      chalkV4.level = 1;
      const coloredTs = highlightLines('const x = 1;', 'typescript');
      expect(coloredTs[0]).toContain(`${ESC}[34m`);
    } finally {
      currentTheme.setPalette(previousPalette);
      chalk.level = previousLevel;
      chalkV4.level = previousV4Level;
    }
  });

  it('bypasses the cache when render caching is disabled', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    setRenderCacheEnabled(false);
    try {
      highlightLines('const x = 1;', 'typescript');
      highlightLines('const x = 1;', 'typescript');
      expect(highlightSpy).toHaveBeenCalledTimes(2);
    } finally {
      setRenderCacheEnabled(true);
    }
  });

  it('evicts least-recently-used entries once cache bounds are exceeded', () => {
    const highlightSpy = vi.mocked(cliHighlight.highlight);
    highlightLines('const hot = 0;', 'typescript');
    highlightLines('const cold = 0;', 'typescript');
    for (let i = 1; i <= 140; i++) {
      highlightLines(`const hot = 0;`, 'typescript');
      highlightLines(`const item_${String(i)} = ${String(i)};`, 'typescript');
    }

    highlightSpy.mockClear();
    highlightLines('const hot = 0;', 'typescript');
    expect(highlightSpy).not.toHaveBeenCalled();

    highlightLines('const cold = 0;', 'typescript');
    expect(highlightSpy).toHaveBeenCalledTimes(1);
  });
});
