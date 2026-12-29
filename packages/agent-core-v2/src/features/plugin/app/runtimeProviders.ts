import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IEventService } from '#/app/event/event';
import { IFlagService } from '#/app/flag/flag';
import { Error2, ErrorCodes } from '#/errors';
import type { RuntimeProviderRegistration } from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ModelCatalogChanged } from '#/features/providerCatalog/config/discovery';

import { UI_PLUGINS_FLAG_ID } from './flag';
import { IPluginService } from './plugin';
import { normalizePluginId, type PluginInfo } from './types';
import {
  type RegisterPluginAgentInput,
  RegisterPluginAgentInputSchema,
} from './uiContract';
import { IPluginUiGovernanceService } from './uiGovernance';

export interface RegisterPluginProviderResult {
  readonly providerId: string;
  readonly modelIds: readonly string[];
  readonly disposable: IDisposable;
}

export interface PluginRuntimeProvidersRemovedEvent {
  readonly pluginId?: string;
  readonly providerIds: readonly string[];
}

export interface IPluginRuntimeProviderService {
  readonly _serviceBrand: undefined;
  readonly onDidRemoveProviders: Event<PluginRuntimeProvidersRemovedEvent>;
  registerProvider(pluginId: string, input: RegisterPluginAgentInput): Promise<RegisterPluginProviderResult>;
  unregisterProvider(pluginId: string, providerId: string): Promise<boolean>;
  unregisterPluginProviders(pluginId: string): readonly string[];
  reconcile(): Promise<void>;
}

export const IPluginRuntimeProviderService: ServiceIdentifier<IPluginRuntimeProviderService> =
  createDecorator<IPluginRuntimeProviderService>('pluginRuntimeProviderService');

export class PluginRuntimeProviderService extends Service implements IPluginRuntimeProviderService {
  declare readonly _serviceBrand: undefined;

