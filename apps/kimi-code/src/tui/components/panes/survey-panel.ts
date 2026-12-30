import type { RatingResponse } from '@moonshot-ai/kimi-code-product/session-rating';
import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  TextBlock,
  themeColor,
  type DomComponent,
  type Span,
} from '@moonshot-ai/pi-tui/dom';

import {
  SURVEY_MIN_OPTIONS_WIDTH,
  SURVEY_OPTION_GAP,
  SURVEY_OPTION_LABELS,
  SURVEY_QUESTION,
  surveyOptionsWidth,
} from '../../constant/survey';

import { t, type LocalizedText } from '../../i18n';
import { currentTheme } from '../../theme';
import { singleLine, span } from '../dialogs/dialog-elements';
import { ElementButtons } from '../dialogs/element-button';

export type SurveyPanelPhase = 'open' | 'pending' | 'thanks';

export interface SurveyPanelView {
  phase: SurveyPanelPhase;
  response?: RatingResponse;
  hoverIndex?: number;
}

export interface SurveyPanelActions {
  choose(index: number): void;
  undo(): void;
}

interface SurveyElements {
  readonly root: Box;
  readonly title: Box;
  readonly question: TextBlock;
  readonly options: Box;
  readonly labels: readonly Span[];
  readonly status: Box;
  readonly statusText: TextBlock;
  readonly statusLabel: Span;
  readonly undo: TextBlock;
}

const DOT = '●';
const DOT_PREFIX_WIDTH = 2;
const OPTION_INDENT = '  ';

const RESPONSE_LABELS: Readonly<Record<RatingResponse, LocalizedText>> = {
  bad: { en: 'Bad', zh: '差' },
  fine: { en: 'Fine', zh: '一般' },
  good: { en: 'Good', zh: '好' },
};
const THANKS: LocalizedText = { en: 'Thanks for your feedback!', zh: '感谢你的反馈！' };
const UNDO: LocalizedText = { en: '[escape: undo]', zh: '[Esc 撤销]' };
const OPTION_COLOR = themeColor('text');
const HOVERED_OPTION_COLOR = themeColor('textStrong');
const HOVERED_OPTION_BACKGROUND = themeColor('border');
const PENDING_COLOR = themeColor('textDim');
const THANKS_COLOR = themeColor('success');

export class SurveyPanelComponent implements Component, DomComponent {
  private readonly buttons = new ElementButtons();
  private elements: SurveyElements | undefined;
  private synced: readonly unknown[] = [];

  constructor(
    private readonly view: SurveyPanelView,
    private readonly actions?: SurveyPanelActions,
  ) {}

  invalidate(): void {
    this.synced = [];
  }

  [DOM_ELEMENT](): Box {
    return this.ensureElements().root;
  }

  consumeLayoutChange(): boolean {
    const elements = this.elements;
    if (elements?.root.isConnected !== true) return false;
    const { phase, response, hoverIndex } = this.view;
    const inputs = [elements.root.getBoundingClientRect().width, phase, response, hoverIndex];
    if (inputs.every((input, index) => input === this.synced[index])) return false;
    this.synced = inputs;
    this.updateElements(elements);
    return true;
  }

  private ensureElements(): SurveyElements {
    if (this.elements !== undefined) return this.elements;
    const dot = (): TextBlock => {
      const block = singleLine('', { flexShrink: 0 });
      block.append(span(DOT, { color: themeColor('accent') }), ' ');
      return block;
    };
    const title = new Box();
    title.style.flexDirection = 'row';
    const question = new TextBlock('');
    Object.assign(question.style, { color: themeColor('textStrong'), bold: true, flexGrow: 1, flexShrink: 1 });
    title.append(dot(), question);
    const options = new Box();
    options.style.paddingLeft = OPTION_INDENT.length;
    const labels = SURVEY_OPTION_LABELS.map((_, index) => {
      const text = span('', { color: OPTION_COLOR });
      const block = singleLine('', { flexShrink: 0 });
      block.append(text);
      const cell = new Box();
      cell.style.flexDirection = 'row';
      cell.append(block);
      options.append(cell);
      this.buttons.set(String(index), block, () => this.actions?.choose(index));
      return text;
    });
    const statusText = dot();
    const statusLabel = span('', {});
    statusText.append(statusLabel);
    const undo = singleLine('', { color: PENDING_COLOR });
    this.buttons.set('undo', undo, () => this.actions?.undo());
    const status = new Box();
    status.style.flexDirection = 'row';
    status.append(statusText, undo);
    const root = new Box();
    root.append(title, options, status);
    this.elements = {
      root,
      title,
      question,
      options,
      labels,
      status,
      statusText,
      statusLabel,
      undo,
    };
    this.updateElements(this.elements);
    return this.elements;
  }

