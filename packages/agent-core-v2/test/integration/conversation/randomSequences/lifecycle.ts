export type LifecycleHook = 'Stop' | 'StopFailure' | 'Interrupt';

export const LIFECYCLE_HOOKS: ReadonlySet<string> = new Set<LifecycleHook>(['Stop', 'StopFailure', 'Interrupt']);

export type TurnEndReason = 'completed' | 'cancelled' | 'failed' | 'blocked';

export type TurnContinuation = 'turn' | 'background' | 'none';

interface HookCall {
  readonly event: LifecycleHook;
  readonly turnId: number | undefined;
  readonly afterEnd: boolean;
}

interface TurnEnd {
  readonly reason: TurnEndReason;
  readonly continuation: TurnContinuation | undefined;
  readonly error: string | undefined;
  readonly background: number;
  readonly at: number;
}

interface LedgerTurn {
  readonly turnId: number;
  readonly origin: string;
  readonly startedAt: number;
  requests: number;
  cancelled: boolean;
  end?: TurnEnd;
  judged: boolean;
  hooksJudged: boolean;
}

export interface LedgerOptions {
  readonly hooks: boolean;
  readonly running: () => number;
}

export interface WireEntry {
  readonly type: string;
  readonly event: string;
  readonly args: unknown;
}

function numberField(record: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' ? value : undefined;
}

function stringField(record: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function errorText(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const code = stringField(value as Record<string, unknown>, 'code') ?? 'error';
  return `${code}: ${stringField(value as Record<string, unknown>, 'message') ?? ''}`;
}

function originKind(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null) return stringField(value as Record<string, unknown>, 'kind') ?? 'unknown';
  return 'unknown';
}

export class TurnLedger {
  private turns: LedgerTurn[] = [];
  private hookCalls: HookCall[] = [];
  private readonly actions: number[] = [];
  private sequence = 0;
  private hooksChecked = 0;
  private cursor = 0;
  private muted = false;
  private generation = 0;

  constructor(
    private readonly options: LedgerOptions,
    private entries: () => readonly WireEntry[],
  ) {}

  act(): void {
    this.sync();
    this.sequence += 1;
    this.actions.push(this.sequence);
  }

  cancel(): void {
    this.act();
    for (const turn of this.turns) if (turn.end === undefined) turn.cancelled = true;
  }

  get epoch(): number {
    return this.generation;
  }

  reopen(entries: () => readonly WireEntry[]): string[] {
    const problems = this.problems(true);
    this.generation += 1;
    this.turns = [];
    this.hookCalls = [];
    this.hooksChecked = 0;
    this.entries = entries;
    this.cursor = 0;
    this.act();
    return problems;
  }

  private sync(): void {
    const entries = this.entries();
    for (; this.cursor < entries.length; this.cursor += 1) {
      const entry = entries[this.cursor]!;
      if (entry.type === '[wire]') this.onWire(entry.event, entry.args);
    }
  }

  private onWire(type: string, args: unknown): void {
    if (typeof args !== 'object' || args === null) return;
    const record = args as Readonly<Record<string, unknown>>;
    const agent = stringField(record, 'agentId');
    if (agent !== undefined && agent !== 'main') return;
    this.sequence += 1;
    if (type === 'turn.prompt') this.start(record);
    else if (type === 'turn.ended') this.end(record);
    else if (type === 'context.append_loop_event') this.countStep(record['event']);
  }

  async whileMuted<T>(run: () => Promise<T>): Promise<T> {
    this.sync();
    this.muted = true;
    try {
      return await run();
    } finally {
      this.muted = false;
    }
  }

  onHook(epoch: number, event: LifecycleHook, input: Readonly<Record<string, unknown>>): void {
    if (this.muted || epoch !== this.generation) return;
    this.sync();
    const turnId = numberField(input, 'turnId');
    const turn = turnId === undefined ? undefined : this.turns.findLast((candidate) => candidate.turnId === turnId);
    this.hookCalls.push({ event, turnId, afterEnd: turn?.end !== undefined });
  }

  pendingStops(): number {
    if (!this.options.hooks) return 0;
    this.sync();
    return this.turns.filter((turn) => this.needsStop(turn) && !this.hookCalls.some((call) => call.event === 'Stop' && call.turnId === turn.turnId)).length;
  }

  running(): readonly number[] {
    this.sync();
    return this.turns.filter((turn) => turn.end === undefined).map((turn) => turn.turnId);
  }

  problems(idle: boolean): string[] {
    this.sync();
    const problems: string[] = [];
    if (idle) {
      for (const turnId of this.running()) problems.push(`turn ${String(turnId)} was still running on the wire after the engine went idle`);
    }
    for (const turn of this.turns) {
      if (turn.end === undefined || turn.judged) continue;
      const after = this.nextAction(turn.end.at);
      if (after === undefined && !idle) continue;
      turn.judged = true;
      problems.push(...this.endProblems(turn, turn.end, after));
    }
    if (this.options.hooks) problems.push(...this.hookProblems(idle));
    return problems;
  }

