import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';

import { t } from '#/i18n';
import { DockSection, type DockLayout, type DockPart } from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import {
  DialogMouse,
  finishDialogLines,
  ListMouseRouter,
  searchableListCursor,
  type ListRowRegion,
} from '#/tui/utils/mouse';
import { SearchableList } from '#/tui/utils/searchable-list';
import type { InlineSkillActivation } from '../../types';

const MAX_VISIBLE_CHOICES = 5;
const PREFERRED_SELECTED_OFFSET = 2;

export interface UndoChoice {
  readonly id: string;
  readonly count: number;
  readonly input: string;
  readonly inlineSkillActivations?: readonly InlineSkillActivation[];
  readonly label: string;
}

export interface UndoSelectorOptions {
  readonly choices: readonly UndoChoice[];
  /** Docked layout (fullscreen): the list scrolls instead of windowing. */
  readonly layout?: DockLayout;
  readonly onSelect: (choice: UndoChoice) => void;
  readonly onCancel: () => void;
}

export class UndoSelectorComponent extends DockSection implements Focusable {
  focused = false;
  private readonly opts: UndoSelectorOptions;
  private readonly list: SearchableList<UndoChoice>;
  private readonly mouse: ListMouseRouter<UndoChoice>;
  private readonly panelMouse = new DialogMouse(() => this.focused);
  private submitted = false;

  constructor(opts: UndoSelectorOptions) {
    super(opts.layout);
    this.opts = opts;
    this.list = new SearchableList({
      items: opts.choices,
      toSearchText: (choice) => choice.label,
      searchable: true,
      initialIndex: Math.max(0, opts.choices.length - 1),
    });
    this.mouse = new ListMouseRouter(
      searchableListCursor(() => this.list),
      (choice) => this.submit(choice),
      { isFocused: () => this.focused, selectOnHover: true },
    );
    this.ensureBodyVisible(this.list.view().selectedIndex, this.list.view().selectedIndex + 1);
  }

  private submit(choice: UndoChoice): void {
    if (this.submitted) return;
    this.submitted = true;
    this.opts.onSelect(choice);
  }

  handleInput(data: string): void {
    if (this.submitted) return;

    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }

    if (this.list.handleKey(data)) {
      const selectedIdx = this.list.view().selectedIndex;
      this.ensureBodyVisible(selectedIdx, selectedIdx + 1);
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = this.list.selected();
      if (selected !== undefined) {
        this.submit(selected);
      }
    }
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.focused) return this.panelMouse.handoff(event);
    if (this.submitted) return { handled: true };

    if (this.layout === undefined && event.type === 'wheel') {
      const direction = this.panelMouse.wheel(event);
      if (direction === 0) return { handled: true };
      const view = this.list.view();
      const next = Math.max(0, Math.min(view.items.length - 1, view.selectedIndex + direction));
      const changed = next !== view.selectedIndex;
      this.list.moveTo(next);
      this.ensureBodyVisible(next, next + 1);
      return { handled: true, render: changed };
    }

    if (part !== 'body') return undefined;
    // Docked, the body scroll view is above this view and owns the wheel.
    if (this.layout !== undefined && event.type === 'wheel') return undefined;
    return this.mouse.handleMouse(event);
  }

  protected renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head': {
        const lines = [
          currentTheme.fg('primary', '─'.repeat(width)),
          currentTheme.boldFg('primary', t('tui.dialogs.undoSelector.title')),
          currentTheme.fg('textMuted', ' ' + t('tui.dialogs.undoSelector.navHint')),
          '',
        ];
        return finishDialogLines(lines, width, this.focused);
      }
      case 'body':
        return finishDialogLines(this.renderBody(width), width, this.focused);
      case 'foot':
        return finishDialogLines(
          ['', currentTheme.fg('primary', '─'.repeat(width))],
          width,
          this.focused,
        );
    }
  }

  private renderBody(width: number): string[] {
    const view = this.list.view();
    if (view.items.length === 0) {
      this.mouse.setRegions([]);
      return [currentTheme.fg('textMuted', t('tui.dialogs.undoSelector.noMessages'))];
    }

    let start = 0;
    let end = view.items.length;
    if (this.layout === undefined) {
      const visibleCount = Math.min(MAX_VISIBLE_CHOICES, view.items.length);
      const maxStart = view.items.length - visibleCount;
      start = Math.min(Math.max(0, view.selectedIndex - PREFERRED_SELECTED_OFFSET), maxStart);
      end = start + visibleCount;
    }

    const lines: string[] = [];
    const regions: ListRowRegion[] = [];
    for (let i = start; i < end; i++) {
      const choice = view.items[i];
      if (choice === undefined) continue;
      const row = lines.length;
      lines.push(
        this.renderChoiceLine(choice, i === view.selectedIndex, i > view.selectedIndex, width),
      );
      regions.push({ start: row, end: lines.length, index: i });
    }
    this.mouse.setRegions(regions);
    return lines;
  }

  private renderChoiceLine(
    choice: UndoChoice,
    isSelected: boolean,
    inUndoRange: boolean,
    width: number,
  ): string {
    const pointer = isSelected ? SELECT_POINTER : ' ';
    const prefix = `  ${pointer} `;
    const labelBudget = Math.max(8, width - visibleWidth(prefix));
    const label = truncateToWidth(choice.label, labelBudget, '…');
    const token = isSelected ? 'primary' : inUndoRange ? 'textDim' : 'text';
    let line = currentTheme.fg(isSelected ? 'primary' : 'textDim', prefix);
    line += isSelected ? currentTheme.boldFg(token, label) : currentTheme.fg(token, label);
    return line;
  }
}
