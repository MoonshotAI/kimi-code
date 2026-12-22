import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import {
  type Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  spansFromAnsi,
} from '@moonshot-ai/pi-tui/dom';

import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';

import { indentedText, MessageElement, textBlock } from './message-elements';
import { unselectableAnsiNodes } from './truncated-header-line';

const MARKER = '▶ ';
const ARGS_PREVIEW_MAX = 200;

export class InvocationMessageComponent extends Container implements DomComponent {
  private readonly headText: Text;
  private readonly previewText: Text | undefined;
  private readonly preview: string;
  private readonly element = new MessageElement(() => this.buildElements(), { paddingTop: 1 });

  constructor(
    private readonly action: string,
    private readonly subject: string,
    args: string | undefined,
  ) {
    super();
    const trimmed = args?.trim() ?? '';
    this.preview =
      trimmed.length > ARGS_PREVIEW_MAX ? trimmed.slice(0, ARGS_PREVIEW_MAX) + '…' : trimmed;
    this.addChild(new Spacer(1));
    this.headText = new Text(this.coloredHead(MARKER + this.action), 0, 0);
    this.addChild(this.headText);
    if (this.preview.length > 0) {
      this.previewText = new Text(MESSAGE_INDENT + this.coloredPreview(), 0, 0);
      this.addChild(this.previewText);
    }
  }

  override invalidate(): void {
    this.headText.setText(this.coloredHead(MARKER + this.action));
    this.previewText?.setText(MESSAGE_INDENT + this.coloredPreview());
    super.invalidate();
    this.element.rebuild();
  }

  [DOM_ELEMENT](): Box {
    return this.element.get();
  }

  private buildElements(): Element[] {
    const head = textBlock(
      ...unselectableAnsiNodes(currentTheme.boldFg('primary', MARKER)),
      ...spansFromAnsi(this.coloredHead(this.action)),
    );
    return this.previewText === undefined
      ? [head]
      : [head, textBlock(...indentedText(this.coloredPreview()))];
  }

  private coloredHead(lead: string): string {
    return currentTheme.boldFg('primary', lead) + currentTheme.boldFg('roleUser', this.subject);
  }

  private coloredPreview(): string {
    return currentTheme.fg('textDim', this.preview);
  }
}
