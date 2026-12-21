import type { Component, TuiDomScreen } from '@moonshot-ai/pi-tui';
import {
  Box,
  Span,
  spansFromAnsi,
  TextArea,
  TextBlock,
  themeColor,
  type Rect,
  type StyleColor,
  type ThemeColor,
} from '@moonshot-ai/pi-tui/dom';

import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { currentTheme, type ColorToken } from '#/tui/theme';

import { UNFOCUSED_OPACITY } from '../dialogs/dialog-elements';

export const EDITOR_TEXT_AREA = Symbol('editor.textArea');

const SHELL_MODE_LABEL_WIDTH = 14;
const MIN_VISIBLE_EDITOR_LINES = 5;
const EDITOR_HEIGHT_RATIO = 0.3;

export const EDITOR_THEME_COLORS = {
  border: themeColor('border'),
  primary: themeColor('primary'),
  shellMode: themeColor('shellMode'),
  text: themeColor('text'),
  textDim: themeColor('textDim'),
  textMuted: themeColor('textMuted'),
} as const satisfies Partial<Record<ColorToken, ThemeColor>>;

export interface EditorTextAreaHost {
  [EDITOR_TEXT_AREA](): TextArea | undefined;
}

export function hasEditorTextArea(value: unknown): value is EditorTextAreaHost {
  return typeof value === 'object' && value !== null && EDITOR_TEXT_AREA in value;
}

export function editorFrame(host: TuiDomScreen, anchor: Component): Rect | null {
  const element = host.elementOf(anchor);
  if (element === undefined || !element.isConnected) return null;
  const rect = element.getBoundingClientRect();
  if (hasEditorTextArea(anchor)) {
    return rect.width === 0 || rect.height === 0 ? null : rect;
  }
  if (rect.width <= 2 * CHROME_GUTTER || rect.height === 0) return null;
  return {
    x: rect.x + CHROME_GUTTER,
    y: rect.y,
    width: rect.width - 2 * CHROME_GUTTER,
    height: rect.height,
  };
}

export function offsetToCursor(text: string, offset: number): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(text.length, offset));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, col: clamped - lineStart };
}

export function cursorToOffset(lines: readonly string[], line: number, col: number): number {
  if (lines.length === 0) return 0;
  const safeLine = Math.max(0, Math.min(lines.length - 1, line));
  let offset = 0;
  for (let i = 0; i < safeLine; i++) {
    offset += (lines[i]?.length ?? 0) + 1;
  }
  const lineLength = lines[safeLine]?.length ?? 0;
  return offset + Math.max(0, Math.min(lineLength, col));
}

export function maxVisibleEditorLines(terminalRows: number): number {
  const rows = Number.isFinite(terminalRows) && terminalRows > 0 ? terminalRows : 24;
  return Math.max(MIN_VISIBLE_EDITOR_LINES, Math.floor(rows * EDITOR_HEIGHT_RATIO));
}

export interface HighlightSpanRange {
  readonly start: number;
  readonly end: number;
}

export interface EditorDomElements {
  readonly root: Box;
  readonly frame: Box;
  readonly prompt: TextBlock;
  readonly textArea: TextArea;
  readonly shellLabel: TextBlock;
  readonly topLeftConnector: TextBlock;
  readonly topRightConnector: TextBlock;
  syntaxRanges: readonly HighlightSpanRange[];
  customBorderSample: string | undefined;
  customBorderColor: StyleColor | undefined;
}

export function createEditorDomElements(): EditorDomElements {
  const root = new Box();
  Object.assign(root.style, { userSelect: 'contain', flexShrink: 0 });

  const frame = new Box();
  Object.assign(frame.style, {
    borderStyle: 'rounded',
    borderColor: EDITOR_THEME_COLORS.border,
  });

  const prompt = new TextBlock(' > ');
  Object.assign(prompt.style, {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 3,
    userSelect: 'none',
    textWrap: 'nowrap',
  });

  const textArea = new TextArea();
  textArea.autoFocus = true;
  Object.assign(textArea.style, {
    paddingLeft: 3,
    paddingRight: 1,
  });

  frame.append(prompt, textArea);

  const shellBadge = new Span('! shell mode');
  Object.assign(shellBadge.style, { color: EDITOR_THEME_COLORS.shellMode, bold: true });
  const shellLabel = new TextBlock();
  Object.assign(shellLabel.style, {
    position: 'absolute',
    top: 0,
    left: 1,
    userSelect: 'none',
    textWrap: 'nowrap',
  });
  shellLabel.append(' ', shellBadge, ' ');
  shellLabel.hidden = true;

  const topLeftConnector = new TextBlock('├');
  Object.assign(topLeftConnector.style, {
    position: 'absolute',
    top: 0,
    left: 0,
    userSelect: 'none',
    textWrap: 'nowrap',
  });
  topLeftConnector.hidden = true;

  const topRightConnector = new TextBlock('┤');
  Object.assign(topRightConnector.style, {
    position: 'absolute',
    top: 0,
    right: 0,
    userSelect: 'none',
    textWrap: 'nowrap',
  });
  topRightConnector.hidden = true;

  root.append(frame, shellLabel, topLeftConnector, topRightConnector);

  return {
    root,
    frame,
    prompt,
    textArea,
    shellLabel,
    topLeftConnector,
    topRightConnector,
    syntaxRanges: [],
    customBorderSample: undefined,
    customBorderColor: undefined,
  };
}

