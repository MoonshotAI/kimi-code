import { Key, matchesKey, truncateToWidth } from '@moonshot-ai/pi-tui';
import { Input as DomInput } from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';

import { renderFramedCard, SingleFieldCardDialog } from './form-elements';
import { legacyInput, TextField } from './text-field';

export type ApiKeyInputResult =
  | { readonly kind: 'ok'; readonly value: string }
  | { readonly kind: 'cancel' };

const FOOTER: LocalizedText = {
  en: 'Enter to submit  ·  Esc to cancel',
  zh: 'Enter 提交  ·  Esc 取消',
};

function maskInputLine(raw: string, fakeCursorIndex: number): string {
  const prefix = '> ';
  if (!raw.startsWith(prefix)) return raw;

  const content = raw.slice(prefix.length);

  const parts = content.split(/(\u001B(?:\[[0-9;]*m|_pi:[^\u0007]+\u0007))/);
  const lastTextIndex = parts.findLastIndex((part) => part.length > 0 && !part.startsWith('\u001B'));
  if (lastTextIndex >= 0) parts[lastTextIndex] = parts[lastTextIndex]!.replace(/\s+$/u, '');
  let maskedContent = parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replaceAll(/./g, '•');
    })
    .join('');

  const fakeCursorMarker = '\u001B_pi:fc\u0007';
  const markerIndex = content.indexOf(fakeCursorMarker);
  const cursorIndex = markerIndex >= 0 ? markerIndex + fakeCursorMarker.length : fakeCursorIndex;
  if (maskedContent[cursorIndex] === '•') {
    maskedContent = maskedContent.slice(0, cursorIndex) + ' ' + maskedContent.slice(cursorIndex + 1);
  }
  return prefix + maskedContent;
}

export class ApiKeyInputDialogComponent extends SingleFieldCardDialog {
  protected override readonly field = new TextField({
    element: () => {
      const input = new DomInput();
      input.type = this.mask ? 'password' : 'text';
      return input;
    },
    legacy: () => legacyInput(() => this.submit()),
  });
  private readonly onDone: (result: ApiKeyInputResult) => void;
  private readonly title: string;
  private readonly subtitleLines: readonly string[];
  private readonly mask: boolean;
  private readonly emptyHint: string;
  private emptyHinted = false;

  constructor(
    platformName: string,
    subtitleLines: readonly string[],
    onDone: (result: ApiKeyInputResult) => void,
    private readonly options?: { title?: string; mask?: boolean; emptyHint?: string; trimValue?: boolean },
  ) {
    super();
    this.onDone = onDone;
    this.title =
      options?.title ??
      t({ en: `Enter API key for ${platformName}`, zh: `输入 ${platformName} 的 API Key` });
    this.subtitleLines = subtitleLines;
    this.mask = options?.mask ?? true;
    this.emptyHint =
      options?.emptyHint ?? t({ en: 'API key cannot be empty.', zh: 'API Key 不能为空。' });
  }

  protected override cardTitle(): string {
    return this.title;
  }

  protected override cardFooter(): string {
    return t(FOOTER);
  }

  protected override cardSubtitleState(): { readonly lines: readonly string[]; readonly tone: ColorToken } {
    return {
      lines: this.emptyHinted ? [this.emptyHint] : this.subtitleLines,
      tone: 'textDim',
    };
  }

  protected override clearHint(): void {
    this.emptyHinted = false;
  }

  protected override isSubmitKey(data: string): boolean {
    return matchesKey(data, Key.enter);
  }

  override render(width: number): string[] {
    const input = this.field.legacy();
    input.focused = this.isFocused && !this.done;
    return renderFramedCard(width, (innerWidth) => {
      const subtitleSource = this.emptyHinted ? [this.emptyHint] : this.subtitleLines;
      const subtitleLines = subtitleSource.map((line) =>
        truncateToWidth(currentTheme.fg('textDim', line), innerWidth, '…'),
      );
      const rawInputLine = input.render(innerWidth)[0] ?? '> ';
      const inputLine =
        this.mask && input.getValue() !== ''
          ? maskInputLine(rawInputLine, input.getValue().length)
          : rawInputLine;
      return [
        truncateToWidth(currentTheme.boldFg('textStrong', this.title), innerWidth, '…'),
        '',
        ...subtitleLines,
        '',
        inputLine,
        '',
        truncateToWidth(currentTheme.fg('textDim', t(FOOTER)), innerWidth, '…'),
      ];
    });
  }

  protected override submit(): void {
    const { value } = this.field;
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      this.emptyHinted = true;
      return;
    }
    this.done = true;
    this.onDone({ kind: 'ok', value: this.options?.trimValue === false ? value : trimmed });
  }

  protected override cancel(): void {
    this.done = true;
    this.onDone({ kind: 'cancel' });
  }
}
