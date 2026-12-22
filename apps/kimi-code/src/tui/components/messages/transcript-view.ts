import {
  getKeybindings,
  isKeyRelease,
  ScrollView,
  VStack,
  type Component,
  type TuiDomScreen,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Dialog,
  DOM_ELEMENT,
  Popover,
  setLegacyUserSelect,
  type DomComponent,
  type Element,
  type TuiKeyboardEvent,
} from '@moonshot-ai/pi-tui/dom';

import { UserSelectGutter } from '#/tui/components/chrome/gutter-container';
import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import {
  StickyUserMessageIndex,
  type StickyUserMessageJudgment,
} from '#/tui/utils/sticky-user-message';

const noopRender = (): void => {};

export class TranscriptView extends VStack implements DomComponent {
  private readonly scrollView: ScrollView;
  private readonly pill: StickyUserMessageComponent;
  private readonly messages = new StickyUserMessageIndex();
  private paddingTop: 0 | 1 = 1;
  private stableViewportRows = 0;
  private currentJudgment: StickyUserMessageJudgment | null = null;
  private domRoot: Box | undefined;
  private boundScreen: TuiDomScreen | undefined;
  private boundDocumentRoot: Box | undefined;
  private disposeInputListener: (() => void) | undefined;

  private readonly onDocumentKeydown = (event: TuiKeyboardEvent): void => {
    if (event.defaultPrevented) return;
    if (this.tryHandlePromptJumpKey(event.sequence)) {
      event.preventDefault();
    }
  };

