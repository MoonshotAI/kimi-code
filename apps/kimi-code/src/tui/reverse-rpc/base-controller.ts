export interface ReverseRpcUIHooks<TPayload> {
  showPanel(payload: TPayload): void;
  hidePanel(): void;
  dismissPanel?(): void;
}

interface Pending<TPayload, TResponse> {
  readonly payload: TPayload;
  readonly resolve: (data: TResponse) => void;
}

export abstract class ReverseRpcController<TPayload, TResponse> {
  private uiHooks: ReverseRpcUIHooks<TPayload> | null = null;
  private current: Pending<TPayload, TResponse> | null = null;
  private queue: Array<Pending<TPayload, TResponse>> = [];

  setUIHooks(hooks: ReverseRpcUIHooks<TPayload>): void {
    this.uiHooks = hooks;
  }

  show(payload: TPayload, signal?: AbortSignal): Promise<TResponse> {
    if (signal?.aborted) return Promise.resolve(signal.reason as TResponse);
    return new Promise<TResponse>((resolve) => {
      const entry: Pending<TPayload, TResponse> = { payload, resolve };
      signal?.addEventListener('abort', () => {
        this.withdraw(entry, signal.reason as TResponse);
      }, { once: true });
      if (this.current === null) {
        this.current = entry;
        this.uiHooks?.showPanel(payload);
      } else {
        this.queue.push(entry);
      }
    });
  }

  respond(data: TResponse): void {
    const pending = this.current;
    this.current = null;
    pending?.resolve(data);
    this.advanceOrHide();
  }

  cancelAll(reason: string, hidePanel = true): void {
    const all = [...(this.current === null ? [] : [this.current]), ...this.queue];
    this.current = null;
    this.queue = [];
    if (hidePanel) this.uiHooks?.hidePanel();
    else this.uiHooks?.dismissPanel?.();
    for (const entry of all) {
      entry.resolve(this.createCancelResponse(reason));
    }
  }

  hasPending(): boolean {
    return this.current !== null || this.queue.length > 0;
  }

  private advanceOrHide(): void {
    const next = this.queue.shift();
    if (next === undefined) {
      this.uiHooks?.hidePanel();
      return;
    }
    this.current = next;
    this.uiHooks?.showPanel(next.payload);
  }

  private withdraw(entry: Pending<TPayload, TResponse>, response: TResponse): void {
    entry.resolve(response);
    if (this.current === entry) {
      this.current = null;
      this.advanceOrHide();
      return;
    }
    this.queue = this.queue.filter((queued) => queued !== entry);
  }

  protected abstract createCancelResponse(reason: string): TResponse;
}
