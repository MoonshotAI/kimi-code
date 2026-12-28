import {
  Key,
  matchesKey,
  CURSOR_MARKER,
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, ScrollView, Span, TextArea, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import type {
  GoalQueueMoveDirection,
  GoalQueueSnapshot,
  UpcomingGoal,
} from '#/tui/goal-queue-store';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { focusOnUnfocusedMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { moreBelowLabel, SearchableList } from '#/tui/utils/searchable-list';

import { DialogTitleRow } from './choice-picker';
import {
  ElementDialog,
  listView,
  ONE_ROW,
  PointerPressTracker,
  pointerSpan,
  revealRow,
  showChoice,
} from './dialog-elements';
import {
  isMultilineSubmitKey,
  renderFramedCard,
  SingleFieldCardDialog,
} from './form-elements';
import { HintRow, KeyHints } from './key-hints';
import { TextField, type LegacyTextInput } from './text-field';

const MAX_GOAL_OBJECTIVE_LENGTH = 4000;
const MAX_EDIT_INPUT_LINES = 8;
const ELLIPSIS = '…';
const BRACKET_PASTE_START = '\u001B[200~';
const BRACKET_PASTE_END = '\u001B[201~';
const SHIFT_ENTER_LEGACY = '\u001B\r';
const SHIFT_ENTER_CSI = '\u001B[13;2~';
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ANSI_CSI = /\u001B\[[0-?]*[ -/]*[@-~]/g;

export type GoalQueueManagerAction =
  | {
      readonly kind: 'move';
      readonly goalId: string;
      readonly direction: GoalQueueMoveDirection;
    }
  | { readonly kind: 'edit'; readonly goalId: string }
  | { readonly kind: 'delete'; readonly goalId: string };

export interface GoalQueueManagerOptions {
  readonly goals: readonly UpcomingGoal[];
  readonly selectedGoalId?: string;
  readonly pageSize?: number;
  readonly onAction: (
    action: GoalQueueManagerAction,
  ) => GoalQueueSnapshot | void | Promise<GoalQueueSnapshot | void>;
  readonly onCancel: () => void;
}

export type GoalQueueEditResult =
  | { readonly kind: 'save'; readonly goalId: string; readonly objective: string }
  | { readonly kind: 'cancel'; readonly goalId: string };

export interface GoalQueueEditDialogOptions {
  readonly goal: UpcomingGoal;
  readonly onDone: (result: GoalQueueEditResult) => void;
}

const NO_UPCOMING_GOALS: LocalizedText = { en: 'No upcoming goals.', zh: '还没有后续目标。' };
const MOVING_STATE: LocalizedText = { en: '  selected', zh: '  已选中' };

class GoalRow extends Box {
  readonly #pointer = pointerSpan();
  readonly #number = new Span();
  readonly #objective = new Span();
  readonly #text = new Span();
  readonly #state = new TextBlock(t(MOVING_STATE));
  #goal: UpcomingGoal | undefined;
  #index = 0;
  #selected = false;
  #moving = false;

  constructor(
    options: {
      goal?: UpcomingGoal;
      index?: number;
      selected?: boolean;
      moving?: boolean;
    } = {},
  ) {
    super();

    this.style.flexDirection = 'row';
    this.style.paddingRight = 1;
    this.#number.style.userSelect = 'none';
    this.#number.style.pointerEvents = 'none';
    this.#text.append(this.#number, this.#objective);
    const label = new TextBlock();
    label.style.textWrap = 'nowrap';
    label.style.textOverflow = 'ellipsis';
    label.append(this.#pointer, this.#text);
    this.#state.style.textWrap = 'nowrap';
    this.#state.style.textOverflow = 'ellipsis';
    this.#state.style.color = themeColor('success');
    this.#state.style.flexShrink = 0;
    this.#state.style.userSelect = 'none';
    this.append(label, this.#state);

    this.goal = options.goal;
    this.index = options.index ?? 0;
    this.selected = options.selected ?? false;
    this.moving = options.moving ?? false;
  }

  get goal(): UpcomingGoal | undefined {
    return this.#goal;
  }

  set goal(value: UpcomingGoal | undefined) {
    this.#goal = value;
    this.#objective.textContent = formatListObjective(value?.objective ?? '');
  }

  get index(): number {
    return this.#index;
  }

  set index(value: number) {
    this.#index = value;
    this.#number.textContent = `${String(value + 1)}. `;
  }

  get selected(): boolean {
    return this.#selected;
  }

  set selected(value: boolean) {
    this.#selected = value;
    showChoice(this.#pointer, this.#text, value);
  }

  get moving(): boolean {
    return this.#moving;
  }

  set moving(value: boolean) {
    this.#moving = value;
    this.#state.hidden = !value;
  }
}

class GoalQueueView extends ScrollView {
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1 });
  readonly #list = listView();
  readonly #more = new Box();
  readonly #moreNote = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });
  #rows: readonly GoalRow[] | undefined;

  constructor() {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    const moreGap = new Box();
    moreGap.style.height = 1;
    this.#more.append(moreGap, this.#moreNote.element);
    const topGap = new Box();
    topGap.style.height = 1;
    const bottomGap = new Box();
    bottomGap.style.height = 1;
    this.append(
      new DialogTitleRow({ title: t({ en: 'Upcoming goals', zh: '后续目标' }) }),
      this.#hint.element,
      topGap,
      this.#list,
      this.#more,
      bottomGap,
    );
  }

  get hint(): string {
    return this.#hint.text;
  }

  set hint(value: string) {
    this.#hint.text = value;
  }

  get rows(): readonly GoalRow[] | undefined {
    return this.#rows;
  }

  set rows(value: readonly GoalRow[] | undefined) {
    this.#rows = value;
    this.#list.replaceChildren(...(value?.length ? value : [createEmptyNote()]));
  }

  showGoalsBelow(count: number): void {
    this.#more.hidden = count <= 0;
    this.#moreNote.text = moreBelowLabel(count);
  }
}

function createEmptyNote(): Box {
  const note = new TextBlock(t(NO_UPCOMING_GOALS));
  note.style.textWrap = 'nowrap';
  note.style.textOverflow = 'ellipsis';
  note.style.color = themeColor('textMuted');
  const row = new Box();
  row.style.paddingLeft = 2;
  row.append(note);
  return row;
}

interface ManagerElements {
  readonly root: GoalQueueView;
  firstRow: number;
}

export class GoalQueueManagerComponent extends ElementDialog<ManagerElements> {
  private readonly opts: GoalQueueManagerOptions;
  private goals: readonly UpcomingGoal[];
  private list: SearchableList<UpcomingGoal>;
  private movingGoalId: string | undefined;
  private busy = false;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();

  constructor(opts: GoalQueueManagerOptions) {
    super();
    this.opts = opts;
    this.goals = opts.goals;
    this.list = this.createList(opts.selectedGoalId);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected !== true) return undefined;
    return this.focused ? undefined : focusOnUnfocusedMouse(event);
  }

  protected applyInput(data: string): void {
    if (this.busy) return;
    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }

    const selected = this.selectedGoal();
    const decoded = printableChar(data);
    if (matchesKey(data, Key.space) || decoded === ' ') {
      this.toggleMoving();
      return;
    }

    if ((decoded === 'e' || decoded === 'E') && selected !== undefined) {
      void this.opts.onAction({ kind: 'edit', goalId: selected.id });
      return;
    }

    if ((decoded === 'd' || decoded === 'D') && selected !== undefined) {
      void this.applyQueueAction({ kind: 'delete', goalId: selected.id });
      return;
    }

    if (this.movingGoalId !== undefined) {
      if (matchesKey(data, Key.up)) {
        void this.applyQueueAction({ kind: 'move', goalId: this.movingGoalId, direction: 'up' });
        return;
      }
      if (matchesKey(data, Key.down)) {
        void this.applyQueueAction({ kind: 'move', goalId: this.movingGoalId, direction: 'down' });
        return;
      }
    }

    if (this.list.handleKey(data)) return;
  }

  render(width: number): string[] {
    const view = this.list.view();
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', t({ en: ' Upcoming goals', zh: ' 后续目标' })),
      currentTheme.fg('textMuted', ` ${this.hint()}`),
      '',
    ];

    if (this.goals.length === 0) {
      lines.push(currentTheme.fg('textMuted', `  ${t(NO_UPCOMING_GOALS)}`));
    } else {
      for (let i = view.page.start; i < view.page.end; i++) {
        const goal = view.items[i];
        if (goal === undefined) continue;
        lines.push(this.renderGoal(goal, i, i === view.selectedIndex, width));
      }

      const below = view.items.length - view.page.end;
      if (below > 0) {
        lines.push('');
        lines.push(currentTheme.fg('textMuted', ` ${moreBelowLabel(below)}`));
      }
    }

    lines.push('');
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return lines.map((line) => truncateToWidth(line, width, ELLIPSIS));
  }

  private renderGoal(goal: UpcomingGoal, index: number, selected: boolean, width: number): string {
    const moving = goal.id === this.movingGoalId;
    const pointer = selected ? SELECT_POINTER : ' ';
    const prefix = currentTheme.fg(selected ? 'primary' : 'textDim', `  ${pointer} `);
    const labelPrefix = `${String(index + 1)}. `;
    const stateLabel = moving ? t(MOVING_STATE) : '';
    const labelWidth = visibleWidth(labelPrefix);
    const stateWidth = visibleWidth(stateLabel);
    const objectiveWidth = Math.max(1, width - 5 - labelWidth - stateWidth);
    const objective = truncateToWidth(
      formatListObjective(goal.objective),
      objectiveWidth,
      ELLIPSIS,
    );
    const textStyle = selected
      ? (text: string) => currentTheme.boldFg('primary', text)
      : (text: string) => currentTheme.fg('text', text);
    let line = prefix + textStyle(labelPrefix + objective);
    if (moving) line += currentTheme.fg('success', stateLabel);
    return line;
  }

  private hint(): string {
    return this.movingGoalId === undefined
      ? t({
          en: '↑↓ navigate · Space select · E edit · D delete · Esc cancel',
          zh: '↑↓ 移动 · Space 选中 · E 编辑 · D 删除 · Esc 取消',
        })
      : t({
          en: '↑↓ reorder · Space done · E edit · D delete · Esc cancel',
          zh: '↑↓ 调整顺序 · Space 完成 · E 编辑 · D 删除 · Esc 取消',
        });
  }

  private toggleMoving(): void {
    const selected = this.selectedGoal();
    this.movingGoalId = this.movingGoalId === selected?.id ? undefined : selected?.id;
  }

  protected createElements(): ManagerElements {
    const root = new GoalQueueView();
    this.press.watch(root);
    return { root, firstRow: 0 };
  }

  protected syncElements(elements: ManagerElements): void {
    const { root } = elements;
    const view = this.list.view();
    const { start, end } = view.page;
    const shown = view.items.slice(start, end);
    root.hint = this.hint();
    if (
      elements.firstRow !== start ||
      root.rows?.length !== shown.length ||
      root.rows.some((row, offset) => row.goal !== shown[offset])
    ) {
      elements.firstRow = start;
      root.rows = shown.map((goal, offset) => this.createRow(goal, start + offset));
    }
    root.rows?.forEach((row, offset) => {
      row.selected = start + offset === view.selectedIndex;
      row.moving = row.goal !== undefined && row.goal.id === this.movingGoalId;
    });
    revealRow(root.rows?.[view.selectedIndex - start]);
    root.showGoalsBelow(this.goals.length === 0 ? 0 : view.items.length - end);
  }

  private createRow(goal: UpcomingGoal, index: number): GoalRow {
    const row = new GoalRow({ goal, index });
    this.press.bind(row, {
      active: () => this.focused && !this.busy,
      selectOnHover: () => this.movingGoalId === undefined,
      shownAt: this.shownAt,
      select: () => {
        if (this.list.view().selectedIndex === index) return;
        this.list.moveTo(index);
        this.updateElements();
      },
      activate: () => {
        if (this.list.view().selectedIndex !== index) this.list.moveTo(index);
        this.toggleMoving();
        this.updateElements();
      },
    });
    return row;
  }

  private selectedGoal(): UpcomingGoal | undefined {
    return this.list.selected();
  }

  private async applyQueueAction(action: Exclude<GoalQueueManagerAction, { kind: 'edit' }>) {
    this.busy = true;
    try {
      const result = await this.opts.onAction(action);
      if (result !== undefined) {
        const selectedGoalId = action.kind === 'delete' ? undefined : action.goalId;
        this.goals = result.goals;
        if (!this.goals.some((goal) => goal.id === this.movingGoalId)) {
          this.movingGoalId = undefined;
        }
        this.list = this.createList(selectedGoalId ?? this.movingGoalId);
      }
    } finally {
      this.busy = false;
      this.invalidate();
      this.updateElements();
    }
  }

  private createList(selectedGoalId?: string): SearchableList<UpcomingGoal> {
    const initialIndex = this.goals.findIndex((goal) => goal.id === selectedGoalId);
    return new SearchableList({
      items: this.goals,
      toSearchText: (goal) => goal.objective,
      pageSize: this.opts.pageSize,
      initialIndex: initialIndex === -1 ? 0 : initialIndex,
      searchable: false,
    });
  }
}

const EDIT_GOAL_TITLE: LocalizedText = { en: 'Edit upcoming goal', zh: '编辑后续目标' };
const EDIT_GOAL_SUBTITLE: LocalizedText = {
  en: 'Update the queued objective.',
  zh: '修改排队中的目标内容。',
};
const EDIT_GOAL_FOOTER: LocalizedText = {
  en: 'Enter submit · Shift-Enter/Ctrl-J newline · Esc cancel',
  zh: 'Enter 提交 · Shift-Enter/Ctrl-J 换行 · Esc 取消',
};

export class GoalQueueEditDialogComponent extends SingleFieldCardDialog {
  protected override readonly field: TextField<TextArea, MultilineGoalInput>;
  private readonly opts: GoalQueueEditDialogOptions;
  private error: string | undefined;

  constructor(opts: GoalQueueEditDialogOptions) {
    super();
    this.opts = opts;
    this.field = new TextField(
      {
        element: () => this.createTextArea(),
        legacy: () => new MultilineGoalInput(() => this.submit()),
      },
      opts.goal.objective,
    );
  }

  get capturesViewportInput(): boolean {
    return this.dom?.root.isConnected === true;
  }

  protected override cardTitle(): string {
    return t(EDIT_GOAL_TITLE);
  }

  protected override cardFooter(): string {
    return t(EDIT_GOAL_FOOTER);
  }

  protected override cardSubtitleState(): { readonly lines: readonly string[]; readonly tone: ColorToken } {
    return {
      lines: [this.error ?? t(EDIT_GOAL_SUBTITLE)],
      tone: this.error === undefined ? 'textDim' : 'warning',
    };
  }

  protected override clearHint(): void {
    this.error = undefined;
  }

  protected override isSubmitKey(data: string): boolean {
    return isMultilineSubmitKey(data);
  }

  protected override cancel(): void {
    this.done = true;
    this.opts.onDone({ kind: 'cancel', goalId: this.opts.goal.id });
  }

  private createTextArea(): TextArea {
    const textArea = new TextArea();
    textArea.style.maxHeight = MAX_EDIT_INPUT_LINES;
    textArea.addEventListener('paste', (event) => {
      const cleaned = event.text.replaceAll(ANSI_CSI, '');
      if (cleaned === event.text) return;
      event.preventDefault();
      textArea.setRangeText(cleaned, undefined, undefined, 'end');
      this.clearHint();
      this.syncDom(false);
    });
    return textArea;
  }

  override render(width: number): string[] {
    const input = this.field.legacy();
    input.focused = this.isFocused && !this.done;
    return renderFramedCard(width, (innerWidth) => [
      truncateToWidth(currentTheme.boldFg('textStrong', t(EDIT_GOAL_TITLE)), innerWidth, ELLIPSIS),
      '',
      truncateToWidth(
        currentTheme.fg(
          this.error === undefined ? 'textDim' : 'warning',
          this.error ?? t(EDIT_GOAL_SUBTITLE),
        ),
        innerWidth,
        ELLIPSIS,
      ),
      '',
      ...input.render(innerWidth),
      '',
      truncateToWidth(currentTheme.fg('textDim', t(EDIT_GOAL_FOOTER)), innerWidth, ELLIPSIS),
    ]);
  }

  protected override submit(): void {
    const objective = this.field.value.trim();
    if (objective.length === 0) {
      this.error = t({ en: 'Goal objective cannot be empty.', zh: '目标内容不能为空。' });
      return;
    }
    if (objective.length > MAX_GOAL_OBJECTIVE_LENGTH) {
      this.error = t({
        en: `Goal objective cannot exceed ${MAX_GOAL_OBJECTIVE_LENGTH} characters; put long content in a file and reference the file path.`,
        zh: `目标内容不能超过 ${MAX_GOAL_OBJECTIVE_LENGTH} 个字符。把长内容放进文件，再引用文件路径。`,
      });
      return;
    }
    this.opts.onDone({ kind: 'save', goalId: this.opts.goal.id, objective });
  }
}

class MultilineGoalInput implements LegacyTextInput {
  focused = false;

  private value = '';
  private cursor = 0;
  private pasteBuffer: string | undefined;

  constructor(private readonly onSubmit: () => void) {}

  getValue(): string {
    return this.value;
  }

  setValue(value: string): void {
    this.value = normalizeNewlines(value);
    this.cursor = this.value.length;
  }

  handleInput(data: string): void {
    if (this.handleBracketedPaste(data)) return;

    if (isNewlineInput(data)) {
      this.insert('\n');
      return;
    }

    if (matchesKey(data, Key.enter) || matchesKey(data, Key.return)) {
      this.onSubmit();
      return;
    }

    if (matchesKey(data, Key.backspace)) {
      this.deleteBeforeCursor();
      return;
    }

    if (matchesKey(data, Key.delete)) {
      this.deleteAfterCursor();
      return;
    }

    if (matchesKey(data, Key.left)) {
      this.cursor = previousGraphemeStart(this.value, this.cursor);
      return;
    }

    if (matchesKey(data, Key.right)) {
      this.cursor = nextGraphemeEnd(this.value, this.cursor);
      return;
    }

    if (matchesKey(data, Key.up)) {
      this.moveVertical(-1);
      return;
    }

    if (matchesKey(data, Key.down)) {
      this.moveVertical(1);
      return;
    }

    if (matchesKey(data, Key.home) || matchesKey(data, Key.ctrl('a'))) {
      this.cursor = this.currentLineStart();
      return;
    }

    if (matchesKey(data, Key.end) || matchesKey(data, Key.ctrl('e'))) {
      this.cursor = this.currentLineEnd();
      return;
    }

    const decoded = printableChar(data);
    if (isPrintableText(decoded)) {
      this.insert(decoded);
    }
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(4, width);
    const logicalLines = this.value.split('\n');
    const cursor = this.cursorLocation();
    const range = visibleLineRange(logicalLines.length, cursor.line);
    const rendered: string[] = [];

    if (range.start > 0) {
      rendered.push(
        padInputLine(
          t({
            en: `  ${ELLIPSIS} ${String(range.start)} previous`,
            zh: `  ${ELLIPSIS} 前面还有 ${String(range.start)} 行`,
          }),
          safeWidth,
        ),
      );
    }

    for (let lineIndex = range.start; lineIndex < range.end; lineIndex++) {
      const line = logicalLines[lineIndex] ?? '';
      const prefix = lineIndex === 0 ? '> ' : '  ';
      rendered.push(
        lineIndex === cursor.line
          ? renderCursorLine(line, cursor.column, prefix, safeWidth, this.focused)
          : renderTextLine(line, prefix, safeWidth),
      );
    }

    const remaining = logicalLines.length - range.end;
    if (remaining > 0) {
      rendered.push(
        padInputLine(
          t({
            en: `  ${ELLIPSIS} ${String(remaining)} more`,
            zh: `  ${ELLIPSIS} 还有 ${String(remaining)} 行`,
          }),
          safeWidth,
        ),
      );
    }

    return rendered;
  }

  private insert(text: string): void {
    const normalized = normalizeNewlines(text);
    this.value =
      this.value.slice(0, this.cursor) + normalized + this.value.slice(this.cursor);
    this.cursor += normalized.length;
  }

  private deleteBeforeCursor(): void {
    if (this.cursor === 0) return;
    const start = previousGraphemeStart(this.value, this.cursor);
    this.value = this.value.slice(0, start) + this.value.slice(this.cursor);
    this.cursor = start;
  }

  private deleteAfterCursor(): void {
    if (this.cursor >= this.value.length) return;
    const end = nextGraphemeEnd(this.value, this.cursor);
    this.value = this.value.slice(0, this.cursor) + this.value.slice(end);
  }

  private moveVertical(delta: -1 | 1): void {
    const starts = lineStarts(this.value);
    const location = this.cursorLocation(starts);
    const targetLine = location.line + delta;
    if (targetLine < 0 || targetLine >= starts.length) return;

    const targetStart = starts[targetLine] ?? 0;
    const targetEnd = lineEndForStart(this.value, starts, targetLine);
    this.cursor = Math.min(targetStart + location.column, targetEnd);
  }

  private currentLineStart(): number {
    return this.value.lastIndexOf('\n', Math.max(0, this.cursor - 1)) + 1;
  }

  private currentLineEnd(): number {
    return lineEndAt(this.value, this.cursor);
  }

  private cursorLocation(starts = lineStarts(this.value)): { line: number; column: number } {
    let line = 0;
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i] ?? 0;
      if (start > this.cursor) break;
      line = i;
    }
    const lineStart = starts[line] ?? 0;
    return { line, column: this.cursor - lineStart };
  }

  private handleBracketedPaste(data: string): boolean {
    if (this.pasteBuffer !== undefined) {
      this.appendPasteChunk(data);
      return true;
    }

    const start = data.indexOf(BRACKET_PASTE_START);
    if (start === -1) return false;

    this.pasteBuffer = '';
    const before = data.slice(0, start);
    if (isPrintableText(before)) this.insert(before);
    this.appendPasteChunk(data.slice(start + BRACKET_PASTE_START.length));
    return true;
  }

  private appendPasteChunk(data: string): void {
    if (this.pasteBuffer === undefined) return;

    this.pasteBuffer += data;
    const end = this.pasteBuffer.indexOf(BRACKET_PASTE_END);
    if (end === -1) return;

    const pasted = this.pasteBuffer.slice(0, end);
    const remaining = this.pasteBuffer.slice(end + BRACKET_PASTE_END.length);
    this.pasteBuffer = undefined;
    this.insert(sanitizePastedText(pasted));
    if (remaining.length > 0) this.handleInput(remaining);
  }
}

