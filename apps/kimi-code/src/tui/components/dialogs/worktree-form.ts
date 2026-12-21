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

import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { fadeUnlessFocused, indented, showText, singleLine } from './dialog-elements';
import {
  bindHoverBackground,
  HOVER_BG,
  isCancelKeyEvent,
  PRESS_BG,
  syncControlFocus,
  tokenThemeColor,
} from './form-elements';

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

const TITLE = 'New worktree';
const TEXT_HINT = 'Tab next field · Enter create · Esc cancel';
const SESSION_HINT = '←→ choose · Tab next field · Enter create · Esc cancel';
const HELP = 'Leave Name empty for a generated name. Base takes a branch, tag, or commit.';
const BASE_FIELDS: readonly { readonly id: WorktreeFormField; readonly label: string }[] = [
  { id: 'name', label: 'Name' },
  { id: 'base', label: 'Base' },
];
const MOVE_FIELDS: readonly { readonly id: WorktreeFormField; readonly label: string }[] = [
  ...BASE_FIELDS,
  { id: 'session', label: 'Session' },
];
const PLACEHOLDERS: Record<TextFieldId, string> = { name: 'generated', base: 'HEAD' };
const BASE_LABEL_WIDTH = 6;
const MOVE_LABEL_WIDTH = 9;
const MOVE_LABEL = 'Move current';
const NEW_LABEL = 'Start new';
const OPTION_GAP = '  ';

function fieldInput(placeholder: string): Input {
  return new Input({ prompt: '', placeholder, placeholderStyle: (text) => currentTheme.fg('textMuted', text) });
}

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
  readonly nameInput: DomInput;
  readonly syncNameHover: () => void;
  readonly baseLabel: TextBlock;
  readonly baseInput: DomInput;
  readonly syncBaseHover: () => void;
  readonly sessionRow: Box | undefined;
  readonly sessionLabel: TextBlock | undefined;
  readonly syncSessionHover: (() => void) | undefined;
  readonly movePill: PillDom | undefined;
  readonly newPill: PillDom | undefined;
  readonly hint: TextBlock;
  readonly status: TextBlock;
}

export class WorktreeFormComponent implements Component, DomComponent, Focusable {
  private isFocused = false;
  private readonly shownAt = Date.now();
  private readonly inputs: Record<TextFieldId, Input> = {
    name: fieldInput(PLACEHOLDERS.name),
    base: fieldInput(PLACEHOLDERS.base),
  };
  private field: WorktreeFormField = 'name';
  private sessionAction: WorktreeSessionAction;
  private armedSubmitChoice: WorktreeSessionAction | undefined;
  private error: string | undefined;
  private dom: WorktreeFormDom | undefined;

  constructor(private readonly opts: WorktreeFormOptions) {
    if (opts.initialName !== undefined && opts.initialName.length > 0) {
      this.inputs.name.setValue(opts.initialName);
    }
    this.sessionAction = opts.canMoveSession === true ? 'move' : 'new';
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

  private get fields(): readonly { readonly id: WorktreeFormField; readonly label: string }[] {
    return this.canMove ? MOVE_FIELDS : BASE_FIELDS;
  }

  private get labelWidth(): number {
    return this.canMove ? MOVE_LABEL_WIDTH : BASE_LABEL_WIDTH;
  }

  showError(message: string, field?: WorktreeFormField): void {
    this.error = message;
    if (field !== undefined && this.fields.some((entry) => entry.id === field)) {
      this.field = field;
    }
    this.syncDom(true);
  }

  invalidate(): void {
    this.inputs.name.invalidate();
    this.inputs.base.invalidate();
    this.syncDom(false);
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl('c')) || matchesKey(data, Key.ctrl('d'))) {
      this.opts.onCancel();
      return;
    }
    if (matchesKey(data, Key.tab) || matchesKey(data, Key.down)) {
      this.stepField(1);
      this.syncDom(true);
      return;
    }
    if (matchesKey(data, Key.shift('tab')) || matchesKey(data, Key.up)) {
      this.stepField(-1);
      this.syncDom(true);
      return;
    }
    if (matchesKey(data, Key.enter)) {
      this.submit();
      return;
    }
    if (this.field === 'session') {
      if (
        matchesKey(data, Key.left) ||
        matchesKey(data, Key.right) ||
        printableChar(data) === ' '
      ) {
        this.toggleSessionAction();
        this.syncDom(false);
      }
      return;
    }
    this.error = undefined;
    this.inputs[this.field].handleInput(data);
    if (this.dom !== undefined) {
      if (this.dom.nameInput.value !== this.inputs.name.getValue()) {
        this.dom.nameInput.value = this.inputs.name.getValue();
      }
      if (this.dom.baseInput.value !== this.inputs.base.getValue()) {
        this.dom.baseInput.value = this.inputs.base.getValue();
      }
    }
    this.syncDom(false);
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
      const root = new Box();
      const cardWrap = new Box();
      const card = new Box();
      Object.assign(card.style, {
        borderStyle: 'rounded',
        borderColor: themeColor('primary'),
        paddingLeft: 1,
        paddingRight: 1,
      });
      const titleBadge = singleLine(` ${TITLE} `, {
        position: 'absolute',
        top: 0,
        left: 2,
        color: themeColor('primary'),
        bold: true,
        userSelect: 'none',
      });

