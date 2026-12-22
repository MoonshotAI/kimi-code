import { ScrollView, VStack, type Component, type TuiMouseEvent } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, setLegacyUserSelect } from '@moonshot-ai/pi-tui/dom';

import { UserSelectGutter } from '#/tui/components/chrome/gutter-container';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { TranscriptContainer } from '#/tui/components/messages/transcript-container';
import { CHROME_GUTTER } from '#/tui/constant/rendering';
import { StickyUserMessageIndex } from '#/tui/utils/sticky-user-message';

export class TranscriptView extends VStack {
  private readonly scrollView: ScrollView;
  private readonly pill: StickyUserMessageComponent;
  private readonly pillContainer = new UserSelectGutter(CHROME_GUTTER, CHROME_GUTTER, 'contain');
  private readonly messages = new StickyUserMessageIndex();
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
    this.pillContainer.addChild(this.pill);
    this.addChild(this.pillContainer, { shrink: 0, minSize: 0 });
    this.addChild(this.scrollView, { basis: 0, grow: 1, shrink: 1, minSize: 0 });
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
    const layout = this.transcript.getElementLayout() ?? this.transcript.getRenderedLayout();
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
    this.paddingTop = judgment === null ? 1 : 0;
    if (this.contentBox !== undefined) this.contentBox.style.paddingTop = this.paddingTop;
    const changed = this.pill.setJudgment(judgment);
    const pillLayout = this.pillContainer.getElementLayout();
    if (pillLayout !== undefined) this.pill.setLayoutWidth(pillLayout.contentWidth);
    this.pill.syncAfterLayout();
    return changed;
  }

  private contentElement(): Box {
    const transcript = this.transcript[DOM_ELEMENT]();
    let box = this.contentBox;
    if (box === undefined) {
      box = new Box();
      box.style.paddingTop = this.paddingTop;
      this.contentBox = box;
    }
    if (transcript.parent !== box) box.append(transcript);
    return box;
  }
}
