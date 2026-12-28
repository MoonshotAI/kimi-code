import type { RatingResponse } from '@moonshot-ai/kimi-code-product/session-rating';
import type { Component } from '@moonshot-ai/pi-tui';
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  eventMap,
  ResizeObserver,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type DomComponent,
  type ElementEventMap,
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
import { LabelButton } from '../chrome/label-button';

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

class SurveyDot extends TextBlock {
  constructor() {
    super();
    this.style.textWrap = 'nowrap';
    this.style.textOverflow = 'ellipsis';
    this.style.flexShrink = 0;
    const dot = new Span(DOT);
    dot.style.color = themeColor('accent');
    this.append(dot, ' ');
  }
}

export interface SurveyPanelElementOptions {
  phase?: SurveyPanelPhase;
  response?: RatingResponse;
  hoverIndex?: number;
}

export interface SurveyPanelElementEventMap extends ElementEventMap {
  choose: TuiCustomEvent<{ readonly index: number }>;
  undo: TuiCustomEvent<null>;
}

export class SurveyPanelElement extends Box {
  declare readonly [eventMap]: SurveyPanelElementEventMap;

  readonly #title = new Box();
  readonly #question = new TextBlock();
  readonly #options = new Box();
  readonly #optionButtons: readonly LabelButton[];
  readonly #optionLabels: readonly Span[];
  readonly #status = new Box();
  readonly #statusText = new SurveyDot();
  readonly #statusLabel = new Span();
  readonly #undo = new LabelButton();
  #phase: SurveyPanelPhase = 'open';
  #response: RatingResponse | undefined;
  #hoverIndex: number | undefined;
  #width = 0;
  #resizeObserver: ResizeObserver | null = null;

  constructor(options: SurveyPanelElementOptions = {}) {
    super();

    this.#question.style.color = themeColor('textStrong');
    this.#question.style.bold = true;
    this.#question.style.flexGrow = 1;
    this.#question.style.flexShrink = 1;
    this.#title.style.flexDirection = 'row';
    this.#title.append(new SurveyDot(), this.#question);

    this.#options.style.paddingLeft = OPTION_INDENT.length;
    this.#optionLabels = SURVEY_OPTION_LABELS.map(() => new Span());
    this.#optionButtons = this.#optionLabels.map((label, index) => {
      const button = new LabelButton();
      button.style.textOverflow = 'ellipsis';
      button.append(label);
      const cell = new Box();
      cell.style.flexDirection = 'row';
      cell.append(button);
      this.#options.append(cell);
      onPress(button, () => {
        this.dispatchEvent(new TuiCustomEvent('choose', { detail: { index } }));
      });
      return button;
    });

    this.#statusText.append(this.#statusLabel);
    this.#undo.style.color = PENDING_COLOR;
    this.#undo.style.textOverflow = 'ellipsis';
    this.#undo.style.flexShrink = undefined;
    onPress(this.#undo, () => {
      this.dispatchEvent(new TuiCustomEvent('undo', { detail: null }));
    });
    this.#status.style.flexDirection = 'row';
    this.#status.append(this.#statusText, this.#undo);
    this.append(this.#title, this.#options, this.#status);

    this.#phase = options.phase ?? 'open';
    this.#response = options.response;
    this.#hoverIndex = options.hoverIndex;
    this.refresh();
  }

  get phase(): SurveyPanelPhase {
    return this.#phase;
  }

  set phase(value: SurveyPanelPhase) {
    if (value === this.#phase) return;
    this.#phase = value;
    this.refresh();
  }

  get response(): RatingResponse | undefined {
    return this.#response;
  }

  set response(value: RatingResponse | undefined) {
    if (value === this.#response) return;
    this.#response = value;
    this.refresh();
  }

  get hoverIndex(): number | undefined {
    return this.#hoverIndex;
  }

  set hoverIndex(value: number | undefined) {
    if (value === this.#hoverIndex) return;
    this.#hoverIndex = value;
    this.refresh();
  }

  override connectedCallback(): void {
    this.#resizeObserver = new ResizeObserver(([entry]) => {
      this.#width = entry?.contentRect.width ?? 0;
      this.refresh();
    });
    this.#resizeObserver.observe(this);
  }

  override disconnectedCallback(): void {
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
  }

  refresh(): void {
    this.#showOptions();
    this.#showStatus();
  }

  #showOptions(): void {
    const width = this.#width;
    const open = this.#phase === 'open';
    this.#title.hidden = !open;
    this.#question.textContent = t(SURVEY_QUESTION);
    const row = width === 0 || width >= OPTION_INDENT.length + surveyOptionsWidth();
    this.#options.hidden = !open || (!row && width < SURVEY_MIN_OPTIONS_WIDTH);
    this.#options.style.flexDirection = row ? 'row' : 'column';
    this.#options.style.gap = row ? SURVEY_OPTION_GAP : 0;
    for (const button of this.#optionButtons) button.disabled = !open;
    for (const [index, label] of this.#optionLabels.entries()) {
      const hovered = this.#hoverIndex === index;
      label.textContent = t(SURVEY_OPTION_LABELS[index]!);
      label.style.color = hovered ? HOVERED_OPTION_COLOR : OPTION_COLOR;
      label.style.backgroundColor = hovered ? HOVERED_OPTION_BACKGROUND : undefined;
      label.style.bold = hovered;
    }
  }

  #showStatus(): void {
    const width = this.#width;
    const pending = this.#phase === 'pending';
    this.#status.hidden = this.#phase === 'open';
    const response = this.#response === undefined ? '' : t(RESPONSE_LABELS[this.#response]);
    const label = pending
      ? t({ en: `Feedback: ${response} · `, zh: `反馈：${response} · ` })
      : t(THANKS);
    this.#statusLabel.textContent = label;
    this.#statusLabel.style.color = pending ? PENDING_COLOR : THANKS_COLOR;
    const undoCut = pending && width === DOT_PREFIX_WIDTH + visibleWidth(label);
    this.#statusText.style.maxWidth = width <= 0 ? undefined : undoCut ? width - 1 : width;
    this.#undo.label = t(UNDO);
    this.#undo.hidden = !pending;
    this.#undo.disabled = !pending;
  }
}

function onPress(button: LabelButton, act: () => void): void {
  button.addEventListener('pointerdown', (event) => {
    if (event.button === 'left') event.preventDefault();
  });
  button.addEventListener('click', (event) => {
    if (event.button !== 'left') return;
    event.preventDefault();
    act();
  });
}

export class SurveyPanelComponent implements Component, DomComponent {
  private element: SurveyPanelElement | undefined;

  constructor(
    private readonly view: SurveyPanelView,
    private readonly actions?: SurveyPanelActions,
  ) {}

  invalidate(): void {
    this.element?.refresh();
  }

  [DOM_ELEMENT](): SurveyPanelElement {
    if (this.element === undefined) {
      this.element = new SurveyPanelElement(this.view);
      this.element.addEventListener('choose', ({ detail }) => this.actions?.choose(detail.index));
      this.element.addEventListener('undo', () => this.actions?.undo());
    }
    return this.element;
  }

  consumeLayoutChange(): boolean {
    const { element, view } = this;
    if (element?.isConnected !== true) return false;
    const { phase, response, hoverIndex } = view;
    if (
      phase === element.phase &&
      response === element.response &&
      hoverIndex === element.hoverIndex
    ) {
      return false;
    }
    element.phase = phase;
    element.response = response;
    element.hoverIndex = hoverIndex;
    return true;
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
