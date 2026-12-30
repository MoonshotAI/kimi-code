import type { BrowserControlPresentation } from '../../shared/browser-control';
import { BROWSER_MAIN_AGENT_ID, controllerKey, type BrowserSubagentRun } from '../../shared/browser-run';
import { trySendDesktopEvent } from '../diagnostics/track';

export class BrowserControlError extends Error {
  constructor(readonly code: 'BROWSER_USER_TAKEOVER' | 'BROWSER_SUBAGENT_UNAVAILABLE' | 'PAGE_NOT_READY' | 'TAB_NOT_ACTIVE', message: string) {
    super(message);
  }
}

export function browserUserTakeoverError(): BrowserControlError {
  return new BrowserControlError('BROWSER_USER_TAKEOVER', 'The user has manually taken over the browser. Stop browser actions and ask the user what they would like to do next. Do not retry or reacquire control during this turn. Browser control is available again when the user starts a new turn.');
}

interface BlockedController {
  sessionId: string;
  agentId?: string;
  run?: BrowserSubagentRun;
  userTakeover?: boolean;
}

interface BrowserHold {
  browserId: string;
  sessionId: string;
  agentId: string;
  waiters: Set<(outcome: BrowserHoldOutcome) => void>;
}

export type BrowserHoldOutcome = 'free' | 'blocked' | 'handed_back' | 'released';

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason));
}

export class BrowserControlOwnershipState {
  private pages = new Map<string, { sessionId: string; agentId?: string }>();
  private holds = new Map<string, BrowserHold>();
  private active = new Map<string, BrowserControlPresentation>();
  private blocked = new Map<string, BlockedController>();
  private revisions = new Map<string, number>();
  private takeoverRevisions = new Map<string, number>();
  private turns = new Map<string, number>();
  private clocks = new Map<string, { startedAt: number; pausedAt: number | null }>();
  private agentClosing = new Map<string, number>();

  private key(sessionId: string, run?: BrowserSubagentRun, agentId?: string): string {
    return run === undefined
      ? this.slot(sessionId, agentId)
      : `run:${sessionId}:${run.agentId}:${run.generation}:${run.turnId}`;
  }

  private slot(sessionId: string, agentId: string = BROWSER_MAIN_AGENT_ID): string {
    return controllerKey({ sessionId, agentId });
  }

  private controlKeyFor(control: BrowserControlPresentation): string {
    return this.key(control.sessionId, control.controller?.run, control.agentId);
  }

  private activeFor(browserId: string): BrowserControlPresentation | undefined {
    const page = this.pages.get(browserId);
    const control = page === undefined ? undefined : this.active.get(this.slot(page.sessionId, page.agentId));
    return control?.agentId !== undefined && control.browserId !== browserId ? undefined : control;
  }

  private endHold(key: string, outcome: BrowserHoldOutcome): boolean {
    const hold = this.holds.get(key);
    if (hold === undefined) return false;
    this.holds.delete(key);
    for (const settle of Array.from(hold.waiters)) settle(outcome);
    return true;
  }

  sync(controls: BrowserControlPresentation[], now = Date.now()): void {
    const active = new Map<string, BrowserControlPresentation>();
    for (const control of controls) {
      this.pages.set(control.browserId, { sessionId: control.sessionId, ...(control.agentId === undefined ? {} : { agentId: control.agentId }) });
      if (control.status !== 'idle' && (control.controller !== undefined || control.turnId !== null)) {
        active.set(this.slot(control.sessionId, control.agentId), control);
      }
    }
    for (const [slot, previous] of this.active) {
      const next = active.get(slot);
      const previousKey = this.controlKeyFor(previous);
      const nextKey = next === undefined ? undefined : this.controlKeyFor(next);
      if (previousKey === nextKey) continue;
      if (previous.controller !== undefined || next?.controller !== undefined) {
        this.revisions.set(previousKey, (this.revisions.get(previousKey) ?? 0) + 1);
      }
      this.clocks.delete(previousKey);
      if (nextKey !== undefined) this.clocks.delete(nextKey);
    }
    const activeKeys = new Set([...active.values()].map(control => this.controlKeyFor(control)));
    for (const key of this.clocks.keys()) if (!activeKeys.has(key)) this.clocks.delete(key);
    for (const control of active.values()) {
      const key = this.controlKeyFor(control);
      let clock = this.clocks.get(key);
      if (clock === undefined) {
        clock = { startedAt: now, pausedAt: null };
        this.clocks.set(key, clock);
      }
      if (control.status === 'running') {
        if (clock.pausedAt !== null) clock.startedAt += now - clock.pausedAt;
        clock.pausedAt = null;
      } else clock.pausedAt ??= now;
    }
    this.active = active;
    for (const [key, hold] of Array.from(this.holds)) {
      const control = active.get(this.slot(hold.sessionId, hold.agentId));
      if (control !== undefined && control.browserId === hold.browserId && this.controlKeyFor(control) === key) continue;
      this.blocked.delete(key);
      this.endHold(key, 'released');
    }
  }

