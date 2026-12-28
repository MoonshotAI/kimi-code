import { parseFeedbackContact } from '@moonshot-ai/kap-server/protocol/feedback-contact';
import {
  Editor,
  FAKE_CURSOR_END,
  FAKE_CURSOR_START,
  isKeyRelease,
  Key,
  matchesKey,
  PasteBurst,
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
  eventMap,
  Input as DomInput,
  ScrollView,
  TextArea,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DomComponent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { createEditorTheme } from '#/tui/theme/pi-tui-theme';
import { isCaretInLastRow } from '#/tui/utils/caret-row';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';

import { readKey } from '../editor/composer-keys';
import { foldedPasteLabel, newlineInsteadOfSubmit, textToPaste } from '../editor/prompt-text';
import { DialogTitleRow } from './choice-picker';
import { showText } from './dialog-elements';
import { KeyHints } from './key-hints';
import {
  bindPanelKeys,
  FieldLabel,
  HOVER_BG,
  isCancelKey,
  isMultilineSubmitKey,
  syncControlFocus,
} from './form-elements';
import { legacyInput, TextField, type LegacyTextInput } from './text-field';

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

const TITLE: LocalizedText = { en: 'Send feedback to Kimi Code', zh: '向 Kimi Code 发送反馈' };
const SUBTITLE_DEFAULT: LocalizedText = {
  en: "Tell us what's working or what's not.",
  zh: '说说哪里好用，哪里不好用。',
};
const SUBTITLE_EMPTY: LocalizedText = { en: 'Feedback cannot be empty.', zh: '反馈内容不能为空。' };
const CONTACT_LABEL: LocalizedText = { en: 'Contact (optional)', zh: '联系方式（选填）' };
const CONTACT_PLACEHOLDER = 'you@example.com';
const CONTACT_INVALID: LocalizedText = {
  en: 'Please enter a valid email address.',
  zh: '请输入有效的邮箱地址。',
};
const FOOTER_CONTENT_PRIMARY: LocalizedText = {
  en: 'Enter next · Tab/↑↓ switch field',
  zh: 'Enter 下一项 · Tab/↑↓ 切换',
};
const FOOTER_CONTACT_PRIMARY: LocalizedText = {
  en: 'Enter submit · Tab/↑↓ switch field',
  zh: 'Enter 提交 · Tab/↑↓ 切换',
};
const FOOTER_SECONDARY: LocalizedText = {
  en: 'Shift-Enter/Ctrl-J newline · Esc cancel',
  zh: 'Shift-Enter/Ctrl-J 换行 · Esc 取消',
};
const MIN_FIELD_LINES = 3;
const MAX_FIELD_LINES = 8;
const BLOCK_CURSOR = /\u001B\[7m(.*?)\u001B\[0m/u;

interface FeedbackEditorInternals {
  isOnLastVisualLine(): boolean;
}

class FeedbackField extends Editor implements LegacyTextInput {
  public onArrowDownAtLastLine?: () => void;

  getValue(): string {
    return this.getExpandedText();
  }

  setValue(value: string): void {
    this.setText(value);
  }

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

class FieldFrame extends Box {
  readonly #frame = new Box();
  #control: TextArea | DomInput | undefined;
  #tone: ColorToken = 'textDim';

  constructor(options: { control?: TextArea | DomInput; tone?: ColorToken } = {}) {
    super();

    this.style.paddingLeft = 1;
    this.style.paddingRight = 1;
    this.#frame.style.borderStyle = 'rounded';
    this.#frame.addEventListener('pointerdown', (event) => {
      if (event.button === 'left' && this.#control !== undefined && event.target !== this.#control) {
        this.#control.focus();
      }
    });
    this.append(this.#frame);
    this.control = options.control;
    this.tone = options.tone ?? 'textDim';
  }

  get control(): TextArea | DomInput | undefined {
    return this.#control;
  }

  set control(value: TextArea | DomInput | undefined) {
    this.#control = value;
    if (value === undefined) {
      this.#frame.replaceChildren();
      return;
    }
    value.style.paddingLeft = 1;
    value.style.paddingRight = 1;
    this.#frame.replaceChildren(value);
  }

  get tone(): ColorToken {
    return this.#tone;
  }

  set tone(value: ColorToken) {
    this.#tone = value;
    this.#frame.style.borderColor = themeColor(value);
  }
}

interface FeedbackViewState {
  readonly activeField: FeedbackDialogField;
  readonly hoverable: boolean;
  readonly emptyHinted: boolean;
  readonly contactError: string | undefined;
}

const DEFAULT_FEEDBACK_VIEW_STATE: FeedbackViewState = {
  activeField: 'content',
  hoverable: false,
  emptyHinted: false,
  contactError: undefined,
};

interface FeedbackViewOptions {
  contentControl?: TextArea;
  contactControl?: DomInput;
  state?: FeedbackViewState;
}

interface FeedbackViewEventMap extends ElementEventMap {
  fieldpress: TuiCustomEvent<{ readonly field: FeedbackDialogField }>;
}

class FeedbackView extends ScrollView {
  declare readonly [eventMap]: FeedbackViewEventMap;

  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1, flexShrink: 0 });
  readonly #subtitle = new TextBlock();
  readonly #contentFrame = new FieldFrame();
  readonly #contactLabel = new FieldLabel({ text: t(CONTACT_LABEL), activeTone: 'primary' });
  readonly #contactFrame = new FieldFrame();
  readonly #contactError = new TextBlock();
  readonly #contactErrorRow: Box;
  #state: FeedbackViewState = DEFAULT_FEEDBACK_VIEW_STATE;

  constructor(options: FeedbackViewOptions = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    this.#subtitle.style.userSelect = 'none';
    this.#contactError.style.color = themeColor('error');
    this.#contentFrame.style.flexShrink = 1;
    this.#contentFrame.style.minHeight = MIN_FIELD_LINES + 2;
    this.#contactErrorRow = this.#createFieldRow('contact', this.#contactError);
    const gap1 = new Box();
    gap1.style.height = 1;
    const gap2 = new Box();
    gap2.style.height = 1;
    const gap3 = new Box();
    gap3.style.height = 1;
    this.append(
      new DialogTitleRow({ title: t(TITLE) }),
      this.#hint.element,
      gap1,
      this.#createFieldRow('content', this.#subtitle),
      this.#contentFrame,
      gap2,
      this.#createFieldRow('contact', this.#contactLabel),
      this.#contactFrame,
      this.#contactErrorRow,
      gap3,
    );

    this.contentControl = options.contentControl;
    this.contactControl = options.contactControl;
    this.state = options.state ?? DEFAULT_FEEDBACK_VIEW_STATE;
  }

  get contentControl(): TextArea | undefined {
    return this.#contentFrame.control instanceof TextArea ? this.#contentFrame.control : undefined;
  }

  set contentControl(value: TextArea | undefined) {
    this.#contentFrame.control = value;
  }

  get contactControl(): DomInput | undefined {
    return this.#contactFrame.control instanceof DomInput ? this.#contactFrame.control : undefined;
  }

  set contactControl(value: DomInput | undefined) {
    this.#contactFrame.control = value;
  }

  get state(): FeedbackViewState {
    return this.#state;
  }

  set state(value: FeedbackViewState) {
    this.#state = value;
    const { activeField, hoverable, emptyHinted, contactError } = value;
    const onContact = activeField === 'contact';
    this.#hint.text = `${t(onContact ? FOOTER_CONTACT_PRIMARY : FOOTER_CONTENT_PRIMARY)} · ${t(FOOTER_SECONDARY)}`;

    showText(this.#subtitle, t(emptyHinted ? SUBTITLE_EMPTY : SUBTITLE_DEFAULT));
    this.#subtitle.style.color = themeColor(emptyHinted ? 'error' : 'textDim');
    this.#subtitle.style['&:hover'] =
      hoverable && onContact ? { backgroundColor: HOVER_BG } : undefined;
    this.#contentFrame.tone = onContact ? 'textDim' : 'primary';

    this.#contactLabel.active = onContact;
    this.#contactLabel.hoverable = hoverable && !onContact;
    this.#contactFrame.tone =
      contactError !== undefined ? 'error' : onContact ? 'primary' : 'textDim';
    this.#contactErrorRow.hidden = contactError === undefined;
    showText(this.#contactError, contactError ?? '');
  }

  #createFieldRow(field: FeedbackDialogField, text: TextBlock): Box {
    const row = new Box();
    row.style.paddingLeft = 1;
    row.append(text);
    row.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.dispatchEvent(new TuiCustomEvent('fieldpress', { detail: { field } }));
    });
    return row;
  }
}