      const nameRow = this.buildTextRowDom('name', 'Name');
      const baseRow = this.buildTextRowDom('base', 'Base');
      card.append(nameRow.row, baseRow.row);

      let sessionRow: Box | undefined;
      let sessionLabel: TextBlock | undefined;
      let syncSessionHover: (() => void) | undefined;
      let movePill: PillDom | undefined;
      let newPill: PillDom | undefined;
      if (this.canMove) {
        const built = this.buildSessionRowDom();
        sessionRow = built.row;
        sessionLabel = built.label;
        syncSessionHover = built.syncLabelHover;
        movePill = built.movePill;
        newPill = built.newPill;
        card.append(sessionRow);
      }

      cardWrap.append(card, titleBadge);

      const hint = singleLine('', { color: themeColor('textDim'), userSelect: 'none' });
      const status = new TextBlock('');
      root.append(cardWrap, indented(1, hint), indented(1, status));

      root.addEventListener(
        'pointermove',
        (event) => {
          if (event.buttons !== 0) this.armedSubmitChoice = undefined;
        },
        { capture: true },
      );

      root.addEventListener('keydown', (event) => {
        if (isCancelKeyEvent(event)) {
          event.preventDefault();
          this.opts.onCancel();
          return;
        }
        if (matchesKey(event.sequence, Key.tab) || matchesKey(event.sequence, Key.down)) {
          event.preventDefault();
          this.stepField(1);
          this.syncDom(true);
          return;
        }
        if (matchesKey(event.sequence, Key.shift('tab')) || matchesKey(event.sequence, Key.up)) {
          event.preventDefault();
          this.stepField(-1);
          this.syncDom(true);
          return;
        }
        if (matchesKey(event.sequence, Key.enter)) {
          event.preventDefault();
          this.submit();
          return;
        }
        if (
          this.field === 'session' &&
          (matchesKey(event.sequence, Key.left) ||
            matchesKey(event.sequence, Key.right) ||
            matchesKey(event.sequence, Key.space) ||
            printableChar(event.sequence) === ' ')
        ) {
          event.preventDefault();
          this.toggleSessionAction();
          this.syncDom(false);
        }
      });

