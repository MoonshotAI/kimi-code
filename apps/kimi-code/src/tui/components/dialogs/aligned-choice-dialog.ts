import {
  Key,
  matchesKey,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  Span,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

import { finishDialogLines } from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import {
  focusOnUnfocusedMouse,
  handleSearchableListMouse,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import { SearchableList } from '#/tui/utils/searchable-list';

import { DialogTitleRow, RuledScrollDialogView } from './choice-picker';
import {
  choiceLine,
  ElementDialog,
  listView,
  revealRow,
  showChoice,
} from './dialog-elements';
import { KeyHints } from './key-hints';

export interface AlignedChoiceItem<TValue extends string> {
  readonly value: TValue;
  readonly label: string;
  readonly description?: string;
}

export interface AlignedChoiceNote {
  readonly text: string;
  readonly tone: ColorToken;
  readonly bold?: boolean;
}

export interface AlignedChoiceHeader {
  readonly title: string;
  readonly titleNote?: string;
  readonly notes: readonly AlignedChoiceNote[];
}

const NAVIGATION_HINT: LocalizedText = {
  en: '↑↓ navigate · Enter select · Esc cancel',
  zh: '↑↓ 移动 · Enter 确认 · Esc 取消',
};
const POINTER_WIDTH = 4;
const DESCRIPTION_GAP = 4;

interface ChoiceRow<TValue extends string> {
  readonly element: Box;
  readonly item: AlignedChoiceItem<TValue>;
  readonly pointer: Span;
  readonly label: Span;
  index: number;
}

export interface AlignedChoiceViewState<TValue extends string> {
  readonly items: readonly AlignedChoiceItem<TValue>[];
  readonly pageStart: number;
  readonly selectedIndex: number;
}

export interface AlignedChoiceDialogViewOptions<TValue extends string> {
  header?: AlignedChoiceHeader;
  state?: AlignedChoiceViewState<TValue>;
  focused?: boolean;
  shownAt?: number;
}

export interface AlignedChoiceDialogViewEventMap<TValue extends string> extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly index: number; readonly value: TValue }>;
}

const EMPTY_ALIGNED_STATE: AlignedChoiceViewState<never> = {
  items: [],
  pageStart: 0,
  selectedIndex: 0,
};

export class AlignedChoiceDialogView<TValue extends string> extends RuledScrollDialogView {
  declare readonly [eventMap]: AlignedChoiceDialogViewEventMap<TValue>;

  readonly #titleRow = new DialogTitleRow();
  readonly #notes = new Box();
  readonly #rows = listView();
  #options: ChoiceRow<TValue>[] = [];
  #header: AlignedChoiceHeader | undefined;
  #state: AlignedChoiceViewState<TValue> = EMPTY_ALIGNED_STATE;

  constructor(options: AlignedChoiceDialogViewOptions<TValue> = {}) {
    super({ focused: options.focused, shownAt: options.shownAt });

    const topSpacer = new Box();
    topSpacer.style.height = 1;
    const bottomSpacer = new Box();
    bottomSpacer.style.height = 1;

    this.append(
      this.#titleRow,
      new KeyHints('textMuted', { paddingLeft: 1 }, t(NAVIGATION_HINT)).element,
      topSpacer,
      this.#notes,
      this.#rows,
      bottomSpacer,
    );

    this.header = options.header;
    this.state = options.state ?? EMPTY_ALIGNED_STATE;
  }

  get header(): AlignedChoiceHeader | undefined {
    return this.#header;
  }

  set header(value: AlignedChoiceHeader | undefined) {
    this.#header = value;
    this.#titleRow.title = value?.title ?? '';
    this.#titleRow.note = value?.titleNote;
    this.#notes.replaceChildren(...(value?.notes ?? []).map(noteElement));
  }

  get state(): AlignedChoiceViewState<TValue> {
    return this.#state;
  }

  set state(next: AlignedChoiceViewState<TValue>) {
    this.#state = next;
    const shown = next.items;
    if (
      this.#options.length !== shown.length ||
      this.#options.some((row, offset) => row.item !== shown[offset])
    ) {
      const width = labelWidth(shown);
      this.#options = shown.map((item) => {
        const row = optionRow(item, width);
        this.bindRow(
          row.element,
          () => this.dispatchEvent(new TuiCustomEvent('itemselect', { detail: { index: row.index } })),
          () =>
            this.dispatchEvent(
              new TuiCustomEvent('itemactivate', { detail: { index: row.index, value: row.item.value } }),
            ),
        );
        return row;
      });
      this.#rows.replaceChildren(...this.#options.map((row) => row.element));
    }
    this.#options.forEach((row, offset) => {
      row.index = next.pageStart + offset;
      showChoice(row.pointer, row.label, row.index === next.selectedIndex);
    });
    revealRow(this.#options[next.selectedIndex - next.pageStart]?.element);
  }
}

interface ChoiceElements<TValue extends string> {
  readonly root: AlignedChoiceDialogView<TValue>;
}

export function noteLines(text: string | undefined, tone: ColorToken, bold = false): AlignedChoiceNote[] {
  if (text === undefined) return [];
  return text.split(/\r\n|\r|\n/).map((line) => ({ text: line, tone, bold }));
}

