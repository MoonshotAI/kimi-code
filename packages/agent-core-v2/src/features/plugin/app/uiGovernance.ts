import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import path from 'node:path';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { Error2, ErrorCodes } from '#/errors';

import { normalizePluginId, PLUGIN_NAME_REGEX } from './types';
import {
  computeDeclaredMandatoryPermissions,
  computeEffectiveUiPermissions,
  computePendingUiPermissions,
  hasPendingUiPermissions,
  mergeUiPermissions,
  normalizeLegacyUiPermissions,
  normalizeUiPermissions,
  type PluginPermissionScope,
  type PluginSandboxPermission,
  type PluginTrustLevel,
  type PluginUiManifest,
  type PluginUiPermissions,
  type PluginUiSetting,
} from './uiContract';

export const PLUGIN_KV_MAX_BYTES = 5 * 1024 * 1024;
export const PLUGIN_DATA_DIR_MAX_BYTES = 200 * 1024 * 1024;
export const PLUGIN_DIAGNOSTICS_LOG_MAX_BYTES = 1024 * 1024;
export const PLUGIN_DIAGNOSTICS_LOG_KEEP_BYTES = 512 * 1024;

const UI_GOVERNANCE_REL = path.join('plugins', 'ui-governance.json');
const UI_SECRETS_REL = path.join('plugins', 'ui-secrets.json');
const UI_SECRETS_KEY_REL = path.join('plugins', 'ui-secrets.key');
const PLUGIN_KV_DIR_REL = path.join('plugins', 'plugin-kv');
const PLUGIN_DATA_ROOT_REL = 'plugin-data';
const PLUGIN_DIAGNOSTICS_LOG_FILE = 'diagnostics.log';

const SAFE_WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export type PluginWorkspaceScopeMode = 'all' | 'workspace';

export type PluginDiagnosticLogKind =
  | 'runtime-error'
  | 'permission-denied'
  | 'permission-unapproved'
  | 'permission-undeclared'
  | 'network-blocked'
  | 'crash'
  | 'timeout';

export interface PluginDiagnosticLogEntry {
  readonly kind: PluginDiagnosticLogKind;
  readonly message: string;
  readonly timestamp?: string;
}

export interface PluginDiagnosticsReadResult {
  readonly pluginId: string;
  readonly logPath: string;
  readonly exists: boolean;
  readonly lines: readonly string[];
}

