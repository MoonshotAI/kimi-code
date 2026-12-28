import { visibleWidth } from '@moonshot-ai/pi-tui';
import {
  Box,
  Span,
  TextArea,
  TextBlock,
  themeColor,
  type CharStyle,
  type ThemeColor,
  type TuiKeyboardEvent,
  type TuiPasteEvent,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';

import { showText, UNFOCUSED_OPACITY } from '../dialogs/dialog-elements';
import type { InputMode } from './prompt-input';
import type { TextRange } from './prompt-text';

const SHELL_LABEL: LocalizedText = { en: ' ! shell mode ', zh: ' ! Shell 模式 ' };
const MIN_VISIBLE_LINES = 5;
const SCREEN_SHARE = 0.3;

export const COMPOSER_COLORS = {
  border: themeColor('border'),
  primary: themeColor('primary'),
  shellMode: themeColor('shellMode'),
  text: themeColor('text'),
  textDim: themeColor('textDim'),
  textMuted: themeColor('textMuted'),
} as const satisfies Partial<Record<ColorToken, ThemeColor>>;

const TOKEN_STYLE: CharStyle = { color: COMPOSER_COLORS.primary, bold: true };
const COMMAND_MARK = 'command-';

export interface GhostText {
  readonly text: string;
  readonly color: ThemeColor;
}

export interface ComposerFrame {
  readonly mode: InputMode;
  readonly highlighted: boolean;
  readonly connectedAbove: boolean;
  readonly active: boolean;
  readonly screenRows: number;
}

export interface DocumentInputHandlers {
  readonly keydown: (event: TuiKeyboardEvent, docRoot: Box) => void;
  readonly paste: (event: TuiPasteEvent, docRoot: Box) => void;
}

class ComposerRootBox extends Box {
  #abort: AbortController | null = null;
  #handlers: DocumentInputHandlers | null = null;

  bindDocumentInput(handlers: DocumentInputHandlers): void {
    this.#handlers = handlers;
    if (this.isConnected) {
      this.#attachDocumentListeners();
    }
  }

  override connectedCallback(): void {
    this.#attachDocumentListeners();
  }

  override disconnectedCallback(): void {
    this.#abort?.abort();
    this.#abort = null;
  }

  #attachDocumentListeners(): void {
    this.#abort?.abort();
    const handlers = this.#handlers;
    const docRoot = this.ownerDocument?.root;
    if (handlers === null || docRoot === undefined) {
      this.#abort = null;
      return;
    }
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    docRoot.addEventListener(
      'paste',
      (event) => {
        handlers.paste(event, docRoot);
      },
      { signal },
    );
    docRoot.addEventListener(
      'keydown',
      (event) => {
        handlers.keydown(event, docRoot);
      },
      { signal },
    );
  }
}

export class ComposerView {
  readonly root = new ComposerRootBox();
  readonly textArea = new TextArea();
  private readonly frame = new Box();
  private readonly symbol = overlay({ left: 0, width: 3, pointerEvents: 'none' });
  private readonly shellLabel = overlay({ left: 1 });
  private readonly shellLabelText = new Span();
  private readonly connectors = [
    overlay({ left: 0, pointerEvents: 'none' }, '├'),
    overlay({ right: 0, pointerEvents: 'none' }, '┤'),
  ] as const;

  constructor() {
    this.root.style.userSelect = 'contain';
    this.frame.style.borderStyle = 'rounded';
    Object.assign(this.textArea.style, { paddingLeft: 3, paddingRight: 1 });
    this.textArea.autoFocus = true;
    Object.assign(this.shellLabelText.style, { color: COMPOSER_COLORS.shellMode, bold: true });
    this.shellLabel.append(this.shellLabelText);
    this.frame.append(this.symbol, this.textArea);
    this.root.append(this.frame, this.shellLabel, ...this.connectors);
  }

  showFrame({ mode, highlighted, connectedAbove, active, screenRows }: ComposerFrame): void {
    const shell = mode === 'bash';
    const border = COMPOSER_COLORS[shell ? 'shellMode' : highlighted ? 'primary' : 'border'];
    const lines = Math.max(MIN_VISIBLE_LINES, Math.floor(screenRows * SCREEN_SHARE));
    this.root.style.opacity = active ? undefined : UNFOCUSED_OPACITY;
    this.frame.style.borderColor = border;
    this.frame.style.maxHeight = lines + 2;
    this.textArea.style.maxHeight = lines;
    showText(this.symbol, shell ? ' ! ' : ' > ');
    this.symbol.style.color = shell ? border : undefined;
    const { width } = this.root.getBoundingClientRect();
    showText(this.shellLabelText, t(SHELL_LABEL));
    this.shellLabel.hidden = !shell || width < visibleWidth(t(SHELL_LABEL)) + 2;
    for (const connector of this.connectors) {
      connector.hidden = !connectedAbove || highlighted;
      connector.style.color = border;
    }
  }

  showGhostText(ghost: GhostText | undefined): void {
    this.textArea.ghostText = ghost?.text ?? '';
    if (ghost !== undefined) this.textArea.style.ghostTextColor = ghost.color;
  }

  markCommands(ranges: readonly TextRange[]): void {
    const { textArea } = this;
    const marked = textArea.marks.filter(({ id }) => id.startsWith(COMMAND_MARK));
    if (
      marked.length === ranges.length &&
      ranges.every(({ start, end }, i) => marked[i]!.start === start && marked[i]!.end === end)
    ) {
      return;
    }
    for (const { id } of marked) textArea.removeMark(id);
    for (const [i, { start, end }] of ranges.entries()) {
      textArea.addMark({ id: `${COMMAND_MARK}${String(i)}`, start, end, style: TOKEN_STYLE });
    }
  }

  markMedia(placeholders: readonly TextRange[]): void {
    const { textArea } = this;
    const units = textArea.marks.filter(({ atomic }) => atomic);
    const pastes = units.filter(({ expandedText }) => expandedText !== undefined);
    const marked = units.filter(({ expandedText }) => expandedText === undefined);
    const wanted = placeholders.filter(
      ({ start, end }) => !pastes.some((paste) => paste.start < end && start < paste.end),
    );
    if (
      marked.length === wanted.length &&
      wanted.every(({ start, end }, i) => marked[i]!.start <= start && end <= marked[i]!.end)
    ) {
      return;
    }
    for (const { id } of marked) textArea.removeMark(id);
    for (const { start, end } of wanted) {
      textArea.addMark({ start, end, atomic: true, style: TOKEN_STYLE });
    }
  }

  markPaste({ start, end }: TextRange, expandedText: string): void {
    this.textArea.addMark({ start, end, atomic: true, style: TOKEN_STYLE, expandedText });
  }
}

function overlay(
  style: {
    readonly left?: number;
    readonly right?: number;
    readonly width?: number;
    readonly pointerEvents?: 'none';
  },
  text = '',
): TextBlock {
  const block = new TextBlock(text);
  Object.assign(block.style, {
    position: 'absolute',
    top: 0,
    userSelect: 'none',
    textWrap: 'nowrap',
    ...style,
  });
  return block;
}
