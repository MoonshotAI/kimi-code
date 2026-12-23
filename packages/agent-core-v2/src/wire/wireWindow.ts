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

  async read(storage: IFileSystemStorageService, scope: string, spans: WireSpans, signal?: AbortSignal): Promise<WireLine[]> {
    const lines: WireLine[] = [];
    let last = this.retired;
    while (last > 0 && !spans.at(last)) last--;
    const end = spans.at(last)?.end;
    if (!end) throw new Error('Missing durable wire prefix');
    const decoder = new TextDecoder();
    let position = 0;
    let line = 1;
    let text = '';
    for await (const chunk of storage.readStream(scope, AGENT_WIRE_RECORD_KEY, { start: 0, end: end - 1 })) {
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
    if (position !== end || line <= last) throw new Error('Incomplete wire prefix');
    return lines;
  }
}
