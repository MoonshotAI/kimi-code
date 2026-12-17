import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { Error2, ErrorCodes } from '#/errors';

import { normalizePluginId, PLUGIN_NAME_REGEX } from './types';
import {
  computeEffectiveUiPermissions,
  computePendingUiPermissions,
  hasPendingUiPermissions,
  mergeUiPermissions,
  normalizeUiPermissions,
  type PluginUiKimiPermission,
  type PluginUiManifest,
  type PluginUiPermissions,
  type PluginUiSetting,
} from './uiContract';

export const PLUGIN_KV_MAX_BYTES = 5 * 1024 * 1024;

const UI_GOVERNANCE_REL = path.join('plugins', 'ui-governance.json');
const UI_SECRETS_REL = path.join('plugins', 'ui-secrets.json');
const UI_SECRETS_KEY_REL = path.join('plugins', 'ui-secrets.key');
const PLUGIN_KV_DIR_REL = path.join('plugins', 'plugin-kv');
const PLUGIN_DATA_DIR_REL = path.join('plugins', 'plugin-data');

export interface PersistedPluginUiGovernanceRecord {
  readonly grantedPermissions: PluginUiPermissions;
  readonly disabledCapabilities: readonly string[];
  readonly settings: Readonly<Record<string, unknown>>;
  readonly updatedAt: string;
}

interface PersistedUiGovernanceFile {
  readonly version: 1;
  readonly plugins: Readonly<Record<string, PersistedPluginUiGovernanceRecord>>;
}

interface EncryptedSecretsEnvelope {
  readonly version: 1;
  readonly algorithm: 'aes-256-gcm';
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

interface DecryptedSecretsPayload {
  readonly version: 1;
  readonly plugins: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

interface PersistedPluginKvFile {
  readonly version: 1;
  readonly namespace: string;
  readonly entries: Readonly<Record<string, unknown>>;
}

export interface PluginUiGovernanceSnapshot {
  readonly pluginId: string;
  readonly declaredPermissions: PluginUiPermissions;
  readonly grantedPermissions: PluginUiPermissions;
  readonly pendingPermissions: PluginUiPermissions;
  readonly hasPendingPermissions: boolean;
  readonly disabledCapabilities: readonly string[];
  readonly effectivePermissions: PluginUiPermissions;
  readonly settingsSchema: readonly PluginUiSetting[];
  readonly settings: Readonly<Record<string, unknown>>;
  readonly secretSetKeys: readonly string[];
}

export interface RecordPluginUiInstallOptions {
  readonly grantPermissions?: boolean;
  readonly migrateFrom?: string;
}

export interface UpdatePluginUiGovernancePatch {
  readonly approvePermissions?: boolean;
  readonly grantedPermissions?: PluginUiPermissions;
  readonly disabledCapabilities?: readonly string[];
}

export interface PluginUiGovernanceChangeEvent {
  readonly pluginId: string;
  readonly kind: 'governance' | 'settings' | 'install' | 'remove';
}

export async function writePrivatePluginFile(
  filePath: string,
  data: string | Buffer,
  options?: { readonly restrictParentDir?: boolean },
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (options?.restrictParentDir === true && process.platform !== 'win32') {
    await chmod(dir, 0o700).catch(() => undefined);
  }
  const tmp = `${filePath}.tmp.${randomBytes(8).toString('hex')}`;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tmp, 'w', 0o600);
    if (process.platform !== 'win32') {
      await handle.chmod(0o600);
    }
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tmp, filePath);
    if (process.platform !== 'win32') {
      await chmod(filePath, 0o600).catch(() => undefined);
    }
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function ensurePluginDataDir(kimiHomeDir: string, pluginId: string): Promise<string> {
  const safeId = assertValidPluginStorageId(pluginId);
  const baseDir = path.join(kimiHomeDir, PLUGIN_DATA_DIR_REL);
  const targetDir = path.join(baseDir, safeId);
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await chmod(baseDir, 0o700).catch(() => undefined);
    await chmod(targetDir, 0o700).catch(() => undefined);
  }
  return targetDir;
}

