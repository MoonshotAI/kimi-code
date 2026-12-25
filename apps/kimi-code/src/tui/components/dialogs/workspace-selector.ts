import type { ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, Span, themeColor } from '@moonshot-ai/pi-tui/dom';

import { warningLines } from '#/tui/components/chrome/dock-section';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { businessWorkspaceLabel } from '#/tui/utils/business-membership';
import { focusOnUnfocusedMouse, rowIndexAt } from '#/tui/utils/mouse-hit-test';
import { SearchableList } from '#/tui/utils/searchable-list';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import {
  blankRow,
  choiceLine,
  ElementDialog,
  fadeUnlessFocused,
  indented,
  listView,
  ONE_ROW,
  PointerPressTracker,
  revealRow,
  RULED_FRAME_STYLE,
  showChoice,
  showText,
  singleLine,
  span,
  wrappedText,
} from './dialog-elements';
import { scrollingFrame } from './form-elements';
import { HintRow, inlineHint, KeyHints, lineWithHints } from './key-hints';

interface WorkspaceChoice {
  readonly workspace: ManagedWorkspace;
  readonly name: string;
  readonly secondaryLabel: string;
  readonly searchText: string;
}

interface ChoiceRegion {
  readonly start: number;
  readonly end: number;
  readonly index: number;
}

export interface WorkspaceSelectorOptions {
  readonly workspaces: readonly ManagedWorkspace[];
  readonly pageSize?: number;
  readonly onSelect: (workspace: ManagedWorkspace) => void;
  readonly onCancel: () => void;
}

const NAME_KEPT_WHOLE = 16;

const DISABLED_WORKSPACE_WARNING: LocalizedText = {
  en: 'This business workspace is disabled and cannot be selected.',
  zh: '这个企业空间已停用，无法选择。',
};

function buildWorkspaceChoices(workspaces: readonly ManagedWorkspace[]): readonly WorkspaceChoice[] {
  return workspaces.map((ws) => {
    const name = ws.kind === 'business' ? businessWorkspaceLabel(ws.name) : ws.name;
    const secondaryLabel = t({
      en: ws.kindLabel,
      zh: ws.kind === 'business' ? '企业空间' : '个人空间',
    });
    return { workspace: ws, name, secondaryLabel, searchText: `${name} ${secondaryLabel}` };
  });
}

interface ChoiceRow {
  readonly element: Box;
  readonly choice: WorkspaceChoice;
  readonly pointer: Span;
  readonly name: Span;
  index: number;
}

interface SelectorElements {
  readonly root: Box;
  readonly searchHint: Span;
  readonly hint: KeyHints;
  readonly warning: Box;
  readonly search: Box;
  readonly query: Span;
  readonly noMatches: Box;
  readonly rows: Box;
  readonly footer: Box;
  readonly footerNote: HintRow;
  choices: ChoiceRow[];
}

export class WorkspaceSelectorComponent extends ElementDialog<SelectorElements> {
  private readonly opts: WorkspaceSelectorOptions;
  private readonly list: SearchableList<WorkspaceChoice>;
  private readonly totalCount: number;
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private choiceRegions: readonly ChoiceRegion[] = [];
  private warningShown = false;

  constructor(opts: WorkspaceSelectorOptions) {
    super();
    this.opts = opts;
    const choices = buildWorkspaceChoices(opts.workspaces);
    this.totalCount = choices.length;
    const currentIdx = choices.findIndex((choice) => choice.workspace.current);
    this.list = new SearchableList({
      items: choices,
      toSearchText: (choice) => choice.searchText,
      pageSize: opts.pageSize,
      initialIndex: Math.max(currentIdx, 0),
      searchable: true,
    });
  }

