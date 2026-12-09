import { parseFeedbackContact } from '@moonshot-ai/kap-server/protocol/feedback-contact';
import {
  Container,
  Editor,
  Input,
  isKeyRelease,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TUI,
} from '@moonshot-ai/pi-tui';
import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { currentTheme } from '#/tui/theme';
import { createEditorTheme } from '#/tui/theme/pi-tui-theme';

export type FeedbackInputDialogResult =
  | { readonly kind: 'ok'; readonly value: string; readonly contact?: string }
  | { readonly kind: 'cancel' };

type FeedbackDialogField = 'content' | 'contact';

const TITLE = 'Send feedback to Kimi Code';
const SUBTITLE_DEFAULT = "Tell us what's working or what's not.";
const SUBTITLE_EMPTY = 'Feedback cannot be empty.';
const CONTACT_LABEL = 'Contact (optional)';
const CONTACT_PLACEHOLDER = 'you@example.com';
const CONTACT_INVALID = 'Please enter a valid email address.';
const FOOTER_PRIMARY = 'Enter submit · Tab switch field';
const FOOTER_SECONDARY = 'Shift-Enter/Ctrl-J newline · Esc cancel';
const FOOTER = `${FOOTER_PRIMARY} · ${FOOTER_SECONDARY}`;
const MIN_FIELD_LINES = 3;

class FeedbackField extends Editor {
  protected override renderTopBorder(width: number, hiddenLineCount: number): string {
    return hiddenLineCount > 0 ? super.renderTopBorder(width, hiddenLineCount) : '';
  }

  protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
    return hiddenLineCount > 0 ? super.renderBottomBorder(width, hiddenLineCount) : '';
  }
}

export class FeedbackInputDialogComponent extends Container implements Focusable {
  focused = false;

  private readonly input: FeedbackField;
  private readonly contactInput: Input;
  private readonly onDone: (result: FeedbackInputDialogResult) => void;
  private activeField: FeedbackDialogField = 'content';
  private done = false;
  private emptyHinted = false;
  private contactError: string | undefined;

  constructor(tui: TUI, onDone: (result: FeedbackInputDialogResult) => void) {
    super();
    this.onDone = onDone;
    this.input = new FeedbackField(tui, createEditorTheme(), { paddingX: 1 });
    this.input.onSubmit = (value) => {
      this.submit(value, true);
    };
    this.input.onChange = () => {
      this.emptyHinted = false;
    };
    this.contactInput = new Input({
      prompt: '',
      placeholder: CONTACT_PLACEHOLDER,
      placeholderStyle: (text) => currentTheme.fg('textMuted', text),
    });
    this.contactInput.onSubmit = () => {
      this.submit(this.input.getExpandedText(), false);
    };
  }

  handleInput(data: string): void {
    const key = normalizeCapsLockedCtrl(data);
    if (this.done || isKeyRelease(key)) return;
    if (
      matchesKey(key, Key.escape) ||
      matchesKey(key, Key.ctrl('c')) ||
      matchesKey(key, Key.ctrl('d'))
    ) {
      this.cancel();
      return;
    }
    if (matchesKey(key, Key.tab) || matchesKey(key, Key.shift('tab'))) {
      this.activeField = this.activeField === 'content' ? 'contact' : 'content';
      return;
    }
    if (this.activeField === 'contact') {
      const before = this.contactInput.getValue();
      this.contactInput.handleInput(key);
      if (this.contactInput.getValue() !== before) {
        this.contactError = undefined;
      }
      return;
    }
    this.input.handleInput(key);
  }

  override invalidate(): void {
    super.invalidate();
    this.input.invalidate();
    this.contactInput.invalidate();
  }

  override render(width: number): string[] {
    const contentFocused = this.focused && !this.done && this.activeField === 'content';
    const contactFocused = this.focused && !this.done && this.activeField === 'contact';
    this.input.focused = contentFocused;
    this.contactInput.focused = contactFocused;

    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];

