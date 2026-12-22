import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import type { Element } from '@moonshot-ai/pi-tui/dom';

import { blankRow } from '#/tui/components/dialogs/dialog-elements';
import {
  framedBox,
  truncatedLine,
  WidthAwareMessageComponent,
} from '#/tui/components/messages/message-elements';
import { currentTheme } from '#/tui/theme';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

export interface DeviceCodeBoxParams {
  readonly title: string;
  readonly url: string;
  readonly code: string;
  readonly hint?: string;
}

export class DeviceCodeBoxComponent extends WidthAwareMessageComponent {
  constructor(private readonly params: DeviceCodeBoxParams) {
    super({ paddingTop: 1 });
  }

  protected buildElements(width: number): Element[] {
    const innerWidth = width - 4;
    const boxed = innerWidth > 0;
    const { url } = this.params;
    const content = this.contentLines(toTerminalHyperlink(url, url)).map((line) =>
      line === '' ? blankRow() : truncatedLine(line, boxed ? innerWidth : width),
    );
    if (!boxed) return content;
    return [framedBox({ paddingTop: 1, paddingBottom: 1, paddingLeft: 2 }, ...content), blankRow()];
  }

  private contentLines(url: string): string[] {
    const { title, code, hint } = this.params;
    const lines = [
      currentTheme.boldFg('textStrong', title),
      '',
      currentTheme.fg('textDim', 'Visit the URL below in your browser to authorize:'),
      currentTheme.fg('primary', url),
      '',
      currentTheme.boldFg('textDim', 'Verification code:  ') + currentTheme.boldFg('accent', code),
    ];
    if (hint !== undefined && hint.length > 0) lines.push('', currentTheme.fg('textDim', hint));
    return lines;
  }

  render(width: number): string[] {
    const border = (s: string): string => currentTheme.fg('primary', s);
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';
    const contentLines = this.contentLines(this.params.url).map((line) =>
      truncateToWidth(line, innerWidth, '…'),
    );

    if (safeWidth < 4) {
      return ['', ...contentLines.map((line) => truncateToWidth(line, safeWidth, '…'))];
    }

    const lines: string[] = [
      '',
      border('╭' + '─'.repeat(safeWidth - 2) + '╮'),
      border('│') + ' '.repeat(safeWidth - 2) + border('│'),
    ];

    for (const content of contentLines) {
      const truncated = content;
      const vis = visibleWidth(truncated);
      const rightPad = Math.max(0, innerWidth - vis);
      lines.push(border('│') + pad + truncated + ' '.repeat(rightPad) + border('│'));
    }

    lines.push(border('│') + ' '.repeat(safeWidth - 2) + border('│'));
    lines.push(border('╰' + '─'.repeat(safeWidth - 2) + '╯'));
    lines.push('');

    return lines.map((line) => truncateToWidth(line, safeWidth, '…'));
  }
}