      this.dom = {
        root,
        nameLabel: nameRow.label,
        nameInput: nameRow.control,
        syncNameHover: nameRow.syncHover,
        baseLabel: baseRow.label,
        baseInput: baseRow.control,
        syncBaseHover: baseRow.syncHover,
        sessionRow,
        sessionLabel,
        syncSessionHover,
        movePill,
        newPill,
        hint,
        status,
      };
      this.syncDom(false);
    }
    return this.dom.root;
  }

  private buildTextRowDom(
    id: TextFieldId,
    labelText: string,
  ): {
    readonly row: Box;
    readonly label: TextBlock;
    readonly control: DomInput;
    readonly syncHover: () => void;
  } {
    const label = singleLine(labelText.padEnd(this.labelWidth), {
      flexShrink: 0,
      userSelect: 'none',
    });
    const control = new DomInput();
    control.placeholder = PLACEHOLDERS[id];
    const initial = this.inputs[id].getValue();
    if (initial.length > 0) control.value = initial;
    Object.assign(control.style, {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 1,
      color: themeColor('text'),
      placeholderColor: themeColor('textDim'),
    });
    const syncHover = bindHoverBackground(label, () => this.isFocused && this.field !== id);
    label.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.armedSubmitChoice = undefined;
      this.field = id;
      this.syncDom(true);
    });
    control.addEventListener('focus', () => {
      this.armedSubmitChoice = undefined;
      this.field = id;
      this.syncDom(false);
    });
    control.addEventListener('input', () => {
      this.error = undefined;
      this.inputs[id].setValue(control.value);
      this.syncDom(false);
    });
    const row = new Box();
    row.style.flexDirection = 'row';
    row.append(label, control);
    return { row, label, control, syncHover };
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
    const label = singleLine('Session'.padEnd(this.labelWidth), {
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
    const gap = singleLine(OPTION_GAP, { flexShrink: 0, userSelect: 'none' });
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
      if (sessionRow.isConnected && !sessionRow.isFocused) sessionRow.focus();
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
    fadeUnlessFocused(dom.root, this.isFocused);

    const styleLabel = (label: TextBlock, active: boolean): void => {
      Object.assign(label.style, {
        color: tokenThemeColor(active ? 'accent' : 'textDim'),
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
      this.stylePillDom(dom.movePill, 'move', MOVE_LABEL, rowActive);
      this.stylePillDom(dom.newPill, 'new', NEW_LABEL, rowActive);
    }

    showText(dom.hint, this.field === 'session' ? SESSION_HINT : TEXT_HINT);
    showText(dom.status, this.error ?? HELP);
    dom.status.style.color = tokenThemeColor(this.error === undefined ? 'textDim' : 'error');

    const focusTargets: { readonly element: Box | DomInput; readonly active: boolean }[] = [
      { element: dom.nameInput, active: this.field === 'name' },
      { element: dom.baseInput, active: this.field === 'base' },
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
      color: tokenThemeColor(!selected ? 'textDim' : rowActive ? 'accent' : 'text'),
      bold: selected && rowActive,
    });
    pill.sync();
  }

  render(width: number): string[] {
    const border = (text: string): string => currentTheme.fg('primary', text);
    const innerWidth = Math.max(1, width - 4);
    const titleText = `─ ${TITLE} `;
    const hint = this.field === 'session' ? SESSION_HINT : TEXT_HINT;
    const lines = [
      border('╭') +
        border('─ ') +
        currentTheme.boldFg('primary', TITLE) +
        ' ' +
        border('─'.repeat(Math.max(0, width - 2 - visibleWidth(titleText))) + '╮'),
      ...this.fields.map((field) => {
        const content = this.renderField(field, innerWidth);
        return `${border('│')} ${content}${' '.repeat(Math.max(0, innerWidth - visibleWidth(content)))} ${border('│')}`;
      }),
      border(`╰${'─'.repeat(Math.max(0, width - 2))}╯`),
      currentTheme.fg('textMuted', ` ${hint}`),
      this.error === undefined ? currentTheme.fg('textMuted', ` ${HELP}`) : currentTheme.fg('error', ` ${this.error}`),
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
    const moveText = this.sessionAction === 'move' ? activePillText(MOVE_LABEL) : MOVE_LABEL;
    const newText = this.sessionAction === 'new' ? activePillText(NEW_LABEL) : NEW_LABEL;
    const moveEnd = start + moveText.length;
    const newStart = moveEnd + OPTION_GAP.length;
    const newEnd = newStart + newText.length;
    if (x >= start && x < moveEnd) return 'move';
    if (x >= newStart && x < newEnd) return 'new';
    return undefined;
  }

  private renderField(field: { readonly id: WorktreeFormField; readonly label: string }, width: number): string {
    const active = this.field === field.id;
    const padded = field.label.padEnd(this.labelWidth);
    const label = active ? currentTheme.boldFg('accent', padded) : currentTheme.fg('textDim', padded);
    if (field.id === 'session') {
      this.inputs.name.focused = false;
      this.inputs.base.focused = false;
      return label + this.renderSessionOptions(active);
    }
    const input = this.inputs[field.id];
    input.focused = this.isFocused && active;
    const valueWidth = Math.max(1, width - this.labelWidth);
    if (active) return label + (input.render(valueWidth)[0] ?? '');
    const value = input.getValue();
    return (
      label +
      (value === ''
        ? currentTheme.fg('textMuted', PLACEHOLDERS[field.id])
        : currentTheme.fg('text', truncateToWidth(value, valueWidth, '…')))
    );
  }

  private renderSessionOptions(rowActive: boolean): string {
    const renderChoice = (choice: WorktreeSessionAction, text: string): string => {
      if (this.sessionAction !== choice) return currentTheme.fg('textMuted', text);
      const pill = activePillText(text);
      return rowActive ? currentTheme.boldFg('accent', pill) : currentTheme.fg('text', pill);
    };
    return `${renderChoice('move', MOVE_LABEL)}${OPTION_GAP}${renderChoice('new', NEW_LABEL)}`;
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
    const raw =
      this.dom?.root.isConnected === true
        ? field === 'name'
          ? this.dom.nameInput.value
          : this.dom.baseInput.value
        : this.inputs[field].getValue();
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  }
}
