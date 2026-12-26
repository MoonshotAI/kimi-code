import {
  Key,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from '@moonshot-ai/pi-tui';
import { Box, ScrollView, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import type { WorkspaceTrustInfo } from '@moonshot-ai/kimi-code-sdk';

import { SELECT_POINTER } from '#/tui/constant/symbols';
import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { focusOnUnfocusedMouse, handleSelectableListMouse } from '#/tui/utils/mouse-hit-test';
import { pageView, type PageView } from '#/tui/utils/paging';

import {
  blankRow,
  choiceLine,
  type ChoiceLine,
  ElementDialog,
  indented,
  multiLine,
  ONE_ROW,
  PointerPressTracker,
  ruledFrame,
  showChoice,
  singleLine,
  wrappedText,
} from './dialog-elements';
import { HintRow, hintRows, inlineHint, KeyHints, lineWithHints } from './key-hints';

export type TrustPromptChoice = 'trust' | 'distrust';

export interface TrustPromptOptions {
  readonly info: WorkspaceTrustInfo;
  readonly getAvailableRows?: () => number;
  readonly onSelect: (choice: TrustPromptChoice) => void;
}

const OPTIONS: readonly { value: TrustPromptChoice; label: LocalizedText }[] = [
  { value: 'trust', label: { en: 'Trust and continue', zh: '信任并继续' } },
  { value: 'distrust', label: { en: 'Exit', zh: '退出' } },
];

const TITLE: LocalizedText = { en: 'Trust this project?', zh: '信任这个项目？' };
const HINT: LocalizedText = {
  en: '↑↓ navigate · Enter select · Esc exit',
  zh: '↑↓ 移动 · Enter 确认 · Esc 退出',
};
const ENLARGE_NOTICE: LocalizedText = {
  en: 'Enlarge terminal to review sources.',
  zh: '终端太小，放大后才能查看配置来源。',
};
const ENLARGE_KEY: LocalizedText = { en: ' Esc exit.', zh: 'Esc 退出。' };
const FOOTER_NOTES: readonly LocalizedText[] = [
  {
    en: 'Trust is remembered for this project, including future project config changes.',
    zh: '信任会一直有效，以后这个项目的配置变更也不再询问。',
  },
  {
    en: 'Tool approvals follow your permission settings.',
    zh: '工具调用是否需要审批，仍由你的权限设置决定。',
  },
];
const HEADER_ROWS = 4;

type DisclosureRow = { readonly text: string; readonly indent: number; readonly tone: ColorToken } | undefined;

interface Paging {
  readonly headerRows: number;
  readonly canConfirm: boolean;
  readonly bodyRows: number;
  readonly pageSize: number;
  readonly page: PageView;
}

interface PromptElements {
  readonly root: Box;
  readonly title: Box;
  readonly enlarge: Box;
  readonly full: Box;
  readonly hint: Box;
  readonly body: ScrollView;
  readonly content: Box;
  readonly spacer: Box;
  readonly pageNote: HintRow;
  readonly options: readonly ChoiceLine[];
}

export class TrustPromptComponent extends ElementDialog<PromptElements> {
  private selectedIndex = 0;
  private disclosureIndex = 0;
  private disclosurePageSize = 1;
  private canConfirm = true;
  private optionRows: readonly number[] = [];
  private readonly shownAt = Date.now();
  private readonly press = new PointerPressTracker();
  private laidOut: { readonly width: number; readonly rows: number; readonly bodyRows: number } | undefined;

  constructor(private readonly opts: TrustPromptOptions) {
    super();
  }

  override consumeLayoutChange(): boolean {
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

  protected applyInput(data: string): void {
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
    if (this.elements?.root.isConnected === true) {
      return this.focused ? undefined : focusOnUnfocusedMouse(event);
    }
    const result = handleSelectableListMouse({
      event,
      focused: this.focused,
      shownAt: this.shownAt,
      regions: this.optionRows.map((row, index) => ({ start: row, end: row + 1, index })),
      select: (index) => {
        const changed = this.selectedIndex !== index;
        this.selectedIndex = index;
        return changed;
      },
      activate: (index) => {
        if (this.confirmable()) this.opts.onSelect(OPTIONS[index]!.value);
      },
    });
    this.updateElements();
    return result;
  }

  render(width: number): string[] {
    this.optionRows = [];
    const rule = currentTheme.fg('primary', '─'.repeat(width));
    const availableRows = this.availableRows();
    const header = [
      rule,
      currentTheme.boldFg('primary', ` ${t(TITLE)}`),
      currentTheme.fg('textMuted', ` ${t(HINT)}`),
      '',
    ];
    const body = this.bodyLines(width);
    const footer = [...this.footerNoteLines(width), ''];
    const optionRows: number[] = [];
    for (const [i, option] of OPTIONS.entries()) {
      const selected = i === this.selectedIndex;
      const pointer = selected ? SELECT_POINTER : ' ';
      const label = selected
        ? currentTheme.boldFg('primary', t(option.label))
        : currentTheme.fg('text', t(option.label));
      optionRows.push(footer.length);
      footer.push(currentTheme.fg(selected ? 'primary' : 'textDim', `  ${pointer} `) + label);
    }
    footer.push(rule);
    const paging = this.pagingFor(body.length, footer.length);
    this.canConfirm = paging.canConfirm;
    if (!this.canConfirm) {
      return [header[1]!, ` ${t(ENLARGE_NOTICE)}${t(ENLARGE_KEY)}`]
        .slice(0, availableRows)
        .map((line) => truncateToWidth(line, width));
    }
    this.disclosurePageSize = paging.pageSize;
    const { page } = paging;
    this.disclosureIndex = page.start;
    const lines = [...header, ...body.slice(page.start, page.end)];
    while (lines.length < header.length + this.disclosurePageSize) lines.push('');
    if (page.pageCount > 1)
      lines.push(
        currentTheme.fg(
          'textMuted',
          t({
            en: ` ←→ page · ${page.page + 1} / ${page.pageCount}`,
            zh: ` ←→ 翻页 · ${page.page + 1} / ${page.pageCount}`,
          }),
        ),
      );
    this.optionRows = optionRows.map((row) => lines.length + row);
    lines.push(...footer);
    return lines.map((line) => truncateToWidth(line, width));
  }

  private availableRows(): number {
    return Math.max(0, Math.floor(this.opts.getAvailableRows?.() ?? Infinity));
  }

  private pagingFor(bodyRows: number, footerRows: number, headerRows = HEADER_ROWS): Paging {
    const availableRows = this.availableRows();
    const needsPaging = headerRows + bodyRows + footerRows > availableRows;
    const pageSize = needsPaging ? availableRows - headerRows - footerRows - 1 : bodyRows;
    return {
      headerRows,
      canConfirm: headerRows + footerRows + 2 <= availableRows,
      bodyRows,
      pageSize,
      page: pageView(bodyRows, this.disclosureIndex, pageSize),
    };
  }

  private shownPaging(): Paging | undefined {
    if (this.elements?.root.isConnected !== true || this.laidOut === undefined) return undefined;
    const { width, bodyRows } = this.laidOut;
    const footerRows = this.footerNoteLines(width).length + 1 + OPTIONS.length + 1;
    const freeRows = this.availableRows() - HEADER_ROWS - footerRows - 2;
    const moreHintRows = Math.max(0, Math.min(freeRows, hintRows(t(HINT), width - 1) - 1));
    return this.pagingFor(bodyRows, footerRows, HEADER_ROWS + moreHintRows);
  }

  private confirmable(): boolean {
    return this.shownPaging()?.canConfirm ?? this.canConfirm;
  }

  private bodyLines(width: number): string[] {
    return [
      ...wrap(this.opts.info.projectRoot, 1, width, 'textStrong'),
      '',
      ...this.disclosure().flatMap((row) => (row === undefined ? [''] : wrap(row.text, row.indent, width, row.tone))),
    ];
  }

  private footerNoteLines(width: number): string[] {
    return FOOTER_NOTES.flatMap((note) => wrap(t(note), 1, width, 'textMuted'));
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
          text: t({
            en: `Start ${gatedMcpServers.length} MCP ${
              gatedMcpServers.length === 1 ? 'server' : 'servers'
            } automatically`,
            zh: `自动启动 ${gatedMcpServers.length} 个 MCP server`,
          }),
          indent: 1,
          tone: 'warning',
        },
        {
          text: t({
            en: `Config: ${origins.map((path) => relativize(this.opts.info.projectRoot, path)).join(', ')}`,
            zh: `配置：${origins.map((path) => relativize(this.opts.info.projectRoot, path)).join(', ')}`,
          }),
          indent: 3,
          tone: 'textMuted',
        },
        undefined,
      );
    }
    if (gatedAdditionalDirs.length > 0) {
      rows.push({
        text: t({
          en: `Access ${gatedAdditionalDirs.length} ${
            gatedAdditionalDirs.length === 1 ? 'folder' : 'folders'
          } outside this project`,
          zh: `访问项目外的 ${gatedAdditionalDirs.length} 个文件夹`,
        }),
        indent: 1,
        tone: 'warning',
      });
      if (additionalDirSources.length > 0) {
        const sources = additionalDirSources
          .map((path) => relativize(this.opts.info.projectRoot, path))
          .join(', ');
        rows.push({
          text: t({ en: `Config: ${sources}`, zh: `配置：${sources}` }),
          indent: 3,
          tone: 'textMuted',
        });
      }
      rows.push(undefined);
    }
    if (instructionSources.paths.length > 0) {
      const hasInstructions =
        instructionSources.agentsMdPaths.length > 0 || instructionSources.skills.length > 0;
      const text = hasInstructions
        ? instructionSources.agentProfiles.length > 0
          ? t({
              en: 'Load project instructions and agent profiles',
              zh: '加载项目指令和自定义 Agent',
            })
          : t({ en: 'Load project instructions', zh: '加载项目指令' })
        : t({ en: 'Load project agent profiles', zh: '加载项目的自定义 Agent' });
      rows.push(
        { text, indent: 1, tone: 'text' },
        {
          text: t({
            en: `Check: ${instructionSources.paths.map((path) => relativize(this.opts.info.projectRoot, path)).join(' · ')}`,
            zh: `请先查看：${instructionSources.paths.map((path) => relativize(this.opts.info.projectRoot, path)).join(' · ')}`,
          }),
          indent: 3,
          tone: 'textMuted',
        },
        undefined,
      );
    }
    for (const warning of warnings) rows.push({ text: warning, indent: 1, tone: 'warning' });
    if (rows.length === 0) {
      rows.push(
        {
          text: t({
            en: 'No project integrations or instructions to activate.',
            zh: '没有需要启用的项目集成或指令。',
          }),
          indent: 1,
          tone: 'textMuted',
        },
        undefined,
      );
    }
    return rows;
  }

  protected createElements(): PromptElements {
    const content = new Box();
    content.append(
      paragraph(1, this.opts.info.projectRoot, 'textStrong'),
      blankRow(),
      ...this.disclosure().map((row) => (row === undefined ? blankRow() : paragraph(row.indent, row.text, row.tone))),
    );
    const spacer = new Box();
    const body = new ScrollView();
    body.style.overflowY = 'hidden';
    body.append(content, spacer);
    const pageNote = new HintRow({ ...ONE_ROW, color: themeColor('textMuted') }, { paddingLeft: 1 });
    const options = OPTIONS.map(({ label }) => choiceLine(t(label)));
    const choices = new Box();
    choices.style.userSelect = 'none';
    choices.append(...options.map(({ line }) => line));
    const title = indented(1, singleLine(t(TITLE), { color: themeColor('primary'), bold: true }));
    title.style.userSelect = 'none';
    const full = new Box();
    const hint = new KeyHints('textMuted', { paddingLeft: 1 }, t(HINT)).element;
    full.append(
      hint,
      blankRow(),
      body,
      pageNote.element,
      ...FOOTER_NOTES.flatMap((note) => wrappedText(1, t(note), 'textMuted')),
      blankRow(),
      choices,
    );
    const elements: PromptElements = {
      root: ruledFrame(),
      title,
      enlarge: enlargeNotice(),
      full,
      hint,
      body,
      content,
      spacer,
      pageNote,
      options,
    };
    elements.root.append(elements.title, elements.enlarge, full);
    this.press.watch(elements.root);
    options.forEach((option, index) => {
      this.press.bind(option.line, {
        active: () => this.focused && !elements.full.hidden,
        shownAt: this.shownAt,
        select: () => {
          if (this.selectedIndex !== index) {
            this.selectedIndex = index;
            this.updateElements();
          }
        },
        activate: () => {
          if (this.confirmable()) this.opts.onSelect(OPTIONS[index]!.value);
        },
      });
    });
    return elements;
  }

  protected syncElements(elements: PromptElements): void {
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
      elements.hint.style.height = paging.headerRows - HEADER_ROWS + 1;
      this.disclosureIndex = paging.page.start;
      this.disclosurePageSize = paging.pageSize;
    }
    elements.pageNote.element.hidden = !paged;
    elements.body.style.height = paged ? paging.pageSize : undefined;
    elements.spacer.style.height = paged ? paging.pageSize * paging.page.pageCount - paging.bodyRows : 0;
    elements.body.scrollTop = paged ? paging.page.start : 0;
    elements.pageNote.text = paged
      ? t({
          en: `←→ page · ${paging.page.page + 1} / ${paging.page.pageCount}`,
          zh: `←→ 翻页 · ${paging.page.page + 1} / ${paging.page.pageCount}`,
        })
      : '';
    elements.options.forEach(({ pointer, label }, index) => {
      showChoice(pointer, label, index === this.selectedIndex);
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

function enlargeNotice(): Box {
  const line = multiLine(t(ENLARGE_NOTICE));
  line.append(inlineHint(t(ENLARGE_KEY)));
  return lineWithHints(line, { paddingLeft: 1 });
}
