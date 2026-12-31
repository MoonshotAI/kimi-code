import { homedir, release as osRelease } from 'node:os';
import { Disposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { Error2, isError2 } from '#/errors';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ManagedPolicyErrors } from '#/features/managedPolicy/errors';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  isPluginAllowedByPolicy,
} from '#/features/managedPolicy/managedPolicy';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IPluginMarketplaceService } from '#/features/plugin/app/marketplaceService';
import { normalizePluginId } from '#/features/plugin/app/types';
import { IRegionService } from '#/features/serviceRegion/serviceRegion';
import { IHostProcessService } from '#/os/interface/hostProcess';

import { ICapabilityService } from './capability';
import { CapabilityErrors } from './errors';
import { createKimiCuEntry } from './entries/kimiCu';
import { createKimiWebbridgeEntry } from './entries/kimiWebbridge';
import type {
  CapabilityEntry,
  CapabilityId,
  CapabilityDescriptor,
  CapabilityInstallChange,
  CapabilityInstallProgress,
  CapabilityInstallOptions,
  CapabilityReadiness,
  CapabilityStatus,
} from './types';

const IDLE_PROGRESS: CapabilityInstallProgress = { running: false };

export class CapabilityService extends Disposable implements ICapabilityService {
  declare readonly _serviceBrand: undefined;

  private readonly onDidChangeInstallEmitter = this._register(
    new Emitter<CapabilityInstallChange>(),
  );
  readonly onDidChangeInstall: Event<CapabilityInstallChange> =
    this.onDidChangeInstallEmitter.event;

  private readonly entries: ReadonlyMap<CapabilityId, CapabilityEntry>;
  private readonly installProgress = new Map<CapabilityId, CapabilityInstallProgress>();
  private readonly runningInstalls = new Set<CapabilityId>();
  private readonly runningPermissionRequests = new Map<CapabilityId, Promise<CapabilityStatus>>();