  private updateElements(elements: SurveyElements): void {
    const { phase } = this.view;
    const width = elements.root.getBoundingClientRect().width;
    elements.title.hidden = phase !== 'open';
    elements.question.textContent = t(SURVEY_QUESTION);
    elements.status.hidden = phase === 'open';
    const row = width === 0 || width >= OPTION_INDENT.length + surveyOptionsWidth();
    elements.options.hidden = phase !== 'open' || (!row && width < SURVEY_MIN_OPTIONS_WIDTH);
    Object.assign(elements.options.style, {
      flexDirection: row ? 'row' : 'column',
      gap: row ? SURVEY_OPTION_GAP : 0,
    });
    for (const [index, label] of elements.labels.entries()) {
      const button = this.buttons.get(String(index));
      if (button !== undefined) button.disabled = phase !== 'open';
      const hovered = this.view.hoverIndex === index;
      label.textContent = t(SURVEY_OPTION_LABELS[index]!);
      Object.assign(label.style, {
        color: hovered ? HOVERED_OPTION_COLOR : OPTION_COLOR,
        backgroundColor: hovered ? HOVERED_OPTION_BACKGROUND : undefined,
        bold: hovered,
      });
    }
    const pending = phase === 'pending';
    const response = this.view.response === undefined ? '' : t(RESPONSE_LABELS[this.view.response]);
    const label = pending
      ? t({ en: `Feedback: ${response} · `, zh: `反馈：${response} · ` })
      : t(THANKS);
    elements.statusLabel.textContent = label;
    elements.statusLabel.style.color = pending ? PENDING_COLOR : THANKS_COLOR;
    const undoCut = pending && width === DOT_PREFIX_WIDTH + visibleWidth(label);
    elements.statusText.style.maxWidth = width <= 0 ? undefined : undoCut ? width - 1 : width;
    elements.undo.textContent = t(UNDO);
    elements.undo.hidden = !pending;
    const undo = this.buttons.get('undo');
    if (undo !== undefined) undo.disabled = !pending;
  }

  render(width: number): string[] {
    if (width < 1) return [''];
    switch (this.view.phase) {
      case 'open':
        return this.renderOpen(width);
      case 'pending': {
        const label =
          this.view.response === undefined ? '' : t(RESPONSE_LABELS[this.view.response]);
        return this.renderStatusLine(
          width,
          currentTheme.fg(
            'textDim',
            t({ en: `Feedback: ${label} · [escape: undo]`, zh: `反馈：${label} · [Esc 撤销]` }),
          ),
        );
      }
      case 'thanks':
        return this.renderStatusLine(width, currentTheme.fg('success', t(THANKS)));
    }
  }

  private renderOpen(width: number): string[] {
    const title = wrapTextWithAnsi(t(SURVEY_QUESTION), Math.max(1, width - DOT_PREFIX_WIDTH)).map(
      (line, index) =>
        (index === 0 ? this.dotPrefix() : ' '.repeat(DOT_PREFIX_WIDTH)) +
        currentTheme.boldFg('textStrong', line),
    );
    const optionsLine = OPTION_INDENT + this.styledOptions();
    if (visibleWidth(optionsLine) <= width) {
      return [...title, optionsLine];
    }
    if (width >= SURVEY_MIN_OPTIONS_WIDTH) {
      return [
        ...title,
        ...this.styledOptionsPerLine().map((option) => OPTION_INDENT + option),
      ];
    }
    return title;
  }

  private renderStatusLine(width: number, styledText: string): string[] {
    return [truncateToWidth(this.dotPrefix() + styledText, width)];
  }

  private dotPrefix(): string {
    return currentTheme.fg('accent', DOT) + ' ';
  }

  private styledOptions(): string {
    return SURVEY_OPTION_LABELS.map((label, index) => this.styleOption(t(label), index)).join(
      ' '.repeat(SURVEY_OPTION_GAP),
    );
  }

  private styledOptionsPerLine(): string[] {
    return SURVEY_OPTION_LABELS.map((label, index) => this.styleOption(t(label), index));
  }

  private styleOption(label: string, index: number): string {
    if (this.view.hoverIndex === index) {
      return currentTheme.bg('border', currentTheme.boldFg('textStrong', label));
    }
    return currentTheme.fg('text', label);
  }
}
