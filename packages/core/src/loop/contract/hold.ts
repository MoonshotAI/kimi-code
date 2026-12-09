export type LoopHoldKind = 'quiescence' | 'history';

export interface LoopHold {
  readonly kind: LoopHoldKind;
  dispose(): void;
}

export interface LoopGate {
  dispose(): void;
}

export interface QuiesceAndCloseOptions {
  readonly reason?: unknown;
  readonly timeoutMs?: number;
}
