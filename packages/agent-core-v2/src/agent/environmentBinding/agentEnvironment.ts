import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Emitter, type Event } from '#/_base/event';
import type { IDisposable } from '#/_base/di/lifecycle';
import { ISessionEventBus } from '#/app/event/eventBus';
import { LifecycleScope } from '#/app/scopes';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { Environment, EnvironmentBinding, EnvironmentCapability, EnvironmentLease, EnvironmentPath, EnvironmentWorkspaceRoots } from '#/environment/environment';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { environmentIsReady, type EnvironmentGenerationSnapshot, type EnvironmentRegistryChange } from '#/environment/environmentRegistry';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { resolveEffectiveWorkspaceRoots } from '#/session/workspaceContext/workspaceRoots';
import { IEnvironmentService } from '#/app/environment/environment';

import { IAgentEnvironmentBindingService } from './environmentBinding';
import { EnvironmentStatusChanged } from './environmentEvents';

export interface AgentEnvironmentBindingSnapshot {
  readonly binding: EnvironmentBinding;
  readonly available: boolean;
  readonly environment?: EnvironmentGenerationSnapshot;
}

export interface IAgentEnvironmentService {
  readonly _serviceBrand: undefined;
  readonly onDidChange: Event<void>;
  inspect(): Environment;
  isAvailable(required?: readonly EnvironmentCapability[]): boolean;
  acquire(required?: readonly EnvironmentCapability[]): EnvironmentLease;
  acquireWhenReady(required?: readonly EnvironmentCapability[]): Promise<EnvironmentLease>;
  workspaceRoots(): EnvironmentWorkspaceRoots;
}

export interface IAgentEnvironmentOverlay {
  readonly _serviceBrand: undefined;
  decorate(lease: EnvironmentLease): EnvironmentLease;
}

export const IAgentEnvironmentOverlay: ServiceIdentifier<IAgentEnvironmentOverlay> =
  createDecorator<IAgentEnvironmentOverlay>('agentEnvironmentOverlay');

export const IAgentEnvironmentService: ServiceIdentifier<IAgentEnvironmentService> =
  createDecorator<IAgentEnvironmentService>('agentEnvironmentService');

export async function acquireOrWhenReady(
  service: IAgentEnvironmentService,
  required: readonly EnvironmentCapability[] = [],
): Promise<EnvironmentLease> {
  if (service.isAvailable(required)) return service.acquire(required);
  return service.acquireWhenReady(required);
}

export function pinnedGeneration(environment: Environment): string | undefined {
  return environmentIsReady(environment) ? environment.identity.generation : undefined;
}

export async function withPinnedGenerationFs<T>(
  service: IAgentEnvironmentService,
  expectedGeneration: string | undefined,
  run: (fs: IHostFileSystem) => Promise<T>,
): Promise<T | { isError: true; output: string }> {
  const lease = await acquireOrWhenReady(service, ['fs']);
  try {
    if (expectedGeneration !== undefined && lease.environment.identity.generation !== expectedGeneration) {
      return { isError: true, output: 'Environment changed before execution. Retry the tool call.' };
    }
    return await run(lease.environment.fs!);
  } finally {
    lease.dispose();
  }
}

export interface EnvironmentTempTarget {
  readonly fs: IHostFileSystem;
  readonly path: EnvironmentPath;
  readonly dir: string;
}

export function environmentTempTarget(
  service: IAgentEnvironmentService,
  subdir: string,
  localTempDir?: string,
): EnvironmentTempTarget | undefined {
  let lease: EnvironmentLease;
  try {
    lease = service.acquire();
  } catch {
    return undefined;
  }
  try {
    const environment = lease.environment;
    const fs = environment.fs;
    const path = environment.path;
    const tempDir =
      environment.host?.tempDir ??
      (environment.identity.environmentId === LOCAL_ENVIRONMENT_ID ? localTempDir : undefined);
    if (fs === undefined || path === undefined || tempDir === undefined) return undefined;
    return { fs, path, dir: path.join(tempDir, 'kimi-code', subdir) };
  } finally {
    lease.dispose();
  }
}

