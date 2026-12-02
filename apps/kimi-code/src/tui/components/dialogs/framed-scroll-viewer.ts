/**
 * FramedScrollViewer — the shared frame for full-screen readers: one header
 * line, a bordered body that scrolls within the window, and a footer with the
 * position indicator and the key hints.
 *
 * The three takeover viewers (approval preview, task output, agent activity
 * before it became embeddable) used to carry three copies of the scroll,
 * keyboard and paint code. This base owns it once and lets each viewer say only
 * what its header, body and footer say.
 *
 * The body scrolls itself rather than living in a layout ScrollView: a takeover
 * replaces the whole layout root, so the viewer's own `scrollTop` is the
 * viewport. That keeps the regular-mode and fullscreen renderings identical and
 * makes the wheel a direct scroll instead of a layout round-trip. The footer
 * hints are pointer targets — a click on "cancel" closes the view.
 */

import {
  Key,
  matchesKey,
  type Component,
  type Focusable,
  type Terminal,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  truncateToWidth,
  visibleWidth,
} from '@moonshot-ai/pi-tui';

import { currentTheme } from '#/tui/theme';
import { DialogMouse, mouseDispatch } from '#/tui/utils/mouse';
import { printableChar } from '#/tui/utils/printable-key';

const ELLIPSIS = '…';

export type ActionHintState = 'passive' | 'clickable' | 'hovered';

export function formatActionHint(keys: string, label: string, state: ActionHintState): string {
  const keyPart = currentTheme.boldFg('primary', keys);
  if (state === 'passive') {
    return `${keyPart} ${currentTheme.fg('textMuted', label)}`;
  }
  if (state === 'hovered') {
    return currentTheme.underline(`${keyPart} ${currentTheme.boldFg('textStrong', label)}`);
  }
  return `${keyPart} ${currentTheme.fg('text', label)}`;
}

export interface ViewerFooterItem {
  readonly keys: string;
  readonly label: string;
  readonly onClick?: () => void;
}

export interface FramedScrollViewerOptions {
  readonly terminal: Terminal;
  readonly follow?: 'none' | 'end';
  readonly enableHalfPageCtrlKeys?: boolean;
}

interface FooterSpan {
  readonly start: number;
  readonly end: number;
  readonly item: ViewerFooterItem;
}

export function fitViewerLine(line: string, width: number): string {
  const safeWidth = Math.max(0, width);
  const clipped =
    visibleWidth(line) > safeWidth ? truncateToWidth(line, safeWidth, ELLIPSIS) : line;
  const pad = Math.max(0, safeWidth - visibleWidth(clipped));
  return pad === 0 ? clipped : clipped + ' '.repeat(pad);
}

export abstract class FramedScrollViewer implements Component, Focusable {
  focused = false;
  // A full-screen reader taken over as the layout root: it pages its own body.
  readonly ownsViewportKeys = true;

  protected readonly terminal: Terminal;
  private readonly followEndByDefault: boolean;
  private readonly enableHalfPageCtrlKeys: boolean;
  private readonly mouse = new DialogMouse(() => this.focused);

  private scrollTop = 0;
  private followTail: boolean;
  private lastBodyCount = 0;
  private lastInnerWidth = 76;
  private footerRow = -1;
  private footerSpans: readonly FooterSpan[] = [];
  private hoveredFooterIndex: number | undefined;

  protected constructor(options: FramedScrollViewerOptions) {
    this.terminal = options.terminal;
    this.followEndByDefault = options.follow === 'end';
    this.followTail = this.followEndByDefault;
    this.enableHalfPageCtrlKeys = options.enableHalfPageCtrlKeys === true;
  }

  invalidate(): void {}

