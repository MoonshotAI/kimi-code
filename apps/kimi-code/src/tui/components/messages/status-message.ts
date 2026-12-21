import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  spansFromAnsi,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';

function populateColoredBlock(block: TextBlock, rawText: string, token: ColorToken): void {
  const cleaned = rawText.replaceAll('\r', '');
  block.style.color = themeColor(token);
  if (cleaned.includes('\u001B')) {
    block.replaceChildren(...spansFromAnsi(currentTheme.fg(token, cleaned)));
    return;
  }
  block.textContent = cleaned;
}

export class StatusMessageComponent extends Container implements DomComponent {
  private textComponent: Text;
  private content: string;
  private color?: ColorToken;
  private domRoot: Box | undefined;
  private domBlock: TextBlock | undefined;

  constructor(content: string, color?: ColorToken) {
    super();
    this.content = content;
    this.color = color;
    this.textComponent = new Text(this.renderText(), 0, 0);
    this.addChild(this.textComponent);
  }

  updateContent(content: string): void {
    this.content = content;
    this.textComponent.setText(this.renderText());
    this.syncDom();
  }

  override invalidate(): void {
    this.textComponent.setText(this.renderText());
    this.syncDom();
    super.invalidate();
  }

  [DOM_ELEMENT](): Box {
    if (this.domRoot === undefined) {
      const root = new Box();
      Object.assign(root.style, { paddingLeft: 2, minHeight: 1 });
      const block = new TextBlock();
      root.append(block);
      this.domRoot = root;
      this.domBlock = block;
      this.syncDom();
    }
    return this.domRoot;
  }

  private syncDom(): void {
    if (this.domBlock === undefined) return;
    populateColoredBlock(this.domBlock, this.content, this.color ?? 'textDim');
  }

  private renderText(): string {
    const token = this.color ?? 'textDim';
    const colored = currentTheme.fg(token, this.content);
    return colored
      .replaceAll('\r', '')
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
  }
}

export class NoticeMessageComponent extends Container implements DomComponent {
  private titleText: Text;
  private detailText?: Text;
  private title: string;
  private detail?: string;
  private domRoot: Box | undefined;
  private domTitleBlock: TextBlock | undefined;
  private domDetailBlock: TextBlock | undefined;

  constructor(title: string, detail: string | undefined) {
    super();
    this.title = title;
    this.detail = detail;
    this.addChild(new Spacer(1));
    this.titleText = new Text(`  ${currentTheme.fg('textStrong', title)}`, 0, 0);
    this.addChild(this.titleText);
    if (detail !== undefined && detail.length > 0) {
      this.detailText = new Text(this.renderDetail(detail), 0, 0);
      this.addChild(this.detailText);
    }
  }

  override invalidate(): void {
    this.titleText.setText(`  ${currentTheme.fg('textStrong', this.title)}`);
    if (this.detailText !== undefined && this.detail !== undefined) {
      this.detailText.setText(this.renderDetail(this.detail));
    }
    this.syncDom();
    super.invalidate();
  }

  [DOM_ELEMENT](): Box {
    if (this.domRoot === undefined) {
      const root = new Box();
      Object.assign(root.style, { paddingTop: 1, paddingLeft: 2 });
      const titleBlock = new TextBlock();
      root.append(titleBlock);
      this.domTitleBlock = titleBlock;
      if (this.detail !== undefined && this.detail.length > 0) {
        const detailBlock = new TextBlock();
        root.append(detailBlock);
        this.domDetailBlock = detailBlock;
      }
      this.domRoot = root;
      this.syncDom();
    }
    return this.domRoot;
  }

  private syncDom(): void {
    if (this.domTitleBlock !== undefined) {
      populateColoredBlock(this.domTitleBlock, this.title, 'textStrong');
    }
    if (this.domDetailBlock !== undefined && this.detail !== undefined) {
      populateColoredBlock(this.domDetailBlock, this.detail, 'textDim');
    }
  }

  private renderDetail(detail: string): string {
    return currentTheme
      .fg('textDim', detail)
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
  }
}
