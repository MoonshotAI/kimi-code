interface ThrottledCall {
  unsent?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class ThrottledUpdates {
  private readonly calls = new Map<string, ThrottledCall>();

  constructor(private readonly intervalMs: number) {}

  show(toolCallId: string, send: () => void): void {
    const paused = this.calls.get(toolCallId);
    if (paused !== undefined) {
      paused.unsent = send;
      return;
    }
    const call: ThrottledCall = {};
    this.calls.set(toolCallId, call);
    send();
    this.pause(toolCallId, call);
  }

  end(toolCallId: string): void {
    const unsent = this.calls.get(toolCallId)?.unsent;
    this.drop(toolCallId);
    unsent?.();
  }

  drop(toolCallId: string): void {
    clearTimeout(this.calls.get(toolCallId)?.timer);
    this.calls.delete(toolCallId);
  }

  dispose(): void {
    for (const call of this.calls.values()) clearTimeout(call.timer);
    this.calls.clear();
  }

  private pause(toolCallId: string, call: ThrottledCall): void {
    call.timer = setTimeout(() => {
      const { unsent } = call;
      if (unsent === undefined) {
        this.calls.delete(toolCallId);
        return;
      }
      call.unsent = undefined;
      unsent();
      this.pause(toolCallId, call);
    }, this.intervalMs);
    call.timer.unref?.();
  }
}