  private start(record: Readonly<Record<string, unknown>>): void {
    const turnId = numberField(record, 'turnId');
    if (turnId === undefined) return;
    this.turns.push({ turnId, origin: originKind(record['origin']), startedAt: this.sequence, requests: 0, cancelled: false, judged: false, hooksJudged: false });
  }

  private end(record: Readonly<Record<string, unknown>>): void {
    const turnId = numberField(record, 'turnId');
    const turn = this.turns.findLast((candidate) => candidate.turnId === turnId && candidate.end === undefined);
    if (turn === undefined) return;
    turn.end = {
      reason: stringField(record, 'reason') as TurnEndReason,
      continuation: stringField(record, 'continuation') as TurnContinuation | undefined,
      error: errorText(record['error']),
      background: this.options.running(),
      at: this.sequence,
    };
  }

  private countStep(event: unknown): void {
    if (typeof event !== 'object' || event === null) return;
    const loopEvent = event as Readonly<Record<string, unknown>>;
    if (loopEvent['type'] !== 'step.begin') return;
    const turnId = Number(loopEvent['turnId']);
    const turn = this.turns.findLast((candidate) => candidate.turnId === turnId && candidate.end === undefined);
    if (turn !== undefined) turn.requests += 1;
  }

  private nextAction(at: number): number | undefined {
    return this.actions.find((action) => action > at);
  }

  private endProblems(turn: LedgerTurn, end: TurnEnd, nextAction: number | undefined): string[] {
    const name = `turn ${String(turn.turnId)} (${turn.origin})`;
    const problems: string[] = [];
    if (end.reason === 'failed' || end.reason === 'blocked') problems.push(`${name} ended ${end.reason}${end.error === undefined ? '' : ` with ${end.error}`}, but no step of the sequence makes a turn fail`);
    if (end.reason === 'cancelled' && !turn.cancelled) problems.push(`${name} ended cancelled, but the sequence did not stop it`);
    if (end.reason !== 'cancelled' && turn.cancelled) problems.push(`${name} ended ${end.reason} after the sequence stopped it`);
    if (end.continuation === undefined) {
      problems.push(`${name} ended without a continuation`);
      return problems;
    }
    const followed = this.turns.some((other) => other.startedAt > end.at && (nextAction === undefined || other.startedAt < nextAction));
    if (end.continuation === 'turn' && !followed) problems.push(`${name} ended with continuation "turn", but no turn followed before the next step of the sequence`);
    if (end.continuation !== 'turn' && followed) problems.push(`${name} ended with continuation "${end.continuation}", but another turn followed before the next step of the sequence`);
    if (end.continuation === 'background' && end.background === 0) problems.push(`${name} ended with continuation "background", but no background task was running`);
    if (end.continuation === 'none' && end.background > 0) problems.push(`${name} ended with continuation "none" while ${String(end.background)} background task(s) still ran`);
    return problems;
  }

  private needsStop(turn: LedgerTurn): boolean {
    return turn.end?.reason === 'completed' && turn.end.continuation !== 'turn' && turn.requests > 0;
  }

  private hookProblems(idle: boolean): string[] {
    const problems: string[] = [];
    for (const call of this.hookCalls.slice(this.hooksChecked)) {
      const turn = call.turnId === undefined ? undefined : this.turns.findLast((candidate) => candidate.turnId === call.turnId);
      const name = `the ${call.event} hook${call.turnId === undefined ? '' : ` for turn ${String(call.turnId)}`}`;
      if (call.event === 'StopFailure') continue;
      if (turn === undefined) {
        problems.push(`${name} ran, but no such turn ran since the session was last opened (turns on the wire: ${this.turns.map((known) => `${String(known.turnId)} ${known.end?.reason ?? 'running'}`).join(', ') || 'none'})`);
        continue;
      }
      if (!call.afterEnd) problems.push(`${name} ran before the turn ended`);
      const wanted = call.event === 'Stop' ? 'completed' : 'cancelled';
      if (turn.end !== undefined && turn.end.reason !== wanted) problems.push(`${name} ran, but the turn ended ${turn.end.reason}`);
    }
    this.hooksChecked = this.hookCalls.length;
    if (!idle) return problems;
    for (const turn of this.turns) {
      if (turn.end === undefined || turn.hooksJudged) continue;
      turn.hooksJudged = true;
      const calls = this.hookCalls.filter((call) => call.turnId === turn.turnId && call.event !== 'StopFailure');
      const stops = calls.filter((call) => call.event === 'Stop').length;
      const interrupts = calls.filter((call) => call.event === 'Interrupt').length;
      const name = `turn ${String(turn.turnId)} (${turn.origin}) ended ${turn.end.reason}${turn.end.continuation === undefined ? '' : `, continuation ${turn.end.continuation}`}`;
      if (stops > 1 || interrupts > 1) problems.push(`${name}, and the hooks ran ${String(stops)} Stop and ${String(interrupts)} Interrupt`);
      if (turn.end.reason === 'cancelled' && interrupts === 0) problems.push(`${name}, but the Interrupt hook did not run`);
      if (this.needsStop(turn) && stops === 0) problems.push(`${name} after ${String(turn.requests)} model step(s), but the Stop hook did not run`);
    }
    return problems;
  }
}
