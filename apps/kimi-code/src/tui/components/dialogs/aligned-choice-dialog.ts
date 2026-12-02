/**
 * Shared base for the short "pick one of four aligned options" dialogs —
 * the cache-expiry hint and the model-switch confirmation.
 *
 * The options carry a right-column description, aligned by the widest label so
 * the two columns never jitter as the pointer moves. The pointer selects on
 * hover and commits on click; the keyboard keeps its Enter/Esc flow.
 */

import {
  Key,
  matchesKey,
  visibleWidth,
  type Component,
  type Focusable,
  type TuiMouseDispatchResult,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import {
  finishDialogLines,
  ListMouseRouter,
  mouseDispatch,
  searchableListCursor,
  type ListRowRegion,
} from '#/tui/utils/mouse';
import { SearchableList } from '#/tui/utils/searchable-list';

export interface AlignedChoiceItem<TValue extends string> {
  readonly value: TValue;
  readonly label: string;
  readonly description?: string;
}

export abstract class AlignedChoiceDialogComponent<TValue extends string>
  implements Component, Focusable
{
  focused = false;
  private readonly list: SearchableList<AlignedChoiceItem<TValue>>;
  private readonly mouse: ListMouseRouter<AlignedChoiceItem<TValue>>;
  private readonly onSelect: (value: TValue) => void;
  private readonly onCancel: () => void;
  private choiceRegions: readonly ListRowRegion[] = [];

  protected constructor(
    items: readonly AlignedChoiceItem<TValue>[],
    onSelect: (value: TValue) => void,
    onCancel: () => void,
  ) {
    this.list = new SearchableList({
      items,
      toSearchText: (option) => option.label,
      initialIndex: 0,
      searchable: false,
    });
    this.mouse = new ListMouseRouter(
      searchableListCursor(() => this.list),
      (option) => {
        onSelect(option.value);
      },
      { isFocused: () => this.focused, selectOnHover: true },
    );
    this.onSelect = onSelect;
    this.onCancel = onCancel;
  }

  invalidate(): void {}

  handleInput(data: string): void {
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

  handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
    return mouseDispatch(this, event, this.mouse.handleMouse(event));
  }

  render(width: number): string[] {
    const lines: string[] = [
      currentTheme.fg('primary', '─'.repeat(width)),
      ...this.renderHeaderLines(width),
    ];
    this.choiceRegions = this.appendOptionRows(lines);
    this.mouse.setRegions(this.choiceRegions);
    lines.push('');
    lines.push(currentTheme.fg('primary', '─'.repeat(width)));
    return finishDialogLines(lines, width, this.focused);
  }

  private appendOptionRows(lines: string[]): readonly ListRowRegion[] {
    const view = this.list.view();
    const maxLabelWidth = Math.max(0, ...view.items.map((option) => visibleWidth(option.label)));
    const regions: ListRowRegion[] = [];
    for (let i = view.page.start; i < view.page.end; i++) {
      const row = lines.length;
      const option = view.items[i];
      if (option === undefined) continue;
      const isSelected = i === view.selectedIndex;
      const pointer = isSelected ? SELECT_POINTER : ' ';
      let line = currentTheme.fg(isSelected ? 'primary' : 'textDim', `  ${pointer} `);
      line += isSelected
        ? currentTheme.boldFg('primary', option.label)
        : currentTheme.fg('text', option.label);
      if (option.description !== undefined) {
        const gap = maxLabelWidth - visibleWidth(option.label) + 4;
        line += ' '.repeat(gap) + currentTheme.fg('textMuted', option.description);
      }
      lines.push(line);
      regions.push({ start: row, end: lines.length, index: i });
    }
    return regions;
  }

  protected abstract renderHeaderLines(width: number): string[];
}
