import type { ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import { getOpenPlatformById, isOpenPlatformId } from '@moonshot-ai/kimi-code-account';
import {
  Key,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, Span, TextBlock, themeColor, type DomComponent } from '@moonshot-ai/pi-tui/dom';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import { CURRENT_MARK, SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme } from '#/tui/theme';
import { focusOnUnfocusedMouse, handleSelectableListMouse } from '#/tui/utils/mouse-hit-test';
import { printableChar } from '#/tui/utils/printable-key';
import { pageView, type PageView } from '#/tui/utils/paging';

import {
  blankRow,
  indented,
  pointerSpan,
  rowRegions,
  ruledFrame,
  showPointer,
  showText,
  singleLine,
} from './dialog-elements';
import { providerDisplayName } from './model-selector';

interface ConfirmState {
  readonly label: string;
  readonly providerIds: readonly string[];
}

export interface ProviderManagerOptions {
  readonly providers: Record<string, ProviderConfig>;
  readonly activeProviderId?: string;
  readonly onAdd: () => void;
  readonly onDeleteSource: (providerIds: readonly string[]) => void;
  readonly onClose: () => void;
}

interface SourceRow {
  readonly kind: 'source';
  readonly id: string;
  readonly label: string;
  readonly providerIds: readonly string[];
  readonly hasActive: boolean;
  readonly baseUrl?: string;
}

interface AddRow {
  readonly kind: 'add';
  readonly id: '__add__';
  readonly label: string;
}

type Row = SourceRow | AddRow;

const ADD_ROW_LABEL = '[ Add New Platform ]';
const PAGE_SIZE = 8;
const HEADER_HINT = '↑↓ navigate · D delete · Esc cancel';
const NO_PROVIDERS = 'No providers configured.';

function buildRows(opts: ProviderManagerOptions): readonly Row[] {
  const sources: SourceRow[] = [];

  const customRegistryIndex = new Map<string, number>();

  for (const [id, cfg] of Object.entries(opts.providers)) {
    if (id === DEFAULT_OAUTH_PROVIDER_NAME) continue;

    const isActive = id === opts.activeProviderId;

    if (isOpenPlatformId(id)) {
      const platform = getOpenPlatformById(id);
      sources.push({
        kind: 'source',
        id: `open:${id}`,
        label: platform?.name ?? id,
        providerIds: [id],
        hasActive: isActive,
      });
      continue;
    }

    const baseUrl =
      typeof cfg === 'object' && cfg !== null && 'baseUrl' in cfg && typeof cfg.baseUrl === 'string'
        ? cfg.baseUrl
        : undefined;

    const registryId = cfg.registry;
    if (registryId !== undefined && registryId.length > 0) {
      const existingIdx = customRegistryIndex.get(registryId);
      if (existingIdx !== undefined) {
        const existing = sources[existingIdx];
        if (existing !== undefined && existing.kind === 'source') {
          sources[existingIdx] = {
            kind: 'source',
            id: existing.id,
            label: existing.label,
            providerIds: [...existing.providerIds, id],
            hasActive: existing.hasActive || isActive,
            baseUrl: existing.baseUrl,
          };
        }
        continue;
      }
      customRegistryIndex.set(registryId, sources.length);
      sources.push({
        kind: 'source',
        id: `custom:${registryId}`,
        label: registryId,
        providerIds: [id],
        hasActive: isActive,
        baseUrl,
      });
      continue;
    }

    sources.push({
      kind: 'source',
      id: `provider:${id}`,
      label: providerDisplayName(id, opts.providers),
      providerIds: [id],
      hasActive: isActive,
      baseUrl,
    });
  }

  return [...sources, { kind: 'add', id: '__add__', label: ADD_ROW_LABEL }];
}

interface RowElements {
  readonly row: Row;
  readonly element: Box;
  readonly pointer: Span;
  readonly label: Span;
}

interface ManagerElements {
  readonly root: Box;
  readonly rows: Box;
  readonly confirmRow: Box;
  readonly confirm: TextBlock;
  readonly pageRow: Box;
  readonly pageNote: TextBlock;
  shown: RowElements[];
}

export class ProviderManagerComponent implements DomComponent, Focusable {
  focused = false;
  private opts: ProviderManagerOptions;
  private rows: readonly Row[];
  private selectedIndex: number;
  private confirm: ConfirmState | undefined;
  private readonly shownAt = Date.now();
  private elements: ManagerElements | undefined;

  constructor(opts: ProviderManagerOptions) {
    this.opts = opts;
    this.rows = buildRows(opts);
    const activeIdx = opts.activeProviderId
      ? this.rows.findIndex(
          (row) => row.kind === 'source' && row.providerIds.includes(opts.activeProviderId ?? ''),
        )
      : -1;
    this.selectedIndex = Math.max(activeIdx, 0);
    this.confirm = undefined;
  }

  setOptions(next: ProviderManagerOptions): void {
    const previousSelected = this.rows[this.selectedIndex];
    const previousSelectedId = previousSelected?.id;
    const previousFirstProviderId =
      previousSelected?.kind === 'source' ? previousSelected.providerIds[0] : undefined;

    this.opts = next;
    this.rows = buildRows(next);
    this.confirm = undefined;

    let newIdx = -1;
    if (previousSelectedId !== undefined) {
      newIdx = this.rows.findIndex((row) => row.id === previousSelectedId);
    }
    if (newIdx < 0 && previousFirstProviderId !== undefined) {
      newIdx = this.rows.findIndex(
        (row) => row.kind === 'source' && row.providerIds.includes(previousFirstProviderId),
      );
    }
    if (newIdx < 0) {
      newIdx = Math.min(this.selectedIndex, Math.max(0, this.rows.length - 1));
    }
    this.selectedIndex = newIdx;
    this.invalidate();
    this.updateElements();
  }

  invalidate(): void {}

  private page(): PageView {
    return pageView(this.rows.length, this.selectedIndex, PAGE_SIZE);
  }

  handleInput(data: string): void {
    this.applyInput(data);
    this.updateElements();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const elements = this.elements;
    if (elements?.root.isConnected !== true || event.type === 'drag' || event.type === 'release') return undefined;
    if (this.confirm !== undefined) return this.focused ? undefined : focusOnUnfocusedMouse(event);
    const result = handleSelectableListMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: rowRegions(elements.shown.map((row) => row.element), elements.root, this.page().start),
      select: (index) => {
        const changed = this.selectedIndex !== index;
        this.selectedIndex = index;
        return changed;
      },
      activate: (index) => {
        if (this.rows[index]?.kind === 'add') this.opts.onAdd();
      },
    });
    this.updateElements();
    return result;
  }

  private applyInput(data: string): void {
    if (this.confirm !== undefined) {
      this.handleConfirmInput(data);
      return;
    }

    if (matchesKey(data, Key.escape)) {
      this.opts.onClose();
      return;
    }

    const rows = this.rows;

    if (matchesKey(data, Key.up)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.down)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.min(rows.length - 1, this.selectedIndex + 1);
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.left) || matchesKey(data, Key.pageUp)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.max(0, this.selectedIndex - PAGE_SIZE);
      this.invalidate();
      return;
    }
    if (matchesKey(data, Key.right) || matchesKey(data, Key.pageDown)) {
      if (rows.length === 0) return;
      this.selectedIndex = Math.min(rows.length - 1, this.selectedIndex + PAGE_SIZE);
      this.invalidate();
      return;
    }

    if (matchesKey(data, Key.enter)) {
      const selected = rows[this.selectedIndex];
      if (selected?.kind === 'add') {
        this.opts.onAdd();
      }
      return;
    }

    const ch = printableChar(data);
    if (ch === 'd' || ch === 'D') {
      this.armDeleteConfirm();
    }
  }

  private armDeleteConfirm(): void {
    const selected = this.rows[this.selectedIndex];
    if (selected === undefined || selected.kind === 'add') return;
    const ids = selected.providerIds;
    const prompt =
      ids.length === 1
        ? `Delete platform "${selected.label}"?`
        : `Delete platform "${selected.label}" and all ${String(ids.length)} providers?`;
    this.confirm = {
      label: prompt,
      providerIds: ids,
    };
    this.invalidate();
  }

  private handleConfirmInput(data: string): void {
    const k = printableChar(data);
    if (matchesKey(data, Key.escape) || k === 'n' || k === 'N') {
      this.confirm = undefined;
      this.invalidate();
      return;
    }
    if (k === 'y' || k === 'Y') {
      const confirm = this.confirm;
      this.confirm = undefined;
      this.invalidate();
      if (confirm === undefined) return;
      this.opts.onDeleteSource(confirm.providerIds);
      return;
    }
  }

  render(width: number): string[] {
    const lines: string[] = [];

    const border = currentTheme.fg('primary', '─'.repeat(width));
    lines.push(border);
    lines.push(currentTheme.boldFg('primary', ' Providers'));
    lines.push(currentTheme.fg('textMuted', ' ' + HEADER_HINT));
    lines.push('');

    const rows = this.rows;
    if (rows.length === 0) {
      lines.push(currentTheme.fg('textMuted', `  ${NO_PROVIDERS}`));
    } else {
      const view = this.page();
      for (let i = view.start; i < view.end; i++) {
        const row = rows[i];
        if (row === undefined) continue;
        for (const line of renderRow(row, { isSelected: i === this.selectedIndex, width })) {
          lines.push(line);
        }
      }
    }

    lines.push('');

    if (this.confirm !== undefined) {
      lines.push(this.renderConfirmLine(width));
    } else {
      const pageNote = this.pageNote();
      if (pageNote !== undefined) {
        lines.push(currentTheme.fg('textMuted', ` ${pageNote}`));
      }
    }

    lines.push(border);
    return lines.map((line) => truncateToWidth(line, width));
  }

  private renderConfirmLine(width: number): string {
    const styled = currentTheme.boldFg('warning', `  ${this.confirmText()}`);
    return truncateToWidth(styled, width, '…');
  }

  [DOM_ELEMENT](): Box {
    this.elements ??= this.createElements();
    return this.elements.root;
  }

  private confirmText(): string {
    return `${this.confirm?.label ?? ''} [y/N]`;
  }

  private pageNote(): string | undefined {
    const view = this.page();
    return view.pageCount > 1 ? `Page ${String(view.page + 1)}/${String(view.pageCount)}` : undefined;
  }

  private createElements(): ManagerElements {
    const confirm = singleLine('', { color: themeColor('warning'), bold: true });
    const pageNote = singleLine('', { color: themeColor('textMuted') });
    const elements: ManagerElements = {
      root: ruledFrame(),
      rows: new Box(),
      confirmRow: indented(2, confirm),
      confirm,
      pageRow: indented(1, pageNote),
      pageNote,
      shown: [],
    };
    elements.root.append(
      indented(1, singleLine('Providers', { color: themeColor('primary'), bold: true })),
      indented(1, singleLine(HEADER_HINT, { color: themeColor('textMuted') })),
      blankRow(),
      elements.rows,
      blankRow(),
      elements.confirmRow,
      elements.pageRow,
    );
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const view = this.page();
    const shown = this.rows.slice(view.start, view.end);
    if (elements.shown.length !== shown.length || elements.shown.some((row, offset) => row.row !== shown[offset])) {
      elements.shown = shown.map(rowElements);
      elements.rows.replaceChildren(
        ...(shown.length === 0
          ? [indented(2, singleLine(NO_PROVIDERS, { color: themeColor('textMuted') }))]
          : elements.shown.map((row) => row.element)),
      );
    }
    elements.shown.forEach(({ row, pointer, label }, offset) => {
      const selected = view.start + offset === this.selectedIndex;
      showPointer(pointer, selected);
      const tone = selected || row.kind === 'add' ? 'primary' : 'text';
      Object.assign(label.style, { color: themeColor(tone), bold: selected });
    });
    elements.confirmRow.hidden = this.confirm === undefined;
    showText(elements.confirm, this.confirm === undefined ? '' : this.confirmText());
    const pageNote = this.pageNote();
    elements.pageRow.hidden = this.confirm !== undefined || pageNote === undefined;
    showText(elements.pageNote, pageNote ?? '');
  }
}

