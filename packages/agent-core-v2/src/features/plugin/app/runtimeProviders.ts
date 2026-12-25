import path from 'node:path';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { IEventService } from '#/app/event/event';
import { IFlagService } from '#/app/flag/flag';
import { Error2, ErrorCodes } from '#/errors';
import type {
  RuntimeProviderRegistration,
  RuntimeProviderTransportConfig,
} from '#/features/providerCatalog/catalog/provider/provider';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ModelCatalogChanged } from '#/features/providerCatalog/config/discovery';

import { UI_PLUGINS_FLAG_ID } from './flag';
import { IPluginService } from './plugin';
import { normalizePluginId } from './types';
import {
  isCredentialFreeHttpUrl,
  isPluginNetworkFetchUrlAllowed,
  type RegisterPluginProviderInput,
  RegisterPluginProviderInputSchema,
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

  registerProvider(
    pluginId: string,
    input: RegisterPluginProviderInput,
  ): Promise<RegisterPluginProviderResult>;
  unregisterProvider(pluginId: string, providerId: string): Promise<boolean>;
  unregisterPluginProviders(pluginId: string): readonly string[];
  reconcile(): Promise<void>;
}

export const IPluginRuntimeProviderService: ServiceIdentifier<IPluginRuntimeProviderService> =
  createDecorator<IPluginRuntimeProviderService>('pluginRuntimeProviderService');

