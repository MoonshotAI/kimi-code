import {
  Input,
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
import { normalizeCapsLockedCtrl } from '#/tui/components/editor/custom-editor';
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

import {
  blankRow,
  fadeUnlessFocused,
  indented,
  PointerPressTracker,
  showText,
  singleLine,
} from './dialog-elements';
import {
  bindHoverBackground,
  DockInputSection,
  DomTabStrip,
  handleDockCommonKeyDown,
  syncControlFocus,
  tokenThemeColor,
  type TabStripItem,
} from './form-elements';

const NUMBER_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const MAX_BODY_LINES = 12;
const DEFAULT_OTHER_LABEL = 'Other';
const NOT_ANSWERED_LABEL = 'Not answered';
const REVIEW_TITLE = 'Review your answer before submit';
const SUBMIT_PROMPT = 'Ready to submit your answers?';
const UNANSWERED_WARNING = 'Some questions are still unanswered.';
const SUBMIT_ACTIONS = ['Submit', 'Cancel'] as const;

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

function prefixedWrappedRow(
  prefixText: string,
  prefixStyle: { readonly color: ColorToken; readonly bold?: boolean },
  bodyText: string,
  bodyStyle: { readonly color: ColorToken; readonly bold?: boolean },
): Box {
  const row = new Box();
  row.style.flexDirection = 'row';
  const prefix = singleLine(prefixText, {
    color: themeColor(prefixStyle.color),
    bold: prefixStyle.bold,
    flexShrink: 0,
    userSelect: 'none',
  });
  const text = new TextBlock(bodyText);
  Object.assign(text.style, {
    flexGrow: 1,
    flexBasis: 0,
    color: themeColor(bodyStyle.color),
    bold: bodyStyle.bold,
  });
  row.append(prefix, text);
  return row;
}

interface QuestionOptionDom {
  readonly index: number;
  readonly container: Box;
  readonly normalBox: Box;
  readonly prefix: TextBlock;
  readonly label: TextBlock;
  readonly descBox: Box | undefined;
  readonly editRow: Box | undefined;
  readonly editPrefix: TextBlock | undefined;
  readonly paintHover: () => void;
}

interface SubmitActionDom {
  readonly index: number;
  readonly row: Box;
  readonly line: TextBlock;
  readonly paintHover: () => void;
}

interface SubmitAnswerDom {
  readonly answerPrefix: TextBlock;
  readonly answerText: TextBlock;
}

interface QuestionDomElements {
  readonly head: Box;
  readonly tabs: DomTabStrip;
  readonly body: Box;
  readonly foot: Box;
  readonly hint: TextBlock;
  readonly otherInput: DomInput;
  bodyStructureKey: string;
  otherGuideRow: Box | undefined;
  optionDoms: QuestionOptionDom[];
  showingRangeRow: Box | undefined;
  showingRangeText: TextBlock | undefined;
  submitWarningRow: Box | undefined;
  submitWarningText: TextBlock | undefined;
  submitAnswerDoms: SubmitAnswerDom[];
  submitActionDoms: SubmitActionDom[];
  laidOutHeadWidth: number;
  laidOutBodyWidth: number;
  lastTerminalFocused: boolean;
}

export class QuestionDialogComponent extends DockInputSection<QuestionDomElements> {
  private readonly request: PendingQuestion;
  private readonly onAnswer: (response: QuestionPanelResponse) => void;
  private readonly maxVisibleOptions: number;
  private readonly otherInput = new Input({ prompt: '' });
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();

  private currentTab = 0;
  private submitActionIdx = 0;
  private editingOther = false;
  private pendingEnsureCursor = false;
  private pendingEnsureSubmit = false;
  private reviewMessage: string | undefined;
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
  }

  override consumeOverflowChange(): boolean {
    let changed = super.consumeOverflowChange();
    const dom = this.dom;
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
    Object.assign(head.style, { borderTopStyle: 'solid' });
    const tabs = new DomTabStrip({
      separator: '  ',
      shownAt: this.shownAt,
      active: () => this.isFocused,
      onSelect: (targetTab) => {
        const questionIdx = this.currentQuestionIndex();
        if (this.isEditingOther() && questionIdx !== undefined) {
          this.syncOtherDraft(questionIdx);
        }
        this.gotoTab(targetTab);
        this.syncDom(true);
      },
      onWheelStep: (delta) => {
        const questionIdx = this.currentQuestionIndex();
        if (this.isEditingOther() && questionIdx !== undefined) {
          this.syncOtherDraft(questionIdx);
        }
        this.gotoTab(this.currentTab + delta);
        this.syncDom(true);
      },
    });
    head.append(
      indented(1, singleLine('question', { color: themeColor('primary'), bold: true })),
      blankRow(),
      tabs.box,
      blankRow(),
    );

    const body = new Box();
    this.press.watch(body);

    const otherInput = new DomInput();
    Object.assign(otherInput.style, {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 2,
      color: themeColor('text'),
    });
    otherInput.addEventListener('input', () => {
      const questionIdx = this.currentQuestionIndex();
      if (questionIdx === undefined) return;
      this.otherInput.setValue(otherInput.value);
      this.otherDrafts[questionIdx] = otherInput.value;
      this.reviewMessage = undefined;
    });

    body.addEventListener('keydown', (event) => {
      if (
        handleDockCommonKeyDown(event, {
          onFocusUpdates: this.onFocusUpdates,
          onCancel: () => this.onAnswer({ answers: [] }),
          onToggleToolOutput: this.onToggleToolOutput,
          allowScroll: this.layout !== undefined,
          onScroll: (lines) => this.scrollBody(lines),
        })
      ) {
        return;
      }
      if (!this.isEditingOther()) return;
      const questionIdx = this.currentQuestionIndex();
      if (questionIdx === undefined) return;
      if (matchesKey(event.sequence, Key.tab)) {
        event.preventDefault();
        this.syncOtherDraft(questionIdx);
        this.editingOther = false;
        this.gotoTab(this.currentTab + 1);
        this.syncDom(true);
        return;
      }
      if (matchesKey(event.sequence, Key.up)) {
        event.preventDefault();
        this.syncOtherDraft(questionIdx);
        this.editingOther = false;
        this.moveQuestionCursor(-1);
        this.syncDom(true);
        return;
      }
      if (matchesKey(event.sequence, Key.down)) {
        event.preventDefault();
        this.syncOtherDraft(questionIdx);
        this.editingOther = false;
        this.moveQuestionCursor(1);
        this.syncDom(true);
        return;
      }
      if (matchesKey(event.sequence, Key.enter)) {
        event.preventDefault();
        this.commitOtherInput(otherInput.value, 'enter');
        this.syncDom(true);
      }
    });

    const foot = new Box();
    Object.assign(foot.style, { borderBottomStyle: 'solid' });
    const hint = singleLine('', { color: themeColor('textDim'), userSelect: 'none' });
    foot.append(blankRow(), indented(2, hint));

    return {
      head,
      tabs,
      body,
      foot,
      hint,
      otherInput,
      bodyStructureKey: '',
      otherGuideRow: undefined,
      optionDoms: [],
      showingRangeRow: undefined,
      showingRangeText: undefined,
      submitWarningRow: undefined,
      submitWarningText: undefined,
      submitAnswerDoms: [],
      submitActionDoms: [],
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
      : `Q${String(index + 1)}`;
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
        items.push({ text: `(○) ${label}`, tone: 'textDim' });
      }
    }
    items.push({ text: ' Submit ', tone: 'textDim' });
    return items;
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;

    const termFocused = this.isTerminalFocused();
    dom.lastTerminalFocused = termFocused;
    const active = this.isFocused && termFocused;
    const borderToken = this.isFocused ? 'primary' : 'border';
    dom.head.style.borderColor = tokenThemeColor(borderToken);
    dom.foot.style.borderColor = tokenThemeColor(borderToken);
    fadeUnlessFocused(dom.head, active);
    fadeUnlessFocused(dom.body, active);
    fadeUnlessFocused(dom.foot, active);

    const headMeasured =
      dom.laidOutHeadWidth > 0 ? dom.laidOutHeadWidth : dom.head.getBoundingClientRect().width;
    dom.tabs.sync(this.buildDomTabItems(), this.currentTab, headMeasured);

    const bodyMeasured =
      dom.laidOutBodyWidth > 0 ? dom.laidOutBodyWidth : dom.body.getBoundingClientRect().width;
    if (this.layout !== undefined) {
      dom.body.style.minHeight = this.measureStableBodyRows(bodyMeasured > 0 ? bodyMeasured : 80);
    } else {
      dom.body.style.minHeight = undefined;
    }

    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) {
      this.syncSubmitBodyDom(dom);
    } else {
      this.syncQuestionBodyDom(dom, questionIdx);
    }

    const plainDim = (text: string): string => text;
    const rawHint = this.isFocused
      ? questionIdx === undefined
        ? this.buildSubmitHint(plainDim)
        : this.buildQuestionHint(plainDim, questionIdx)
      : '  esc back to question';
    showText(dom.hint, rawHint.trimStart());

    const editingActive = this.isEditingOther();
    syncControlFocus(
      [{ element: dom.otherInput, active: editingActive }],
      moveFocus && this.isFocused,
    );

    if (this.pendingEnsureCursor && questionIdx !== undefined) {
      const target = dom.optionDoms.find((entry) => entry.index === this.currentCursor())?.container;
      if (target !== undefined && dom.body.isConnected) {
        this.pendingEnsureCursor = false;
        this.ensureBodyElementVisible(target);
      }
    }
    if (this.pendingEnsureSubmit && questionIdx === undefined) {
      const target = dom.submitActionDoms[this.submitActionIdx]?.row;
      if (target !== undefined && dom.body.isConnected) {
        this.pendingEnsureSubmit = false;
        this.ensureBodyElementVisible(target);
      }
    }
  }

  private syncQuestionBodyDom(dom: QuestionDomElements, questionIdx: number): void {
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) {
      dom.bodyStructureKey = 'empty';
      dom.otherGuideRow = undefined;
      dom.optionDoms = [];
      dom.showingRangeRow = undefined;
      dom.showingRangeText = undefined;
      dom.submitWarningRow = undefined;
      dom.submitWarningText = undefined;
      dom.submitAnswerDoms = [];
      dom.submitActionDoms = [];
      dom.body.replaceChildren();
      return;
    }

    const options = this.displayOptions(questionIdx);
    const cursor = this.currentCursor();
    const { start: visibleStart, end: visibleEnd } = this.visibleOptionRange(
      options.length,
      cursor,
    );

    const structureKey = `q:${String(questionIdx)}:${String(options.length)}`;
    if (dom.bodyStructureKey !== structureKey) {
      dom.bodyStructureKey = structureKey;
      dom.optionDoms = [];
      dom.showingRangeRow = undefined;
      dom.showingRangeText = undefined;
      dom.submitWarningRow = undefined;
      dom.submitWarningText = undefined;
      dom.submitAnswerDoms = [];
      dom.submitActionDoms = [];

      const otherGuideRow = indented(
        3,
        singleLine('Type your answer, then press Enter to save.', {
          color: themeColor('textDim'),
        }),
      );
      dom.otherGuideRow = otherGuideRow;

      const children: Box[] = [
        prefixedWrappedRow(' ? ', { color: 'primary' }, question.question, { color: 'primary' }),
        otherGuideRow,
      ];

      const bodySlice = this.visibleQuestionBodySlice(questionIdx);
      if (bodySlice.visible.length > 0) {
        children.push(blankRow());
        for (const line of bodySlice.visible) {
          const block = new TextBlock(line);
          block.style.color = themeColor('textDim');
          children.push(indented(3, block));
        }
        if (bodySlice.hiddenCount > 0) {
          children.push(
            indented(
              3,
              singleLine(`… ${String(bodySlice.hiddenCount)} more lines`, {
                color: themeColor('textDim'),
              }),
            ),
          );
        }
      }

      children.push(blankRow());

      for (let i = 0; i < options.length; i++) {
        const option = options[i];
        if (option === undefined) continue;
        const isOther = option.kind === 'other';

        const prefix = singleLine('', { flexShrink: 0, userSelect: 'none' });
        const label = new TextBlock('');
        Object.assign(label.style, { flexGrow: 1, flexBasis: 0 });
        const labelRow = new Box();
        labelRow.style.flexDirection = 'row';
        labelRow.append(prefix, label);

        let descBox: Box | undefined;
        if (option.description !== undefined && option.description.length > 0) {
          const desc = new TextBlock(option.description);
          desc.style.color = themeColor('textDim');
          descBox = indented(8, desc);
        }

        const normalBox = new Box();
        normalBox.append(labelRow, ...(descBox === undefined ? [] : [descBox]));

        let editRow: Box | undefined;
        let editPrefix: TextBlock | undefined;
        if (isOther) {
          editRow = new Box();
          editRow.style.flexDirection = 'row';
          editRow.hidden = true;
          editPrefix = singleLine('', { flexShrink: 0, userSelect: 'none' });
          editRow.append(editPrefix);
          editRow.addEventListener('pointerdown', (event) => {
            if (event.button !== 'left') return;
            if (event.target !== dom.otherInput && dom.otherInput.isConnected) {
              dom.otherInput.focus();
            }
          });
        }

        const container = new Box();
        container.append(normalBox, ...(editRow === undefined ? [] : [editRow]));

        const paintHover = bindHoverBackground(
          normalBox,
          () => this.isFocused && !this.isEditingOther(),
        );

        this.press.bind(normalBox, {
          active: () => this.isFocused,
          selectOnHover: () => !this.isEditingOther(),
          shownAt: this.shownAt,
          select: () => {
            const qIdx = this.currentQuestionIndex();
            if (qIdx === undefined || this.cursors[qIdx] === i) return;
            this.cursors[qIdx] = i;
            this.syncDom(false);
          },
          activate: () => {
            const qIdx = this.currentQuestionIndex();
            if (qIdx === undefined) return;
            if (this.isEditingOther()) {
              this.syncOtherDraft(qIdx);
              this.editingOther = false;
              this.cursors[qIdx] = i;
              this.reviewMessage = undefined;
              this.pendingEnsureCursor = true;
              this.syncDom(true);
              return;
            }
            this.activateQuestionOption(i, undefined);
            this.syncDom(true);
          },
        });

        dom.optionDoms.push({
          index: i,
          container,
          normalBox,
          prefix,
          label,
          descBox,
          editRow,
          editPrefix,
          paintHover,
        });
        children.push(container);
      }

      const showingRangeText = singleLine('', { color: themeColor('textDim') });
      const showingRangeRow = indented(3, showingRangeText);
      showingRangeRow.hidden = true;
      dom.showingRangeRow = showingRangeRow;
      dom.showingRangeText = showingRangeText;
      children.push(showingRangeRow);

      dom.body.replaceChildren(...children);
    }

    if (dom.showingRangeRow !== undefined && dom.showingRangeText !== undefined) {
      const showRange =
        this.layout === undefined && (visibleEnd < options.length || visibleStart > 0);
      dom.showingRangeRow.hidden = !showRange;
      if (showRange) {
        showText(
          dom.showingRangeText,
          `showing ${String(visibleStart + 1)}-${String(visibleEnd)} of ${String(options.length)}`,
        );
      }
    }

    const editing = this.isEditingOther();
    if (dom.otherGuideRow !== undefined) {
      dom.otherGuideRow.hidden = !editing;
    }

    const multiSet = this.multiSelections[questionIdx] ?? new Set<number>();
    const singleSelection = this.singleSelections[questionIdx];

    for (const optDom of dom.optionDoms) {
      const i = optDom.index;
      const inWindow = i >= visibleStart && i < visibleEnd;
      optDom.container.hidden = !inWindow;
      if (!inWindow) continue;
      const option = options[i];
      if (option === undefined) continue;
      const num = i + 1;
      const isCursor = i === cursor;
      const isOther = option.kind === 'other';
      const isSelected = question.multi_select ? multiSet.has(i) : singleSelection === i;
      const showInlineEditor = editing && isCursor && isOther && optDom.editRow !== undefined;

      optDom.normalBox.hidden = showInlineEditor;
      if (optDom.editRow !== undefined && optDom.editPrefix !== undefined) {
        optDom.editRow.hidden = !showInlineEditor;
        if (showInlineEditor) {
          let prefixText: string;
          let prefixColor: ColorToken;
          let prefixBold = false;
          if (question.multi_select) {
            const checked = isSelected ? '✓' : ' ';
            prefixText = `  [${checked}] ${option.label}: `;
            prefixColor = isSelected ? 'success' : 'primary';
            prefixBold = isSelected;
          } else {
            prefixText = `  → [${String(num)}] ${option.label}: `;
            const answered = isSelected && this.isAnswered(questionIdx);
            prefixColor = answered ? 'success' : 'primary';
            prefixBold = answered;
          }
          showText(optDom.editPrefix, prefixText);
          Object.assign(optDom.editPrefix.style, {
            color: tokenThemeColor(prefixColor),
            bold: prefixBold,
          });
          if (dom.otherInput.parent !== optDom.editRow) {
            optDom.editRow.append(dom.otherInput);
          }
        }
      }

      if (!showInlineEditor) {
        const labelText = this.renderOptionLabel(questionIdx, option, isCursor);
        let prefixText: string;
        let color: ColorToken;
        let bold = false;
        if (question.multi_select) {
          const checked = isSelected ? '✓' : ' ';
          prefixText = `  [${checked}] `;
          if (isSelected && isCursor) {
            color = 'success';
            bold = true;
          } else if (isSelected) {
            color = 'success';
          } else if (isCursor) {
            color = 'primary';
          } else {
            color = 'textDim';
          }
        } else if (isSelected && this.isAnswered(questionIdx)) {
          prefixText = isCursor ? `  → [${String(num)}] ` : `    [${String(num)}] `;
          color = 'success';
          bold = isCursor;
        } else if (isCursor) {
          prefixText = `  → [${String(num)}] `;
          color = 'primary';
        } else {
          prefixText = `    [${String(num)}] `;
          color = 'textDim';
        }
        showText(optDom.prefix, prefixText);
        Object.assign(optDom.prefix.style, { color: tokenThemeColor(color), bold });
        showText(optDom.label, labelText);
        Object.assign(optDom.label.style, { color: tokenThemeColor(color), bold });
        optDom.paintHover();
      }
    }
  }

  private syncSubmitBodyDom(dom: QuestionDomElements): void {
    if (dom.bodyStructureKey !== 'submit') {
      dom.bodyStructureKey = 'submit';
      dom.otherGuideRow = undefined;
      dom.optionDoms = [];
      dom.showingRangeRow = undefined;
      dom.showingRangeText = undefined;
      dom.submitAnswerDoms = [];
      dom.submitActionDoms = [];

      const warningText = singleLine('', { color: themeColor('warning') });
      const warningRow = indented(2, warningText);
      dom.submitWarningRow = warningRow;
      dom.submitWarningText = warningText;

      const children: Box[] = [
        indented(1, singleLine(REVIEW_TITLE, { color: themeColor('text'), bold: true })),
        warningRow,
        blankRow(),
      ];

      for (let i = 0; i < this.request.data.questions.length; i++) {
        const question = this.request.data.questions[i];
        if (question === undefined) continue;
        children.push(
          prefixedWrappedRow('  Q  ', { color: 'textDim' }, question.question, { color: 'text' }),
        );
        const answerPrefix = singleLine('  →  ', { flexShrink: 0, userSelect: 'none' });
        const answerText = new TextBlock('');
        Object.assign(answerText.style, { flexGrow: 1, flexBasis: 0 });
        const answerRow = new Box();
        answerRow.style.flexDirection = 'row';
        answerRow.append(answerPrefix, answerText);
        dom.submitAnswerDoms.push({ answerPrefix, answerText });
        children.push(answerRow);
      }

      children.push(
        blankRow(),
        indented(1, singleLine(SUBMIT_PROMPT, { color: themeColor('text') })),
        blankRow(),
      );

      SUBMIT_ACTIONS.forEach((_label, idx) => {
        const row = new Box();
        const line = singleLine('');
        row.append(line);
        const paintHover = bindHoverBackground(row, () => this.isFocused);
        this.press.bind(row, {
          active: () => this.isFocused,
          shownAt: this.shownAt,
          select: () => {
            if (this.submitActionIdx !== idx) {
              this.submitActionIdx = idx;
              this.syncDom(false);
            }
          },
          activate: () => {
            this.submitActionIdx = idx;
            this.executeSubmitAction(idx, undefined);
          },
        });
        dom.submitActionDoms.push({ index: idx, row, line, paintHover });
        children.push(row);
      });

      dom.body.replaceChildren(...children);
    }

    const reviewWarning =
      this.reviewMessage ?? (this.hasUnansweredQuestions() ? UNANSWERED_WARNING : undefined);
    if (dom.submitWarningRow !== undefined && dom.submitWarningText !== undefined) {
      dom.submitWarningRow.hidden = reviewWarning === undefined;
      showText(dom.submitWarningText, reviewWarning ?? '');
    }

    let answerDomIdx = 0;
    for (let i = 0; i < this.request.data.questions.length; i++) {
      if (this.request.data.questions[i] === undefined) continue;
      const entry = dom.submitAnswerDoms[answerDomIdx++];
      if (entry === undefined) continue;
      const answer = this.answers[i];
      const answered = answer !== undefined && answer.length > 0;
      entry.answerPrefix.style.color = tokenThemeColor(answered ? 'primary' : 'textDim');
      showText(entry.answerText, answered ? answer : NOT_ANSWERED_LABEL);
      entry.answerText.style.color = tokenThemeColor(answered ? 'text' : 'textDim');
    }

    for (const actionDom of dom.submitActionDoms) {
      const idx = actionDom.index;
      const label = SUBMIT_ACTIONS[idx] ?? '';
      const isCursor = idx === this.submitActionIdx;
      const num = idx + 1;
      showText(
        actionDom.line,
        isCursor ? `  → [${String(num)}] ${label}` : `    [${String(num)}] ${label}`,
      );
      actionDom.line.style.color = tokenThemeColor(isCursor ? 'primary' : 'textDim');
      actionDom.paintHover();
    }
  }

  handleInput(data: string): void {
    if (matchesKey(normalizeCapsLockedCtrl(data), Key.ctrl('n')) && this.onFocusUpdates?.() === true) {
      return;
    }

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

    if (this.layout !== undefined && (matchesKey(data, 'shift+up') || matchesKey(data, 'shift+down'))) {
      this.scrollBody(matchesKey(data, 'shift+up') ? -1 : 1);
      return;
    }

    if (this.isEditingOther()) {
      this.handleOtherInput(data);
      this.syncDom(true);
      return;
    }

    if (this.isSubmitTab()) {
      this.handleSubmitInput(data);
      this.syncDom(false);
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
      this.syncDom(false);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.moveQuestionCursor(1);
      this.syncDom(false);
      return;
    }

    if (this.handleTabSwitchKey(data)) {
      this.syncDom(true);
      return;
    }

    if (matchesKey(data, Key.enter)) {
      this.activateQuestionOption(this.currentCursor(), 'enter');
      this.syncDom(true);
      return;
    }

    const printable = decodeKittyPrintable(data) ?? data;
    const numIdx = NUMBER_KEYS.indexOf(printable);
    if (numIdx >= 0 && numIdx < optionCount) {
      this.cursors[questionIdx] = numIdx;
      this.activateQuestionOption(numIdx, 'number_key');
      this.syncDom(true);
      return;
    }

    if ((printable === ' ' || matchesKey(data, Key.space)) && question.multi_select) {
      this.activateQuestionOption(this.currentCursor(), 'space');
      this.syncDom(true);
    }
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
        const questionIdx = this.currentQuestionIndex();
        if (this.isEditingOther() && questionIdx !== undefined) this.syncOtherDraft(questionIdx);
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
          const questionIdx = this.currentQuestionIndex();
          if (this.isEditingOther() && questionIdx !== undefined) {
            this.syncOtherDraft(questionIdx);
          }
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
          const inputResult = this.otherInput.handleMouse({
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
          const questionIdx = this.currentQuestionIndex();
          if (questionIdx !== undefined) this.syncOtherDraft(questionIdx);
          this.editingOther = false;
          this.reviewMessage = undefined;
          this.pendingEnsureCursor = true;
          this.ensureOptionVisible(index);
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
        this.activateQuestionOption(index, undefined);
      },
    });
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
    if (this.dom !== undefined && this.dom.otherInput.value !== this.otherInput.getValue()) {
      this.dom.otherInput.value = this.otherInput.getValue();
    }
    this.syncOtherDraft(questionIdx);
    this.reviewMessage = undefined;
  }

  private handleSubmitInput(data: string): void {
    if (matchesKey(data, Key.up)) {
      this.submitActionIdx =
        (this.submitActionIdx - 1 + SUBMIT_ACTIONS.length) % SUBMIT_ACTIONS.length;
      this.reviewMessage = undefined;
      this.pendingEnsureSubmit = true;
      this.ensureSubmitActionVisible(this.submitActionIdx);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.submitActionIdx = (this.submitActionIdx + 1) % SUBMIT_ACTIONS.length;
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
    if (this.dom?.body.isConnected === true) {
      const target = this.dom.optionDoms.find((entry) => entry.index === optionIdx)?.container;
      if (target !== undefined) {
        this.pendingEnsureCursor = false;
        this.ensureBodyElementVisible(target);
      }
      return;
    }
    const region = this.optionRegions.find((item) => item.index === optionIdx);
    if (region !== undefined) {
      this.ensureBodyVisible(region.start, region.end);
    }
  }

  private ensureSubmitActionVisible(actionIdx: number): void {
    if (this.dom?.body.isConnected === true) {
      const target = this.dom.submitActionDoms[actionIdx]?.row;
      if (target !== undefined) {
        this.pendingEnsureSubmit = false;
        this.ensureBodyElementVisible(target);
      }
      return;
    }
    const region = this.submitActionRegions.find((item) => item.index === actionIdx);
    if (region !== undefined) {
      this.ensureBodyVisible(region.start, region.end);
    }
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
    if (this.dom !== undefined) {
      this.dom.otherInput.value = draft;
    }
    this.reviewMessage = undefined;
    this.pendingEnsureCursor = true;
    this.ensureOptionVisible(otherIdx);
  }

  private commitOtherInput(rawValue: string | undefined, method: QuestionSubmissionMethod): void {
    const questionIdx = this.currentQuestionIndex();
    if (questionIdx === undefined) return;

    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return;

    const fallback =
      this.dom?.body.isConnected === true ? this.dom.otherInput.value : this.otherInput.getValue();
    const value = (rawValue ?? fallback).trim();
    if (value.length === 0) return;

    this.otherInput.setValue(value);
    if (this.dom !== undefined) {
      this.dom.otherInput.value = value;
    }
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
    method: QuestionSubmissionMethod | undefined,
  ): void {
    if (actionIdx === 1) {
      this.onAnswer({ answers: [] });
      return;
    }

    this.reviewMessage = undefined;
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
    this.otherInput.focused = this.isFocused && this.isEditingOther();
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

    let rows = countWrapped(3, question.question) + 1;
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
    const lines: string[] = [this.rule(renderWidth), currentTheme.boldFg('primary', ' question'), ''];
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
      lines.push(dim('   Type your answer, then press Enter to save.'));
    }

    const bodySlice = this.visibleQuestionBodySlice(questionIdx);
    if (bodySlice.visible.length > 0) {
      lines.push('');
      for (const bodyLine of bodySlice.visible) {
        appendWrapped(lines, '   ', '   ', bodyLine, renderWidth, dim);
      }
      if (bodySlice.hiddenCount > 0) {
        lines.push(dim(`   … ${String(bodySlice.hiddenCount)} more lines`));
      }
    }

    lines.push('');

    const options = this.displayOptions(questionIdx);
    const cursor = this.currentCursor();
    const { start: visibleStart, end: visibleEnd } = this.visibleOptionRange(
      options.length,
      cursor,
    );
    const multiSet = this.multiSelections[questionIdx] ?? new Set<number>();
    const singleSelection = this.singleSelections[questionIdx];
    const regions: MouseRowRegion[] = [];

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

      let tone: (text: string) => string;
      let prefix: string;
      if (question.multi_select) {
        const checked = isSelected ? '✓' : ' ';
        prefix = `  [${checked}] `;
        if (isSelected && isCursor) tone = (text) => currentTheme.boldFg('success', text);
        else if (isSelected) tone = success;
        else if (isCursor) tone = accent;
        else tone = dim;
      } else if (isSelected && this.isAnswered(questionIdx)) {
        prefix = isCursor ? `  → [${String(num)}] ` : `    [${String(num)}] `;
        tone = isCursor ? (text) => currentTheme.boldFg('success', text) : success;
      } else if (isCursor) {
        prefix = `  → [${String(num)}] `;
        tone = accent;
      } else {
        prefix = `    [${String(num)}] `;
        tone = dim;
      }
      const continuation = ' '.repeat(visibleWidth(prefix));
      appendWrapped(lines, prefix, continuation, label, renderWidth, tone);

      if (
        option.description !== undefined &&
        option.description.length > 0 &&
        !(this.isEditingOther() && isCursor && isOther)
      ) {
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
          `   showing ${String(visibleStart + 1)}-${String(visibleEnd)} of ${String(options.length)}`,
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
    const lines: string[] = [currentTheme.boldFg('text', ` ${REVIEW_TITLE}`)];
    const reviewWarning =
      this.reviewMessage ?? (this.hasUnansweredQuestions() ? UNANSWERED_WARNING : undefined);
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
        lines.push(`  ${dim('→')}  ${dim(NOT_ANSWERED_LABEL)}`);
      }
    }

    lines.push('');
    lines.push(text(` ${SUBMIT_PROMPT}`));
    lines.push('');

    const actionRegions: MouseRowRegion[] = [];
    for (let i = 0; i < SUBMIT_ACTIONS.length; i++) {
      const label = SUBMIT_ACTIONS[i];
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
    const hint = this.isFocused
      ? questionIdx === undefined
        ? this.buildSubmitHint(dim)
        : this.buildQuestionHint(dim, questionIdx)
      : dim('  esc back to question');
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

    const submitLabel = 'Submit';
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
        'type answer',
        '↵ save',
        ...(this.totalTabs() > 1 ? ['tab switch'] : []),
        'esc cancel',
      ];
      return dim(`  ${parts.join('  ')}`);
    }

    const optionCount = Math.min(this.displayOptions(questionIdx).length, NUMBER_KEYS.length);
    const numberHint = optionCount <= 1 ? '1' : `1-${String(optionCount)}`;
    const question = this.request.data.questions[questionIdx];
    if (question === undefined) return dim('  esc cancel');

    const parts: string[] = [
      '↑↓ select',
      `${numberHint} / ↵ ${question.multi_select ? 'toggle' : 'choose'}`,
    ];
    if (this.totalTabs() > 1) parts.push('←/→/tab switch');
    parts.push('esc cancel');
    return dim(`  ${parts.join('  ')}`);
  }

  private buildSubmitHint(dim: (text: string) => string): string {
    const parts: string[] = ['↑↓ select', '1/2 choose', '↵ confirm'];
    if (this.totalTabs() > 1) parts.push('←/→/tab switch');
    parts.push('esc cancel');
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
        label: question.other_label?.length ? question.other_label : DEFAULT_OTHER_LABEL,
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
      prefix = isSelected
        ? currentTheme.boldFg('success', body)
        : currentTheme.fg('primary', body);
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
    return (this.otherDrafts[questionIdx] ?? this.committedOtherValues[questionIdx]) ?? '';
  }

  private syncOtherDraft(questionIdx: number): void {
    const value =
      this.dom?.body.isConnected === true
        ? this.dom.otherInput.value
        : this.otherInput.getValue();
    this.otherInput.setValue(value);
    this.otherDrafts[questionIdx] = value;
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
    this.syncDom(false);
  }
}
