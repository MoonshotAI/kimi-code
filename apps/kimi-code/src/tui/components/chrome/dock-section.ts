import {
  ScrollView,
  truncateToWidth,
  VStack,
  wrapTextWithAnsi,
  type Component,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  ScrollView as DomScrollView,
  setLegacyUserSelect,
  type Element,
} from '@moonshot-ai/pi-tui/dom';

import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';

import { ElementGutter, GutterBox, GutterContainer } from './gutter-container';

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

const MIN_BODY_ROWS = 3;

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
    if (this.canScroll !== overflowed) this.overflowChanged = true;
  }

  consumeOverflowChange(): boolean {
    if (!this.overflowChanged) return false;
    this.overflowChanged = false;
    return true;
  }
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

interface DockPanelViewOptions {
  maxBodyRows?: number;
}

class DockPanelView extends DomScrollView {
  readonly head = new GutterBox({ left: CHROME_GUTTER, right: CHROME_GUTTER });
  readonly bodyScroll = new DomScrollView();
  readonly body = new GutterBox({ left: CHROME_GUTTER, right: CHROME_GUTTER });
  readonly foot = new GutterBox({ left: CHROME_GUTTER, right: CHROME_GUTTER });

  constructor(options: DockPanelViewOptions = {}) {
    super();

    this.style.overscrollBehavior = 'contain';
    this.bodyScroll.style.flexShrink = 1;
    this.bodyScroll.style.minHeight = 0;
    this.bodyScroll.style.scrollbarGutter = 'stable';
    this.bodyScroll.style.userSelect = 'contain';
    this.bodyScroll.append(this.body);
    this.append(this.head, this.bodyScroll, this.foot);

    this.maxBodyRows = options.maxBodyRows;
  }

  get maxBodyRows(): number | undefined {
    return this.bodyScroll.style.maxHeight;
  }

  set maxBodyRows(value: number | undefined) {
    this.bodyScroll.style.maxHeight = value;
  }
}

export abstract class DockSection extends VStack {
  private currentLayout: DockLayout | undefined;
  private bodyScroll: OverflowScrollView | undefined;
  private pendingEnsureRange: { readonly start: number; readonly end: number } | undefined;
  private partViews: Partial<Record<DockPart, Component>> = {};
  private domRoot: Box | undefined;
  private domScroll: DomScrollView | undefined;
  private domFollowingEnd = false;
  private lastDomScrollTop = 0;
  private lastDomMaxScroll = -1;
  private lastDomCanScroll = false;
  private lastDomSize = '';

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
    this.domRoot = undefined;
    this.domScroll = undefined;
    this.domFollowingEnd = layout?.follow === 'end';
    this.lastDomScrollTop = 0;
    this.lastDomMaxScroll = -1;
    this.lastDomCanScroll = false;
    this.lastDomSize = '';
    Reflect.deleteProperty(this, DOM_ELEMENT);
    Reflect.deleteProperty(this, 'handleMouse');
    this.clear();
    const view = (part: DockPart): Component => {
      const component = createInteractiveChildView(
        this,
        (width) => this.renderPart(part, width),
        (event) => {
          const result = this.handlePartMouse(part, event);
          if (result !== undefined) return result;
          if (part !== 'body' && this.bodyScroll !== undefined && event.type === 'wheel') {
            const delta = event.wheelDelta ?? 0;
            const moved = delta !== 0 && this.scrollBody(delta);
            return { handled: true, render: moved };
          }
          return undefined;
        },
      );
      const createElement = this.partElement(part);
      if (createElement === undefined) return component;
      let element: Box | undefined;
      return Object.assign(component, { [DOM_ELEMENT]: () => (element ??= createElement()) });
    };
    const head = view('head');
    const body = view('body');
    const foot = view('foot');
    this.partViews = { head, body, foot };
    if (DOM_ELEMENT in head || DOM_ELEMENT in body || DOM_ELEMENT in foot) {
      Object.assign(this, { [DOM_ELEMENT]: () => this.ensureDomRoot() });
    }
    if (layout === undefined) {
      this.bodyScroll = undefined;
      this.addChild(head);
      this.addChild(body);
      this.addChild(foot);
      return;
    }
    this.bodyScroll = new OverflowScrollView(padded(body), {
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
    setLegacyUserSelect(this.bodyScroll, 'contain');
    this.addChild(padded(head), { shrink: 0 });
    this.addChild(this.bodyScroll, { shrink: 1, minSize: 0, maxSize: layout.maxBodyRows });
    this.addChild(padded(foot), { shrink: 0 });
  }

  private ensureDomRoot(): Box {
    if (this.domRoot !== undefined) return this.domRoot;
    Object.assign(this, {
      handleMouse: (event: TuiMouseEvent) => this.handleDomHostMouse(event),
    });
    const partNode = (part: DockPart): Element => {
      const create = this.partElement(part);
      if (create !== undefined) return create();
      return new AnsiComponentElement(this.partViews[part]!);
    };
    const layout = this.currentLayout;
    if (layout === undefined) {
      const root = new Box();
      this.domRoot = root;
      root.append(partNode('head'), partNode('body'), partNode('foot'));
      return root;
    }
    const root = new DockPanelView({ maxBodyRows: layout.maxBodyRows });
    const scroll = root.bodyScroll;
    this.domScroll = scroll;
    this.domRoot = root;
    root.body.append(partNode('body'));
    if (layout.follow === 'end') {
      this.domFollowingEnd = true;
      scroll.scrollTop = Number.MAX_SAFE_INTEGER;
    }
    root.head.append(partNode('head'));
    root.foot.append(partNode('foot'));
    root.addEventListener('wheel', (event) => {
      if (event.defaultPrevented || event.deltaY === 0) return;
      const panelScrolls = root.scrollHeight > root.clientHeight;
      const forBody = !panelScrolls || scroll.contains(event.target);
      const moved = forBody && this.scrollBody(event.deltaY);
      if (moved || !panelScrolls) event.preventDefault();
    });
    return root;
  }

  private handleDomHostMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    const result = this.handleDomFocusMouse(event);
    if (result === undefined || (!result.handled && !result.capture && !result.focus)) {
      return undefined;
    }
    return {
      ...result,
      handled: true,
      focusTarget: result.focus === true ? this : undefined,
      target: mouseTarget(this, event),
    };
  }