  sessionFor(browserId: string): string | undefined { return this.pages.get(browserId)?.sessionId; }
  revision(sessionId: string | undefined, run?: BrowserSubagentRun, agentId?: string): number {
    return sessionId === undefined ? 0 : this.revisions.get(this.key(sessionId, run, agentId)) ?? 0;
  }
  controlKey(browserId: string): string | undefined {
    const control = this.activeFor(browserId);
    if (control === undefined || !this.clocks.has(this.controlKeyFor(control))) return undefined;
    const run = control.controller?.run;
    if (run !== undefined) return `${control.sessionId}:${run.agentId}:${run.generation}:${run.turnId}`;
    return control.agentId === undefined
      ? `${control.sessionId}:${control.turnId ?? ''}`
      : `${control.sessionId}:${control.agentId}:${control.turnId ?? ''}`;
  }
  startedAt(sessionId: string, run?: BrowserSubagentRun, agentId?: string): number {
    return this.clocks.get(this.key(sessionId, run, agentId))?.startedAt ?? Date.now();
  }
  isBlocked(sessionId: string | undefined, run?: BrowserSubagentRun, agentId?: string): boolean {
    return sessionId !== undefined && this.blocked.has(this.key(sessionId, run, agentId));
  }
  isTakenOver(sessionId: string, run?: BrowserSubagentRun, agentId?: string): boolean {
    return this.blocked.get(this.key(sessionId, run, agentId))?.userTakeover === true;
  }
  isHeld(browserId: string): boolean {
    return [...this.holds.values()].some(hold => hold.browserId === browserId);
  }

  takeOver(browserId: string, hold = true): boolean {
    const control = this.activeFor(browserId);
    if (control === undefined) return false;
    const { sessionId, agentId } = control;
    const run = control.controller?.run;
    const key = this.key(sessionId, run, agentId);
    const revoked = this.revoke(sessionId, run, agentId, hold);
    if (agentId !== undefined && !revoked) return false;
    this.blocked.set(key, { sessionId, ...(agentId === undefined ? {} : { agentId }), run, userTakeover: true });
    if (revoked) this.takeoverRevisions.set(key, this.revision(sessionId, run, agentId));
    if (hold && agentId !== undefined) this.holds.set(key, { browserId, sessionId, agentId, waiters: new Set() });
    return revoked;
  }

  handBack(browserId: string, now = Date.now()): boolean {
    for (const [key, hold] of this.holds) {
      if (hold.browserId !== browserId) continue;
      this.blocked.delete(key);
      this.clocks.set(key, { startedAt: now, pausedAt: null });
      return this.endHold(key, 'handed_back');
    }
    return false;
  }

