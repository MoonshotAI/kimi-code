export const LIVE_OUTPUT_MAX_CHARS = 50_000;
export const LIVE_OUTPUT_INTERVAL_MS = 250;
const TRUNCATED_MARKER = '[…truncated]\n';

interface CallOutput {
  text: string;
  truncated: boolean;
  nextOffset: number;
  unsent: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export class LiveToolOutput {
  private readonly calls = new Map<string, CallOutput>();
  private paused = false;

  constructor(private readonly show: (toolCallId: string, text: string) => void) {}

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) return;
    for (const [toolCallId, call] of this.calls) {
      if (!call.unsent) continue;
      clearTimeout(call.timer);
      call.timer = undefined;
      this.send(toolCallId, call);
    }
  }

  append(toolCallId: string, offset: number, text: string, startAtOffset = false): void {
    const call = this.calls.get(toolCallId) ?? {
      text: '',
      truncated: false,
      nextOffset: startAtOffset ? offset : 0,
      unsent: false,
    };
    if (offset !== call.nextOffset || text.length === 0) return;
    this.calls.set(toolCallId, call);
    call.nextOffset += Buffer.byteLength(text);
    const combined = call.text + text;
    call.truncated ||= combined.length > LIVE_OUTPUT_MAX_CHARS;
    call.text = combined.length > LIVE_OUTPUT_MAX_CHARS ? combined.slice(-LIVE_OUTPUT_MAX_CHARS) : combined;
    call.unsent = true;
    if (call.timer === undefined && !this.paused) this.send(toolCallId, call);
  }

  transferTo(next: LiveToolOutput): void {
    for (const [toolCallId, call] of this.calls) {
      clearTimeout(call.timer);
      call.timer = undefined;
      next.calls.set(toolCallId, call);
      if (call.unsent && !next.paused) next.send(toolCallId, call);
    }
    this.calls.clear();
  }

  end(toolCallId: string): void {
    clearTimeout(this.calls.get(toolCallId)?.timer);
    this.calls.delete(toolCallId);
  }

  dispose(): void {
    for (const call of this.calls.values()) clearTimeout(call.timer);
    this.calls.clear();
  }

  private send(toolCallId: string, call: CallOutput): void {
    if (this.paused) return;
    call.unsent = false;
    this.show(toolCallId, call.truncated ? `${TRUNCATED_MARKER}${call.text}` : call.text);
    call.timer = setTimeout(() => {
      call.timer = undefined;
      if (call.unsent) this.send(toolCallId, call);
    }, LIVE_OUTPUT_INTERVAL_MS);
    call.timer.unref?.();
  }
}
