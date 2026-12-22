import { Box, type BoxStyle, Span, spansFromAnsi } from '@moonshot-ai/pi-tui/dom';

import { setBoxChildren } from '#/tui/utils/message-lines';

import { type InlineNode, unwrapped, withText } from './message-elements';

export interface SwarmLinePart {
  readonly text: string;
  readonly decoration?: boolean;
  readonly lead?: string;
}

export type SwarmLine = readonly SwarmLinePart[];

export interface SwarmGrid {
  readonly columns: number;
  readonly cellWidth: number;
  readonly columnGap: number;
}

export interface SwarmFrame {
  readonly header: SwarmLine;
  readonly grid: SwarmGrid;
  readonly cells: readonly SwarmLine[];
  readonly status: SwarmLine;
}

export function swarmLineText(line: SwarmLine): string {
  return line.map(({ text }) => text).join('');
}

class ShownLine {
  readonly block = unwrapped();
  private readonly spans: Span[] = [];
  private shown: SwarmLine = [];

  show(line: SwarmLine): void {
    if (line === this.shown) return;
    for (const [index, { text, decoration, lead }] of line.entries()) {
      let span = this.spans[index];
      if (span === undefined) {
        span = new Span();
        this.spans.push(span);
        this.block.append(span);
      }
      span.style.userSelect = decoration === true ? 'none' : undefined;
      if (this.shown[index]?.text !== text) {
        span.replaceChildren(...unselectableLead(spansFromAnsi(text), lead));
      }
    }
    for (const span of this.spans.splice(line.length)) span.remove();
    this.shown = line;
  }
}

export class AgentSwarmProgressView {
  readonly root = new Box();
  private readonly header = new ShownLine();
  private readonly gridBox = new Box();
  private readonly status = new ShownLine();
  private readonly cells: ShownLine[] = [];
  private grid: SwarmGrid = { columns: 0, cellWidth: 0, columnGap: 0 };

  constructor() {
    Object.assign(this.root.style, {
      gap: 1,
      paddingTop: 1,
      paddingRight: 1,
      paddingBottom: 1,
      paddingLeft: 1,
    } satisfies BoxStyle);
  }

  show({ header, grid, cells, status }: SwarmFrame): void {
    this.header.show(header);
    this.status.show(status);
    if (cells.length !== this.cells.length || !sameGrid(grid, this.grid)) this.layOut(grid, cells.length);
    for (const [index, cell] of cells.entries()) this.cells[index]!.show(cell);
    setBoxChildren(this.root, [
      this.header.block,
      ...(cells.length === 0 ? [] : [this.gridBox]),
      this.status.block,
    ]);
  }

  private layOut(grid: SwarmGrid, count: number): void {
    this.grid = grid;
    this.cells.splice(count);
    while (this.cells.length < count) this.cells.push(new ShownLine());
    const rows: Box[] = [];
    for (let start = 0; start < count; start += grid.columns) {
      const row = new Box();
      Object.assign(row.style, { flexDirection: 'row', gap: grid.columnGap });
      for (const { block } of this.cells.slice(start, start + grid.columns)) {
        Object.assign(block.style, { width: grid.cellWidth, flexShrink: 0 });
        row.append(block);
      }
      rows.push(row);
    }
    this.gridBox.replaceChildren(...rows);
  }
}

function unselectableLead(nodes: InlineNode[], lead: string | undefined): InlineNode[] {
  const [first, ...rest] = nodes;
  if (lead === undefined || first === undefined) return nodes;
  const text = typeof first === 'string' ? first : first.textContent;
  const shown = text.startsWith(lead) ? lead : lead.trimEnd();
  if (!text.startsWith(shown)) return nodes;
  const unselectable = withText(first, shown);
  unselectable.style.userSelect = 'none';
  return [unselectable, withText(first, text.slice(shown.length)), ...rest];
}

function sameGrid(left: SwarmGrid, right: SwarmGrid): boolean {
  return (
    left.columns === right.columns &&
    left.cellWidth === right.cellWidth &&
    left.columnGap === right.columnGap
  );
}
