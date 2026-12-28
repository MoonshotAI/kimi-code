import type { ManagedWorkspace } from '@moonshot-ai/kimi-code-sdk';
import {
  Key,
  matchesKey,
  truncateToWidth,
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

import { warningLines } from '#/tui/components/chrome/dock-section';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { searchWords, t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { businessWorkspaceLabel } from '#/tui/utils/business-membership';
import { focusOnUnfocusedMouse, rowIndexAt } from '#/tui/utils/mouse-hit-test';
import { moreBelowLabel, SearchableList } from '#/tui/utils/searchable-list';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { DialogTitleRow, RuledScrollDialogView, SearchQueryRow } from './choice-picker';
import {
  choiceLine,
  ElementDialog,
  listView,
  ONE_ROW,
  revealRow,
  showChoice,
} from './dialog-elements';
import { HintRow, KeyHints } from './key-hints';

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
    const kind: LocalizedText = {
      en: ws.kindLabel,
      zh: ws.kind === 'business' ? '企业空间' : '个人空间',
    };
    return {
      workspace: ws,
      name,
      secondaryLabel: t(kind),
      searchText: `${name} ${searchWords(kind)}`,
    };
  });
}

interface ChoiceRow {
  readonly element: Box;
  readonly choice: WorkspaceChoice;
  readonly pointer: Span;
  readonly name: Span;
  index: number;
}

export interface WorkspaceSelectorViewState {
  readonly hint: string;
  readonly query: string;
  readonly warningShown: boolean;
  readonly choices: readonly WorkspaceChoice[];
  readonly pageStart: number;
  readonly selectedIndex: number;
  readonly footerNote: string | undefined;
}

export interface WorkspaceSelectorViewOptions {
  state?: WorkspaceSelectorViewState;
  focused?: boolean;
  shownAt?: number;
}

export interface WorkspaceSelectorViewEventMap extends ElementEventMap {
  itemselect: TuiCustomEvent<{ readonly index: number }>;
  itemactivate: TuiCustomEvent<{ readonly index: number }>;
  listwheel: TuiCustomEvent<{ readonly deltaY: number }>;
}

const EMPTY_WORKSPACE_STATE: WorkspaceSelectorViewState = {
  hint: '',
  query: '',
  warningShown: false,
  choices: [],
  pageStart: 0,
  selectedIndex: 0,
  footerNote: undefined,
};

export class WorkspaceSelectorView extends RuledScrollDialogView {
  declare readonly [eventMap]: WorkspaceSelectorViewEventMap;

  readonly #titleRow = new DialogTitleRow({
    title: t({ en: 'Switch workspace', zh: '切换工作空间' }),
    searchable: true,
  });
  readonly #hint = new KeyHints('textMuted', { paddingLeft: 1 });
  readonly #warning = new Box();
  readonly #searchRow = new SearchQueryRow();
  readonly #noMatches = new Box();
  readonly #rows = listView();
  readonly #footer = new Box();
  readonly #footerNote = new HintRow(
    { ...ONE_ROW, color: themeColor('textMuted') },
    { paddingLeft: 1 },
  );
  #choiceRows: ChoiceRow[] = [];
  #state: WorkspaceSelectorViewState = EMPTY_WORKSPACE_STATE;

  constructor(options: WorkspaceSelectorViewOptions = {}) {
    super({ focused: options.focused, shownAt: options.shownAt });

    const warningBlock = new TextBlock(
      t(DISABLED_WORKSPACE_WARNING).trim().split(/\s+/).join(' '),
    );
    warningBlock.style.color = themeColor('warning');
    const warningRow = new Box();
    warningRow.style.paddingLeft = 1;
    warningRow.append(warningBlock);
    this.#warning.append(warningRow);

    const noMatchesText = new TextBlock(t({ en: 'No matches', zh: '没有匹配项' }));
    noMatchesText.style.textWrap = 'nowrap';
    noMatchesText.style.textOverflow = 'ellipsis';
    noMatchesText.style.color = themeColor('textMuted');
    this.#noMatches.style.paddingLeft = 3;
    this.#noMatches.append(noMatchesText);

    const footerSpacer = new Box();
    footerSpacer.style.height = 1;
    this.#footer.append(footerSpacer, this.#footerNote.element);

    const topSpacer = new Box();
    topSpacer.style.height = 1;
    const bottomSpacer = new Box();
    bottomSpacer.style.height = 1;

    this.forwardFocusedWheel((deltaY) => {
      this.dispatchEvent(new TuiCustomEvent('listwheel', { detail: { deltaY } }));
    });
    this.append(
      this.#titleRow,
      this.#hint.element,
      this.#warning,
      topSpacer,
      this.#searchRow,
      this.#noMatches,
      this.#rows,
      this.#footer,
      bottomSpacer,
    );

    this.state = options.state ?? EMPTY_WORKSPACE_STATE;
  }

  get state(): WorkspaceSelectorViewState {
    return this.#state;
  }

  set state(next: WorkspaceSelectorViewState) {
    this.#state = next;
    this.#hint.text = next.hint;
    this.#titleRow.hasQuery = next.query.length > 0;
    this.#warning.hidden = !next.warningShown;
    this.#searchRow.query = next.query;
    this.#footer.hidden = next.footerNote === undefined;
    this.#footerNote.text = next.footerNote ?? '';

    const shown = next.choices;
    this.#noMatches.hidden = shown.length > 0;
    this.#rows.hidden = shown.length === 0;
    if (
      this.#choiceRows.length !== shown.length ||
      this.#choiceRows.some((row, offset) => row.choice !== shown[offset])
    ) {
      const nameWidth = Math.max(0, ...shown.map((choice) => visibleWidth(choice.name)));
      this.#choiceRows = shown.map((choice) => {
        const row = choiceRow(choice, nameWidth);
        this.bindRow(
          row.element,
          () => this.dispatchEvent(new TuiCustomEvent('itemselect', { detail: { index: row.index } })),
          () => this.dispatchEvent(new TuiCustomEvent('itemactivate', { detail: { index: row.index } })),
        );
        return row;
      });
      this.#rows.replaceChildren(...this.#choiceRows.map((row) => row.element));
    }
    this.#choiceRows.forEach((row, offset) => {
      row.index = next.pageStart + offset;
      showChoice(
        row.pointer,
        row.name,
        row.index === next.selectedIndex,
        row.choice.workspace.disabled ? 'textDim' : 'text',
      );
    });
    revealRow(this.#choiceRows[next.selectedIndex - next.pageStart]?.element);
  }
}

