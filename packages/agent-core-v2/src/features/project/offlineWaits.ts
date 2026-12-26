export const OFFLINE_FIRST_RETRY_MS = 15_000;
export const OFFLINE_MAX_RETRY_MS = 5 * 60_000;
/** Between two agents that go on once there is a connection again. */
const RELEASE_GAP_MS = 500;

export interface OfflineAgent {
  goOn(): void;
  /** Tells when the next try is; unknown while another agent tries. */
  show(retryAt: number | undefined): void;
}

/**
 * The agents of a project chat that wait for a connection. One of them tries at a time; when it reaches a model, the
 * others follow one after the other, and when it does not, all wait longer.
 */
export class OfflineWaits {
  private readonly waiting = new Map<string, OfflineAgent>();
  private readonly trying = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timerIs: 'retry' | 'release' | undefined;
  private rounds = 0;
  private retryAt: number | undefined;

  has(agentId: string): boolean {
    return this.waiting.has(agentId);
  }

  /** `soon` is for agents that waited when the app was closed: the first of them tries at once. */
  wait(agentId: string, agent: OfflineAgent, opts?: { readonly soon: boolean }): void {
    this.waiting.set(agentId, agent);
    this.trying.delete(agentId);
    if (this.trying.size === 0 && this.timerIs !== 'retry') this.schedule(opts?.soon === true);
    else agent.show(this.retryAt);
  }

  /** For a retry by the user. False when the agent does not wait. */
  retryNow(agentId: string): boolean {
    const agent = this.waiting.get(agentId);
    if (agent === undefined) return false;
    this.rounds = 0;
    this.leave(agentId);
    this.trying.add(agentId);
    agent.goOn();
    return true;
  }

  /** A sign that the connection is back: the next agent tries now instead of at its time, if none tries already. */
  retrySoon(): void {
    if (this.waiting.size === 0 || this.trying.size > 0 || this.timerIs !== 'retry') return;
    this.schedule(true);
  }

  /** The agent waits or tries no more. */
  leave(agentId: string): void {
    this.waiting.delete(agentId);
    const tried = this.trying.delete(agentId);
    if (this.waiting.size === 0) this.stopTimer();
    else if (tried && this.trying.size === 0 && this.timer === undefined) this.schedule(false);
  }

  /**
   * A model answered this agent, be it with an error. That counts only for an agent that had waited: the model of
   * another one may run on this computer.
   */
  reached(agentId: string): void {
    if (!this.trying.has(agentId)) return;
    this.trying.clear();
    this.rounds = 0;
    if (this.timerIs !== 'release') this.releaseNext();
  }

  dispose(): void {
    this.waiting.clear();
    this.trying.clear();
    this.stopTimer();
  }

  private schedule(soon: boolean): void {
    const delay = soon ? 0 : Math.min(OFFLINE_FIRST_RETRY_MS * 2 ** this.rounds, OFFLINE_MAX_RETRY_MS);
    if (!soon) this.rounds += 1;
    this.startTimer('retry', delay, () => {
      const [first] = this.waiting;
      if (first === undefined) return;
      this.trying.add(first[0]);
      this.waiting.delete(first[0]);
      this.showAll();
      first[1].goOn();
    });
    this.retryAt = Date.now() + delay;
    this.showAll();
  }

  private releaseNext(): void {
    this.stopTimer();
    const [first] = this.waiting;
    if (first === undefined) return;
    this.waiting.delete(first[0]);
    if (this.waiting.size > 0) this.startTimer('release', RELEASE_GAP_MS, () => this.releaseNext());
    this.showAll();
    first[1].goOn();
  }

  private showAll(): void {
    for (const agent of this.waiting.values()) agent.show(this.retryAt);
  }

  private startTimer(is: 'retry' | 'release', delay: number, run: () => void): void {
    this.stopTimer();
    this.timerIs = is;
    this.timer = setTimeout(() => {
      this.stopTimer();
      run();
    }, delay);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.timerIs = undefined;
    this.retryAt = undefined;
  }
}