export interface PersistedPluginUiGovernanceRecord {
  readonly grantedPermissions: PluginUiPermissions;
  readonly localProcessTrusted?: boolean;
  readonly disabledCapabilities: readonly string[];
  readonly scopeMode?: PluginWorkspaceScopeMode;
  readonly enabledWorkspaceIds?: readonly string[];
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

export interface PluginFsEntry {
  readonly name: string;
  readonly path: string;
  readonly isDirectory: boolean;
  readonly size: number;
  readonly updatedAt: string;
}

export interface PluginUiGovernanceSnapshot {
  readonly pluginId: string;
  readonly trustLevel: PluginTrustLevel;
  readonly localProcessTrusted: boolean;
  readonly declaredPermissions: PluginUiPermissions;
  readonly grantedPermissions: PluginUiPermissions;
  readonly pendingPermissions: PluginUiPermissions;
  readonly hasPendingPermissions: boolean;
  readonly disabledCapabilities: readonly string[];
  readonly effectivePermissions: PluginUiPermissions;
  readonly scopeMode: PluginWorkspaceScopeMode;
  readonly enabledWorkspaceIds: readonly string[];
  readonly settingsSchema: readonly PluginUiSetting[];
  readonly settings: Readonly<Record<string, unknown>>;
  readonly secretSetKeys: readonly string[];
  readonly dataDirBytes: number;
}

export interface RecordPluginUiInstallOptions {
  readonly grantPermissions?: boolean;
  readonly trustLocalProcess?: boolean;
  readonly migrateFrom?: string;
  readonly trustLevel?: PluginTrustLevel;
  readonly enforceExplicitRecord?: boolean;
}

export interface UpdatePluginUiGovernancePatch {
  readonly approvePermissions?: boolean;
  readonly grantedPermissions?: PluginUiPermissions;
  readonly localProcessTrusted?: boolean;
  readonly disabledCapabilities?: readonly string[];
  readonly scopeMode?: PluginWorkspaceScopeMode;
  readonly enabledWorkspaceIds?: readonly string[];
}

export interface RemovePluginGovernanceOptions {
  readonly deleteData?: boolean;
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
  const baseDir = path.join(kimiHomeDir, PLUGIN_DATA_ROOT_REL);
  const targetDir = path.join(baseDir, safeId);
  const globalDir = path.join(targetDir, 'global');
  await mkdir(globalDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    await chmod(baseDir, 0o700).catch(() => undefined);
    await chmod(targetDir, 0o700).catch(() => undefined);
    await chmod(globalDir, 0o700).catch(() => undefined);
  }
  return targetDir;
}

export function resolvePluginDataDirPath(kimiHomeDir: string, pluginId: string): string {
  const safeId = assertValidPluginStorageId(pluginId);
  return path.join(kimiHomeDir, PLUGIN_DATA_ROOT_REL, safeId);
}

export function resolvePluginDiagnosticsLogPath(kimiHomeDir: string, pluginId: string): string {
  return path.join(resolvePluginDataDirPath(kimiHomeDir, pluginId), PLUGIN_DIAGNOSTICS_LOG_FILE);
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

function assertValidWorkspaceStorageId(workspaceId: string): string {
  const trimmed = workspaceId.trim();
  if (!SAFE_WORKSPACE_ID_RE.test(trimmed)) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid workspace ID "${workspaceId}"`, {
      details: { workspaceId },
    });
  }
  return trimmed;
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

  get(pluginId: string, key: string, workspaceId?: string): Promise<unknown> {
    const bucket = this.bucketOf(pluginId, workspaceId);
    assertValidKvKey(key);
    return this.enqueue(bucket.fileKey, async () => {
      const data = await this.readFileFor(bucket.fileKey, bucket.namespace);
      return Object.hasOwn(data.entries, key) ? data.entries[key] : null;
    });
  }

  set(pluginId: string, key: string, value: unknown, workspaceId?: string): Promise<void> {
    const bucket = this.bucketOf(pluginId, workspaceId);
    assertValidKvKey(key);
    return this.enqueue(bucket.fileKey, async () => {
      const current = await this.readFileFor(bucket.fileKey, bucket.namespace);
      const nextEntries: Record<string, unknown> = {
        ...current.entries,
        [key]: value === undefined ? null : value,
      };
      await this.writeFileFor(bucket.safePluginId, bucket.fileKey, bucket.namespace, nextEntries);
    });
  }

  delete(pluginId: string, key: string, workspaceId?: string): Promise<void> {
    const bucket = this.bucketOf(pluginId, workspaceId);
    assertValidKvKey(key);
    return this.enqueue(bucket.fileKey, async () => {
      const current = await this.readFileFor(bucket.fileKey, bucket.namespace);
      if (!Object.hasOwn(current.entries, key)) return;
      const nextEntries: Record<string, unknown> = { ...current.entries };
      delete nextEntries[key];
      await this.writeFileFor(bucket.safePluginId, bucket.fileKey, bucket.namespace, nextEntries);
    });
  }

  listKeys(pluginId: string, workspaceId?: string): Promise<readonly string[]> {
    const bucket = this.bucketOf(pluginId, workspaceId);
    return this.enqueue(bucket.fileKey, async () => {
      const data = await this.readFileFor(bucket.fileKey, bucket.namespace);
      return Object.keys(data.entries).toSorted();
    });
  }

  async removePluginKv(pluginId: string): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    await this.enqueue(safeId, async () => {
      await rm(this.filePathFor(safeId), { force: true }).catch(() => undefined);
    });
    const prefix = `${safeId}__ws_`;
    let entries: string[];
    try {
      entries = await readdir(this.kvDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith(prefix) && entry.endsWith('.json')) {
        await rm(path.join(this.kvDir, entry), { force: true }).catch(() => undefined);
      }
    }
  }

  private bucketOf(
    pluginId: string,
    workspaceId?: string,
  ): { readonly safePluginId: string; readonly fileKey: string; readonly namespace: string } {
    const safePluginId = assertValidPluginStorageId(pluginId);
    if (workspaceId === undefined || workspaceId === '') {
      return {
        safePluginId,
        fileKey: safePluginId,
        namespace: `ext:${safePluginId}`,
      };
    }
    const safeWs = assertValidWorkspaceStorageId(workspaceId);
    const wsHash = createHash('sha256').update(safeWs).digest('hex').slice(0, 24);
    return {
      safePluginId,
      fileKey: `${safePluginId}__ws_${wsHash}`,
      namespace: `ext:${safePluginId}:ws:${safeWs}`,
    };
  }

  private filePathFor(fileKey: string): string {
    const candidate = path.resolve(this.kvDir, `${fileKey}.json`);
    const root = path.resolve(this.kvDir);
    if (!candidate.startsWith(`${root}${path.sep}`)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid KV path "${fileKey}"`);
    }
    return candidate;
  }

  private async readFileFor(fileKey: string, namespace: string): Promise<PersistedPluginKvFile> {
    const filePath = this.filePathFor(fileKey);
    let text: string;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: 1, namespace, entries: {} };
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
      return { version: 1, namespace, entries: {} };
    }
    return parsed;
  }

  private async writeFileFor(
    safePluginId: string,
    fileKey: string,
    namespace: string,
    entries: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const payload: PersistedPluginKvFile = {
      version: 1,
      namespace,
      entries,
    };
    const serialized = `${JSON.stringify(payload, null, 2)}\n`;
    const byteLength = Buffer.byteLength(serialized, 'utf8');
    if (byteLength > PLUGIN_KV_MAX_BYTES) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${safePluginId}" KV storage quota exceeded (${byteLength} bytes > ${PLUGIN_KV_MAX_BYTES} bytes limit)`,
        { details: { pluginId: safePluginId, byteLength, maxBytes: PLUGIN_KV_MAX_BYTES } },
      );
    }
    await writePrivatePluginFile(this.filePathFor(fileKey), serialized, {
      restrictParentDir: true,
    });
  }

  async flush(): Promise<void> {
    while (this.queues.size > 0) {
      const pending = [...this.queues.values()];
      this.queues.clear();
      await Promise.allSettled(pending);
    }
  }

  private enqueue<T>(key: string, work: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const result = prev.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, tail);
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

export class PluginDataFsStore {
  private readonly dataRoot: string;
  private readonly queues = new Map<string, Promise<void>>();
  private closed = false;

  constructor(kimiHomeDir: string) {
    this.dataRoot = path.join(kimiHomeDir, PLUGIN_DATA_ROOT_REL);
  }

  close(): void {
    this.closed = true;
  }

  async flush(): Promise<void> {
    while (this.queues.size > 0) {
      const pending = [...this.queues.values()];
      this.queues.clear();
      await Promise.allSettled(pending);
    }
  }

  readText(pluginId: string, relPath: string, workspaceId?: string): Promise<string> {
    return this.readValidatedFile(pluginId, relPath, workspaceId, (target) =>
      readFile(target, 'utf8'),
    );
  }

