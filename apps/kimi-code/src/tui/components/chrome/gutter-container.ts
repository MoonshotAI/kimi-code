import {
  Container,
  offsetRenderLine,
  RENDER_LINES,
  renderComponentLines,
  renderLineTexts,
  type Component,
  type TuiRenderLine,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  withRenderLineText,
} from '@moonshot-ai/pi-tui';

import { prefixPreservingOsc133Zone } from '#/tui/utils/osc133';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

interface TranscriptRenderCache {
  width: number;
  childRefs: Component[];
  childRenderRefs: TuiRenderLine[][];
  prefixed: TuiRenderLine[][];
  out: TuiRenderLine[];
}

export interface GutterLayout {
  readonly contentWidth: number;
  readonly children: readonly { readonly component: Component; readonly height: number }[];
}

export class GutterContainer extends Container {
  private renderCache: TranscriptRenderCache | undefined;
  private renderedLayout: GutterLayout | undefined;
  private unhandledClick: ((index: number) => TuiMouseEventResult | undefined) | undefined;

  setUnhandledClick(handler: (index: number) => TuiMouseEventResult | undefined): void {
    this.unhandledClick = handler;
  }

  constructor(
    private readonly leftPad: number,
    private readonly rightPad: number,
  ) {
    super();
  }

  override invalidate(): void {
    this.renderCache = undefined;
    super.invalidate();
  }

  getRenderedLayout(): GutterLayout | undefined {
    return this.renderedLayout;
  }

  selectionTargetAt(row: number, column: number) {
    const layout = this.renderedLayout;
    if (layout === undefined) return undefined;
    let childY = 0;
    for (const child of layout.children) {
      if (row >= childY && row < childY + child.height) {
        return {
          component: child.component,
          row: row - childY,
          col: column - this.leftPad,
          originX: this.leftPad,
          originY: childY,
        };
      }
      childY += child.height;
    }
    return undefined;
  }

  selectionExclusions(width: number) {
    const exclusions = [{ start: 0, end: this.leftPad }];
    if (this.rightPad > 0) {
      exclusions.push({ start: Math.max(0, width - this.rightPad), end: width });
    }
    return exclusions;
  }

  override render(width: number): string[] {
    return renderLineTexts(this[RENDER_LINES](width));
  }

  override [RENDER_LINES](width: number): TuiRenderLine[] {
    const inner = Math.max(1, width - this.leftPad - this.rightPad);
    const lead = ' '.repeat(this.leftPad);

    const cache = this.renderCache;
    const cacheValid =
      isRenderCacheEnabled() &&
      cache !== undefined &&
      cache.width === width &&
      cache.childRefs.length === this.children.length;

    const childRefs: Component[] = [];
    const childRenderRefs: TuiRenderLine[][] = [];
    const prefixed: TuiRenderLine[][] = [];
    let allReused = cacheValid;
    const previousLayout = this.renderedLayout;
    let sameLayout =
      previousLayout?.contentWidth === inner &&
      previousLayout.children.length === this.children.length;

    let i = 0;
    for (const child of this.children) {
      const lines = renderComponentLines(child, inner);
      sameLayout =
        sameLayout &&
        previousLayout!.children[i]!.component === child &&
        previousLayout!.children[i]!.height === lines.length;
      childRefs.push(child);
      childRenderRefs.push(lines);
      const reused =
        cacheValid && cache.childRefs[i] === child && cache.childRenderRefs[i] === lines;
      if (reused) {
        prefixed.push(cache.prefixed[i]!);
      } else {
        allReused = false;
        prefixed.push(
          lines.map((line) =>
            withRenderLineText(
              offsetRenderLine(line, this.leftPad),
              prefixPreservingOsc133Zone(line.text, lead),
            ),
          ),
        );
      }
      i++;
    }

    if (!sameLayout) {
      this.renderedLayout = {
        contentWidth: inner,
        children: childRefs.map((component, index) => ({
          component,
          height: childRenderRefs[index]!.length,
        })),
      };
    }

    let out: TuiRenderLine[];
    if (allReused) {
      out = cache!.out;
    } else {
      out = [];
      for (const lines of prefixed) {
        for (const line of lines) out.push(line);
      }
    }

    if (isRenderCacheEnabled()) {
      this.renderCache = { width, childRefs, childRenderRefs, prefixed, out };
    }

    return out;
  }

  override handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    const inner = Math.max(1, event.width - this.leftPad - this.rightPad);
    const adjusted: TuiMouseEvent = { ...event, x: event.x - this.leftPad, width: inner };
    if (adjusted.y < 0 || adjusted.y >= adjusted.height) return undefined;

    const heights = this.childHeights(inner, event.width);
    let childY = 0;
    for (let index = 0; index < this.children.length; index++) {
      const height = heights[index] ?? 0;
      if (adjusted.y < childY || adjusted.y >= childY + height) {
        childY += height;
        continue;
      }
      const child = this.children[index]!;
      const handled = dispatchToChild(child, { ...adjusted, y: adjusted.y - childY, height });
      if (handled) return handled;
      if (
        this.unhandledClick === undefined ||
        adjusted.type !== 'click' ||
        adjusted.button !== 'left'
      ) {
        return undefined;
      }
      const fallback = this.unhandledClick(index);
      if (fallback === undefined || (!fallback.handled && !fallback.capture && !fallback.focus)) {
        return undefined;
      }
      return {
        handled: true,
        capture: fallback.capture,
        focus: fallback.focus,
        render: fallback.render,
        target: {
          component: this,
          originX: event.screenX - event.x,
          originY: event.screenY - event.y,
          width: event.width,
          height: event.height,
        },
      };
    }
    return undefined;
  }

  private childHeights(innerWidth: number, outerWidth: number): number[] {
    const cache = this.renderCache;
    if (
      cache !== undefined &&
      cache.width === outerWidth &&
      cache.childRefs.length === this.children.length &&
      cache.childRefs.every((child, index) => child === this.children[index])
    ) {
      return cache.prefixed.map((lines) => lines.length);
    }
    return this.children.map((child) => child.render(innerWidth).length);
  }
}

function dispatchToChild(
  child: Component,
  event: TuiMouseEvent,
): TuiMouseDispatchResult | undefined {
  const result = child.handleMouse?.(event);
  if (!result) return undefined;
  if ('target' in result) return result as TuiMouseDispatchResult;
  if (!result.handled && !result.capture && !result.focus) return undefined;
  return {
    ...result,
    handled: true,
    focusTarget: result.focus ? child : undefined,
    target: {
      component: child,
      originX: event.screenX - event.x,
      originY: event.screenY - event.y,
      width: event.width,
      height: event.height,
    },
  };
}
