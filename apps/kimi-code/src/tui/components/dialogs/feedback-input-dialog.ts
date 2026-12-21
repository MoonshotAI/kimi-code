import { parseFeedbackContact } from '@moonshot-ai/kap-server/protocol/feedback-contact';
import {
  Editor,
  FAKE_CURSOR_END,
  FAKE_CURSOR_START,
  Input,
  isKeyRelease,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Input as DomInput,
  TextArea,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
import { currentTheme } from '#/tui/theme';
import { createEditorTheme } from '#/tui/theme/pi-tui-theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';

import { blankRow, fadeUnlessFocused, indented, ruledFrame, showText, singleLine } from './dialog-elements';
import {
  bindHoverBackground,
  isCancelKeyEvent,
  isLegacyShiftEnter,
  isMultilineNewlineKey,
  syncControlFocus,
  tokenThemeColor,
} from './form-elements';

export type FeedbackInputDialogResult =
  | { readonly kind: 'ok'; readonly value: string; readonly contact?: string }
  | { readonly kind: 'cancel' };

type FeedbackDialogField = 'content' | 'contact';

interface DialogMouseLayout {
  readonly width: number;
  readonly contentStartRow: number;
  readonly contentFieldStartRow: number;
  readonly contentFieldEndRow: number;
  readonly contentEditorX: number;
  readonly contentEditorYOffset: number;
  readonly contentEditorWidth: number;
  readonly contentEditorHeight: number;
  readonly contactStartRow: number;
  readonly contactEndRow: number;
  readonly contactInputRow: number;
  readonly contactInputX: number;
  readonly contactInputWidth: number;
}

interface HandledFieldPress {
  readonly field: FeedbackDialogField;
  readonly x: number;
  readonly y: number;
}

const TITLE = 'Send feedback to Kimi Code';
const SUBTITLE_DEFAULT = "Tell us what's working or what's not.";
const SUBTITLE_EMPTY = 'Feedback cannot be empty.';
const CONTACT_LABEL = 'Contact (optional)';
const CONTACT_PLACEHOLDER = 'you@example.com';
const CONTACT_INVALID = 'Please enter a valid email address.';
const FOOTER_CONTENT_PRIMARY = 'Enter next · Tab/↑↓ switch field';
const FOOTER_CONTACT_PRIMARY = 'Enter submit · Tab/↑↓ switch field';
const FOOTER_SECONDARY = 'Shift-Enter/Ctrl-J newline · Esc cancel';
const MIN_FIELD_LINES = 3;
const MAX_FIELD_LINES = 8;
const PASTE_COLLAPSE_LINES = 10;
const PASTE_COLLAPSE_CHARS = 1000;
const BLOCK_CURSOR = /\u001B\[7m(.*?)\u001B\[0m/u;

interface FeedbackEditorInternals {
  isOnLastVisualLine(): boolean;
}

class FeedbackField extends Editor {
  public onArrowDownAtLastLine?: () => void;

  override render(width: number): string[] {
    const lines = super.render(width);
    if (this.focused) return lines;
    return lines.map((line) =>
      line
        .replace(BLOCK_CURSOR, '$1')
        .replaceAll(FAKE_CURSOR_START, '')
        .replaceAll(FAKE_CURSOR_END, ''),
    );
  }

  protected override renderTopBorder(width: number, hiddenLineCount: number): string {
    return hiddenLineCount > 0 ? super.renderTopBorder(width, hiddenLineCount) : '';
  }

  protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
    return hiddenLineCount > 0 ? super.renderBottomBorder(width, hiddenLineCount) : '';
  }

  override handleInput(data: string): void {
    const internals = this as unknown as FeedbackEditorInternals;
    if (matchesKey(data, Key.down) && internals.isOnLastVisualLine()) {
      this.onArrowDownAtLastLine?.();
      return;
    }
    super.handleInput(data);
  }
}

interface FeedbackDomElements {
  readonly root: Box;
  readonly hint: TextBlock;
  readonly subtitle: TextBlock;
  readonly syncSubtitleHover: () => void;
  readonly contentBox: Box;
  readonly contentArea: TextArea;
  readonly contactHeader: TextBlock;
  readonly syncContactHover: () => void;
  readonly contactBox: Box;
  readonly contactInput: DomInput;
  readonly contactErrorRow: Box;
  readonly contactError: TextBlock;
}

export class FeedbackInputDialogComponent implements Component, DomComponent, Focusable {
  private isFocused = false;
  private readonly input: FeedbackField;
  private readonly contactInput: Input;
  private readonly onDone: (result: FeedbackInputDialogResult) => void;
  private activeField: FeedbackDialogField = 'content';
  private done = false;
  private emptyHinted = false;
  private contactError: string | undefined;
  private mouseLayout: DialogMouseLayout | undefined;
  private handledFieldPress: HandledFieldPress | undefined;
  private dom: FeedbackDomElements | undefined;
  private pasteSeq = 0;

  constructor(tui: TUI, onDone: (result: FeedbackInputDialogResult) => void) {
    this.onDone = onDone;
    this.input = new FeedbackField(tui, createEditorTheme(), { paddingX: 1 });
    this.input.onSubmit = (value) => {
      this.advanceToContact(value);
    };
    this.input.onChange = () => {
      this.emptyHinted = false;
    };
    this.input.onArrowDownAtLastLine = () => {
      this.activeField = 'contact';
    };
    this.contactInput = new Input({
      prompt: '',
      placeholder: CONTACT_PLACEHOLDER,
      placeholderStyle: (text) => currentTheme.fg('textMuted', text),
    });
    this.contactInput.onSubmit = () => {
      this.submit(this.input.getExpandedText());
    };
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.syncDom(false);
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
      this.syncDom(false);
      return;
    }
    if (matchesKey(key, Key.tab) || matchesKey(key, Key.shift('tab'))) {
      this.activeField = this.activeField === 'content' ? 'contact' : 'content';
      this.syncDom(true);
      return;
    }
    if (this.activeField === 'contact') {
      if (matchesKey(key, Key.up)) {
        this.activeField = 'content';
        this.syncDom(true);
        return;
      }
      const before = this.contactInput.getValue();
      this.contactInput.handleInput(key);
      if (this.contactInput.getValue() !== before) {
        this.contactError = undefined;
      }
      if (this.dom !== undefined && this.dom.contactInput.value !== this.contactInput.getValue()) {
        this.dom.contactInput.value = this.contactInput.getValue();
      }
      this.syncDom(false);
      return;
    }
    this.input.handleInput(key);
    if (this.dom !== undefined && this.dom.contentArea.getExpandedValue() !== this.input.getExpandedText()) {
      this.dom.contentArea.value = this.input.getExpandedText();
    }
    this.syncDom(true);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.done) return undefined;
    if (this.dom?.root.isConnected === true) {
      return this.isFocused ? undefined : focusOnUnfocusedMouse(event);
    }
    if (event.type === 'wheel' || event.type === 'move') return undefined;

    const layout = this.ensureMouseLayout(event.width);
    if (layout === undefined) return this.isFocused ? undefined : focusOnUnfocusedMouse(event);

    if (event.y >= layout.contactStartRow && event.y < layout.contactEndRow) {
      return this.handleFieldMouse('contact', event, layout);
    }
    if (event.y >= layout.contentStartRow && event.y < layout.contentFieldEndRow) {
      return this.handleFieldMouse('content', event, layout);
    }

    if (event.type === 'press' || event.type === 'release' || event.type === 'drag') {
      this.handledFieldPress = undefined;
    }
    return this.isFocused ? undefined : focusOnUnfocusedMouse(event);
  }

  invalidate(): void {
    this.input.invalidate();
    this.contactInput.invalidate();
    this.syncDom(false);
  }

  [DOM_ELEMENT](): Box {
    if (this.dom === undefined) {
      const root = ruledFrame();
      const title = indented(1, singleLine(TITLE, { color: themeColor('primary'), bold: true }));
      const hint = new TextBlock('');
      Object.assign(hint.style, { color: themeColor('textDim'), userSelect: 'none' });

      const subtitle = singleLine('', { userSelect: 'none' });
      const subtitleRow = indented(1, subtitle);
      const syncSubtitleHover = bindHoverBackground(
        subtitle,
        () => this.isFocused && !this.done && this.activeField !== 'content',
      );
      subtitleRow.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left' || this.done) return;
        this.activeField = 'content';
        this.syncDom(true);
      });

      const contentArea = new TextArea();
      const initialContent = this.input.getExpandedText();
      if (initialContent.length > 0) contentArea.value = initialContent;
      Object.assign(contentArea.style, {
        minHeight: MIN_FIELD_LINES,
        maxHeight: MAX_FIELD_LINES,
        scrollbarWidth: 'thin',
        overscrollBehavior: 'contain',
        color: themeColor('text'),
      });
      const contentBox = new Box();
      Object.assign(contentBox.style, {
        borderStyle: 'rounded',
        paddingLeft: 1,
        paddingRight: 1,
      });
      contentBox.append(contentArea);
      contentBox.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left' || this.done) return;
        this.activeField = 'content';
        if (event.target !== contentArea && contentArea.isConnected) {
          contentArea.focus();
        }
        this.syncDom(false);
      });
      const contentWrap = new Box();
      Object.assign(contentWrap.style, { paddingLeft: 1, paddingRight: 1 });
      contentWrap.append(contentBox);

      const contactHeader = singleLine(CONTACT_LABEL, { userSelect: 'none' });
      const contactHeaderRow = indented(1, contactHeader);
      const syncContactHover = bindHoverBackground(
        contactHeader,
        () => this.isFocused && !this.done && this.activeField !== 'contact',
      );
      contactHeaderRow.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left' || this.done) return;
        this.activeField = 'contact';
        this.syncDom(true);
      });

      const contactInput = new DomInput();
      contactInput.placeholder = CONTACT_PLACEHOLDER;
      if (this.contactInput.getValue().length > 0) {
        contactInput.value = this.contactInput.getValue();
      }
      Object.assign(contactInput.style, {
        color: themeColor('text'),
        placeholderColor: themeColor('textDim'),
      });
      const contactBox = new Box();
      Object.assign(contactBox.style, {
        borderStyle: 'rounded',
        paddingLeft: 1,
        paddingRight: 1,
      });
      contactBox.append(contactInput);
      contactBox.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left' || this.done) return;
        this.activeField = 'contact';
        if (event.target !== contactInput && contactInput.isConnected) {
          contactInput.focus();
        }
        this.syncDom(false);
      });
      const contactWrap = new Box();
      Object.assign(contactWrap.style, { paddingLeft: 1, paddingRight: 1 });
      contactWrap.append(contactBox);

      const contactError = singleLine('', { color: themeColor('error') });
      const contactErrorRow = indented(1, contactError);
      contactErrorRow.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left' || this.done) return;
        this.activeField = 'contact';
        this.syncDom(true);
      });

      contentArea.addEventListener('focus', () => {
        if (this.done) return;
        this.activeField = 'content';
        this.syncDom(false);
      });
      contentArea.addEventListener('input', () => {
        this.emptyHinted = false;
        this.input.setText(contentArea.getExpandedValue());
        this.syncDom(false);
      });
      contentArea.addEventListener('paste', (event) => {
        if (this.done) {
          event.preventDefault();
          return;
        }
        const lines = event.text.split('\n');
        if (lines.length > PASTE_COLLAPSE_LINES || event.text.length > PASTE_COLLAPSE_CHARS) {
          event.preventDefault();
          this.emptyHinted = false;
          this.pasteSeq += 1;
          const token =
            lines.length > PASTE_COLLAPSE_LINES
              ? `[paste #${String(this.pasteSeq)} +${String(lines.length)} lines]`
              : `[paste #${String(this.pasteSeq)} ${String(event.text.length)} chars]`;
          const start = contentArea.selectionStart;
          contentArea.setRangeText(token, undefined, undefined, 'end');
          contentArea.addMark({
            start,
            end: start + token.length,
            atomic: true,
            expandedText: event.text,
          });
          this.input.setText(contentArea.getExpandedValue());
          this.syncDom(false);
        }
      });

      contactInput.addEventListener('focus', () => {
        if (this.done) return;
        this.activeField = 'contact';
        this.syncDom(false);
      });
      contactInput.addEventListener('input', () => {
        this.contactError = undefined;
        this.contactInput.setValue(contactInput.value);
        this.syncDom(false);
      });

      root.addEventListener('keydown', (event) => {
        if (this.done) return;
        if (isCancelKeyEvent(event)) {
          event.preventDefault();
          this.cancel();
          this.syncDom(false);
          return;
        }
        if (matchesKey(event.sequence, Key.tab) || matchesKey(event.sequence, Key.shift('tab'))) {
          event.preventDefault();
          this.activeField = this.activeField === 'content' ? 'contact' : 'content';
          this.syncDom(true);
          return;
        }
        if (this.activeField === 'content') {
          if (isLegacyShiftEnter(event.sequence)) {
            event.preventDefault();
            this.emptyHinted = false;
            contentArea.setRangeText('\n', undefined, undefined, 'end');
            this.input.setText(contentArea.getExpandedValue());
            this.syncDom(false);
            return;
          }
          if (!isMultilineNewlineKey(event.sequence) && matchesKey(event.sequence, Key.enter)) {
            event.preventDefault();
            this.advanceToContact(contentArea.getExpandedValue());
            this.syncDom(true);
            return;
          }
          if (
            matchesKey(event.sequence, Key.down) &&
            contentArea.selectionStart === contentArea.selectionEnd
          ) {
            const caret = contentArea.getCaretPosition();
            if (caret.line >= caret.lineCount - 1) {
              event.preventDefault();
              this.activeField = 'contact';
              this.syncDom(true);
            }
          }
          return;
        }
        if (matchesKey(event.sequence, Key.up)) {
          event.preventDefault();
          this.activeField = 'content';
          this.syncDom(true);
          return;
        }
        if (matchesKey(event.sequence, Key.enter)) {
          event.preventDefault();
          this.submit(contentArea.getExpandedValue());
          this.syncDom(true);
        }
      });

      root.append(
        title,
        indented(1, hint),
        blankRow(),
        subtitleRow,
        contentWrap,
        blankRow(),
        contactHeaderRow,
        contactWrap,
        contactErrorRow,
        blankRow(),
      );

      this.dom = {
        root,
        hint,
        subtitle,
        syncSubtitleHover,
        contentBox,
        contentArea,
        contactHeader,
        syncContactHover,
        contactBox,
        contactInput,
        contactErrorRow,
        contactError,
      };
      this.syncDom(false);
    }
    return this.dom.root;
  }

  private syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const active = this.isFocused && !this.done;
    fadeUnlessFocused(dom.root, active);

    const footerPrimary =
      this.activeField === 'contact' ? FOOTER_CONTACT_PRIMARY : FOOTER_CONTENT_PRIMARY;
    showText(dom.hint, `${footerPrimary} · ${FOOTER_SECONDARY}`);

    showText(dom.subtitle, this.emptyHinted ? SUBTITLE_EMPTY : SUBTITLE_DEFAULT);
    dom.subtitle.style.color = tokenThemeColor(this.emptyHinted ? 'error' : 'textDim');
    dom.syncSubtitleHover();

    dom.contentBox.style.borderColor = tokenThemeColor(
      this.activeField === 'content' ? 'primary' : 'textDim',
    );

    Object.assign(dom.contactHeader.style, {
      color: tokenThemeColor(this.activeField === 'contact' ? 'primary' : 'textDim'),
      bold: this.activeField === 'contact',
    });
    dom.syncContactHover();

    dom.contactBox.style.borderColor = tokenThemeColor(
      this.contactError !== undefined
        ? 'error'
        : this.activeField === 'contact'
          ? 'primary'
          : 'textDim',
    );

    dom.contactErrorRow.hidden = this.contactError === undefined;
    showText(dom.contactError, this.contactError ?? '');

    syncControlFocus(
      [
        { element: dom.contentArea, active: !this.done && this.activeField === 'content' },
        { element: dom.contactInput, active: !this.done && this.activeField === 'contact' },
      ],
      moveFocus && active,
    );
  }

  render(width: number): string[] {
    const contentFocused = this.isFocused && !this.done && this.activeField === 'content';
    const contactFocused = this.isFocused && !this.done && this.activeField === 'contact';
    this.input.focused = contentFocused;
    this.contactInput.focused = contactFocused;

    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) {
      this.mouseLayout = undefined;
      return [''];
    }

    const rule = currentTheme.fg('primary', '─'.repeat(safeWidth));
    const title = truncateToWidth(currentTheme.boldFg('primary', ` ${TITLE}`), safeWidth);
    const footerPrimary =
      this.activeField === 'contact' ? FOOTER_CONTACT_PRIMARY : FOOTER_CONTENT_PRIMARY;
    const footer = `${footerPrimary} · ${FOOTER_SECONDARY}`;
    const hintLines =
      visibleWidth(` ${footer}`) <= safeWidth
        ? [truncateToWidth(currentTheme.fg('textMuted', ` ${footer}`), safeWidth)]
        : [
            truncateToWidth(currentTheme.fg('textMuted', ` ${footerPrimary}`), safeWidth),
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

    const contentStartRow = 2 + hintLines.length + 1;
    const contentFieldStartRow = contentStartRow + 1;
    const contentFieldEndRow = contentFieldStartRow + field.length;
    const contactStartRow = contentFieldEndRow + 1;
    const contactFieldStartRow = contactStartRow + 1;
    const contactEndRow = contactFieldStartRow + contactField.length + contactErrorLine.length;
    const hasFieldBorder = fieldWidth >= 4;
    this.mouseLayout = {
      width: safeWidth,
      contentStartRow,
      contentFieldStartRow,
      contentFieldEndRow,
      contentEditorX: hasFieldBorder ? 2 : 1,
      contentEditorYOffset: hasFieldBorder ? 0 : 1,
      contentEditorWidth: hasFieldBorder ? fieldWidth - 2 : Math.max(1, fieldWidth),
      contentEditorHeight: hasFieldBorder ? field.length : field.length + 2,
      contactStartRow,
      contactEndRow,
      contactInputRow: hasFieldBorder ? contactFieldStartRow + 1 : contactFieldStartRow,
      contactInputX: hasFieldBorder ? 3 : 1,
      contactInputWidth: hasFieldBorder ? Math.max(1, fieldWidth - 4) : Math.max(1, fieldWidth),
    };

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

  private ensureMouseLayout(width: number): DialogMouseLayout | undefined {
    if (this.mouseLayout !== undefined && (width <= 0 || this.mouseLayout.width === width)) {
      return this.mouseLayout;
    }
    if (width <= 0) return this.mouseLayout;
    this.render(width);
    return this.mouseLayout;
  }

  private handleFieldMouse(
    field: FeedbackDialogField,
    event: TuiMouseEvent,
    layout: DialogMouseLayout,
  ): TuiMouseEventResult | undefined {
    if (event.button !== 'left') return undefined;
    if (event.type === 'drag') {
      this.handledFieldPress = undefined;
      return undefined;
    }
    if (event.type === 'release') return undefined;
    if (event.type === 'press') {
      if (field === 'content' && this.isFocused && this.activeField === 'content') {
        this.handledFieldPress = undefined;
        return undefined;
      }
      const switched = this.activeField !== field;
      this.activeField = field;
      this.handledFieldPress = { field, x: event.x, y: event.y };
      const positioned = this.positionFieldCursor(field, event, layout, switched);
      return { handled: true, focus: true, render: switched || !this.isFocused || positioned };
    }
    if (event.type === 'click') {
      if (this.consumeHandledPress(field, event)) {
        return { handled: true, focus: true, render: !this.isFocused };
      }
      const switched = this.activeField !== field;
      this.activeField = field;
      const positioned = this.positionFieldCursor(field, event, layout, switched);
      return { handled: true, focus: true, render: switched || !this.isFocused || positioned };
    }
    return undefined;
  }

  private positionFieldCursor(
    field: FeedbackDialogField,
    event: TuiMouseEvent,
    layout: DialogMouseLayout,
    switched: boolean,
  ): boolean {
    return field === 'contact'
      ? this.positionContactCursor(event, layout, switched)
      : this.positionContentCursor(event, layout);
  }

  private consumeHandledPress(field: FeedbackDialogField, event: TuiMouseEvent): boolean {
    const previous = this.handledFieldPress;
    this.handledFieldPress = undefined;
    return (
      previous !== undefined &&
      previous.field === field &&
      previous.x === event.x &&
      previous.y === event.y
    );
  }

  private positionContactCursor(
    event: TuiMouseEvent,
    layout: DialogMouseLayout,
    switched: boolean,
  ): boolean {
    if (event.y !== layout.contactInputRow) return false;
    if (switched && visibleWidth(this.contactInput.getValue()) >= layout.contactInputWidth) {
      return false;
    }
    const localX = Math.max(0, Math.min(layout.contactInputWidth, event.x - layout.contactInputX));
    return (
      this.contactInput.handleMouse({
        ...event,
        type: 'press',
        x: localX,
        y: 0,
        width: layout.contactInputWidth,
        height: 1,
      }) !== undefined
    );
  }

  private positionContentCursor(event: TuiMouseEvent, layout: DialogMouseLayout): boolean {
    if (event.y < layout.contentFieldStartRow || event.y >= layout.contentFieldEndRow) {
      return false;
    }
    const localX = Math.max(
      0,
      Math.min(layout.contentEditorWidth - 1, event.x - layout.contentEditorX),
    );
    const localY = event.y - layout.contentFieldStartRow + layout.contentEditorYOffset;
    return (
      this.input.handleMouse({
        ...event,
        type: 'click',
        x: localX,
        y: localY,
        width: layout.contentEditorWidth,
        height: layout.contentEditorHeight,
      }) !== undefined
    );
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

  private contactRawValue(): string {
    return this.dom?.root.isConnected === true
      ? this.dom.contactInput.value
      : this.contactInput.getValue();
  }

  private advanceToContact(value: string): void {
    if (this.done) return;
    this.input.setText(value);
    if (value.trim().length === 0) {
      this.emptyHinted = true;
      this.activeField = 'content';
      return;
    }
    const parsedContact = parseFeedbackContact(this.contactRawValue());
    this.contactError = parsedContact.ok ? undefined : CONTACT_INVALID;
    this.activeField = 'contact';
  }

  private submit(value: string): void {
    if (this.done) return;
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      this.emptyHinted = true;
      this.activeField = 'content';
      return;
    }
    const parsedContact = parseFeedbackContact(this.contactRawValue());
    if (!parsedContact.ok) {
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