  readBytes(pluginId: string, relPath: string, workspaceId?: string): Promise<Buffer> {
    return this.readValidatedFile(pluginId, relPath, workspaceId, (target) => readFile(target));
  }

  private readValidatedFile<T>(
    pluginId: string,
    relPath: string,
    workspaceId: string | undefined,
    reader: (targetPath: string) => Promise<T>,
  ): Promise<T> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      const target = await this.resolveExistingPath(safeId, relPath, workspaceId, false);
      const st = await lstat(target);
      if (!st.isFile()) {
        throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `File not found: ${relPath}`);
      }
      return reader(target);
    });
  }

  writeText(
    pluginId: string,
    relPath: string,
    content: string,
    workspaceId?: string,
  ): Promise<void> {
    return this.writeBytes(pluginId, relPath, Buffer.from(content, 'utf8'), workspaceId);
  }

  writeBytes(
    pluginId: string,
    relPath: string,
    bytesInput: Buffer | Uint8Array,
    workspaceId?: string,
  ): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    const bytes = Buffer.isBuffer(bytesInput) ? bytesInput : Buffer.from(bytesInput);
    return this.enqueue(safeId, async () => {
      const target = await this.resolveWritablePath(safeId, relPath, workspaceId);
      let existingBytes = 0;
      const existingStat = await lstat(target).catch(() => undefined);
      if (existingStat !== undefined) {
        if (existingStat.isSymbolicLink() || existingStat.isDirectory()) {
          throw new Error2(
            ErrorCodes.VALIDATION_FAILED,
            `Cannot overwrite directory or symbolic link at "${relPath}"`,
          );
        }
        existingBytes = existingStat.size;
      }
      const currentUsage = await this.computePluginUsageInternal(safeId);
      const nextUsage = currentUsage - existingBytes + bytes.byteLength;
      if (nextUsage > PLUGIN_DATA_DIR_MAX_BYTES) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin "${safeId}" data directory quota exceeded (${nextUsage} bytes > ${PLUGIN_DATA_DIR_MAX_BYTES} bytes limit)`,
          { details: { pluginId: safeId, nextUsage, maxBytes: PLUGIN_DATA_DIR_MAX_BYTES } },
        );
      }
      await writePrivatePluginFile(target, bytes, { restrictParentDir: true });
    });
  }

  list(
    pluginId: string,
    relPath = '',
    workspaceId?: string,
  ): Promise<readonly PluginFsEntry[]> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      const baseReal = await this.ensureScopeRoot(safeId, workspaceId);
      const target =
        relPath.trim() === '' || relPath.trim() === '.'
          ? baseReal
          : await this.resolveExistingPath(safeId, relPath, workspaceId, true);
      let entries;
      try {
        entries = await readdir(target, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const out: PluginFsEntry[] = [];
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(target, entry.name);
        const st = await lstat(full).catch(() => undefined);
        if (st === undefined || st.isSymbolicLink()) continue;
        const relFromBase = path.relative(baseReal, full).split(path.sep).join('/');
        out.push({
          name: entry.name,
          path: relFromBase,
          isDirectory: st.isDirectory(),
          size: st.isFile() ? st.size : 0,
          updatedAt: st.mtime.toISOString(),
        });
      }
      return out.toSorted((a, b) => a.name.localeCompare(b.name));
    });
  }

  delete(
    pluginId: string,
    relPath: string,
    options?: { readonly recursive?: boolean; readonly workspaceId?: string },
  ): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      const segments = parseSafeDataSegments(relPath, false);
      const baseReal = await this.ensureScopeRoot(safeId, options?.workspaceId);
      let current = baseReal;
      for (let i = 0; i < segments.length - 1; i += 1) {
        current = path.join(current, segments[i]!);
        const st = await lstat(current).catch(() => undefined);
        if (st === undefined) return;
        if (st.isSymbolicLink()) {
          throw new Error2(
            ErrorCodes.VALIDATION_FAILED,
            `Symbolic links are forbidden inside plugin data directory ("${relPath}")`,
          );
        }
      }
      const target = path.join(current, segments[segments.length - 1]!);
      if (!isStrictlyInsideRoot(target, baseReal)) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, `Path escapes plugin data root ("${relPath}")`);
      }
      const targetStat = await lstat(target).catch(() => undefined);
      if (targetStat === undefined) return;
      if (targetStat.isDirectory() && options?.recursive !== true) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Cannot delete directory "${relPath}" without recursive: true`,
        );
      }
      await rm(target, { recursive: options?.recursive === true, force: true });
    });
  }

  appendDiagnostic(pluginId: string, entry: PluginDiagnosticLogEntry): Promise<void> {
    if (this.closed) return Promise.resolve();
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      if (this.closed) return;
      await mkdir(this.dataRoot, { recursive: true, mode: 0o700 });
      const realDataRoot = await realpath(this.dataRoot);
      const pluginRoot = path.join(realDataRoot, safeId);
      await this.assertNotSymlinkIfExists(pluginRoot);
      await mkdir(pluginRoot, { recursive: true, mode: 0o700 });
      if (process.platform !== 'win32') {
        await chmod(this.dataRoot, 0o700).catch(() => undefined);
        await chmod(pluginRoot, 0o700).catch(() => undefined);
      }
      const realPluginRoot = await realpath(pluginRoot);
      if (!isStrictlyInsideRoot(realPluginRoot, realDataRoot)) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Plugin data directory escaped home boundary');
      }
      const logPath = path.join(realPluginRoot, PLUGIN_DIAGNOSTICS_LOG_FILE);
      await this.assertNotSymlinkIfExists(logPath);

      const ts =
        typeof entry.timestamp === 'string' && entry.timestamp.trim().length > 0
          ? entry.timestamp.trim()
          : new Date().toISOString();
      const cleanedMessage = entry.message.replace(/\r?\n/g, ' | ').trim().slice(0, 8192);
      const formattedLine = `[${ts}] [${entry.kind}] ${cleanedMessage}\n`;
      const lineBytes = Buffer.from(formattedLine, 'utf8');

      const st = await lstat(logPath).catch(() => undefined);
      if (st !== undefined && st.isDirectory()) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Plugin diagnostics.log must not be a directory');
      }
      const currentSize = st?.size ?? 0;
      if (currentSize + lineBytes.byteLength > PLUGIN_DIAGNOSTICS_LOG_MAX_BYTES) {
        const existingBuf = await readFile(logPath).catch(() => Buffer.alloc(0));
        const sliceOffset = Math.max(0, existingBuf.byteLength - PLUGIN_DIAGNOSTICS_LOG_KEEP_BYTES);
        let tail = existingBuf.subarray(sliceOffset);
        const firstNewline = tail.indexOf(0x0a);
        if (sliceOffset > 0 && firstNewline !== -1 && firstNewline + 1 < tail.byteLength) {
          tail = tail.subarray(firstNewline + 1);
        }
        await writePrivatePluginFile(logPath, Buffer.concat([tail, lineBytes]), {
          restrictParentDir: true,
        });
        return;
      }

      await appendFile(logPath, lineBytes, { mode: 0o600 });
      if (process.platform !== 'win32') {
        await chmod(logPath, 0o600).catch(() => undefined);
      }
    });
  }

  readDiagnostics(pluginId: string, tailLines = 50): Promise<PluginDiagnosticsReadResult> {
    const safeId = assertValidPluginStorageId(pluginId);
    const clampedTail = Math.max(1, Math.min(200, Math.trunc(tailLines)));
    return this.enqueue(safeId, async () => {
      const logPath = resolvePluginDiagnosticsLogPath(
        path.dirname(this.dataRoot),
        safeId,
      );
      const st = await lstat(logPath).catch(() => undefined);
      if (st === undefined) {
        return { pluginId: safeId, logPath, exists: false, lines: [] };
      }
      if (st.isSymbolicLink() || st.isDirectory()) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Invalid diagnostics.log target');
      }
      const raw = await readFile(logPath, 'utf8').catch(() => '');
      const allLines = raw
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0);
      return {
        pluginId: safeId,
        logPath,
        exists: true,
        lines: allLines.slice(-clampedTail),
      };
    });
  }

  getPluginDataUsageBytes(pluginId: string): Promise<number> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, () => this.computePluginUsageInternal(safeId));
  }

  removePluginDataDir(pluginId: string): Promise<void> {
    const safeId = assertValidPluginStorageId(pluginId);
    return this.enqueue(safeId, async () => {
      const pluginDir = path.resolve(this.dataRoot, safeId);
      const root = path.resolve(this.dataRoot);
      if (!isStrictlyInsideRoot(pluginDir, root)) {
        throw new Error2(ErrorCodes.VALIDATION_FAILED, `Invalid data root for plugin "${safeId}"`);
      }
      await rm(pluginDir, { recursive: true, force: true }).catch(() => undefined);
    });
  }

  private async ensureScopeRoot(safePluginId: string, workspaceId?: string): Promise<string> {
    await mkdir(this.dataRoot, { recursive: true, mode: 0o700 });
    const realDataRoot = await realpath(this.dataRoot);
    const pluginRoot = path.join(realDataRoot, safePluginId);
    await this.assertNotSymlinkIfExists(pluginRoot);
    await mkdir(pluginRoot, { recursive: true, mode: 0o700 });

    let scopeDir: string;
    if (workspaceId === undefined || workspaceId === '') {
      scopeDir = path.join(pluginRoot, 'global');
      await this.assertNotSymlinkIfExists(scopeDir);
    } else {
      const safeWs = assertValidWorkspaceStorageId(workspaceId);
      const wsParent = path.join(pluginRoot, 'workspaces');
      await this.assertNotSymlinkIfExists(wsParent);
      await mkdir(wsParent, { recursive: true, mode: 0o700 });
      scopeDir = path.join(wsParent, safeWs);
      await this.assertNotSymlinkIfExists(scopeDir);
    }

    await mkdir(scopeDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      await chmod(pluginRoot, 0o700).catch(() => undefined);
      await chmod(scopeDir, 0o700).catch(() => undefined);
    }
    const realScope = await realpath(scopeDir);
    if (!isStrictlyInsideRoot(realScope, realDataRoot)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Plugin data directory escaped home boundary');
    }
    return realScope;
  }

  private async assertNotSymlinkIfExists(targetPath: string): Promise<void> {
    const st = await lstat(targetPath).catch(() => undefined);
    if (st !== undefined && st.isSymbolicLink()) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'Symbolic links are forbidden inside plugin data directory',
      );
    }
  }

  private async resolveExistingPath(
    safePluginId: string,
    relPath: string,
    workspaceId: string | undefined,
    allowRoot: boolean,
  ): Promise<string> {
    const segments = parseSafeDataSegments(relPath, allowRoot);
    const baseReal = await this.ensureScopeRoot(safePluginId, workspaceId);
    if (segments.length === 0) return baseReal;

    let current = baseReal;
    for (const seg of segments) {
      current = path.join(current, seg);
      const st = await lstat(current).catch(() => undefined);
      if (st === undefined) {
        throw new Error2(ErrorCodes.FS_PATH_NOT_FOUND, `Path not found: ${relPath}`);
      }
      if (st.isSymbolicLink()) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Symbolic links are forbidden inside plugin data directory ("${relPath}")`,
        );
      }
    }

    const realTarget = await realpath(current);
    if (!isStrictlyInsideRoot(realTarget, baseReal)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Path escapes plugin data root ("${relPath}")`);
    }
    return realTarget;
  }

  private async resolveWritablePath(
    safePluginId: string,
    relPath: string,
    workspaceId: string | undefined,
  ): Promise<string> {
    const segments = parseSafeDataSegments(relPath, false);
    const baseReal = await this.ensureScopeRoot(safePluginId, workspaceId);

    let current = baseReal;
    for (let i = 0; i < segments.length - 1; i += 1) {
      current = path.join(current, segments[i]!);
      const st = await lstat(current).catch(() => undefined);
      if (st !== undefined) {
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw new Error2(
            ErrorCodes.VALIDATION_FAILED,
            `Invalid parent directory in plugin data path ("${relPath}")`,
          );
        }
      } else {
        await mkdir(current, { mode: 0o700 });
      }
    }

    const realParent = await realpath(current);
    if (realParent !== baseReal && !isStrictlyInsideRoot(realParent, baseReal)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Path escapes plugin data root ("${relPath}")`);
    }

    const target = path.join(realParent, segments[segments.length - 1]!);
    if (!isStrictlyInsideRoot(target, baseReal)) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Path escapes plugin data root ("${relPath}")`);
    }
    await this.assertNotSymlinkIfExists(target);
    return target;
  }

  private async computePluginUsageInternal(safePluginId: string): Promise<number> {
    const pluginDir = path.join(this.dataRoot, safePluginId);
    const rootStat = await lstat(pluginDir).catch(() => undefined);
    if (rootStat === undefined || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return 0;
    }
    return sumDirectoryBytes(pluginDir);
  }

  private enqueue<T>(safePluginId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(safePluginId) ?? Promise.resolve();
    const result = prev.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(safePluginId, tail);
    return result;
  }
}