export class FeedbackInputDialogComponent implements Component, DomComponent, Focusable {
  private isFocused = false;
  private readonly content: TextField<TextArea, FeedbackField>;
  private readonly contact = new TextField({
    element: () => this.createContactInput(),
    legacy: () =>
      legacyInput(() => this.submit(), {
        prompt: '',
        placeholder: CONTACT_PLACEHOLDER,
        placeholderStyle: (text) => currentTheme.fg('textMuted', text),
      }),
  });
  private readonly onDone: (result: FeedbackInputDialogResult) => void;
  private activeField: FeedbackDialogField = 'content';
  private done = false;
  private emptyHinted = false;
  private contactError: string | undefined;
  private mouseLayout: DialogMouseLayout | undefined;
  private handledFieldPress: HandledFieldPress | undefined;
  private view: FeedbackView | undefined;
  private readonly burst = new PasteBurst();
  private foldCount = 0;

  constructor(tui: TUI, onDone: (result: FeedbackInputDialogResult) => void) {
    this.onDone = onDone;
    this.content = new TextField({
      element: () => this.createContentArea(),
      legacy: () => this.createContentEditor(tui),
    });
  }

  private createContentEditor(tui: TUI): FeedbackField {
    const editor = new FeedbackField(tui, createEditorTheme(), { paddingX: 1 });
    editor.onSubmit = (value) => {
      editor.setText(value);
      this.advanceToContact();
    };
    editor.onChange = () => {
      this.emptyHinted = false;
    };
    editor.onArrowDownAtLastLine = () => {
      this.activeField = 'contact';
    };
    return editor;
  }

