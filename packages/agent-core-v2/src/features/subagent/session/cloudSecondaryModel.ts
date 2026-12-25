import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  isManagedKimiCodeBaseUrl,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-account';
import { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { isPlainObject } from '#/app/config/configPure';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';
import { IManagedPolicyService, modelPolicyViolation } from '#/app/managedPolicy/managedPolicy';
import { IOAuthService } from '#/features/auth/auth';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { DEFAULT_MODEL_SECTION } from '#/features/providerCatalog/config/configSection';
import { KIMI_CODE_PLATFORM_ID } from '#/features/providerCatalog/config/managedModels';
import { watchCandidates } from '#human/utils/watch';

import {
  cloudSecondaryModelConfigSchema,
  SECONDARY_MODEL_CLIENT_CONFIG_NAME,
  type CloudSecondaryModelConfig,
  type CloudSecondaryModelEntry,
} from './cloudSecondaryModelSchema';
import {
  modelSupportsPoolEntryEffort,
  SECONDARY_MODEL_SECTION,
  type SecondaryModelConfig,
} from './configSection';
import { serializeSecondaryModelEntry, type SecondaryModelEntry } from './secondaryModelSchema';

export interface ICloudSecondaryModelService {
  readonly _serviceBrand: undefined;
  readonly ready: Promise<void>;
  refreshInBackground(): void;
}

export const ICloudSecondaryModelService: ServiceIdentifier<ICloudSecondaryModelService> =
  createDecorator<ICloudSecondaryModelService>('cloudSecondaryModelService');

const STATE_FILE_NAME = 'secondary-model-cloud.json';
const MIN_BACKGROUND_REFRESH_INTERVAL_MS = 60_000;

const dismissedStateSchema = z.object({
  dismissed_versions: z.record(z.string(), z.number().int().min(0)).default({}),
});

function hasLocalPool(value: unknown): boolean {
  const section = value as SecondaryModelConfig | null | undefined;
  return (
    Object.keys(section?.models ?? {}).length > 0 || (section?.providers?.length ?? 0) > 0
  );
}

function hasLocalSecondaryModelConfig(value: unknown): boolean {
  const section = value as SecondaryModelConfig | null | undefined;
  return (
    hasLocalPool(section) ||
    section?.followMain !== undefined ||
    (section?.rule !== undefined && section.rule.trim().length > 0)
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

  readonly ready: Promise<void>;

  private readonly tracked: KimiCodeClientConfig<CloudSecondaryModelConfig>;
  private readonly stateFile: string;
  private cachedFileStamp: string | undefined;
  private lastStatCheckAt = 0;
  private lastBackgroundRefreshAt = Date.now();
  private startupSettled = false;
  private dismissedVersions: Record<string, number> = {};
  private pendingDismiss = false;
  private dirty = true;
  private cachedSection: SecondaryModelConfig | undefined;

  constructor(
    @IBootstrapService bootstrap: IBootstrapService,
    @IConfigRegistry private readonly configRegistry: IConfigRegistry,
    @IConfigService private readonly config: IConfigService,
    @IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
    @IOAuthService oauth: IOAuthService,
  ) {
    super();
    this.stateFile = join(bootstrap.homeDir, STATE_FILE_NAME);
    this.tracked = this._register(
      clientConfigs.track({
        name: SECONDARY_MODEL_CLIENT_CONFIG_NAME,
        schema: cloudSecondaryModelConfigSchema,
      }),
    );
    this.ready = this.tracked.ready.finally(() => {
      this.startupSettled = true;
    });

    if (oauth?.onDidChangeIdentity !== undefined) {
      this._register(
        oauth.onDidChangeIdentity((event) => {
          if (event.provider !== KIMI_CODE_PROVIDER_NAME) return;
          this.pendingDismiss = false;
          this.lastBackgroundRefreshAt = 0;
        }),
      );
    }

    this._register(
      this.tracked.onDidChange(() => {
        const snapshot = this.tracked.peek();
        if (snapshot === undefined) {
          this.pendingDismiss = false;
        } else {
          if (hasLocalPool(this.config.inspect(SECONDARY_MODEL_SECTION).userValue)) {
            this.pendingDismiss = false;
            this.writeDismissedVersion(snapshot.identityKey, undefined);
          } else if (this.pendingDismiss) {
            this.pendingDismiss = false;
            this.writeDismissedVersion(snapshot.identityKey, snapshot.config.version);
          }
        }
        this.invalidateAndRefresh();
      }),
    );
    this._register(this.modelCatalog.onChanged(() => this.invalidateAndRefresh()));
    if (this.managedPolicy.onDidReload !== undefined) {
      this._register(this.managedPolicy.onDidReload(() => this.invalidateAndRefresh()));
    }

    const watcher = watchCandidates(bootstrap.homeDir, [this.stateFile]);
    this._register(watcher);
    this._register(
      watcher.onDidChange((change) => {
        if (basename(change.path) !== STATE_FILE_NAME) return;
        this.cachedFileStamp = undefined;
        this.invalidateAndRefresh();
      }),
    );

    this._register(
      this.configRegistry.registerEffectiveOverlay({
        apply: (effective) => {
          if (hasLocalSecondaryModelConfig(effective[SECONDARY_MODEL_SECTION])) return [];
          const section = this.resolveSection();
          if (section === undefined) return [];
          effective[SECONDARY_MODEL_SECTION] = section;
          return [SECONDARY_MODEL_SECTION];
        },
        strip: (domain, value, rawSnake) => {
          if (domain !== SECONDARY_MODEL_SECTION) return value;
          if (!isPlainObject(value) || hasLocalPool(value)) return value;
          const rawSection = rawSnake['secondary_model'];
          const hadLocalRule =
            isPlainObject(rawSection) &&
            typeof rawSection['rule'] === 'string' &&
            rawSection['rule'].trim().length > 0;
          if (hadLocalRule) return value;
          const section = value as SecondaryModelConfig;
          const cloudRule = this.tracked.peek()?.config.rule;
          if (
            section.followMain === true &&
            cloudRule !== undefined &&
            section.rule?.trim() === cloudRule
          ) {
            return undefined;
          }
          return value;
        },
        onDidPersistUserValue: (domain, userValue) => {
          if (domain !== SECONDARY_MODEL_SECTION) return;
          const snapshot = this.tracked.peek();
          if (hasLocalPool(userValue)) {
            this.pendingDismiss = false;
            if (snapshot !== undefined) {
              this.writeDismissedVersion(snapshot.identityKey, undefined);
            }
          } else if (userValue === undefined) {
            if (snapshot !== undefined) {
              this.pendingDismiss = false;
              this.writeDismissedVersion(snapshot.identityKey, snapshot.config.version);
            } else if (!this.startupSettled) {
              this.pendingDismiss = true;
            }
          } else {
            this.pendingDismiss = false;
          }
          this.dirty = true;
        },
      }),
    );
  }

  refreshInBackground(): void {
    const now = Date.now();
    if (
      this.tracked.peek() !== undefined &&
      now - this.lastBackgroundRefreshAt < MIN_BACKGROUND_REFRESH_INTERVAL_MS
    ) {
      return;
    }
    this.lastBackgroundRefreshAt = now;
    this.tracked.refreshInBackground();
  }

  private resolveSection(): SecondaryModelConfig | undefined {
    const snapshot = this.tracked.peek();
    if (snapshot === undefined) {
      this.cachedSection = undefined;
      this.dirty = false;
      return undefined;
    }
    this.refreshStateFromDiskIfNeeded();
    if (!this.dirty) return this.cachedSection;
    this.cachedSection = this.computeSection(snapshot.identityKey, snapshot.config);
    this.dirty = false;
    return this.cachedSection;
  }

  private invalidateAndRefresh(): void {
    this.dirty = true;
    this.configRegistry.refreshEffectiveOverlays();
  }

  private computeSection(
    identityKey: string,
    config: CloudSecondaryModelConfig,
  ): SecondaryModelConfig | undefined {
    const dismissed = this.dismissedVersions[identityKey];
    if (dismissed !== undefined && config.version <= dismissed) return undefined;

    const resolved = new Map<string, SecondaryModelEntry>();
    for (const [name, entry] of Object.entries(config.models)) {
      const target = this.resolveManagedModel(name);
      if (target === undefined || resolved.has(target.alias)) continue;
      const { description, effort } = normalizeCloudEntry(entry);
      const safeEffort =
        effort !== undefined && modelSupportsPoolEntryEffort(effort, target.model)
          ? effort
          : undefined;
      resolved.set(
        target.alias,
        serializeSecondaryModelEntry({
          description,
          ...(safeEffort !== undefined ? { effort: safeEffort } : {}),
        }),
      );
    }
    if (resolved.size === 0) return undefined;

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

  private currentFileStamp(): string {
    try {
      const stat = statSync(this.stateFile);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return 'missing';
    }
  }

  private refreshStateFromDiskIfNeeded(force = false): void {
    const now = Date.now();
    if (!force && this.cachedFileStamp !== undefined && now - this.lastStatCheckAt < 200) {
      return;
    }
    this.lastStatCheckAt = now;
    const stamp = this.currentFileStamp();
    if (this.cachedFileStamp === stamp) return;
    this.cachedFileStamp = stamp;
    this.dirty = true;
    if (stamp === 'missing') {
      this.dismissedVersions = {};
      return;
    }
    try {
      const parsed = dismissedStateSchema.safeParse(
        JSON.parse(readFileSync(this.stateFile, 'utf8')) as unknown,
      );
      this.dismissedVersions = parsed.success ? { ...parsed.data.dismissed_versions } : {};
    } catch {
      this.dismissedVersions = {};
    }
  }

  private writeDismissedVersion(identityKey: string, version: number | undefined): void {
    this.refreshStateFromDiskIfNeeded(true);
    const next = { ...this.dismissedVersions };
    if (version === undefined) {
      if (!Object.hasOwn(next, identityKey)) return;
      delete next[identityKey];
    } else {
      const existing = next[identityKey];
      if (existing !== undefined && existing >= version) return;
      next[identityKey] = version;
    }
    this.dismissedVersions = next;
    this.dirty = true;
    const tmp = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`;
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true, mode: 0o700 });
      const payload =
        Object.keys(next).length > 0 ? { dismissed_versions: next } : {};
      writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
      renameSync(tmp, this.stateFile);
      this.cachedFileStamp = this.currentFileStamp();
      this.lastStatCheckAt = Date.now();
    } catch {
      try {
        unlinkSync(tmp);
      } catch {}
    }
  }
}
