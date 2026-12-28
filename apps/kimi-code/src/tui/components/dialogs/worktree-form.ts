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
  Input as DomInput,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { isSettlingClick } from '#/tui/utils/terminal-focus';
import { padEndToWidth } from '#/tui/utils/text-width';

import { DECORATION, indented, multiLine, showText, singleLine } from './dialog-elements';
import { KeyHints } from './key-hints';
import {
  bindHoverBackground,
  bindPanelKeys,
  HOVER_BG,
  isCancelKey,
  PRESS_BG,
  scrollingFrame,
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

interface PillDom {
  readonly element: TextBlock;
  readonly sync: () => void;
}

interface WorktreeFormDom {
  readonly root: Box;
  readonly nameLabel: TextBlock;
  readonly syncNameHover: () => void;
  readonly baseLabel: TextBlock;
  readonly syncBaseHover: () => void;
  readonly sessionRow: Box | undefined;
  readonly sessionLabel: TextBlock | undefined;
  readonly syncSessionHover: (() => void) | undefined;
  readonly movePill: PillDom | undefined;
  readonly newPill: PillDom | undefined;
  readonly hint: KeyHints;
  readonly status: TextBlock;
}

export class WorktreeFormComponent implements Component, DomComponent, Focusable {
  private isFocused = false;
  private readonly shownAt = Date.now();
  private readonly texts: Record<TextFieldId, TextField<DomInput>>;
  private field: WorktreeFormField = 'name';
  private sessionAction: WorktreeSessionAction;
  private armedSubmitChoice: WorktreeSessionAction | undefined;
  private error: string | undefined;
  private dom: WorktreeFormDom | undefined;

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
    Object.assign(control.style, {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 1 + LABEL_GAP,
      paddingLeft: LABEL_GAP,
      color: themeColor('text'),
      placeholderColor: themeColor('textMuted'),
    });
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
    if (this.dom?.root.isConnected === true) {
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
    if (this.dom === undefined) {
      this.dom = this.createDom();
      this.syncDom(false);
    }
    return this.dom.root;
  }

  private createDom(): WorktreeFormDom {
    const card = new Box();
    Object.assign(card.style, {
      borderStyle: 'rounded',
      borderColor: themeColor('primary'),
      paddingLeft: 1,
      paddingRight: 1,
    });
    const nameRow = this.buildTextRowDom('name', t({ en: 'Name', zh: '名称' }));
    const baseRow = this.buildTextRowDom('base', t({ en: 'Base', zh: '基准' }));
    const sessionRow = this.canMove ? this.buildSessionRowDom() : undefined;
    card.append(nameRow.row, baseRow.row, ...(sessionRow === undefined ? [] : [sessionRow.row]));

    const cardWrap = new Box();
    cardWrap.append(
      card,
      singleLine(` ${t(TITLE)} `, {
        position: 'absolute',
        top: 0,
        left: 2,
        color: themeColor('primary'),
        bold: true,
        userSelect: 'none',
      }),
    );
    const hint = new KeyHints('textMuted', { paddingLeft: 1, flexShrink: 0 });
    const status = multiLine('');
    const root = scrollingFrame({});
    root.append(cardWrap, hint.element, indented(1, status));
    root.addEventListener(
      'pointermove',
      (event) => {
        if (event.buttons !== 0) this.armedSubmitChoice = undefined;
      },
      { capture: true },
    );
    bindPanelKeys(root, (data) => {
      if (!this.handleKey(data)) return false;
      this.syncDom(true);
      return true;
    });

    return {
      root,
      nameLabel: nameRow.label,
      syncNameHover: nameRow.syncHover,
      baseLabel: baseRow.label,
      syncBaseHover: baseRow.syncHover,
      sessionRow: sessionRow?.row,
      sessionLabel: sessionRow?.label,
      syncSessionHover: sessionRow?.syncLabelHover,
      movePill: sessionRow?.movePill,
      newPill: sessionRow?.newPill,
      hint,
      status,
    };
  }

  private buildTextRowDom(
    id: TextFieldId,
    labelText: string,
  ): {
    readonly row: Box;
    readonly label: TextBlock;
    readonly syncHover: () => void;
  } {
    const label = singleLine(padEndToWidth(labelText, this.labelWidth - LABEL_GAP), {
      flexShrink: 0,
      userSelect: 'none',
    });
    const syncHover = bindHoverBackground(label, () => this.isFocused && this.field !== id);
    label.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.armedSubmitChoice = undefined;
      this.field = id;
      this.syncDom(true);
    });
    const row = new Box();
    row.style.flexDirection = 'row';
    row.append(label, this.texts[id].element());
    return { row, label, syncHover };
  }

  private buildSessionRowDom(): {
    readonly row: Box;
    readonly label: TextBlock;
    readonly syncLabelHover: () => void;
    readonly movePill: PillDom;
    readonly newPill: PillDom;
  } {
    const row = new Box();
    row.style.flexDirection = 'row';
    row.focusable = true;
    const label = singleLine(padEndToWidth(t({ en: 'Session', zh: '会话' }), this.labelWidth), {
      flexShrink: 0,
      userSelect: 'none',
    });
    const syncLabelHover = bindHoverBackground(
      label,
      () => this.isFocused && this.field !== 'session',
    );
    label.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.armedSubmitChoice = undefined;
      this.field = 'session';
      this.syncDom(true);
    });
    row.addEventListener('focus', () => {
      this.field = 'session';
      this.syncDom(false);
    });
    const movePill = this.buildSessionPillDom('move', row);
    const gap = singleLine(OPTION_GAP, { flexShrink: 0, ...DECORATION });
    const newPill = this.buildSessionPillDom('new', row);
    row.append(label, movePill.element, gap, newPill.element);
    return { row, label, syncLabelHover, movePill, newPill };
  }

  private buildSessionPillDom(choice: WorktreeSessionAction, sessionRow: Box): PillDom {
    const element = singleLine('', { flexShrink: 0, userSelect: 'none' });
    let hovered = false;
    let pressed = false;
    const sync = (): void => {
      element.style.backgroundColor = pressed ? PRESS_BG : hovered ? HOVER_BG : undefined;
    };
    element.addEventListener('pointerenter', (event) => {
      if (event.buttons === 0) {
        hovered = true;
        sync();
      }
    });
    element.addEventListener('pointerleave', () => {
      hovered = false;
      pressed = false;
      sync();
    });
    element.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      pressed = true;
      sync();
      const wasArmed =
        this.isFocused && this.field === 'session' && this.sessionAction === choice;
      this.armedSubmitChoice = wasArmed ? choice : undefined;
      this.selectTarget('session', choice);
      if (sessionRow.isConnected && sessionRow.ownerDocument?.activeElement !== sessionRow) sessionRow.focus();
      this.syncDom(false);
    });
    element.addEventListener('pointerup', () => {
      pressed = false;
      sync();
    });
    element.addEventListener('click', (event) => {
      if (event.button !== 'left') return;
      const armed = this.armedSubmitChoice;
      this.armedSubmitChoice = undefined;
      if (armed === choice && !isSettlingClick(this.shownAt)) {
        this.submit();
      }
    });
    return { element, sync };
  }

  private syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;

    const styleLabel = (label: TextBlock, active: boolean): void => {
      Object.assign(label.style, {
        color: themeColor(active ? 'accent' : 'textDim'),
        bold: active,
      });
    };
    styleLabel(dom.nameLabel, this.field === 'name');
    styleLabel(dom.baseLabel, this.field === 'base');
    dom.syncNameHover();
    dom.syncBaseHover();

    if (
      dom.sessionRow !== undefined &&
      dom.sessionLabel !== undefined &&
      dom.movePill !== undefined &&
      dom.newPill !== undefined
    ) {
      const rowActive = this.field === 'session';
      styleLabel(dom.sessionLabel, rowActive);
      dom.syncSessionHover?.();
      this.stylePillDom(dom.movePill, 'move', t(MOVE_LABEL), rowActive);
      this.stylePillDom(dom.newPill, 'new', t(NEW_LABEL), rowActive);
    }

    dom.hint.text = t(this.field === 'session' ? SESSION_HINT : TEXT_HINT);
    showText(dom.status, this.error ?? t(HELP));
    dom.status.style.color = themeColor(this.error === undefined ? 'textMuted' : 'error');

    const focusTargets: { readonly element: Box | DomInput; readonly active: boolean }[] = [
      { element: this.texts.name.element(), active: this.field === 'name' },
      { element: this.texts.base.element(), active: this.field === 'base' },
    ];
    if (dom.sessionRow !== undefined) {
      focusTargets.push({ element: dom.sessionRow, active: this.field === 'session' });
    }
    syncControlFocus(focusTargets, moveFocus && this.isFocused);
  }

  private stylePillDom(
    pill: PillDom,
    choice: WorktreeSessionAction,
    text: string,
    rowActive: boolean,
  ): void {
    const selected = this.sessionAction === choice;
    showText(pill.element, selected ? activePillText(text) : text);
    Object.assign(pill.element.style, {
      color: themeColor(!selected ? 'textMuted' : rowActive ? 'accent' : 'text'),
      bold: selected && rowActive,
    });
    pill.sync();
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
