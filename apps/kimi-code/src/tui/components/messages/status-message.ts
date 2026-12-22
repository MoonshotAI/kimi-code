import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import { type Box, DOM_ELEMENT, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';
import type { ColorToken } from '#/tui/theme';

import { indentedLines, indentedText, MessageElement, textBlock } from './message-elements';

export class StatusMessageComponent extends Container implements DomComponent {
  private textComponent: Text;
  private content: string;
  private color?: ColorToken;
  private readonly element = new MessageElement(() => [textBlock(...indentedLines(this.coloredText()))]);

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
    this.element.rebuild();
  }

  override invalidate(): void {
    this.textComponent.setText(this.renderText());
    super.invalidate();
    this.element.rebuild();
  }

  [DOM_ELEMENT](): Box {
    return this.element.get();
  }

  private coloredText(): string {
    const colored =
      this.color === undefined
        ? currentTheme.fg('textDim', this.content)
        : currentTheme.fg(this.color, this.content);
    return colored.replaceAll('\r', '');
  }

  private renderText(): string {
    return indentLines(this.coloredText());
  }
}

export class NoticeMessageComponent extends Container implements DomComponent {
  private titleText: Text;
  private detailText?: Text;
  private title: string;
  private detail?: string;
  private readonly element = new MessageElement(
    () => [
      ...(this.title === '' ? [] : [textBlock(...indentedText(this.coloredTitle()))]),
      ...(this.detailText === undefined ? [] : [textBlock(...indentedLines(this.coloredDetail()))]),
    ],
    { paddingTop: 1 },
  );

  constructor(title: string, detail: string | undefined) {
    super();
    this.title = title;
    this.detail = detail;
    this.addChild(new Spacer(1));
    this.titleText = new Text(`  ${this.coloredTitle()}`, 0, 0);
    this.addChild(this.titleText);
    if (detail !== undefined && detail.length > 0) {
      this.detailText = new Text(indentLines(this.coloredDetail()), 0, 0);
      this.addChild(this.detailText);
    }
  }

  override invalidate(): void {
    this.titleText.setText(`  ${this.coloredTitle()}`);
    this.detailText?.setText(indentLines(this.coloredDetail()));
    super.invalidate();
    this.element.rebuild();
  }

  [DOM_ELEMENT](): Box {
    return this.element.get();
  }

  private coloredTitle(): string {
    return currentTheme.fg('textStrong', this.title);
  }

  private coloredDetail(): string {
    return currentTheme.fg('textDim', this.detail ?? '');
  }
}

function indentLines(text: string): string {
  return text.split('\n').map((line) => `  ${line}`).join('\n');
}
