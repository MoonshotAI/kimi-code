import type { BundledLanguage } from 'shiki';
import type { GrammarState, ThemedToken, TokensResult } from 'shiki/core';

export type ShikiTheme = 'github-dark' | 'github-light';

export interface HighlightToken {
  readonly content: string;
  readonly color?: string;
  readonly fontStyle?: number;
}

export interface HighlightBlockInput {
  readonly key: string;
  readonly lines: readonly string[];
}

export type HighlightWorkerRequest =
  | {
      readonly type: 'highlight';
      readonly id: number;
      readonly lang: BundledLanguage;
      readonly theme: ShikiTheme;
      readonly blocks: readonly HighlightBlockInput[];
      readonly firstChunkLines: number;
      readonly chunkLines: number;
      readonly mergeAdjacent: boolean;
    }
  | {
      readonly type: 'cancel';
      readonly id: number;
    };

export type HighlightWorkerResponse =
  | {
      readonly type: 'chunk';
      readonly id: number;
      readonly key: string;
      readonly startLine: number;
      readonly tokens: readonly (readonly HighlightToken[])[];
    }
  | {
      readonly type: 'done';
      readonly id: number;
    }
  | {
      readonly type: 'error';
      readonly id: number;
      readonly message: string;
    };

export function compactTokenLine(
  line: readonly ThemedToken[],
  mergeAdjacent = true,
): readonly HighlightToken[] {
  if (line.length === 0) return [];
  const out: Array<{ content: string; color?: string; fontStyle?: number }> = [];
  for (const token of line) {
    const content = token.content;
    if (content.length === 0) continue;
    const rawFontStyle = typeof token.fontStyle === 'number' ? token.fontStyle : 0;
    const fontStyle = rawFontStyle > 0 ? rawFontStyle : undefined;
    // Plain whitespace carries no visible ink unless underlined (fontStyle bit 4),
    // so absorbing it into the preceding run or leaving leading indentation unstyled
    // avoids redundant <span> nodes without changing rendered pixels or copied text.
    if (mergeAdjacent && (rawFontStyle & 4) === 0 && !/\S/.test(content)) {
      const prev = out.at(-1);
      if (prev !== undefined) {
        prev.content += content;
      } else {
        out.push({ content });
      }
      continue;
    }
    const color = token.color || undefined;
    const prev = mergeAdjacent ? out.at(-1) : undefined;
    if (prev !== undefined && prev.color === color && prev.fontStyle === fontStyle) {
      prev.content += content;
      continue;
    }
    if (fontStyle !== undefined) {
      out.push(color !== undefined ? { content, color, fontStyle } : { content, fontStyle });
    } else if (color !== undefined) {
      out.push({ content, color });
    } else {
      out.push({ content });
    }
  }
  return out;
}

export function compactTokenLines(
  lines: readonly (readonly ThemedToken[])[],
  mergeAdjacent = true,
): readonly (readonly HighlightToken[])[] {
  const out: (readonly HighlightToken[])[] = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    out[i] = compactTokenLine(lines[i]!, mergeAdjacent);
  }
  return out;
}

export interface ChunkHighlighter {
  codeToTokens(
    code: string,
    options: { lang: BundledLanguage; theme: ShikiTheme; grammarState?: GrammarState },
  ): TokensResult;
}

export interface ChunkTokenizeOptions {
  readonly lang: BundledLanguage;
  readonly theme: ShikiTheme;
  readonly blocks: readonly HighlightBlockInput[];
  readonly firstChunkLines: number;
  readonly chunkLines: number;
  readonly mergeAdjacent: boolean;
  readonly isCancelled: () => boolean;
  readonly yieldTick: () => Promise<void>;
  readonly onChunk: (key: string, startLine: number, tokens: readonly (readonly HighlightToken[])[]) => void;
}

export async function tokenizeBlocksChunked(
  highlighter: ChunkHighlighter,
  options: ChunkTokenizeOptions,
): Promise<boolean> {
  const { lang, theme, firstChunkLines, chunkLines, mergeAdjacent, isCancelled, yieldTick, onChunk } = options;
  const states = options.blocks
    .filter((block) => block.lines.length > 0)
    .map((block) => ({
      key: block.key,
      lines: block.lines,
      cursor: 0,
      grammarState: undefined as GrammarState | undefined,
    }));

  if (states.length === 0) return !isCancelled();

  let firstRound = true;
  while (true) {
    let anyWork = false;
    const step = firstRound ? Math.max(1, firstChunkLines) : Math.max(1, chunkLines);
    firstRound = false;

    for (const state of states) {
      if (state.cursor >= state.lines.length) continue;
      if (isCancelled()) return false;
      anyWork = true;

      const start = state.cursor;
      const end = Math.min(state.lines.length, start + step);
      const slice = state.lines.slice(start, end);
      const result = highlighter.codeToTokens(slice.join('\n'), {
        lang,
        theme,
        ...(state.grammarState !== undefined ? { grammarState: state.grammarState } : {}),
      });
      state.grammarState = result.grammarState;
      const compacted = compactTokenLines(result.tokens, mergeAdjacent);
      if (isCancelled()) return false;
      onChunk(state.key, start, compacted);
      state.cursor = end;

      const hasMore = states.some((item) => item.cursor < item.lines.length);
      if (hasMore) {
        await yieldTick();
        if (isCancelled()) return false;
      }
    }

    if (!anyWork) return !isCancelled();
  }
}
