import { codePointBoundaryStart } from '@moonshot-ai/core/utils/code-points';

import { ThrottledUpdates } from './throttled-updates';

export const LIVE_OUTPUT_MAX_CHARS = 50_000;
export const LIVE_OUTPUT_INTERVAL_MS = 250;
const TRUNCATED_MARKER = '[…truncated]\n';

interface CallOutput {
  text: string;
  truncated: boolean;
  nextOffset: number;
}

export class LiveToolOutput {
  private readonly calls = new Map<string, CallOutput>();
  private readonly updates = new ThrottledUpdates(LIVE_OUTPUT_INTERVAL_MS);

  constructor(private readonly show: (toolCallId: string, text: string) => void) {}

  append(toolCallId: string, offset: number, text: string): void {
    const call = this.calls.get(toolCallId) ?? { text: '', truncated: false, nextOffset: 0 };
    if (offset !== call.nextOffset || text.length === 0) return;
    this.calls.set(toolCallId, call);
    call.nextOffset += Buffer.byteLength(text);
    const combined = call.text + text;
    const cut = Math.max(0, combined.length - LIVE_OUTPUT_MAX_CHARS);
    call.truncated ||= cut > 0;
    call.text = combined.slice(codePointBoundaryStart(combined, cut));
    this.updates.show(toolCallId, () => {
      this.show(toolCallId, call.truncated ? `${TRUNCATED_MARKER}${call.text}` : call.text);
    });
  }

  end(toolCallId: string): void {
    this.updates.drop(toolCallId);
    this.calls.delete(toolCallId);
  }

  dispose(): void {
    this.updates.dispose();
    this.calls.clear();
  }
}