  private setInstallProgress(id: CapabilityId, progress: CapabilityInstallProgress): void {
    this.installProgress.set(id, progress);
    this.onDidChangeInstallEmitter.fire({ id, install: progress });
  }

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IPluginService plugins: IPluginService,
    @IPluginMarketplaceService marketplace: IPluginMarketplaceService,
    @IHostProcessService hostProcess: IHostProcessService,
    @ILogService private readonly log: ILogService,
    @IRegionService regions: IRegionService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
    entriesOverride?: readonly CapabilityEntry[],
  ) {
    super();
    if (entriesOverride !== undefined) {
      this.entries = new Map(entriesOverride.map((entry) => [entry.id, entry]));
    } else {
      const ctx = {
        platform: process.platform,
        arch: process.arch,
        osRelease: osRelease(),
        kimiHomeDir: bootstrap.homeDir,
        userHomeDir: homedir(),
        plugins,
        marketplace,
        hostProcess,
        resolveRegion: () => regions.getRegionAsync(),
      };
      this.entries = new Map<CapabilityId, CapabilityEntry>([
        ['kimi-cu', createKimiCuEntry(ctx)],
        ['kimi-webbridge', createKimiWebbridgeEntry(ctx)],
      ]);
    }
  }

  describeCapabilities(): readonly CapabilityDescriptor[] {
    return [...this.entries.values()].map((entry) => ({
      id: entry.id,
      pluginId: entry.pluginId,
      displayName: entry.displayName,
      description: entry.description,
      supported: entry.supported,
      ...(entry.supported || entry.unsupportedReason === undefined
        ? {}
        : { unsupportedReason: entry.unsupportedReason }),
    }));
  }

  listCapabilities(): Promise<readonly CapabilityStatus[]> {
    return Promise.all([...this.entries.values()].map((entry) => this.statusOfSafe(entry)));
  }

  async getCapability(id: string): Promise<CapabilityStatus> {
    return this.statusOf(this.requireEntry(id));
  }

  async installCapability(id: string, options?: CapabilityInstallOptions): Promise<CapabilityStatus> {
    const entry = this.requireEntry(id);
    if (!entry.supported) {
      throw new Error2(
        CapabilityErrors.codes.CAPABILITY_UNSUPPORTED,
        `Capability "${entry.id}" is not supported on ${process.platform}/${process.arch}`,
        { details: { id: entry.id } },
      );
    }
    if (this.runningInstalls.has(entry.id)) {
      throw new Error2(
        CapabilityErrors.codes.CAPABILITY_INSTALL_IN_PROGRESS,
        `Capability "${entry.id}" is already being installed`,
        { details: { id: entry.id } });
    }
    if (entry.pluginId !== undefined && this.managedPolicy !== undefined) {
      const pluginId = normalizePluginId(entry.pluginId);
      const isManaged = this.managedPolicy.managedPlugins.some((plugin) => plugin.id === pluginId);
      if (isManaged || !isPluginAllowedByPolicy(this.managedPolicy.policy.plugins, pluginId, false)) {
        throw new Error2(
          ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
          blockedErrorMessage(
            isManaged
              ? `plugin "${pluginId}" is managed by your organization`
              : `plugin "${pluginId}" is not allowed`,
          ),
          { details: { id: entry.id, pluginId } },
        );
      }
    }

    this.runningInstalls.add(entry.id);
    this.setInstallProgress(entry.id, { running: true });
    void (async () => {
      try {
        const note = await entry.install((step, percent) => {
          this.setInstallProgress(
            entry.id,
            percent === undefined ? { running: true, step } : { running: true, step, percent },
          );
        }, options);
        this.setInstallProgress(entry.id, { running: false, note });
      } catch (error) {
        if (isError2(error) && error.code === CapabilityErrors.codes.CAPABILITY_PROCESSES_RUNNING) {
          this.setInstallProgress(entry.id, { running: false, confirmationRequired: 'stop-processes' });
          return;
        }
        const step = this.installProgress.get(entry.id)?.step;
        this.log.warn('capability install failed', {
          capabilityId: entry.id,
          step,
          error,
        });
        this.setInstallProgress(entry.id, {
          running: false,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        this.runningInstalls.delete(entry.id);
      }
    })();

    return this.statusOf(entry);
  }

  requestCapabilityPermissions(id: string): Promise<CapabilityStatus> {
    const existing = this.runningPermissionRequests.get(id as CapabilityId);
    if (existing !== undefined) return existing;
    const task = this.runPermissionRequest(id).finally(() => {
      if (this.runningPermissionRequests.get(id as CapabilityId) === task) {
        this.runningPermissionRequests.delete(id as CapabilityId);
      }
    });
    this.runningPermissionRequests.set(id as CapabilityId, task);
    return task;
  }

  private async runPermissionRequest(id: string): Promise<CapabilityStatus> {
    const entry = this.requireEntry(id);
    if (!entry.supported || entry.requestPermissions === undefined) {
      throw new Error2(
        CapabilityErrors.codes.CAPABILITY_UNSUPPORTED,
        `Capability "${entry.id}" does not support permission requests on ${process.platform}/${process.arch}`,
        { details: { id: entry.id } },
      );
    }
    await entry.requestPermissions();
    return this.statusOf(entry);
  }

  private requireEntry(id: string): CapabilityEntry {
    const entry = this.entries.get(id as CapabilityId);
    if (entry === undefined) {
      throw new Error2(
        CapabilityErrors.codes.CAPABILITY_NOT_FOUND,
        `Capability "${id}" is not registered`,
        { details: { id } },
      );
    }
    return entry;
  }

  private unsupportedStatus(entry: CapabilityEntry): CapabilityStatus {
    return {
      id: entry.id,
      pluginId: entry.pluginId,
      displayName: entry.displayName,
      description: entry.description,
      install: this.installProgress.get(entry.id) ?? IDLE_PROGRESS,
      supported: false,
      ...(entry.unsupportedReason === undefined ? {} : { unsupportedReason: entry.unsupportedReason }),
      state: 'unsupported',
      steps: [],
    };
  }

  private async statusOf(entry: CapabilityEntry): Promise<CapabilityStatus> {
    if (!entry.supported) return this.unsupportedStatus(entry);
    const install = this.installProgress.get(entry.id) ?? IDLE_PROGRESS;
    const base = {
      id: entry.id,
      pluginId: entry.pluginId,
      displayName: entry.displayName,
      description: entry.description,
      install,
    };
    const detected = await entry.detect();
    const required = detected.steps.filter((step) => step.optional !== true);
    const requiredOk = required.length > 0 && required.every((step) => step.state === 'ok');
    const anyOk = detected.steps.some((step) => step.state === 'ok');
    const state: CapabilityReadiness = requiredOk ? 'ready' : anyOk ? 'partial' : 'not_installed';
    return {
      ...base,
      supported: true,
      state,
      steps: detected.steps,
      version: detected.version,
    };
  }

  private async statusOfSafe(entry: CapabilityEntry): Promise<CapabilityStatus> {
    try {
      return await this.statusOf(entry);
    } catch (error) {
      if (!entry.supported) return this.unsupportedStatus(entry);
      const install = this.installProgress.get(entry.id) ?? IDLE_PROGRESS;
      const detail = error instanceof Error ? error.message : String(error);
      return {
        id: entry.id,
        pluginId: entry.pluginId,
        displayName: entry.displayName,
        description: entry.description,
        install,
        supported: true,
        state: 'partial',
        steps: [{ id: 'detect', state: 'failed' as const, detail }],
      };
    }
  }
}