export function resolvePluginDataDirPath(kimiHomeDir: string, pluginId: string): string {
  const safeId = assertValidPluginStorageId(pluginId);
  return path.join(kimiHomeDir, PLUGIN_DATA_DIR_REL, safeId);
}

function assertValidPluginStorageId(pluginId: string): string {
  const normalized = normalizePluginId(pluginId.trim());
  if (
    normalized.length === 0 ||
    !PLUGIN_NAME_REGEX.test(normalized) ||
    normalized.includes('/') ||
    normalized.includes('\\') ||
    normalized === '.' ||
    normalized === '..'
  ) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid plugin ID "${pluginId}"`, {
      details: { pluginId },
    });
  }
  return normalized;
}

export class PluginUiSecretsStore {
  private readonly keyPath: string;
  private readonly secretsPath: string;
  private cachedKey: Buffer | undefined;

  constructor(kimiHomeDir: string) {
    this.keyPath = path.join(kimiHomeDir, UI_SECRETS_KEY_REL);
    this.secretsPath = path.join(kimiHomeDir, UI_SECRETS_REL);
  }

  async readPluginSecrets(pluginId: string): Promise<Readonly<Record<string, string>>> {
    const id = assertValidPluginStorageId(pluginId);
    const payload = await this.readAll();
    return payload.plugins[id] ?? {};
  }

  async listPluginSecretKeys(pluginId: string): Promise<readonly string[]> {
    const secrets = await this.readPluginSecrets(pluginId);
    return Object.entries(secrets)
      .filter(([, val]) => typeof val === 'string' && val.length > 0)
      .map(([key]) => key)
      .toSorted();
  }

  async updatePluginSecrets(
    pluginId: string,
    updates: Readonly<Record<string, string | null>>,
  ): Promise<void> {
    const id = assertValidPluginStorageId(pluginId);
    const current = await this.readAll();
    const existingPlugin = { ...current.plugins[id] };
    for (const [key, val] of Object.entries(updates)) {
      if (val === null || val.length === 0) {
        delete existingPlugin[key];
      } else {
        existingPlugin[key] = val;
      }
    }
    const nextPlugins = { ...current.plugins };
    if (Object.keys(existingPlugin).length === 0) {
      delete nextPlugins[id];
    } else {
      nextPlugins[id] = existingPlugin;
    }
    await this.writeAll({ version: 1, plugins: nextPlugins });
  }

  async removePluginSecrets(pluginId: string): Promise<void> {
    const id = assertValidPluginStorageId(pluginId);
    const current = await this.readAll();
    if (current.plugins[id] === undefined) return;
    const nextPlugins = { ...current.plugins };
    delete nextPlugins[id];
    await this.writeAll({ version: 1, plugins: nextPlugins });
  }

  private async getOrCreateKey(): Promise<Buffer> {
    if (this.cachedKey !== undefined) return this.cachedKey;
    try {
      const raw = await readFile(this.keyPath);
      if (raw.byteLength === 32) {
        this.cachedKey = raw;
        return raw;
      }
      const text = raw.toString('utf8').trim();
      if (/^[A-Fa-f0-9]{64}$/.test(text)) {
        const decoded = Buffer.from(text, 'hex');
        this.cachedKey = decoded;
        return decoded;
      }
      const base64Decoded = Buffer.from(text, 'base64');
      if (base64Decoded.byteLength === 32) {
        this.cachedKey = base64Decoded;
        return base64Decoded;
      }
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Invalid secret key length in ${this.keyPath}`,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const created = randomBytes(32);
    await writePrivatePluginFile(this.keyPath, created);
    this.cachedKey = created;
    return created;
  }

  private async readAll(): Promise<DecryptedSecretsPayload> {
    let text: string;
    try {
      text = await readFile(this.secretsPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, plugins: {} };
      }
      throw error;
    }
    let envelope: EncryptedSecretsEnvelope;
    try {
      envelope = JSON.parse(text) as EncryptedSecretsEnvelope;
    } catch (error) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Failed to parse ${this.secretsPath}: ${(error as Error).message}`,
        { cause: error },
      );
    }
    if (
      typeof envelope !== 'object' ||
      envelope === null ||
      envelope.algorithm !== 'aes-256-gcm' ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.tag !== 'string' ||
      typeof envelope.ciphertext !== 'string'
    ) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Malformed encrypted secrets envelope at ${this.secretsPath}`,
      );
    }
    const key = await this.getOrCreateKey();
    let plaintext: string;
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(envelope.iv, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final(),
      ]);
      plaintext = decrypted.toString('utf8');
    } catch (error) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Failed to decrypt ${this.secretsPath}: ${(error as Error).message}`,
        { cause: error },
      );
    }
    const parsed = JSON.parse(plaintext) as DecryptedSecretsPayload;
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.plugins !== 'object') {
      return { version: 1, plugins: {} };
    }
    return parsed;
  }

  private async writeAll(payload: DecryptedSecretsPayload): Promise<void> {
    const key = await this.getOrCreateKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    const envelope: EncryptedSecretsEnvelope = {
      version: 1,
      algorithm: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
    await writePrivatePluginFile(this.secretsPath, `${JSON.stringify(envelope, null, 2)}\n`);
  }
}

export class PluginKvStore {
  private readonly kvDir: string;
  private readonly queues = new Map<string, Promise<void>>();

  constructor(kimiHomeDir: string) {
    this.kvDir = path.join(kimiHomeDir, PLUGIN_KV_DIR_REL);
  }

  get(pluginId: string, key: string): Promise<unknown> {
    const safeId = assertValidPluginStorageId(pluginId);
    assertValidKvKey(key);
    return this.enqueue(safeId, async () => {
      const data = await this.readFileFor(safeId);
      return Object.hasOwn(data.entries, key) ? data.entries[key] : null;
    });
  }

  set(pluginId: string, key: string, value: unknown): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    assertValidKvKey(key);
    return this.enqueue(safeId, async () => {
      const current = await this.readFileFor(safeId);
      const nextEntries: Record<string, unknown> = {
        ...current.entries,
        [key]: value === undefined ? null : value,
      };
      await this.writeFileFor(safeId, nextEntries);
    });
  }

  delete(pluginId: string, key: string): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    assertValidKvKey(key);
    return this.enqueue(safeId, async () => {
      const current = await this.readFileFor(safeId);
      if (!Object.hasOwn(current.entries, key)) return;
      const nextEntries: Record<string, unknown> = { ...current.entries };
      delete nextEntries[key];
      await this.writeFileFor(safeId, nextEntries);
    });
  }

  listKeys(pluginId: string): Promise<readonly string[]> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      const data = await this.readFileFor(safeId);
      return Object.keys(data.entries).toSorted();
    });
  }

  removePluginKv(pluginId: string): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      await rm(this.filePathFor(safeId), { force: true }).catch(() => undefined);
    });
  }

  private filePathFor(safeId: string): string {
    const candidate = path.resolve(this.kvDir, `${safeId}.json`);
    const root = path.resolve(this.kvDir);
    if (!candidate.startsWith(`${root}${path.sep}`)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid KV path for plugin "${safeId}"`);
    }
    return candidate;
  }

  private async readFileFor(safeId: string): Promise<PersistedPluginKvFile> {
    const filePath = this.filePathFor(safeId);
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, namespace: `ext:${safeId}`, entries: {} };
      }
      throw error;
    }
    const parsed = JSON.parse(text) as PersistedPluginKvFile;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof parsed.entries !== 'object' ||
      parsed.entries === null ||
      Array.isArray(parsed.entries)
    ) {
      return { version: 1, namespace: `ext:${safeId}`, entries: {} };
    }
    return parsed;
  }

  private async writeFileFor(
    safeId: string,
    entries: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const payload: PersistedPluginKvFile = {
      version: 1,
      namespace: `ext:${safeId}`,
      entries,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    const byteLength = Buffer.byteLength(serialized, 'utf8');
    if (byteLength > PLUGIN_KV_MAX_BYTES) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${safeId}" KV storage quota exceeded (${byteLength} bytes > ${PLUGIN_KV_MAX_BYTES} bytes limit)`,
        { details: { pluginId: safeId, byteLength, maxBytes: PLUGIN_KV_MAX_BYTES } },
      );
    }
    await writePrivatePluginFile(this.filePathFor(safeId), serialized, {
      restrictParentDir: true,
    });
  }

  private enqueue<T>(safeId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(safeId) ?? Promise.resolve();
    const result = prev.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(safeId, tail);
    return result;
  }
}