  constructor(private readonly transcript: TranscriptContainer) {
    super();
    let cachedBody: string[] | undefined;
    let paddedBody: string[] | undefined;
    const content = {
      children: [transcript],
      render: (width: number) => {
        const lines = transcript.render(width);
        if (cachedBody !== lines) {
          cachedBody = lines;
          paddedBody = undefined;
        }
        if (this.paddingTop === 0) return lines;
        return (paddedBody ??= ['', ...lines]);
      },
      invalidate: () => {
        transcript.invalidate();
      },
      handleMouse: (event: TuiMouseEvent) => {
        if (event.y < this.paddingTop) return undefined;
        return transcript.handleMouse({
          ...event,
          y: event.y - this.paddingTop,
          height: event.height - this.paddingTop,
        });
      },
    } satisfies Component & { children: Component[] };
    this.scrollView = new ScrollView(content, {
      follow: 'end',
      primary: true,
      overscroll: 'chain',
      scrollbar: 'auto',
    });
    setLegacyUserSelect(this.scrollView, 'contain');
    this.pill = new StickyUserMessageComponent((y) => {
      this.scrollToStickyTarget(y);
    });
    const pillContainer = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'contain');
    pillContainer.addChild(this.pill);
    this.addChild(pillContainer, { shrink: 0, minSize: 0 });
    this.addChild(this.scrollView, { basis: 0, grow: 1, shrink: 1, minSize: 0 });
  }

  get viewportRows(): number {
    const virtualList = this.transcript.activeVirtualList;
    if (virtualList !== undefined && virtualList.isConnected) {
      return this.stableViewportRows || virtualList.clientHeight;
    }
    return this.stableViewportRows || this.scrollView.viewportHeight;
  }

  dispose(): void {
    this.unbindDomListeners();
    this.transcript.clearScrollbarTimer();
  }

  [DOM_ELEMENT](): Box {
    const virtualList = this.transcript[DOM_ELEMENT]();
    let root = this.domRoot;
    if (root === undefined) {
      root = new Box();
      Object.assign(root.style, {
        flexDirection: 'column',
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minHeight: 0,
      });
      const pillWrap = new Box();
      Object.assign(pillWrap.style, {
        paddingLeft: CHROME_GUTTER,
        paddingRight: CHROME_GUTTER,
        flexShrink: 0,
        userSelect: 'contain',
      });
      pillWrap.append(this.pill[DOM_ELEMENT]());
      root.append(pillWrap, virtualList);
      this.domRoot = root;
    } else if (virtualList.parent !== root) {
      root.append(virtualList);
    }
    this.transcript.setTopPadding(this.paddingTop);
    this.bindDomScreen(virtualList);
    return root;
  }

  withAnchoredScroll(toggle: () => void): void {
    const virtualList = this.transcript.activeVirtualList;
    if (virtualList !== undefined && virtualList.isConnected) {
      toggle();
      return;
    }
    if (this.scrollView.isFollowingEnd) {
      toggle();
      return;
    }
    const scrollTop = this.scrollView.scrollTop;
    toggle();
    this.scrollView.scrollTo(scrollTop, { disableFollow: true });
  }

  withBottomAnchor(toggle: () => void, removedLines: number): void {
    const virtualList = this.transcript.activeVirtualList;
    if (virtualList !== undefined && virtualList.isConnected) {
      const screen = this.transcript.domScreen;
      const following = screen !== undefined ? screen.isFollowingOutput : virtualList.isAtBottom;
      if (following) {
        toggle();
        return;
      }
      const targetTop = Math.max(0, virtualList.scrollTop - removedLines);
      toggle();
      virtualList.scrollTop = targetTop;
      return;
    }
    if (this.scrollView.isFollowingEnd) {
      toggle();
      return;
    }
    const scrollTop = this.scrollView.scrollTop;
    toggle();
    this.scrollView.scrollTo(scrollTop - removedLines, { disableFollow: true });
  }

  updateStickyMessage(): boolean {
    const virtualList = this.transcript.activeVirtualList;
    if (virtualList !== undefined && virtualList.isConnected) {
      this.bindDomScreen(virtualList);
      const rows = this.transcript.getElementLayout();
      if (!rows) return false;
      const rawHeight = virtualList.clientHeight;
      const currentTop = virtualList.scrollTop;
      const screen = this.transcript.domScreen;
      const following = screen !== undefined ? screen.isFollowingOutput : virtualList.isAtBottom;
      this.mirrorLegacyScrollView(virtualList.scrollHeight, rawHeight, currentTop, following);
      const height = rawHeight === 0 ? 0 : rawHeight + (this.paddingTop === 0 ? 1 : 0);
      this.stableViewportRows = height;
      const judgment =
        height < 2
          ? null
          : this.messages.getJudgment(rows, currentTop, following);
      this.currentJudgment = judgment;
      const nextPaddingTop: 0 | 1 = judgment === null ? 1 : 0;
      const paddingChanged = nextPaddingTop !== this.paddingTop;
      if (paddingChanged) {
        this.paddingTop = nextPaddingTop;
        this.transcript.setTopPadding(nextPaddingTop);
        if (!following) {
          virtualList.scrollTop = currentTop;
        }
      }
      const pillChanged = this.pill.setJudgment(judgment);
      return pillChanged || paddingChanged;
    }

    const layout = this.transcript.getRenderedLayout();
    if (!layout) return false;
    const rawHeight = this.scrollView.viewportHeight;
    const height = rawHeight === 0 ? 0 : rawHeight + (this.paddingTop === 0 ? 1 : 0);
    this.stableViewportRows = height;
    const judgment =
      height < 2
        ? null
        : this.messages.getJudgment(
            layout,
            this.scrollView.scrollTop,
            this.scrollView.isFollowingEnd,
          );
    this.currentJudgment = judgment;
    this.paddingTop = judgment === null ? 1 : 0;
    return this.pill.setJudgment(judgment);
  }

  private scrollToStickyTarget(y: number): void {
    const virtualList = this.transcript.activeVirtualList;
    if (virtualList === undefined || !virtualList.isConnected) {
      this.scrollView.scrollTo(y);
      return;
    }
    const judgment = this.currentJudgment;
    const rows = this.transcript.getElementLayout();
    if (judgment !== null && rows !== undefined) {
      const projIdx = rows.children.indexOf(judgment.component);
      if (projIdx >= 0) {
        const inItemOffset = Math.max(0, y - rows.rowsOf(projIdx).top - 1);
        this.paddingTop = 1;
        this.transcript.setTopPadding(1);
        this.currentJudgment = null;
        this.pill.setJudgment(null);
        virtualList.scrollToIndex(projIdx + 1, { block: 'start', offset: inItemOffset });
        this.transcript.domScreen?.requestRender();
        return;
      }
    }
    virtualList.scrollTop = y;
    this.transcript.domScreen?.requestRender();
  }

  private mirrorLegacyScrollView(
    contentHeight: number,
    viewportHeight: number,
    scrollTop: number,
    following: boolean,
  ): void {
    this.scrollView.setScrollbar('hidden');
    this.scrollView.updateLayout(contentHeight, viewportHeight, noopRender);
    if (following) {
      this.scrollView.scrollToEnd();
    } else {
      this.scrollView.scrollTo(scrollTop, { disableFollow: true });
    }
    this.scrollView.setScrollbar('auto');
  }

  private bindDomScreen(virtualList: NonNullable<TranscriptContainer['activeVirtualList']>): void {
    const screen = this.transcript.domScreen;
    if (screen === undefined) return;
    screen.document.theme ??= documentTheme(currentTheme.palette);
    if (screen.document.scrollingElement !== virtualList) {
      screen.document.scrollingElement = virtualList;
    }
    const docRoot = screen.document.root;
    if (this.boundScreen === screen && this.boundDocumentRoot === docRoot) return;
    this.unbindDomListeners();
    this.boundScreen = screen;
    this.boundDocumentRoot = docRoot;
    docRoot.addEventListener('keydown', this.onDocumentKeydown);
    this.disposeInputListener = screen.addInputListener((data) => {
      if (screen.document.activeElement !== null) return undefined;
      if (this.tryHandlePromptJumpKey(data)) {
        screen.requestRender();
        return { consume: true };
      }
      return undefined;
    });
  }

  private unbindDomListeners(): void {
    if (this.boundDocumentRoot !== undefined) {
      this.boundDocumentRoot.removeEventListener('keydown', this.onDocumentKeydown);
      this.boundDocumentRoot = undefined;
    }
    this.disposeInputListener?.();
    this.disposeInputListener = undefined;
    this.boundScreen = undefined;
  }

  private tryHandlePromptJumpKey(raw: string): boolean {
    const virtualList = this.transcript.activeVirtualList;
    const screen = this.transcript.domScreen;
    if (virtualList === undefined || !virtualList.isConnected || screen === undefined) {
      return false;
    }
    if (shouldDeferPromptJump(screen)) return false;
    if (virtualList.scrollHeight <= virtualList.clientHeight) return false;
    const keyData = normalizeCapsLockedCtrl(raw);
    const keybindings = getKeybindings();
    if (keybindings.matches(keyData, 'tui.altScreen.previousPrompt')) {
      if (!isKeyRelease(keyData)) {
        this.transcript.jumpToPrompt(-1);
      }
      return true;
    }
    if (keybindings.matches(keyData, 'tui.altScreen.nextPrompt')) {
      if (!isKeyRelease(keyData)) {
        this.transcript.jumpToPrompt(1);
      }
      return true;
    }
    return false;
  }
}

function shouldDeferPromptJump(screen: TuiDomScreen): boolean {
  if (hasOpenModalDialog(screen.document.root)) return true;
  const focused = screen.getFocusedComponent();
  if (focused?.capturesViewportInput === true) return true;
  const active = screen.document.activeElement;
  if (active === null) {
    return screen.hasOverlay() && focused !== null && screen.elementOf(focused) === undefined;
  }
  for (let current: Element | null = active; current !== null; current = current.parent) {
    if (current instanceof Dialog || current instanceof Popover) return true;
  }
  return false;
}

function hasOpenModalDialog(root: Element): boolean {
  for (const child of root.children) {
    if (child instanceof Dialog && child.open) return true;
    if (hasOpenModalDialog(child)) return true;
  }
  return false;
}