  handleInput(data: string): void {
    const visible = this.viewableRows();
    const printable = printableChar(data);

    if (matchesKey(data, Key.escape) || printable === 'q' || printable === 'Q') {
      this.onClose();
      return;
    }
    if (this.handleExtraKey(data, printable)) return;

    if (matchesKey(data, Key.up) || printable === 'k') {
      this.scrollViewerBy(-1);
      return;
    }
    if (matchesKey(data, Key.down) || printable === 'j') {
      this.scrollViewerBy(1);
      return;
    }
    if (
      matchesKey(data, Key.pageUp) ||
      (this.enableHalfPageCtrlKeys && matchesKey(data, Key.ctrl('u'))) ||
      printable === ' ' ||
      data === '\u0002'
    ) {
      this.scrollViewerBy(-Math.max(1, visible - 1));
      return;
    }
    if (
      matchesKey(data, Key.pageDown) ||
      (this.enableHalfPageCtrlKeys && matchesKey(data, Key.ctrl('d'))) ||
      data === '\u0006'
    ) {
      this.scrollViewerBy(Math.max(1, visible - 1));
      return;
    }
    if (matchesKey(data, Key.home) || printable === 'g') {
      this.scrollViewerToStart();
      return;
    }
    if (matchesKey(data, Key.end) || printable === 'G') {
      this.scrollViewerToEnd();
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (event.type === 'wheel') {
      const delta = event.wheelDelta ?? 0;
      const moved = delta !== 0 && this.scrollViewerBy(delta);
      return mouseDispatch(this, event, { handled: true, render: moved });
    }

    const footerIndex = this.footerSpanIndexAt(event);

    if (event.type === 'move') {
      if (footerIndex === undefined && this.hoveredFooterIndex === undefined) return undefined;
      const changed = this.setHoveredFooter(footerIndex);
      return changed ? mouseDispatch(this, event, { handled: true, render: true }) : undefined;
    }

    if (footerIndex !== undefined && (event.type === 'press' || event.type === 'click')) {
      const handoff = this.mouse.handoff(event);
      if (handoff !== undefined) return mouseDispatch(this, event, handoff);
      if (event.button !== 'left') return undefined;
      if (event.type === 'press') {
        this.setHoveredFooter(footerIndex);
        return mouseDispatch(this, event, { handled: true, render: true });
      }
      if (this.mouse.settling(event)) return mouseDispatch(this, event, { handled: true });
      this.footerSpans[footerIndex]?.item.onClick?.();
      return mouseDispatch(this, event, { handled: true, render: true });
    }

    // Body and header presses, drags and moves stay unhandled, exactly as
    // upstream's ScrollFrameBox leaves them: that is what lets the alternate
    // screen's generic drag selection start on the framed text. Consuming them
    // here would make a takeover viewer uncopyable.
    return undefined;
  }

  render(width: number): string[] {
    const rows = Math.max(3, this.terminal.rows);
    const bodyHeight = rows - 2;
    const innerWidth = Math.max(1, width - 4);
    this.lastInnerWidth = innerWidth;
    const allLines = this.getBodyLines(innerWidth);
    this.lastBodyCount = allLines.length;

    const viewRows = Math.max(1, bodyHeight - 2);
    const max = Math.max(0, allLines.length - viewRows);
    if (this.followTail) {
      this.scrollTop = max;
    } else {
      this.scrollTop = Math.max(0, Math.min(this.scrollTop, max));
    }

    const header = this.renderHeaderLine(width);
    const top = currentTheme.fg('primary', '┌' + '─'.repeat(Math.max(0, width - 2)) + '┐');
    const bottom = currentTheme.fg('primary', '└' + '─'.repeat(Math.max(0, width - 2)) + '┘');
    const window = this.getBodyWindow(this.scrollTop, viewRows, innerWidth, allLines);
    const body: string[] = [];
    for (let i = 0; i < viewRows; i++) {
      body.push(
        currentTheme.fg('primary', '│ ') +
          fitViewerLine(window[i] ?? '', innerWidth) +
          currentTheme.fg('primary', ' │'),
      );
    }
    const footer = this.renderFooterLine(width, bodyHeight, allLines.length);
    this.footerRow = 1 + bodyHeight;
    return [header, top, ...body, bottom, footer];
  }

  /** The lines the body scrolls over; `getBodyWindow` may style a slot lazily. */
  protected abstract getBodyLines(innerWidth: number): readonly string[];

  /** The visible slice of the body, styled for `start`..`start+count`. */
  protected getBodyWindow(
    start: number,
    count: number,
    _innerWidth: number,
    allLines: readonly string[],
  ): readonly string[] {
    return allLines.slice(start, start + count);
  }

  protected abstract renderHeaderLine(width: number): string;
  protected abstract getFooterItems(): readonly ViewerFooterItem[];
  protected abstract onClose(): void;

  /** Extra keys a subclass handles before the shared navigation keys. */
  protected handleExtraKey(_data: string, _printable: string | undefined): boolean {
    return false;
  }

  protected isAtBottom(): boolean {
    return this.followTail || this.scrollTop >= this.maxScroll();
  }

  /** Re-clamp after the body changed; `pinToBottom` keeps a tailing reader at the end. */
  protected syncAfterContentUpdate(pinToBottom: boolean, totalLines: number): void {
    this.lastBodyCount = totalLines;
    const max = Math.max(0, totalLines - this.viewableRows());
    if (pinToBottom) {
      this.scrollTop = max;
      this.followTail = this.followEndByDefault;
    } else {
      this.scrollTop = Math.max(0, Math.min(this.scrollTop, max));
    }
  }

  private maxScroll(): number {
    const count =
      this.lastBodyCount > 0 ? this.lastBodyCount : this.getBodyLines(this.lastInnerWidth).length;
    this.lastBodyCount = count;
    return Math.max(0, count - this.viewableRows());
  }

  private viewableRows(): number {
    return Math.max(1, this.terminal.rows - 4);
  }

  private scrollViewerBy(delta: number): boolean {
    const before = this.scrollTop;
    const max = this.maxScroll();
    const current = this.followTail ? max : this.scrollTop;
    const next = Math.max(0, Math.min(max, current + delta));
    this.scrollTop = next;
    this.followTail = this.followEndByDefault && next >= max;
    return next !== before;
  }

  private scrollViewerToStart(): void {
    this.scrollTop = 0;
    this.followTail = false;
  }

  private scrollViewerToEnd(): void {
    this.scrollTop = this.maxScroll();
    this.followTail = this.followEndByDefault;
  }

  private renderFooterLine(width: number, bodyHeight: number, total: number): string {
    const viewRows = Math.max(1, bodyHeight - 2);
    const maxScroll = Math.max(0, total - viewRows);
    const clampedTop = Math.max(0, Math.min(this.scrollTop, maxScroll));
    const percent = maxScroll === 0 ? 100 : Math.round((clampedTop / maxScroll) * 100);
    const lineFrom = total === 0 ? 0 : clampedTop + 1;
    const lineTo = Math.min(total, clampedTop + viewRows);

    const position = currentTheme.fg(
      'textMuted',
      ` ${String(lineFrom)}-${String(lineTo)} / ${String(total)} (${String(percent)}%) `,
    );

    const spans: FooterSpan[] = [];
    let col = 1;
    const chunks: string[] = [];
    for (const item of this.getFooterItems()) {
      const spanIndex = spans.length;
      const state: ActionHintState =
        item.onClick === undefined
          ? 'passive'
          : this.hoveredFooterIndex === spanIndex
            ? 'hovered'
            : 'clickable';
      const rendered = formatActionHint(item.keys, item.label, state);
      const itemWidth = visibleWidth(rendered);
      if (item.onClick !== undefined && col < width) {
        spans.push({ start: col, end: Math.min(width, col + itemWidth), item });
      }
      chunks.push(rendered);
      col += itemWidth + 2;
    }
    this.footerSpans = spans;

    const left = ` ${chunks.join('  ')}`;
    const leftWidth = visibleWidth(left);
    const rightWidth = visibleWidth(position);
    if (leftWidth + 2 + rightWidth <= width) {
      return left + ' '.repeat(width - leftWidth - rightWidth) + position;
    }
    return fitViewerLine(left, width);
  }

  private footerSpanIndexAt(event: TuiMouseEvent): number | undefined {
    if (event.y !== this.footerRow) return undefined;
    const index = this.footerSpans.findIndex(
      (span) => event.x >= span.start && event.x < span.end,
    );
    return index >= 0 ? index : undefined;
  }

  private setHoveredFooter(index: number | undefined): boolean {
    if (this.hoveredFooterIndex === index) return false;
    this.hoveredFooterIndex = index;
    this.invalidate();
    return true;
  }
}
