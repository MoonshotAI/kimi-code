import { visibleWidth, type TuiDomScreen } from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  ResizeObserver,
  Span,
  TextArea,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type CharStyle,
  type ElementEventMap,
  type ThemeColor,
  type TuiKeyboardEvent,
  type TuiPasteEvent,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';

import type { InputMode } from './prompt-input';
import type { TextRange } from './prompt-text';

const SHELL_LABEL: LocalizedText = { en: ' ! shell mode ', zh: ' ! Shell 模式 ' };
const MIN_VISIBLE_LINES = 5;
const SCREEN_SHARE = 0.3;
const UNFOCUSED_OPACITY = 0.55;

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

export type ComposerScreen = Pick<TuiDomScreen, 'addLayoutEffect' | 'terminal'>;

export interface ComposerViewOptions {
  screen?: ComposerScreen | null;
  mode?: InputMode;
  highlighted?: boolean;
  connectedAbove?: boolean;
  active?: boolean;
  ghost?: GhostText;
}

export interface ComposerViewEventMap extends ElementEventMap {
  layoutupdate: TuiCustomEvent<null>;
  unfocusedkeydown: TuiCustomEvent<{ readonly event: TuiKeyboardEvent }>;
  unfocusedpaste: TuiCustomEvent<{ readonly event: TuiPasteEvent }>;
}

class FrameOverlay extends TextBlock {
  constructor(text = '') {
    super(text);
    this.style.position = 'absolute';
    this.style.top = 0;
    this.style.userSelect = 'none';
    this.style.textWrap = 'nowrap';
  }
}

export class ComposerView extends Box {
  declare readonly [eventMap]: ComposerViewEventMap;

  readonly textArea = new TextArea();
  readonly #frame = new Box();
  readonly #symbol = new FrameOverlay();
  readonly #shellLabel = new FrameOverlay();
  readonly #shellLabelText = new Span();
  readonly #leftConnector = new FrameOverlay('├');
  readonly #rightConnector = new FrameOverlay('┤');
  #screen: ComposerScreen | null = null;
  #mode: InputMode = 'prompt';
  #highlighted = false;
  #connectedAbove = false;
  #active = true;
  #ghost: GhostText | undefined;
  #abort: AbortController | null = null;

  constructor(options: ComposerViewOptions = {}) {
    super();

    this.style.userSelect = 'contain';
    this.#frame.style.borderStyle = 'rounded';
    this.textArea.style.paddingLeft = 3;
    this.textArea.style.paddingRight = 1;
    this.textArea.autoFocus = true;
    this.#symbol.style.left = 0;
    this.#symbol.style.width = 3;
    this.#symbol.style.pointerEvents = 'none';
    this.#shellLabel.style.left = 1;
    this.#shellLabelText.style.color = COMPOSER_COLORS.shellMode;
    this.#shellLabelText.style.bold = true;
    this.#leftConnector.style.left = 0;
    this.#leftConnector.style.pointerEvents = 'none';
    this.#rightConnector.style.right = 0;
    this.#rightConnector.style.pointerEvents = 'none';

    this.#shellLabel.append(this.#shellLabelText);
    this.#frame.append(this.#symbol, this.textArea);
    this.append(this.#frame, this.#shellLabel, this.#leftConnector, this.#rightConnector);

    this.#screen = options.screen ?? null;
    this.#mode = options.mode ?? 'prompt';
    this.#highlighted = options.highlighted ?? false;
    this.#connectedAbove = options.connectedAbove ?? false;
    this.#active = options.active ?? true;
    this.ghost = options.ghost;
    this.#syncFrame();
  }

  get screen(): ComposerScreen | null {
    return this.#screen;
  }

  set screen(value: ComposerScreen | null) {
    if (value === this.#screen) return;
    this.#screen = value;
    if (this.isConnected) this.#listen();
  }

  get mode(): InputMode {
    return this.#mode;
  }

  set mode(value: InputMode) {
    if (value === this.#mode) return;
    this.#mode = value;
    this.#syncFrame();
  }

  get highlighted(): boolean {
    return this.#highlighted;
  }

  set highlighted(value: boolean) {
    if (value === this.#highlighted) return;
    this.#highlighted = value;
    this.#syncFrame();
  }

  get connectedAbove(): boolean {
    return this.#connectedAbove;
  }

  set connectedAbove(value: boolean) {
    if (value === this.#connectedAbove) return;
    this.#connectedAbove = value;
    this.#syncFrame();
  }

  get active(): boolean {
    return this.#active;
  }

  set active(value: boolean) {
    if (value === this.#active) return;
    this.#active = value;
    this.#syncFrame();
  }

  get ghost(): GhostText | undefined {
    return this.#ghost;
  }

  set ghost(value: GhostText | undefined) {
    this.#ghost = value;
    this.textArea.ghostText = value?.text ?? '';
    if (value !== undefined) this.textArea.style.ghostTextColor = value.color;
  }

  override connectedCallback(): void {
    this.#listen();
  }

  override disconnectedCallback(): void {
    this.#abort?.abort();
    this.#abort = null;
  }

  #listen(): void {
    this.#abort?.abort();
    this.#abort = new AbortController();
    const { signal } = this.#abort;
    const root = this.ownerDocument?.root;
    root?.addEventListener(
      'keydown',
      (event) => {
        if (event.target !== root || event.defaultPrevented) return;
        this.dispatchEvent(new TuiCustomEvent('unfocusedkeydown', { detail: { event } }));
      },
      { signal },
    );
    root?.addEventListener(
      'paste',
      (event) => {
        if (event.target !== root || event.defaultPrevented) return;
        this.dispatchEvent(new TuiCustomEvent('unfocusedpaste', { detail: { event } }));
      },
      { signal },
    );
    const stopLayoutEffect = this.#screen?.addLayoutEffect(() => {
      this.#syncFrame();
      this.dispatchEvent(new TuiCustomEvent('layoutupdate', { detail: null }));
    });
    if (stopLayoutEffect !== undefined) {
      signal.addEventListener('abort', stopLayoutEffect, { once: true });
    }
  }

  #syncFrame(): void {
    const shell = this.#mode === 'bash';
    const border = COMPOSER_COLORS[shell ? 'shellMode' : this.#highlighted ? 'primary' : 'border'];
    const screenRows = this.#screen?.terminal.rows ?? 0;
    const lines = Math.max(MIN_VISIBLE_LINES, Math.floor(screenRows * SCREEN_SHARE));
    this.style.opacity = this.#active ? undefined : UNFOCUSED_OPACITY;
    this.#frame.style.borderColor = border;
    this.#frame.style.maxHeight = lines + 2;
    this.textArea.style.maxHeight = lines;

    const symbol = shell ? ' ! ' : ' > ';
    if (this.#symbol.textContent !== symbol) this.#symbol.textContent = symbol;
    this.#symbol.style.color = shell ? border : undefined;

    const label = t(SHELL_LABEL);
    if (this.#shellLabelText.textContent !== label) this.#shellLabelText.textContent = label;
    this.#shellLabel.hidden = !shell || this.getBoundingClientRect().width < visibleWidth(label) + 2;

    const connected = this.#connectedAbove && !this.#highlighted;
    this.#leftConnector.hidden = !connected;
    this.#leftConnector.style.color = border;
    this.#rightConnector.hidden = !connected;
    this.#rightConnector.style.color = border;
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

export function followComposerView(view: ComposerView, sync: () => void, signal: AbortSignal): void {
  view.addEventListener('layoutupdate', sync, { signal });
  const observer = new ResizeObserver(() => {
    if (!view.isConnected) sync();
  });
  observer.observe(view);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
}