function parseSafeDataSegments(rawPath: string, allowEmpty: boolean): string[] {
  if (typeof rawPath !== 'string') {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, 'File path must be a string');
  }
  const trimmed = rawPath.trim();
  if (trimmed === '' || trimmed === '.') {
    if (allowEmpty) return [];
    throw new Error2(ErrorCodes.VALIDATION_FAILED, 'File path must not be empty');
  }
  if (
    trimmed.includes('\0') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[A-Za-z]:/.test(trimmed)
  ) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `Plugin data path must be a relative path ("${rawPath}")`,
    );
  }
  const rawSegments = trimmed.split(/[/\\]+/);
  const segments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '' || seg === '.') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid path segment in plugin data path ("${rawPath}")`,
      );
    }
    if (seg === '..') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Path traversal is forbidden in plugin data path ("${rawPath}")`,
      );
    }
    segments.push(seg);
  }
  if (segments.length === 0 && !allowEmpty) {
    throw new Error2(ErrorCodes.VALIDATION_FAILED, 'File path must not be empty');
  }
  return segments;
}

function isStrictlyInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function sumDirectoryBytes(dirPath: string): Promise<number> {
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    const st = await lstat(full).catch(() => undefined);
    if (st === undefined || st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      total += await sumDirectoryBytes(full);
    } else if (st.isFile()) {
      total += st.size;
    }
  }
  return total;
}

