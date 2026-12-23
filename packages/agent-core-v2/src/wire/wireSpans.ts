import type { AppendLogCommit, AppendLogSpan } from '@moonshot-ai/core/store/append-log';
import type { StorageRevision } from '@moonshot-ai/core/store/storage';

interface WireRevision {
  readonly file: string;
  readonly size: number;
  readonly generation: number;
  readonly branch: string;
}

export interface WireSpan extends AppendLogSpan {
  readonly revision: WireRevision;
}

export interface WireSpanView {
  readonly revision: WireRevision;
  get(line: number): WireSpan | undefined;
  current(): boolean;
}

export const BLOCK_LINES = 128;
const STRIDE = 3;

export class WireSpans {
  private readonly blocks: Float64Array[] = [];
  private disk: StorageRevision | undefined;
  private rawLine = 0;
  private line = 0;
  private nextOffset = 0;

  add(line: number, span: AppendLogSpan): void {
    const index = Math.floor((line - 1) / BLOCK_LINES);
    const block = this.blocks[index] ??= new Float64Array(BLOCK_LINES * STRIDE);
    const pos = ((line - 1) % BLOCK_LINES) * STRIDE;
    block[pos] = span.rawLine;
    block[pos + 1] = span.start;
    block[pos + 2] = span.end;
  }

  scanned(disk: StorageRevision, lines: number, rawLines: number, terminated: boolean): void {
    this.disk = disk;
    this.line = lines;
    this.rawLine = rawLines;
    this.nextOffset = terminated ? disk.size : -1;
  }

  readonly commit = ({ start, end, disk, base }: AppendLogCommit): void => {
    if (start === 0 && base === undefined) {
      this.blocks.length = 0;
      this.rawLine = 0;
      this.line = 0;
      this.nextOffset = 0;
      this.disk = undefined;
    }
    if (start !== this.nextOffset || base?.revision !== this.disk?.revision) {
      this.disk = undefined;
      this.nextOffset = -1;
      return;
    }
    this.nextOffset = end;
    if (end === disk.size) this.disk = disk;
    this.add(++this.line, { rawLine: ++this.rawLine, start, end });
  };

  private readonly views = new WeakSet<WireSpanView>();

  owns(view: WireSpanView): boolean {
    return this.views.has(view);
  }

  get durableThrough(): number {
    return this.disk && this.nextOffset === this.disk.size ? this.line : 0;
  }

  at(line: number): AppendLogSpan | undefined {
    if (!Number.isSafeInteger(line) || line < 1 || line > this.line) return undefined;
    const block = this.blocks[Math.floor((line - 1) / BLOCK_LINES)];
    const pos = ((line - 1) % BLOCK_LINES) * STRIDE;
    const rawLine = block?.[pos];
    if (!block || !rawLine) return undefined;
    return { rawLine, start: block[pos + 1]!, end: block[pos + 2]! };
  }

  view(generation: number, branch: string, validate: (revision: WireRevision) => boolean): WireSpanView | undefined {
    const disk = this.disk;
    if (typeof disk?.revision !== 'string') return undefined;
    const revision = { file: disk.revision, size: disk.size, generation, branch };
    const current = () => this.disk === disk && validate(revision);
    if (!current()) return undefined;
    const view: WireSpanView = {
      revision,
      current,
      get: (line) => {
        const span = this.at(line);
        return span && current() ? { revision, ...span } : undefined;
      },
    };
    this.views.add(view);
    return view;
  }
}
