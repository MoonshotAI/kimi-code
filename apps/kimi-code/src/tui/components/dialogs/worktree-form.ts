import {
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  eventMap,
  Input as DomInput,
  ScrollView,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DomComponent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { padEndToWidth } from '#/tui/utils/text-width';

import { showText } from './dialog-elements';
import { KeyHints } from './key-hints';
import {
  bindPanelKeys,
  FieldLabel,
  HOVER_BG,
  isCancelKey,
  PRESS_BG,
  syncControlFocus,
} from './form-elements';
import { TextField } from './text-field';

export type WorktreeFormField = 'name' | 'base' | 'session';
export type WorktreeSessionAction = 'move' | 'new';

type TextFieldId = Exclude<WorktreeFormField, 'session'>;

export interface WorktreeFormValue {
  readonly name?: string;
  readonly base?: string;
  readonly sessionAction?: WorktreeSessionAction;
}

export interface WorktreeFormOptions {
  readonly initialName?: string;
  readonly canMoveSession?: boolean;
  readonly onSubmit: (value: WorktreeFormValue) => void;
  readonly onCancel: () => void;
}

const TITLE: LocalizedText = { en: 'New worktree', zh: '新建工作树' };
const TEXT_HINT: LocalizedText = {
  en: 'Tab next field · Enter create · Esc cancel',
  zh: 'Tab 下一项 · Enter 创建 · Esc 取消',
};
const SESSION_HINT: LocalizedText = {
  en: '←→ choose · Tab next field · Enter create · Esc cancel',
  zh: '←→ 选择 · Tab 下一项 · Enter 创建 · Esc 取消',
};
const HELP: LocalizedText = {
  en: 'Leave Name empty for a generated name. Base takes a branch, tag, or commit.',
  zh: '名称留空会自动生成。基准可以填分支、标签或提交。',
};
const BASE_FIELDS: readonly { readonly id: WorktreeFormField; readonly label: LocalizedText }[] = [
  { id: 'name', label: { en: 'Name', zh: '名称' } },
  { id: 'base', label: { en: 'Base', zh: '基准' } },
];
const MOVE_FIELDS: readonly { readonly id: WorktreeFormField; readonly label: LocalizedText }[] = [
  ...BASE_FIELDS,
  { id: 'session', label: { en: 'Session', zh: '会话' } },
];
const placeholders = (): Record<TextFieldId, string> => ({
  name: t({ en: 'generated', zh: '自动生成' }),
  base: 'HEAD',
});
const LABEL_GAP = 2;
const MOVE_LABEL: LocalizedText = { en: 'Move current', zh: '移动当前会话' };
const NEW_LABEL: LocalizedText = { en: 'Start new', zh: '新建会话' };
const OPTION_GAP = '  ';

function activePillText(label: string): string {
  return `[ ${label} ]`;
}

class SessionPill extends TextBlock {
  #choice: WorktreeSessionAction = 'new';
  #label = '';
  #selected = false;
  #rowActive = false;

  constructor(options: { choice?: WorktreeSessionAction; label?: string } = {}) {
    super();
    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
    this.style.flexShrink = 0;
    this.style.userSelect = 'none';
    this.style['&:hover'] = { backgroundColor: HOVER_BG };
    this.style['&:active'] = { backgroundColor: PRESS_BG };
    this.choice = options.choice ?? 'new';
    this.label = options.label ?? '';
  }

  get choice(): WorktreeSessionAction {
    return this.#choice;
  }

  set choice(value: WorktreeSessionAction) {
    this.#choice = value;
  }

  get label(): string {
    return this.#label;
  }

  set label(value: string) {
    this.#label = value;
    this.#paint();
  }

  show(selected: boolean, rowActive: boolean): void {
    this.#selected = selected;
    this.#rowActive = rowActive;
    this.#paint();
  }

  #paint(): void {
    showText(this, this.#selected ? activePillText(this.#label) : this.#label);
    this.style.color = themeColor(!this.#selected ? 'textMuted' : this.#rowActive ? 'accent' : 'text');
    this.style.bold = this.#selected && this.#rowActive;
  }
}

interface WorktreeFormViewState {
  readonly field: WorktreeFormField;
  readonly sessionAction: WorktreeSessionAction;
  readonly focused: boolean;
  readonly error: string | undefined;
}

const DEFAULT_WORKTREE_FORM_STATE: WorktreeFormViewState = {
  field: 'name',
  sessionAction: 'new',
  focused: false,
  error: undefined,
};

interface WorktreeFormViewOptions {
  nameControl?: DomInput;
  baseControl?: DomInput;
  labelWidth?: number;
  canMove?: boolean;
  state?: WorktreeFormViewState;
}

interface WorktreeFormViewEventMap extends ElementEventMap {
  fieldpress: TuiCustomEvent<{ readonly field: WorktreeFormField }>;
  choicepress: TuiCustomEvent<{ readonly choice: WorktreeSessionAction }>;
  choiceclick: TuiCustomEvent<{ readonly choice: WorktreeSessionAction }>;
}

class WorktreeFormView extends ScrollView {
  declare readonly [eventMap]: WorktreeFormViewEventMap;

  readonly #sessionRow = new Box();
  readonly #card = new Box();
  readonly #labels = new Map<WorktreeFormField, FieldLabel>();
  readonly #pills = [
    new SessionPill({ choice: 'move', label: t(MOVE_LABEL) }),
    new SessionPill({ choice: 'new', label: t(NEW_LABEL) }),
  ] as const;
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1, flexShrink: 0 });
  readonly #status = new TextBlock();
  #nameControl: DomInput = new DomInput();
  #baseControl: DomInput = new DomInput();
  #labelWidth = LABEL_GAP;
  #canMove = false;
  #state: WorktreeFormViewState = DEFAULT_WORKTREE_FORM_STATE;

  constructor(options: WorktreeFormViewOptions = {}) {
    super();

    this.#card.style.borderStyle = 'rounded';
    this.#card.style.borderColor = themeColor('primary');
    this.#card.style.paddingLeft = 1;
    this.#card.style.paddingRight = 1;
    this.#sessionRow.style.flexDirection = 'row';
    this.#sessionRow.focusable = true;
    for (const pill of this.#pills) {
      pill.addEventListener('pointerdown', (event) => {
        if (event.button !== 'left') return;
        this.dispatchEvent(new TuiCustomEvent('choicepress', { detail: { choice: pill.choice } }));
      });
      pill.addEventListener('click', () => {
        this.dispatchEvent(new TuiCustomEvent('choiceclick', { detail: { choice: pill.choice } }));
      });
    }

    const title = new TextBlock(` ${t(TITLE)} `);
    title.style.textWrap = 'nowrap';
    title.style.textOverflow = 'ellipsis';
    title.style.position = 'absolute';
    title.style.top = 0;
    title.style.left = 2;
    title.style.color = themeColor('primary');
    title.style.bold = true;
    title.style.userSelect = 'none';
    const titledCard = new Box();
    titledCard.append(this.#card, title);
    const statusRow = new Box();
    statusRow.style.paddingLeft = 1;
    statusRow.append(this.#status);
    this.append(titledCard, this.#hint.element, statusRow);

    this.#nameControl = options.nameControl ?? this.#nameControl;
    this.#baseControl = options.baseControl ?? this.#baseControl;
    this.#labelWidth = options.labelWidth ?? LABEL_GAP;
    this.#canMove = options.canMove ?? false;
    this.#rebuildFields();
    this.state = options.state ?? DEFAULT_WORKTREE_FORM_STATE;
  }

  get sessionRow(): Box {
    return this.#sessionRow;
  }

  get nameControl(): DomInput {
    return this.#nameControl;
  }

  set nameControl(value: DomInput) {
    this.#nameControl = value;
    this.#rebuildFields();
  }

  get baseControl(): DomInput {
    return this.#baseControl;
  }

  set baseControl(value: DomInput) {
    this.#baseControl = value;
    this.#rebuildFields();
  }

  get labelWidth(): number {
    return this.#labelWidth;
  }

  set labelWidth(value: number) {
    this.#labelWidth = value;
    this.#rebuildFields();
  }

  get canMove(): boolean {
    return this.#canMove;
  }

  set canMove(value: boolean) {
    this.#canMove = value;
    this.#rebuildFields();
  }

  get state(): WorktreeFormViewState {
    return this.#state;
  }

  set state(value: WorktreeFormViewState) {
    this.#state = value;
    this.#syncState();
  }

  #rebuildFields(): void {
    this.#labels.clear();
    const rows: Box[] = [];
    for (const { id, label } of this.#canMove ? MOVE_FIELDS : BASE_FIELDS) {
      const row = id === 'session' ? this.#sessionRow : new Box();
      const textWidth = Math.max(0, id === 'session' ? this.#labelWidth : this.#labelWidth - LABEL_GAP);
      row.style.flexDirection = 'row';
      const fieldLabel = this.#createLabel(id, padEndToWidth(t(label), textWidth));
      if (id === 'session') {
        const gap = new TextBlock(OPTION_GAP);
        gap.style.textWrap = 'nowrap';
        gap.style.textOverflow = 'ellipsis';
        gap.style.flexShrink = 0;
        gap.style.userSelect = 'none';
        gap.style.pointerEvents = 'none';
        row.replaceChildren(fieldLabel, this.#pills[0], gap, this.#pills[1]);
      } else {
        row.replaceChildren(fieldLabel, id === 'name' ? this.#nameControl : this.#baseControl);
      }
      rows.push(row);
    }
    this.#card.replaceChildren(...rows);
    this.#syncState();
  }

  #syncState(): void {
    const { field, sessionAction, focused, error } = this.#state;
    for (const [id, label] of this.#labels) {
      label.active = id === field;
      label.hoverable = focused && id !== field;
    }
    for (const pill of this.#pills) {
      pill.show(pill.choice === sessionAction, field === 'session');
    }
    this.#hint.text = t(field === 'session' ? SESSION_HINT : TEXT_HINT);
    showText(this.#status, error ?? t(HELP));
    this.#status.style.color = themeColor(error === undefined ? 'textMuted' : 'error');
  }

  #createLabel(field: WorktreeFormField, text: string): FieldLabel {
    const label = new FieldLabel({ text });
    label.style.flexShrink = 0;
    label.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.dispatchEvent(new TuiCustomEvent('fieldpress', { detail: { field } }));
    });
    this.#labels.set(field, label);
    return label;
  }
}

export class WorktreeFormComponent implements Component, DomComponent, Focusable {
  private isFocused = false;
  private readonly shownAt = Date.now();
  private readonly texts: Record<TextFieldId, TextField<DomInput>>;
  private field: WorktreeFormField = 'name';
  private sessionAction: WorktreeSessionAction;
  private armedSubmitChoice: WorktreeSessionAction | undefined;
  private error: string | undefined;
  private view: WorktreeFormView | undefined;

  constructor(private readonly opts: WorktreeFormOptions) {
    this.texts = {
      name: this.createTextField('name', opts.initialName),
      base: this.createTextField('base'),
    };
    this.sessionAction = opts.canMoveSession === true ? 'move' : 'new';
  }

  private createTextField(id: TextFieldId, text?: string): TextField<DomInput> {
    const placeholder = placeholders()[id];
    return new TextField(
      {
        element: () => this.createControl(id, placeholder),
        legacy: () =>
          new Input({
            prompt: '',
            placeholder,
            placeholderStyle: (hint) => currentTheme.fg('textMuted', hint),
          }),
      },
      text,
    );
  }

  private createControl(id: TextFieldId, placeholder: string): DomInput {
    const control = new DomInput();
    control.placeholder = placeholder;
    control.style.flexGrow = 1;
    control.style.flexBasis = 0;
    control.style.minWidth = 1 + LABEL_GAP;
    control.style.paddingLeft = LABEL_GAP;
    control.style.color = themeColor('text');
    control.style.placeholderColor = themeColor('textMuted');
    control.addEventListener('focus', () => {
      this.armedSubmitChoice = undefined;
      this.field = id;
      this.syncDom(false);
    });
    control.addEventListener('input', () => {
      this.error = undefined;
      this.syncDom(false);
    });
    return control;
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.syncDom(false);
  }

  private get canMove(): boolean {
    return this.opts.canMoveSession === true;
  }

  private get fields(): readonly {
    readonly id: WorktreeFormField;
    readonly label: LocalizedText;
  }[] {
    return this.canMove ? MOVE_FIELDS : BASE_FIELDS;
  }

  private get labelWidth(): number {
    return Math.max(...this.fields.map(({ label }) => visibleWidth(t(label)))) + LABEL_GAP;
  }

  showError(message: string, field?: WorktreeFormField): void {
    this.error = message;
    if (field !== undefined && this.fields.some((entry) => entry.id === field)) {
      this.field = field;
    }
    this.syncDom(true);
  }

  invalidate(): void {
    this.syncDom(false);
  }

  handleInput(data: string): void {
    if (this.handleKey(data) || this.field === 'session') return;
    this.error = undefined;
    this.texts[this.field].legacy().handleInput(data);
  }

  private handleKey(data: string): boolean {
    if (isCancelKey(data)) {
      this.opts.onCancel();
      return true;
    }
    if (matchesKey(data, Key.tab) || matchesKey(data, Key.down)) {
      this.stepField(1);
      return true;
    }
    if (matchesKey(data, Key.shift('tab')) || matchesKey(data, Key.up)) {
      this.stepField(-1);
      return true;
    }
    if (matchesKey(data, Key.enter)) {
      this.submit();
      return true;
    }
    if (
      this.field === 'session' &&
      (matchesKey(data, Key.left) || matchesKey(data, Key.right) || printableChar(data) === ' ')
    ) {
      this.toggleSessionAction();
      return true;
    }
    return false;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.view?.isConnected === true) {
      return this.isFocused ? undefined : focusOnUnfocusedMouse(event);
    }
    if (event.type === 'drag') {
      this.armedSubmitChoice = undefined;
      return this.isFocused ? undefined : focusOnUnfocusedMouse(event);
    }
    if (event.button !== 'left' || (event.type !== 'press' && event.type !== 'click')) {
      return this.isFocused ? undefined : focusOnUnfocusedMouse(event);
    }
    const target = this.fields[event.y - 1];
    if (target === undefined) {
      this.armedSubmitChoice = undefined;
      return this.isFocused ? undefined : focusOnUnfocusedMouse(event);
    }
    const clicked = target.id === 'session' ? this.sessionOptionAt(event.x) : undefined;
    if (event.type === 'press') {
      this.armedSubmitChoice =
        this.isFocused &&
        this.field === 'session' &&
        clicked !== undefined &&
        clicked === this.sessionAction
          ? clicked
          : undefined;
      return { handled: true, render: this.selectTarget(target.id, clicked) };
    }
    const armed = this.armedSubmitChoice;
    this.armedSubmitChoice = undefined;
    const changed = this.selectTarget(target.id, clicked);
    if (!this.isFocused) {
      return { handled: true, focus: true, render: true };
    }
    if (armed !== undefined && armed === clicked && !isSettlingClick(this.shownAt)) {
      this.submit();
      return { handled: true, render: true };
    }
    return { handled: true, render: changed };
  }

  [DOM_ELEMENT](): Box {
    if (this.view === undefined) {
      this.view = this.createView();
      this.syncDom(false);
    }
    return this.view;
  }

  private createView(): WorktreeFormView {
    const view = new WorktreeFormView({
      nameControl: this.texts.name.element(),
      baseControl: this.texts.base.element(),
      labelWidth: this.labelWidth,
      canMove: this.canMove,
    });
    view.sessionRow.addEventListener('focus', () => {
      this.field = 'session';
      this.syncDom(false);
    });
    view.addEventListener('fieldpress', ({ detail }) => {
      this.armedSubmitChoice = undefined;
      this.field = detail.field;
      this.syncDom(true);
    });
    view.addEventListener('choicepress', ({ detail: { choice } }) => {
      const armed = this.isFocused && this.field === 'session' && this.sessionAction === choice;
      this.armedSubmitChoice = armed ? choice : undefined;
      this.selectTarget('session', choice);
      if (view.ownerDocument?.activeElement !== view.sessionRow) view.sessionRow.focus();
      this.syncDom(false);
    });
    view.addEventListener('choiceclick', ({ detail: { choice } }) => {
      const armed = this.armedSubmitChoice;
      this.armedSubmitChoice = undefined;
      if (armed === choice && !isSettlingClick(this.shownAt)) this.submit();
    });
    view.addEventListener(
      'pointermove',
      (event) => {
        if (event.buttons !== 0) this.armedSubmitChoice = undefined;
      },
      { capture: true },
    );
    bindPanelKeys(view, (data) => {
      if (!this.handleKey(data)) return false;
      this.syncDom(true);
      return true;
    });
    return view;
  }

  private syncDom(moveFocus: boolean): void {
    const { view, field, sessionAction, error } = this;
    if (view === undefined) return;
    view.state = { field, sessionAction, error, focused: this.isFocused };
    syncControlFocus(
      [
        { element: this.texts.name.element(), active: field === 'name' },
        { element: this.texts.base.element(), active: field === 'base' },
        ...(this.canMove ? [{ element: view.sessionRow, active: field === 'session' }] : []),
      ],
      moveFocus && this.isFocused,
    );
  }

  render(width: number): string[] {
    const border = (text: string): string => currentTheme.fg('primary', text);
    const innerWidth = Math.max(1, width - 4);
    const title = t(TITLE);
    const titleText = `─ ${title} `;
    const hint = t(this.field === 'session' ? SESSION_HINT : TEXT_HINT);
    const lines = [
      border('╭') +
        border('─ ') +
        currentTheme.boldFg('primary', title) +
        ' ' +
        border('─'.repeat(Math.max(0, width - 2 - visibleWidth(titleText))) + '╮'),
      ...this.fields.map((field) => {
        const content = this.renderField(field, innerWidth);
        return `${border('│')} ${content}${' '.repeat(Math.max(0, innerWidth - visibleWidth(content)))} ${border('│')}`;
      }),
      border(`╰${'─'.repeat(Math.max(0, width - 2))}╯`),
      currentTheme.fg('textMuted', ` ${hint}`),
      this.error === undefined
        ? currentTheme.fg('textMuted', ` ${t(HELP)}`)
        : currentTheme.fg('error', ` ${this.error}`),
    ];
    return lines.map((line) => truncateToWidth(line, width));
  }

  private stepField(delta: 1 | -1): void {
    const list = this.fields;
    const index = list.findIndex((entry) => entry.id === this.field);
    const next = (index + delta + list.length) % list.length;
    this.field = list[next]!.id;
  }

  private toggleSessionAction(): void {
    this.error = undefined;
    this.sessionAction = this.sessionAction === 'move' ? 'new' : 'move';
  }

  private sessionOptionAt(x: number): WorktreeSessionAction | undefined {
    const start = 2 + this.labelWidth;
    const moveText = this.sessionAction === 'move' ? activePillText(t(MOVE_LABEL)) : t(MOVE_LABEL);
    const newText = this.sessionAction === 'new' ? activePillText(t(NEW_LABEL)) : t(NEW_LABEL);
    const moveEnd = start + visibleWidth(moveText);
    const newStart = moveEnd + OPTION_GAP.length;
    const newEnd = newStart + visibleWidth(newText);
    if (x >= start && x < moveEnd) return 'move';
    if (x >= newStart && x < newEnd) return 'new';
    return undefined;
  }

  private renderField(
    field: { readonly id: WorktreeFormField; readonly label: LocalizedText },
    width: number,
  ): string {
    const active = this.field === field.id;
    const padded = padEndToWidth(t(field.label), this.labelWidth);
    const label = active ? currentTheme.boldFg('accent', padded) : currentTheme.fg('textDim', padded);
    if (field.id === 'session') return label + this.renderSessionOptions(active);
    const input = this.texts[field.id].legacy();
    input.focused = this.isFocused && active;
    const valueWidth = Math.max(1, width - this.labelWidth);
    if (active) return label + (input.render(valueWidth)[0] ?? '');
    const value = input.getValue();
    return (
      label +
      (value === ''
        ? currentTheme.fg('textMuted', placeholders()[field.id])
        : currentTheme.fg('text', truncateToWidth(value, valueWidth, '…')))
    );
  }

  private renderSessionOptions(rowActive: boolean): string {
    const renderChoice = (choice: WorktreeSessionAction, text: string): string => {
      if (this.sessionAction !== choice) return currentTheme.fg('textMuted', text);
      const pill = activePillText(text);
      return rowActive ? currentTheme.boldFg('accent', pill) : currentTheme.fg('text', pill);
    };
    return `${renderChoice('move', t(MOVE_LABEL))}${OPTION_GAP}${renderChoice('new', t(NEW_LABEL))}`;
  }

  private selectTarget(field: WorktreeFormField, choice: WorktreeSessionAction | undefined): boolean {
    let changed = this.field !== field;
    this.field = field;
    if (choice !== undefined && choice !== this.sessionAction) {
      this.sessionAction = choice;
      this.error = undefined;
      changed = true;
    }
    return changed;
  }

  private submit(): void {
    this.opts.onSubmit({
      name: this.value('name'),
      base: this.value('base'),
      ...(this.canMove ? { sessionAction: this.sessionAction } : {}),
    });
  }

  private value(field: TextFieldId): string | undefined {
    const trimmed = this.texts[field].value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
}
