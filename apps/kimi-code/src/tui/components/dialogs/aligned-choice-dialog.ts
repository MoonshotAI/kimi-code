import {
  Key,
  matchesKey,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, themeColor, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import { finishDialogLines } from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { handleSearchableListMouse, type MouseRowRegion } from '#/tui/utils/mouse-hit-test';
import { SearchableList } from '#/tui/utils/searchable-list';

import {
  blankRow,
  fadeUnlessFocused,
  indented,
  pointerSpan,
  rowRegions,
  ruledFrame,
  showPointer,
  singleLine,
  span,
  wrapped,
} from './dialog-elements';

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

const NAVIGATION_HINT = '↑↓ navigate · Enter select · Esc cancel';
const POINTER_WIDTH = 4;
const DESCRIPTION_GAP = 4;

interface ChoiceRow<TValue extends string> {
  readonly element: Box;
  readonly item: AlignedChoiceItem<TValue>;
  readonly pointer: Span;
  readonly label: Span;
}

interface ChoiceElements<TValue extends string> {
  readonly root: Box;
  readonly rows: Box;
  options: ChoiceRow<TValue>[];
  firstRow: number;
}

export function noteLines(text: string | undefined, tone: ColorToken, bold = false): AlignedChoiceNote[] {
  if (text === undefined) return [];
  return text.split(/\r\n|\r|\n/).map((line) => ({ text: line, tone, bold }));
}

export abstract class AlignedChoiceDialogComponent<TValue extends string>
  implements DomComponent, Focusable
{
  private readonly list: SearchableList<AlignedChoiceItem<TValue>>;
  private readonly shownAt = Date.now();
  private choiceRegions: readonly MouseRowRegion[] = [];
  private isFocused = false;
  private elements: ChoiceElements<TValue> | undefined;

  protected constructor(
    items: readonly AlignedChoiceItem<TValue>[],
    private readonly onSelect: (value: TValue) => void,
    private readonly onCancel: () => void,
  ) {
    this.list = new SearchableList({
      items,
      toSearchText: (option) => option.label,
      initialIndex: 0,
      searchable: false,
    });
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    this.updateElements();
  }

  invalidate(): void {}

  handleInput(data: string): void {
    this.applyInput(data);
    this.updateElements();
  }

  private applyInput(data: string): void {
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
    const elements = this.elements;
    const result = handleSearchableListMouse(this.list, {
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions:
        elements?.root.isConnected === true
          ? rowRegions(elements.rows.children, elements.root, elements.firstRow)
          : this.choiceRegions,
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
      currentTheme.fg('textMuted', ` ${NAVIGATION_HINT}`),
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

  [DOM_ELEMENT](): Box {
    this.elements ??= this.createElements();
    return this.elements.root;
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

  private createElements(): ChoiceElements<TValue> {
    const header = this.header();
    const title = singleLine('');
    title.append(span(header.title, { color: themeColor('primary'), bold: true }));
    if (header.titleNote !== undefined) {
      title.append(span(`  ${header.titleNote}`, { color: themeColor('textMuted') }));
    }
    const root = ruledFrame();
    const rows = new Box();
    root.append(
      indented(1, title),
      indented(1, singleLine(NAVIGATION_HINT, { color: themeColor('textMuted') })),
      blankRow(),
      ...header.notes.map(noteElement),
      rows,
      blankRow(),
    );
    const elements: ChoiceElements<TValue> = { root, rows, options: [], firstRow: 0 };
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const view = this.list.view();
    const shown = view.items.slice(view.page.start, view.page.end);
    if (
      elements.options.length !== shown.length ||
      elements.options.some((row, offset) => row.item !== shown[offset])
    ) {
      const width = labelWidth(view.items);
      elements.options = shown.map((item) => optionRow(item, width));
      elements.rows.replaceChildren(...elements.options.map((row) => row.element));
    }
    elements.firstRow = view.page.start;
    elements.options.forEach((row, offset) => {
      const selected = view.page.start + offset === view.selectedIndex;
      showPointer(row.pointer, selected);
      Object.assign(row.label.style, { color: themeColor(selected ? 'primary' : 'text'), bold: selected });
    });
    fadeUnlessFocused(elements.root, this.isFocused);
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
  const pointer = pointerSpan();
  const label = new Span(item.label);
  const labelCell = singleLine('');
  labelCell.append(pointer, label);
  Object.assign(labelCell.style, { width: POINTER_WIDTH + width, flexShrink: 0 });
  const element = new Box();
  Object.assign(element.style, { flexDirection: 'row', gap: DESCRIPTION_GAP });
  element.append(labelCell);
  const description = wrapped(item.description ?? '', 'textMuted');
  if (description !== undefined) {
    description.style.flexGrow = 1;
    element.append(description);
  }
  return { element, item, pointer, label };
}