export class PluginRuntimeProviderService
  extends Service
  implements IPluginRuntimeProviderService
{
  declare readonly _serviceBrand: undefined;

  private readonly onDidRemoveProvidersEmitter = this._register(
    new Emitter<PluginRuntimeProvidersRemovedEvent>(),
  );
  readonly onDidRemoveProviders: Event<PluginRuntimeProvidersRemovedEvent> =
    this.onDidRemoveProvidersEmitter.event;

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IPluginService private readonly plugins: IPluginService,
    @IPluginUiGovernanceService private readonly governance: IPluginUiGovernanceService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @IEventService private readonly events?: IEventService,
  ) {
    super();
    this._register(
      this.plugins.onDidMutate((summary) => {
        const kind = summary.mutation.kind;
        if (kind === 'disable' || kind === 'remove' || kind === 'update') {
          this.unregisterPluginProviders(summary.mutation.id);
        }
      }),
    );
    this._register(
      this.plugins.onDidReload(() => {
        void this.reconcile();
      }),
    );
    this._register(
      this.governance.onDidChange((event) => {
        if (event.kind === 'governance' || event.kind === 'remove') {
          void this.reconcile();
        }
      }),
    );
    if (typeof this.flags.onDidChangeFlags === 'function') {
      this._register(
        this.flags.onDidChangeFlags(() => {
          if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
            this.clearAllProviders();
          }
        }),
      );
    }
  }

  async registerProvider(
    rawPluginId: string,
    rawInput: RegisterPluginProviderInput,
  ): Promise<RegisterPluginProviderResult> {
    if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'UI plugins experimental flag "ui_plugins" is disabled',
      );
    }

    const pluginId = normalizePluginId(rawPluginId.trim());
    const pluginInfo = await this.plugins.getPluginInfo({ id: pluginId });
    if (!pluginInfo.enabled || pluginInfo.state !== 'ok') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" is not enabled`,
        { details: { pluginId } },
      );
    }

    const hasScope = await this.governance.hasActiveScope(
      pluginId,
      pluginInfo.manifest?.ui,
      'providers:register',
    );
    if (!hasScope) {
      const isDeclared = (pluginInfo.manifest?.ui?.permissions?.scopes ?? []).includes(
        'providers:register',
      );
      const diagKind = isDeclared ? 'permission-unapproved' : 'permission-undeclared';
      const diagMsg = isDeclared
        ? 'providers.register: Scope "providers:register" is declared in kimi.plugin.json but not yet approved by the user in plugin settings'
        : 'providers.register: Scope "providers:register" is missing from kimi.plugin.json permissions.scopes';
      await this.governance
        .appendDiagnostic(pluginId, { kind: diagKind, message: diagMsg })
        .catch(() => undefined);
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" does not have active "providers:register" permission`,
        { details: { pluginId, permission: 'providers:register' } },
      );
    }

    const parsed = RegisterPluginProviderInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const detail = issue !== undefined ? issue.message : 'Invalid provider registration input';
      await this.governance
        .appendDiagnostic(pluginId, {
          kind: 'runtime-error',
          message: `providers.register validation failed: ${detail}`,
        })
        .catch(() => undefined);
      throw new Error2(ErrorCodes.VALIDATION_FAILED, detail, {
        details: { pluginId },
      });
    }

    const input = parsed.data;
    let transport: RuntimeProviderTransportConfig;

    if (input.transport.kind === 'http') {
      if (!isCredentialFreeHttpUrl(input.transport.baseUrl)) {
        const msg = `Invalid HTTP provider baseUrl "${input.transport.baseUrl}"`;
        await this.governance
          .appendDiagnostic(pluginId, { kind: 'runtime-error', message: msg })
          .catch(() => undefined);
        throw new Error2(ErrorCodes.VALIDATION_FAILED, msg, {
          details: { pluginId, providerId: input.id },
        });
      }
      const effectivePermissions = await this.governance.getEffectivePermissions(
        pluginId,
        pluginInfo.manifest?.ui,
      );
      if (!isPluginNetworkFetchUrlAllowed(input.transport.baseUrl, effectivePermissions)) {
        const msg = `providers.register: HTTP provider baseUrl "${input.transport.baseUrl}" is not allowed by approved permissions.network`;
        await this.governance
          .appendDiagnostic(pluginId, { kind: 'network-blocked', message: msg })
          .catch(() => undefined);
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `HTTP provider baseUrl "${input.transport.baseUrl}" is not in approved permissions.network for plugin "${pluginId}"`,
          { details: { pluginId, providerId: input.id, baseUrl: input.transport.baseUrl } },
        );
      }
      transport = {
        kind: 'http',
        protocol: input.transport.protocol,
        baseUrl: input.transport.baseUrl,
        ...(input.transport.apiKey !== undefined ? { apiKey: input.transport.apiKey } : {}),
        ...(input.transport.headers !== undefined
          ? { headers: { ...input.transport.headers } }
          : {}),
      };
    } else {
      const effectiveTrust = pluginInfo.trustLevel ?? pluginInfo.manifest?.trustLevel ?? 'sandbox';
      const trusted =
        effectiveTrust === 'local-process' &&
        (await this.governance.isLocalProcessTrusted(
          pluginId,
          pluginInfo.manifest?.ui,
          'local-process',
        ));
      if (!trusted) {
        const diagKind =
          effectiveTrust === 'local-process' ? 'permission-unapproved' : 'permission-denied';
        const diagMsg =
          effectiveTrust === 'local-process'
            ? `providers.register: ACP provider "${input.id}" requires user approval for local child-process execution`
            : `providers.register: ACP provider "${input.id}" requires trustLevel "local-process" (declare "backend", stdio "mcpServers", "hooks", or top-level "trustLevel": "local-process" in kimi.plugin.json)`;
        await this.governance
          .appendDiagnostic(pluginId, { kind: diagKind, message: diagMsg })
          .catch(() => undefined);
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin "${pluginId}" is not trusted for local child-process execution required by ACP provider "${input.id}"`,
          { details: { pluginId, providerId: input.id, trustLevel: effectiveTrust } },
        );
      }
      const resolvedCwd =
        input.transport.cwd !== undefined
          ? path.isAbsolute(input.transport.cwd)
            ? path.resolve(input.transport.cwd)
            : path.resolve(pluginInfo.root, input.transport.cwd)
          : undefined;
      transport = {
        kind: 'acp',
        command: input.transport.command,
        ...(input.transport.args !== undefined ? { args: [...input.transport.args] } : {}),
        ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
        ...(input.transport.env !== undefined ? { env: { ...input.transport.env } } : {}),
        ...(input.transport.scrubEnv !== undefined
          ? { scrubEnv: [...input.transport.scrubEnv] }
          : {}),
      };
    }

    const previous = this.providerCatalog.getRuntimeProvider(input.id);
    const registration: RuntimeProviderRegistration = {
      id: input.id,
      name: input.name,
      ownerPluginId: pluginId,
      transport,
      models: input.models.map((model) => ({
        id: model.id,
        ...(model.name !== undefined ? { name: model.name } : {}),
        ...(model.wireModel !== undefined ? { wireModel: model.wireModel } : {}),
        ...(model.maxContextSize !== undefined ? { maxContextSize: model.maxContextSize } : {}),
        ...(model.capabilities !== undefined ? { capabilities: [...model.capabilities] } : {}),
        ...(model.supportEfforts !== undefined
          ? { supportEfforts: [...model.supportEfforts] }
          : {}),
        ...(model.defaultEffort !== undefined ? { defaultEffort: model.defaultEffort } : {}),
        ...(model.effortWireModels !== undefined
          ? { effortWireModels: { ...model.effortWireModels } }
          : {}),
      })),
    };

    const modelIds = this.providerCatalog.registerRuntimeProvider(registration);
    if (
      previous !== undefined &&
      previous.ownerPluginId === pluginId &&
      previous.transport.kind === 'acp'
    ) {
      this.onDidRemoveProvidersEmitter.fire({ pluginId, providerIds: [input.id] });
    }
    this.publishCatalogChanged([
      {
        provider_id: input.id,
        provider_name: input.name,
        added: modelIds.length,
        removed: previous?.models.length ?? 0,
      },
    ]);

    return {
      providerId: input.id,
      modelIds,
      disposable: toDisposable(() => {
        void this.unregisterProvider(pluginId, input.id);
      }),
    };
  }

  async unregisterProvider(rawPluginId: string, rawProviderId: string): Promise<boolean> {
    const pluginId = normalizePluginId(rawPluginId.trim());
    const providerId = rawProviderId.trim();
    if (providerId.length === 0) return false;
    const previous = this.providerCatalog.getRuntimeProvider(providerId);
    const removed = this.providerCatalog.unregisterRuntimeProvider(providerId, pluginId);
    if (removed) {
      this.onDidRemoveProvidersEmitter.fire({ pluginId, providerIds: [providerId] });
      this.publishCatalogChanged([
        {
          provider_id: providerId,
          provider_name: previous?.name ?? providerId,
          added: 0,
          removed: previous?.models.length ?? 0,
        },
      ]);
    }
    return removed;
  }

  unregisterPluginProviders(rawPluginId: string): readonly string[] {
    const pluginId = normalizePluginId(rawPluginId.trim());
    const existingMeta = new Map<string, { name: string; count: number }>();
    for (const item of this.providerCatalog.listRuntimeProviders()) {
      if (item.ownerPluginId === pluginId) {
        existingMeta.set(item.id, { name: item.name, count: item.models.length });
      }
    }
    const removedIds = this.providerCatalog.unregisterPluginRuntimeProviders(pluginId);
    if (removedIds.length > 0) {
      this.onDidRemoveProvidersEmitter.fire({ pluginId, providerIds: removedIds });
      this.publishCatalogChanged(
        removedIds.map((id) => ({
          provider_id: id,
          provider_name: existingMeta.get(id)?.name ?? id,
          added: 0,
          removed: existingMeta.get(id)?.count ?? 0,
        })),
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

    const removedChanges: Array<{
      provider_id: string;
      provider_name: string;
      added: number;
      removed: number;
    }> = [];
    const removedIds: string[] = [];

    for (const reg of current) {
      let keep = false;
      try {
        const info = await this.plugins.getPluginInfo({ id: reg.ownerPluginId });
        if (info.enabled && info.state === 'ok') {
          const hasScope = await this.governance.hasActiveScope(
            reg.ownerPluginId,
            info.manifest?.ui,
            'providers:register',
          );
          if (hasScope) {
            if (reg.transport.kind === 'http') {
              const eff = await this.governance.getEffectivePermissions(
                reg.ownerPluginId,
                info.manifest?.ui,
              );
              keep = isPluginNetworkFetchUrlAllowed(reg.transport.baseUrl, eff);
            } else {
              const effectiveTrust =
                info.trustLevel ?? info.manifest?.trustLevel ?? 'sandbox';
              keep =
                effectiveTrust === 'local-process' &&
                (await this.governance.isLocalProcessTrusted(
                  reg.ownerPluginId,
                  info.manifest?.ui,
                  'local-process',
                ));
            }
          }
        }
      } catch {
        keep = false;
      }

      if (!keep && this.providerCatalog.unregisterRuntimeProvider(reg.id)) {
        removedIds.push(reg.id);
        removedChanges.push({
          provider_id: reg.id,
          provider_name: reg.name,
          added: 0,
          removed: reg.models.length,
        });
      }
    }

    if (removedIds.length > 0) {
      this.onDidRemoveProvidersEmitter.fire({ providerIds: removedIds });
      this.publishCatalogChanged(removedChanges);
    }
  }

  private clearAllProviders(): void {
    const current = this.providerCatalog.listRuntimeProviders();
    if (current.length === 0) return;
    const removedIds: string[] = [];
    const changes: Array<{
      provider_id: string;
      provider_name: string;
      added: number;
      removed: number;
    }> = [];
    for (const reg of current) {
      if (this.providerCatalog.unregisterRuntimeProvider(reg.id)) {
        removedIds.push(reg.id);
        changes.push({
          provider_id: reg.id,
          provider_name: reg.name,
          added: 0,
          removed: reg.models.length,
        });
      }
    }
    if (removedIds.length > 0) {
      this.onDidRemoveProvidersEmitter.fire({ providerIds: removedIds });
      this.publishCatalogChanged(changes);
    }
  }

  private publishCatalogChanged(
    changed: ReadonlyArray<{
      provider_id: string;
      provider_name: string;
      added: number;
      removed: number;
    }>,
  ): void {
    if (changed.length === 0) return;
    this.events?.publish(
      new ModelCatalogChanged({
        payload: {
          changed: [...changed],
          unchanged: [],
          failed: [],
        },
      }),
    );
  }
}
