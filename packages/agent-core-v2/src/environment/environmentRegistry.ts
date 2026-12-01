import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { Emitter, type Event } from '#/_base/event';
import type { IHostTimerHandle, IHostTimers } from '#/os/interface/hostTimers';

import type {
  Environment,
  EnvironmentBinding,
  EnvironmentCapability,
  EnvironmentLease,
} from './environment';

export type EnvironmentErrorCode =
  | 'environment.not_found'
  | 'environment.unavailable'
  | 'environment.capability_unavailable'
  | 'environment.conflict'
  | 'environment.invalid_cwd';

export class EnvironmentError extends Error {
  constructor(
    readonly code: EnvironmentErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'EnvironmentError';
  }
}

export interface EnvironmentResource {
  dispose(): void | Promise<void>;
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

export interface EnvironmentRegistryOptions {
  readonly drainTimeoutMs?: number;
  readonly timers?: IHostTimers;
}

const DEFAULT_ENVIRONMENT_DRAIN_TIMEOUT_MS = 5000;

const SYSTEM_HOST_TIMERS: IHostTimers = {
  _serviceBrand: undefined,
  setClampedTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  setTimeout: (callback, timeoutMs) => globalThis.setTimeout(callback, timeoutMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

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
  private readonly changeEmitter = new Emitter<EnvironmentRegistryChange>();
  readonly onDidChange: Event<EnvironmentRegistryChange> = this.changeEmitter.event;
  private disposing = false;

  private readonly drainTimeoutMs: number;
  private readonly timers: IHostTimers;

  constructor(options: EnvironmentRegistryOptions = {}) {
    this.drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_ENVIRONMENT_DRAIN_TIMEOUT_MS;
    this.timers = options.timers ?? SYSTEM_HOST_TIMERS;
  }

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
      throw new EnvironmentError(
        'environment.not_found',
        `environment ${binding.environmentId} does not exist`,
      );
    }
    return environment;
  }

  register(environment: Environment): EnvironmentRegistrationHandle {
    if (this.disposing)
      throw new EnvironmentError('environment.unavailable', `environment registry is disposing`);
    this.assertReady(environment);
    const environmentId = environment.identity.environmentId;
    if (this.entries.has(environmentId)) {
      throw new EnvironmentError(
        'environment.conflict',
        `environment ${environmentId} already exists`,
      );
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

  async acquireWhenReady(
    binding: EnvironmentBinding,
    required: readonly EnvironmentCapability[] = [],
  ): Promise<EnvironmentLease> {
    const entry = this.entries.get(binding.environmentId);
    if (entry !== undefined && !entry.closed && !environmentIsReady(entry.environment)) {
      if (typeof entry.environment.connect === 'function') await entry.environment.connect();
      if (entry.environment.whenReady !== undefined) await entry.environment.whenReady;
    }
    return this.acquire(binding, required);
  }

  acquire(
    binding: EnvironmentBinding,
    required: readonly EnvironmentCapability[] = [],
  ): EnvironmentLease {
    const entry = this.entries.get(binding.environmentId);
    if (entry === undefined) {
      throw new EnvironmentError(
        'environment.not_found',
        `environment ${binding.environmentId} does not exist`,
      );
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
        throw new EnvironmentError(
          'environment.capability_unavailable',
          `environment ${binding.environmentId} does not provide ${capability}`,
        );
      }
    }
    entry.activeLeases += 1;
    let active = true;
    return {
      environment: entry.environment,
      track: <T extends EnvironmentResource>(resource: T, sessionId?: string): T => {
        if (!active || entry.closed)
          throw new EnvironmentError(
            'environment.unavailable',
            `environment ${binding.environmentId} is unavailable`,
          );
        const originalDispose = resource.dispose.bind(resource);
        let disposed = false;
        const record: TrackedResource = {
          sessionId,
          dispose: () => {
            if (disposed) return;
            disposed = true;
            entry.resources.delete(record);
            return originalDispose();
          },
        };
        entry.resources.add(record);
        return new Proxy(resource, {
          get: (target, property) => {
            if (property === 'dispose') {
              const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
              if (
                descriptor === undefined ||
                descriptor.configurable === true ||
                descriptor.writable === true
              ) {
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

  async dispose(): Promise<void> {
    if (this.disposing) return;
    this.disposing = true;
    const entries = [...this.entries.values()];
    this.entries.clear();
    for (const entry of entries.toReversed()) await this.retire(entry);
    this.changeEmitter.dispose();
  }

  async drainSession(sessionId: string): Promise<void> {
    const records: TrackedResource[] = [];
    for (const entry of this.entries.values()) {
      for (const record of entry.resources) {
        if (record.sessionId === sessionId) records.push(record);
      }
    }
    for (const record of records.toReversed()) {
      try {
        await record.dispose();
      } catch (error) {
        onUnexpectedError(error);
      }
    }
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
          this.changeEmitter.fire({
            environmentId: environment.identity.environmentId,
            current: environment,
            status,
          });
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
    if (environment.status === 'disposed')
      throw new EnvironmentError(
        'environment.unavailable',
        `environment ${environment.identity.environmentId} is ${environment.status}`,
      );
    for (const capability of environment.capabilities) {
      if (environment[capability] === undefined)
        throw new EnvironmentError(
          'environment.capability_unavailable',
          `environment ${environment.identity.environmentId} declares ${capability} without an implementation`,
        );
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
      } catch (error) {
        onUnexpectedError(error);
      }
    }
    await entry.environment.dispose();
  }

  private async waitForDrain(entry: Entry): Promise<void> {
    if (entry.activeLeases === 0) return;
    let timeout: IHostTimerHandle | undefined;
    let expired = false;
    await Promise.race([
      new Promise<void>((resolve) => {
        entry.drainResolvers.add(resolve);
      }),
      new Promise<void>((resolve) => {
        timeout = this.timers.setTimeout(() => {
          expired = true;
          resolve();
        }, this.drainTimeoutMs);
      }),
    ]);
    if (timeout !== undefined) this.timers.clearTimeout(timeout);
    entry.drainResolvers.clear();
    if (expired) {
      onUnexpectedError(
        new Error(
          `environment ${entry.environment.identity.environmentId} still had ${String(entry.activeLeases)} active lease(s) after ${String(this.drainTimeoutMs)}ms; retiring it anyway`,
        ),
      );
    }
  }
}

export function environmentIsReady(environment: Environment): boolean {
  return environment.status === 'ready';
}
