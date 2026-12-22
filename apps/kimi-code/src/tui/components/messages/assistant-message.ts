import { Container, visibleWidth, type TuiMouseDispatchResult, type TuiMouseEvent } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, spansFromAnsi, TextBlock } from '@moonshot-ai/pi-tui/dom';

import { Markdown } from '#/tui/components/markdown/markdown';
import { estimateTextRows } from '#/tui/components/messages/user-message';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { renderMessageLines } from '#/tui/utils/message-lines';
import { markOsc133Zone } from '#/tui/utils/osc133';
import { WidthRenderCache } from '#/tui/utils/render-cache';

type AssistantMarkdownOptions = {
  transient?: boolean;
};

export class AssistantMessageComponent implements DomComponent {
  private contentContainer: Container;
  private markdown: Markdown | undefined;
  private markdownTransient = false;
  private lastText = '';
  private lastTransient = false;
  private showBullet: boolean;
  private projectionVersion = 0;
  private readonly element = new Box();
  private readonly marker = new TextBlock();
  private readonly content = new Box();

  private readonly renderCache = new WidthRenderCache();

  constructor(showBullet: boolean = true) {
    this.showBullet = showBullet;
    this.contentContainer = new Container();
    Object.assign(this.marker.style, { flexShrink: 0, userSelect: 'none' });
    Object.assign(this.content.style, { flexGrow: 1, flexBasis: 0 });
    Object.assign(this.element.style, { flexDirection: 'row', paddingTop: 1 });
    this.element.append(this.marker, this.content);
    this.element.hidden = true;
    this.styleMarker();
  }

  private markRenderDirty(): void {
    this.renderCache.clear();
  }

  private prefix(): string {
    return this.showBullet ? STATUS_BULLET : MESSAGE_INDENT;
  }

  private styleMarker(): void {
    this.marker.style.width = visibleWidth(this.prefix());
    this.marker.replaceChildren(
      ...(this.showBullet ? spansFromAnsi(currentTheme.fg('text', STATUS_BULLET)) : []),
    );
  }

  setShowBullet(show: boolean): void {
    if (this.showBullet === show) return;
    this.showBullet = show;
    this.markRenderDirty();
    this.styleMarker();
  }

  updateContent(text: string, opts?: AssistantMarkdownOptions): void {
    const displayText = text.trim();
    const transient = opts?.transient === true;

    if (displayText === this.lastText && transient === this.lastTransient) return;

    if ((this.lastText.length === 0) !== (displayText.length === 0)) {
      this.projectionVersion += 1;
    }
    this.lastText = displayText;
    this.lastTransient = transient;
    this.markRenderDirty();

    if (displayText.length === 0) {
      this.setMarkdown(undefined, false);
      return;
    }

    if (this.markdown === undefined) {
      this.setMarkdown(this.createMarkdown(displayText, transient), transient);
      return;
    }

    if (this.markdownTransient !== transient) {
      this.markdownTransient = transient;
      this.markdown.setTheme(createMarkdownTheme({ transient }));
    }
    this.markdown.setText(displayText);
  }

  private createMarkdown(text: string, transient: boolean): Markdown {
    return new Markdown(text, 0, 0, createMarkdownTheme({ transient }), undefined, {
      ...createMarkdownOptions(),
      copySource: true,
      onVisualStateChange: () => this.markRenderDirty(),
    });
  }

  private setMarkdown(markdown: Markdown | undefined, transient: boolean): void {
    this.markdown = markdown;
    this.markdownTransient = transient;
    this.contentContainer.clear();
    if (markdown !== undefined) this.contentContainer.addChild(markdown);
    this.content.replaceChildren(...(markdown === undefined ? [] : [markdown[DOM_ELEMENT]()]));
    this.element.hidden = markdown === undefined;
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  get hasVisibleContent(): boolean {
    return this.lastText.length > 0;
  }

  estimateRows(width: number): number {
    if (!this.hasVisibleContent) return 0;
    const contentWidth = Math.max(1, width - visibleWidth(this.prefix()));
    return 1 + estimateTextRows(this.lastText, contentWidth);
  }

  invalidate(): void {
    this.markRenderDirty();
    this.styleMarker();
    this.setMarkdown(
      this.lastText.length > 0 ? this.createMarkdown(this.lastText, this.lastTransient) : undefined,
      this.lastTransient,
    );
  }

  handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if (this.element.isConnected || this.lastText.trim().length === 0) return undefined;

    const prefixWidth = visibleWidth(this.prefix());
    const contentWidth = Math.max(1, Math.max(0, event.width) - prefixWidth);
    const y = event.y - 1;
    if (y < 0) return undefined;

    const contentHeight = this.contentContainer.render(contentWidth).length;
    if (y >= contentHeight) return undefined;

    return this.contentContainer.handleMouse({
      ...event,
      x: event.x - prefixWidth,
      y,
      width: contentWidth,
      height: contentHeight,
    });
  }

  [DOM_ELEMENT](): Box {
    return this.element;
  }

  render(width: number): string[] {
    if (this.lastText.trim().length === 0) return [];
    return this.renderCache.render(width, (safeWidth) =>
      markOsc133Zone(renderMessageLines(this.element, safeWidth, visibleWidth(this.prefix()))),
    );
  }
}
