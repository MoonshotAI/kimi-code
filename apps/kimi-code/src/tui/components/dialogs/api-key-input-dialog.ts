import {
  Input,
  Key,
  matchesKey,
  truncateToWidth,
} from '@moonshot-ai/pi-tui';
import { Input as DomInput } from '@moonshot-ai/pi-tui/dom';

import { currentTheme, type ColorToken } from '#/tui/theme';

import {
  isCancelKeyEvent,
  renderFramedCard,
  SingleFieldCardDialog,
  type FormCardShell,
  type LegacyValueInput,
} from './form-elements';

export type ApiKeyInputResult =
  | { readonly kind: 'ok'; readonly value: string }
  | { readonly kind: 'cancel' };

const FOOTER = 'Enter to submit  ·  Esc to cancel';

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

export class ApiKeyInputDialogComponent extends SingleFieldCardDialog<DomInput> {
  private readonly input = new Input();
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
    this.title = options?.title ?? `Enter API key for ${platformName}`;
    this.subtitleLines = subtitleLines;
    this.mask = options?.mask ?? true;
    this.emptyHint = options?.emptyHint ?? 'API key cannot be empty.';
    this.input.onSubmit = (value) => {
      this.submit(value);
    };
  }

  protected override legacyInput(): LegacyValueInput {
    return this.input;
  }

  protected override cardTitle(): string {
    return this.title;
  }

  protected override cardFooter(): string {
    return FOOTER;
  }

  protected override cardSubtitleState(): { readonly lines: readonly string[]; readonly tone: ColorToken } {
    return {
      lines: this.emptyHinted ? [this.emptyHint] : this.subtitleLines,
      tone: this.emptyHinted ? 'warning' : 'textDim',
    };
  }

  protected override clearHintState(): void {
    this.emptyHinted = false;
  }

  protected override cancelDialog(): void {
    this.cancel();
  }

  protected override buildControl(): DomInput {
    const domInput = new DomInput();
    domInput.type = this.mask ? 'password' : 'text';
    return domInput;
  }

  protected override bindDomEvents(domInput: DomInput, shell: FormCardShell): void {
    shell.root.addEventListener('keydown', (event) => {
      if (this.done) return;
      if (isCancelKeyEvent(event)) {
        event.preventDefault();
        this.cancel();
        this.syncDom(false);
        return;
      }
      if (matchesKey(event.sequence, Key.enter)) {
        event.preventDefault();
        this.submit(domInput.value);
        this.syncDom(false);
      }
    });
  }

  override render(width: number): string[] {
    this.input.focused = this.isFocused && !this.done;
    return renderFramedCard(width, (innerWidth) => {
      const subtitleSource = this.emptyHinted ? [this.emptyHint] : this.subtitleLines;
      const subtitleLines = subtitleSource.map((line) =>
        truncateToWidth(currentTheme.fg('textDim', line), innerWidth, '…'),
      );
      const rawInputLine = this.input.render(innerWidth)[0] ?? '> ';
      const inputLine =
        this.mask && this.input.getValue() !== ''
          ? maskInputLine(rawInputLine, this.input.getValue().length)
          : rawInputLine;
      return [
        truncateToWidth(currentTheme.boldFg('textStrong', this.title), innerWidth, '…'),
        '',
        ...subtitleLines,
        '',
        inputLine,
        '',
        truncateToWidth(currentTheme.fg('textDim', FOOTER), innerWidth, '…'),
      ];
    });
  }

  private submit(value: string): void {
    if (this.done) return;
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      this.emptyHinted = true;
      return;
    }
    this.done = true;
    this.onDone({ kind: 'ok', value: this.options?.trimValue === false ? value : trimmed });
  }

  private cancel(): void {
    if (this.done) return;
    this.done = true;
    this.onDone({ kind: 'cancel' });
  }
}