    const rule = currentTheme.fg('primary', '─'.repeat(safeWidth));
    const title = truncateToWidth(currentTheme.boldFg('primary', ` ${TITLE}`), safeWidth);
    const hintLines =
      visibleWidth(` ${FOOTER}`) <= safeWidth
        ? [truncateToWidth(currentTheme.fg('textMuted', ` ${FOOTER}`), safeWidth)]
        : [
            truncateToWidth(currentTheme.fg('textMuted', ` ${FOOTER_PRIMARY}`), safeWidth),
            truncateToWidth(currentTheme.fg('textMuted', ` ${FOOTER_SECONDARY}`), safeWidth),
          ];
    const subtitleText = this.emptyHinted ? SUBTITLE_EMPTY : SUBTITLE_DEFAULT;
    const subtitleColor = this.emptyHinted ? 'error' : 'textDim';
    const subtitle = truncateToWidth(currentTheme.fg(subtitleColor, ` ${subtitleText}`), safeWidth);
    const fieldWidth = Math.max(1, safeWidth - 2);
    const field = this.renderField(fieldWidth, this.activeField === 'content').map((line) =>
      truncateToWidth(` ${line}`, safeWidth),
    );
    const contactHeader = truncateToWidth(
      this.activeField === 'contact'
        ? currentTheme.boldFg('primary', ` ${CONTACT_LABEL}`)
        : currentTheme.fg('textDim', ` ${CONTACT_LABEL}`),
      safeWidth,
    );
    const contactField = this.renderContactField(fieldWidth, contactFocused).map((line) =>
      truncateToWidth(` ${line}`, safeWidth),
    );
    const contactErrorLine =
      this.contactError === undefined
        ? []
        : [truncateToWidth(currentTheme.fg('error', ` ${this.contactError}`), safeWidth)];

    return [
      rule,
      title,
      ...hintLines,
      '',
      subtitle,
      ...field,
      '',
      contactHeader,
      ...contactField,
      ...contactErrorLine,
      '',
      rule,
    ].map((line) => truncateToWidth(line, safeWidth));
  }

  private renderField(width: number, active: boolean): string[] {
    if (width < 4) {
      const lines = this.input.render(Math.max(1, width)).slice(1, -1);
      while (lines.length < MIN_FIELD_LINES) lines.push('');
      return lines;
    }

    const editorWidth = width - 2;
    const rendered = this.input.render(editorWidth);
    const hasBorders = rendered.length >= 2;
    const top = hasBorders ? (rendered[0] ?? '') : '';
    const bottom = hasBorders ? (rendered.at(-1) ?? '') : '';
    const body = hasBorders ? rendered.slice(1, -1) : [...rendered];
    while (body.length < MIN_FIELD_LINES) body.push('');

    const borderToken = active ? 'primary' : 'textDim';
    const paint = (text: string): string => currentTheme.fg(borderToken, text);
    const row = (line: string): string => {
      const gap = Math.max(0, editorWidth - visibleWidth(line));
      return paint('│') + line + ' '.repeat(gap) + paint('│');
    };
    const cap = (left: string, middle: string, right: string): string =>
      middle.length > 0
        ? paint(left) + middle + paint(right)
        : paint(left + '─'.repeat(editorWidth) + right);
    return [cap('╭', top, '╮'), ...body.map(row), cap('╰', bottom, '╯')];
  }

  private renderContactField(width: number, active: boolean): string[] {
    if (width < 4) {
      return [this.renderContactLine(Math.max(1, width), active)];
    }

    const innerWidth = width - 2;
    const contentWidth = Math.max(1, innerWidth - 2);
    const borderToken =
      this.contactError !== undefined ? 'error' : this.activeField === 'contact' ? 'primary' : 'textDim';
    const paint = (text: string): string => currentTheme.fg(borderToken, text);
    const line = ` ${this.renderContactLine(contentWidth, active)}`;
    const gap = Math.max(0, innerWidth - visibleWidth(line));
    return [
      paint(`╭${'─'.repeat(innerWidth)}╮`),
      paint('│') + line + ' '.repeat(gap) + paint('│'),
      paint(`╰${'─'.repeat(innerWidth)}╯`),
    ];
  }

  private renderContactLine(width: number, active: boolean): string {
    if (active) {
      return this.contactInput.render(width)[0] ?? '';
    }
    const value = this.contactInput.getValue();
    return value === ''
      ? currentTheme.fg('textMuted', truncateToWidth(CONTACT_PLACEHOLDER, width))
      : currentTheme.fg('text', truncateToWidth(value, width, '…'));
  }

  private submit(value: string, editorCleared: boolean): void {
    if (this.done) return;
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      this.emptyHinted = true;
      this.activeField = 'content';
      return;
    }
    const parsedContact = parseFeedbackContact(this.contactInput.getValue());
    if (!parsedContact.ok) {
      if (editorCleared) {
        this.input.setText(value);
      }
      this.contactError = CONTACT_INVALID;
      this.activeField = 'contact';
      return;
    }
    this.done = true;
    this.onDone({
      kind: 'ok',
      value: trimmed,
      ...(parsedContact.value === undefined ? {} : { contact: parsedContact.value }),
    });
  }

  private cancel(): void {
    if (this.done) return;
    this.done = true;
    this.onDone({ kind: 'cancel' });
  }
}