  private readonly onDidRemoveProvidersEmitter = this._register(new Emitter<PluginRuntimeProvidersRemovedEvent>());
  readonly onDidRemoveProviders: Event<PluginRuntimeProvidersRemovedEvent> = this.onDidRemoveProvidersEmitter.event;

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IPluginService private readonly plugins: IPluginService,
    @IPluginUiGovernanceService private readonly governance: IPluginUiGovernanceService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @IEventService private readonly events?: IEventService,
    @IBootstrapService private readonly bootstrap?: IBootstrapService,
  ) {
    super();
    this.seedKnownDynamicProvidersFromDisk();
    this._register(
      this.plugins.onDidMutate(({ mutation }) => {
        if (mutation.kind === 'disable' || mutation.kind === 'remove' || mutation.kind === 'update') {
          this.unregisterPluginProviders(mutation.id);
        }
      }),
    );
    this._register(this.plugins.onDidReload(() => void this.reconcile()));
    this._register(
      this.governance.onDidChange((event) => {
        if (event.kind === 'governance' || event.kind === 'remove') void this.reconcile();
      }),
    );
    if (typeof this.flags.onDidChangeFlags === 'function') {
      this._register(
        this.flags.onDidChangeFlags(() => {
          if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) this.clearAllProviders();
        }),
      );
    }
  }

  private async isPluginTrustedForLocalProcess(pluginId: string, info: PluginInfo): Promise<boolean> {
    if (info.managed === true) return true;
    const effectiveTrust = info.trustLevel ?? info.manifest?.trustLevel ?? 'local-process';
    const governanceUi =
      info.manifest?.ui ??
      (info.manifest?.backend !== undefined || info.backend !== undefined
        ? { trustLevel: 'local-process' as const }
        : undefined);
    return (
      effectiveTrust === 'local-process' &&
      (await this.governance.isLocalProcessTrusted(pluginId, governanceUi, 'local-process'))
    );
  }

  private async hasProvidersRegisterScope(pluginId: string, info: PluginInfo): Promise<boolean> {
    if (info.managed === true) {
      const declared = (info.manifest?.ui?.permissions?.scopes ?? []).includes('providers:register');
      if (!declared) return false;
      const snap = await this.governance.getSnapshot(pluginId, info.manifest?.ui, info.trustLevel);
      return !snap.disabledCapabilities.includes('providers:register');
    }
    return this.governance.hasActiveScope(pluginId, info.manifest?.ui, 'providers:register');
  }

  async registerProvider(rawPluginId: string, rawInput: RegisterPluginAgentInput): Promise<RegisterPluginProviderResult> {
    if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'UI plugins experimental flag "ui_plugins" is disabled');
    }
    const pluginId = normalizePluginId(rawPluginId.trim());
    const pluginInfo = await this.plugins.getPluginInfo({ id: pluginId, refreshLocalModifications: false });
    if (!pluginInfo.enabled || pluginInfo.state !== 'ok') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Plugin "${pluginId}" is not enabled`, { details: { pluginId } });
    }

    if (pluginInfo.manifest?.backend === undefined && pluginInfo.backend === undefined) {
      const msg = `host.agents.register requires top-level "backend" declared in kimi.plugin.json`;
      await this.governance.appendDiagnostic(pluginId, { kind: 'permission-denied', message: msg }).catch(() => undefined);
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" does not declare a top-level "backend" required by host.agents.register`,
        { details: { pluginId } },
      );
    }

    if (!(await this.isPluginTrustedForLocalProcess(pluginId, pluginInfo))) {
      const msg = `host.agents.register requires user approval for local child-process execution`;
      await this.governance.appendDiagnostic(pluginId, { kind: 'permission-unapproved', message: msg }).catch(() => undefined);
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" is not trusted for local child-process execution`,
        { details: { pluginId } },
      );
    }

    if (!(await this.hasProvidersRegisterScope(pluginId, pluginInfo))) {
      const isDeclared = (pluginInfo.manifest?.ui?.permissions?.scopes ?? []).includes('providers:register');
      await this.governance
        .appendDiagnostic(pluginId, {
          kind: isDeclared ? 'permission-unapproved' : 'permission-undeclared',
          message: isDeclared
            ? 'host.agents.register: Scope "providers:register" is declared in kimi.plugin.json but not yet approved by the user in plugin settings'
            : 'host.agents.register: Scope "providers:register" is missing from kimi.plugin.json permissions.scopes',
        })
        .catch(() => undefined);
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" does not have active "providers:register" permission`,
        { details: { pluginId, permission: 'providers:register' } },
      );
    }

    const parsed = RegisterPluginAgentInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      const detail = parsed.error.issues[0]?.message ?? 'Invalid agent registration input';
      await this.governance
        .appendDiagnostic(pluginId, { kind: 'runtime-error', message: `host.agents.register validation failed: ${detail}` })
        .catch(() => undefined);
      throw new Error2(ErrorCodes.VALIDATION_FAILED, detail, { details: { pluginId } });
    }

    const input = parsed.data;
    const previous = this.providerCatalog.getRuntimeProvider(input.id);
    const registration: RuntimeProviderRegistration = {
      id: input.id,
      name: input.name,
      ownerPluginId: pluginId,
      models: input.models.map((m) => ({
        id: m.id,
        ...(m.name !== undefined ? { name: m.name } : {}),
        ...(m.wireModel !== undefined ? { wireModel: m.wireModel } : {}),
        ...(m.maxContextSize !== undefined ? { maxContextSize: m.maxContextSize } : {}),
        ...(m.capabilities !== undefined ? { capabilities: [...m.capabilities] } : {}),
        ...(m.supportEfforts !== undefined ? { supportEfforts: [...m.supportEfforts] } : {}),
        ...(m.defaultEffort !== undefined ? { defaultEffort: m.defaultEffort } : {}),
        ...(m.effortWireModels !== undefined ? { effortWireModels: { ...m.effortWireModels } } : {}),
      })),
    };

    const modelIds = this.providerCatalog.registerRuntimeProvider(registration);
    this.persistKnownDynamicProvider(input.id);
    if (previous !== undefined && previous.ownerPluginId === pluginId) {
      this.onDidRemoveProvidersEmitter.fire({ pluginId, providerIds: [input.id] });
    }
    this.publishCatalogChanged([
      { provider_id: input.id, provider_name: input.name, added: modelIds.length, removed: previous?.models.length ?? 0 },
    ]);

    return {
      providerId: input.id,
      modelIds,
      disposable: toDisposable(() => void this.unregisterProvider(pluginId, input.id)),
    };
  }

  async unregisterProvider(rawPluginId: string, rawProviderId: string): Promise<boolean> {
    const pluginId = normalizePluginId(rawPluginId.trim());
    const providerId = rawProviderId.trim();
    if (!providerId) return false;
    const previous = this.providerCatalog.getRuntimeProvider(providerId);
    const removed = this.providerCatalog.unregisterRuntimeProvider(providerId, pluginId);
    if (removed) {
      this.onDidRemoveProvidersEmitter.fire({ pluginId, providerIds: [providerId] });
      this.publishCatalogChanged([
        { provider_id: providerId, provider_name: previous?.name ?? providerId, added: 0, removed: previous?.models.length ?? 0 },
      ]);
    }
    return removed;
  }

  unregisterPluginProviders(rawPluginId: string): readonly string[] {
    const pluginId = normalizePluginId(rawPluginId.trim());
    const meta = new Map<string, { name: string; count: number }>();
    for (const item of this.providerCatalog.listRuntimeProviders()) {
      if (item.ownerPluginId === pluginId) meta.set(item.id, { name: item.name, count: item.models.length });
    }
    const removedIds = this.providerCatalog.unregisterPluginRuntimeProviders(pluginId);
    if (removedIds.length > 0) {
      this.onDidRemoveProvidersEmitter.fire({ pluginId, providerIds: removedIds });
      this.publishCatalogChanged(
        removedIds.map((id) => ({ provider_id: id, provider_name: meta.get(id)?.name ?? id, added: 0, removed: meta.get(id)?.count ?? 0 })),
      );
    }
    return removedIds;
  }

  async reconcile(): Promise<void> {
    const current = this.providerCatalog.listRuntimeProviders();
    if (current.length === 0) return;
    if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
      this.clearAllProviders();
      return;
    }

    const toDrop: RuntimeProviderRegistration[] = [];
    for (const reg of current) {
      let keep = false;
      try {
        const info = await this.plugins.getPluginInfo({ id: reg.ownerPluginId, refreshLocalModifications: false });
        if (
          info.enabled &&
          info.state === 'ok' &&
          (info.manifest?.backend !== undefined || info.backend !== undefined) &&
          (await this.hasProvidersRegisterScope(reg.ownerPluginId, info)) &&
          (await this.isPluginTrustedForLocalProcess(reg.ownerPluginId, info))
        ) {
          keep = true;
        }
      } catch {
        keep = false;
      }
      if (!keep) toDrop.push(reg);
    }
    this.removeRegistrations(toDrop);
  }

  private clearAllProviders(): void {
    this.removeRegistrations(this.providerCatalog.listRuntimeProviders());
  }

  private removeRegistrations(targets: readonly RuntimeProviderRegistration[]): void {
    if (targets.length === 0) return;
    const removedIds: string[] = [];
    const changes: Array<{ provider_id: string; provider_name: string; added: number; removed: number }> = [];
    for (const reg of targets) {
      if (this.providerCatalog.unregisterRuntimeProvider(reg.id)) {
        removedIds.push(reg.id);
        changes.push({ provider_id: reg.id, provider_name: reg.name, added: 0, removed: reg.models.length });
      }
    }
    if (removedIds.length > 0) {
      this.onDidRemoveProvidersEmitter.fire({ providerIds: removedIds });
      this.publishCatalogChanged(changes);
    }
  }

  private publishCatalogChanged(changed: ReadonlyArray<{ provider_id: string; provider_name: string; added: number; removed: number }>): void {
    if (changed.length === 0) return;
    this.events?.publish(new ModelCatalogChanged({ payload: { changed: [...changed], unchanged: [], failed: [] } }));
  }

  private knownProvidersFilePath(): string | undefined {
    const home = this.bootstrap?.homeDir;
    return home ? path.join(home, 'plugin-data', '_runtime', 'known-providers.json') : undefined;
  }

  private seedKnownDynamicProvidersFromDisk(): void {
    const filePath = this.knownProvidersFilePath();
    if (!filePath || !existsSync(filePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) this.providerCatalog.recordKnownDynamicProvider?.(item.trim());
        }
      }
    } catch {}
  }

  private persistKnownDynamicProvider(providerId: string): void {
    this.providerCatalog.recordKnownDynamicProvider?.(providerId);
    const filePath = this.knownProvidersFilePath();
    if (!filePath) return;
    try {
      let existing: string[] = [];
      if (existsSync(filePath)) {
        const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
        if (Array.isArray(parsed)) existing = parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      }
      if (existing.includes(providerId)) return;
      existing.push(providerId);
      mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      writeFileSync(filePath, JSON.stringify(existing.slice(-256)), { encoding: 'utf8', mode: 0o600 });
    } catch {}
  }
}
