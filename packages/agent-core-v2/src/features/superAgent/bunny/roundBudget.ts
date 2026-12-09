export const COORDINATOR_ROUND_REMIND_AT = 3;
export const COORDINATOR_ROUND_BLOCK_AT = 6;

const FREE_COORDINATION_TOOLS: ReadonlySet<string> = new Set([
  'SuperAgentDispatch',
  'SuperAgentAccept',
  'SuperAgentAnswer',
  'SuperAgentStopTicket',
  'SuperAgentRemember',
  'SuperAgentModeExit',
  'SuperAgentRoute',
  'SuperAgentStop',
  'AskUserQuestion',
  'NotifyUser',
]);

const COUNTED_SPACE_ACTIONS: ReadonlySet<string> = new Set(['list', 'get', 'context']);

export interface CoordinatorRoundBudgetOptions {
  readonly remindAtRound?: number;
  readonly blockAtRound?: number;
  readonly blockEnabled?: boolean;
}

export interface CoordinatorRoundCallInput {
  readonly turnId: number;
  readonly step?: number;
  readonly toolName: string;
  readonly args?: unknown;
}

export interface CoordinatorRoundCallDecision {
  readonly decision: 'allow' | 'block';
  readonly counted: boolean;
  readonly round: number;
  readonly reminder?: string;
  readonly blockReason?: string;
}

interface TurnRoundState {
  rounds: number;
  lastCountedStep?: number;
  reminded: boolean;
  firstDispatchRound: number | null;
  blockedCalls: number;
}

function readSpaceAction(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;
  const raw = (args as Record<string, unknown>)['action'];
  return typeof raw === 'string' ? raw : undefined;
}

export function isCoordinatorRoundCountedCall(toolName: string, args?: unknown): boolean {
  if (FREE_COORDINATION_TOOLS.has(toolName)) return false;
  if (toolName === 'SuperAgentSpace') {
    const action = readSpaceAction(args);
    return action === undefined || COUNTED_SPACE_ACTIONS.has(action);
  }
  return true;
}

export class CoordinatorRoundBudget {
  private readonly remindAt: number;
  private readonly blockAt: number;
  private readonly blockEnabled: boolean;
  private readonly turns = new Map<number, TurnRoundState>();

  constructor(options: CoordinatorRoundBudgetOptions = {}) {
    this.remindAt = options.remindAtRound ?? COORDINATOR_ROUND_REMIND_AT;
    this.blockAt = options.blockAtRound ?? COORDINATOR_ROUND_BLOCK_AT;
    this.blockEnabled = options.blockEnabled ?? true;
  }

  beforeCall(input: CoordinatorRoundCallInput): CoordinatorRoundCallDecision {
    const state = this.stateFor(input.turnId);
    if (input.toolName === 'SuperAgentDispatch' && state.firstDispatchRound === null) {
      state.firstDispatchRound = state.rounds;
    }
    const counted = isCoordinatorRoundCountedCall(input.toolName, input.args);
    if (!counted) {
      return { decision: 'allow', counted: false, round: state.rounds };
    }
    const step = input.step ?? state.rounds + 1;
    const isNewRound = state.lastCountedStep !== step;
    const nextRound = isNewRound ? state.rounds + 1 : state.rounds;

    if (this.blockEnabled && isNewRound && nextRound > this.blockAt) {
      state.blockedCalls += 1;
      return {
        decision: 'block',
        counted: false,
        round: state.rounds,
        blockReason:
          `Coordinator read/poll budget (${String(this.blockAt)} rounds) exceeded in this turn. ` +
          'Stop polling and dispatch work, ask or answer the person, or deliver your response now.',
      };
    }

    if (isNewRound) {
      state.rounds = nextRound;
      state.lastCountedStep = step;
    }

    let reminder: string | undefined;
    if (!state.reminded && state.rounds >= this.remindAt) {
      state.reminded = true;
      reminder =
        `Coordination round ${String(state.rounds)}/${String(this.blockAt)}: ` +
        'prefer delegating open work with SuperAgentDispatch or responding to the person instead of further polling.';
    }

    return {
      decision: 'allow',
      counted: true,
      round: state.rounds,
      ...(reminder === undefined ? {} : { reminder }),
    };
  }

  snapshot(turnId: number): {
    readonly rounds: number;
    readonly firstDispatchRound: number | null;
    readonly blockedCalls: number;
  } {
    const state = this.turns.get(turnId);
    return state === undefined
      ? { rounds: 0, firstDispatchRound: null, blockedCalls: 0 }
      : {
          rounds: state.rounds,
          firstDispatchRound: state.firstDispatchRound,
          blockedCalls: state.blockedCalls,
        };
  }

  resetTurn(turnId: number): void {
    this.turns.delete(turnId);
  }

  reset(): void {
    this.turns.clear();
  }

  private stateFor(turnId: number): TurnRoundState {
    let state = this.turns.get(turnId);
    if (state === undefined) {
      state = {
        rounds: 0,
        reminded: false,
        firstDispatchRound: null,
        blockedCalls: 0,
      };
      this.turns.set(turnId, state);
    }
    return state;
  }
}