  protected applyInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.warningShown = false;
      if (this.list.clearQuery()) return;
      this.opts.onCancel();
      return;
    }

    if (matchesKey(data, Key.left)) {
      this.warningShown = false;
      this.list.pageUp();
      return;
    }

    if (matchesKey(data, Key.right)) {
      this.warningShown = false;
      this.list.pageDown();
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = this.list.selected();
      if (selected !== undefined) this.confirmChoice(selected);
      return;
    }

    if (this.list.handleKey(data)) {
      this.warningShown = false;
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = this.applyMouse(event);
    this.updateElements();
    return result;
  }

  private applyMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.focused) return focusOnUnfocusedMouse(event);
    if (this.elements?.root.isConnected === true) return undefined;

    if (event.type === 'wheel') {
      return { handled: true, render: this.scrollChoices(event.wheelDelta ?? 0) };
    }

    if (event.type === 'move') {
      const index = rowIndexAt(this.choiceRegions, event.y);
      if (index === undefined) return undefined;
      return { handled: true, render: this.selectIndex(index) };
    }

    if (event.button !== 'left') return undefined;
    const index = rowIndexAt(this.choiceRegions, event.y);
    if (index === undefined) return undefined;

    if (event.type === 'press') {
      return { handled: true, render: this.selectIndex(index) };
    }

    if (event.type === 'click' && !isSettlingClick(this.shownAt)) {
      const moved = this.selectIndex(index);
      const chosen = this.list.view().items[index];
      const warningChanged = chosen === undefined ? false : this.confirmChoice(chosen);
      return { handled: true, render: moved || warningChanged };
    }

    return { handled: true };
  }

  private scrollChoices(wheelDelta: number): boolean {
    if (wheelDelta === 0) return false;
    const view = this.list.view();
    const before = view.selectedIndex;
    if (view.page.pageCount > 1) {
      if (wheelDelta < 0) this.list.pageUp();
      else this.list.pageDown();
    } else if (wheelDelta < 0) {
      this.list.moveUp();
    } else {
      this.list.moveDown();
    }
    const changed = this.list.view().selectedIndex !== before;
    if (changed) this.warningShown = false;
    return changed;
  }

  private selectIndex(index: number): boolean {
    const changed = this.list.view().selectedIndex !== index;
    this.list.moveTo(index);
    if (changed) this.warningShown = false;
    return changed;
  }

  private confirmChoice(choice: WorkspaceChoice): boolean {
    if (!choice.workspace.switchable) {
      const changed = !this.warningShown;
      this.warningShown = true;
      return changed;
    }
    const changed = this.warningShown;
    this.warningShown = false;
    this.opts.onSelect(choice.workspace);
    return changed;
  }

  private renderChoiceRow(choice: WorkspaceChoice, isSelected: boolean, nameWidth: number): string {
    const isDisabled = choice.workspace.disabled;
    const pointer = isSelected ? SELECT_POINTER : ' ';
    const truncatedName = truncateToWidth(choice.name, nameWidth, '…');
    const namePad = ' '.repeat(Math.max(0, nameWidth - visibleWidth(truncatedName)));
    const renderedName = isSelected
      ? currentTheme.boldFg('primary', truncatedName)
      : isDisabled
        ? currentTheme.fg('textDim', truncatedName)
        : currentTheme.fg('text', truncatedName);

    const parts: string[] = [
      currentTheme.fg(isSelected ? 'primary' : 'textDim', `  ${pointer} `) + renderedName + namePad,
      '  ' + currentTheme.fg('textMuted', choice.secondaryLabel),
    ];
    if (isDisabled) {
      parts.push('  ' + currentTheme.fg('textDim', t({ en: 'disabled', zh: '已停用' })));
    }
    if (choice.workspace.current) {
      parts.push(' ' + currentTheme.fg('success', t(CURRENT_MARK)));
    }
    return parts.join('');
  }

  render(width: number): string[] {
    const view = this.list.view();
    const border = currentTheme.fg('primary', '─'.repeat(width));
    const titleSuffix =
      view.query.length === 0
        ? currentTheme.fg('textMuted', t({ en: '  (type to search)', zh: '  （输入即可搜索）' }))
        : '';

    const lines: string[] = [
      border,
      currentTheme.boldFg('primary', t({ en: ' Switch workspace', zh: ' 切换空间' })) + titleSuffix,
      currentTheme.fg('textMuted', ' ' + this.hint()),
      ...warningLines(this.warningShown ? t(DISABLED_WORKSPACE_WARNING) : undefined, width),
      '',
    ];

    if (view.query.length > 0) {
      lines.push(
        currentTheme.fg('primary', t({ en: ' Search: ', zh: ' 搜索：' })) +
          currentTheme.fg('text', view.query),
      );
    }

    const pageChoices = view.items.slice(view.page.start, view.page.end);
    const choiceRegions: ChoiceRegion[] = [];
    if (pageChoices.length === 0) {
      lines.push(currentTheme.fg('textMuted', t({ en: '   No matches', zh: '   没有匹配项' })));
    } else {
      const nameWidth = Math.min(
        Math.max(8, Math.floor(width * 0.5)),
        Math.max(0, ...pageChoices.map((choice) => visibleWidth(choice.name))),
      );

      for (const [offset, choice] of pageChoices.entries()) {
        const itemIndex = view.page.start + offset;
        const start = lines.length;
        lines.push(this.renderChoiceRow(choice, itemIndex === view.selectedIndex, nameWidth));
        choiceRegions.push({ start, end: lines.length, index: itemIndex });
      }
    }
    this.choiceRegions = choiceRegions;

    const footerNote = this.footerNote();
    if (footerNote !== undefined) {
      lines.push('', currentTheme.fg('textMuted', ` ${footerNote}`));
    }

    lines.push('', border);
    const rendered = lines.map((line) => truncateToWidth(line, width));
    return this.focused ? rendered : rendered.map((line) => currentTheme.fade(line));
  }

  private hint(): string {
    const view = this.list.view();
    const hintParts: string[] = [t({ en: '↑↓ navigate', zh: '↑↓ 移动' })];
    if (view.page.pageCount > 1) hintParts.push(t({ en: '←→ page', zh: '←→ 翻页' }));
    if (view.query.length > 0) hintParts.push(t({ en: 'Backspace clear', zh: 'Backspace 清空' }));
    hintParts.push(
      t({ en: 'Enter select', zh: 'Enter 确认' }),
      t({ en: 'Esc cancel', zh: 'Esc 取消' }),
    );
    return hintParts.join(' · ');
  }

  private footerNote(): string | undefined {
    const view = this.list.view();
    const remainingBelow = view.items.length - view.page.end;
    if (view.query.length > 0) return `${String(view.items.length)} / ${String(this.totalCount)}`;
    return remainingBelow > 0
      ? t({ en: `▼ ${String(remainingBelow)} more`, zh: `▼ 还有 ${String(remainingBelow)} 项` })
      : undefined;
  }

  protected createElements(): SelectorElements {
    const searchHint = inlineHint(t({ en: '  (type to search)', zh: '  （输入即可搜索）' }), {
      color: themeColor('textMuted'),
    });
    const title = singleLine('');
    title.append(
      span(t({ en: 'Switch workspace', zh: '切换空间' }), {
        color: themeColor('primary'),
        bold: true,
      }),
      searchHint,
    );
    const query = span('', { color: themeColor('text') });
    const searchLine = singleLine('');
    searchLine.append(
      span(t({ en: 'Search: ', zh: '搜索：' }), { color: themeColor('primary') }),
      query,
    );
    const hint = new KeyHints('textMuted', { paddingLeft: 1 });
    const warning = new Box();
    warning.append(...wrappedText(1, t(DISABLED_WORKSPACE_WARNING), 'warning'));
    const footerNote = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });
    const footer = new Box();
    footer.append(blankRow(), footerNote.element);
    const elements: SelectorElements = {
      root: scrollingFrame(RULED_FRAME_STYLE),
      searchHint,
      hint,
      warning,
      search: indented(1, searchLine),
      query,
      noMatches: indented(
        3,
        singleLine(t({ en: 'No matches', zh: '没有匹配项' }), { color: themeColor('textMuted') }),
      ),
      rows: listView(),
      footer,
      footerNote,
      choices: [],
    };
    this.press.watch(elements.root);
    elements.root.addEventListener('wheel', (event) => {
      if (!this.focused) return;
      event.preventDefault();
      if (this.scrollChoices(event.deltaY)) this.updateElements();
    });
    elements.root.append(
      lineWithHints(title, { paddingLeft: 1 }),
      hint.element,
      warning,
      blankRow(),
      elements.search,
      elements.noMatches,
      elements.rows,
      footer,
      blankRow(),
    );
    return elements;
  }

  protected syncElements(elements: SelectorElements): void {
    const view = this.list.view();
    const shown = view.items.slice(view.page.start, view.page.end);
    elements.searchHint.hidden = view.query.length > 0;
    elements.hint.text = this.hint();
    elements.warning.hidden = !this.warningShown;
    elements.search.hidden = view.query.length === 0;
    showText(elements.query, view.query);
    elements.noMatches.hidden = shown.length > 0;
    elements.rows.hidden = !elements.noMatches.hidden;
    if (
      elements.choices.length !== shown.length ||
      elements.choices.some((row, offset) => row.choice !== shown[offset])
    ) {
      const nameWidth = Math.max(0, ...shown.map((choice) => visibleWidth(choice.name)));
      elements.choices = shown.map((choice) => {
        const row = choiceRow(choice, nameWidth);
        this.press.bind(row.element, {
          active: () => this.focused,
          shownAt: this.shownAt,
          select: () => {
            if (this.selectIndex(row.index)) this.updateElements();
          },
          activate: () => {
            const chosen = this.list.view().items[row.index];
            if (chosen !== undefined && this.confirmChoice(chosen)) this.updateElements();
          },
        });
        return row;
      });
      elements.rows.replaceChildren(...elements.choices.map((row) => row.element));
    }
    elements.choices.forEach((row, offset) => {
      row.index = view.page.start + offset;
      showChoice(
        row.pointer,
        row.name,
        row.index === view.selectedIndex,
        row.choice.workspace.disabled ? 'textDim' : 'text',
      );
    });
    revealRow(elements.choices[view.selectedIndex - view.page.start]?.element);
    const footerNote = this.footerNote();
    elements.footer.hidden = footerNote === undefined;
    elements.footerNote.text = footerNote ?? '';
    fadeUnlessFocused(elements.root, this.focused);
  }
}

function choiceRow(choice: WorkspaceChoice, nameWidth: number): ChoiceRow {
  const { line: nameCell, pointer, label: name } = choiceLine(choice.name);
  Object.assign(nameCell.style, { width: 4 + nameWidth, minWidth: 4 + Math.min(NAME_KEPT_WHOLE, nameWidth) });
  const details = singleLine(choice.secondaryLabel, { color: themeColor('textMuted') });
  if (choice.workspace.disabled)
    details.append(span(t({ en: '  disabled', zh: '  已停用' }), { color: themeColor('textDim') }));
  if (choice.workspace.current) {
    details.append(
      span(` ${t(CURRENT_MARK)}`, { color: themeColor('success'), userSelect: 'none' }),
    );
  }
  const element = new Box();
  Object.assign(element.style, { flexDirection: 'row', gap: 2 });
  element.append(nameCell, details);
  return { element, choice, pointer, name, index: 0 };
}
