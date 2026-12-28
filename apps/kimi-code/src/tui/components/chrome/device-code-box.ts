import { truncateToWidth, visibleWidth, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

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

export interface DeviceCodeBoxViewOptions {
  title?: string;
  url?: string;
  code?: string;
  hint?: string;
}

class CodeBoxLine extends TextBlock {
  constructor(text = '') {
    super(text);
    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
  }
}

class CodeBoxGap extends Box {
  constructor() {
    super();
    this.style.height = 1;
  }
}

export class DeviceCodeBoxView extends Box {
  readonly #title = new CodeBoxLine();
  readonly #url = new CodeBoxLine();
  readonly #code = new CodeBoxLine();
  readonly #hint = new CodeBoxLine();
  readonly #hintSection = new Box();

  constructor(options: DeviceCodeBoxViewOptions = {}) {
    super();

    this.style.paddingTop = 1;
    this.style.paddingBottom = 1;
    this.#title.style.color = themeColor('textStrong');
    this.#title.style.bold = true;
    this.#url.style.color = themeColor('primary');
    this.#code.style.color = themeColor('accent');
    this.#code.style.bold = true;
    this.#hint.style.color = themeColor('textDim');

    const prompt = new CodeBoxLine(t(PROMPT));
    prompt.style.color = themeColor('textDim');
    const codeLabel = new CodeBoxLine(t(CODE_LABEL));
    codeLabel.style.color = themeColor('textDim');
    codeLabel.style.bold = true;
    codeLabel.style.flexShrink = 0;
    const codeRow = new Box();
    codeRow.style.flexDirection = 'row';
    codeRow.style.columnGap = CODE_GAP;
    codeRow.append(codeLabel, this.#code);
    const hintRow = new Box();
    hintRow.style.userSelect = 'none';
    hintRow.append(this.#hint);
    this.#hintSection.append(new CodeBoxGap(), hintRow);

    const frame = new Box();
    frame.style.borderStyle = 'rounded';
    frame.style.borderColor = themeColor('primary');
    frame.style.paddingTop = 1;
    frame.style.paddingBottom = 1;
    frame.style.paddingLeft = 2;
    frame.append(
      this.#title,
      new CodeBoxGap(),
      prompt,
      this.#url,
      new CodeBoxGap(),
      codeRow,
      this.#hintSection,
    );
    this.append(frame);

    this.title = options.title ?? '';
    this.url = options.url ?? '';
    this.code = options.code ?? '';
    this.hint = options.hint ?? '';
  }

  get title(): string {
    return this.#title.textContent;
  }

  set title(value: string) {
    this.#title.textContent = value;
  }

  get url(): string {
    return this.#url.textContent;
  }

  set url(value: string) {
    this.#url.textContent = value;
  }

  get code(): string {
    return this.#code.textContent;
  }

  set code(value: string) {
    this.#code.textContent = value;
  }

  get hint(): string {
    return this.#hint.textContent;
  }

  set hint(value: string) {
    this.#hint.textContent = value;
    this.#hintSection.hidden = value === '';
  }
}

export class DeviceCodeBoxComponent implements Component, DomComponent {
  private readonly view: DeviceCodeBoxView;

  constructor(private readonly params: DeviceCodeBoxParams) {
    this.view = new DeviceCodeBoxView(params);
  }

  invalidate(): void {}

  [DOM_ELEMENT](): DeviceCodeBoxView {
    return this.view;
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