export function snapshotAgentEnvironmentBinding(
  bindingService: IAgentEnvironmentBindingService,
  environmentService: IAgentEnvironmentService,
): AgentEnvironmentBindingSnapshot {
  const binding = bindingService.current;
  try {
    const environment = environmentService.inspect();
    return {
      binding,
      available: environmentService.isAvailable(),
      environment: {
        environmentId: environment.identity.environmentId,
        generation: environment.identity.generation,
        status: environment.status,
        capabilities: [...environment.capabilities],
        connectError: environment.connectError,
      },
    };
  } catch {
    return { binding, available: false };
  }
}

export class AgentEnvironmentService implements IAgentEnvironmentService {
  declare readonly _serviceBrand: undefined;
  private readonly changeEmitter = new Emitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly bindingSubscription: IDisposable;
  private readonly registrySubscription: IDisposable;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentEnvironmentBindingService private readonly binding: IAgentEnvironmentBindingService,
    @IEnvironmentService private readonly resolver: IEnvironmentService,
    @ISessionEventBus private readonly eventBus: ISessionEventBus,
    @ISessionContext private readonly session: ISessionContext,
    @ISessionProjectInfo private readonly projectInfo: ISessionProjectInfo,
    @IAgentEnvironmentOverlay private readonly overlay: IAgentEnvironmentOverlay,
  ) {
    this.bindingSubscription = this.binding.onDidChange(() => this.changeEmitter.fire());
    this.registrySubscription = this.resolver.onDidChange((change) => {
      if (change.environmentId !== this.binding.current.environmentId) return;
      if (change.current !== undefined && change.current !== this.resolver.current(change.environmentId)) return;
      this.changeEmitter.fire();
      this.publishEnvironmentStatus(change);
    });
  }

  inspect(): Environment {
    return this.resolver.inspect(this.binding.current);
  }

  workspaceRoots(): EnvironmentWorkspaceRoots {
    const binding = this.binding.current;
    let host;
    if (binding.cwd === undefined && binding.environmentId !== LOCAL_ENVIRONMENT_ID) {
      try {
        host = this.resolver.inspect(binding).host;
      } catch {
        host = undefined;
      }
    }
    return resolveEffectiveWorkspaceRoots(this.session, binding, this.projectInfo, host);
  }

  isAvailable(required: readonly EnvironmentCapability[] = []): boolean {
    try {
      const environment = this.inspect();
      return environmentIsReady(environment) && required.every((capability) => environment.capabilities.has(capability));
    } catch {
      return false;
    }
  }

  acquire(required: readonly EnvironmentCapability[] = []): EnvironmentLease {
    return this.overlay.decorate(this.resolver.acquire(this.binding.current, required));
  }

  async acquireWhenReady(required: readonly EnvironmentCapability[] = []): Promise<EnvironmentLease> {
    return this.overlay.decorate(await this.resolver.acquireWhenReady(this.binding.current, required));
  }

  dispose(): void {
    this.registrySubscription?.dispose();
    this.bindingSubscription.dispose();
    this.changeEmitter.dispose();
  }

  private publishEnvironmentStatus(change: EnvironmentRegistryChange): void {
    const agent = this.scopeContext.agentContext;
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || !this.eventBus.isAgentActive(agent)) return;
    this.eventBus.publish(
      new EnvironmentStatusChanged({ agentId: agent.agentId, environmentId: change.environmentId, status: change.status }),
      agent,
    );
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentEnvironmentService,
  AgentEnvironmentService,
  ScopeActivation.OnScopeCreated,
  'agentEnvironmentBinding',
);

class DefaultAgentEnvironmentOverlay implements IAgentEnvironmentOverlay {
  declare readonly _serviceBrand: undefined;
  decorate(lease: EnvironmentLease): EnvironmentLease {
    return lease;
  }
}

registerScopedService(
  LifecycleScope.Session,
  IAgentEnvironmentOverlay,
  DefaultAgentEnvironmentOverlay,
  ScopeActivation.OnScopeCreated,
  'agentEnvironmentBinding',
);
