import {
  Box,
  Span,
  TextBlock,
  themeColor,
  type Element,
  type TuiWheelEvent,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';

import { FocusedPressBox, type FocusedPressBoxOptions } from './dialog-elements';
import { inlineHint, KeyHints } from './key-hints';

export const SEARCH_HINT: LocalizedText = { en: '  (type to search)', zh: '  （输入即可搜索）' };
export const SEARCH_LABEL: LocalizedText = { en: 'Search: ', zh: '搜索：' };

export interface DialogTitleRowOptions {
  title?: string;
  note?: string;
  searchable?: boolean;
  hasQuery?: boolean;
  indent?: number;
}

export class DialogTitleRow extends Box {
  readonly #title = new Span('');
  readonly #note = new Span('');
  readonly #searchHint = inlineHint(t(SEARCH_HINT), { color: themeColor('textMuted') });
  #searchable = false;
  #hasQuery = false;

  constructor(options: DialogTitleRowOptions = {}) {
    super();

    this.#title.style.color = themeColor('primary');
    this.#title.style.bold = true;
    this.#note.style.color = themeColor('textMuted');

    const line = new TextBlock('');
    line.style.textWrap = 'nowrap';
    line.style.textOverflow = 'ellipsis';
    line.append(this.#title, this.#note, this.#searchHint);
    this.append(line);

    this.indent = options.indent ?? 1;
    this.title = options.title ?? '';
    this.note = options.note;
    this.#searchable = options.searchable ?? false;
    this.#hasQuery = options.hasQuery ?? false;
    this.#syncHint();
  }

  get indent(): number {
    return this.style.paddingLeft ?? 0;
  }

  set indent(value: number) {
    this.style.paddingLeft = value > 0 ? value : undefined;
  }

  get title(): string {
    return this.#title.textContent;
  }

  set title(value: string) {
    this.#title.textContent = value;
  }

  get note(): string | undefined {
    return this.#note.hidden ? undefined : this.#note.textContent.slice(2);
  }

  set note(value: string | undefined) {
    this.#note.textContent = value === undefined ? '' : `  ${value}`;
    this.#note.hidden = value === undefined;
  }

  get searchable(): boolean {
    return this.#searchable;
  }

  set searchable(value: boolean) {
    this.#searchable = value;
    this.#syncHint();
  }

  get hasQuery(): boolean {
    return this.#hasQuery;
  }

  set hasQuery(value: boolean) {
    this.#hasQuery = value;
    this.#syncHint();
  }

  #syncHint(): void {
    const show = this.#searchable && !this.#hasQuery;
    this.#searchHint.textContent = show ? t(SEARCH_HINT) : '';
    this.#searchHint.hidden = !show;
  }
}

export type RuledScrollDialogViewOptions = FocusedPressBoxOptions;

export class RuledScrollDialogView extends FocusedPressBox {
  constructor(options: RuledScrollDialogViewOptions = {}) {
    super(options);

    this.style.borderTopStyle = 'solid';
    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
  }

  protected bindRow(element: Element, select: () => void, activate: () => void): void {
    this.press.bind(element, {
      active: () => this.focused,
      shownAt: () => this.shownAt,
      select,
      activate,
    });
  }

  protected forwardFocusedWheel(handler: (deltaY: number) => void): void {
    this.addEventListener('wheel', (event: TuiWheelEvent) => {
      if (event.defaultPrevented || !this.focused || event.deltaY === 0) return;
      event.preventDefault();
      handler(event.deltaY);
    });
  }
}

export interface TitledRuledDialogViewOptions extends RuledScrollDialogViewOptions {
  title?: string;
  hint?: string;
}

export class TitledRuledDialogView extends RuledScrollDialogView {
  protected readonly titleRow = new DialogTitleRow();
  protected readonly hintRow = new KeyHints('textMuted', { paddingLeft: 1 });

  constructor(options: TitledRuledDialogViewOptions = {}) {
    super(options);
    this.title = options.title ?? '';
    this.hint = options.hint ?? '';
  }

  get title(): string {
    return this.titleRow.title;
  }

  set title(value: string) {
    this.titleRow.title = value;
  }

  get hint(): string {
    return this.hintRow.text;
  }

  set hint(value: string) {
    this.hintRow.text = value;
  }
}

export interface SearchQueryRowOptions {
  query?: string;
  indent?: number;
}

export class SearchQueryRow extends Box {
  readonly #query = new Span('');
  #value = '';

  constructor(options: SearchQueryRowOptions = {}) {
    super();

    const label = new Span(t(SEARCH_LABEL));
    label.style.color = themeColor('primary');
    this.#query.style.color = themeColor('text');
    const line = new TextBlock('');
    line.style.textWrap = 'nowrap';
    line.style.textOverflow = 'ellipsis';
    line.append(label, this.#query);
    this.append(line);

    this.indent = options.indent ?? 1;
    this.query = options.query ?? '';
  }

  get indent(): number {
    return this.style.paddingLeft ?? 0;
  }

  set indent(value: number) {
    this.style.paddingLeft = value > 0 ? value : undefined;
  }

  get query(): string {
    return this.#value;
  }

  set query(value: string) {
    this.#value = value;
    this.hidden = value.length === 0;
    this.#query.textContent = value;
  }
}
