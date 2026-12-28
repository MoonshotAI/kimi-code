import {
  getKeybindings,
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
  type DomComponent,
  type Element,
  Popover,
  ResizeObserver,
  ScrollView as ScrollElement,
  setLegacyUserSelect,
} from '@moonshot-ai/pi-tui/dom';

import { type GutterLayout, type GutterRows, UserSelectGutter } from '#/tui/components/chrome/gutter-container';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { JumpToBottomButton } from '#/tui/components/messages/jump-to-bottom';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { StickyUserMessageIndex } from '#/tui/utils/sticky-user-message';

export class TranscriptView extends VStack {
  private readonly scrollView: ScrollView;
  private readonly pill: StickyUserMessageComponent;
  private readonly jump: JumpToBottomButton;
  private readonly messages = new StickyUserMessageIndex();
  private readonly sizes = new ResizeObserver(() => {
    this.followScroller();
  });
  private paddingTop = 1;
  private stableViewportRows = 0;
  private contentBox: Box | undefined;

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
      [DOM_ELEMENT]: () => this.contentElement(),
    } satisfies DomComponent & { children: Component[] };
    this.scrollView = new ScrollView(content, {
      follow: 'end',
      primary: true,
      overscroll: 'chain',
      scrollbar: 'auto',
    });
    setLegacyUserSelect(this.scrollView, 'contain');
    this.pill = new StickyUserMessageComponent((y) => {
      this.scrollView.scrollTo(y);
    });
    const pillContainer = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'contain');
    pillContainer.addChild(this.pill);
    this.jump = new JumpToBottomButton(() => {
      const scroller = this.scroller();
      if (scroller !== undefined) scroller.scrollTop = scroller.scrollHeight;
    });
    this.addChild(pillContainer, { shrink: 0, minSize: 0 });
    this.addChild(this.scrollView, { basis: 0, grow: 1, shrink: 1, minSize: 0 });
    this.addChild(this.jump, { shrink: 0, minSize: 0 });
  }

  get viewportRows(): number {
    return this.stableViewportRows || this.scrollView.viewportHeight;
  }

  withAnchoredScroll(toggle: () => void): void {
    if (this.scrollView.isFollowingEnd) {
      toggle();
      return;
    }
    const scrollTop = this.scrollView.scrollTop;
    toggle();
    this.scrollView.scrollTo(scrollTop, { disableFollow: true });
  }

  withBottomAnchor(toggle: () => void, removedLines: number): void {
    if (this.scrollView.isFollowingEnd) {
      toggle();
      return;
    }
    const scrollTop = this.scrollView.scrollTop;
    toggle();
    this.scrollView.scrollTo(scrollTop - removedLines, { disableFollow: true });
  }

  updateStickyMessage(): boolean {
    const layout = this.transcript.getRenderedLayout();
    if (!layout) return false;
    return this.judgeStickyMessage(
      layout,
      this.scrollView.viewportHeight,
      this.scrollView.scrollTop,
      this.scrollView.isFollowingEnd,
    );
  }

  syncSteerPending(): void {
    this.pill.syncSteerPending();
  }

  followScroll(ui: TuiDomScreen): () => void {
    const listening = new AbortController();
    ui.document.root.addEventListener(
      'scroll',
      (event) => {
        if (event.target === this.scroller()) this.followScroller();
      },
      { capture: true, signal: listening.signal },
    );
    return () => {
      listening.abort();
    };
  }

  listenForMessageJumps(ui: TuiDomScreen): () => void {
    const listening = new AbortController();
    ui.document.root.addEventListener(
      'keydown',
      (event) => {
        const direction = jumpDirection(event.sequence);
        const scroller = this.scroller();
        const canScroll = scroller !== undefined && scroller.scrollHeight > scroller.clientHeight;
        if (direction === undefined || !canScroll || inDialogOrPopover(event.target)) return;
        if (ui.getFocusedComponent()?.capturesViewportInput === true) return;
        event.preventDefault();
        event.stopPropagation();
        this.scrollToMessage(direction);
      },
      { capture: true, signal: listening.signal },
    );
    return () => {
      listening.abort();
    };
  }

  private scrollToMessage(direction: -1 | 1): void {
    const content = this.contentBox;
    const children = this.transcript.getElementLayout()?.children;
    if (content === undefined || children === undefined) return;
    const viewportTop = content.getBoundingClientRect().y + this.scrollView.scrollTop;
    let above: Element | undefined;
    let below: Element | undefined;
    for (const child of children.toReversed()) {
      if (!isMessage(child)) continue;
      const message = child[DOM_ELEMENT]();
      const { y, height } = message.getBoundingClientRect();
      if (height === 0) continue;
      if (y < viewportTop) {
        above = message;
        break;
      }
      if (y > viewportTop) below = message;
    }
    (direction < 0 ? above : below)?.scrollIntoView({ block: 'start' });
  }

  private contentElement(): Box {
    const transcript = this.transcript[DOM_ELEMENT]();
    let box = this.contentBox;
    if (box === undefined) {
      box = new TranscriptContentBox(
        (connected) => {
          this.sizes.observe(connected);
          const scroller = this.scroller();
          if (scroller !== undefined) this.sizes.observe(scroller);
        },
        () => {
          this.sizes.disconnect();
        },
      );
      box.style.paddingTop = this.paddingTop;
      this.contentBox = box;
    }
    if (transcript.parentElement !== box) box.append(transcript);
    this.scroller();
    return box;
  }

  private scroller(): ScrollElement | undefined {
    const scroller = this.contentBox?.parentElement;
    if (!(scroller instanceof ScrollElement)) return undefined;
    if (scroller.style.scrollbarGutter !== 'stable') {
      scroller.style.scrollbarGutter = 'stable';
    }
    return scroller;
  }

  private followScroller(): void {
    const scroller = this.scroller();
    const layout = this.transcript.getElementLayout();
    if (scroller === undefined || layout === undefined) return;
    this.sizes.observe(scroller);
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight;
    this.jump.place(scroller.getBoundingClientRect().width, !atEnd);
    this.judgeStickyMessage(layout, scroller.clientHeight, scroller.scrollTop, atEnd);
  }

  private judgeStickyMessage(
    layout: GutterLayout | GutterRows,
    rawHeight: number,
    scrollTop: number,
    atEnd: boolean,
  ): boolean {
    const height = rawHeight === 0 ? 0 : rawHeight + (this.paddingTop === 0 ? 1 : 0);
    this.stableViewportRows = height;
    const judgment = height < 2 ? null : this.messages.getJudgment(layout, scrollTop, atEnd);
    this.paddingTop = judgment === null ? 1 : 0;
    if (this.contentBox !== undefined) this.contentBox.style.paddingTop = this.paddingTop;
    return this.pill.setJudgment(judgment);
  }
}

function jumpDirection(sequence: string): -1 | 1 | undefined {
  const keybindings = getKeybindings();
  if (keybindings.matches(sequence, 'tui.altScreen.previousPrompt')) return -1;
  if (keybindings.matches(sequence, 'tui.altScreen.nextPrompt')) return 1;
  return undefined;
}

function isMessage(component: Component): component is UserMessageComponent | AssistantMessageComponent {
  return component instanceof UserMessageComponent || component instanceof AssistantMessageComponent;
}

function inDialogOrPopover(element: Element): boolean {
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    if (node instanceof Dialog || node instanceof Popover) return true;
  }
  return false;
}

class TranscriptContentBox extends Box {
  constructor(
    private readonly onConnect: (box: TranscriptContentBox) => void,
    private readonly onDisconnect: () => void,
  ) {
    super();
  }

  override connectedCallback(): void {
    this.onConnect(this);
  }

  override disconnectedCallback(): void {
    this.onDisconnect();
  }
}
