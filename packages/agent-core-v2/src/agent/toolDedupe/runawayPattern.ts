export interface AbabOscillationState {
  readonly recentBatches: readonly string[];
  readonly activeAbabKey: string | null;
  readonly ababCycleCount: number;
}

export interface AbabEvaluation {
  readonly nextState: AbabOscillationState;
  readonly ababKey: string | null;
  readonly cycleCount: number;
}

export const INITIAL_ABAB_STATE: AbabOscillationState = {
  recentBatches: [],
  activeAbabKey: null,
  ababCycleCount: 0,
};

export function stepBatchSignature(stepCalls: readonly string[]): string | undefined {
  if (stepCalls.length === 0) return undefined;
  return stepCalls.join('\u0000');
}

export function canonicalAbabKey(left: string, right: string): string {
  return left < right ? `${left}\u0001${right}` : `${right}\u0001${left}`;
}

export function evaluateAbabOscillation(
  state: AbabOscillationState,
  nextBatch: string | undefined,
): AbabEvaluation {
  if (nextBatch === undefined) {
    return {
      nextState: INITIAL_ABAB_STATE,
      ababKey: null,
      cycleCount: 0,
    };
  }
  const combined = [...state.recentBatches, nextBatch];
  const trimmed = combined.length > 4 ? combined.slice(combined.length - 4) : combined;
  if (trimmed.length < 4) {
    return {
      nextState: {
        recentBatches: trimmed,
        activeAbabKey: null,
        ababCycleCount: 0,
      },
      ababKey: null,
      cycleCount: 0,
    };
  }
  const a = trimmed[0];
  const b = trimmed[1];
  const c = trimmed[2];
  const d = trimmed[3];
  if (a === undefined || b === undefined || c === undefined || d === undefined) {
    return {
      nextState: {
        recentBatches: trimmed.slice(-3),
        activeAbabKey: null,
        ababCycleCount: 0,
      },
      ababKey: null,
      cycleCount: 0,
    };
  }
  if (a === b || a !== c || b !== d) {
    return {
      nextState: {
        recentBatches: trimmed.slice(-3),
        activeAbabKey: null,
        ababCycleCount: 0,
      },
      ababKey: null,
      cycleCount: 0,
    };
  }
  const ababKey = canonicalAbabKey(a, b);
  const cycleCount = state.activeAbabKey === ababKey ? state.ababCycleCount + 1 : 2;
  return {
    nextState: {
      recentBatches: trimmed.slice(-3),
      activeAbabKey: ababKey,
      ababCycleCount: cycleCount,
    },
    ababKey,
    cycleCount,
  };
}
