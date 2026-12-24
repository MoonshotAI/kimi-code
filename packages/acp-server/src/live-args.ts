export const LIVE_ARGS_UNTHROTTLED_CHARS = 512;
export const LIVE_ARGS_INTERVAL_MS = 250;

interface CallArgs {
  unsent?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class LiveToolArgs {
  private readonly calls = new Map<string, CallArgs>();

  show(toolCallId: string, length: number, send: () => void): void {
    const call = this.calls.get(toolCallId) ?? {};
    this.calls.set(toolCallId, call);
    if (call.timer !== undefined) {
      call.unsent = send;
      return;
    }
    send();
    if (length > LIVE_ARGS_UNTHROTTLED_CHARS) this.pause(call);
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

  private pause(call: CallArgs): void {
    call.timer = setTimeout(() => {
      call.timer = undefined;
      const { unsent } = call;
      call.unsent = undefined;
      if (unsent === undefined) return;
      unsent();
      this.pause(call);
    }, LIVE_ARGS_INTERVAL_MS);
    call.timer.unref?.();
  }
}