export class PluginUiGovernanceManager {
  private readonly governancePath: string;
  private readonly secrets: PluginUiSecretsStore;
  readonly kv: PluginKvStore;
  readonly fs: PluginDataFsStore;
  private queue: Promise<void> = Promise.resolve();
  private cachedGovernance: PersistedUiGovernanceFile | undefined;

  constructor(kimiHomeDir: string) {
    this.governancePath = path.join(kimiHomeDir, UI_GOVERNANCE_REL);
    this.secrets = new PluginUiSecretsStore(kimiHomeDir);
    this.kv = new PluginKvStore(kimiHomeDir);
    this.fs = new PluginDataFsStore(kimiHomeDir);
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

      const hasExplicitGovernanceOpts =
        options?.grantPermissions !== undefined ||
        options?.trustLocalProcess !== undefined ||
        options?.enforceExplicitRecord === true;

      if (manifestUi === undefined && !hasExplicitGovernanceOpts && existing === undefined) {
        if (legacyId !== undefined && file.plugins[legacyId] !== undefined) {
          const nextPlugins = { ...file.plugins };
          delete nextPlugins[legacyId];
          await this.writeGovernanceFile({ version: 1, plugins: nextPlugins });
        }
        return;
      }

      const declared = computeDeclaredMandatoryPermissions(manifestUi?.permissions);
      const now = new Date().toISOString();

      let grantedPermissions: PluginUiPermissions;
      if (options?.grantPermissions === true) {
        grantedPermissions =
          existing === undefined
            ? declared
            : mergeUiPermissions(existing.grantedPermissions, declared);
      } else if (options?.grantPermissions === false) {
        grantedPermissions = {};
      } else {
        grantedPermissions = normalizeUiPermissions(existing?.grantedPermissions);
      }

      let localProcessTrusted: boolean;
      if (options?.trustLocalProcess === true) {
        localProcessTrusted = true;
      } else if (options?.trustLocalProcess === false) {
        localProcessTrusted = false;
      } else {
        localProcessTrusted = existing?.localProcessTrusted === true;
      }

      const nextRecord: PersistedPluginUiGovernanceRecord = {
        grantedPermissions,
        localProcessTrusted,
        disabledCapabilities: existing?.disabledCapabilities ?? [],
        scopeMode: existing?.scopeMode ?? 'all',
        enabledWorkspaceIds: existing?.enabledWorkspaceIds ?? [],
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
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.enqueue(async () => this.buildSnapshot(pluginId, manifestUi, trustLevel));
  }

  getEffectivePermissions(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiPermissions> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const entry = file.plugins[id];
      if (entry === undefined) {
        return {};
      }
      return computeEffectiveUiPermissions(
        manifestUi?.permissions,
        entry.grantedPermissions,
        entry.disabledCapabilities,
      );
    });
  }

  async hasActiveScope(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    scope: PluginPermissionScope,
  ): Promise<boolean> {
    const effective = await this.getEffectivePermissions(pluginId, manifestUi);
    return (effective.scopes ?? []).includes(scope);
  }

  hasActiveKimiPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginPermissionScope,
  ): Promise<boolean> {
    return this.hasActiveScope(pluginId, manifestUi, permission);
  }

  async hasActiveSandboxPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginSandboxPermission,
  ): Promise<boolean> {
    const effective = await this.getEffectivePermissions(pluginId, manifestUi);
    return (effective.sandbox ?? []).includes(permission);
  }

  getEffectivePermissionsSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): PluginUiPermissions {
    const id = assertValidPluginStorageId(pluginId);
    const entry = this.cachedGovernance?.plugins[id];
    if (entry === undefined) {
      return {};
    }
    return computeEffectiveUiPermissions(
      manifestUi?.permissions,
      entry.grantedPermissions,
      entry.disabledCapabilities,
    );
  }

  isPluginActiveInWorkspaceSync(
    pluginId: string,
    workspaceId?: string,
    capability?: string,
  ): boolean {
    const id = normalizePluginId(pluginId.trim());
    const entry = this.cachedGovernance?.plugins[id];
    if (entry === undefined) return true;
    if (capability !== undefined && entry.disabledCapabilities.includes(capability)) {
      return false;
    }
    if (
      entry.scopeMode === 'workspace' &&
      workspaceId !== undefined &&
      workspaceId.length > 0 &&
      !(entry.enabledWorkspaceIds ?? []).includes(workspaceId)
    ) {
      return false;
    }
    return true;
  }

  async isLocalProcessTrusted(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel: PluginTrustLevel = manifestUi?.trustLevel ?? 'sandbox',
  ): Promise<boolean> {
    if (trustLevel !== 'local-process') return true;
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const entry = file.plugins[id];
      if (entry !== undefined) {
        return entry.localProcessTrusted === true;
      }
      return manifestUi === undefined;
    });
  }

  isLocalProcessTrustedSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel: PluginTrustLevel = manifestUi?.trustLevel ?? 'sandbox',
  ): boolean {
    if (trustLevel !== 'local-process') return true;
    const id = assertValidPluginStorageId(pluginId);
    const entry = this.cachedGovernance?.plugins[id];
    if (entry !== undefined) {
      return entry.localProcessTrusted === true;
    }
    return manifestUi === undefined;
  }

  updateGovernance(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    patch: UpdatePluginUiGovernancePatch,
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      const existing = file.plugins[id];
      const declaredMandatory = computeDeclaredMandatoryPermissions(manifestUi?.permissions);

      let grantedPermissions = normalizeUiPermissions(existing?.grantedPermissions);
      if (patch.grantedPermissions !== undefined) {
        grantedPermissions = normalizeUiPermissions(patch.grantedPermissions);
      }
      if (patch.approvePermissions === true) {
        grantedPermissions = mergeUiPermissions(grantedPermissions, declaredMandatory);
      }

      const localProcessTrusted =
        patch.localProcessTrusted !== undefined
          ? patch.localProcessTrusted
          : existing?.localProcessTrusted === true;

      const disabledCapabilities =
        patch.disabledCapabilities === undefined
          ? [...(existing?.disabledCapabilities ?? [])]
          : [...new Set(patch.disabledCapabilities.map((item) => item.trim()).filter(Boolean))].toSorted();

      const scopeMode: PluginWorkspaceScopeMode =
        patch.scopeMode ?? existing?.scopeMode ?? 'all';
      const enabledWorkspaceIds =
        patch.enabledWorkspaceIds === undefined
          ? [...(existing?.enabledWorkspaceIds ?? [])]
          : [
              ...new Set(
                patch.enabledWorkspaceIds
                  .map((wsId) => wsId.trim())
                  .filter((wsId) => SAFE_WORKSPACE_ID_RE.test(wsId)),
              ),
            ];

      const nextRecord: PersistedPluginUiGovernanceRecord = {
        grantedPermissions,
        localProcessTrusted,
        disabledCapabilities,
        scopeMode,
        enabledWorkspaceIds,
        settings: existing?.settings ?? {},
        updatedAt: new Date().toISOString(),
      };
      await this.writeGovernanceFile({
        version: 1,
        plugins: { ...file.plugins, [id]: nextRecord },
      });
      return this.buildSnapshot(id, manifestUi, trustLevel);
    });
  }

  updateSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    values: Readonly<Record<string, unknown>>,
    trustLevel?: PluginTrustLevel,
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
        grantedPermissions: normalizeUiPermissions(existing?.grantedPermissions),
        localProcessTrusted: existing?.localProcessTrusted === true,
        disabledCapabilities: existing?.disabledCapabilities ?? [],
        scopeMode: existing?.scopeMode ?? 'all',
        enabledWorkspaceIds: existing?.enabledWorkspaceIds ?? [],
        settings: nextNonSecretSettings,
        updatedAt: new Date().toISOString(),
      };
      await this.writeGovernanceFile({
        version: 1,
        plugins: { ...file.plugins, [id]: nextRecord },
      });
      return this.buildSnapshot(id, manifestUi, trustLevel);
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

  appendDiagnostic(pluginId: string, entry: PluginDiagnosticLogEntry): Promise<void> {
    return this.fs.appendDiagnostic(pluginId, entry);
  }

  readDiagnostics(pluginId: string, tailLines?: number): Promise<PluginDiagnosticsReadResult> {
    return this.fs.readDiagnostics(pluginId, tailLines);
  }

  removePlugin(pluginId: string, options?: RemovePluginGovernanceOptions): Promise<void> {
    return this.enqueue(async () => {
      const id = assertValidPluginStorageId(pluginId);
      const file = await this.readGovernanceFile();
      if (file.plugins[id] !== undefined) {
        const nextPlugins = { ...file.plugins };
        delete nextPlugins[id];
        await this.writeGovernanceFile({ version: 1, plugins: nextPlugins });
      }
      await this.secrets.removePluginSecrets(id);
      if (options?.deleteData === true) {
        await this.fs.removePluginDataDir(id);
        await this.kv.removePluginKv(id);
      }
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
    explicitTrustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot> {
    const id = assertValidPluginStorageId(pluginId);
    const file = await this.readGovernanceFile();
    const existing = file.plugins[id];
    const trustLevel: PluginTrustLevel =
      explicitTrustLevel ?? manifestUi?.trustLevel ?? 'sandbox';
    const localProcessTrusted =
      trustLevel !== 'local-process'
        ? true
        : existing !== undefined
          ? existing.localProcessTrusted === true
          : manifestUi === undefined;

    const declaredPermissions = normalizeUiPermissions(manifestUi?.permissions);
    const grantedPermissions = normalizeUiPermissions(existing?.grantedPermissions);
    const pendingPermissions = computePendingUiPermissions(declaredPermissions, grantedPermissions);
    const disabledCapabilities = [...(existing?.disabledCapabilities ?? [])];
    const effectivePermissions =
      existing === undefined
        ? {}
        : computeEffectiveUiPermissions(
            declaredPermissions,
            grantedPermissions,
            disabledCapabilities,
          );
    const scopeMode: PluginWorkspaceScopeMode = existing?.scopeMode ?? 'all';
    const enabledWorkspaceIds = [...(existing?.enabledWorkspaceIds ?? [])];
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
    const [secretSetKeys, dataDirBytes] = await Promise.all([
      this.secrets.listPluginSecretKeys(id),
      this.fs.getPluginDataUsageBytes(id),
    ]);

    return {
      pluginId: id,
      trustLevel,
      localProcessTrusted,
      declaredPermissions,
      grantedPermissions,
      pendingPermissions,
      hasPendingPermissions:
        hasPendingUiPermissions(pendingPermissions) ||
        (trustLevel === 'local-process' && !localProcessTrusted),
      disabledCapabilities,
      effectivePermissions,
      scopeMode,
      enabledWorkspaceIds,
      settingsSchema,
      settings,
      secretSetKeys,
      dataDirBytes,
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
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof parsed.plugins !== 'object' ||
      parsed.plugins === null ||
      Array.isArray(parsed.plugins)
    ) {
      const empty: PersistedUiGovernanceFile = { version: 1, plugins: {} };
      this.cachedGovernance = empty;
      return empty;
    }
    const normalizedPlugins: Record<string, PersistedPluginUiGovernanceRecord> = {};
    for (const [rawKey, rawEntry] of Object.entries(
      parsed.plugins as Record<string, unknown>,
    )) {
      const safeKey = normalizePluginId(rawKey.trim());
      if (!safeKey || !PLUGIN_NAME_REGEX.test(safeKey)) continue;
      const normalizedRecord = normalizePersistedGovernanceRecord(rawEntry);
      if (normalizedRecord !== undefined) {
        normalizedPlugins[safeKey] = normalizedRecord;
      }
    }
    const normalizedFile: PersistedUiGovernanceFile = {
      version: 1,
      plugins: normalizedPlugins,
    };
    this.cachedGovernance = normalizedFile;
    return normalizedFile;
  }

  private async writeGovernanceFile(data: PersistedUiGovernanceFile): Promise<void> {
    await writePrivatePluginFile(this.governancePath, `${JSON.stringify(data, null, 2)}\n`);
    this.cachedGovernance = data;
  }

  async flush(): Promise<void> {
    await Promise.allSettled([this.queue, this.kv.flush(), this.fs.flush()]);
  }

  close(): void {
    this.fs.close();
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

function normalizePersistedGovernanceRecord(
  raw: unknown,
): PersistedPluginUiGovernanceRecord | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const rawPerms = obj['grantedPermissions'] ?? obj['permissions'];
  const grantedPermissions = normalizeLegacyUiPermissions(rawPerms);
  const localProcessTrusted = obj['localProcessTrusted'] === true;
  const disabledCapabilities = Array.isArray(obj['disabledCapabilities'])
    ? [
        ...new Set(
          obj['disabledCapabilities']
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean),
        ),
      ].toSorted()
    : [];
  const scopeMode: PluginWorkspaceScopeMode =
    obj['scopeMode'] === 'workspace' ? 'workspace' : 'all';
  const enabledWorkspaceIds = Array.isArray(obj['enabledWorkspaceIds'])
    ? [
        ...new Set(
          obj['enabledWorkspaceIds']
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => SAFE_WORKSPACE_ID_RE.test(item)),
        ),
      ]
    : [];
  const rawSettings = obj['settings'];
  const settings: Readonly<Record<string, unknown>> =
    typeof rawSettings === 'object' && rawSettings !== null && !Array.isArray(rawSettings)
      ? { ...(rawSettings as Record<string, unknown>) }
      : {};
  const updatedAt =
    typeof obj['updatedAt'] === 'string' && obj['updatedAt'].trim().length > 0
      ? obj['updatedAt'].trim()
      : new Date(0).toISOString();

  return {
    grantedPermissions,
    localProcessTrusted,
    disabledCapabilities,
    scopeMode,
    enabledWorkspaceIds,
    settings,
    updatedAt,
  };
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
  if (def.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Setting "${def.key}" on plugin "${pluginId}" must be a finite number`,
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
  readonly fs: PluginDataFsStore;
  readonly onDidChange: Event<PluginUiGovernanceChangeEvent>;

  warmCache(): Promise<void>;
  recordInstall(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    options?: RecordPluginUiInstallOptions,
  ): Promise<void>;
  getSnapshot(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot>;
  getEffectivePermissions(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiPermissions>;
  getEffectivePermissionsSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): PluginUiPermissions;
  isPluginActiveInWorkspaceSync?(
    pluginId: string,
    workspaceId?: string,
    capability?: string,
  ): boolean;
  hasActiveScope(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    scope: PluginPermissionScope,
  ): Promise<boolean>;
  hasActiveKimiPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginPermissionScope,
  ): Promise<boolean>;
  hasActiveSandboxPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginSandboxPermission,
  ): Promise<boolean>;
  isLocalProcessTrusted(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel?: PluginTrustLevel,
  ): Promise<boolean>;
  isLocalProcessTrustedSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel?: PluginTrustLevel,
  ): boolean;
  updateGovernance(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    patch: UpdatePluginUiGovernancePatch,
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot>;
  updateSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    values: Readonly<Record<string, unknown>>,
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot>;
  getResolvedSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<Readonly<Record<string, unknown>>>;
  appendDiagnostic(pluginId: string, entry: PluginDiagnosticLogEntry): Promise<void>;
  readDiagnostics(pluginId: string, tailLines?: number): Promise<PluginDiagnosticsReadResult>;
  removePlugin(pluginId: string, options?: RemovePluginGovernanceOptions): Promise<void>;
  flush(): Promise<void>;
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

  get fs(): PluginDataFsStore {
    return this.manager.fs;
  }

  constructor(@IBootstrapService bootstrap: IBootstrapService) {
    super();
    this.manager = new PluginUiGovernanceManager(bootstrap.homeDir);
    this._register({
      dispose: () => {
        this.manager.close();
      },
    });
  }

  flush(): Promise<void> {
    return this.manager.flush();
  }

  warmCache(): Promise<void> {
    return this.manager.warmCache();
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
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot> {
    return this.manager.getSnapshot(pluginId, manifestUi, trustLevel);
  }

  getEffectivePermissions(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<PluginUiPermissions> {
    return this.manager.getEffectivePermissions(pluginId, manifestUi);
  }

  getEffectivePermissionsSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): PluginUiPermissions {
    return this.manager.getEffectivePermissionsSync(pluginId, manifestUi);
  }

  isPluginActiveInWorkspaceSync(
    pluginId: string,
    workspaceId?: string,
    capability?: string,
  ): boolean {
    return this.manager.isPluginActiveInWorkspaceSync(pluginId, workspaceId, capability);
  }

  hasActiveScope(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    scope: PluginPermissionScope,
  ): Promise<boolean> {
    return this.manager.hasActiveScope(pluginId, manifestUi, scope);
  }

  hasActiveKimiPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginPermissionScope,
  ): Promise<boolean> {
    return this.manager.hasActiveKimiPermission(pluginId, manifestUi, permission);
  }

  hasActiveSandboxPermission(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    permission: PluginSandboxPermission,
  ): Promise<boolean> {
    return this.manager.hasActiveSandboxPermission(pluginId, manifestUi, permission);
  }

  isLocalProcessTrusted(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel?: PluginTrustLevel,
  ): Promise<boolean> {
    return this.manager.isLocalProcessTrusted(pluginId, manifestUi, trustLevel);
  }

  isLocalProcessTrustedSync(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    trustLevel?: PluginTrustLevel,
  ): boolean {
    return this.manager.isLocalProcessTrustedSync(pluginId, manifestUi, trustLevel);
  }

  async updateGovernance(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    patch: UpdatePluginUiGovernancePatch,
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot> {
    const snapshot = await this.manager.updateGovernance(pluginId, manifestUi, patch, trustLevel);
    this.onDidChangeEmitter.fire({ pluginId: snapshot.pluginId, kind: 'governance' });
    return snapshot;
  }

  async updateSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
    values: Readonly<Record<string, unknown>>,
    trustLevel?: PluginTrustLevel,
  ): Promise<PluginUiGovernanceSnapshot> {
    const snapshot = await this.manager.updateSettings(pluginId, manifestUi, values, trustLevel);
    this.onDidChangeEmitter.fire({ pluginId: snapshot.pluginId, kind: 'settings' });
    return snapshot;
  }

  getResolvedSettings(
    pluginId: string,
    manifestUi: PluginUiManifest | undefined,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.manager.getResolvedSettings(pluginId, manifestUi);
  }

  appendDiagnostic(pluginId: string, entry: PluginDiagnosticLogEntry): Promise<void> {
    return this.manager.appendDiagnostic(pluginId, entry);
  }

  readDiagnostics(pluginId: string, tailLines?: number): Promise<PluginDiagnosticsReadResult> {
    return this.manager.readDiagnostics(pluginId, tailLines);
  }

  async removePlugin(pluginId: string, options?: RemovePluginGovernanceOptions): Promise<void> {
    const normalized = normalizePluginId(pluginId);
    await this.manager.removePlugin(normalized, options);
    this.onDidChangeEmitter.fire({ pluginId: normalized, kind: 'remove' });
  }
}
