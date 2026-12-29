import type { TUI } from '@moonshot-ai/pi-tui';
import { Text } from '@moonshot-ai/pi-tui';
import { Box, themeColor } from '@moonshot-ai/pi-tui/dom';

import { STATUS_BULLET } from '#/tui/constant/symbols';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import type { PointerLook } from '#/tui/theme/theme';

import { CardBranchRow, CardHeader, type CardHeaderParts, type CardText } from './card-header';
import type { ToolCallComponent, ToolCallReadSnapshot } from './tool-call';
import { ToolCallGroupComponent, type GroupedCall } from './tool-call-group';
import {
  bindPointerLook,
  POINTER_BACKGROUNDS,
  TruncatedHeaderLine,
  type HeaderContent,
} from './truncated-header-line';

const dimHeaderStyle = (text: string): string => currentTheme.dim(text);

type Read = GroupedCall<ToolCallReadSnapshot>;

interface Piece {
  readonly text: string;
  readonly tone?: ColorToken;
  readonly bold?: boolean;
  readonly dim?: boolean;
}

interface HeaderPieces {
  readonly marker: Piece;
  readonly head: readonly Piece[];
  readonly flex?: Piece;
  readonly tail?: Piece;
}

interface ReadGroupElements {
  readonly header: CardHeader;
  readonly body: Box;
  readonly rows: Map<string, CardBranchRow>;
}

export class ReadGroupComponent extends ToolCallGroupComponent<
  ToolCallReadSnapshot,
  ReadGroupElements,
  TruncatedHeaderLine
> {
  private headerLook: PointerLook | undefined;
  private expanded = false;

  constructor(ui: TUI | undefined) {
    super(ui, new TruncatedHeaderLine(''));
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.flushRender();
  }

  hasHiddenContent(): boolean {
    return this.size() > 0;
  }

  isExpanded(): boolean {
    return this.expanded;
  }

  protected snapshotOf(tc: ToolCallComponent): ToolCallReadSnapshot {
    return tc.getReadSnapshot();
  }

  protected showLines(reads: readonly Read[]): void {
    this.headerLine.setText(headerContent(headerPieces(reads)));
    this.bodyLines.clear();
    if (!this.expanded) return;
    const shown = reads.filter(hasPath);
    shown.forEach(({ snap }, index) => {
      const row = rowPieces(snap).map(ansi).join('');
      this.bodyLines.addChild(new Text(`  ${branchOf(index, shown.length)} ${row}`, 0, 0));
    });
  }

  protected buildElement(): ReadGroupElements {
    const header = new CardHeader();
    const body = new Box();
    this.append(header, body);
    bindPointerLook(header, (look) => {
      this.headerLook = look;
      this.showHeaderLook(header);
    });
    return { header, body, rows: new Map() };
  }

  protected showElement(dom: ReadGroupElements, reads: readonly Read[]): void {
    dom.header.setParts(headerParts(headerPieces(reads)));
    this.showHeaderLook(dom.header);
    dom.body.hidden = !this.expanded;
    if (!this.expanded) {
      for (const row of dom.body.children.slice()) row.remove();
      return;
    }
    const shown = reads.filter(hasPath);
    shown.forEach(({ toolCallId, snap }, index) => {
      let row = dom.rows.get(toolCallId);
      if (row === undefined) {
        row = new CardBranchRow(3);
        dom.rows.set(toolCallId, row);
      }
      row.setBranch(branchOf(index, shown.length));
      row.setContent(rowPieces(snap).map(cardText));
      const current = dom.body.children[index];
      if (current !== row) dom.body.insertBefore(row, current ?? null);
    });
    for (const gone of dom.body.children.slice(shown.length)) gone.remove();
  }

  private showHeaderLook(header: CardHeader): void {
    const look = this.hasHiddenContent() ? this.headerLook : undefined;
    header.style.backgroundColor = look === undefined ? undefined : POINTER_BACKGROUNDS[look];
  }
}

function hasPath({ snap }: Read): boolean {
  return snap.filePath !== undefined && snap.filePath.length > 0;
}

function branchOf(index: number, count: number): string {
  return index === count - 1 ? '└─' : '├─';
}

function lineCount(lines: number): string {
  return t({ en: `${String(lines)} ${lines === 1 ? 'line' : 'lines'}`, zh: `${String(lines)} 行` });
}

function headerPieces(reads: readonly Read[]): HeaderPieces {
  let pending = 0;
  let failed = 0;
  let totalLines = 0;
  for (const { snap } of reads) {
    if (snap.phase === 'pending') pending += 1;
    else if (snap.phase === 'failed') failed += 1;
    else totalLines += snap.lines;
  }
  const total = String(reads.length);
  if (pending > 0) {
    return {
      marker: { text: STATUS_BULLET, tone: 'text' },
      head: [
        {
          text: t({ en: `Reading ${total} files…`, zh: `正在读取 ${total} 个文件…` }),
          tone: 'primary',
          bold: true,
        },
        { text: '' },
      ],
    };
  }
  if (failed === reads.length) {
    return {
      marker: { text: '✗ ', tone: 'error' },
      head: [
        {
          text: t({ en: `Read ${total} files`, zh: `读取 ${total} 个文件` }),
          tone: 'error',
          bold: true,
        },
        { text: t({ en: ' · failed', zh: ' · 失败' }), tone: 'error' },
      ],
    };
  }
  return {
    marker: { text: STATUS_BULLET, tone: 'success' },
    head: [
      {
        text: t({ en: `Read ${total} files`, zh: `已读取 ${total} 个文件` }),
        tone: 'primary',
        bold: true,
      },
      { text: '' },
    ],
    flex: { text: ` · ${lineCount(totalLines)}`, dim: true },
    tail:
      failed > 0
        ? {
            text: t({ en: ` · ${String(failed)} failed`, zh: ` · ${String(failed)} 个失败` }),
            tone: 'error',
          }
        : undefined,
  };
}

function rowPieces(snap: ToolCallReadSnapshot): readonly Piece[] {
  const path: Piece = { text: snap.filePath ?? '', tone: 'text' };
  if (snap.phase === 'pending') {
    return [path, { text: t({ en: ' · reading…', zh: ' · 正在读取…' }), dim: true }];
  }
  if (snap.phase === 'failed') {
    return [path, { text: t({ en: ' · failed', zh: ' · 失败' }), tone: 'error' }];
  }
  return [path, { text: ` · ${lineCount(snap.lines)}`, dim: true }];
}

function ansi({ text, tone, bold, dim }: Piece): string {
  if (tone !== undefined) return bold === true ? currentTheme.boldFg(tone, text) : currentTheme.fg(tone, text);
  return dim === true ? currentTheme.dim(text) : text;
}

function cardText({ text, tone, bold, dim }: Piece): CardText {
  return { text, style: { color: tone === undefined ? undefined : themeColor(tone), bold, dim } };
}

function headerContent({ marker, head, flex, tail }: HeaderPieces): HeaderContent {
  return {
    marker: ansi(marker),
    head: head.map(ansi).join(''),
    flex: flex === undefined ? { text: '', keep: 'head' } : { text: flex.text, style: dimHeaderStyle, keep: 'head' },
    tail: tail === undefined ? '' : ansi(tail),
  };
}

function headerParts({ marker, head, flex, tail }: HeaderPieces): CardHeaderParts {
  return {
    marker: cardText(marker),
    title: [...head, flex ?? { text: '' }].map(cardText),
    tail: tail === undefined ? undefined : cardText(tail),
  };
}
