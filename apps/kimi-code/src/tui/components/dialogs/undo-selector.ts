import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, themeColor } from '@moonshot-ai/pi-tui/dom';

import {
  DockSection,
  finishDialogLines,
  type DockLayout,
  type DockPart,
} from '#/tui/components/chrome/dock-section';
import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import {
  focusOnUnfocusedMouse,
  handleSearchableListMouse,
  type MouseRowRegion,
} from '#/tui/utils/mouse-hit-test';
import { SearchableList } from '#/tui/utils/searchable-list';
import type { InlineSkillActivation } from '../../types';

import {
  blankRow,
  choiceLine,
  type ChoiceLine,
  fadeUnlessFocused,
  indented,
  PointerPressTracker,
  ruledFoot,
  ruledHead,
  showChoice,
  showText,
  singleLine,
} from './dialog-elements';
import { KeyHints } from './key-hints';

const MAX_VISIBLE_CHOICES = 5;
const PREFERRED_SELECTED_OFFSET = 2;
const TITLE: LocalizedText = { en: 'Select messages to undo', zh: '选择要撤销的消息' };
const HINT: LocalizedText = {
  en: '↑↓ navigate · Enter select · Esc cancel',
  zh: '↑↓ 移动 · Enter 确认 · Esc 取消',
};

export interface UndoChoice {
  readonly id: string;
  readonly count: number;
  readonly input: string;
  readonly inlineSkillActivations?: readonly InlineSkillActivation[];
  readonly label: string;
}

export interface UndoSelectorOptions {
  readonly choices: readonly UndoChoice[];
  readonly layout?: DockLayout;
  readonly onSelect: (choice: UndoChoice) => void;
  readonly onCancel: () => void;
}

interface BodyRow extends ChoiceLine {
  index: number;
}

interface BodyElements {
  readonly box: Box;
  readonly empty: Box;
  readonly rows: BodyRow[];
  mode: 'none' | 'empty' | 'rows';
  shownCount: number;
}

export class UndoSelectorComponent extends DockSection implements Focusable {
  private readonly opts: UndoSelectorOptions;
  private readonly list: SearchableList<UndoChoice>;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private choiceRegions: readonly MouseRowRegion[] = [];
  private submitted = false;
  private isFocused = false;
  private readonly parts = new Map<DockPart, Box>();
  private body: BodyElements | undefined;

  constructor(opts: UndoSelectorOptions) {
    super(opts.layout);
    this.opts = opts;
    this.list = new SearchableList({
      items: opts.choices,
      toSearchText: (choice) => choice.label,
      initialIndex: Math.max(0, opts.choices.length - 1),
    });
  }

  get focused(): boolean {
    return this.isFocused;
  }

  set focused(focused: boolean) {
    this.isFocused = focused;
    for (const part of this.parts.values()) fadeUnlessFocused(part, focused);
  }

  handleInput(data: string): void {
    this.press.clearWheelSync();
    if (this.submitted) return;

    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }

    if (this.list.handleKey(data)) {
      const selectedIdx = this.list.view().selectedIndex;
      this.syncBody();
      const row =
        this.body?.box.isConnected === true
          ? this.body.rows.slice(0, this.body.shownCount).find((item) => item.index === selectedIdx)
          : undefined;
      if (row !== undefined) {
        this.ensureBodyElementVisible(row.line);
      } else {
        this.ensureBodyVisible(selectedIdx, selectedIdx + 1);
      }
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = this.list.selected();
      if (selected !== undefined) {
        this.submitted = true;
        this.opts.onSelect(selected);
      }
    }
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (this.body?.box.isConnected === true) return undefined;
    if (this.submitted) return { handled: true };

    if (this.layout === undefined && event.type === 'wheel') {
      const delta = event.wheelDelta ?? 0;
      if (delta === 0) return { handled: true };
      const view = this.list.view();
      const next = Math.max(
        0,
        Math.min(view.items.length - 1, view.selectedIndex + (delta < 0 ? -1 : 1)),
      );
      const changed = next !== view.selectedIndex;
      this.list.moveTo(next);
      return { handled: true, render: changed };
    }

    if (part !== 'body') return undefined;

