import { truncateToWidth, visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, Span, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import {
  bindLinkSpanLook,
  WidthAwareElementComponent,
} from '#/tui/components/messages/titled-card-dom';
import { currentTheme } from '#/tui/theme';
import { setBoxChildren } from '#/tui/utils/message-lines';

export interface DeviceCodeBoxParams {
  readonly title: string;
  readonly url: string;
  readonly code: string;
  readonly hint?: string;
}

interface DeviceCodeDom {
  readonly root: Box;
  readonly card: Box;
  readonly body: Box;
}

function singleLineBlock(text = ''): TextBlock {
  const block = new TextBlock(text);
  Object.assign(block.style, {
    textWrap: 'nowrap',
    textOverflow: 'ellipsis',
  });
  return block;
}

function blankGapBox(): Box {
  const gap = new Box();
  Object.assign(gap.style, { height: 1, userSelect: 'none' });
  return gap;
}

export class DeviceCodeBoxComponent extends WidthAwareElementComponent {
  private readonly params: DeviceCodeBoxParams;
  private dom: DeviceCodeDom | undefined;

  constructor(params: DeviceCodeBoxParams) {
    super();
    this.params = params;
  }

  override invalidate(): void {}

  protected createDom(): Box {
    const { title, url, code, hint } = this.params;

    const root = new Box();
    root.style.paddingTop = 1;

    const card = new Box();
    Object.assign(card.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingTop: 1,
      paddingBottom: 1,
    });

    const body = new Box();

    const titleBlock = singleLineBlock(title);
    Object.assign(titleBlock.style, {
      color: themeColor('textStrong'),
      bold: true,
    });

    const promptBlock = singleLineBlock('Visit the URL below in your browser to authorize:');
    promptBlock.style.color = themeColor('textDim');

    const urlBlock = singleLineBlock();
    const urlSpan = bindLinkSpanLook(new Span(url));
    urlSpan.style.color = themeColor('primary');
    urlSpan.href = url.length > 0 ? url : undefined;
    urlBlock.append(urlSpan);

    const codeBlock = singleLineBlock();
    const codeLabelSpan = new Span('Verification code:  ');
    Object.assign(codeLabelSpan.style, {
      color: themeColor('textDim'),
      bold: true,
    });
    const codeValueSpan = new Span(code);
    Object.assign(codeValueSpan.style, {
      color: themeColor('accent'),
      bold: true,
    });
    codeBlock.append(codeLabelSpan, codeValueSpan);

    body.append(titleBlock, blankGapBox(), promptBlock, urlBlock, blankGapBox(), codeBlock);

    if (hint !== undefined && hint.length > 0) {
      const hintBlock = singleLineBlock(hint);
      hintBlock.style.color = themeColor('textDim');
      body.append(blankGapBox(), hintBlock);
    }

    this.dom = { root, card, body };
    return root;
  }

  protected syncDom(width: number): void {
    const dom = this.dom;
    if (dom === undefined) return;
    this.widthTracker.rendered = width;

    if (width < 4) {
      dom.root.style.paddingBottom = 0;
      setBoxChildren(dom.root, [dom.body]);
      return;
    }

    dom.root.style.paddingBottom = 1;
    dom.card.style.paddingLeft = width >= 6 ? 2 : 0;
    setBoxChildren(dom.card, [dom.body]);
    setBoxChildren(dom.root, [dom.card]);
  }

  render(width: number): string[] {
    const { title, url, code, hint } = this.params;
    const border = (s: string): string => currentTheme.fg('primary', s);
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    const innerWidth = Math.max(1, safeWidth - 4);
    const pad = '  ';

    const titleLine = truncateToWidth(currentTheme.boldFg('textStrong', title), innerWidth, '…');
    const promptLine = truncateToWidth(
      currentTheme.fg('textDim', 'Visit the URL below in your browser to authorize:'),
      innerWidth,
      '…',
    );
    const urlLine = truncateToWidth(currentTheme.fg('primary', url), innerWidth, '…');

    const codeLabel = currentTheme.boldFg('textDim', 'Verification code:  ');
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