interface SelectorElements {
  readonly root: WorkspaceSelectorView;
}

export class WorkspaceSelectorComponent extends ElementDialog<SelectorElements> {
  private readonly opts: WorkspaceSelectorOptions;
  private readonly list: SearchableList<WorkspaceChoice>;
  private readonly totalCount: number;
  private readonly shownAt = Date.now();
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
      currentTheme.boldFg('primary', t({ en: ' Switch workspace', zh: ' 切换工作空间' })) + titleSuffix,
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
      ? moreBelowLabel(remainingBelow)
      : undefined;
  }

  protected createElements(): SelectorElements {
    const root = new WorkspaceSelectorView({
      shownAt: this.shownAt,
    });
    root.addEventListener('listwheel', ({ detail }) => {
      if (this.scrollChoices(detail.deltaY)) this.updateElements();
    });
    root.addEventListener('itemselect', ({ detail }) => {
      if (this.selectIndex(detail.index)) this.updateElements();
    });
    root.addEventListener('itemactivate', ({ detail }) => {
      const chosen = this.list.view().items[detail.index];
      if (chosen !== undefined && this.confirmChoice(chosen)) this.updateElements();
    });
    return { root };
  }

  protected syncElements({ root }: SelectorElements): void {
    const view = this.list.view();
    root.state = {
      hint: this.hint(),
      query: view.query,
      warningShown: this.warningShown,
      choices: view.items.slice(view.page.start, view.page.end),
      pageStart: view.page.start,
      selectedIndex: view.selectedIndex,
      footerNote: this.footerNote(),
    };
    root.focused = this.focused;
  }
}

function choiceRow(choice: WorkspaceChoice, nameWidth: number): ChoiceRow {
  const { line: nameCell, pointer, label: name } = choiceLine(choice.name);
  nameCell.style.width = 4 + nameWidth;
  nameCell.style.minWidth = 4 + Math.min(NAME_KEPT_WHOLE, nameWidth);
  const details = new TextBlock(choice.secondaryLabel);
  details.style.textWrap = 'nowrap';
  details.style.textOverflow = 'ellipsis';
  details.style.color = themeColor('textMuted');
  if (choice.workspace.disabled) {
    const disabled = new Span(t({ en: '  disabled', zh: '  已停用' }));
    disabled.style.color = themeColor('textDim');
    details.append(disabled);
  }
  if (choice.workspace.current) {
    const current = new Span(` ${t(CURRENT_MARK)}`);
    current.style.color = themeColor('success');
    current.style.userSelect = 'none';
    details.append(current);
  }
  const element = new Box();
  element.style.flexDirection = 'row';
  element.style.gap = 2;
  element.append(nameCell, details);
  return { element, choice, pointer, name, index: 0 };
}