    return handleSearchableListMouse(this.list, {
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: this.choiceRegions,
      activate: (selected) => {
        this.submitted = true;
        this.opts.onSelect(selected);
      },
    });
  }

  protected renderPart(part: DockPart, width: number): string[] {
    switch (part) {
      case 'head': {
        return finishDialogLines(
          [
            currentTheme.fg('primary', '─'.repeat(width)),
            currentTheme.boldFg('primary', ` ${t(TITLE)}`),
            currentTheme.fg('textMuted', ` ${t(HINT)}`),
            '',
          ],
          width,
          this.focused,
        );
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

  protected override partElement(part: DockPart): (() => Box) | undefined {
    return () => {
      const box =
        part === 'head' ? headElement() : part === 'body' ? this.bodyElement() : footElement();
      box.addEventListener('wheel', (event) => {
        if (this.layout !== undefined || !this.focused || this.submitted) return;
        event.preventDefault();
        if (event.deltaY === 0) return;
        const view = this.list.view();
        const next = Math.max(
          0,
          Math.min(view.items.length - 1, view.selectedIndex + (event.deltaY < 0 ? -1 : 1)),
        );
        if (next !== view.selectedIndex) {
          this.list.moveTo(next);
          this.syncBody();
        }
      });
      this.parts.set(part, box);
      fadeUnlessFocused(box, this.isFocused);
      return box;
    };
  }

  private bodyElement(): Box {
    const box = new Box();
    this.press.watch(box);
    this.body = {
      box,
      empty: indented(
        3,
        singleLine(t({ en: 'No messages', zh: '没有消息' }), { color: themeColor('textMuted') }),
      ),
      rows: [],
      mode: 'none',
      shownCount: 0,
    };
    this.syncBody();
    return box;
  }

  private syncBody(): void {
    const { body } = this;
    if (body === undefined) return;
    const view = this.list.view();
    if (view.items.length === 0) {
      if (body.mode !== 'empty') {
        body.mode = 'empty';
        body.shownCount = 0;
        body.box.replaceChildren(body.empty);
      }
      return;
    }

    const { start, end } = this.visibleRange(view.items.length, view.selectedIndex);
    const count = end - start;
    while (body.rows.length < count) {
      const created: BodyRow = { ...choiceLine(''), index: 0 };
      this.press.bind(created.line, {
        active: () => this.focused && !this.submitted,
        shownAt: this.shownAt,
        select: () => {
          if (this.list.view().selectedIndex !== created.index) {
            this.list.moveTo(created.index);
            this.syncBody();
          }
        },
        activate: () => {
          const selected = this.list.view().items[created.index];
          if (selected !== undefined) {
            this.submitted = true;
            this.opts.onSelect(selected);
          }
        },
      });
      body.rows.push(created);
    }
    for (let offset = 0; offset < count; offset++) {
      const index = start + offset;
      const choice = view.items[index]!;
      const row = body.rows[offset]!;
      row.index = index;
      showText(row.label, choice.label);
      showChoice(
        row.pointer,
        row.label,
        index === view.selectedIndex,
        index > view.selectedIndex ? 'textDim' : 'text',
      );
    }
    if (body.mode !== 'rows' || body.shownCount !== count) {
      body.mode = 'rows';
      body.shownCount = count;
      body.box.replaceChildren(...body.rows.slice(0, count).map((row) => row.line));
    }
  }

  private renderBody(width: number): string[] {
    const view = this.list.view();
    if (view.items.length === 0) {
      this.choiceRegions = [];
      return [currentTheme.fg('textMuted', t({ en: '   No messages', zh: '   没有消息' }))];
    }

    const { start, end } = this.visibleRange(view.items.length, view.selectedIndex);
    const shown = view.items.slice(start, end);
    this.choiceRegions = shown.map((_, offset) => ({
      start: offset,
      end: offset + 1,
      index: start + offset,
    }));
    return shown.map((choice, offset) => {
      const index = start + offset;
      return this.renderChoiceLine(
        choice,
        index === view.selectedIndex,
        index > view.selectedIndex,
        width,
      );
    });
  }

  private visibleRange(total: number, selectedIndex: number): { readonly start: number; readonly end: number } {
    if (this.layout !== undefined) return { start: 0, end: total };
    const visibleCount = Math.min(MAX_VISIBLE_CHOICES, total);
    const maxStart = total - visibleCount;
    const start = Math.min(Math.max(0, selectedIndex - PREFERRED_SELECTED_OFFSET), maxStart);
    return { start, end: start + visibleCount };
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

function headElement(): Box {
  const head = ruledHead();
  head.append(
    indented(1, singleLine(t(TITLE), { color: themeColor('primary'), bold: true })),
    new KeyHints('textMuted', { paddingLeft: 1 }, t(HINT)).element,
    blankRow(),
  );
  return head;
}

function footElement(): Box {
  const foot = ruledFoot();
  foot.append(blankRow());
  return foot;
}