export interface EditorChromeState {
  readonly inputMode: 'prompt' | 'bash';
  readonly borderHighlighted: boolean;
  readonly connectedAbove: boolean;
  readonly focused: boolean;
  readonly terminalFocused: boolean;
  readonly terminalRows: number;
  readonly terminalColumns: number;
  readonly borderColor: (s: string) => string;
  readonly defaultBorderColor: (s: string) => string;
  readonly ghostText: string;
  readonly ghostTone: 'textDim' | 'textMuted';
}

function resolveEditorBorderColor(dom: EditorDomElements, state: EditorChromeState): StyleColor {
  const defaultToken =
    state.inputMode === 'bash' ? 'shellMode' : state.borderHighlighted ? 'primary' : 'border';
  if (state.borderColor !== state.defaultBorderColor) {
    const sample = state.borderColor('x');
    if (sample !== currentTheme.fg(defaultToken, 'x')) {
      if (dom.customBorderSample === sample && dom.customBorderColor !== undefined) {
        return dom.customBorderColor;
      }
      const [node] = spansFromAnsi(sample);
      if (node !== undefined && typeof node !== 'string' && node.style.color !== undefined) {
        dom.customBorderSample = sample;
        dom.customBorderColor = node.style.color;
        return node.style.color;
      }
    }
  }
  return EDITOR_THEME_COLORS[defaultToken];
}

export function syncEditorDomChrome(dom: EditorDomElements, state: EditorChromeState): void {
  const maxLines = maxVisibleEditorLines(state.terminalRows);
  const maxFrameHeight = maxLines + 2;
  if (dom.frame.style.maxHeight !== maxFrameHeight) {
    dom.frame.style.maxHeight = maxFrameHeight;
  }
  if (dom.textArea.style.maxHeight !== maxLines) {
    dom.textArea.style.maxHeight = maxLines;
  }

  const inactive = !state.focused || !state.terminalFocused;
  const nextOpacity = inactive ? UNFOCUSED_OPACITY : undefined;
  if (dom.root.style.opacity !== nextOpacity) {
    dom.root.style.opacity = nextOpacity;
  }

  const borderColor = resolveEditorBorderColor(dom, state);
  if (dom.frame.style.borderColor !== borderColor) {
    dom.frame.style.borderColor = borderColor;
  }

  const isBash = state.inputMode === 'bash';
  const promptText = isBash ? ' ! ' : ' > ';
  if (dom.prompt.textContent !== promptText) {
    dom.prompt.textContent = promptText;
  }
  const promptColor = isBash ? borderColor : undefined;
  if (dom.prompt.style.color !== promptColor) {
    dom.prompt.style.color = promptColor;
  }

  const measuredWidth = dom.root.getBoundingClientRect().width;
  const effectiveWidth =
    measuredWidth > 0 ? measuredWidth : Math.max(1, state.terminalColumns - 2 * CHROME_GUTTER);
  const hideShellLabel = !isBash || effectiveWidth < SHELL_MODE_LABEL_WIDTH + 2;
  if (dom.shellLabel.hidden !== hideShellLabel) {
    dom.shellLabel.hidden = hideShellLabel;
  }

  const hideConnectors = !(state.connectedAbove && !state.borderHighlighted);
  if (dom.topLeftConnector.style.color !== borderColor) {
    dom.topLeftConnector.style.color = borderColor;
  }
  if (dom.topRightConnector.style.color !== borderColor) {
    dom.topRightConnector.style.color = borderColor;
  }
  if (dom.topLeftConnector.hidden !== hideConnectors) {
    dom.topLeftConnector.hidden = hideConnectors;
  }
  if (dom.topRightConnector.hidden !== hideConnectors) {
    dom.topRightConnector.hidden = hideConnectors;
  }

  const ghostColor = EDITOR_THEME_COLORS[state.ghostTone];
  if (dom.textArea.style.ghostTextColor !== ghostColor) {
    dom.textArea.style.ghostTextColor = ghostColor;
  }
  if (dom.textArea.ghostText !== state.ghostText) {
    dom.textArea.ghostText = state.ghostText;
  }
}

const SYNTAX_MARK_PREFIX = 'syntax-';

function sameSyntaxRanges(
  a: readonly HighlightSpanRange[],
  b: readonly HighlightSpanRange[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.start !== b[i]!.start || a[i]!.end !== b[i]!.end) return false;
  }
  return true;
}

export function syncEditorSyntaxMarks(
  dom: EditorDomElements,
  ranges: readonly HighlightSpanRange[],
): void {
  const existingSyntaxMarks = dom.textArea.marks.filter((mark) =>
    mark.id.startsWith(SYNTAX_MARK_PREFIX),
  );
  if (
    existingSyntaxMarks.length === ranges.length &&
    sameSyntaxRanges(dom.syntaxRanges, ranges) &&
    existingSyntaxMarks.every(
      (mark, index) => mark.start === ranges[index]!.start && mark.end === ranges[index]!.end,
    )
  ) {
    return;
  }
  for (const mark of existingSyntaxMarks) {
    dom.textArea.removeMark(mark.id);
  }
  const style = { color: EDITOR_THEME_COLORS.primary, bold: true } as const;
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i]!;
    if (range.start < range.end) {
      dom.textArea.addMark({
        id: `${SYNTAX_MARK_PREFIX}${String(i)}`,
        start: range.start,
        end: range.end,
        atomic: false,
        style,
      });
    }
  }
  dom.syntaxRanges = ranges;
}
