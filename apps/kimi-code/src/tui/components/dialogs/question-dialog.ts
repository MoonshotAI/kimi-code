/**
 * QuestionDialog — pi-tui version of the structured question prompt.
 *
 * Each question collects an answer locally, and a final Submit tab
 * reviews everything before the answers are emitted upstream.
 *
 * Docked (fullscreen) it is a `DockSection`: the tab strip and the hints stay
 * put while the question body scrolls under the wheel, so a question with many
 * options — or a long body — cannot push the controls off the screen.
 */

import {
  Input,
  matchesKey,
  Key,
  decodeKittyPrintable,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import type {
  PendingQuestion,
  QuestionPanelResponse,
  QuestionSubmissionMethod,
} from '#/tui/reverse-rpc/types';
import { currentTheme } from '#/tui/theme';
import {
  DialogMouse,
  inputPressAt,
  ListMouseRouter,
  type ListCursor,
  type ListRowRegion,
} from '#/tui/utils/mouse';
import { layoutStyledTabStrip, type TabStripSpan } from '#/tui/utils/tab-strip';

const NUMBER_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const MAX_BODY_LINES = 12;
function getDefaultOtherLabel(): string {
  return t('tui.dialogs.questionDialog.defaultOtherLabel');
}
function getNotAnsweredLabel(): string {
  return t('tui.dialogs.questionDialog.notAnswered');
}
function getReviewTitle(): string {
  return t('tui.dialogs.questionDialog.reviewTitle');
}
function getSubmitPrompt(): string {
  return t('tui.dialogs.questionDialog.submitPrompt');
}
function getUnansweredWarning(): string {
  return t('tui.dialogs.questionDialog.unansweredWarning');
}
function getSubmitActions() {
  return [t('common.submit'), t('common.cancel')] as const;
}

interface DisplayOption {
  readonly label: string;
  readonly description?: string | undefined;
  readonly kind: 'preset' | 'other';
}

/**
 * Push `content` to `lines`, wrapping it to fit `width` with a hanging
 * indent. The first physical line starts with `firstPrefix`; continuation
 * lines get `continuationPrefix`. Pass `tone` to wrap every emitted line
 * in a single ANSI span (cleaner for selection highlights and matches the
 * pre-wrap rendering tests expect); leave it undefined when the prefixes
 * already carry their own mixed styling.
 */
function appendWrapped(
  lines: string[],
  firstPrefix: string,
  continuationPrefix: string,
  content: string,
  width: number,
  tone?: (s: string) => string,
): void {
  const prefixWidth = Math.max(visibleWidth(firstPrefix), visibleWidth(continuationPrefix));
  const contentWidth = Math.max(1, width - prefixWidth);
  const wrapped = wrapTextWithAnsi(content, contentWidth);
  const styleLine = tone ?? ((s: string) => s);
  if (wrapped.length === 0) {
    lines.push(styleLine(firstPrefix));
    return;
  }
  lines.push(styleLine(`${firstPrefix}${wrapped[0] ?? ''}`));
  for (let i = 1; i < wrapped.length; i++) {
    lines.push(styleLine(`${continuationPrefix}${wrapped[i] ?? ''}`));
  }
}

export interface QuestionDialogOptions {
  /** Docked layout (fullscreen): the body scrolls instead of windowing options. */
  readonly layout?: DockLayout;
  /** Whether the terminal window has focus; the dialog fades while it does not. */
  readonly isTerminalFocused?: () => boolean;
}

export class QuestionDialogComponent extends DockSection implements Focusable {
  focused = false;

  private readonly request: PendingQuestion;
  private readonly onAnswer: (response: QuestionPanelResponse) => void;
  private readonly maxVisibleOptions: number;
  private readonly otherInput = new Input({ prompt: '' });
  private readonly panelMouse = new DialogMouse(() => this.focused);
  private readonly submitMouse: ListMouseRouter<number>;
  private readonly optionMouse: ListMouseRouter<DisplayOption>;
  private readonly optionEditingMouse: ListMouseRouter<DisplayOption>;

  private currentTab = 0;
  private submitActionIdx = 0;
  private editingOther = false;
  private pendingEnsureCursor = false;
  private pendingEnsureSubmit = false;
  private reviewMessage: string | undefined;
  private lastAnswerMethod: QuestionSubmissionMethod | undefined;

  /** Rectangles recorded by the last render, so a click knows what it hit. */
  private tabRow = -1;
  private tabSpans: readonly TabStripSpan[] = [];
  private tabCellIndices: readonly number[] = [];
  private optionRegions: ListRowRegion[] = [];
  private submitActionRegions: ListRowRegion[] = [];
  private editingOtherRow = -1;
  private editingOtherPrefixWidth = 0;

  /** Per-question cursor position. */
  private readonly cursors: number[];
  /** Per-question single-select choice. */
  private readonly singleSelections: (number | undefined)[];
  /** Per-question multi-select choices. */
  private readonly multiSelections: Set<number>[];
  /** Per-question free-text drafts for the synthetic Other option. */
  private readonly otherDrafts: string[];
  /** Per-question committed Other values. */
  private readonly committedOtherValues: (string | undefined)[];
  /** Per-question derived answers used by tabs + review. */
  private readonly answers: (string | undefined)[];

  private readonly onToggleToolOutput: (() => void) | undefined;
  private readonly isTerminalFocused: () => boolean;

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
    this.otherInput.onSubmit = (value) => {
      this.commitOtherInput(value, 'enter');
    };

    const total = request.data.questions.length;
    this.cursors = Array.from({ length: total }, (): number => 0);
    this.singleSelections = Array.from({ length: total }, (): number | undefined => undefined);
    this.multiSelections = Array.from({ length: total }, () => new Set<number>());
    this.otherDrafts = Array.from({ length: total }, (): string => '');
    this.committedOtherValues = Array.from({ length: total }, (): string | undefined => undefined);
    this.answers = Array.from({ length: total }, (): string | undefined => undefined);

    this.submitMouse = new ListMouseRouter<number>(
      {
        items: () => Array.from({ length: getSubmitActions().length }, (_, i) => i),
        selectedIndex: () => this.submitActionIdx,
        pageCount: () => 1,
        moveTo: (index) => {
          this.submitActionIdx = index;
        },
        page: () => {},
      },
      (index) => {
        this.executeSubmitAction(index);
      },
      { isFocused: () => this.focused, selectOnHover: true },
    );
    this.optionMouse = new ListMouseRouter<DisplayOption>(
      this.optionCursor(),
      (option) => {
        const index = this.optionIndexOf(option);
        if (index !== undefined) this.activateQuestionOption(index);
      },
      { isFocused: () => this.focused, selectOnHover: true },
    );
    this.optionEditingMouse = new ListMouseRouter<DisplayOption>(
      this.optionCursor(),
      () => {
        // Clicking another option while typing blurs the inline editor and
        // points at the clicked row; the next click chooses it.
        const questionIdx = this.currentQuestionIndex();
        if (questionIdx !== undefined) this.syncOtherDraft(questionIdx);
        this.editingOther = false;
        this.reviewMessage = undefined;
      },
      { isFocused: () => this.focused, selectOnHover: false },
    );
  }

  // ── Input ─────────────────────────────────────────────────────────

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.onAnswer({ answers: [] });
      return;
    }

    if (matchesKey(data, Key.ctrl('c')) || matchesKey(data, Key.ctrl('d'))) {
      this.onAnswer({ answers: [] });
      return;
    }

    if (matchesKey(data, Key.ctrl('o'))) {
      this.onToggleToolOutput?.();
      return;
    }

    if (
      this.layout !== undefined &&
      (matchesKey(data, Key.shift('up')) || matchesKey(data, Key.shift('down')))
    ) {
      this.scrollBody(matchesKey(data, Key.shift('up')) ? -1 : 1);
      return;
    }

    if (this.isEditingOther()) {
      this.handleOtherInput(data);
      return;
    }

    if (this.isSubmitTab()) {
      this.handleSubmitInput(data);
      return;
    }

    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    const optionCount = this.displayOptions(questionIdx).length;
    if (optionCount === 0) return;

    if (matchesKey(data, Key.up)) {
      this.moveQuestionCursor(-1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.moveQuestionCursor(1);
      return;
    }

    if (this.handleTabSwitchKey(data)) return;

    if (matchesKey(data, Key.enter)) {
      this.activateQuestionOption(this.currentCursor(), 'enter');
      return;
    }

    const printable = decodeKittyPrintable(data) ?? data;
    const numIdx = NUMBER_KEYS.indexOf(printable);
    if (numIdx >= 0 && numIdx < optionCount) {
      this.cursors[questionIdx] = numIdx;
      this.activateQuestionOption(numIdx, 'number_key');
      return;
    }

    if ((printable === ' ' || matchesKey(data, Key.space)) && question.multi_select) {
      this.activateQuestionOption(this.currentCursor(), 'space');
    }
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

  private handleOtherInput(data: string): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    if (matchesKey(data, Key.tab)) {
      this.syncOtherDraft(questionIdx);
      this.editingOther = false;
      this.gotoTab(this.currentTab + 1);
      return;
    }
    if (matchesKey(data, Key.up)) {
      this.syncOtherDraft(questionIdx);
      this.editingOther = false;
      this.moveQuestionCursor(-1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.syncOtherDraft(questionIdx);
      this.editingOther = false;
      this.moveQuestionCursor(1);
      return;
    }

    this.otherInput.handleInput(data);
    this.syncOtherDraft(questionIdx);
    this.reviewMessage = undefined;
  }

  private handleSubmitInput(data: string): void {
    const submitActions = getSubmitActions();
    if (matchesKey(data, Key.up)) {
      this.submitActionIdx =
        (this.submitActionIdx - 1 + submitActions.length) % submitActions.length;
      this.reviewMessage = undefined;
      this.pendingEnsureSubmit = true;
      this.ensureSubmitActionVisible(this.submitActionIdx);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.submitActionIdx = (this.submitActionIdx + 1) % submitActions.length;
      this.reviewMessage = undefined;
      this.pendingEnsureSubmit = true;
      this.ensureSubmitActionVisible(this.submitActionIdx);
      return;
    }

    if (this.handleTabSwitchKey(data)) return;

    if (matchesKey(data, Key.enter)) {
      this.executeSubmitAction(this.submitActionIdx, 'enter');
      return;
    }

    const printable = decodeKittyPrintable(data) ?? data;
    if (printable === '1') {
      this.submitActionIdx = 0;
      this.executeSubmitAction(0, 'number_key');
      return;
    }
    if (printable === '2') {
      this.submitActionIdx = 1;
      this.executeSubmitAction(1, 'number_key');
    }
  }

  // ── Mouse ─────────────────────────────────────────────────────────

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.focused) return this.panelMouse.handoff(event);

    if (part === 'head') {
      if (this.totalTabs() > 1) {
        if (
          event.type === 'wheel' &&
          event.y === this.tabRow &&
          event.wheelDelta !== undefined
        ) {
          if (event.wheelDelta === 0) return { handled: true };
          this.blurOtherInput();
          const before = this.currentTab;
          this.gotoTab(this.currentTab + (event.wheelDelta > 0 ? 1 : -1));
          return { handled: true, render: this.currentTab !== before };
        }
        if ((event.type === 'press' || event.type === 'click') && event.y === this.tabRow) {
          if (event.button !== 'left') return undefined;
          const span = this.tabSpans.find(
            (candidate) => event.x >= candidate.start && event.x < candidate.end,
          );
          if (span === undefined) return undefined;
          const tab = this.tabCellIndices[span.index];
          if (tab === undefined) return undefined;
          if (event.type === 'press') return { handled: true };
          if (this.panelMouse.settling(event)) return { handled: true };
          this.blurOtherInput();
          this.gotoTab(tab);
          return { handled: true, render: true };
        }
      }
      if (this.layout === undefined && event.type === 'wheel') {
        return this.handleInlineWheel(event);
      }
      return undefined;
    }

    if (part !== 'body') {
      if (this.layout === undefined && event.type === 'wheel') {
        return this.handleInlineWheel(event);
      }
      return undefined;
    }

    if (this.layout === undefined && event.type === 'wheel') {
      return this.handleInlineWheel(event);
    }
    // Docked, the body scroll view is above this view and owns the wheel.
    if (event.type === 'wheel') return undefined;

    if (this.isSubmitTab()) {
      this.submitMouse.setRegions(this.submitActionRegions);
      return this.submitMouse.handleMouse(event);
    }

    if (this.isEditingOther()) {
      if (
        (event.type === 'press' || event.type === 'click') &&
        event.y === this.editingOtherRow &&
        event.button === 'left'
      ) {
        const inputResult = inputPressAt(this.otherInput, event, {
          row: this.editingOtherRow,
          column: this.editingOtherPrefixWidth,
        });
        if (inputResult !== undefined) return inputResult;
        return { handled: true };
      }
      this.optionEditingMouse.setRegions(this.optionRegions);
      return this.optionEditingMouse.handleMouse(event);
    }

    this.optionMouse.setRegions(this.optionRegions);
    return this.optionMouse.handleMouse(event);
  }

  /**
   * Wheel paging for the inline dialog: the pointer anywhere in the dialog
   * steps the cursor, the way the keyboard's ↑/↓ does. Docked, the body's
   * scroll view takes the wheel instead, so scrolling wins over stepping.
   */
  private handleInlineWheel(event: TuiMouseEvent): TuiMouseEventResult {
    const direction = this.panelMouse.wheel(event);
    if (direction === 0 || this.isEditingOther()) return { handled: true };
    if (this.isSubmitTab()) {
      const actions = getSubmitActions();
      this.submitActionIdx = (this.submitActionIdx + direction + actions.length) % actions.length;
    } else {
      this.moveQuestionCursor(direction);
    }
    return { handled: true, render: true };
  }

  private optionCursor(): ListCursor<DisplayOption> {
    return {
      items: () => {
        const questionIdx = this.currentQuestionIndex();
        return questionIdx === undefined ? [] : this.displayOptions(questionIdx);
      },
      selectedIndex: () => this.currentCursor(),
      pageCount: () => 1,
      moveTo: (index) => {
        const questionIdx = this.currentQuestionIndex();
        if (questionIdx !== undefined) this.cursors[questionIdx] = index;
      },
      page: () => {},
    };
  }

  private optionIndexOf(option: DisplayOption): number | undefined {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return undefined;
    const options = this.displayOptions(questionIdx);
    return options.findIndex((candidate) => candidate.label === option.label);
  }

  /** Leave the inline editor and keep the draft, for a click that goes elsewhere. */
  private blurOtherInput(): void {
    if (!this.isEditingOther()) return;
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx !== undefined) this.syncOtherDraft(questionIdx);
    this.editingOther = false;
  }

  // ── State mutation ────────────────────────────────────────────────

  private gotoTab(target: number): void {
    const total = this.totalTabs();
    if (total <= 0) return;

    const wrapped = ((target % total) + total) % total;
    if (wrapped === this.currentTab) return;

    this.currentTab = wrapped;
    this.editingOther = false;
    this.reviewMessage = undefined;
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

    const next = (this.currentCursor() + delta + total) % total;
    this.cursors[questionIdx] = next;
    this.reviewMessage = undefined;
    this.pendingEnsureCursor = true;
    this.ensureOptionVisible(next);
  }

  private ensureOptionVisible(optionIdx: number): void {
    const region = this.optionRegions.find((item) => item.index === optionIdx);
    if (region !== undefined) this.ensureBodyVisible(region.start, region.end);
  }

  private ensureSubmitActionVisible(actionIdx: number): void {
    const region = this.submitActionRegions.find((item) => item.index === actionIdx);
    if (region !== undefined) this.ensureBodyVisible(region.start, region.end);
  }

  private activateQuestionOption(
    optionIdx: number,
    method?: QuestionSubmissionMethod,
  ): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    this.cursors[questionIdx] = optionIdx;
    this.editingOther = false;
    this.reviewMessage = undefined;

    if (this.isOtherOption(questionIdx, optionIdx)) {
      if (question.multi_select && this.multiSelections[questionIdx]?.has(optionIdx)) {
        this.multiSelections[questionIdx].delete(optionIdx);
        this.lastAnswerMethod = method;
        this.updateAnswer(questionIdx);
        this.pendingEnsureCursor = true;
        this.ensureOptionVisible(optionIdx);
        return;
      }
      this.enterOtherInput(questionIdx);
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

  private enterOtherInput(questionIdx: number): void {
    const otherIdx = this.otherOptionIndex(questionIdx);
    this.cursors[questionIdx] = otherIdx;
    this.editingOther = true;
    const draft = this.otherDraftValue(questionIdx);
    this.otherInput.setValue(draft);
    this.otherInput.setCursor(draft.length);
    this.reviewMessage = undefined;
    this.pendingEnsureCursor = true;
    this.ensureOptionVisible(otherIdx);
  }

  private commitOtherInput(rawValue: string | undefined, method: QuestionSubmissionMethod): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    const value = (rawValue ?? this.otherInput.getValue()).trim();
    if (value.length === 0) return;

    this.otherInput.setValue(value);
    this.otherDrafts[questionIdx] = value;
    this.committedOtherValues[questionIdx] = value;

    if (question.multi_select) {
      this.multiSelections[questionIdx]?.add(this.otherOptionIndex(questionIdx));
    } else {
      this.singleSelections[questionIdx] = this.otherOptionIndex(questionIdx);
    }

    this.lastAnswerMethod = method;
    this.updateAnswer(questionIdx);
    this.editingOther = false;
    this.reviewMessage = undefined;

    if (!question.multi_select) this.advanceAfterSingleSelect(questionIdx);
  }

  private advanceAfterSingleSelect(questionIdx: number): void {
    const next = this.findNextUnansweredAfter(questionIdx);
    this.currentTab = next ?? this.submitTabIndex();
    this.editingOther = false;
    this.reviewMessage = undefined;
    this.scrollBodyToTop();
    if (this.isSubmitTab()) {
      this.submitActionIdx = 0;
      this.pendingEnsureSubmit = true;
    } else {
      this.pendingEnsureCursor = this.currentCursor() > 0;
    }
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
    method?: QuestionSubmissionMethod,
  ): void {
    if (actionIdx === 1) {
      this.onAnswer({ answers: [] });
      return;
    }

    this.reviewMessage = undefined;
    this.emitAnswers(method);
  }

  private emitAnswers(method?: QuestionSubmissionMethod): void {
    // Dense array: unanswered slots become '' (the consumer skips empty
    // strings) so no sparse holes can misalign positional consumers.
    const out: string[] = [];
    for (let i = 0; i < this.answers.length; i++) {
      const answer = this.answers[i];
      out[i] = answer !== undefined && answer.length > 0 ? answer : '';
    }
    const resolvedMethod = this.lastAnswerMethod ?? method;
    this.onAnswer(
      resolvedMethod === undefined ? { answers: out } : { answers: out, method: resolvedMethod },
    );
  }

  // ── Render ────────────────────────────────────────────────────────

  protected renderPart(part: DockPart, width: number): string[] {
    this.otherInput.focused = this.focused && this.isEditingOther();
    const lines =
      part === 'head'
        ? this.renderHead(width)
        : part === 'body'
          ? this.padFullscreenBody(
              this.isSubmitTab() ? this.renderSubmitBody(width) : this.renderQuestionBody(width),
              width,
            )
          : this.renderFoot(width);
    // Faded while another panel holds the keyboard or the terminal window is
    // inactive: a question the user cannot read is a question they cannot
    // answer.
    return this.focused && this.isTerminalFocused()
      ? lines
      : lines.map((line) => currentTheme.fade(line));
  }

  private padFullscreenBody(lines: string[], width: number): string[] {
    if (this.layout === undefined) return lines;
    const targetRows = this.measureStableBodyRows(width);
    if (lines.length >= targetRows) return lines;
    const padded = [...lines];
    while (padded.length < targetRows) padded.push('');
    return padded;
  }

  private measureStableBodyRows(width: number): number {
    if (this.layout === undefined) return 0;
    const renderWidth = Math.max(1, width);
    let tallest = this.measureSubmitBodyRows(renderWidth);
    for (let i = 0; i < this.request.data.questions.length; i++) {
      tallest = Math.max(tallest, this.measureQuestionBodyRows(i, renderWidth));
    }
    return Math.min(this.layout.maxBodyRows, tallest);
  }

  private measureQuestionBodyRows(questionIdx: number, renderWidth: number): number {
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return 0;
    const countWrapped = (prefixLen: number, text: string): number =>
      wrapTextWithAnsi(text, Math.max(1, renderWidth - prefixLen)).length;

    let rows = countWrapped(3, question.question) + 2;
    if (question.body !== undefined && question.body.trim().length > 0) {
      rows += 1;
      for (const bodyLine of question.body.trim().split('\n')) {
        rows += countWrapped(3, bodyLine);
      }
    }
    rows += 1;
    const options = this.displayOptions(questionIdx);
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      if (option === undefined) continue;
      const digits = String(i + 1).length;
      const prefixLen = question.multi_select ? 5 + digits : 7 + digits;
      rows += countWrapped(prefixLen, option.label);
      if (option.description !== undefined && option.description.length > 0) {
        rows += countWrapped(8, option.description);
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
    rows += 3 + getSubmitActions().length;
    return rows;
  }

  private rule(width: number): string {
    return currentTheme.fg(this.focused ? 'primary' : 'border', '─'.repeat(width));
  }

  private renderHead(width: number): string[] {
    const renderWidth = Math.max(1, width);
    const lines: string[] = [
      this.rule(renderWidth),
      currentTheme.boldFg('primary', t('tui.dialogs.questionDialog.title')),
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
    const success = (text: string) => currentTheme.fg('success', text);

    const renderWidth = Math.max(1, width);
    const lines: string[] = [];

    appendWrapped(lines, ' ? ', '   ', question.question, renderWidth, accent);
    if (this.isEditingOther()) {
      lines.push(dim(`   ${t('tui.dialogs.questionDialog.typeAnswerHint')}`));
    }

    if (question.body !== undefined && question.body.trim().length > 0) {
      lines.push('');
      const bodyLines = question.body.trim().split('\n');
      const visibleBodyLines =
        this.layout === undefined ? bodyLines.slice(0, MAX_BODY_LINES) : bodyLines;
      for (const bodyLine of visibleBodyLines) {
        appendWrapped(lines, '   ', '   ', bodyLine, renderWidth, dim);
      }
      if (this.layout === undefined && bodyLines.length > visibleBodyLines.length) {
        lines.push(
          dim(
            `   ${t('tui.dialogs.questionDialog.moreLines', {
              count: bodyLines.length - visibleBodyLines.length,
            })}`,
          ),
        );
      }
    }

    lines.push('');

    const options = this.displayOptions(questionIdx);
    const cursor = this.currentCursor();
    const visibleStart =
      this.layout === undefined ? this.computeVisibleStart(cursor, options.length) : 0;
    const visibleEnd =
      this.layout === undefined
        ? Math.min(options.length, visibleStart + this.maxVisibleOptions)
        : options.length;
    const multiSet = this.multiSelections[questionIdx] ?? new Set<number>();
    const singleSelection = this.singleSelections[questionIdx];
    const regions: ListRowRegion[] = [];

    for (let i = visibleStart; i < visibleEnd; i++) {
      const option = options[i];
      if (option === undefined) continue;
      const startRow = lines.length;
      const num = i + 1;
      const isCursor = i === cursor;
      const isOther = option.kind === 'other';
      const isSelected = question.multi_select ? multiSet.has(i) : singleSelection === i;

      if (this.isEditingOther() && isCursor && isOther) {
        this.editingOtherRow = lines.length;
        lines.push(this.renderEditingOtherLine(renderWidth, questionIdx, option, num, isSelected));
        regions.push({ start: startRow, end: lines.length, index: i });
        continue;
      }

      const label = this.renderOptionLabel(questionIdx, option, isCursor);

      let tone: (s: string) => string;
      let prefix: string;
      if (question.multi_select) {
        const checked = isSelected ? '✓' : ' ';
        prefix = `  [${checked}] `;
        if (isSelected && isCursor) tone = (s) => currentTheme.boldFg('success', s);
        else if (isSelected) tone = success;
        else if (isCursor) tone = accent;
        else tone = dim;
      } else if (isSelected && this.isAnswered(questionIdx)) {
        prefix = isCursor ? `  → [${String(num)}] ` : `    [${String(num)}] `;
        tone = isCursor ? (s) => currentTheme.boldFg('success', s) : success;
      } else if (isCursor) {
        prefix = `  → [${String(num)}] `;
        tone = accent;
      } else {
        prefix = `    [${String(num)}] `;
        tone = dim;
      }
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
          `   ${t('tui.dialogs.questionDialog.showing', {
            from: visibleStart + 1,
            to: visibleEnd,
            total: options.length,
          })}`,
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
    const text = (t: string) => currentTheme.fg('text', t);
    const warning = (text: string) => currentTheme.fg('warning', text);

    const renderWidth = Math.max(1, width);
    const lines: string[] = [currentTheme.boldFg('text', ` ${getReviewTitle()}`)];
    const reviewWarning =
      this.reviewMessage ?? (this.hasUnansweredQuestions() ? getUnansweredWarning() : undefined);
    if (reviewWarning !== undefined) {
      lines.push(warning(`  ${reviewWarning}`));
    }
    lines.push('');

    for (let i = 0; i < this.request.data.questions.length; i++) {
      const question = this.request.data.questions[i];
      if (question === undefined) continue;
      const answer = this.answers[i];
      appendWrapped(lines, `  ${dim('Q')}  `, '       ', question.question, renderWidth);
      if (answer !== undefined && answer.length > 0) {
        appendWrapped(lines, `  ${accent('→')}  `, '       ', text(answer), renderWidth);
      } else {
        lines.push(`  ${dim('→')}  ${dim(getNotAnsweredLabel())}`);
      }
    }

    lines.push('');
    lines.push(text(` ${getSubmitPrompt()}`));
    lines.push('');

    const submitActions = getSubmitActions();
    const actionRegions: ListRowRegion[] = [];
    for (let i = 0; i < submitActions.length; i++) {
      const label = submitActions[i];
      if (label === undefined) continue;
      const row = lines.length;
      const num = i + 1;
      if (i === this.submitActionIdx) {
        lines.push(accent(`  → [${String(num)}] ${label}`));
      } else {
        lines.push(dim(`    [${String(num)}] ${label}`));
      }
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
    const hint = this.focused
      ? questionIdx === undefined
        ? this.buildSubmitHint(dim)
        : this.buildQuestionHint(dim, questionIdx)
      : dim(`  ${t('tui.dialogs.questionDialog.hintBackToQuestion')}`);
    return ['', hint, this.rule(renderWidth)].map((line) => truncateToWidth(line, width));
  }

  private pushTabs(lines: string[], width: number): void {
    const dim = (text: string) => currentTheme.fg('textDim', text);
    const active = (text: string) => currentTheme.bg('primary', currentTheme.boldFg('text', text));

    const cells: Array<{ readonly text: string; readonly index: number }> = [];
    for (let i = 0; i < this.request.data.questions.length; i++) {
      const question = this.request.data.questions[i];
      if (question === undefined) continue;
      const label =
        question.header !== undefined && question.header.length > 0
          ? question.header
          : t('tui.dialogs.questionDialog.questionPrefix', { number: i + 1 });
      if (i === this.currentTab) cells.push({ text: active(` ${label} `), index: i });
      else if (this.isAnswered(i))
        cells.push({ text: currentTheme.fg('success', `(✓) ${label}`), index: i });
      else cells.push({ text: dim(`(○) ${label}`), index: i });
    }

    const submitIndex = this.request.data.questions.length;
    const submitLabel = t('tui.dialogs.questionDialog.submitTab');
    cells.push({
      text: this.isSubmitTab() ? active(` ${submitLabel} `) : dim(` ${submitLabel} `),
      index: submitIndex,
    });

    const strip = layoutStyledTabStrip({
      segments: cells.map((cell) => cell.text),
      activeIndex: this.currentTab,
      width,
      separator: '  ',
      styleMarker: dim,
    });
    this.tabRow = lines.length;
    this.tabSpans = strip.spans;
    this.tabCellIndices = cells.map((cell) => cell.index);
    lines.push(strip.text);
  }

  private buildQuestionHint(dim: (s: string) => string, questionIdx: number): string {
    if (this.isEditingOther()) {
      const parts: string[] = [
        t('tui.dialogs.questionDialog.hintEdit.typeAnswer'),
        t('tui.dialogs.questionDialog.hintEdit.save'),
        ...(this.totalTabs() > 1 ? [t('tui.dialogs.questionDialog.hintEdit.tabSwitch')] : []),
        t('tui.dialogs.questionDialog.hintEdit.cancel'),
      ];
      return dim(`  ${parts.join('  ')}`);
    }

    const optionCount = Math.min(this.displayOptions(questionIdx).length, NUMBER_KEYS.length);
    const numberHint = optionCount <= 1 ? '1' : `1-${String(optionCount)}`;
    const question = this.request.data.questions[questionIdx];
    if (question === undefined)
      return dim(`  ${t('tui.dialogs.questionDialog.hintQuestion.cancel')}`);

    const actionKey = question.multi_select
      ? 'tui.dialogs.questionDialog.hintQuestion.toggle'
      : 'tui.dialogs.questionDialog.hintQuestion.choose';
    const parts: string[] = [
      t('tui.dialogs.questionDialog.hintQuestion.navigate'),
      t(actionKey, { range: numberHint }),
    ];
    if (this.totalTabs() > 1) parts.push(t('tui.dialogs.questionDialog.hintQuestion.tabSwitch'));
    parts.push(t('tui.dialogs.questionDialog.hintQuestion.cancel'));
    return dim(`  ${parts.join('  ')}`);
  }

  private buildSubmitHint(dim: (s: string) => string): string {
    const parts: string[] = [
      t('tui.dialogs.questionDialog.hintSubmit.navigate'),
      t('tui.dialogs.questionDialog.hintSubmit.choose'),
      t('tui.dialogs.questionDialog.hintSubmit.confirm'),
    ];
    if (this.totalTabs() > 1) parts.push(t('tui.dialogs.questionDialog.hintSubmit.tabSwitch'));
    parts.push(t('tui.dialogs.questionDialog.hintSubmit.cancel'));
    return dim(`  ${parts.join('  ')}`);
  }

  private computeVisibleStart(cursor: number, total: number): number {
    if (total <= this.maxVisibleOptions) return 0;
    const half = Math.floor(this.maxVisibleOptions / 2);
    const max = Math.max(0, total - this.maxVisibleOptions);
    return Math.max(0, Math.min(cursor - half, max));
  }

  // ── Helpers ───────────────────────────────────────────────────────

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
        label: question.other_label?.length ? question.other_label : getDefaultOtherLabel(),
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

  private renderOptionLabel(questionIdx: number, option: DisplayOption, isCursor: boolean): string {
    if (option.kind !== 'other') return option.label;

    const value = this.otherDraftValue(questionIdx);
    if (this.isEditingOther() && isCursor) {
      return `${option.label}: ${value ?? ''}█`;
    }
    if (value !== undefined && value.length > 0) return `${option.label}: ${value}`;
    return option.label;
  }

  private renderEditingOtherLine(
    width: number,
    questionIdx: number,
    option: DisplayOption,
    num: number,
    isSelected: boolean,
  ): string {
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return option.label;

    let prefix: string;
    if (question.multi_select) {
      const checked = isSelected ? '✓' : ' ';
      const body = `  [${checked}] ${option.label}: `;
      prefix = isSelected ? currentTheme.boldFg('success', body) : currentTheme.fg('primary', body);
    } else {
      const body = `  → [${String(num)}] ${option.label}: `;
      prefix =
        isSelected && this.isAnswered(questionIdx)
          ? currentTheme.boldFg('success', body)
          : currentTheme.fg('primary', body);
    }

    const prefixWidth = visibleWidth(prefix);
    this.editingOtherPrefixWidth = prefixWidth;
    const inputWidth = Math.max(2, width - prefixWidth);
    const inputLine = this.otherInput.render(inputWidth)[0] ?? '';
    return prefix + inputLine;
  }

  private otherDraftValue(questionIdx: number): string {
    return this.otherDrafts[questionIdx] ?? this.committedOtherValues[questionIdx] ?? '';
  }

  private syncOtherDraft(questionIdx: number): void {
    this.otherDrafts[questionIdx] = this.otherInput.getValue();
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
    this.otherInput.invalidate();
  }
}
