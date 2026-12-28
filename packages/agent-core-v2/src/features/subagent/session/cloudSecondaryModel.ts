import {
  isManagedKimiCodeBaseUrl,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-account';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';
import { IManagedPolicyService, modelPolicyViolation } from '#/app/managedPolicy/managedPolicy';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { DEFAULT_MODEL_SECTION } from '#/features/providerCatalog/config/configSection';
import { KIMI_CODE_PLATFORM_ID } from '#/features/providerCatalog/config/managedModels';

import {
  cloudSecondaryModelConfigSchema,
  SECONDARY_MODEL_CLIENT_CONFIG_NAME,
  type CloudSecondaryModelConfig,
} from './cloudSecondaryModelSchema';
import {
  modelSupportsPoolEntryEffort,
  SECONDARY_MODEL_SECTION,
  type SecondaryModelConfig,
} from './configSection';
import { SecondaryModelDismissals } from './secondaryModelDismissals';
import { serializeSecondaryModelEntry, type SecondaryModelEntry } from './secondaryModelSchema';

export interface ICloudSecondaryModelService {
  readonly _serviceBrand: undefined;
  readonly ready: Promise<void>;
  refreshInBackground(): void;
}

export const ICloudSecondaryModelService: ServiceIdentifier<ICloudSecondaryModelService> =
  createDecorator<ICloudSecondaryModelService>('cloudSecondaryModelService');

function hasPool(section: SecondaryModelConfig | undefined): boolean {
  return Object.keys(section?.models ?? {}).length > 0 || (section?.providers?.length ?? 0) > 0;
}

function hasLocalConfig(section: SecondaryModelConfig | undefined): boolean {
  return (
    hasPool(section) ||
    section?.followMain !== undefined ||
    (typeof section?.rule === 'string' && section.rule.trim().length > 0)
  );
}

function isManagedKimiModel(model: Model): boolean {
  return (
    model.providerName === KIMI_CODE_PROVIDER_NAME ||
    isManagedKimiCodeBaseUrl(model.endpoint.baseUrl)
  );
}

export class CloudSecondaryModelService
  extends Disposable
  implements ICloudSecondaryModelService
{
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;

  private readonly tracked: KimiCodeClientConfig<CloudSecondaryModelConfig>;
  private readonly dismissals: SecondaryModelDismissals;
  private section: SecondaryModelConfig | undefined;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IConfigService config: IConfigService,
    @IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
  ) {
    super();
    this.tracked = this._register(
      clientConfigs.track({
        name: SECONDARY_MODEL_CLIENT_CONFIG_NAME,
        schema: cloudSecondaryModelConfigSchema,
        minRefreshIntervalMs: 60_000,
      }),
    );
    this.ready = this.tracked.ready;
    this.dismissals = this._register(new SecondaryModelDismissals(bootstrap.homeDir));
    this.section = this.resolveSection();
    const fallback = this._register(
      config.registerSectionFallback<SecondaryModelConfig>(SECONDARY_MODEL_SECTION, {
        provide: (local) => hasLocalConfig(local) ? undefined : this.section,
        toUserValue: (edited) => {
          if (hasPool(edited)) return edited;
          const rule = edited.rule?.trim();
          return rule && rule !== this.section?.rule ? edited : undefined;
        },
        onDidPersist: (value) => {
          this.dismissals.record(this.tracked.peek(), value === undefined);
          this.section = this.resolveSection();
        },
      }),
    );
    const refresh = () => {
      this.section = this.resolveSection();
      fallback.refresh();
    };
    this._register(this.tracked.onDidChange(() => {
      this.dismissals.onSnapshotChanged(this.tracked.peek());
      refresh();
    }));
    this._register(this.dismissals.onDidChange(refresh));
    this._register(this.modelCatalog.onChanged(refresh));
    this._register(this.managedPolicy.onDidReload(refresh));
  }

  refreshInBackground(): void {
    this.tracked.refreshInBackground();
  }

  private resolveSection(): SecondaryModelConfig | undefined {
    const snapshot = this.tracked.peek();
    if (!snapshot || this.dismissals.isDismissed(snapshot)) return undefined;
    const { config } = snapshot;

    const resolved = new Map<string, SecondaryModelEntry>();
    for (const [name, entry] of Object.entries(config.models)) {
      const target = this.resolveManagedModel(name);
      if (target === undefined || resolved.has(target.alias)) continue;
      const safeEntry =
        typeof entry === 'object' && entry.effort && !modelSupportsPoolEntryEffort(entry.effort, target.model)
          ? entry.description ?? ''
          : entry;
      resolved.set(target.alias, serializeSecondaryModelEntry(safeEntry));
    }

    const models: Record<string, SecondaryModelEntry> = {};
    for (const alias of this.modelCatalog.aliases()) {
      const entry = resolved.get(alias);
      if (entry !== undefined) models[alias] = entry;
    }
    if (Object.keys(models).length === 0) return undefined;

    return {
      models,
      ...(config.follow_main === true ? { followMain: true } : {}),
      ...(config.rule !== undefined ? { rule: config.rule } : {}),
    };
  }

  private resolveManagedModel(
    name: string,
  ): { readonly alias: string; readonly model: Model } | undefined {
    const candidates = new Set<string>([
      ...this.modelCatalog.findByName(name),
      `${KIMI_CODE_PLATFORM_ID}/${name}`,
      name,
    ]);
    for (const alias of candidates) {
      let model: Model;
      try {
        model = this.modelCatalog.get(alias);
      } catch {
        continue;
      }
      if (!isManagedKimiModel(model) || this.managedViolation(alias, model) !== undefined) {
        continue;
      }
      return { alias, model };
    }
    return undefined;
  }

  private managedViolation(alias: string, model: Model): string | undefined {
    const pinned = this.managedPolicy.managedConfig[DEFAULT_MODEL_SECTION];
    if (typeof pinned === 'string' && pinned.length > 0 && alias !== pinned) {
      return `model is pinned to "${pinned}"`;
    }
    return modelPolicyViolation(this.managedPolicy.policy.models, {
      alias,
      id: model.id,
      providerName: model.providerName,
      providerType: model.providerType,
    });
  }
}
