import { Disposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { Emitter } from '#/_base/event';
import { abortError } from '#/_base/utils/abort';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IAgentLifecycleService, MAIN_AGENT_ID } from './agentLifecycle';
import { getOrRestoreAgent } from './getOrRestoreAgent';
import { ensureMainAgentHandle } from './mainAgent';

type Purpose = 'read' | 'subscribe' | 'run';

interface Occupancy {
  generation?: number;
  users: number;
  requests: number;
  cold: boolean;
}

export interface AgentLease {
  readonly handle: IAgentScopeHandle;
  readonly generation: number;
  allowReclaim(): void;
  dispose(): void;
}

const enabledHosts = new WeakSet<IBootstrapService>();
const byLifecycle = new WeakMap<IAgentLifecycleService, AgentAccess>();

export function enableAgentAccess(host: IBootstrapService): void {
  enabledHosts.add(host);
}

export function agentAccessEnabled(host: IBootstrapService): boolean {
  return enabledHosts.has(host);
}

export function agentAccessOf(lifecycle: IAgentLifecycleService): AgentAccess | undefined {
  return byLifecycle.get(lifecycle);
}

export class AgentAccess extends Disposable {
  private readonly occupants = new Map<string, Occupancy>();
  private readonly lastRelease = this._register(new Emitter<{ agentId: string; generation: number; cold: boolean }>());
  readonly onLastRelease = this.lastRelease.event;

  constructor(private readonly lifecycle: IAgentLifecycleService) {
    super();
    byLifecycle.set(lifecycle, this);
    this._register(lifecycle.onDidCreate(({ agentId, generation }) => {
      const entry = this.occupants.get(agentId);
      if (entry) entry.generation ??= generation;
    }));
    this._register(lifecycle.onWillClose(({ agentId, generation }) => {
      if (this.occupants.get(agentId)?.generation === generation) this.occupants.delete(agentId);
    }));
  }

  override dispose(): void {
    byLifecycle.delete(this.lifecycle);
    this.occupants.clear();
    super.dispose();
  }

  get retained(): boolean {
    for (const entry of this.occupants.values()) if (entry.requests > 0) return true;
    return false;
  }

  held(agentId: string): boolean {
    return this.occupants.has(agentId);
  }

  markActive(agentId: string): void {
    const entry = this.occupants.get(agentId);
    if (entry) entry.cold = false;
  }

  reserve(agentId: string, purpose: Purpose) {
    const generation = this.lifecycle.get(agentId)?.generation;
    let entry = this.occupants.get(agentId);
    if (!entry || (entry.generation !== undefined && entry.generation !== generation)) {
      entry = { generation, users: 0, requests: 0, cold: false };
      this.occupants.set(agentId, entry);
    }
    if (generation === undefined && purpose !== 'run' && agentId !== MAIN_AGENT_ID) entry.cold = true;
    entry.users++;
    entry.requests++;
    let pending = true;
    let disposed = false;
    const allowReclaim = (): void => {
      if (pending) entry.requests--;
      pending = false;
    };
    return {
      allowReclaim,
      current: () => this.occupants.get(agentId) === entry && entry.generation === this.lifecycle.get(agentId)?.generation,
      dispose: () => {
        if (disposed) return;
        disposed = true;
        allowReclaim();
        if (--entry.users || this.occupants.get(agentId) !== entry) return;
        this.occupants.delete(agentId);
        if (entry.generation !== undefined && entry.generation === this.lifecycle.get(agentId)?.generation) {
          this.lastRelease.fire({ agentId, generation: entry.generation, cold: entry.cold });
        }
      },
    };
  }
}

export async function acquireAgent(
  session: ISessionScopeHandle,
  agentId: string,
  purpose: Purpose,
  signal?: AbortSignal,
): Promise<AgentLease | undefined> {
  signal?.throwIfAborted();
  const lifecycle = session.accessor.get(IAgentLifecycleService);
  const reservation = agentAccessOf(lifecycle)?.reserve(agentId, purpose);
  const dispose = (): void => {
    signal?.removeEventListener('abort', dispose);
    reservation?.dispose();
  };
  try {
    const handle = agentId === MAIN_AGENT_ID
      ? await ensureMainAgentHandle(session)
      : await getOrRestoreAgent(session, agentId, reservation && { signal });
    signal?.throwIfAborted();
    if (!handle) {
      dispose();
      return undefined;
    }
    const context = lifecycle.get(agentId);
    if (!context || (reservation && !reservation.current())) throw abortError('Agent closed during acquisition');
    const generation = context.generation;
    signal?.addEventListener('abort', dispose, { once: true });
    return { handle, generation, allowReclaim: () => reservation?.allowReclaim(), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
