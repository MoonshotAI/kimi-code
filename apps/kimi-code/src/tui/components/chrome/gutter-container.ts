import { Container } from '@moonshot-ai/pi-tui';
import type {
  Component,
  TuiMouseDispatchResult,
  TuiMouseEvent,
  TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  type TuiPointerEvent,
  type UserSelect,
} from '@moonshot-ai/pi-tui/dom';

import { prefixPreservingOsc133Zone } from '#/tui/utils/osc133';
import { isRenderCacheEnabled } from '#/tui/utils/render-cache';

interface TranscriptRenderCache {
  width: number;
  childRefs: Component[];
  childRenderRefs: (readonly string[])[];
  prefixed: string[][];
  out: string[];
}

export interface GutterLayout {
  readonly contentWidth: number;
  readonly children: readonly { readonly component: Component; readonly height: number }[];
}

export interface ChildRows {
  readonly top: number;
  readonly height: number;
}

export interface GutterRows {
  readonly contentWidth: number;
  readonly children: readonly Component[];
  rowsOf(index: number): ChildRows;
}

export interface GutterBoxOptions {
  left?: number;
  right?: number;
}

export class GutterBox extends Box {
  constructor(options: GutterBoxOptions = {}) {
    super();
    this.left = options.left ?? 0;
    this.right = options.right ?? 0;
  }

  get left(): number {
    return this.style.paddingLeft ?? 0;
  }

  set left(value: number) {
    this.style.paddingLeft = value;
  }

  get right(): number {
    return this.style.paddingRight ?? 0;
  }

  set right(value: number) {
    this.style.paddingRight = value;
  }
}

export type UnhandledClick = (index: number, event?: TuiPointerEvent) => TuiMouseEventResult | undefined;

export class GutterContainer extends Container {
  private renderCache: TranscriptRenderCache | undefined;
  private renderedLayout: GutterLayout | undefined;
  private unhandledClick: UnhandledClick | undefined;
  private box: Box | undefined;
  private boxChildren: readonly Component[] = [];
  private boxDirty = true;
  private readonly wrappers = new WeakMap<Component, AnsiComponentElement>();

  setUnhandledClick(handler: UnhandledClick): void {
    this.unhandledClick = handler;
  }

  constructor(
    private readonly leftPad: number,
    private readonly rightPad: number,
  ) {
    super();
  }

  override addChild(component: Component): void {
    super.addChild(component);
    this.boxDirty = true;
  }

  override removeChild(component: Component): void {
    super.removeChild(component);
    this.boxDirty = true;
  }

  override clear(): void {
    super.clear();
    this.boxDirty = true;
  }

  override invalidate(): void {
    this.renderCache = undefined;
    super.invalidate();
  }

  element(): Box {
    let box = this.box;
    if (box === undefined) {
      box = new GutterBox({ left: this.leftPad, right: this.rightPad });
      box.addEventListener('click', (event) => {
        this.clickUnhandled(event);
      });
      this.box = box;
    }
    if (this.boxDirty) {
      this.boxDirty = false;
      this.boxChildren = [...this.children];
      replaceChangedChildren(box, this.boxChildren.map((child) => this.childElement(child)));
    }
    return box;
  }

  getRenderedLayout(): GutterLayout | undefined {
    return this.renderedLayout;
  }

  getElementLayout(): GutterRows | undefined {
    const box = this.box;
    if (box === undefined || !box.isConnected) return undefined;
    const { y, width } = box.getBoundingClientRect();
    const elements = box.children;
    return {
      contentWidth: Math.max(1, width - this.leftPad - this.rightPad),
      children: this.boxChildren,
      rowsOf: (index) => {
        for (let shown = index; shown >= 0; shown--) {
          if (elements[shown]!.hidden) continue;
          const rect = elements[shown]!.getBoundingClientRect();
          return shown === index
            ? { top: rect.y - y, height: rect.height }
            : { top: rect.y + rect.height - y, height: 0 };
        }
        return { top: 0, height: 0 };
      },
    };
  }

