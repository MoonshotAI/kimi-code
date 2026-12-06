/**
 * DockSection — a panel made of a fixed head, a body and a fixed foot.
 *
 * Inline (regular mode, no `DockLayout`) the three parts simply stack and the
 * host's GutterContainer pads them. Docked (fullscreen) the section sits in
 * the layout tree itself: each part carries its own gutter, the body lives in
 * a ScrollView capped at `maxBodyRows` and scrolls with the wheel, and the
 * head and foot never shrink — so a long body cannot push the foot (options,
 * key hints) off the screen. A part that takes focus on a click hands it to
 * the whole section.
 */

import {
  ScrollView,
  VStack,
  type Component,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { mouseDispatch } from '#/tui/utils/mouse';

import { GutterContainer } from './gutter-container';

export interface DockLayout {
  readonly maxBodyRows: number;
  readonly follow?: 'none' | 'end';
}

export type DockPart = 'head' | 'body' | 'foot';

export interface OverflowScrollViewOptions {
  readonly follow?: 'none' | 'end';
  readonly onScroll?: (scrollTop: number) => void;
  readonly onLayout?: () => void;
}

/**
 * Keeps the scrollbar column reserved but paints the bar only while the body
 * overflows, so a short body shows no track and a long one always shows where
 * it is.
 *
 * Scroll movement comes from `ScrollView`'s own `onScroll` notification, so a
 * panel that mirrors the body's position (a dialog keeping its cursor
 * visible, a viewer following its tail) learns about a wheel turn or a
 * layout-driven clamp without polling.
 */
export class OverflowScrollView extends ScrollView {
  private overflowChanged = false;
  private lastContentHeight = 0;
  private readonly onLayout: (() => void) | undefined;

  constructor(component: Component, options: OverflowScrollViewOptions = {}) {
    super(component, {
      follow: options.follow,
      overscroll: 'contain',
      scrollbar: 'always',
      onScroll: options.onScroll,
    });
    this.onLayout = options.onLayout;
  }

  get measuredContentHeight(): number {
    return this.lastContentHeight;
  }

  override get isScrollbarVisible(): boolean {
    return this.canScroll;
  }

  override updateLayout(contentHeight: number, viewportHeight: number, requestRender: () => void): void {
    const overflowed = this.canScroll;
    this.lastContentHeight = Math.max(0, Math.floor(contentHeight));
    super.updateLayout(contentHeight, viewportHeight, requestRender);
    this.onLayout?.();
    // The head renders its scroll hint before the body's layout is known. Let
    // the host's layout effect request a content frame once the body settles;
    // requesting one from inside the layout pass would mark a view-only frame
    // as content and defeat frame reuse.
    if (this.canScroll !== overflowed) this.overflowChanged = true;
  }

  consumeOverflowChange(): boolean {
    if (!this.overflowChanged) return false;
    this.overflowChanged = false;
    return true;
  }
}

export function createInteractiveChildView(
  owner: Component,
  render: (width: number) => string[],
  handleMouse: (event: TuiMouseEvent) => TuiMouseEventResult | undefined,
): Component {
  const component: Component = {
    render,
    invalidate: () => {},
    handleMouse: (event) => {
      const result = handleMouse(event);
      if (result?.focus !== true) return result;
      return { ...result, handled: true, focusTarget: owner, target: mouseTarget(component, event) };
    },
  };
  return component;
}

export function mouseTarget(component: Component, event: TuiMouseEvent): TuiMouseDispatchResult['target'] {
  return {
    component,
    originX: event.screenX - event.x,
    originY: event.screenY - event.y,
    width: event.width,
    height: event.height,
  };
}

export abstract class DockSection extends VStack {
  private currentLayout: DockLayout | undefined;
  private bodyScroll: OverflowScrollView | undefined;
  private pendingEnsureRange: { readonly start: number; readonly end: number } | undefined;
  private readonly partViews = new Map<DockPart, Component>();
  /** Heights the last render gave the parts, for inline pointer dispatch. */
  private readonly partHeights: Record<DockPart, number> = { head: 0, body: 0, foot: 0 };

  constructor(layout?: DockLayout) {
    super();
    this.mountLayout(layout);
  }

  get layout(): DockLayout | undefined {
    return this.currentLayout;
  }

  setLayout(layout?: DockLayout): void {
    this.mountLayout(layout);
    this.invalidate();
  }

  private mountLayout(layout?: DockLayout): void {
    this.currentLayout = layout;
    this.pendingEnsureRange = undefined;
    this.partViews.clear();
    this.partHeights.head = 0;
    this.partHeights.body = 0;
    this.partHeights.foot = 0;
    super.clear();
    const view = (part: DockPart): Component => {
      const component = createInteractiveChildView(
        this,
        (width) => {
          const lines = this.renderPart(part, width);
          this.partHeights[part] = lines.length;
          return lines;
        },
        (event) => {
          const result = this.handlePartMouse(part, event);
          if (result !== undefined) return result;
          if (this.layout === undefined && event.type === 'wheel' && part !== 'body') {
            // Inline there is no body scroll view to contain the wheel, so a
            // wheel over the head or foot keeps its pre-dock meaning: the body
            // handles it (paging, stepping, or scrolling its own content).
            return this.partViews.get('body')?.handleMouse?.(event);
          }
          if (part !== 'body' && this.bodyScroll !== undefined && event.type === 'wheel') {
            const delta = event.wheelDelta ?? 0;
            const moved = delta !== 0 && this.scrollBody(delta);
            return { handled: true, render: moved };
          }
          return;
        },
      );
      this.partViews.set(part, component);
      return component;
    };
    if (layout === undefined) {
      this.bodyScroll = undefined;
      this.addChild(view('head'));
      this.addChild(view('body'));
      this.addChild(view('foot'));
      return;
    }
    this.bodyScroll = new OverflowScrollView(padded(view('body')), {
      follow: layout.follow,
      onScroll: () => {
        this.onBodyScrolled();
      },
      onLayout: () => {
        const range = this.pendingEnsureRange;
        if (range === undefined) return;
        this.pendingEnsureRange = undefined;
        this.scrollRangeIntoView(range.start, range.end);
      },
    });
    this.addChild(padded(view('head')), { shrink: 0 });
    this.addChild(this.bodyScroll, { shrink: 1, minSize: 0, maxSize: layout.maxBodyRows });
    this.addChild(padded(view('foot')), { shrink: 0 });
  }

  /**
   * Pointer dispatch for a DockSection that receives the event before its
   * parts do: the regular-mode editor container, or a docked section rendered
   * outside the layout tree (the fullscreen status-surface approval region
   * renders `panel.render(width)` and forwards clicks here).
   *
   * Inline — and docked-but-not-yet-laid-out, where the body ScrollView has
   * no viewport — the parts' own heights are the frame. Once the layout has
   * given the body a viewport, the body is cut to it and its y is offset by
   * the scroll position; otherwise a footer row would land in the body and
   * commit a row the pointer never touched. When the DockSection is a layout
   * node, the layout dispatches to the part views first and this method only
   * sees rows they left unanswered.
   */
  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (event.y < 0 || event.y >= event.height) return undefined;
    const scroll = this.bodyScroll;
    const viewport = scroll?.viewportHeight ?? 0;
    if (this.layout === undefined || viewport <= 0) return this.dispatchInline(event);

    const head = this.partHeights.head;
    let y = event.y;
    if (y < head) return this.dispatchPart('head', event, y, head);
    y -= head;
    if (y < viewport) {
      if (event.type === 'wheel') {
        const delta = event.wheelDelta ?? 0;
        if (delta === 0) return undefined;
        return mouseDispatch(this, event, { handled: true, render: this.scrollBody(delta) });
      }
      return this.dispatchPart(
        'body',
        event,
        y + (scroll?.scrollTop ?? 0),
        scroll?.measuredContentHeight ?? viewport,
      );
    }
    y -= viewport;
    return this.dispatchPart('foot', event, y, this.partHeights.foot);
  }

  private dispatchInline(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    let y = event.y;
    for (const part of ['head', 'body', 'foot'] as const) {
      const height = this.partHeights[part];
      if (y < height) return this.dispatchPart(part, event, y, height);
      y -= height;
    }
    if (event.type === 'wheel') {
      return this.dispatchPart('body', event, event.y, this.partHeights.body);
    }
    return undefined;
  }

  private dispatchPart(
    part: DockPart,
    event: TuiMouseEvent,
    y: number,
    height: number,
  ): TuiMouseDispatchResult | undefined {
    const view = this.partViews.get(part);
    if (view === undefined) return undefined;
    const local = { ...event, y, height };
    const result = view.handleMouse?.(local);
    return result === undefined ? undefined : mouseDispatch(view, local, result);
  }

  /** Scroll a docked body by `lines`; false when it did not move (inline, or already at the edge). */
  scrollBody(lines: number): boolean {
    if (this.bodyScroll === undefined) return false;
    this.pendingEnsureRange = undefined;
    return this.bodyScroll.scrollBy(lines) !== lines;
  }

  /**
   * Render the section for a host that paints it inline and owns the row budget
   * itself — the status surface's approval region.
   *
   * The body is what gets clipped, and it starts at `bodyOffset`, which is how
   * such a host scrolls. `keepFoot` reserves the foot's rows so an inline input
   * stays reachable however long the body is; without it the foot is not drawn
   * at all, for a host that already lists the same choices itself. The part
   * heights are updated for the rows actually drawn, so pointer dispatch keeps
   * mapping a click to the row the reader sees.
   */
  renderClipped(
    width: number,
    rows: number,
    bodyOffset = 0,
    keepFoot = true,
  ): {
    readonly lines: string[];
    readonly headRows: number;
    readonly bodyRows: number;
    readonly footRows: number;
    readonly bodyStart: number;
    readonly shownBodyRows: number;
  } {
    const head = this.renderPart('head', width);
    const body = this.renderPart('body', width);
    const foot = keepFoot ? this.renderPart('foot', width) : [];
    const room = Math.max(0, rows - head.length - foot.length);
    const start = Math.max(0, Math.min(bodyOffset, Math.max(0, body.length - room)));
    const shown = body.slice(start, start + room);
    this.partHeights.head = head.length;
    this.partHeights.body = shown.length;
    this.partHeights.foot = foot.length;
    return {
      lines: [...head, ...shown, ...foot],
      headRows: head.length,
      bodyRows: body.length,
      footRows: foot.length,
      bodyStart: start,
      shownBodyRows: shown.length,
    };
  }

  /**
   * Keep the range visible. Inline there is no body scroll, and docked the
   * viewport is only known after the next layout pass, so the request is
   * re-applied from `onLayout` until it can be honoured.
   */
  protected ensureBodyVisible(startRow: number, endRow: number): void {
    if (this.bodyScroll === undefined) return;
    this.pendingEnsureRange = { start: startRow, end: endRow };
    this.scrollRangeIntoView(startRow, endRow);
  }

  private scrollRangeIntoView(startRow: number, endRow: number): void {
    const scroll = this.bodyScroll;
    if (scroll === undefined) return;
    const viewport = scroll.viewportHeight;
    if (viewport <= 0) return;
    if (startRow < scroll.scrollTop) {
      scroll.scrollTo(startRow);
    } else if (endRow > scroll.scrollTop + viewport) {
      scroll.scrollTo(Math.max(0, endRow - viewport));
    }
  }

  /**
   * Whether a docked body is taller than its rows, judged from a head or foot
   * render at `partWidth`: the body renders one column narrower (the
   * scrollbar's), and the last layout covers a dock squeezed below the cap.
   */
  protected bodyOverflows(partWidth: number): boolean {
    if (this.layout === undefined || this.bodyScroll === undefined) return false;
    return (
      this.bodyScroll.canScroll ||
      this.renderPart('body', Math.max(1, partWidth - 1)).length > this.layout.maxBodyRows
    );
  }

  scrollBodyToTop(): void {
    this.pendingEnsureRange = undefined;
    this.bodyScroll?.scrollToStart();
  }

  protected isBodyScrolledNearEnd(thresholdRows = 3): boolean {
    const scroll = this.bodyScroll;
    if (scroll === undefined || !scroll.canScroll) return false;
    return (
      scroll.scrollTop + scroll.viewportHeight + thresholdRows >= scroll.measuredContentHeight
    );
  }

  protected onBodyScrolled(): void {}

  consumeOverflowChange(): boolean {
    return this.bodyScroll?.consumeOverflowChange() ?? false;
  }

  protected abstract renderPart(part: DockPart, width: number): string[];

  protected handlePartMouse(
    _part: DockPart,
    _event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    return undefined;
  }
}

function padded(component: Component): GutterContainer {
  const gutter = new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  gutter.addChild(component);
  return gutter;
}