  private createContentArea(): TextArea {
    const area = new TextArea();
    area.style.minHeight = MIN_FIELD_LINES;
    area.style.maxHeight = MAX_FIELD_LINES;
    area.style.color = themeColor('text');
    area.addEventListener('focus', () => {
      this.activeField = 'content';
      this.syncDom(false);
    });
    area.addEventListener('input', () => {
      this.emptyHinted = false;
      this.syncDom(false);
    });
    area.addEventListener('keydown', (event) => {
      const { typed, submit } = readKey(event);
      if (typed !== undefined) this.burst.onPlainChar(Date.now());
      else if (submit === undefined) this.burst.reset();
    });
    area.addEventListener('paste', (event) => {
      event.preventDefault();
      this.burst.reset();
      this.emptyHinted = false;
      this.pasteInto(area, textToPaste(area, event.text));
      this.syncDom(false);
    });
    return area;
  }

  private pasteInto(area: TextArea, text: string): void {
    const label = foldedPasteLabel(text, this.foldCount + 1);
    const start = area.selectionStart;
    area.setRangeText(label ?? text, undefined, undefined, 'end');
    if (label === undefined) return;
    this.foldCount += 1;
    area.addMark({ start, end: start + label.length, atomic: true, expandedText: text });
  }

  private createContactInput(): DomInput {
    const input = new DomInput();
    input.placeholder = CONTACT_PLACEHOLDER;
    input.style.color = themeColor('text');
    input.style.placeholderColor = themeColor('textMuted');
    input.addEventListener('focus', () => {
      this.activeField = 'contact';
      this.syncDom(false);
    });
    input.addEventListener('input', () => {
      this.contactError = undefined;
      this.syncDom(false);
    });
    return input;
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.syncDom(false);
  }

