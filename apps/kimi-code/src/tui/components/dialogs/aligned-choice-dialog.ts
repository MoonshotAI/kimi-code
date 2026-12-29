import {
  Key,
  matchesKey,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, themeColor } from '@moonshot-ai/pi-tui/dom';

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

import {
  blankRow,
  choiceLine,
  ElementDialog,
  fadeUnlessFocused,
  indented,
  listView,
  PointerPressTracker,
  revealRow,
  RULED_FRAME_STYLE,
  showChoice,
  singleLine,
  span,
  wrapped,
} from './dialog-elements';
import { scrollingFrame } from './form-elements';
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

interface ChoiceElements<TValue extends string> {
  readonly root: Box;
  readonly rows: Box;
  options: ChoiceRow<TValue>[];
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
  private readonly press = new PointerPressTracker();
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
    const header = this.header();
    const title = singleLine('');
    title.append(span(header.title, { color: themeColor('primary'), bold: true }));
    if (header.titleNote !== undefined) {
      title.append(span(`  ${header.titleNote}`, { color: themeColor('textMuted') }));
    }
    const root = scrollingFrame(RULED_FRAME_STYLE);
    this.press.watch(root);
    const rows = listView();
    root.append(
      indented(1, title),
      new KeyHints('textMuted', { paddingLeft: 1 }, t(NAVIGATION_HINT)).element,
      blankRow(),
      ...header.notes.map(noteElement),
      rows,
      blankRow(),
    );
    return { root, rows, options: [] };
  }

  protected syncElements(elements: ChoiceElements<TValue>): void {
    const view = this.list.view();
    const shown = view.items.slice(view.page.start, view.page.end);
    if (
      elements.options.length !== shown.length ||
      elements.options.some((row, offset) => row.item !== shown[offset])
    ) {
      const width = labelWidth(view.items);
      elements.options = shown.map((item) => {
        const row = optionRow(item, width);
        this.press.bindListItem(row.element, this.list, {
          active: () => this.focused,
          shownAt: this.shownAt,
          index: () => row.index,
          onChange: () => this.updateElements(),
          activate: (chosen) => this.onSelect(chosen.value),
        });
        return row;
      });
      elements.rows.replaceChildren(...elements.options.map((row) => row.element));
    }
    elements.options.forEach((row, offset) => {
      row.index = view.page.start + offset;
      showChoice(row.pointer, row.label, row.index === view.selectedIndex);
    });
    revealRow(elements.options[view.selectedIndex - view.page.start]?.element);
    fadeUnlessFocused(elements.root, this.focused);
  }

  protected abstract header(): AlignedChoiceHeader;
}

function labelWidth(items: readonly AlignedChoiceItem<string>[]): number {
  return Math.max(0, ...items.map((item) => visibleWidth(item.label)));
}

function noteElement(note: AlignedChoiceNote): Box {
  const block = wrapped(note.text, note.tone);
  if (block === undefined) return blankRow();
  block.style.bold = note.bold === true;
  return indented(1, block);
}

function optionRow<TValue extends string>(item: AlignedChoiceItem<TValue>, width: number): ChoiceRow<TValue> {
  const { line: labelCell, pointer, label } = choiceLine(item.label);
  Object.assign(labelCell.style, { width: POINTER_WIDTH + width, flexShrink: 0 });
  const element = new Box();
  Object.assign(element.style, { flexDirection: 'row', gap: DESCRIPTION_GAP });
  element.append(labelCell);
  const description = wrapped(item.description ?? '', 'textMuted');
  if (description !== undefined) {
    description.style.flexGrow = 1;
    element.append(description);
  }
  return { element, item, pointer, label, index: 0 };
}
