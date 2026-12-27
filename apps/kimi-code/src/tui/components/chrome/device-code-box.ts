import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, themeColor } from '@moonshot-ai/pi-tui/dom';

import { blankRow, ONE_ROW, singleLine } from '#/tui/components/dialogs/dialog-elements';
import { HintRow } from '#/tui/components/dialogs/key-hints';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';

export interface DeviceCodeBoxParams {
  readonly title: string;
  readonly url: string;
  readonly code: string;
  readonly hint?: string;
}

const PROMPT: LocalizedText = {
  en: 'Visit the URL below in your browser to authorize:',
  zh: '在浏览器中打开下面的链接完成授权：',
};
const CODE_LABEL: LocalizedText = { en: 'Verification code:', zh: '验证码：' };
const CODE_GAP = 2;

export class DeviceCodeBoxComponent extends Box implements DomComponent {
  private readonly params: DeviceCodeBoxParams;

  constructor(params: DeviceCodeBoxParams) {
    super();
    this.params = params;
    const { title, url, code, hint } = params;
    const codeRow = new Box();
    Object.assign(codeRow.style, { flexDirection: 'row', columnGap: CODE_GAP });
    codeRow.append(
      singleLine(t(CODE_LABEL), { flexShrink: 0, bold: true, color: themeColor('textDim') }),
      singleLine(code, { bold: true, color: themeColor('accent') }),
    );
    const frame = new Box();
    Object.assign(frame.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingTop: 1,
      paddingBottom: 1,
      paddingLeft: 2,
    });
    frame.append(
      singleLine(title, { bold: true, color: themeColor('textStrong') }),
      blankRow(),
      singleLine(t(PROMPT), { color: themeColor('textDim') }),
      singleLine(url, { color: themeColor('primary') }),
      blankRow(),
      codeRow,
    );
    if (hint !== undefined && hint.length > 0) {
      frame.append(blankRow(), new HintRow({ ...ONE_ROW, color: themeColor('textDim') }, {}, hint).element);
    }
    Object.assign(this.style, { paddingTop: 1, paddingBottom: 1 });
    this.append(frame);
  }

  invalidate(): void {}

  [DOM_ELEMENT](): Box {
    return this;
  }

  render(width: number): string[] {
    const { title, url, code, hint } = this.params;
    const border = (s: string): string => currentTheme.fg('primary', s);
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';

    const titleLine = truncateToWidth(currentTheme.boldFg('textStrong', title), innerWidth, '…');
    const promptLine = truncateToWidth(currentTheme.fg('textDim', t(PROMPT)), innerWidth, '…');
    const urlLine = truncateToWidth(currentTheme.fg('primary', url), innerWidth, '…');

    const codeLabel = currentTheme.boldFg('textDim', `${t(CODE_LABEL)}${' '.repeat(CODE_GAP)}`);
    const codeValue = currentTheme.boldFg('accent', code);
    const codeLine = truncateToWidth(`${codeLabel}${codeValue}`, innerWidth, '…');

    const contentLines: string[] = [titleLine, '', promptLine, urlLine, '', codeLine];
    if (hint !== undefined && hint.length > 0) {
      contentLines.push('');
      contentLines.push(truncateToWidth(currentTheme.fg('textDim', hint), innerWidth, '…'));
    }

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