function isNewlineInput(data: string): boolean {
  return (
    data === '\n' ||
    data === SHIFT_ENTER_LEGACY ||
    data === SHIFT_ENTER_CSI ||
    matchesKey(data, Key.ctrl('j'))
  );
}

function normalizeNewlines(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

function formatListObjective(objective: string): string {
  return objective.replaceAll(/\s+/g, ' ').trim();
}

function sanitizePastedText(text: string): string {
  const normalized = normalizeNewlines(text).replaceAll(ANSI_CSI, '');
  let out = '';
  for (let i = 0; i < normalized.length;) {
    const code = normalized.codePointAt(i);
    if (code === undefined) break;
    const char = String.fromCodePoint(code);
    if (char === '\n' || isPrintableText(char)) {
      out += char;
    }
    i += code > 0xffff ? 2 : 1;
  }
  return out;
}

function isPrintableText(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length;) {
    const code = text.codePointAt(i);
    if (code === undefined) return false;
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return false;
    i += code > 0xffff ? 2 : 1;
  }
  return true;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

function lineEndAt(text: string, offset: number): number {
  const end = text.indexOf('\n', offset);
  return end === -1 ? text.length : end;
}

function lineEndForStart(text: string, starts: readonly number[], line: number): number {
  const nextStart = starts[line + 1];
  return nextStart === undefined ? text.length : nextStart - 1;
}

function previousGraphemeStart(text: string, offset: number): number {
  if (offset <= 0) return 0;
  let previous = 0;
  for (const segment of SEGMENTER.segment(text.slice(0, offset))) {
    previous = segment.index;
  }
  return previous;
}

function nextGraphemeEnd(text: string, offset: number): number {
  if (offset >= text.length) return text.length;
  const segment = SEGMENTER.segment(text.slice(offset))[Symbol.iterator]().next().value;
  return segment === undefined ? text.length : offset + segment.segment.length;
}

function visibleLineRange(totalLines: number, cursorLine: number): { start: number; end: number } {
  if (totalLines <= MAX_EDIT_INPUT_LINES) return { start: 0, end: totalLines };

  const half = Math.floor(MAX_EDIT_INPUT_LINES / 2);
  const start = Math.min(
    Math.max(0, cursorLine - half),
    Math.max(0, totalLines - MAX_EDIT_INPUT_LINES),
  );
  return { start, end: start + MAX_EDIT_INPUT_LINES };
}

function renderTextLine(line: string, prefix: string, width: number): string {
  const prefixWidth = visibleWidth(prefix);
  const textWidth = Math.max(1, width - prefixWidth);
  const text = truncateToWidth(line, textWidth, ELLIPSIS);
  return padInputLine(prefix + text, width);
}

function renderCursorLine(
  line: string,
  column: number,
  prefix: string,
  width: number,
  focused: boolean,
): string {
  const prefixWidth = visibleWidth(prefix);
  const textWidth = Math.max(1, width - prefixWidth);
  const cursorEnd = nextGraphemeEnd(line, column);
  const before = line.slice(0, column);
  const cursorText = line.slice(column, cursorEnd) || ' ';
  const after = line.slice(cursorEnd);
  const cursorWidth = Math.max(1, visibleWidth(cursorText));
  const beforeWidth = Math.max(0, textWidth - cursorWidth);
  const beforeView = takeEndByWidth(before, beforeWidth);
  const afterView = takeStartByWidth(
    after,
    Math.max(0, textWidth - visibleWidth(beforeView) - cursorWidth),
  );
  const marker = focused ? CURSOR_MARKER : '';
  return padInputLine(
    prefix + beforeView + marker + chalk.inverse(cursorText) + afterView,
    width,
  );
}

function takeStartByWidth(text: string, width: number): string {
  let out = '';
  let used = 0;
  for (const segment of SEGMENTER.segment(text)) {
    const segmentWidth = visibleWidth(segment.segment);
    if (used + segmentWidth > width) break;
    out += segment.segment;
    used += segmentWidth;
  }
  return out;
}

function takeEndByWidth(text: string, width: number): string {
  let out = '';
  let used = 0;
  const segments = [...SEGMENTER.segment(text)];
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i];
    if (segment === undefined) continue;
    const segmentWidth = visibleWidth(segment.segment);
    if (used + segmentWidth > width) break;
    out = segment.segment + out;
    used += segmentWidth;
  }
  return out;
}

function padInputLine(line: string, width: number): string {
  return line + ' '.repeat(Math.max(0, width - visibleWidth(line)));
}