export abstract class AlignedChoiceDialogComponent<
  TValue extends string,
> extends ElementDialog<ChoiceElements<TValue>> {
  private readonly list: SearchableList<AlignedChoiceItem<TValue>>;
  private readonly shownAt = Date.now();
  private choiceRegions: readonly MouseRowRegion[] = [];

  protected constructor(
    items: readonly AlignedChoiceItem<TValue>[],
    private readonly onSelect: (value: TValue) => void,
    private readonly onCancel: () => void,
  ) {
    super();
    this.list = new SearchableList({
      items,
      toSearchText: (option) => option.label,
      initialIndex: 0,
      searchable: false,
    });
  }

  protected applyInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.onCancel();
      return;
    }
    if (matchesKey(data, Key.enter)) {
      const chosen = this.list.selected();
      if (chosen !== undefined) this.onSelect(chosen.value);
      return;
    }
    this.list.handleKey(data);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.elements?.root.isConnected === true) {
      return this.focused ? undefined : focusOnUnfocusedMouse(event);
    }
    const result = handleSearchableListMouse(this.list, {
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: this.choiceRegions,
      activate: (chosen) => {
        this.onSelect(chosen.value);
      },
    });
    this.updateElements();
    return result;
  }

  render(width: number): string[] {
    const header = this.header();
    const titleNote =
      header.titleNote === undefined ? '' : currentTheme.fg('textMuted', `  ${header.titleNote}`);
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      currentTheme.boldFg('primary', ` ${header.title}`) + titleNote,
      currentTheme.fg('textMuted', ` ${t(NAVIGATION_HINT)}`),
      '',
      ...header.notes.map((note) =>
        note.bold === true
          ? currentTheme.boldFg(note.tone, ` ${note.text}`)
          : currentTheme.fg(note.tone, ` ${note.text}`),
      ),
    ];
    this.choiceRegions = this.appendOptionRows(lines);
    lines.push('');
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return finishDialogLines(lines, width, this.focused);
  }

  private appendOptionRows(lines: string[]): readonly MouseRowRegion[] {
    const view = this.list.view();
    const maxLabelWidth = labelWidth(view.items);
    const regions: MouseRowRegion[] = [];
    for (let i = view.page.start; i < view.page.end; i++) {
      const row = lines.length;
      const opt = view.items[i]!;
      const isSelected = i === view.selectedIndex;
      const pointer = isSelected ? SELECT_POINTER : ' ';
      let line = currentTheme.fg(isSelected ? 'primary' : 'textDim', `  ${pointer} `);
      line += isSelected
        ? currentTheme.boldFg('primary', opt.label)
        : currentTheme.fg('text', opt.label);
      if (opt.description !== undefined) {
        const gap = maxLabelWidth - visibleWidth(opt.label) + DESCRIPTION_GAP;
        line += ' '.repeat(gap) + currentTheme.fg('textMuted', opt.description);
      }
      lines.push(line);
      regions.push({ start: row, end: lines.length, index: i });
    }
    return regions;
  }

  protected createElements(): ChoiceElements<TValue> {
    const root = new AlignedChoiceDialogView<TValue>({
      header: this.header(),
      shownAt: this.shownAt,
    });
    root.addEventListener('itemselect', ({ detail }) => {
      this.selectIndex(detail.index);
    });
    root.addEventListener('itemactivate', ({ detail }) => {
      this.onSelect(detail.value);
      this.updateElements();
    });
    return { root };
  }

  private selectIndex(index: number): void {
    if (this.list.view().selectedIndex === index) return;
    this.list.moveTo(index);
    this.updateElements();
  }

  protected syncElements({ root }: ChoiceElements<TValue>): void {
    const view = this.list.view();
    root.state = {
      items: view.items.slice(view.page.start, view.page.end),
      pageStart: view.page.start,
      selectedIndex: view.selectedIndex,
    };
    root.focused = this.focused;
  }

  protected abstract header(): AlignedChoiceHeader;
}

function labelWidth(items: readonly AlignedChoiceItem<string>[]): number {
  return Math.max(0, ...items.map((item) => visibleWidth(item.label)));
}

function noteElement(note: AlignedChoiceNote): Box {
  const words = note.text.trim().split(/\s+/).join(' ');
  const row = new Box();
  if (words.length === 0) {
    row.style.height = 1;
    return row;
  }
  const block = new TextBlock(words);
  block.style.color = themeColor(note.tone);
  block.style.bold = note.bold === true;
  row.style.paddingLeft = 1;
  row.append(block);
  return row;
}

function optionRow<TValue extends string>(item: AlignedChoiceItem<TValue>, width: number): ChoiceRow<TValue> {
  const { line: labelCell, pointer, label } = choiceLine(item.label);
  labelCell.style.width = POINTER_WIDTH + width;
  labelCell.style.flexShrink = 0;
  const element = new Box();
  element.style.flexDirection = 'row';
  element.style.gap = DESCRIPTION_GAP;
  element.append(labelCell);
  const words = (item.description ?? '').trim().split(/\s+/).join(' ');
  if (words.length > 0) {
    const description = new TextBlock(words);
    description.style.color = themeColor('textMuted');
    description.style.flexGrow = 1;
    element.append(description);
  }
  return { element, item, pointer, label, index: 0 };
}