  protected handleDomFocusMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!isFocusable(this) || this.focused) return undefined;
    return focusOnUnfocusedMouse(event);
  }

  scrollBody(lines: number): boolean {
    const dom = this.domScroll;
    if (dom?.isConnected === true) {
      const delta = Number.isFinite(lines) ? Math.trunc(lines) : 0;
      if (delta === 0) return false;
      this.pendingEnsureRange = undefined;
      const max = Math.max(0, dom.scrollHeight - dom.clientHeight);
      const start = this.domFollowingEnd ? max : dom.scrollTop;
      const next = Math.max(0, Math.min(max, start + delta));
      const moved = next !== dom.scrollTop;
      this.domFollowingEnd = this.currentLayout?.follow === 'end' && next === max;
      if (!moved) return false;
      dom.scrollTop = next;
      this.lastDomScrollTop = next;
      this.onBodyScrolled();
      return true;
    }
    if (this.bodyScroll === undefined) return false;
    this.pendingEnsureRange = undefined;
    return this.bodyScroll.scrollBy(lines) !== lines;
  }

  protected scrollByKey(lines: number): void {
    const root = this.domRoot;
    if (this.isBodyCut(lines < 0 ? 'above' : 'below')) this.pendingEnsureRange = undefined;
    else if (this.scrollBody(lines)) return;
    if (!(root instanceof DomScrollView) || !root.isConnected) return;
    const max = Math.max(0, root.scrollHeight - root.clientHeight);
    root.scrollTop = Math.max(0, Math.min(max, root.scrollTop + lines));
  }

  private isBodyCut(side: 'above' | 'below'): boolean {
    const { domRoot: root, domScroll: body } = this;
    if (root?.isConnected !== true || body?.isConnected !== true) return false;
    const shown = root.getBoundingClientRect();
    const { y, height } = body.getBoundingClientRect();
    return side === 'above' ? y < shown.y : y + height > shown.y + shown.height;
  }

  protected ensureBodyVisible(startRow: number, endRow: number): void {
    const dom = this.domScroll;
    if (dom?.isConnected === true) {
      this.pendingEnsureRange = { start: startRow, end: endRow };
      this.scrollDomRangeIntoView(dom, startRow, endRow);
      return;
    }
    if (this.bodyScroll === undefined) return;
    this.pendingEnsureRange = { start: startRow, end: endRow };
    this.scrollRangeIntoView(startRow, endRow);
  }

  protected ensureBodyElementVisible(element: Element): void {
    this.pendingEnsureRange = undefined;
    this.domFollowingEnd = false;
    element.scrollIntoView({ block: 'nearest' });
  }

  private scrollDomRangeIntoView(scroll: DomScrollView, startRow: number, endRow: number): void {
    const viewport = scroll.clientHeight;
    if (viewport <= 0) return;
    this.pendingEnsureRange = undefined;
    this.domFollowingEnd = false;
    if (startRow < scroll.scrollTop) {
      scroll.scrollTop = Math.max(0, startRow);
    } else if (endRow > scroll.scrollTop + viewport) {
      scroll.scrollTop = Math.max(0, endRow - viewport);
    }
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
    const dom = this.domScroll;
    if (dom?.isConnected === true) {
      return (
        dom.scrollHeight > dom.clientHeight &&
        dom.scrollTop + dom.clientHeight + thresholdRows >= dom.scrollHeight
      );
    }
    const scroll = this.bodyScroll;
    if (scroll === undefined || !scroll.canScroll) return false;
    return scroll.scrollTop + scroll.viewportHeight + thresholdRows >= scroll.measuredContentHeight;
  }

  protected bodyOverflows(partWidth: number): boolean {
    const dom = this.domScroll;
    if (dom?.isConnected === true) {
      return dom.scrollHeight > dom.clientHeight;
    }
    if (this.layout === undefined || this.bodyScroll === undefined) return false;
    return (
      this.bodyScroll.canScroll ||
      this.renderPart('body', Math.max(1, partWidth - 1)).length > this.layout.maxBodyRows
    );
  }

  scrollBodyToTop(): void {
    this.pendingEnsureRange = undefined;
    const dom = this.domScroll;
    if (dom !== undefined) {
      const moved = dom.scrollTop !== 0;
      dom.scrollTop = 0;
      this.lastDomScrollTop = 0;
      this.domFollowingEnd =
        this.currentLayout?.follow === 'end' && dom.scrollHeight <= dom.clientHeight;
      if (moved && dom.isConnected) this.onBodyScrolled();
    }
    this.bodyScroll?.scrollToStart();
  }

  consumeOverflowChange(): boolean {
    const dom = this.domScroll;
    if (dom?.isConnected === true) {
      let changed = this.syncDomMinHeight(dom);
      if (this.syncDomScrollbarColumn(dom)) changed = true;
      if (!changed) this.consumeDomResize();
      const maxScroll = Math.max(0, dom.scrollHeight - dom.clientHeight);
      const maxChanged = maxScroll !== this.lastDomMaxScroll;
      this.lastDomMaxScroll = maxScroll;
      const range = this.pendingEnsureRange;
      if (range !== undefined && dom.clientHeight > 0) {
        const before = dom.scrollTop;
        this.scrollDomRangeIntoView(dom, range.start, range.end);
        if (dom.scrollTop !== before) changed = true;
      } else if (maxChanged && this.domFollowingEnd && dom.scrollTop !== maxScroll) {
        dom.scrollTop = maxScroll;
        this.lastDomScrollTop = maxScroll;
        changed = true;
      }
      if (dom.scrollTop !== this.lastDomScrollTop) {
        this.lastDomScrollTop = dom.scrollTop;
        this.domFollowingEnd =
          this.currentLayout?.follow === 'end' && dom.scrollTop >= maxScroll;
        this.onBodyScrolled();
      }
      const canScroll = dom.scrollHeight > dom.clientHeight;
      if (canScroll !== this.lastDomCanScroll) {
        this.lastDomCanScroll = canScroll;
        changed = true;
      }
      return changed;
    }
    return this.bodyScroll?.consumeOverflowChange() ?? false;
  }

  private syncDomMinHeight(scroll: DomScrollView): boolean {
    const contentRows = scroll.children[0]?.getBoundingClientRect().height ?? 0;
    const maxRows = this.currentLayout?.maxBodyRows ?? MIN_BODY_ROWS;
    const minHeight = Math.min(MIN_BODY_ROWS, contentRows, maxRows);
    if (scroll.style.minHeight === minHeight) return false;
    scroll.style.minHeight = minHeight;
    return true;
  }

  private syncDomScrollbarColumn(scroll: DomScrollView): boolean {
    const root = this.domRoot;
    const [body] = scroll.children;
    if (!(root instanceof DomScrollView) || !(body instanceof Box)) return false;
    const nextPadding = root.scrollHeight > root.clientHeight ? 0 : CHROME_GUTTER;
    if (body.style.paddingRight === nextPadding) return false;
    body.style.paddingRight = nextPadding;
    return true;
  }

  private consumeDomResize(): void {
    const root = this.domRoot;
    if (!(root instanceof DomScrollView)) return;
    const size = `${String(root.clientWidth)}x${String(root.clientHeight)}`;
    if (size === this.lastDomSize) return;
    this.lastDomSize = size;
    if (root.scrollHeight > root.clientHeight) this.onPanelCut();
  }

  protected onPanelCut(): void {}

  protected onBodyScrolled(): void {}

  protected abstract renderPart(part: DockPart, width: number): string[];

  protected partElement(_part: DockPart): (() => Box) | undefined {
    return undefined;
  }

  protected handlePartMouse(_part: DockPart, _event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return undefined;
  }
}

function isFocusable(value: unknown): value is Focusable {
  return typeof value === 'object' && value !== null && 'focused' in value;
}

function padded(component: Component): GutterContainer {
  const gutter =
    DOM_ELEMENT in component
      ? new ElementGutter(CHROME_GUTTER, CHROME_GUTTER)
      : new GutterContainer(CHROME_GUTTER, CHROME_GUTTER);
  gutter.addChild(component);
  return gutter;
}

export function finishDialogLines(
  lines: readonly string[],
  width: number,
  focused: boolean,
): string[] {
  const rendered = lines.map((line) => truncateToWidth(line, width));
  return focused ? rendered : rendered.map((line) => currentTheme.fade(line));
}

export function warningLines(warning: string | undefined, width: number): string[] {
  if (warning === undefined) return [];
  return wrapTextWithAnsi(warning, Math.max(1, width - 1)).map((line) =>
    currentTheme.fg('warning', ` ${line}`),
  );
}
