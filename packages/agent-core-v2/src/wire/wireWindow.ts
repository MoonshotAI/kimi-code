import type { IFileSystemStorageService } from '#/persistence/interface/storage';
import { AGENT_WIRE_RECORD_KEY, isWireRecord } from './record';
import type { WireLine } from './tree';
import { BLOCK_LINES, type WireSpans } from './wireSpans';

export class WireWindow {
  private readonly readers = new Set<{ first: number }>();
  private retired = 0;

  get through(): number { return this.retired; }

  pin(): () => void {
    const reader = { first: this.retired + 1 };
    this.readers.add(reader);
    return () => { this.readers.delete(reader); };
  }

  retire(durable: number, projected: number, ready: number): number {
    let cut = Math.min(durable, projected, ready);
    for (const reader of this.readers) cut = Math.min(cut, reader.first - 1);
    if (Number.isSafeInteger(cut) && cut > this.retired) this.retired = Math.floor(cut / BLOCK_LINES) * BLOCK_LINES;
    return this.retired;
  }

  async *blocks(storage: IFileSystemStorageService, scope: string, spans: WireSpans, signal?: AbortSignal, include?: (line: number) => boolean) {
    let first = 1;
    while (first <= this.retired) {
      signal?.throwIfAborted();
      const head = spans.at(first);
      if (!head || (include && !include(first))) { first++; continue; }
      let end = head.end;
      let last = first;
      while (last < this.retired && (!include || include(last + 1))) {
        const span = spans.at(last + 1);
        if (span && span.end - head.start > 2 * 1024 ** 2) break;
        if (span) end = span.end;
        last++;
      }
      yield await this.readBlock(storage, scope, spans, first, last, head.start, end, signal);
      first = last + 1;
    }
  }

  private async readBlock(storage: IFileSystemStorageService, scope: string, spans: WireSpans,
    first: number, last: number, start: number, end: number, signal?: AbortSignal): Promise<WireLine[]> {
    const lines: WireLine[] = [];
    const decoder = new TextDecoder();
    let position = start;
    let line = first;
    let text = '';
    for await (const chunk of storage.readStream(scope, AGENT_WIRE_RECORD_KEY, { start, end: end - 1 })) {
      signal?.throwIfAborted();
      const limit = position + chunk.byteLength;
      while (line <= last) {
        const span = spans.at(line);
        if (!span) { line++; continue; }
        if (span.start >= limit) break;
        const part = chunk.subarray(Math.max(0, span.start - position), span.end - position);
        text += decoder.decode(part, { stream: span.end > limit });
        if (span.end > limit) break;
        const record: unknown = JSON.parse(text);
        if (!isWireRecord(record)) throw new Error('Invalid wire prefix');
        lines.push({ record, line });
        line++;
        text = '';
      }
      position = limit;
    }
    while (line <= last && !spans.at(line)) line++;
    if (position !== end || line <= last) throw new Error('Incomplete wire prefix');
    return lines;
  }
}
