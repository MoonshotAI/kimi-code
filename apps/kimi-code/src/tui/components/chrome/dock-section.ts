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
  type ScrollViewScrollToOptions,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { mouseDispatch, ScrollMouseRouter } from '#/tui/utils/mouse';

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
 * pi-tui's ScrollView has no scroll notification, so the subclass reports
 * movement itself: a panel that mirrors the body's position (a dialog keeping
 * its cursor visible, a viewer following its tail) learns about a wheel turn
 * or a layout-driven clamp without polling.
 */
export class OverflowScrollView extends ScrollView {
  private readonly mouse = new ScrollMouseRouter((_direction, delta) => {
    this.scrollBy(delta);
    return true;
  }, true);
  private overflowChanged = false;
  private lastContentHeight = 0;
  private readonly onScroll: ((scrollTop: number) => void) | undefined;
  private readonly onLayout: (() => void) | undefined;

  constructor(component: Component, options: OverflowScrollViewOptions = {}) {
    super(component, { follow: options.follow, overscroll: 'contain', scrollbar: 'always' });
    this.onScroll = options.onScroll;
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
    const before = this.scrollTop;
    this.lastContentHeight = Math.max(0, Math.floor(contentHeight));
    super.updateLayout(contentHeight, viewportHeight, requestRender);
    this.notifyScroll(before);
    this.onLayout?.();
    // The head renders its scroll hint before the body's layout is known. Let
    // the host's layout effect request a content frame once the body settles;
    // requesting one from inside the layout pass would mark a view-only frame
    // as content and defeat frame reuse.
    if (this.canScroll !== overflowed) this.overflowChanged = true;
  }

  override scrollTo(scrollTop: number, options?: ScrollViewScrollToOptions): void {
    const before = this.scrollTop;
    super.scrollTo(scrollTop, options);
    this.notifyScroll(before);
  }

  override scrollBy(lines: number): number {
    const before = this.scrollTop;
    const remaining = super.scrollBy(lines);
    this.notifyScroll(before);
    return remaining;
  }

  override scrollToStart(): void {
    const before = this.scrollTop;
    super.scrollToStart();
    this.notifyScroll(before);
  }

  override scrollToEnd(): void {
    const before = this.scrollTop;
    super.scrollToEnd();
    this.notifyScroll(before);
  }

  private notifyScroll(before: number): void {
    if (this.scrollTop === before) return;
    this.onScroll?.(this.scrollTop);
  }

  consumeOverflowChange(): boolean {
    if (!this.overflowChanged) return false;
    this.overflowChanged = false;
    return true;
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    // Consume the wheel here so the renderer's fallback cannot hand overscroll to the transcript.
    if (event.type !== 'wheel') return undefined;
    this.mouse.handleMouse(event);
    return { handled: true, target: mouseTarget(this, event) };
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
  private readonly bodyScroll: OverflowScrollView | undefined;
  private pendingEnsureRange: { readonly start: number; readonly end: number } | undefined;
  private readonly partViews = new Map<DockPart, Component>();
  /** Heights the last render gave the parts, for inline pointer dispatch. */
  private readonly partHeights: Record<DockPart, number> = { head: 0, body: 0, foot: 0 };

  constructor(readonly layout?: DockLayout) {
    super();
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
   * Inline dispatch by the heights the last render produced. Container's own
   * dispatch reads a child-lines cache that only `Container.render` refreshes
   * — and a DockSection renders through `VStack`, so that cache would keep
   * pointing at the tab the pointer last rendered.
   */
  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (event.y < 0 || event.y >= event.height) return undefined;
    let y = event.y;
    for (const part of ['head', 'body', 'foot'] as const) {
      const height = this.partHeights[part];
      if (y < height) {
        const view = this.partViews.get(part);
        if (view === undefined) return undefined;
        const local = { ...event, y, height };
        const result = view.handleMouse?.(local);
        return result === undefined ? undefined : mouseDispatch(view, local, result);
      }
      y -= height;
    }
    if (this.layout === undefined && event.type === 'wheel') {
      const body = this.partViews.get('body');
      const result = body?.handleMouse?.(event);
      return body !== undefined && result !== undefined
        ? mouseDispatch(body, event, result)
        : undefined;
    }
    return undefined;
  }

  /** Scroll a docked body by `lines`; false when it did not move (inline, or already at the edge). */
  scrollBody(lines: number): boolean {
    if (this.bodyScroll === undefined) return false;
    this.pendingEnsureRange = undefined;
    return this.bodyScroll.scrollBy(lines) !== lines;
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

  protected isBodyScrolledNearEnd(thresholdRows = 3): boolean {
    const scroll = this.bodyScroll;
    if (scroll === undefined || !scroll.canScroll) return false;
    return scroll.scrollTop + scroll.viewportHeight + thresholdRows >= scroll.measuredContentHeight;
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

  consumeOverflowChange(): boolean {
    return this.bodyScroll?.consumeOverflowChange() ?? false;
  }

  /** Called after the docked body scrolled; a panel mirroring its position hooks this. */
  protected onBodyScrolled(): void {}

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