function rowElements(row: Row): RowElements {
  const pointer = pointerSpan();
  const label = new Span(row.label);
  const labelCell = singleLine('');
  labelCell.append(pointer, label);
  const head = new Box();
  head.style.flexDirection = 'row';
  head.append(labelCell);
  if (row.kind === 'source' && row.hasActive) {
    head.append(singleLine(` ${CURRENT_MARK}`, { color: themeColor('success'), flexShrink: 0, userSelect: 'none' }));
  }
  const element = new Box();
  element.append(head);
  if (row.kind === 'source' && row.baseUrl !== undefined && row.baseUrl.length > 0) {
    element.append(indented(6, singleLine(row.baseUrl, { color: themeColor('textMuted') })));
  }
  return { row, element, pointer, label };
}


function renderRow(
  row: Row,
  ctx: { isSelected: boolean; width: number },
): string[] {
  const { isSelected, width } = ctx;
  const pointer = isSelected ? SELECT_POINTER : ' ';
  const pointerStyle = (text: string) =>
    isSelected ? currentTheme.fg('primary', text) : currentTheme.fg('textDim', text);
  const labelStyle = (text: string) =>
    isSelected
      ? currentTheme.boldFg('primary', text)
      : row.kind === 'add'
        ? currentTheme.fg('primary', text)
        : currentTheme.fg('text', text);

  const isActive = row.kind === 'source' && row.hasActive;
  const marker = isActive ? ` ${CURRENT_MARK}` : '';

  const labelWidth = Math.max(0, width - 4 - visibleWidth(marker));
  const labelText = truncateToWidth(row.label, labelWidth, '…');
  let line = `  ${pointerStyle(`${pointer} `)}${labelStyle(labelText)}`;
  if (isActive) line += currentTheme.fg('success', marker);

  const lines: string[] = [line];

  if (row.kind === 'source' && row.baseUrl !== undefined && row.baseUrl.length > 0) {
    const urlText = truncateToWidth(row.baseUrl, Math.max(0, width - 6), '…');
    lines.push(currentTheme.fg('textMuted', `      ${urlText}`));
  }

  return lines;
}