  get capturesViewportInput(): boolean {
    return this.view?.isConnected === true;
  }

  handleInput(data: string): void {
    if (this.done || isKeyRelease(data) || this.handleKey(data)) return;
    if (this.activeField === 'content') {
      this.content.legacy().handleInput(data);
      return;
    }
    const before = this.contact.value;
    this.contact.legacy().handleInput(data);
    if (this.contact.value !== before) this.contactError = undefined;
  }

  private handleKey(data: string): boolean {
    if (isCancelKey(data)) this.cancel();
    else if (matchesKey(data, Key.tab) || matchesKey(data, Key.shift('tab'))) {
      this.activeField = this.activeField === 'content' ? 'contact' : 'content';
    } else if (this.activeField === 'contact' && matchesKey(data, Key.up)) {
      this.activeField = 'content';
    } else return false;
    return true;
  }

  private handleControlKey(data: string): boolean {
    if (this.activeField === 'contact') {
      if (!matchesKey(data, Key.enter)) return false;
      this.submit();
      return true;
    }
    const area = this.content.element();
    if (isMultilineSubmitKey(data)) {
      const newline = newlineInsteadOfSubmit(area, this.burst);
      if (newline === undefined) this.advanceToContact();
      else area.setRangeText('\n', newline.start, newline.end, 'end');
      return true;
    }
    if (
      !matchesKey(data, Key.down) ||
      area.selectionStart !== area.selectionEnd ||
      !isCaretInLastRow(area)
    ) {
      return false;
    }
    this.activeField = 'contact';
    return true;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.done) return undefined;
    if (this.view?.isConnected === true) {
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
    this.syncDom(false);
  }

  [DOM_ELEMENT](): Box {
    if (this.view === undefined) {
      this.view = this.createView();
      this.syncDom(false);
    }
    return this.view;
  }

  private createView(): FeedbackView {
    const view = new FeedbackView({
      contentControl: this.content.element(),
      contactControl: this.contact.element(),
    });
    view.addEventListener('fieldpress', ({ detail }) => {
      this.activeField = detail.field;
      this.syncDom(true);
    });
    bindPanelKeys(view, (data) => {
      if (this.done || !(this.handleKey(data) || this.handleControlKey(data))) return false;
      this.syncDom(true);
      return true;
    });
    return view;
  }

  private syncDom(moveFocus: boolean): void {
    const { view, activeField } = this;
    if (view === undefined) return;
    view.state = {
      activeField,
      hoverable: this.isFocused && !this.done,
      emptyHinted: this.emptyHinted,
      contactError: this.contactError,
    };
    syncControlFocus(
      [
        { element: this.content.element(), active: !this.done && activeField === 'content' },
        { element: this.contact.element(), active: !this.done && activeField === 'contact' },
      ],
      this.done || (moveFocus && this.isFocused),
    );
  }

  render(width: number): string[] {
    const contentFocused = this.isFocused && !this.done && this.activeField === 'content';
    const contactFocused = this.isFocused && !this.done && this.activeField === 'contact';

    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) {
      this.mouseLayout = undefined;
      return [''];
    }

