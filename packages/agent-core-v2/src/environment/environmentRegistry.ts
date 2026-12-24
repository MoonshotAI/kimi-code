import type { IDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import type { ProcessTree } from '#/os/interface/processTree';

import type { Environment, EnvironmentBinding, EnvironmentCapability, EnvironmentLease, TrackOptions } from './environment';

export type EnvironmentErrorCode = 'environment.not_found' | 'environment.unavailable' | 'environment.capability_unavailable' | 'environment.conflict' | 'environment.invalid_cwd';

export class EnvironmentError extends Error {
  constructor(readonly code: EnvironmentErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = 'EnvironmentError';
  }
}

export interface EnvironmentResource {
  readonly processTree?: ProcessTree;
  dispose(): void | Promise<void>;
  forceKillSync?(): void;
  wait?(): Promise<unknown>;
  signalLeftovers?(signal: NodeJS.Signals | 0): boolean;
}

interface Leftovers {
  readonly tree: ProcessTree | undefined;
  readonly sessionId: string | undefined;
  readonly signal: NonNullable<EnvironmentResource['signalLeftovers']>;
}

interface KillableProcess {
  readonly kill: () => void;
  readonly tree: ProcessTree | undefined;
  readonly keepOnExit?: () => boolean;
  readonly keepChanges?: IDisposable;
}

interface TrackedResource {
  readonly sessionId: string | undefined;
  readonly dispose: () => void | Promise<void>;
}

interface Entry {
  environment: Environment;
  readonly resources: Set<TrackedResource>;
  readonly statusSubscription: { dispose(): void };
  activeLeases: number;
  readonly drainResolvers: Set<() => void>;
  closed: boolean;
}

const ENVIRONMENT_DRAIN_TIMEOUT_MS = 5000;
const LEFTOVER_WATCH_INTERVAL_MS = 1000;
const LEFTOVER_GRACE_MS = 5000;
const LEFTOVER_POLL_MS = 50;

export interface EnvironmentRegistryChange {
  readonly environmentId: string;
  readonly current?: Environment;
  readonly status?: Environment['status'];
}

export interface EnvironmentGenerationSnapshot {
  readonly environmentId: string;
  readonly generation: string;
  readonly status: Environment['status'];
  readonly capabilities: readonly EnvironmentCapability[];
  readonly connectError?: string;
}

export interface EnvironmentRegistrySnapshot {
  readonly environments: readonly EnvironmentGenerationSnapshot[];
}

export interface EnvironmentRegistrationHandle {
  readonly environmentId: string;
  remove(): Promise<void>;
}

export class EnvironmentRegistry {
  private readonly entries = new Map<string, Entry>();
  private readonly killable = new Map<TrackedResource | Leftovers, KillableProcess>();
  private readonly leftovers = new Set<Leftovers>();
  private leftoverWatch: NodeJS.Timeout | undefined;
  private readonly killOnExit = (): void => {
    this.killTrackedProcessesSync();
  };
  private readonly changeEmitter = new Emitter<EnvironmentRegistryChange>();
  readonly onDidChange: Event<EnvironmentRegistryChange> = this.changeEmitter.event;
  private readonly trackedProcessesEmitter = new Emitter<void>();
  readonly onDidChangeTrackedProcesses: Event<void> = this.trackedProcessesEmitter.event;
  private disposing = false;

  private list(): readonly Environment[] {
    return [...this.entries.values()].map((entry) => entry.environment);
  }

  snapshot(): EnvironmentRegistrySnapshot {
    return {
      environments: this.list().map((environment) => ({
        environmentId: environment.identity.environmentId,
        generation: environment.identity.generation,
        status: environment.status,
        capabilities: [...environment.capabilities],
        connectError: environment.connectError,
      })),
    };
  }

  current(environmentId: string): Environment | undefined {
    return this.entries.get(environmentId)?.environment;
  }

  inspect(binding: EnvironmentBinding): Environment {
    const environment = this.entries.get(binding.environmentId)?.environment;
    if (environment === undefined) {
      throw new EnvironmentError('environment.not_found', `environment ${binding.environmentId} does not exist`);
    }
    return environment;
  }

  register(environment: Environment): EnvironmentRegistrationHandle {
    if (this.disposing) throw new EnvironmentError('environment.unavailable', `environment registry is disposing`);
    this.assertReady(environment);
    const environmentId = environment.identity.environmentId;
    if (this.entries.has(environmentId)) {
      throw new EnvironmentError('environment.conflict', `environment ${environmentId} already exists`);
    }
    this.entries.set(environmentId, this.createEntry(environment));
    this.publish(environment);
    return this.createHandle(environmentId);
  }

  async remove(environmentId: string): Promise<void> {
    const previous = this.entries.get(environmentId);
    if (previous === undefined) return;
    this.entries.delete(environmentId);
    this.changeEmitter.fire({ environmentId });
    await this.retire(previous, true);
  }

  async acquireWhenReady(binding: EnvironmentBinding, required: readonly EnvironmentCapability[] = []): Promise<EnvironmentLease> {
    const entry = this.entries.get(binding.environmentId);
    if (entry !== undefined && !entry.closed && !environmentIsReady(entry.environment)) {
      if (typeof entry.environment.connect === 'function') await entry.environment.connect();
      if (entry.environment.whenReady !== undefined) await entry.environment.whenReady;
    }
    return this.acquire(binding, required);
  }

  acquire(binding: EnvironmentBinding, required: readonly EnvironmentCapability[] = []): EnvironmentLease {
    const entry = this.entries.get(binding.environmentId);
    if (entry === undefined) {
      throw new EnvironmentError('environment.not_found', `environment ${binding.environmentId} does not exist`);
    }
    if (entry.closed || !environmentIsReady(entry.environment)) {
      const reason = entry.environment.connectError?.split('\n', 1)[0];
      throw new EnvironmentError(
        'environment.unavailable',
        `environment ${binding.environmentId} is ${entry.closed ? 'unavailable' : entry.environment.status}${reason === undefined || reason.length === 0 ? '' : `: ${reason}`}`,
      );
    }
    for (const capability of required) {
      if (!entry.environment.capabilities.has(capability)) {
        throw new EnvironmentError('environment.capability_unavailable', `environment ${binding.environmentId} does not provide ${capability}`);
      }
    }
    entry.activeLeases += 1;
    let active = true;
    return {
      environment: entry.environment,
      track: <T extends EnvironmentResource>(resource: T, sessionId?: string, options?: TrackOptions): T => {
        if (!active || entry.closed) throw new EnvironmentError('environment.unavailable', `environment ${binding.environmentId} is unavailable`);
        const originalDispose = resource.dispose.bind(resource);
        const forceKillSync = resource.forceKillSync?.bind(resource);
        const tree = resource.processTree;
        const signalLeftovers = options?.endLeftovers === true ? resource.signalLeftovers?.bind(resource) : undefined;
        const exited = forceKillSync === undefined ? undefined : resource.wait?.();
        let disposed = false;
        const record: TrackedResource = {
          sessionId,
          dispose: () => {
            if (disposed) return;
            disposed = true;
            entry.resources.delete(record);
            if (exited === undefined) this.forgetKillable(record);
            return originalDispose();
          },
        };
        entry.resources.add(record);
        if (forceKillSync !== undefined) {
          this.rememberKillable(record, {
            kill: forceKillSync,
            tree,
            keepOnExit: options?.keepOnExit,
            keepChanges: tree === undefined ? undefined : options?.onDidChangeKeepOnExit?.(() => this.trackedProcessesEmitter.fire()),
          });
          const release = (): void => {
            this.forgetKillable(record);
            if (signalLeftovers !== undefined) this.adoptLeftovers({ sessionId, tree: tree === undefined ? undefined : { ...tree, leaderExited: true }, signal: signalLeftovers });
          };
          void exited?.then(release, release);
        }
        return new Proxy(resource, {
          get: (target, property) => {
            if (property === 'dispose') {
              const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
              if (descriptor === undefined || descriptor.configurable === true || descriptor.writable === true) {
                return record.dispose;
              }
            }
            return Reflect.get(target, property, target);
          },
          set: (target, property, value) => Reflect.set(target, property, value),
        });
      },
      dispose: () => {
        if (!active) return;
        active = false;
        entry.activeLeases -= 1;
        if (entry.activeLeases === 0) {
          for (const resolve of entry.drainResolvers) resolve();
          entry.drainResolvers.clear();
        }
      },
    };
  }

  killTrackedProcessesSync(): void {
    for (const { kill, keepOnExit } of this.killable.values()) {
      try {
        if (keepOnExit?.() !== true) kill();
      } catch {}
    }
  }

  trackedProcesses(): readonly ProcessTree[] {
    return [...this.killable.values()].flatMap(({ tree, keepOnExit }) => (tree === undefined || keepOnExit?.() === true ? [] : [tree]));
  }

  private rememberKillable(record: TrackedResource | Leftovers, killable: KillableProcess): void {
    if (this.killable.size === 0) process.on('exit', this.killOnExit);
    this.killable.set(record, killable);
    if (killable.tree !== undefined) this.trackedProcessesEmitter.fire();
  }

  private forgetKillable(record: TrackedResource | Leftovers): void {
    const killable = this.killable.get(record);
    if (killable === undefined) return;
    this.killable.delete(record);
    killable.keepChanges?.dispose();
    if (this.killable.size === 0) process.off('exit', this.killOnExit);
    if (killable.tree !== undefined) this.trackedProcessesEmitter.fire();
  }

  private adoptLeftovers(leftovers: Leftovers): void {
    if (!leftovers.signal(0)) return;
    this.leftovers.add(leftovers);
    this.rememberKillable(leftovers, {
      kill: () => leftovers.signal('SIGKILL'),
      tree: leftovers.tree,
    });
    // Let go of a group as soon as it empties, before the system can hand out its id again.
    this.leftoverWatch ??= setInterval(() => {
      for (const entry of this.leftovers) {
        if (!entry.signal(0)) this.forgetLeftovers(entry);
      }
    }, LEFTOVER_WATCH_INTERVAL_MS).unref();
  }

  private forgetLeftovers(leftovers: Leftovers): void {
    this.leftovers.delete(leftovers);
    this.forgetKillable(leftovers);
    if (this.leftovers.size > 0) return;
    clearInterval(this.leftoverWatch);
    this.leftoverWatch = undefined;
  }

  private async endLeftovers(leftovers: Leftovers): Promise<void> {
    leftovers.signal('SIGTERM');
    const deadline = Date.now() + LEFTOVER_GRACE_MS;
    while (leftovers.signal(0) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, LEFTOVER_POLL_MS));
    }
    leftovers.signal('SIGKILL');
    this.forgetLeftovers(leftovers);
  }

  async dispose(): Promise<void> {
    if (this.disposing) return;
    this.disposing = true;
    const entries = [...this.entries.values()];
    this.entries.clear();
    for (const entry of entries.toReversed()) await this.retire(entry);
    await Promise.all([...this.leftovers].map((leftovers) => this.endLeftovers(leftovers)));
    this.changeEmitter.dispose();
  }

  async drainSession(sessionId: string, options?: { readonly keepLeftovers?: boolean }): Promise<void> {
    const records: TrackedResource[] = [];
    for (const entry of this.entries.values()) {
      for (const record of entry.resources) {
        if (record.sessionId === sessionId) records.push(record);
      }
    }
    for (const record of records.toReversed()) {
      try {
        await record.dispose();
      } catch {}
    }
    if (options?.keepLeftovers === true) return;
    const mine = [...this.leftovers].filter((leftovers) => leftovers.sessionId === sessionId);
    await Promise.all(mine.map((leftovers) => this.endLeftovers(leftovers)));
  }

  private createHandle(environmentId: string): EnvironmentRegistrationHandle {
    return {
      environmentId,
      remove: () => this.remove(environmentId),
    };
  }

  private createEntry(environment: Environment): Entry {
    const entry: Entry = {
      environment,
      resources: new Set(),
      activeLeases: 0,
      drainResolvers: new Set(),
      closed: false,
      statusSubscription: environment.onDidChangeStatus((status) => {
        if (!entry.closed && this.entries.get(environment.identity.environmentId) === entry) {
          this.changeEmitter.fire({ environmentId: environment.identity.environmentId, current: environment, status });
        }
      }),
    };
    return entry;
  }

  private publish(environment: Environment): void {
    this.changeEmitter.fire({
      environmentId: environment.identity.environmentId,
      current: environment,
      status: environment.status,
    });
  }

  private assertReady(environment: Environment): void {
    if (environment.status === 'disposed') throw new EnvironmentError('environment.unavailable', `environment ${environment.identity.environmentId} is ${environment.status}`);
    for (const capability of environment.capabilities) {
      if (environment[capability] === undefined) throw new EnvironmentError('environment.capability_unavailable', `environment ${environment.identity.environmentId} declares ${capability} without an implementation`);
    }
  }

  private async retire(entry: Entry, drain = false): Promise<void> {
    if (entry.closed) return;
    entry.closed = true;
    entry.statusSubscription.dispose();
    if (drain) await this.waitForDrain(entry);
    const records = [...entry.resources].toReversed();
    entry.resources.clear();
    for (const record of records) {
      try {
        await record.dispose();
      } catch {}
    }
    await entry.environment.dispose();
  }

  private async waitForDrain(entry: Entry): Promise<void> {
    if (entry.activeLeases === 0) return;
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      new Promise<void>((resolve) => {
        entry.drainResolvers.add(resolve);
      }),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, ENVIRONMENT_DRAIN_TIMEOUT_MS);
      }),
    ]);
    if (timeout !== undefined) clearTimeout(timeout);
    entry.drainResolvers.clear();
  }
}

export function environmentIsReady(environment: Environment): boolean {
  return environment.status === 'ready';
}