function assertValidKvKey(key: string): void {
  if (typeof key !== 'string' || key.length === 0 || key.length > 512) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      'KV storage key must be a non-empty string up to 512 characters',
    );
  }
}

export class PluginUiGovernanceManager {
  private readonly governancePath: string;
  private readonly secrets: PluginUiSecretsStore;
  readonly kv: PluginKvStore;
  private queue: Promise<void> = Promise.resolve();
  private cachedGovernance: PersistedUiGovernanceFile | undefined;

  constructor(kimiHomeDir: string) {
    this.governancePath = path.join(kimiHomeDir, UI_GOVERNANCE_REL);
    this.secrets = new PluginUiSecretsStore(kimiHomeDir);
    this.kv = new PluginKvStore(kimiHomeDir);
  }

  recordInstall(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    options?: RecordPluginUiInstallOptions,
  ): Promise<void> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const legacyId =
        options?.migrateFrom === undefined
          ? undefined
          : assertValidPluginStorageId(options.migrateFrom);
      const existing =
        file.plugins[id] ?? (legacyId === undefined ? undefined : file.plugins[legacyId]);

      if (manifestUi === undefined) {
        if (legacyId !== undefined && file.plugins[legacyId] !== undefined) {
          const nextPlugins = { ...file.plugins };
          delete nextPlugins[legacyId];
          await this.writeGovernanceFile({ version: 1, plugins: nextPlugins });
        }
        return;
      }

