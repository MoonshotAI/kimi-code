import {
  Key,
  matchesKey,
  type Component,
  type Focusable,
  type TuiDomScreen,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  ScrollView,
  spansFromAnsi,
  TextBlock,
  themeColor,
  withAlpha,
  type TextBlockStyle,
} from '@moonshot-ai/pi-tui/dom';

import { currentTheme, type ColorPalette } from '#/tui/theme';
import type { TUIState } from '#/tui/tui-state';

const MIN_WIDTH = 48;
const MAX_WIDTH = 96;
const PADDING_X = 2;
const PADDING_Y = 1;
const HOVER_BACKGROUND = withAlpha(themeColor('text'), 0.08);
const PRESSED_BACKGROUND = withAlpha(themeColor('text'), 0.14);

const CLOSE_HINT: Partial<TextBlockStyle> = {
  color: themeColor('textDim'),
  bold: false,
  backgroundColor: undefined,
};
const CLOSE_HOVERED: Partial<TextBlockStyle> = {
  color: themeColor('textStrong'),
  bold: true,
  backgroundColor: HOVER_BACKGROUND,
};

const shownReports = new WeakMap<TuiDomScreen, ReportDialog>();

export class ReportDialog implements Component, Focusable {
  focused = false;
  readonly capturesViewportInput = true;
  private readonly host: TuiDomScreen;
  private readonly state: Pick<TUIState, 'activeDialog'>;
  private readonly buildLines: () => readonly string[];
  private readonly dialog = new Dialog();
  private readonly view = new ScrollView();
  private readonly more = new TextBlock('');
  private readonly scrollHint = new TextBlock(' ↑↓ scroll ');
  private readonly closeButton = new TextBlock(' esc ');
  private palette: ColorPalette | undefined;
  private previousFocus: Component | null = null;
  private disposeEffect: (() => void) | undefined;

  constructor(
    host: TuiDomScreen,
    state: Pick<TUIState, 'activeDialog'>,
    title: string,
    buildLines: () => readonly string[],
  ) {
    this.host = host;
    this.state = state;
    this.buildLines = buildLines;
    Object.assign(this.dialog.style, { minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH });
    this.dialog.closeOnOutsideClick = true;
    Object.assign(this.view.style, {
      flexGrow: 1,
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingTop: PADDING_Y,
      paddingRight: PADDING_X,
      paddingBottom: PADDING_Y,
      paddingLeft: PADDING_X,
      scrollbarWidth: 'thin',
      overscrollBehavior: 'contain',
    });
    const heading = new TextBlock(` ${title} `);
    Object.assign(heading.style, {
      position: 'absolute',
      top: 0,
      left: 2,
      color: themeColor('primary'),
      bold: true,
    });
    Object.assign(this.more.style, {
      position: 'absolute',
      bottom: 0,
      left: 2,
      color: themeColor('textDim'),
    });
    const footer = new Box();
    Object.assign(footer.style, {
      position: 'absolute',
      bottom: 0,
      right: 2,
      flexDirection: 'row',
      gap: 1,
    });
    this.scrollHint.style.color = themeColor('textMuted');
    Object.assign(this.closeButton.style, CLOSE_HINT);
    footer.append(this.scrollHint, this.closeButton);
    this.dialog.append(this.view, heading, this.more, footer);
    this.listen();
  }

  open(): void {
    const { host, state } = this;
    shownReports.get(host)?.dialog.close();
    shownReports.set(host, this);
    host.resetTextSelection();
    if (state.activeDialog === null) state.activeDialog = 'report';
    this.previousFocus = host.getFocusedComponent();
    this.fill();
    host.document.root.append(this.dialog);
    this.dialog.showModal();
    host.setFocus(this);
    this.disposeEffect = host.addLayoutEffect(() => this.afterLayout());
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl('c'))) {
      this.dialog.close();
      return;
    }
    const { view } = this;
    const page = Math.max(1, view.clientHeight - 2 * PADDING_Y - 1);
    if (matchesKey(data, Key.up)) view.scrollTop -= 1;
    else if (matchesKey(data, Key.down)) view.scrollTop += 1;
    else if (matchesKey(data, Key.pageUp)) view.scrollTop -= page;
    else if (matchesKey(data, Key.pageDown)) view.scrollTop += page;
    else if (matchesKey(data, Key.home)) view.scrollTop = 0;
    else if (matchesKey(data, Key.end)) view.scrollTop = view.scrollHeight;
  }

  private listen(): void {
    const button = this.closeButton;
    button.addEventListener('pointerenter', () => Object.assign(button.style, CLOSE_HOVERED));
    button.addEventListener('pointerleave', () => Object.assign(button.style, CLOSE_HINT));
    button.addEventListener('pointerdown', () => {
      button.style.backgroundColor = PRESSED_BACKGROUND;
    });
    button.addEventListener('pointerup', () => {
      button.style.backgroundColor = HOVER_BACKGROUND;
    });
    button.addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => this.dispose());
  }

  private fill(): void {
    this.palette = currentTheme.palette;
    this.view.replaceChildren(
      ...this.buildLines().map((line) => {
        const block = new TextBlock();
        Object.assign(block.style, { textWrap: 'nowrap', textOverflow: 'ellipsis' });
        block.append(...spansFromAnsi(line === '' ? ' ' : line));
        return block;
      }),
    );
  }

  private afterLayout(): void {
    if (this.host.getFocusedComponent() !== this) {
      this.dialog.close();
      return;
    }
    let changed = false;
    if (currentTheme.palette !== this.palette) {
      this.fill();
      changed = true;
    }
    const { view } = this;
    const hidden = Math.max(0, view.scrollHeight - view.clientHeight - view.scrollTop);
    const more = hidden > 0 ? ` ↓ ${hidden} more ` : '';
    if (this.more.textContent !== more) {
      this.more.textContent = more;
      changed = true;
    }
    const scrollable = view.scrollHeight > view.clientHeight;
    if (this.scrollHint.hidden === scrollable) {
      this.scrollHint.hidden = !scrollable;
      changed = true;
    }
    if (changed) this.host.requestRender();
  }

  private dispose(): void {
    this.disposeEffect?.();
    this.disposeEffect = undefined;
    shownReports.delete(this.host);
    if (this.state.activeDialog === 'report') this.state.activeDialog = null;
    this.dialog.remove();
    if (this.host.getFocusedComponent() === this) this.host.setFocus(this.previousFocus);
    this.host.requestRender();
  }
}
