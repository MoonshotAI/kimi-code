import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  isManagedKimiCodeBaseUrl,
  KIMI_CODE_PLATFORM_ID,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-account';
import { z } from 'zod';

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

import {
  cloudSecondaryModelConfigSchema,
  SECONDARY_MODEL_CLIENT_CONFIG_NAME,
  type CloudSecondaryModelConfig,
  type CloudSecondaryModelEntry,
} from './cloudSecondaryModelSchema';
import {
  modelSupportsPoolEntryEffort,
  SECONDARY_MODEL_SECTION,
  type NormalizedSubagentModelEntry,
  type SecondaryModelConfig,
  type SubagentModelPool,
} from './configSection';

export interface CloudSecondaryModelPool {
  readonly version: number;
  readonly pool: SubagentModelPool;
}

export interface ICloudSecondaryModelService {
  readonly _serviceBrand: undefined;

  /**
   * Returns the cloud-provided default pool for signed-in Kimi Code users, or `undefined` when no
   * cloud config is loaded, every entry fails to resolve or is blocked by managed policy, or the
   * user dismissed this config version by resetting `[secondary_model]`. Never throws.
   */
  resolvePool(modelCatalog: IProviderCatalogService): CloudSecondaryModelPool | undefined;
}

export const ICloudSecondaryModelService: ServiceIdentifier<ICloudSecondaryModelService> =
  createDecorator<ICloudSecondaryModelService>('cloudSecondaryModelService');

const STATE_FILE_NAME = 'secondary-model-cloud.json';

const dismissedStateSchema = z.object({
  dismissed_version: z.number().int().min(0),
});

function hasLocalPool(value: unknown): boolean {
  const section = value as SecondaryModelConfig | null | undefined;
  return (
    Object.keys(section?.models ?? {}).length > 0 || (section?.providers?.length ?? 0) > 0
  );
}

function normalizeCloudEntry(entry: CloudSecondaryModelEntry): { description: string; effort?: string } {
  if (typeof entry === 'string') return { description: entry };
  const effort = entry.effort !== undefined && entry.effort.length > 0 ? entry.effort : undefined;
  return { description: entry.description ?? '', ...(effort !== undefined ? { effort } : {}) };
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

  private readonly tracked: KimiCodeClientConfig<CloudSecondaryModelConfig>;
  private readonly stateFile: string;
  private dismissedLoaded = false;
  private dismissedVersion: number | undefined;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IConfigService config: IConfigService,
    @IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
  ) {
    super();
    this.stateFile = join(bootstrap.homeDir, STATE_FILE_NAME);
    this.tracked = this._register(
      clientConfigs.track({
        name: SECONDARY_MODEL_CLIENT_CONFIG_NAME,
        schema: cloudSecondaryModelConfigSchema,
      }),
    );
    this._register(
      config.onDidChangeConfiguration((event) => {
        if (event.domain !== SECONDARY_MODEL_SECTION || event.source !== 'set') return;
        this.writeDismissedVersion(hasLocalPool(event.value) ? undefined : this.knownVersion());
      }),
    );
  }

  resolvePool(modelCatalog: IProviderCatalogService): CloudSecondaryModelPool | undefined {
    const config = this.tracked.peek();
    if (config === undefined) return undefined;
    const dismissed = this.readDismissedVersion();
    if (dismissed !== undefined && config.version <= dismissed) return undefined;
    const resolved = new Map<string, NormalizedSubagentModelEntry>();
    for (const [name, entry] of Object.entries(config.models)) {
      const target = this.resolveManagedModel(modelCatalog, name);
      if (target === undefined || resolved.has(target.alias)) continue;
      const { description, effort } = normalizeCloudEntry(entry);
      const safeEffort =
        effort !== undefined && modelSupportsPoolEntryEffort(effort, target.model)
          ? effort
          : undefined;
      resolved.set(target.alias, {
        description,
        ...(safeEffort !== undefined ? { effort: safeEffort } : {}),
      });
    }
    if (resolved.size === 0) return undefined;
    const models: Record<string, NormalizedSubagentModelEntry> = {};
    for (const alias of modelCatalog.aliases()) {
      const entry = resolved.get(alias);
      if (entry !== undefined) models[alias] = entry;
    }
    return {
      version: config.version,
      pool: {
        models,
        ...(config.follow_main === true ? { followMain: true } : {}),
        ...(config.rule !== undefined ? { rule: config.rule } : {}),
      },
    };
  }

  private knownVersion(): number {
    return this.tracked.peek()?.version ?? 0;
  }

  private resolveManagedModel(
    modelCatalog: IProviderCatalogService,
    name: string,
  ): { readonly alias: string; readonly model: Model } | undefined {
    const candidates = new Set<string>([
      ...modelCatalog.findByName(name),
      `${KIMI_CODE_PLATFORM_ID}/${name}`,
      name,
    ]);
    for (const alias of candidates) {
      let model: Model;
      try {
        model = modelCatalog.get(alias);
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

  private readDismissedVersion(): number | undefined {
    if (this.dismissedLoaded) return this.dismissedVersion;
    this.dismissedLoaded = true;
    try {
      const parsed = dismissedStateSchema.safeParse(
        JSON.parse(readFileSync(this.stateFile, 'utf8')),
      );
      this.dismissedVersion = parsed.success ? parsed.data.dismissed_version : undefined;
    } catch {
      this.dismissedVersion = undefined;
    }
    return this.dismissedVersion;
  }

  private writeDismissedVersion(version: number | undefined): void {
    this.dismissedLoaded = true;
    this.dismissedVersion = version;
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true, mode: 0o700 });
      if (version === undefined) {
        writeFileSync(this.stateFile, '{}', { mode: 0o600 });
        return;
      }
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ dismissed_version: version }), { mode: 0o600 });
      renameSync(tmp, this.stateFile);
    } catch {
    }
  }
}