      const declared = normalizeUiPermissions(manifestUi.permissions);
      const now = new Date().toISOString();
      let grantedPermissions: PluginUiPermissions;
      if (existing === undefined) {
        grantedPermissions = options?.grantPermissions === false ? {} : declared;
      } else if (options?.grantPermissions === true) {
        grantedPermissions = mergeUiPermissions(existing.grantedPermissions, declared);
      } else {
        grantedPermissions = normalizeUiPermissions(existing.grantedPermissions);
      }

      const nextRecord: PersistedPluginUiGovernanceRecord = {
        grantedPermissions,
        disabledCapabilities: existing?.disabledCapabilities ?? [],
        settings: existing?.settings ?? {},
        updatedAt: now,
      };
      const nextPlugins = { ...file.plugins, [id]: nextRecord };
      if (legacyId !== undefined && legacyId !== id) {
        delete nextPlugins[legacyId];
      }
      await this.writeGovernanceFile({ version: 1, plugins: nextPlugins });
    });
  }

  getSnapshot(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.enqueue(async () => this.buildSnapshot(pluginId, manifestUi));
  }

  getEffectivePermissions(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiPermissions> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const entry = file.plugins[id];
      return computeEffectiveUiPermissions(
        manifestUi?.permissions,
        entry?.grantedPermissions,
        entry?.disabledCapabilities ?? [],
      );
    });
  }

  async hasActiveKimiPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginUiKimiPermission,
  ): Promise<boolean> {
    const effective = await this.getEffectivePermissions(pluginId, manifestUi);
    return (effective.kimi ?? []).includes(permission);
  }

  getEffectivePermissionsSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): PluginUiPermissions {
    const id = assertValidPluginStorageId(pluginId);
    const entry = this.cachedGovernance?.plugins[id];
    const granted =
      entry === undefined ? manifestUi?.permissions : entry.grantedPermissions;
    return computeEffectiveUiPermissions(
      manifestUi?.permissions,
      granted,
      entry?.disabledCapabilities ?? [],
    );
  }

  updateGovernance(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    patch: UpdatePluginUiGovernancePatch,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const existing = file.plugins[id];
      const declared = normalizeUiPermissions(manifestUi?.permissions);
      let grantedPermissions = normalizeUiPermissions(existing?.grantedPermissions);
      if (patch.grantedPermissions !== undefined) {
        grantedPermissions = normalizeUiPermissions(patch.grantedPermissions);
      }
      if (patch.approvePermissions === true) {
        grantedPermissions = mergeUiPermissions(grantedPermissions, declared);
      }
      const disabledCapabilities =
        patch.disabledCapabilities === undefined
          ? [...(existing?.disabledCapabilities ?? [])]
          : [...new Set(patch.disabledCapabilities.map((item) => item.trim()).filter(Boolean))].toSorted();
      const nextRecord: PersistedPluginUiGovernanceRecord = {
        grantedPermissions,
        disabledCapabilities,
        settings: existing?.settings ?? {},
        updatedAt: new Date().toISOString(),
      };
      await this.writeGovernanceFile({
        version: 1,
        plugins: { ...file.plugins, [id]: nextRecord },
      });
      return this.buildSnapshot(id, manifestUi);
    });
  }

  updateSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    values: Readonly<Record<string, unknown>>,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const existing = file.plugins[id];
      const schemaByKey = new Map(
        (manifestUi?.settings ?? []).map((setting) => [setting.key, setting]),
      );

      const nextNonSecretSettings: Record<string, unknown> = {
        ...existing?.settings,
      };
      const secretUpdates: Record<string, string | null> = {};

      for (const [rawKey, value] of Object.entries(values)) {
        const key = rawKey.trim();
        if (key.length === 0) {
          throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Setting key must not be empty');
        }
        const def = schemaByKey.get(key);
        if (def?.type === 'secret') {
          delete nextNonSecretSettings[key];
          if (value === null || value === undefined || value === '') {
            secretUpdates[key] = null;
          } else if (typeof value === 'string') {
            secretUpdates[key] = value;
          } else {
            throw new Error2(
              ErrorCodes.VALIDATION_FAILED,
              `Secret setting "${key}" must be a string or null`,
              { details: { pluginId: id, key } },
            );
          }
          continue;
        }

        if (value === null || value === undefined) {
          delete nextNonSecretSettings[key];
          continue;
        }

        if (def !== undefined) {
          validateNonSecretSettingValue(id, def, value);
        }
        nextNonSecretSettings[key] = value;
      }

      for (const setting of manifestUi?.settings ?? []) {
        if (setting.type === 'secret') {
          delete nextNonSecretSettings[setting.key];
        }
      }

      if (Object.keys(secretUpdates).length > 0) {
        await this.secrets.updatePluginSecrets(id, secretUpdates);
      }

      const nextRecord: PersistedPluginUiGovernanceRecord = {
        grantedPermissions: normalizeUiPermissions(
          existing?.grantedPermissions ?? manifestUi?.permissions,
        ),
        disabledCapabilities: existing?.disabledCapabilities ?? [],
        settings: nextNonSecretSettings,
        updatedAt: new Date().toISOString(),
      };
      await this.writeGovernanceFile({
        version: 1,
        plugins: { ...file.plugins, [id]: nextRecord },
      });
      return this.buildSnapshot(id, manifestUi);
    });
  }

  getResolvedSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const existing = file.plugins[id];
      const secrets = await this.secrets.readPluginSecrets(id);
      const out: Record<string, unknown> = {};
      const secretKeys = new Set<string>();
      for (const setting of manifestUi?.settings ?? []) {
        if (setting.type === 'secret') {
          secretKeys.add(setting.key);
          continue;
        }
        if (setting.default !== undefined) {
          out[setting.key] = setting.default;
        }
      }
      for (const [key, val] of Object.entries(existing?.settings ?? {})) {
        if (!secretKeys.has(key)) {
          out[key] = val;
        }
      }
      for (const [key, val] of Object.entries(secrets)) {
        out[key] = val;
      }
      return out;
    });
  }

  removePlugin(pluginId: string): Promise<void> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      if (file.plugins[id] !== undefined) {
        const nextPlugins = { ...file.plugins };
        delete nextPlugins[id];
        await this.writeGovernanceFile({ version: 1, plugins: nextPlugins });
      }
      await this.secrets.removePluginSecrets(id);
    });
  }

  warmCache(): Promise<void> {
    return this.enqueue(async () => {
      await this.readGovernanceFile();
    });
  }

  private async buildSnapshot(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiGovernanceSnapshot> {
    const id = assertValidPluginStorageId(pluginId);
    const file = await this.readGovernanceFile();
    const existing = file.plugins[id];
    const declaredPermissions = normalizeUiPermissions(manifestUi?.permissions);
    const grantedPermissions = normalizeUiPermissions(existing?.grantedPermissions);
    const pendingPermissions = computePendingUiPermissions(declaredPermissions, grantedPermissions);
    const disabledCapabilities = [...(existing?.disabledCapabilities ?? [])];
    const effectivePermissions = computeEffectiveUiPermissions(
      declaredPermissions,
      grantedPermissions,
      disabledCapabilities,
    );
    const settingsSchema = manifestUi?.settings ?? [];
    const secretKeys = new Set(
      settingsSchema.filter((s) => s.type === 'secret').map((s) => s.key),
    );
    const settings: Record<string, unknown> = {};
    for (const setting of settingsSchema) {
      if (setting.type !== 'secret' && setting.default !== undefined) {
        settings[setting.key] = setting.default;
      }
    }
    for (const [key, val] of Object.entries(existing?.settings ?? {})) {
      if (!secretKeys.has(key)) {
        settings[key] = val;
      }
    }
    const secretSetKeys = await this.secrets.listPluginSecretKeys(id);

    return {
      pluginId: id,
      declaredPermissions,
      grantedPermissions,
      pendingPermissions,
      hasPendingPermissions: hasPendingUiPermissions(pendingPermissions),
      disabledCapabilities,
      effectivePermissions,
      settingsSchema,
      settings,
      secretSetKeys,
    };
  }

  private async readGovernanceFile(): Promise<PersistedUiGovernanceFile> {
    if (this.cachedGovernance !== undefined) return this.cachedGovernance;
    let text: string;
    try {
      text = await readFile(this.governancePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const empty: PersistedUiGovernanceFile = { version: 1, plugins: {} };
        this.cachedGovernance = empty;
        return empty;
      }
      throw error;
    }
    let parsed: PersistedUiGovernanceFile;
    try {
      parsed = JSON.parse(text) as PersistedUiGovernanceFile;
    } catch (error) {
      throw new Error2(
        ErrorCodes.PLUGIN_LOAD_FAILED,
        `Failed to parse ${this.governancePath}: ${(error as Error).message}`,
        { cause: error },
      );
    }
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.plugins !== 'object') {
      const empty: PersistedUiGovernanceFile = { version: 1, plugins: {} };
      this.cachedGovernance = empty;
      return empty;
    }
    this.cachedGovernance = parsed;
    return parsed;
  }

  private async writeGovernanceFile(data: PersistedUiGovernanceFile): Promise<void> {
    await writePrivatePluginFile(this.governancePath, `${JSON.stringify(data, null, 2)}\n`);
    this.cachedGovernance = data;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

function validateNonSecretSettingValue(
  pluginId: string,
  def: PluginUiSetting,
  value: unknown,
): void {
  if (def.type === 'string') {
    if (typeof value !== 'string') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Setting "${def.key}" on plugin "${pluginId}" must be a string`,
        { details: { pluginId, key: def.key } },
      );
    }
    return;
  }
  if (def.type === 'boolean') {
    if (typeof value !== 'boolean') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Setting "${def.key}" on plugin "${pluginId}" must be a boolean`,
        { details: { pluginId, key: def.key } },
      );
    }
    return;
  }
  if (def.type === 'select') {
    if (
      typeof value !== 'string' ||
      !(def.options ?? []).some((option) => option.value === value)
    ) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Setting "${def.key}" on plugin "${pluginId}" must match one of the declared select options`,
        { details: { pluginId, key: def.key } },
      );
    }
  }
}

export interface IPluginUiGovernanceService {
  readonly _serviceBrand: undefined;

  readonly kv: PluginKvStore;
  readonly onDidChange: Event<PluginUiGovernanceChangeEvent>;

  recordInstall(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    options?: RecordPluginUiInstallOptions,
  ): Promise<void>;
  getSnapshot(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiGovernanceSnapshot>;
  getEffectivePermissions(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiPermissions>;
  hasActiveKimiPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginUiKimiPermission,
  ): Promise<boolean>;
  updateGovernance(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    patch: UpdatePluginUiGovernancePatch,
  ): Promise<PluginUiGovernanceSnapshot>;
  updateSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    values: Readonly<Record<string, unknown>>,
  ): Promise<PluginUiGovernanceSnapshot>;
  getResolvedSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<Readonly<Record<string, unknown>>>;
  removePlugin(pluginId: string): Promise<void>;
}

export const IPluginUiGovernanceService: ServiceIdentifier<IPluginUiGovernanceService> =
  createDecorator<IPluginUiGovernanceService>('pluginUiGovernanceService');

export class PluginUiGovernanceService extends Service implements IPluginUiGovernanceService {
  declare readonly _serviceBrand: undefined;

  private readonly manager: PluginUiGovernanceManager;
  private readonly onDidChangeEmitter = this._register(
    new Emitter<PluginUiGovernanceChangeEvent>(),
  );
  readonly onDidChange: Event<PluginUiGovernanceChangeEvent> = this.onDidChangeEmitter.event;

  get kv(): PluginKvStore {
    return this.manager.kv;
  }

  constructor(@IBootstrapService bootstrap: IBootstrapService) {
    super();
    this.manager = new PluginUiGovernanceManager(bootstrap.homeDir);
  }

  async recordInstall(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    options?: RecordPluginUiInstallOptions,
  ): Promise<void> {
    await this.manager.recordInstall(pluginId, manifestUi, options);
    this.onDidChangeEmitter.fire({ pluginId: normalizePluginId(pluginId), kind: 'install' });
  }

  getSnapshot(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.manager.getSnapshot(pluginId, manifestUi);
  }

  getEffectivePermissions(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiPermissions> {
    return this.manager.getEffectivePermissions(pluginId, manifestUi);
  }

  hasActiveKimiPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginUiKimiPermission,
  ): Promise<boolean> {
    return this.manager.hasActiveKimiPermission(pluginId, manifestUi, permission);
  }

  async updateGovernance(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    patch: UpdatePluginUiGovernancePatch,
  ): Promise<PluginUiGovernanceSnapshot> {
    const snapshot = await this.manager.updateGovernance(pluginId, manifestUi, patch);
    this.onDidChangeEmitter.fire({ pluginId: snapshot.pluginId, kind: 'governance' });
    return snapshot;
  }

  async updateSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    values: Readonly<Record<string, unknown>>,
  ): Promise<PluginUiGovernanceSnapshot> {
    const snapshot = await this.manager.updateSettings(pluginId, manifestUi, values);
    this.onDidChangeEmitter.fire({ pluginId: snapshot.pluginId, kind: 'settings' });
    return snapshot;
  }

  getResolvedSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.manager.getResolvedSettings(pluginId, manifestUi);
  }

  async removePlugin(pluginId: string): Promise<void> {
    const normalized = normalizePluginId(pluginId);
    await this.manager.removePlugin(normalized);
    this.onDidChangeEmitter.fire({ pluginId: normalized, kind: 'remove' });
  }
}
