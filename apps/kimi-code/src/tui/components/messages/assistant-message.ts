import { Container, visibleWidth, type TuiMouseDispatchResult, type TuiMouseEvent } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, spansFromAnsi, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { Markdown } from '#/tui/components/markdown/markdown';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { createMarkdownTheme, type KimiMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';
import { renderMessageLines, setBoxChildren } from '#/tui/utils/message-lines';
import { markOsc133Zone } from '#/tui/utils/osc133';
import { WidthRenderCache } from '#/tui/utils/render-cache';

type AssistantMarkdownOptions = {
  transient?: boolean;
};

interface MessageElements {
  readonly marker: TextBlock;
  readonly content: Box;
  markdown: Markdown | undefined;
}

const MARKDOWN_THEMES = { settled: createMarkdownTheme(), transient: createMarkdownTheme({ transient: true }) };

function markdownTheme(transient: boolean): KimiMarkdownTheme {
  return transient ? MARKDOWN_THEMES.transient : MARKDOWN_THEMES.settled;
}

export class AssistantMessageComponent extends Box implements DomComponent {
  private contentContainer: Container;
  private markdown: Markdown | undefined;
  private markdownTransient = false;
  private lastText = '';
  private lastTransient = false;
  private showBullet: boolean;
  private projectionVersion = 0;
  private readonly lineView = new Box();
  private readonly lineMarker = new TextBlock();
  private readonly lineContent = new Box();
  private dom: MessageElements | undefined;

  private readonly renderCache = new WidthRenderCache();
  private readonly elementLines = new WidthRenderCache();

  constructor(showBullet: boolean = true) {
    super();
    this.showBullet = showBullet;
    this.contentContainer = new Container();
    this.lineMarker.style.flexShrink = 0;
    this.lineMarker.style.userSelect = 'none';
    this.lineMarker.style.pointerEvents = 'none';
    Object.assign(this.lineContent.style, { flexGrow: 1, flexBasis: 0 });
    Object.assign(this.lineView.style, { flexDirection: 'row', paddingTop: 1 });
    this.lineView.append(this.lineMarker, this.lineContent);
    this.hidden = true;
    this.styleMarker();
  }

  private markRenderDirty(): void {
    this.renderCache.clear();
    this.elementLines.clear();
  }

  private prefix(): string {
    return this.showBullet ? STATUS_BULLET : MESSAGE_INDENT;
  }

  private styleMarker(): void {
    this.lineMarker.style.width = visibleWidth(this.prefix());
    this.lineMarker.replaceChildren(
      ...(this.showBullet ? spansFromAnsi(currentTheme.fg('text', STATUS_BULLET)) : []),
    );
  }

  setShowBullet(show: boolean): void {
    if (this.showBullet === show) return;
    this.showBullet = show;
    this.markRenderDirty();
    this.styleMarker();
    if (this.dom !== undefined) this.syncMarker(this.dom.marker);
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
    this.hidden = displayText.length === 0;

    if (displayText.length === 0) {
      this.setMarkdown(undefined, false);
      if (this.dom !== undefined) this.setDomMarkdown(this.dom, undefined);
      return;
    }

    const restyle = this.markdownTransient !== transient;
    for (const markdown of [this.markdown, this.dom?.markdown]) {
      if (markdown === undefined) continue;
      if (restyle) markdown.setTheme(markdownTheme(transient));
      markdown.setText(displayText);
    }
    this.markdownTransient = transient;
    if (this.markdown === undefined) this.setMarkdown(this.createMarkdown(displayText, transient), transient);
    if (this.dom !== undefined && this.dom.markdown === undefined) {
      this.setDomMarkdown(this.dom, this.createMarkdown(displayText, transient));
    }
  }

  private createMarkdown(text: string, transient: boolean): Markdown {
    return new Markdown(text, 0, 0, markdownTheme(transient), undefined, {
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
    if (this.dom === undefined) this.syncLineView();
  }

  private setDomMarkdown(dom: MessageElements, markdown: Markdown | undefined): void {
    dom.markdown = markdown;
    dom.content.replaceChildren(...(markdown === undefined ? [] : [markdown[DOM_ELEMENT]()]));
  }

  get transcriptProjectionVersion(): number {
    return this.projectionVersion;
  }

  get hasVisibleContent(): boolean {
    return this.lastText.length > 0;
  }

  invalidate(): void {
    this.markRenderDirty();
    this.styleMarker();
    this.setMarkdown(this.freshMarkdown(), this.lastTransient);
    if (this.dom !== undefined) this.setDomMarkdown(this.dom, this.freshMarkdown());
  }

  private freshMarkdown(): Markdown | undefined {
    return this.lastText.length > 0 ? this.createMarkdown(this.lastText, this.lastTransient) : undefined;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    if ((this.dom !== undefined && this.isConnected) || this.lastText.trim().length === 0) return undefined;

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
    if (this.dom === undefined) {
      this.dom = this.buildElement();
      this.setDomMarkdown(this.dom, this.markdown);
      this.setMarkdown(this.freshMarkdown(), this.lastTransient);
    }
    return this;
  }

  private buildElement(): MessageElements {
    const dom: MessageElements = { marker: new TextBlock(), content: new Box(), markdown: undefined };
    dom.marker.style.flexShrink = 0;
    dom.marker.style.userSelect = 'none';
    dom.marker.style.pointerEvents = 'none';
    dom.marker.style.color = themeColor('text');
    this.syncMarker(dom.marker);
    Object.assign(dom.content.style, { flexGrow: 1, flexBasis: 0 });
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(dom.marker, dom.content);
    return dom;
  }

  private syncMarker(marker: TextBlock): void {
    marker.style.width = visibleWidth(this.prefix());
    marker.textContent = this.showBullet ? STATUS_BULLET : '';
  }

  render(width: number): string[] {
    if (this.lastText.trim().length === 0) return [];
    if (this.dom !== undefined && this.isConnected) {
      return this.elementLines.render(width, (safeWidth) =>
        markOsc133Zone(renderMessageLines(this, safeWidth, visibleWidth(this.prefix()))),
      );
    }
    return this.renderCache.render(width, (safeWidth) => {
      this.syncLineView();
      return markOsc133Zone(renderMessageLines(this.lineView, safeWidth, visibleWidth(this.prefix())));
    });
  }

  private syncLineView(): void {
    setBoxChildren(this.lineContent, this.markdown === undefined ? [] : [this.markdown.lineElement()]);
  }
}