  override render(width: number): string[] {
    const inner = Math.max(1, width - this.leftPad - this.rightPad);
    const lead = ' '.repeat(this.leftPad);

    const cache = this.renderCache;
    const cacheValid =
      isRenderCacheEnabled() &&
      cache !== undefined &&
      cache.width === width &&
      cache.childRefs.length === this.children.length;

    const childRefs: Component[] = [];
    const childRenderRefs: (readonly string[])[] = [];
    const prefixed: string[][] = [];
    let allReused = cacheValid;
    const previousLayout = this.renderedLayout;
    let sameLayout =
      previousLayout?.contentWidth === inner &&
      previousLayout.children.length === this.children.length;

    let i = 0;
    for (const child of this.children) {
      const lines = child.render(inner);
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
        prefixed.push(lines.map((line) => prefixPreservingOsc133Zone(line, lead)));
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

    let out: string[];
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

    const laidOut = this.getElementLayout();
    const hit =
      laidOut === undefined
        ? this.renderedChildAt(adjusted.y, inner, event.width)
        : laidOutChildAt(laidOut, adjusted.y);
    if (hit === undefined) return undefined;
    const children = laidOut?.children ?? this.children;
    const child = children[hit.index]!;
    const offeredByHost =
      laidOut !== undefined && this.wrappers.has(child) && adjusted.x >= 0 && adjusted.x < inner;
    const handled = offeredByHost
      ? undefined
      : dispatchToChild(child, { ...adjusted, y: adjusted.y - hit.top, height: hit.height });
    if (handled) return handled;
    if (
      this.unhandledClick === undefined ||
      laidOut !== undefined ||
      adjusted.type !== 'click' ||
      adjusted.button !== 'left'
    ) {
      return undefined;
    }
    const fallback = this.unhandledClick(hit.index);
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

  private clickUnhandled(event: TuiPointerEvent): void {
    const box = this.box;
    if (this.unhandledClick === undefined || box === undefined || event.defaultPrevented) return;
    const child = this.boxChildren[shownChildAt(box, event)];
    const index = child === undefined ? -1 : this.children.indexOf(child);
    const result = index < 0 ? undefined : this.unhandledClick(index, event);
    if (result?.handled === true || result?.capture === true || result?.focus === true) event.preventDefault();
  }

  private renderedChildAt(y: number, innerWidth: number, outerWidth: number): ChildAt | undefined {
    const heights = this.childHeights(innerWidth, outerWidth);
    let top = 0;
    for (let index = 0; index < this.children.length; index++) {
      const height = heights[index] ?? 0;
      if (y >= top && y < top + height) return { index, top, height };
      top += height;
    }
    return undefined;
  }

  private childElement(child: Component): Element {
    if (DOM_ELEMENT in child) return (child as DomComponent)[DOM_ELEMENT]();
    let wrapper = this.wrappers.get(child);
    if (wrapper === undefined) {
      wrapper = new AnsiComponentElement(child);
      this.wrappers.set(child, wrapper);
    }
    return wrapper;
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

export class ElementGutter extends GutterContainer implements DomComponent {
  [DOM_ELEMENT](): Box {
    return this.element();
  }
}

export class UserSelectGutter extends ElementGutter {
  constructor(
    leftPad: number,
    rightPad: number,
    private readonly userSelect: UserSelect,
  ) {
    super(leftPad, rightPad);
  }

  override [DOM_ELEMENT](): Box {
    const box = super[DOM_ELEMENT]();
    box.style.userSelect = this.userSelect;
    return box;
  }
}

interface ChildAt extends ChildRows {
  readonly index: number;
}

function laidOutChildAt(layout: GutterRows, y: number): ChildAt | undefined {
  let low = 0;
  let high = layout.children.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (layout.rowsOf(middle).top <= y) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return undefined;
  const rows = layout.rowsOf(low - 1);
  return y < rows.top + rows.height ? { index: low - 1, ...rows } : undefined;
}

function shownChildAt(box: Box, event: TuiPointerEvent): number {
  let element: Element | null = event.target;
  while (element !== null && element.parentElement !== box) element = element.parentElement;
  if (element !== null) return box.children.indexOf(element);
  return box.children.findIndex((child) => {
    if (child.hidden) return false;
    const { y, height } = child.getBoundingClientRect();
    return event.y >= y && event.y < y + height;
  });
}

function replaceChangedChildren(box: Box, elements: readonly Element[]): void {
  const current = box.children;
  let head = 0;
  while (head < elements.length && head < current.length && current[head] === elements[head]) {
    head++;
  }
  let tail = 0;
  while (
    tail < elements.length - head &&
    tail < current.length - head &&
    current[current.length - 1 - tail] === elements[elements.length - 1 - tail]
  ) {
    tail++;
  }
  for (const stale of current.slice(head, current.length - tail)) stale.remove();
  const before = box.children[head] ?? null;
  for (const element of elements.slice(head, elements.length - tail)) {
    box.insertBefore(element, before);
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
