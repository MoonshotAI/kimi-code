import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import {
  Box,
  eventMap,
  TextBlock,
  themeColor,
  TuiCustomEvent,
  type Element,
  type ElementEventMap,
} from '@moonshot-ai/pi-tui/dom';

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

import { DialogTitleRow } from './choice-picker';
import {
  choiceLine,
  type ChoiceLine,
  fadeUnlessFocused,
  PointerPressTracker,
  showChoice,
  showText,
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

export class UndoSelectorHeadView extends Box {
  #focused = false;

  constructor(options: { focused?: boolean } = {}) {
    super();

    this.style.borderTopStyle = 'solid';
    this.style.borderColor = themeColor('primary');

    const spacer = new Box();
    spacer.style.height = 1;
    this.append(
      new DialogTitleRow({ title: t(TITLE) }),
      new KeyHints('textMuted', { paddingLeft: 1 }, t(HINT)).element,
      spacer,
    );
    this.focused = options.focused ?? false;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }
}

export class UndoSelectorFootView extends Box {
  #focused = false;

  constructor(options: { focused?: boolean } = {}) {
    super();

    this.style.borderBottomStyle = 'solid';
    this.style.borderColor = themeColor('primary');
    const spacer = new Box();
    spacer.style.height = 1;
    this.append(spacer);
    this.focused = options.focused ?? false;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }
}

export interface UndoSelectorBodyViewEventMap extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly index: number }>;
}

export class UndoSelectorBodyView extends Box {
  declare readonly [eventMap]: UndoSelectorBodyViewEventMap;

  readonly #empty = new Box();
  readonly #rows: BodyRow[] = [];
  readonly #press = new PointerPressTracker();
  #mode: 'none' | 'empty' | 'rows' = 'none';
  #shownCount = 0;
  #focused = false;
  #submitted = false;
  #shownAt = 0;

  constructor(options: { focused?: boolean; shownAt?: number } = {}) {
    super();

    const emptyText = new TextBlock(t({ en: 'No messages', zh: '没有消息' }));
    emptyText.style.textWrap = 'nowrap';
    emptyText.style.textOverflow = 'ellipsis';
    emptyText.style.color = themeColor('textMuted');
    this.#empty.style.paddingLeft = 3;
    this.#empty.append(emptyText);

    this.#press.watch(this);
    this.#shownAt = options.shownAt ?? Date.now();
    this.focused = options.focused ?? false;
  }

  get focused(): boolean {
    return this.#focused;
  }

  set focused(value: boolean) {
    this.#focused = value;
    fadeUnlessFocused(this, value);
  }

  get submitted(): boolean {
    return this.#submitted;
  }

  set submitted(value: boolean) {
    this.#submitted = value;
  }

  clearWheelSync(): void {
    this.#press.clearWheelSync();
  }

  rowElementForIndex(selectedIdx: number): Element | undefined {
    return this.#rows.slice(0, this.#shownCount).find((item) => item.index === selectedIdx)?.line;
  }

  showChoices(
    items: readonly UndoChoice[],
    start: number,
    end: number,
    selectedIndex: number,
  ): void {
    if (items.length === 0) {
      if (this.#mode !== 'empty') {
        this.#mode = 'empty';
        this.#shownCount = 0;
        this.replaceChildren(this.#empty);
      }
      return;
    }

    const count = end - start;
    while (this.#rows.length < count) {
      const created: BodyRow = { ...choiceLine(''), index: 0 };
      this.#press.bind(created.line, {
        active: () => this.#focused && !this.#submitted,
        shownAt: this.#shownAt,
        select: () => {
          this.dispatchEvent(new TuiCustomEvent('itemselect', { detail: { index: created.index } }));
        },
        activate: () => {
          this.dispatchEvent(new TuiCustomEvent('itemactivate', { detail: { index: created.index } }));
        },
      });
      this.#rows.push(created);
    }
    for (let offset = 0; offset < count; offset++) {
      const index = start + offset;
      const choice = items[index]!;
      const row = this.#rows[offset]!;
      row.index = index;
      showText(row.label, choice.label);
      showChoice(
        row.pointer,
        row.label,
        index === selectedIndex,
        index > selectedIndex ? 'textDim' : 'text',
      );
    }
    if (this.#mode !== 'rows' || this.#shownCount !== count) {
      this.#mode = 'rows';
      this.#shownCount = count;
      this.replaceChildren(...this.#rows.slice(0, count).map((row) => row.line));
    }
  }
}

export class UndoSelectorComponent extends DockSection implements Focusable {
  private readonly opts: UndoSelectorOptions;
  private readonly list: SearchableList<UndoChoice>;
  private readonly shownAt = Date.now();
  private choiceRegions: readonly MouseRowRegion[] = [];
  private submitted = false;
  private isFocused = false;
  private headView: UndoSelectorHeadView | undefined;
  private bodyView: UndoSelectorBodyView | undefined;
  private footView: UndoSelectorFootView | undefined;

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
    if (this.headView !== undefined) this.headView.focused = focused;
    if (this.bodyView !== undefined) this.bodyView.focused = focused;
    if (this.footView !== undefined) this.footView.focused = focused;
  }

  handleInput(data: string): void {
    this.bodyView?.clearWheelSync();
    if (this.submitted) return;

    if (matchesKey(data, Key.escape)) {
      this.opts.onCancel();
      return;
    }

    if (this.list.handleKey(data)) {
      const selectedIdx = this.list.view().selectedIndex;
      this.syncBody();
      const row =
        this.bodyView?.isConnected === true
          ? this.bodyView.rowElementForIndex(selectedIdx)
          : undefined;
      if (row !== undefined) {
        this.ensureBodyElementVisible(row);
      } else {
        this.ensureBodyVisible(selectedIdx, selectedIdx + 1);
      }
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = this.list.selected();
      if (selected !== undefined) {
        this.submitted = true;
        if (this.bodyView !== undefined) this.bodyView.submitted = true;
        this.opts.onSelect(selected);
      }
    }
  }

  protected override handlePartMouse(
    part: DockPart,
    event: TuiMouseEvent,
  ): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (this.bodyView?.isConnected === true) return undefined;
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
        if (this.bodyView !== undefined) this.bodyView.submitted = true;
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
      const box: Box =
        part === 'head'
          ? (this.headView = new UndoSelectorHeadView({ focused: this.isFocused }))
          : part === 'body'
            ? this.createBodyView()
            : (this.footView = new UndoSelectorFootView({ focused: this.isFocused }));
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
      return box;
    };
  }

  private createBodyView(): UndoSelectorBodyView {
    const body = new UndoSelectorBodyView({
      focused: this.isFocused,
      shownAt: this.shownAt,
    });
    body.submitted = this.submitted;
    body.addEventListener('itemselect', ({ detail }) => {
      if (this.list.view().selectedIndex !== detail.index) {
        this.list.moveTo(detail.index);
        this.syncBody();
      }
    });
    body.addEventListener('itemactivate', ({ detail }) => {
      const selected = this.list.view().items[detail.index];
      if (selected !== undefined) {
        this.submitted = true;
        body.submitted = true;
        this.opts.onSelect(selected);
      }
    });
    this.bodyView = body;
    this.syncBody();
    return body;
  }

  private syncBody(): void {
    const body = this.bodyView;
    if (body === undefined) return;
    const view = this.list.view();
    const { start, end } = this.visibleRange(view.items.length, view.selectedIndex);
    body.showChoices(view.items, start, end, view.selectedIndex);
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