  waitForHandBack(sessionId: string, run: BrowserSubagentRun | undefined, agentId: string, signal: AbortSignal): Promise<BrowserHoldOutcome> {
    const key = this.key(sessionId, run, agentId);
    const hold = this.holds.get(key);
    if (hold === undefined) return Promise.resolve(this.blocked.has(key) ? 'blocked' : 'free');
    if (signal.aborted) return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
      const finish = (): void => {
        hold.waiters.delete(settle);
        signal.removeEventListener('abort', onAbort);
      };
      const settle = (outcome: BrowserHoldOutcome): void => { finish(); resolve(outcome); };
      const onAbort = (): void => { finish(); reject(abortReason(signal)); };
      hold.waiters.add(settle);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  finishAgentTurn(sessionId: string, agentId: string): boolean {
    const key = this.key(sessionId, undefined, agentId);
    if (!this.holds.has(key)) return false;
    this.blocked.delete(key);
    return this.endHold(key, 'released');
  }

  restoreRevokedRuns(): boolean {
    let restored = false;
    for (const [key, item] of this.blocked) {
      if (item.run === undefined || item.userTakeover === true) continue;
      this.blocked.delete(key);
      restored = true;
    }
    return restored;
  }

  revoke(sessionId: string, run?: BrowserSubagentRun, agentId?: string, keepHold = false): boolean {
    const key = this.key(sessionId, run, agentId);
    const held = this.holds.get(key);
    if (held !== undefined && !keepHold) {
      this.blocked.set(key, { sessionId, agentId: held.agentId, run });
      return this.endHold(key, 'released');
    }
    if (this.blocked.has(key)) return false;
    this.blocked.set(key, { sessionId, ...(agentId === undefined ? {} : { agentId }), run });
    this.revisions.set(key, this.revision(sessionId, run, agentId) + 1);
    this.clocks.delete(key);
    return true;
  }

  expectAgentClose(browserId: string): () => void {
    this.agentClosing.set(browserId, (this.agentClosing.get(browserId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (this.agentClosing.get(browserId) ?? 1) - 1;
      if (remaining > 0) this.agentClosing.set(browserId, remaining);
      else this.agentClosing.delete(browserId);
    };
  }

  isAgentClosing(browserId: string): boolean { return this.agentClosing.has(browserId); }

  observeTurn(sessionId: string, turnId: number, agentId?: string): boolean {
    const key = this.key(sessionId, undefined, agentId);
    const previous = this.turns.get(key);
    this.turns.set(key, turnId);
    if (previous === undefined || previous === turnId) return false;
    const handedBack = this.blocked.delete(key);
    this.endHold(key, 'released');
    if (handedBack) trySendDesktopEvent('browser_control_changed', { action: 'handback', trigger: 'new_turn', session_id: sessionId });
    this.revisions.set(key, this.revision(sessionId, undefined, agentId) + 1);
    this.clocks.delete(key);
    return handedBack;
  }

  assertAllowed(sessionId: string | undefined, revision?: number, run?: BrowserSubagentRun, allowRelease = false, agentId?: string): void {
    const currentRevision = this.revision(sessionId, run, agentId);
    const ownRelease = allowRelease && revision !== undefined && currentRevision === revision + 1 && sessionId !== undefined && !this.active.has(this.slot(sessionId, agentId));
    const takeoverRevision = sessionId === undefined ? undefined : this.takeoverRevisions.get(this.key(sessionId, run, agentId));
    if (this.isBlocked(sessionId, run, agentId) || (revision !== undefined && takeoverRevision !== undefined && revision < takeoverRevision)) {
      throw browserUserTakeoverError();
    }
    if (revision !== undefined && revision !== currentRevision && !ownRelease) {
      throw new BrowserControlError('TAB_NOT_ACTIVE', 'Browser control changed; request a new operation under the current control.');
    }
  }

  snapshot() {
    const blocked = [...this.blocked].filter(([key]) => !this.holds.has(key)).map(([, item]) => item);
    const sessionIds = [...new Set(blocked.filter(item => item.run === undefined && item.agentId === undefined).map(item => item.sessionId))];
    const runs = blocked.flatMap(item => item.run === undefined ? [] : [{ sessionId: item.sessionId, run: item.run }]);
    const agents = blocked.flatMap(item => item.run !== undefined || item.agentId === undefined ? [] : [{ sessionId: item.sessionId, agentId: item.agentId }]);
    const held = [...this.holds.values()].map(({ browserId, sessionId, agentId }) => ({ browserId, sessionId, agentId }));
    const browserIds = [...this.pages.keys()].flatMap((browserId) => {
      const control = this.activeFor(browserId);
      if (control === undefined) return [];
      const key = this.controlKeyFor(control);
      return this.blocked.has(key) && !this.holds.has(key) ? [browserId] : [];
    });
    return { sessionIds, runs, browserIds, ...(agents.length === 0 ? {} : { agents }), ...(held.length === 0 ? {} : { held }) };
  }

  reset(): void {
    for (const key of Array.from(this.holds.keys())) this.endHold(key, 'released');
    this.pages.clear();
    this.active.clear();
    this.blocked.clear();
    this.revisions.clear();
    this.takeoverRevisions.clear();
    this.turns.clear();
    this.clocks.clear();
    this.agentClosing.clear();
  }
}

export const browserControlOwnership = new BrowserControlOwnershipState();
