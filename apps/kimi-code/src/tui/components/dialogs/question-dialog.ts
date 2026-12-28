import {
  matchesKey,
  Key,
  decodeKittyPrintable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  Input as DomInput,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import type { DockLayout, DockPart } from '#/tui/components/chrome/dock-section';
import { t, type LocalizedText } from '#/tui/i18n';
import type {
  PendingQuestion,
  QuestionPanelResponse,
  QuestionSubmissionMethod,
} from '#/tui/reverse-rpc/types';
import { currentTheme, type ColorToken } from '#/tui/theme';
import {
  focusOnUnfocusedMouse,
  handleSegmentedMouse,
  handleSelectableListMouse,
  type MouseColRegion,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import { layoutStyledTabStrip } from '#/tui/utils/tab-strip';
import { padEndToWidth } from '#/tui/utils/text-width';

import { fadeUnlessFocused, ONE_ROW, PointerPressTracker, showText, textRows } from './dialog-elements';
import { HintRow, KeyHints } from './key-hints';
import {
  bindPanelKeys,
  DockInputSection,
  DomTabStrip,
  handleDockKey,
  HOVER_BG,
  laidOutWidth,
  syncControlFocus,
  type TabStripItem,
} from './form-elements';
import { legacyInput, TextField } from './text-field';

const NUMBER_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const MAX_BODY_LINES = 12;
const DEFAULT_OTHER_LABEL: LocalizedText = { en: 'Other', zh: '其他' };
const NOT_ANSWERED_LABEL: LocalizedText = { en: 'Not answered', zh: '未回答' };
const ANSWER_GUIDE: LocalizedText = {
  en: 'Type your answer, then press Enter to save.',
  zh: '输入你的回答，按 Enter 保存。',
};
const REVIEW_TITLE: LocalizedText = {
  en: 'Review your answer before submit',
  zh: '提交前确认你的回答',
};
const SUBMIT_PROMPT: LocalizedText = { en: 'Ready to submit your answers?', zh: '提交这些回答？' };
const UNANSWERED_WARNING: LocalizedText = {
  en: 'Some questions are still unanswered.',
  zh: '还有问题没有回答。',
};
const SUBMIT_ACTIONS: readonly LocalizedText[] = [
  { en: 'Submit', zh: '提交' },
  { en: 'Cancel', zh: '取消' },
];
const QUESTION_PREFIX_WIDTH = 5;

export interface QuestionDialogOptions {
  readonly layout?: DockLayout;
  readonly isTerminalFocused?: () => boolean;
  readonly onFocusUpdates?: () => boolean;
}

interface DisplayOption {
  readonly label: string;
  readonly description?: string;
  readonly kind: 'preset' | 'other';
}

function appendWrapped(
  lines: string[],
  firstPrefix: string,
  continuationPrefix: string,
  content: string,
  width: number,
  tone?: (text: string) => string,
): void {
  const prefixWidth = Math.max(visibleWidth(firstPrefix), visibleWidth(continuationPrefix));
  const contentWidth = Math.max(1, width - prefixWidth);
  const wrapped = wrapTextWithAnsi(content, contentWidth);
  const styleLine = tone ?? ((text: string) => text);
  if (wrapped.length === 0) {
    lines.push(styleLine(firstPrefix));
    return;
  }
  lines.push(styleLine(`${firstPrefix}${wrapped[0] ?? ''}`));
  for (let i = 1; i < wrapped.length; i++) {
    lines.push(styleLine(`${continuationPrefix}${wrapped[i] ?? ''}`));
  }
}

function createGap(): Box {
  const gap = new Box();
  gap.style.height = 1;
  return gap;
}

interface PrefixedRowOptions {
  prefix?: string;
  text?: string;
  prefixTone?: ColorToken;
  textTone?: ColorToken;
  bold?: boolean;
}

class PrefixedRow extends Box {
  readonly #prefix = new TextBlock();
  readonly #text = new TextBlock();
  #prefixTone: ColorToken = 'text';
  #textTone: ColorToken = 'text';
  #bold = false;

  constructor(options: PrefixedRowOptions = {}) {
    super();

    this.style.flexDirection = 'row';
    this.#prefix.style.textWrap = 'nowrap';
    this.#prefix.style.textOverflow = 'ellipsis';
    this.#prefix.style.flexShrink = 0;
    this.#prefix.style.userSelect = 'none';
    this.#prefix.style.pointerEvents = 'none';
    this.#text.style.flexGrow = 1;
    this.#text.style.flexBasis = 0;
    this.append(this.#prefix, this.#text);
    this.prefix = options.prefix ?? '';
    this.text = options.text ?? '';
    this.prefixTone = options.prefixTone ?? 'text';
    this.textTone = options.textTone ?? 'text';
    this.bold = options.bold ?? false;
  }

  get prefix(): string {
    return this.#prefix.textContent;
  }

  set prefix(value: string) {
    showText(this.#prefix, value);
  }

  get text(): string {
    return this.#text.textContent;
  }

  set text(value: string) {
    showText(this.#text, value);
  }

  get prefixTone(): ColorToken {
    return this.#prefixTone;
  }

  set prefixTone(value: ColorToken) {
    this.#prefixTone = value;
    this.#prefix.style.color = themeColor(value);
  }

  get textTone(): ColorToken {
    return this.#textTone;
  }

  set textTone(value: ColorToken) {
    this.#textTone = value;
    this.#text.style.color = themeColor(value);
  }

  get bold(): boolean {
    return this.#bold;
  }

  set bold(value: boolean) {
    this.#bold = value;
    this.#prefix.style.bold = value;
    this.#text.style.bold = value;
  }
}

function insetText(left: number, text: string, tone: ColorToken): Box {
  const block = new TextBlock(text);
  block.style.color = themeColor(tone);
  const row = new Box();
  row.style.paddingLeft = left;
  row.append(block);
  return row;
}

function insetTitle(text: string, tone: ColorToken): Box {
  const title = new TextBlock(text);
  title.style.textWrap = 'nowrap';
  title.style.textOverflow = 'ellipsis';
  title.style.color = themeColor(tone);
  title.style.bold = true;
  const row = new Box();
  row.style.paddingLeft = 1;
  row.append(title);
  return row;
}

function questionRow(prefix: string, prefixTone: ColorToken, text: string, tone: ColorToken): Box {
  return new PrefixedRow({ prefix, text, prefixTone, textTone: tone });
}

function dimHint(text = ''): HintRow {
  return new HintRow({ ...ONE_ROW, color: themeColor('textDim') }, { paddingLeft: 3 }, text);
}

function submitActionText(index: number, isCursor: boolean): string {
  const action = SUBMIT_ACTIONS[index];
  return `  ${isCursor ? '→' : ' '} [${String(index + 1)}] ${action === undefined ? '' : t(action)}`;
}

function answerPrefix(label: string): string {
  return t({ en: `${label}: `, zh: `${label}：` });
}

function answerGap(): number {
  const prefix = answerPrefix('');
  return prefix.length - prefix.trimEnd().length;
}

interface OptionLook {
  readonly prefix: string;
  readonly tone: ColorToken;
  readonly bold: boolean;
}

function paintOption({ tone, bold }: OptionLook, text: string): string {
  return bold ? currentTheme.boldFg(tone, text) : currentTheme.fg(tone, text);
}

class OtherAnswerRow extends Box {
  readonly #prefix = new TextBlock();
  #answerControl: DomInput | undefined;

  constructor(options: { answerControl?: DomInput } = {}) {
    super();
    this.style.flexDirection = 'row';
    this.#prefix.style.textWrap = 'nowrap';
    this.#prefix.style.textOverflow = 'ellipsis';
    this.#prefix.style.flexShrink = 0;
    this.#prefix.style.userSelect = 'none';
    this.addEventListener('pointerdown', (event) => {
      if (
        event.button === 'left' &&
        this.#answerControl !== undefined &&
        event.target !== this.#answerControl
      ) {
        this.#answerControl.focus();
      }
    });
    this.append(this.#prefix);
    this.answerControl = options.answerControl;
  }

  get answerControl(): DomInput | undefined {
    return this.#answerControl;
  }

  set answerControl(value: DomInput | undefined) {
    this.#answerControl = value;
    this.replaceChildren(...(value === undefined ? [this.#prefix] : [this.#prefix, value]));
  }

  show(prefix: string, { tone, bold }: OptionLook): void {
    showText(this.#prefix, prefix);
    this.#prefix.style.color = themeColor(tone);
    this.#prefix.style.bold = bold;
  }
}

const DEFAULT_DISPLAY_OPTION: DisplayOption = { kind: 'preset', label: '' };

class QuestionOptionRow extends Box {
  readonly #normalBox = new Box();
  readonly #choice = new PrefixedRow();
  #option: DisplayOption = DEFAULT_DISPLAY_OPTION;
  #answerControl: DomInput | undefined;
  #editRow: OtherAnswerRow | undefined;

  constructor(options: { option?: DisplayOption; answerControl?: DomInput } = {}) {
    super();
    this.#answerControl = options.answerControl;
    this.option = options.option ?? DEFAULT_DISPLAY_OPTION;
  }

  get normalBox(): Box {
    return this.#normalBox;
  }

  get editRow(): OtherAnswerRow | undefined {
    return this.#editRow;
  }

  get option(): DisplayOption {
    return this.#option;
  }

  set option(value: DisplayOption) {
    this.#option = value;
    this.#rebuild();
  }

  get answerControl(): DomInput | undefined {
    return this.#answerControl;
  }

  set answerControl(value: DomInput | undefined) {
    this.#answerControl = value;
    if (this.#editRow !== undefined) this.#editRow.answerControl = value;
  }

  show(look: OptionLook, label: string, editing: boolean, hoverable: boolean): void {
    this.#normalBox.hidden = editing;
    this.#normalBox.style['&:hover'] = hoverable ? { backgroundColor: HOVER_BG } : undefined;
    this.#choice.prefix = look.prefix;
    this.#choice.text = label;
    this.#choice.prefixTone = look.tone;
    this.#choice.textTone = look.tone;
    this.#choice.bold = look.bold;
    if (this.#editRow === undefined) return;
    this.#editRow.hidden = !editing;
    this.#editRow.show(`${look.prefix}${answerPrefix(this.#option.label).trimEnd()}`, look);
  }

  #rebuild(): void {
    this.#normalBox.replaceChildren(
      this.#choice,
      ...(this.#option.description !== undefined && this.#option.description.length > 0
        ? [insetText(8, this.#option.description, 'textDim')]
        : []),
    );
    if (this.#option.kind === 'other') {
      this.#editRow = new OtherAnswerRow({ answerControl: this.#answerControl });
      this.replaceChildren(this.#normalBox, this.#editRow);
    } else {
      this.#editRow = undefined;
      this.replaceChildren(this.#normalBox);
    }
  }
}

class QuestionView extends Box {
  readonly kind = 'question';
  readonly #questionRow = new PrefixedRow({
    prefix: ' ? ',
    prefixTone: 'primary',
    textTone: 'primary',
  });
  readonly #guide = insetText(3, t(ANSWER_GUIDE), 'textDim');
  readonly #bodyBox = new Box();
  readonly #optionsBox = new Box();
  readonly #range = dimHint();
  #questionIdx = 0;
  #body: readonly Box[] = [];
  #options: readonly QuestionOptionRow[] = [];

  constructor(
    options: {
      questionIdx?: number;
      question?: string;
      body?: readonly Box[];
      options?: readonly QuestionOptionRow[];
    } = {},
  ) {
    super();
    this.append(
      this.#questionRow,
      this.#guide,
      this.#bodyBox,
      createGap(),
      this.#optionsBox,
      this.#range.element,
    );
    this.questionIdx = options.questionIdx ?? 0;
    this.question = options.question ?? '';
    this.body = options.body ?? [];
    this.options = options.options ?? [];
  }

  get questionIdx(): number {
    return this.#questionIdx;
  }

  set questionIdx(value: number) {
    this.#questionIdx = value;
  }

  get question(): string {
    return this.#questionRow.text;
  }

  set question(value: string) {
    this.#questionRow.text = value;
  }

  get body(): readonly Box[] {
    return this.#body;
  }

  set body(value: readonly Box[]) {
    this.#body = value;
    this.#bodyBox.replaceChildren(...value);
  }

  get options(): readonly QuestionOptionRow[] {
    return this.#options;
  }

  set options(value: readonly QuestionOptionRow[]) {
    this.#options = value;
    this.#optionsBox.replaceChildren(...value);
  }

  show(start: number, end: number, editing: boolean): void {
    const { length } = this.#options;
    this.#guide.hidden = !editing;
    this.#range.element.hidden = end - start === length;
    this.#range.text = t({
      en: `showing ${String(start + 1)}-${String(end)} of ${String(length)}`,
      zh: `第 ${String(start + 1)}-${String(end)} 项，共 ${String(length)} 项`,
    });
    for (const [index, option] of this.#options.entries()) {
      option.hidden = index < start || index >= end;
    }
  }
}

class SubmitActionRow extends Box {
  readonly #line = new TextBlock();
  #index = 0;
  #isCursor = false;

  constructor(options: { index?: number } = {}) {
    super();
    this.style.userSelect = 'none';
    this.#line.style.textWrap = 'nowrap';
    this.#line.style.textOverflow = 'ellipsis';
    this.append(this.#line);
    this.index = options.index ?? 0;
  }

  get index(): number {
    return this.#index;
  }

  set index(value: number) {
    this.#index = value;
    showText(this.#line, submitActionText(value, this.#isCursor));
  }

  show(isCursor: boolean, hoverable: boolean): void {
    this.#isCursor = isCursor;
    showText(this.#line, submitActionText(this.#index, isCursor));
    this.#line.style.color = themeColor(isCursor ? 'primary' : 'textDim');
    this.style['&:hover'] = hoverable ? { backgroundColor: HOVER_BG } : undefined;
  }
}

class SubmitView extends Box {
  readonly kind = 'submit';
  readonly #title = insetTitle(t(REVIEW_TITLE), 'text');
  readonly #warning = insetText(2, t(UNANSWERED_WARNING), 'warning');
  readonly #qaBox = new Box();
  readonly #actionsBox = new Box();
  #questions: readonly string[] = [];
  #answers: PrefixedRow[] = [];
  #actions: readonly SubmitActionRow[] = [];

  constructor(
    options: {
      questions?: readonly string[];
      actions?: readonly SubmitActionRow[];
    } = {},
  ) {
    super();

    this.#title.style.userSelect = 'none';
    this.append(
      this.#title,
      this.#warning,
      createGap(),
      this.#qaBox,
      createGap(),
      insetText(1, t(SUBMIT_PROMPT), 'text'),
      createGap(),
      this.#actionsBox,
    );
    this.questions = options.questions ?? [];
    this.actions = options.actions ?? [];
  }

  get questions(): readonly string[] {
    return this.#questions;
  }

  set questions(value: readonly string[]) {
    this.#questions = value;
    const prefix = padEndToWidth(t({ en: '  Q', zh: '  问' }), QUESTION_PREFIX_WIDTH);
    this.#answers = value.map(() => new PrefixedRow());
    this.#qaBox.replaceChildren(
      ...this.#answers.flatMap((answer, index) => [
        questionRow(prefix, 'textDim', value[index] ?? '', 'text'),
        answer,
      ]),
    );
  }

  get actions(): readonly SubmitActionRow[] {
    return this.#actions;
  }

  set actions(value: readonly SubmitActionRow[]) {
    this.#actions = value;
    this.#actionsBox.replaceChildren(...value);
  }

  show(answers: readonly (string | undefined)[]): void {
    this.#warning.hidden = answers.every((answer) => answer !== undefined);
    for (const [index, row] of this.#answers.entries()) {
      const answer = answers[index];
      row.style.userSelect = answer === undefined ? 'none' : undefined;
      row.prefix = '  →  ';
      row.text = answer ?? t(NOT_ANSWERED_LABEL);
      row.prefixTone = answer === undefined ? 'textDim' : 'primary';
      row.textTone = answer === undefined ? 'textDim' : 'text';
    }
  }
}

interface QuestionDomElements {
  readonly head: Box;
  readonly tabs: DomTabStrip;
  readonly body: Box;
  readonly foot: Box;
  readonly hint: KeyHints;
  view: QuestionView | SubmitView | undefined;
  laidOutHeadWidth: number;
  laidOutBodyWidth: number;
  lastTerminalFocused: boolean;
}

export class QuestionDialogComponent extends DockInputSection<QuestionDomElements> {
  private readonly request: PendingQuestion;
  private readonly onAnswer: (response: QuestionPanelResponse) => void;
  private readonly maxVisibleOptions: number;
  private readonly otherAnswer = new TextField({
    element: () => {
      const input = new DomInput();
      input.style.flexGrow = 1;
      input.style.flexBasis = 0;
      input.style.minWidth = 3;
      input.style.paddingLeft = answerGap();
      input.style.color = themeColor('text');
      return input;
    },
    legacy: () => legacyInput(() => this.commitOtherAnswer(), { prompt: '' }),
  });
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();

  private currentTab = 0;
  private submitActionIdx = 0;
  private editingOther = false;
  private pendingEnsureCursor = false;
  private pendingEnsureSubmit = false;
  private lastAnswerMethod: QuestionSubmissionMethod | undefined;

  private readonly cursors: number[];
  private readonly singleSelections: (number | undefined)[];
  private readonly multiSelections: Set<number>[];
  private readonly otherDrafts: string[];
  private readonly committedOtherValues: (string | undefined)[];
  private readonly answers: (string | undefined)[];

  private readonly onToggleToolOutput: (() => void) | undefined;
  private readonly isTerminalFocused: () => boolean;
  private readonly onFocusUpdates: (() => boolean) | undefined;

  private tabRow = -1;
  private tabRegions: readonly MouseColRegion[] = [];
  private optionRegions: readonly MouseRowRegion[] = [];
  private submitActionRegions: readonly MouseRowRegion[] = [];
  private editingOtherRow = -1;
  private editingOtherPrefixWidth = 0;

  constructor(
    request: PendingQuestion,
    onAnswer: (response: QuestionPanelResponse) => void,
    maxVisibleOptions = 6,
    onToggleToolOutput?: () => void,
    options: QuestionDialogOptions = {},
  ) {
    super(options.layout);
    this.request = request;
    this.onAnswer = onAnswer;
    this.maxVisibleOptions = maxVisibleOptions;
    this.onToggleToolOutput = onToggleToolOutput;
    this.isTerminalFocused = options.isTerminalFocused ?? (() => true);
    this.onFocusUpdates = options.onFocusUpdates;

    const total = request.data.questions.length;
    this.cursors = Array.from({ length: total }, (): number => 0);
    this.singleSelections = Array.from({ length: total }, (): number | undefined => undefined);
    this.multiSelections = Array.from({ length: total }, () => new Set<number>());
    this.otherDrafts = Array.from({ length: total }, (): string => '');
    this.committedOtherValues = Array.from({ length: total }, (): string | undefined => undefined);
    this.answers = Array.from({ length: total }, (): string | undefined => undefined);
  }

  override consumeOverflowChange(): boolean {
    const dom = this.dom;
    if (dom?.body.isConnected === true) {
      this.scrollToPendingRow(dom);
      this.pendingEnsureCursor = false;
      this.pendingEnsureSubmit = false;
    }
    let changed = super.consumeOverflowChange();
    if (dom?.head.isConnected === true) {
      const headWidth = dom.head.getBoundingClientRect().width;
      const bodyWidth = dom.body.getBoundingClientRect().width;
      const termFocused = this.isTerminalFocused();
      if (
        (headWidth > 0 && headWidth !== dom.laidOutHeadWidth) ||
        (bodyWidth > 0 && bodyWidth !== dom.laidOutBodyWidth) ||
        termFocused !== dom.lastTerminalFocused ||
        changed
      ) {
        if (headWidth > 0) dom.laidOutHeadWidth = headWidth;
        if (bodyWidth > 0) dom.laidOutBodyWidth = bodyWidth;
        dom.lastTerminalFocused = termFocused;
        changed = true;
        this.syncDom(false);
      }
    }
    return changed;
  }

  protected override createDom(): QuestionDomElements {
    const head = new Box();
    head.style.borderTopStyle = 'solid';
    const tabs = new DomTabStrip({
      tone: 'textDim',
      separator: '  ',
      shownAt: this.shownAt,
      wheelSteppable: true,
    });
    tabs.addEventListener('tabselect', (event) => {
      this.gotoTab(event.detail.index);
      this.syncDom(true);
    });
    tabs.addEventListener('wheelstep', (event) => {
      this.gotoTab(this.currentTab + event.detail.delta);
      this.syncDom(true);
    });
    head.append(
      insetTitle(t({ en: 'question', zh: '提问' }), 'primary'),
      createGap(),
      tabs,
      createGap(),
    );

    const body = new Box();
    this.press.watch(body);

    bindPanelKeys(body, (data) => {
      if (!this.handleKey(data)) {
        if (!matchesKey(data, Key.enter)) return false;
        this.commitOtherAnswer();
      }
      this.syncDom(true);
      return true;
    });

    const foot = new Box();
    foot.style.borderBottomStyle = 'solid';
    const hint = new KeyHints('textDim', { paddingLeft: 2, flexShrink: 0 });
    foot.append(createGap(), hint.element);

    return {
      head,
      tabs,
      body,
      foot,
      hint,
      view: undefined,
      laidOutHeadWidth: 0,
      laidOutBodyWidth: 0,
      lastTerminalFocused: this.isTerminalFocused(),
    };
  }

  private questionTabLabel(index: number): string | undefined {
    const question = this.request.data.questions[index];
    if (question === undefined) return undefined;
    return question.header !== undefined && question.header.length > 0
      ? question.header
      : t({ en: `Q${String(index + 1)}`, zh: `问题 ${String(index + 1)}` });
  }

  private visibleQuestionBodySlice(questionIdx: number): {
    readonly visible: readonly string[];
    readonly hiddenCount: number;
  } {
    const body = this.request.data.questions[questionIdx]?.body;
    if (body === undefined || body.trim().length === 0) {
      return { visible: [], hiddenCount: 0 };
    }
    const all = body.trim().split('\n');
    const visible = this.layout === undefined ? all.slice(0, MAX_BODY_LINES) : all;
    return { visible, hiddenCount: Math.max(0, all.length - visible.length) };
  }

  private visibleOptionRange(optionsLength: number, cursor: number): {
    readonly start: number;
    readonly end: number;
  } {
    if (this.layout !== undefined) return { start: 0, end: optionsLength };
    const start = this.computeVisibleStart(cursor, optionsLength);
    return { start, end: Math.min(optionsLength, start + this.maxVisibleOptions) };
  }

  private buildDomTabItems(): TabStripItem[] {
    const items: TabStripItem[] = [];
    for (let i = 0; i < this.request.data.questions.length; i++) {
      const label = this.questionTabLabel(i);
      if (label === undefined) continue;
      if (i === this.currentTab) {
        items.push({ text: ` ${label} `, tone: 'primary' });
      } else if (this.isAnswered(i)) {
        items.push({ text: `(✓) ${label}`, tone: 'success' });
      } else {
        items.push({ text: `(○) ${label}` });
      }
    }
    items.push({ text: t({ en: ' Submit ', zh: ' 提交 ' }) });
    return items;
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;

    this.syncFrameDom(dom);
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) this.syncSubmitView(this.submitView(dom));
    else this.syncQuestionView(this.questionView(dom, questionIdx));
    this.syncHint(dom, questionIdx);
    syncControlFocus(
      [{ element: this.otherAnswer.element(), active: this.isEditingOther() }],
      moveFocus && this.isFocused,
    );

    if (dom.body.isConnected) this.scrollToPendingRow(dom);
  }

  private syncFrameDom(dom: QuestionDomElements): void {
    dom.lastTerminalFocused = this.isTerminalFocused();
    const active = this.isFocused && dom.lastTerminalFocused;
    const borderColor = themeColor(this.isFocused ? 'primary' : 'border');
    dom.head.style.borderColor = borderColor;
    dom.foot.style.borderColor = borderColor;
    fadeUnlessFocused(dom.head, active);
    fadeUnlessFocused(dom.body, active);
    fadeUnlessFocused(dom.foot, active);

    const headWidth =
      dom.laidOutHeadWidth > 0 ? dom.laidOutHeadWidth : dom.head.getBoundingClientRect().width;
    dom.tabs.disabled = !this.isFocused;
    dom.tabs.sync(this.buildDomTabItems(), this.currentTab, headWidth);

    const bodyWidth = laidOutWidth(dom.body, dom.laidOutBodyWidth);
    dom.body.style.minHeight =
      this.layout === undefined
        ? undefined
        : this.measureStableBodyRows(bodyWidth, textRows(t(ANSWER_GUIDE), bodyWidth - 3));
  }

  private syncHint(dom: QuestionDomElements, questionIdx: number | undefined): void {
    const plain = (text: string): string => text;
    const hint = !this.isFocused
      ? t({ en: 'esc back to question', zh: 'esc 返回提问' })
      : questionIdx === undefined
        ? this.buildSubmitHint(plain)
        : this.buildQuestionHint(plain, questionIdx);
    dom.hint.text = hint.trimStart();
  }

  private scrollToPendingRow(dom: QuestionDomElements): void {
    if (dom.view?.kind === 'submit') {
      const action = dom.view.actions[this.submitActionIdx];
      if (this.pendingEnsureSubmit && action !== undefined) this.ensureBodyElementVisible(action);
      return;
    }
    const option = dom.view?.options[this.currentCursor()];
    if (!this.pendingEnsureCursor || option === undefined) return;
    const editRow = this.isEditingOther() ? option.editRow : undefined;
    this.ensureBodyElementVisible(editRow ?? option);
  }

  private questionView(dom: QuestionDomElements, questionIdx: number): QuestionView {
    if (dom.view?.kind === 'question' && dom.view.questionIdx === questionIdx) return dom.view;
    const view = new QuestionView({
      questionIdx,
      question: this.request.data.questions[questionIdx]?.question ?? '',
      body: this.buildQuestionTextRows(questionIdx),
      options: this.displayOptions(questionIdx).map((option, index) =>
        this.createOptionRow(option, index),
      ),
    });
    dom.view = view;
    dom.body.replaceChildren(view);
    return view;
  }

  private buildQuestionTextRows(questionIdx: number): Box[] {
    const { visible, hiddenCount } = this.visibleQuestionBodySlice(questionIdx);
    if (visible.length === 0) return [];
    const rows = [
      createGap(),
      ...visible.map((line) => (line === '' ? createGap() : insetText(3, line, 'textDim'))),
    ];
    if (hiddenCount > 0) {
      const more = t({
        en: `… ${String(hiddenCount)} more lines`,
        zh: `… 还有 ${String(hiddenCount)} 行`,
      });
      rows.push(dimHint(more).element);
    }
    return rows;
  }

  private createOptionRow(option: DisplayOption, index: number): QuestionOptionRow {
    const row = new QuestionOptionRow({
      option,
      answerControl: this.otherAnswer.element(),
    });
    this.press.bind(row.normalBox, {
      active: () => this.isFocused,
      selectOnHover: () => !this.isEditingOther(),
      shownAt: this.shownAt,
      select: () => {
        if (this.cursors[this.currentTab] === index) return;
        this.cursors[this.currentTab] = index;
        this.syncDom(false);
      },
      activate: () => {
        this.clickOption(index);
        this.syncDom(true);
      },
    });

    return row;
  }

  private syncQuestionView(view: QuestionView): void {
    const { questionIdx, options } = view;
    const cursor = this.currentCursor();
    const editing = this.isEditingOther();
    const { start, end } = this.visibleOptionRange(options.length, cursor);
    view.show(start, end, editing);
    for (const [index, row] of options.entries()) {
      row.show(
        this.optionLook(questionIdx, index),
        this.renderOptionLabel(questionIdx, row.option),
        row.editRow !== undefined && index === cursor && editing,
        this.isFocused && !editing,
      );
    }
  }

  private optionLook(questionIdx: number, index: number): OptionLook {
    const multiSelect = this.request.data.questions[questionIdx]?.multi_select === true;
    const selected = multiSelect
      ? this.multiSelections[questionIdx]?.has(index) === true
      : this.singleSelections[questionIdx] === index && this.isAnswered(questionIdx);
    const isCursor = index === this.currentCursor();
    return {
      prefix: multiSelect
        ? `  [${selected ? '✓' : ' '}] `
        : `  ${isCursor ? '→' : ' '} [${String(index + 1)}] `,
      tone: selected ? 'success' : isCursor ? 'primary' : 'textDim',
      bold: selected && isCursor,
    };
  }

  private submitView(dom: QuestionDomElements): SubmitView {
    if (dom.view?.kind === 'submit') return dom.view;
    const view = new SubmitView({
      questions: this.request.data.questions.map(({ question }) => question),
      actions: SUBMIT_ACTIONS.map((_label, index) => this.createSubmitAction(index)),
    });
    dom.view = view;
    dom.body.replaceChildren(view);
    return view;
  }

  private createSubmitAction(index: number): SubmitActionRow {
    const row = new SubmitActionRow({ index });
    this.press.bind(row, {
      active: () => this.isFocused,
      shownAt: this.shownAt,
      select: () => {
        if (this.submitActionIdx === index) return;
        this.submitActionIdx = index;
        this.syncDom(false);
      },
      activate: () => {
        this.submitActionIdx = index;
        this.executeSubmitAction(index, undefined);
      },
    });
    return row;
  }

  private syncSubmitView(view: SubmitView): void {
    view.show(this.answers.map((answer, index) => (this.isAnswered(index) ? (answer ?? '') : undefined)));
    for (const action of view.actions) {
      action.show(action.index === this.submitActionIdx, this.isFocused);
    }
  }

  handleInput(data: string): void {
    if (!this.handleKey(data) && this.isEditingOther()) {
      this.otherAnswer.legacy().handleInput(data);
    }
    this.syncDom(true);
  }

  private handleKey(data: string): boolean {
    if (
      handleDockKey(data, {
        onFocusUpdates: this.onFocusUpdates,
        onCancel: () => this.onAnswer({ answers: [] }),
        onToggleToolOutput: this.onToggleToolOutput,
        onScroll: this.layout === undefined ? undefined : (lines) => this.scrollBody(lines),
      })
    ) {
      return true;
    }
    if (this.isSubmitTab()) return this.handleSubmitKey(data);
    if (matchesKey(data, Key.up)) {
      this.moveQuestionCursor(-1);
      return true;
    }
    if (matchesKey(data, Key.down)) {
      this.moveQuestionCursor(1);
      return true;
    }
    if (!this.isEditingOther()) return this.handleOptionKey(data);
    if (!matchesKey(data, Key.tab)) return false;
    this.gotoTab(this.currentTab + 1);
    return true;
  }

  private handleOptionKey(data: string): boolean {
    if (this.handleTabSwitchKey(data)) return true;
    if (matchesKey(data, Key.enter)) {
      this.activateQuestionOption(this.currentCursor(), 'enter');
      return true;
    }
    const printable = decodeKittyPrintable(data) ?? data;
    const optionIdx = NUMBER_KEYS.indexOf(printable);
    if (optionIdx >= 0 && optionIdx < this.displayOptions(this.currentTab).length) {
      this.activateQuestionOption(optionIdx, 'number_key');
      return true;
    }
    const multiSelect = this.request.data.questions[this.currentTab]?.multi_select === true;
    if (!multiSelect || (printable !== ' ' && !matchesKey(data, Key.space))) return false;
    this.activateQuestionOption(this.currentCursor(), 'space');
    return true;
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.isFocused) return focusOnUnfocusedMouse(event);
    if (this.dom?.head.isConnected === true) return undefined;

    if (part === 'head') {
      if (event.type === 'wheel' && event.y === this.tabRow && event.wheelDelta !== undefined) {
        if (event.wheelDelta === 0) return { handled: true };
        const before = this.currentTab;
        this.gotoTab(this.currentTab + (event.wheelDelta > 0 ? 1 : -1));
        return { handled: true, render: this.currentTab !== before };
      }
      return handleSegmentedMouse({
        event,
        focused: this.isFocused,
        shownAt: this.shownAt,
        row: this.tabRow,
        regions: this.tabRegions,
        select: (targetTab) => {
          const before = this.currentTab;
          this.gotoTab(targetTab);
          return this.currentTab !== before;
        },
      });
    }

    if (part !== 'body') return undefined;

    if (this.isSubmitTab()) {
      return handleSelectableListMouse({
        event,
        focused: this.isFocused,
        shownAt: this.shownAt,
        regions: this.submitActionRegions,
        select: (index) => {
          const changed = this.submitActionIdx !== index;
          this.submitActionIdx = index;
          return changed;
        },
        activate: (index) => {
          this.executeSubmitAction(index, undefined);
        },
      });
    }

    if (this.isEditingOther()) {
      if (event.y === this.editingOtherRow && event.button === 'left') {
        if (event.x >= this.editingOtherPrefixWidth) {
          const inputResult = this.otherAnswer.legacy().handleMouse({
            ...event,
            x: event.x - this.editingOtherPrefixWidth,
            y: 0,
            width: Math.max(2, event.width - this.editingOtherPrefixWidth),
            height: 1,
          });
          if (inputResult !== undefined) {
            return { handled: true, render: true };
          }
        }
        return { handled: true };
      }
      return handleSelectableListMouse({
        event,
        focused: this.isFocused,
        shownAt: this.shownAt,
        regions: this.optionRegions,
        selectOnHover: false,
        select: (index) => {
          const questionIdx = this.currentQuestionIndex();
          if (questionIdx === undefined) return false;
          this.cursors[questionIdx] = index;
          return true;
        },
        activate: (index) => {
          this.clickOption(index);
        },
      });
    }

    return handleSelectableListMouse({
      event,
      focused: this.isFocused,
      shownAt: this.shownAt,
      regions: this.optionRegions,
      select: (index) => {
        const questionIdx = this.currentQuestionIndex();
        if (questionIdx === undefined) return false;
        const changed = this.cursors[questionIdx] !== index;
        this.cursors[questionIdx] = index;
        return changed;
      },
      activate: (index) => {
        this.clickOption(index);
      },
    });
  }

  private handleSubmitKey(data: string): boolean {
    if (matchesKey(data, Key.up)) {
      this.moveSubmitCursor(-1);
      return true;
    }
    if (matchesKey(data, Key.down)) {
      this.moveSubmitCursor(1);
      return true;
    }
    if (this.handleTabSwitchKey(data)) return true;
    if (matchesKey(data, Key.enter)) {
      this.executeSubmitAction(this.submitActionIdx, 'enter');
      return true;
    }
    const actionIdx = NUMBER_KEYS.indexOf(decodeKittyPrintable(data) ?? data);
    if (actionIdx < 0 || actionIdx >= SUBMIT_ACTIONS.length) return false;
    this.submitActionIdx = actionIdx;
    this.executeSubmitAction(actionIdx, 'number_key');
    return true;
  }

  private moveSubmitCursor(step: 1 | -1): void {
    this.submitActionIdx =
      (this.submitActionIdx + step + SUBMIT_ACTIONS.length) % SUBMIT_ACTIONS.length;
    this.pendingEnsureSubmit = true;
    this.ensureSubmitActionVisible(this.submitActionIdx);
  }

  private handleTabSwitchKey(data: string): boolean {
    if (matchesKey(data, Key.left)) {
      this.gotoTab(this.currentTab - 1);
      return true;
    }
    if (matchesKey(data, Key.right) || matchesKey(data, Key.tab)) {
      this.gotoTab(this.currentTab + 1);
      return true;
    }
    return false;
  }

  private gotoTab(target: number): void {
    const total = this.totalTabs();
    if (total <= 0) return;

    const wrapped = ((target % total) + total) % total;
    if (wrapped === this.currentTab) return;

    this.leaveOtherAnswer();
    this.showTab(wrapped);
  }

  private showTab(index: number): void {
    this.currentTab = index;
    this.scrollBodyToTop();
    if (this.isSubmitTab()) {
      this.submitActionIdx = 0;
      this.pendingEnsureSubmit = true;
    } else {
      this.pendingEnsureCursor = this.currentCursor() > 0;
    }
  }

  private moveQuestionCursor(delta: number): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    const total = this.displayOptions(questionIdx).length;
    if (total <= 0) return;

    this.leaveOtherAnswer();
    const next = (this.currentCursor() + delta + total) % total;
    this.cursors[questionIdx] = next;
    this.pendingEnsureCursor = true;
    this.ensureOptionVisible(next);
  }

  private ensureOptionVisible(optionIdx: number): void {
    if (this.dom?.body.isConnected === true) return;
    const region = this.optionRegions.find((item) => item.index === optionIdx);
    if (region !== undefined) {
      this.ensureBodyVisible(region.start, region.end);
    }
  }

  private ensureSubmitActionVisible(actionIdx: number): void {
    if (this.dom?.body.isConnected === true) return;
    const region = this.submitActionRegions.find((item) => item.index === actionIdx);
    if (region !== undefined) {
      this.ensureBodyVisible(region.start, region.end);
    }
  }

  private clickOption(optionIdx: number): void {
    if (!this.isEditingOther()) {
      this.activateQuestionOption(optionIdx, undefined);
      return;
    }
    this.leaveOtherAnswer();
    this.cursors[this.currentTab] = optionIdx;
    this.pendingEnsureCursor = true;
    this.ensureOptionVisible(optionIdx);
  }

  private activateQuestionOption(
    optionIdx: number,
    method: QuestionSubmissionMethod | undefined,
  ): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    this.cursors[questionIdx] = optionIdx;

    if (this.isOtherOption(questionIdx, optionIdx)) {
      if (question.multi_select && this.multiSelections[questionIdx]?.has(optionIdx)) {
        this.multiSelections[questionIdx].delete(optionIdx);
        this.lastAnswerMethod = method;
        this.updateAnswer(questionIdx);
        this.pendingEnsureCursor = true;
        this.ensureOptionVisible(optionIdx);
        return;
      }
      this.editOtherAnswer(questionIdx);
      return;
    }

    if (question.multi_select) {
      const set = this.multiSelections[questionIdx];
      if (set === undefined) return;
      if (set.has(optionIdx)) set.delete(optionIdx);
      else set.add(optionIdx);
      this.lastAnswerMethod = method;
      this.updateAnswer(questionIdx);
      this.pendingEnsureCursor = true;
      this.ensureOptionVisible(optionIdx);
      return;
    }

    this.singleSelections[questionIdx] = optionIdx;
    this.committedOtherValues[questionIdx] = undefined;
    this.lastAnswerMethod = method;
    this.updateAnswer(questionIdx);
    this.advanceAfterSingleSelect(questionIdx);
  }

  private editOtherAnswer(questionIdx: number): void {
    this.otherAnswer.value = this.otherDrafts[questionIdx] ?? '';
    this.editingOther = true;
    this.pendingEnsureCursor = true;
    this.ensureOptionVisible(this.otherOptionIndex(questionIdx));
  }

  private leaveOtherAnswer(): void {
    if (!this.editingOther) return;
    this.otherDrafts[this.currentTab] = this.otherAnswer.value;
    this.editingOther = false;
  }

  private commitOtherAnswer(): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    const value = this.otherAnswer.value.trim();
    if (value.length === 0) return;

    this.editingOther = false;
    this.otherDrafts[questionIdx] = value;
    this.committedOtherValues[questionIdx] = value;

    if (question.multi_select) {
      this.multiSelections[questionIdx]?.add(this.otherOptionIndex(questionIdx));
    } else {
      this.singleSelections[questionIdx] = this.otherOptionIndex(questionIdx);
    }

    this.lastAnswerMethod = 'enter';
    this.updateAnswer(questionIdx);

    if (!question.multi_select) this.advanceAfterSingleSelect(questionIdx);
  }

  private advanceAfterSingleSelect(questionIdx: number): void {
    this.showTab(this.findNextUnansweredAfter(questionIdx) ?? this.submitTabIndex());
  }

  private findNextUnansweredAfter(fromIdx: number): number | null {
    const total = this.request.data.questions.length;
    for (let idx = fromIdx + 1; idx < total; idx++) {
      if (!this.isAnswered(idx)) return idx;
    }
    return null;
  }

  private updateAnswer(questionIdx: number): void {
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    if (question.multi_select) {
      const labels: string[] = [];
      const set = this.multiSelections[questionIdx] ?? new Set<number>();
      const otherIdx = this.otherOptionIndex(questionIdx);
      for (let i = 0; i < question.options.length; i++) {
        if (!set.has(i)) continue;
        const label = question.options[i]?.label;
        if (label !== undefined && label.length > 0) labels.push(label);
      }
      const otherText = this.committedOtherValues[questionIdx];
      if (set.has(otherIdx) && otherText !== undefined && otherText.length > 0) {
        labels.push(otherText);
      }
      this.answers[questionIdx] = labels.length > 0 ? labels.join(', ') : undefined;
      return;
    }

    const selection = this.singleSelections[questionIdx];
    if (selection === undefined) {
      this.answers[questionIdx] = undefined;
      return;
    }

    if (this.isOtherOption(questionIdx, selection)) {
      const otherText = this.committedOtherValues[questionIdx];
      this.answers[questionIdx] =
        otherText !== undefined && otherText.length > 0 ? otherText : undefined;
      return;
    }

    const label = question.options[selection]?.label;
    this.answers[questionIdx] = label !== undefined && label.length > 0 ? label : undefined;
  }

  private executeSubmitAction(
    actionIdx: number,
    method: QuestionSubmissionMethod | undefined,
  ): void {
    if (actionIdx === 1) {
      this.onAnswer({ answers: [] });
      return;
    }

    this.emitAnswers(method);
  }

  private emitAnswers(method: QuestionSubmissionMethod | undefined): void {
    const out: string[] = [];
    for (let i = 0; i < this.answers.length; i++) {
      const answer = this.answers[i];
      if (answer !== undefined && answer.length > 0) out[i] = answer;
    }
    const resolvedMethod = this.lastAnswerMethod ?? method;
    this.onAnswer(resolvedMethod === undefined ? { answers: out } : { answers: out, method: resolvedMethod });
  }

  protected renderPart(part: DockPart, width: number): string[] {
    const lines =
      part === 'head'
        ? this.renderHead(width)
        : part === 'body'
          ? this.padFullscreenBody(
              this.isSubmitTab() ? this.renderSubmitBody(width) : this.renderQuestionBody(width),
              width,
            )
          : this.renderFoot(width);
    return this.isFocused && this.isTerminalFocused() ? lines : lines.map((line) => currentTheme.fade(line));
  }

  private padFullscreenBody(lines: string[], width: number): string[] {
    if (this.layout === undefined) return lines;
    const targetRows = this.measureStableBodyRows(width);
    if (lines.length >= targetRows) return lines;
    const padded = [...lines];
    while (padded.length < targetRows) padded.push('');
    return padded;
  }

  private measureStableBodyRows(width: number, guideRows = 1): number {
    if (this.layout === undefined) return 0;
    const renderWidth = Math.max(1, width);
    let tallest = this.measureSubmitBodyRows(renderWidth);
    for (let i = 0; i < this.request.data.questions.length; i++) {
      tallest = Math.max(tallest, this.measureQuestionBodyRows(i, renderWidth, guideRows));
    }
    return Math.min(this.layout.maxBodyRows, tallest);
  }

  private measureQuestionBodyRows(questionIdx: number, renderWidth: number, guideRows: number): number {
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return 0;
    const countWrapped = (prefixLen: number, text: string): number =>
      wrapTextWithAnsi(text, Math.max(1, renderWidth - prefixLen)).length;

    let rows = countWrapped(3, question.question) + guideRows;
    if (question.body !== undefined && question.body.trim().length > 0) {
      rows += 1;
      for (const bodyLine of question.body.trim().split('\n')) {
        rows += countWrapped(3, bodyLine);
      }
    }
    rows += 1;
    const options = this.displayOptions(questionIdx);
    for (let i = 0; i < options.length; i++) {
      const opt = options[i]!;
      const prefixLen = question.multi_select ? 6 : 6 + String(i + 1).length;
      rows += countWrapped(prefixLen, opt.label);
      if (opt.description !== undefined && opt.description.length > 0) {
        rows += countWrapped(8, opt.description);
      }
    }
    return rows;
  }

  private measureSubmitBodyRows(renderWidth: number): number {
    const countWrapped = (prefixLen: number, text: string): number =>
      wrapTextWithAnsi(text, Math.max(1, renderWidth - prefixLen)).length;
    let rows = 3;
    for (const question of this.request.data.questions) {
      rows += countWrapped(5, question.question) + 1;
    }
    rows += 3 + SUBMIT_ACTIONS.length;
    return rows;
  }

  private rule(width: number): string {
    return currentTheme.fg(this.isFocused ? 'primary' : 'border', '─'.repeat(width));
  }

  private renderHead(width: number): string[] {
    const renderWidth = Math.max(1, width);
    const lines: string[] = [
      this.rule(renderWidth),
      currentTheme.boldFg('primary', t({ en: ' question', zh: ' 提问' })),
      '',
    ];
    this.pushTabs(lines, renderWidth);
    lines.push('');
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderQuestionBody(width: number): string[] {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return this.renderSubmitBody(width);

    const question = this.request.data.questions[questionIdx];
    if (question === undefined) {
      this.optionRegions = [];
      this.editingOtherRow = -1;
      return [];
    }

    this.submitActionRegions = [];
    this.editingOtherRow = -1;

    const accent = (text: string) => currentTheme.fg('primary', text);
    const dim = (text: string) => currentTheme.fg('textDim', text);

    const renderWidth = Math.max(1, width);
    const lines: string[] = [];

    appendWrapped(lines, ' ? ', '   ', question.question, renderWidth, accent);
    if (this.isEditingOther()) {
      lines.push(dim(`   ${t(ANSWER_GUIDE)}`));
    }

    const bodySlice = this.visibleQuestionBodySlice(questionIdx);
    if (bodySlice.visible.length > 0) {
      lines.push('');
      for (const bodyLine of bodySlice.visible) {
        appendWrapped(lines, '   ', '   ', bodyLine, renderWidth, dim);
      }
      if (bodySlice.hiddenCount > 0) {
        lines.push(
          dim(
            t({
              en: `   … ${String(bodySlice.hiddenCount)} more lines`,
              zh: `   … 还有 ${String(bodySlice.hiddenCount)} 行`,
            }),
          ),
        );
      }
    }

    lines.push('');

    const options = this.displayOptions(questionIdx);
    const cursor = this.currentCursor();
    const { start: visibleStart, end: visibleEnd } = this.visibleOptionRange(
      options.length,
      cursor,
    );
    const regions: MouseRowRegion[] = [];

    for (let i = visibleStart; i < visibleEnd; i++) {
      const option = options[i];
      if (option === undefined) continue;
      const startRow = lines.length;
      if (this.isEditingOther() && i === cursor && option.kind === 'other') {
        this.editingOtherRow = lines.length;
        lines.push(this.renderEditingOtherLine(renderWidth, questionIdx, option, i));
        regions.push({ start: startRow, end: lines.length, index: i });
        continue;
      }

      const label = this.renderOptionLabel(questionIdx, option);
      const look = this.optionLook(questionIdx, i);
      const { prefix } = look;
      const tone = (text: string): string => paintOption(look, text);
      const continuation = ' '.repeat(visibleWidth(prefix));
      appendWrapped(lines, prefix, continuation, label, renderWidth, tone);

      if (option.description !== undefined && option.description.length > 0) {
        appendWrapped(lines, '        ', '        ', option.description, renderWidth, dim);
      }
      regions.push({ start: startRow, end: lines.length, index: i });
    }
    this.optionRegions = regions;
    if (this.pendingEnsureCursor) {
      this.pendingEnsureCursor = false;
      this.ensureOptionVisible(cursor);
    }

    if (this.layout === undefined && (visibleEnd < options.length || visibleStart > 0)) {
      lines.push(
        dim(
          t({
            en: `   showing ${String(visibleStart + 1)}-${String(visibleEnd)} of ${String(options.length)}`,
            zh: `   第 ${String(visibleStart + 1)}-${String(visibleEnd)} 项，共 ${String(options.length)} 项`,
          }),
        ),
      );
    }

    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderSubmitBody(width: number): string[] {
    this.optionRegions = [];
    this.editingOtherRow = -1;

    const accent = (text: string) => currentTheme.fg('primary', text);
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const text = (value: string) => currentTheme.fg('text', value);
    const warning = (value: string) => currentTheme.fg('warning', value);

    const renderWidth = Math.max(1, width);
    const lines: string[] = [currentTheme.boldFg('text', ` ${t(REVIEW_TITLE)}`)];
    if (this.hasUnansweredQuestions()) lines.push(warning(`  ${t(UNANSWERED_WARNING)}`));
    lines.push('');

    const questionPrefix = padEndToWidth(
      `  ${dim(t({ en: 'Q', zh: '问' }))}`,
      QUESTION_PREFIX_WIDTH,
    );
    for (let i = 0; i < this.request.data.questions.length; i++) {
      const question = this.request.data.questions[i];
      if (question === undefined) continue;
      const answer = this.answers[i];
      appendWrapped(lines, questionPrefix, '       ', question.question, renderWidth);
      if (answer !== undefined && answer.length > 0) {
        appendWrapped(lines, `  ${accent('→')}  `, '       ', text(answer), renderWidth);
      } else {
        lines.push(`  ${dim('→')}  ${dim(t(NOT_ANSWERED_LABEL))}`);
      }
    }

    lines.push('');
    lines.push(text(` ${t(SUBMIT_PROMPT)}`));
    lines.push('');

    const actionRegions: MouseRowRegion[] = [];
    for (let i = 0; i < SUBMIT_ACTIONS.length; i++) {
      const row = lines.length;
      const isCursor = i === this.submitActionIdx;
      lines.push((isCursor ? accent : dim)(submitActionText(i, isCursor)));
      actionRegions.push({ start: row, end: lines.length, index: i });
    }
    this.submitActionRegions = actionRegions;
    if (this.pendingEnsureSubmit) {
      this.pendingEnsureSubmit = false;
      this.ensureSubmitActionVisible(this.submitActionIdx);
    }

    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderFoot(width: number): string[] {
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const renderWidth = Math.max(1, width);
    const questionIdx = this.currentQuestionIndex();
    const hint = this.isFocused
      ? questionIdx === undefined
        ? this.buildSubmitHint(dim)
        : this.buildQuestionHint(dim, questionIdx)
      : dim(t({ en: '  esc back to question', zh: '  esc 返回提问' }));
    return ['', hint, this.rule(renderWidth)].map((line) => truncateToWidth(line, width));
  }

  private pushTabs(lines: string[], width: number): void {
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const active = (text: string) =>
      currentTheme.bg('primary', currentTheme.boldFg('text', text));

    const tabs: string[] = [];
    for (let i = 0; i < this.request.data.questions.length; i++) {
      const label = this.questionTabLabel(i);
      if (label === undefined) continue;
      if (i === this.currentTab) tabs.push(active(` ${label} `));
      else if (this.isAnswered(i)) tabs.push(currentTheme.fg('success', `(✓) ${label}`));
      else tabs.push(dim(`(○) ${label}`));
    }

    const submitLabel = t({ en: 'Submit', zh: '提交' });
    tabs.push(this.isSubmitTab() ? active(` ${submitLabel} `) : dim(` ${submitLabel} `));

    const strip = layoutStyledTabStrip({
      segments: tabs,
      activeIndex: this.currentTab,
      width,
      separator: '  ',
      styleMarker: dim,
    });
    this.tabRow = lines.length;
    this.tabRegions = strip.hitRanges;
    lines.push(strip.line);
  }

  private buildQuestionHint(dim: (text: string) => string, questionIdx: number): string {
    if (this.isEditingOther()) {
      const parts: string[] = [
        t({ en: 'type answer', zh: '输入回答' }),
        t({ en: '↵ save', zh: '↵ 保存' }),
        ...(this.totalTabs() > 1 ? [t({ en: 'tab switch', zh: 'tab 切换' })] : []),
        t({ en: 'esc cancel', zh: 'esc 取消' }),
      ];
      return dim(`  ${parts.join('  ')}`);
    }

    const optionCount = Math.min(this.displayOptions(questionIdx).length, NUMBER_KEYS.length);
    const numberHint = optionCount <= 1 ? '1' : `1-${String(optionCount)}`;
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return dim(t({ en: '  esc cancel', zh: '  esc 取消' }));

    return this.buildChoiceHint(dim, [
      question.multi_select
        ? t({ en: `${numberHint} / ↵ toggle`, zh: `${numberHint} / ↵ 勾选` })
        : t({ en: `${numberHint} / ↵ choose`, zh: `${numberHint} / ↵ 选择` }),
    ]);
  }

  private buildSubmitHint(dim: (text: string) => string): string {
    return this.buildChoiceHint(dim, [
      t({ en: '1/2 choose', zh: '1/2 选择' }),
      t({ en: '↵ confirm', zh: '↵ 确认' }),
    ]);
  }

  private buildChoiceHint(dim: (text: string) => string, actions: readonly string[]): string {
    const parts = [t({ en: '↑↓ select', zh: '↑↓ 移动' }), ...actions];
    if (this.totalTabs() > 1) parts.push(t({ en: '←/→/tab switch', zh: '←/→/tab 切换' }));
    parts.push(t({ en: 'esc cancel', zh: 'esc 取消' }));
    return dim(`  ${parts.join('  ')}`);
  }

  private computeVisibleStart(cursor: number, total: number): number {
    if (total <= this.maxVisibleOptions) return 0;
    const half = Math.floor(this.maxVisibleOptions / 2);
    const max = Math.max(0, total - this.maxVisibleOptions);
    return Math.max(0, Math.min(cursor - half, max));
  }

  private totalTabs(): number {
    return this.request.data.questions.length + 1;
  }

  private submitTabIndex(): number {
    return this.request.data.questions.length;
  }

  private isSubmitTab(): boolean {
    return this.currentTab === this.submitTabIndex();
  }

  private isEditingOther(): boolean {
    return this.editingOther && !this.isSubmitTab();
  }

  private currentQuestionIndex(): number | undefined {
    return this.isSubmitTab() ? undefined : this.currentTab;
  }

  private currentCursor(): number {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return 0;
    return this.cursors[questionIdx] ?? 0;
  }

  private displayOptions(questionIdx: number): DisplayOption[] {
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return [];

    return [
      ...question.options.map((option) => ({
        label: option.label,
        description: option.description,
        kind: 'preset' as const,
      })),
      {
        label: question.other_label?.length ? question.other_label : t(DEFAULT_OTHER_LABEL),
        description: question.other_description?.length ? question.other_description : undefined,
        kind: 'other' as const,
      },
    ];
  }

  private otherOptionIndex(questionIdx: number): number {
    return this.request.data.questions[questionIdx]?.options.length ?? 0;
  }

  private isOtherOption(questionIdx: number, optionIdx: number): boolean {
    return optionIdx === this.otherOptionIndex(questionIdx);
  }

  private renderOptionLabel(questionIdx: number, option: DisplayOption): string {
    const answer = option.kind === 'other' ? this.otherDraftValue(questionIdx) : '';
    return answer.length > 0 ? `${answerPrefix(option.label)}${answer}` : option.label;
  }

  private renderEditingOtherLine(
    width: number,
    questionIdx: number,
    option: DisplayOption,
    index: number,
  ): string {
    const look = this.optionLook(questionIdx, index);
    const prefix = paintOption(look, `${look.prefix}${answerPrefix(option.label)}`);
    const prefixWidth = visibleWidth(prefix);
    this.editingOtherPrefixWidth = prefixWidth;
    const inputWidth = Math.max(2, width - prefixWidth);
    const input = this.otherAnswer.legacy();
    input.focused = this.isFocused;
    const inputLine = input.render(inputWidth)[0] ?? '';
    return prefix + inputLine;
  }

  private otherDraftValue(questionIdx: number): string {
    return this.isEditingOther() && questionIdx === this.currentTab
      ? this.otherAnswer.value
      : (this.otherDrafts[questionIdx] ?? '');
  }

  private isAnswered(questionIdx: number): boolean {
    const answer = this.answers[questionIdx];
    return answer !== undefined && answer.length > 0;
  }

  private hasUnansweredQuestions(): boolean {
    for (let i = 0; i < this.request.data.questions.length; i++) {
      if (!this.isAnswered(i)) return true;
    }
    return false;
  }

  override invalidate(): void {
    super.invalidate();
    this.syncDom(false);
  }
}
