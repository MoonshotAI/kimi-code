import {
  Key,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type Focusable,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, ScrollView, Span, TextBlock, themeColor, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import type { WorkspaceTrustInfo } from '@moonshot-ai/kimi-code-sdk';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { pageView, type PageView } from '#/tui/utils/paging';
import { isSettlingClick } from '#/tui/utils/terminal-focus';

import { blankRow, indented, pointerSpan, ruledFrame, showPointer, showText, singleLine, wrappedText } from './dialog-elements';

export type TrustPromptChoice = 'trust' | 'distrust';

export interface TrustPromptOptions {
  readonly info: WorkspaceTrustInfo;
  readonly getAvailableRows?: () => number;
  readonly onSelect: (choice: TrustPromptChoice) => void;
}

const OPTIONS: readonly { value: TrustPromptChoice; label: string }[] = [
  { value: 'trust', label: 'Trust and continue' },
  { value: 'distrust', label: 'Exit' },
];

const TITLE = 'Trust this project?';
const HINT = '↑↓ navigate · Enter select · Esc exit';
const ENLARGE = 'Enlarge terminal to review sources. Esc exit.';
const FOOTER_NOTES = [
  'Trust is remembered for this project, including future project config changes.',
  'Tool approvals follow your permission settings.',
] as const;
const HEADER_ROWS = 4;

type DisclosureRow = { readonly text: string; readonly indent: number; readonly tone: ColorToken } | undefined;

interface Paging {
  readonly canConfirm: boolean;
  readonly bodyRows: number;
  readonly pageSize: number;
  readonly page: PageView;
}

interface OptionRow {
  readonly row: TextBlock;
  readonly pointer: Span;
  readonly label: Span;
}

interface PromptElements {
  readonly root: Box;
  readonly title: Box;
  readonly enlarge: Box;
  readonly full: Box;
  readonly body: ScrollView;
  readonly content: Box;
  readonly spacer: Box;
  readonly pageRow: Box;
  readonly pageNote: TextBlock;
  readonly options: readonly OptionRow[];
}

export class TrustPromptComponent implements DomComponent, Focusable {
  focused = false;
  private selectedIndex = 0;
  private disclosureIndex = 0;
  private disclosurePageSize = 1;
  private canConfirm = true;
  private optionRows: readonly number[] = [];
  private readonly shownAt = Date.now();
  private elements: PromptElements | undefined;
  private laidOut: { readonly width: number; readonly rows: number; readonly bodyRows: number } | undefined;

  constructor(private readonly opts: TrustPromptOptions) {}

  invalidate(): void {}

  handleInput(data: string): void {
    this.applyInput(data);
    this.updateElements();
  }

  consumeLayoutChange(): boolean {
    const elements = this.elements;
    if (elements?.root.isConnected !== true) return false;
    const previous = this.laidOut;
    const width = elements.root.getBoundingClientRect().width;
    const rows = this.availableRows();
    const bodyRows =
      previous !== undefined && elements.full.hidden ? previous.bodyRows : elements.content.getBoundingClientRect().height;
    if (width === previous?.width && rows === previous.rows && bodyRows === previous.bodyRows) return false;
    this.laidOut = { width, rows, bodyRows };
    this.updateElements();
    return true;
  }

  private applyInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.opts.onSelect('distrust');
      return;
    }
    if (matchesKey(data, Key.up)) {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
      return;
    }
    if (matchesKey(data, Key.down)) {
      this.selectedIndex = Math.min(OPTIONS.length - 1, this.selectedIndex + 1);
      return;
    }
    const previousPage = matchesKey(data, Key.left) || matchesKey(data, Key.pageUp);
    const nextPage = matchesKey(data, Key.right) || matchesKey(data, Key.pageDown);
    if (previousPage || nextPage) {
      this.disclosureIndex = Math.max(0, this.disclosureIndex + (previousPage ? -1 : 1) * this.disclosurePageSize);
      return;
    }
    if (this.confirmable() && (matchesKey(data, Key.enter) || matchesKey(data, Key.space))) {
      this.opts.onSelect(OPTIONS[this.selectedIndex]!.value);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = this.applyMouse(event);
    this.updateElements();
    return result;
  }

  private applyMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!this.focused) {
      if (event.type === 'press') return { handled: true };
      if (event.type === 'click') return { handled: true, focus: true };
      return undefined;
    }
    if (event.type === 'move') {
      const index = this.shownOptionRows().indexOf(event.y);
      if (index === -1) return undefined;
      const changed = this.selectedIndex !== index;
      this.selectedIndex = index;
      return { handled: true, render: changed };
    }
    if (event.button !== 'left') return undefined;
    const index = this.shownOptionRows().indexOf(event.y);
    if (index === -1) return undefined;
    if (event.type === 'press') {
      this.selectedIndex = index;
      return { handled: true, render: true };
    }
    if (event.type === 'click' && this.confirmable() && !isSettlingClick(this.shownAt)) {
      this.selectedIndex = index;
      this.opts.onSelect(OPTIONS[index]!.value);
    }
    return { handled: true };
  }

  render(width: number): string[] {
    this.optionRows = [];
    const rule = currentTheme.fg('primary', '─'.repeat(width));
    const availableRows = this.availableRows();
    const header = [
      rule,
      currentTheme.boldFg('primary', ` ${TITLE}`),
      currentTheme.fg('textMuted', ` ${HINT}`),
      '',
    ];
    const body = this.bodyLines(width);
    const footer = [...this.footerNoteLines(width), ''];
    const optionRows: number[] = [];
    for (const [i, option] of OPTIONS.entries()) {
      const selected = i === this.selectedIndex;
      const pointer = selected ? SELECT_POINTER : ' ';
      const label = selected
        ? currentTheme.boldFg('primary', option.label)
        : currentTheme.fg('text', option.label);
      optionRows.push(footer.length);
      footer.push(currentTheme.fg(selected ? 'primary' : 'textDim', `  ${pointer} `) + label);
    }
    footer.push(rule);
    const paging = this.pagingFor(body.length, footer.length);
    this.canConfirm = paging.canConfirm;
    if (!this.canConfirm) {
      return [header[1]!, ` ${ENLARGE}`]
        .slice(0, availableRows)
        .map((line) => truncateToWidth(line, width));
    }
    this.disclosurePageSize = paging.pageSize;
    const { page } = paging;
    this.disclosureIndex = page.start;
    const lines = [...header, ...body.slice(page.start, page.end)];
    while (lines.length < header.length + this.disclosurePageSize) lines.push('');
    if (page.pageCount > 1)
      lines.push(currentTheme.fg('textMuted', ` ←→ page · ${page.page + 1} / ${page.pageCount}`));
    this.optionRows = optionRows.map((row) => lines.length + row);
    lines.push(...footer);
    return lines.map((line) => truncateToWidth(line, width));
  }

  [DOM_ELEMENT](): Box {
    this.elements ??= this.createElements();
    return this.elements.root;
  }

  private availableRows(): number {
    return Math.max(0, Math.floor(this.opts.getAvailableRows?.() ?? Infinity));
  }

  private pagingFor(bodyRows: number, footerRows: number): Paging {
    const availableRows = this.availableRows();
    const needsPaging = HEADER_ROWS + bodyRows + footerRows > availableRows;
    const pageSize = needsPaging ? availableRows - HEADER_ROWS - footerRows - 1 : bodyRows;
    return {
      canConfirm: HEADER_ROWS + footerRows + 2 <= availableRows,
      bodyRows,
      pageSize,
      page: pageView(bodyRows, this.disclosureIndex, pageSize),
    };
  }

  private shownPaging(): Paging | undefined {
    if (this.elements?.root.isConnected !== true || this.laidOut === undefined) return undefined;
    const { width, bodyRows } = this.laidOut;
    return this.pagingFor(bodyRows, this.footerNoteLines(width).length + 1 + OPTIONS.length + 1);
  }

  private confirmable(): boolean {
    return this.shownPaging()?.canConfirm ?? this.canConfirm;
  }

  private shownOptionRows(): readonly number[] {
    const elements = this.elements;
    if (elements?.root.isConnected !== true) return this.optionRows;
    if (elements.full.hidden) return [];
    const top = elements.root.getBoundingClientRect().y;
    return elements.options.map(({ row }) => row.getBoundingClientRect().y - top);
  }

  private bodyLines(width: number): string[] {
    return [
      ...wrap(this.opts.info.projectRoot, 1, width, 'textStrong'),
      '',
      ...this.disclosure().flatMap((row) => (row === undefined ? [''] : wrap(row.text, row.indent, width, row.tone))),
    ];
  }

  private footerNoteLines(width: number): string[] {
    return FOOTER_NOTES.flatMap((note) => wrap(note, 1, width, 'textMuted'));
  }

  private disclosure(): DisclosureRow[] {
    const {
      gatedMcpServers,
      gatedAdditionalDirs,
      additionalDirSources,
      instructionSources,
      warnings,
    } = this.opts.info;
    const rows: DisclosureRow[] = [];
    if (gatedMcpServers.length > 0) {
      const origins = [...new Set(gatedMcpServers.map((server) => server.origin))];
      rows.push(
        {
          text: `Start ${gatedMcpServers.length} MCP ${
            gatedMcpServers.length === 1 ? 'server' : 'servers'
          } automatically`,
          indent: 1,
          tone: 'warning',
        },
        {
          text: `Config: ${origins.map((path) => relativize(this.opts.info.projectRoot, path)).join(', ')}`,
          indent: 3,
          tone: 'textMuted',
        },
        undefined,
      );
    }
    if (gatedAdditionalDirs.length > 0) {
      rows.push({
        text: `Access ${gatedAdditionalDirs.length} ${
          gatedAdditionalDirs.length === 1 ? 'folder' : 'folders'
        } outside this project`,
        indent: 1,
        tone: 'warning',
      });
      if (additionalDirSources.length > 0) {
        rows.push({
          text: `Config: ${additionalDirSources
            .map((path) => relativize(this.opts.info.projectRoot, path))
            .join(', ')}`,
          indent: 3,
          tone: 'textMuted',
        });
      }
      rows.push(undefined);
    }
    if (instructionSources.paths.length > 0) {
      const hasInstructions =
        instructionSources.agentsMdPaths.length > 0 || instructionSources.skills.length > 0;
      const subject = hasInstructions
        ? instructionSources.agentProfiles.length > 0
          ? 'instructions and agent profiles'
          : 'instructions'
        : 'agent profiles';
      rows.push(
        { text: `Load project ${subject}`, indent: 1, tone: 'text' },
        {
          text: `Check: ${instructionSources.paths.map((path) => relativize(this.opts.info.projectRoot, path)).join(' · ')}`,
          indent: 3,
          tone: 'textMuted',
        },
        undefined,
      );
    }
    for (const warning of warnings) rows.push({ text: warning, indent: 1, tone: 'warning' });
    if (rows.length === 0) {
      rows.push(
        { text: 'No project integrations or instructions to activate.', indent: 1, tone: 'textMuted' },
        undefined,
      );
    }
    return rows;
  }

  private createElements(): PromptElements {
    const content = new Box();
    content.append(
      paragraph(1, this.opts.info.projectRoot, 'textStrong'),
      blankRow(),
      ...this.disclosure().map((row) => (row === undefined ? blankRow() : paragraph(row.indent, row.text, row.tone))),
    );
    const spacer = new Box();
    const body = new ScrollView();
    body.style.scrollbarWidth = 'none';
    body.append(content, spacer);
    const pageNote = singleLine('', { color: themeColor('textMuted') });
    const options = OPTIONS.map(({ label }) => {
      const pointer = pointerSpan();
      const text = new Span(label);
      const row = singleLine('');
      row.append(pointer, text);
      return { row, pointer, label: text };
    });
    const full = new Box();
    const pageRow = indented(1, pageNote);
    full.append(
      indented(1, singleLine(HINT, { color: themeColor('textMuted') })),
      blankRow(),
      body,
      pageRow,
      ...FOOTER_NOTES.flatMap((note) => wrappedText(1, note, 'textMuted')),
      blankRow(),
      ...options.map(({ row }) => row),
    );
    const elements: PromptElements = {
      root: ruledFrame(),
      title: indented(1, singleLine(TITLE, { color: themeColor('primary'), bold: true })),
      enlarge: indented(1, singleLine(ENLARGE)),
      full,
      body,
      content,
      spacer,
      pageRow,
      pageNote,
      options,
    };
    elements.root.append(elements.title, elements.enlarge, full);
    this.elements = elements;
    this.updateElements();
    return elements;
  }

  private updateElements(): void {
    const elements = this.elements;
    if (elements === undefined) return;
    const paging = this.shownPaging();
    const canConfirm = paging?.canConfirm ?? true;
    const availableRows = this.availableRows();
    const ruled = canConfirm ? 'solid' : 'none';
    Object.assign(elements.root.style, { borderTopStyle: ruled, borderBottomStyle: ruled });
    elements.title.hidden = !canConfirm && availableRows < 1;
    elements.enlarge.hidden = canConfirm || availableRows < 2;
    elements.full.hidden = !canConfirm;
    const paged = paging !== undefined && paging.page.pageCount > 1;
    if (paging !== undefined && canConfirm) {
      this.disclosureIndex = paging.page.start;
      this.disclosurePageSize = paging.pageSize;
    }
    elements.pageRow.hidden = !paged;
    elements.body.style.height = paged ? paging.pageSize : undefined;
    elements.spacer.style.height = paged ? paging.pageSize * paging.page.pageCount - paging.bodyRows : 0;
    elements.body.scrollTop = paged ? paging.page.start : 0;
    showText(elements.pageNote, paged ? `←→ page · ${paging.page.page + 1} / ${paging.page.pageCount}` : '');
    elements.options.forEach(({ pointer, label }, index) => {
      const selected = index === this.selectedIndex;
      showPointer(pointer, selected);
      Object.assign(label.style, { color: themeColor(selected ? 'primary' : 'text'), bold: selected });
    });
  }
}

function wrap(text: string, indent: number, width: number, color: ColorToken): string[] {
  return wrapTextWithAnsi(sanitizeForDisplay(text), Math.max(1, width - indent)).map(
    (line) => `${' '.repeat(indent)}${currentTheme.fg(color, line)}`,
  );
}

function paragraph(indent: number, text: string, tone: ColorToken): Box {
  const shown = sanitizeForDisplay(text);
  if (shown === '') return blankRow();
  const block = new TextBlock(shown);
  block.style.color = themeColor(tone);
  return indented(indent, block);
}

function relativize(projectRoot: string, path: string): string {
  const normalizedDir = projectRoot.replaceAll('\\', '/');
  const normalizedPath = path.replaceAll('\\', '/');
  const prefix = normalizedDir.endsWith('/') ? normalizedDir : `${normalizedDir}/`;
  return normalizedPath.startsWith(prefix) ? normalizedPath.slice(prefix.length) : normalizedPath;
}

function sanitizeForDisplay(value: string): string {
  let result = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    result += char;
  }
  return result;
}