    const rule = currentTheme.fg('primary', '─'.repeat(safeWidth));
    const title = truncateToWidth(currentTheme.boldFg('primary', ` ${t(TITLE)}`), safeWidth);
    const footerPrimary = t(
      this.activeField === 'contact' ? FOOTER_CONTACT_PRIMARY : FOOTER_CONTENT_PRIMARY,
    );
    const footerSecondary = t(FOOTER_SECONDARY);
    const footer = `${footerPrimary} · ${footerSecondary}`;
    const hintLines =
      visibleWidth(` ${footer}`) <= safeWidth
        ? [truncateToWidth(currentTheme.fg('textMuted', ` ${footer}`), safeWidth)]
        : [
            truncateToWidth(currentTheme.fg('textMuted', ` ${footerPrimary}`), safeWidth),
            truncateToWidth(currentTheme.fg('textMuted', ` ${footerSecondary}`), safeWidth),
          ];
    const subtitleText = t(this.emptyHinted ? SUBTITLE_EMPTY : SUBTITLE_DEFAULT);
    const subtitleColor = this.emptyHinted ? 'error' : 'textDim';
    const subtitle = truncateToWidth(currentTheme.fg(subtitleColor, ` ${subtitleText}`), safeWidth);
    const fieldWidth = Math.max(1, safeWidth - 2);
    const field = this.renderField(fieldWidth, contentFocused).map((line) =>
      truncateToWidth(` ${line}`, safeWidth),
    );
    const contactHeader = truncateToWidth(
      this.activeField === 'contact'
        ? currentTheme.boldFg('primary', ` ${t(CONTACT_LABEL)}`)
        : currentTheme.fg('textDim', ` ${t(CONTACT_LABEL)}`),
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
    if (switched && visibleWidth(this.contact.value) >= layout.contactInputWidth) {
      return false;
    }
    const localX = Math.max(0, Math.min(layout.contactInputWidth, event.x - layout.contactInputX));
    return (
      this.contact.legacy().handleMouse({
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
      this.content.legacy().handleMouse({
        ...event,
        type: 'click',
        x: localX,
        y: localY,
        width: layout.contentEditorWidth,
        height: layout.contentEditorHeight,
      }) !== undefined
    );
  }

  private renderField(width: number, focused: boolean): string[] {
    const input = this.content.legacy();
    input.focused = focused;
    if (width < 4) {
      const lines = input.render(Math.max(1, width)).slice(1, -1);
      while (lines.length < MIN_FIELD_LINES) lines.push('');
      return lines;
    }

    const editorWidth = width - 2;
    const rendered = input.render(editorWidth);
    const hasBorders = rendered.length >= 2;
    const top = hasBorders ? (rendered[0] ?? '') : '';
    const bottom = hasBorders ? (rendered.at(-1) ?? '') : '';
    const body = hasBorders ? rendered.slice(1, -1) : [...rendered];
    while (body.length < MIN_FIELD_LINES) body.push('');

    const borderToken = this.activeField === 'content' ? 'primary' : 'textDim';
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
      const input = this.contact.legacy();
      input.focused = true;
      return input.render(width)[0] ?? '';
    }
    const { value } = this.contact;
    return value === ''
      ? currentTheme.fg('textMuted', truncateToWidth(CONTACT_PLACEHOLDER, width))
      : currentTheme.fg('text', truncateToWidth(value, width, '…'));
  }

  private advanceToContact(): void {
    if (this.content.value.trim().length === 0) {
      this.emptyHinted = true;
      this.activeField = 'content';
      return;
    }
    this.contactError = parseFeedbackContact(this.contact.value).ok
      ? undefined
      : t(CONTACT_INVALID);
    this.activeField = 'contact';
  }

  private submit(): void {
    const trimmed = this.content.value.trim();
    if (trimmed.length === 0) {
      this.emptyHinted = true;
      this.activeField = 'content';
      return;
    }
    const parsedContact = parseFeedbackContact(this.contact.value);
    if (!parsedContact.ok) {
      this.contactError = t(CONTACT_INVALID);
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
    this.done = true;
    this.onDone({ kind: 'cancel' });
  }
}
