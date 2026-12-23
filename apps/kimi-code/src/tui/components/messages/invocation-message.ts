import { Container, Spacer, Text } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, themeColor } from '@moonshot-ai/pi-tui/dom';

import { indented, multiLine, span } from '#/tui/components/dialogs/dialog-elements';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';

const MARKER = '▶ ';
const ARGS_PREVIEW_MAX = 200;

export class InvocationMessageComponent extends Box implements DomComponent {
  private readonly lines = new Container();
  private readonly headLine: Text;
  private readonly previewLine: Text | undefined;
  private readonly action: string;
  private readonly subject: string;
  private readonly preview: string | undefined;

  constructor(action: string, subject: string, args: string | undefined) {
    super();
    this.action = action;
    this.subject = subject;
    this.preview = argsPreview(args);
    this.headLine = new Text(this.renderHead(), 0, 0);
    this.lines.addChild(new Spacer(1));
    this.lines.addChild(this.headLine);
    const head = multiLine('', { bold: true, color: themeColor('primary') });
    head.append(span(MARKER, { userSelect: 'none' }), action, span(subject, { color: themeColor('roleUser') }));
    this.style.paddingTop = 1;
    this.append(head);
    if (this.preview !== undefined) {
      this.previewLine = new Text(renderPreview(this.preview), 0, 0);
      this.lines.addChild(this.previewLine);
      this.append(indented(MESSAGE_INDENT.length, multiLine(this.preview, { color: themeColor('textDim') })));
    }
  }

  invalidate(): void {
    this.headLine.setText(this.renderHead());
    if (this.preview !== undefined) this.previewLine?.setText(renderPreview(this.preview));
    this.lines.invalidate();
  }

  render(width: number): readonly string[] {
    return this.lines.render(width);
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  private renderHead(): string {
    return currentTheme.boldFg('primary', `${MARKER}${this.action}`) + currentTheme.boldFg('roleUser', this.subject);
  }
}

function argsPreview(args: string | undefined): string | undefined {
  const trimmed = args?.trim() ?? '';
  if (trimmed.length === 0) return undefined;
  return trimmed.length > ARGS_PREVIEW_MAX ? trimmed.slice(0, ARGS_PREVIEW_MAX) + '…' : trimmed;
}

function renderPreview(preview: string): string {
  return MESSAGE_INDENT + currentTheme.fg('textDim', preview);
}
