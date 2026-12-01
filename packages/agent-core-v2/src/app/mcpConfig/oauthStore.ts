import { createHash } from 'node:crypto';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { ILogService } from '#/_base/log/log';
import { LifecycleScope } from '#/app/scopes';
import type { McpOAuthStore } from '#/mcpCore/oauth/store';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';

export interface IMcpOAuthStore extends McpOAuthStore {
  readonly _serviceBrand: undefined;
}

export const IMcpOAuthStore: ServiceIdentifier<IMcpOAuthStore> =
  createDecorator<IMcpOAuthStore>('mcpOAuthStore');

const CREDENTIALS_SCOPE = 'credentials/mcp';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

let machineIdPromise: Promise<string | null> | undefined;

async function loadMachineId(): Promise<string | undefined> {
  try {
    if (process.platform === 'win32') {
      const result = Bun.spawnSync(
        ['reg.exe', 'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        { stdout: 'pipe', stderr: 'ignore', timeout: 3000, windowsHide: true },
      );
      const stdout = result.stdout.toString('utf8');
      return /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/.exec(stdout)?.[1];
    }
    for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        const id = readFileSync(p, 'utf8').trim();
        if (id !== '') return id;
      } catch {}
    }
    if (process.platform === 'darwin') {
      const result = Bun.spawnSync(['ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], {
        stdout: 'pipe',
        stderr: 'ignore',
        timeout: 3000,
      });
      const stdout = result.stdout.toString('utf8');
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(stdout)?.[1];
    }
  } catch {}
  return undefined;
}

function hostMachineId(): Promise<string | undefined> {
  machineIdPromise ??= loadMachineId().then(
    (id) => id ?? null,
    () => null,
  );
  return machineIdPromise.then((id) => id ?? undefined);
}

async function deriveKey(): Promise<Buffer> {
  let username: string;
  try {
    username = userInfo().username;
  } catch {
    username = 'unknown-user';
  }
  const machineId = await hostMachineId();
  const raw = `${hostname()}:${machineId ?? 'no-machine-id'}:${username}:kimi-code-mcp-oauth-v1`;
  return createHash('sha256').update(raw).digest();
}

interface EncryptedBlob {
  iv: string;
  tag: string;
  data: string;
}

async function encrypt(value: string): Promise<EncryptedBlob> {
  const key = await deriveKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data: encrypted.toString('hex'),
  };
}

async function decrypt(blob: EncryptedBlob): Promise<string> {
  const key = await deriveKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(blob.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(blob.data, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export interface McpOAuthStoreOptions {
  readonly onUnreadable?: (key: string, error: unknown) => void;
}

function isEncryptedBlob(raw: unknown): raw is EncryptedBlob {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    'iv' in raw &&
    'tag' in raw &&
    'data' in raw
  );
}

export function createMcpOAuthStore(
  docs: IAtomicDocumentStore,
  options: McpOAuthStoreOptions = {},
): McpOAuthStore {
  const report = (key: string, error: unknown): void => {
    options.onUnreadable?.(key, error);
  };
  return {
    async read<T>(key: string): Promise<T | undefined> {
      let raw: EncryptedBlob | T | undefined;
      try {
        raw = await docs.get<EncryptedBlob | T>(CREDENTIALS_SCOPE, key);
      } catch (error) {
        report(key, error);
        return undefined;
      }
      if (raw === undefined) return undefined;
      if (!isEncryptedBlob(raw)) return raw as T;
      let plaintext: string;
      try {
        plaintext = await decrypt(raw);
      } catch (error) {
        report(key, error);
        return undefined;
      }
      try {
        return JSON.parse(plaintext) as T;
      } catch (error) {
        report(key, error);
        return undefined;
      }
    },
    async write(key, data) {
      const encrypted = await encrypt(JSON.stringify(data));
      return docs.set(CREDENTIALS_SCOPE, key, encrypted);
    },
    remove(key) {
      return docs.delete(CREDENTIALS_SCOPE, key);
    },
    list(prefix) {
      return docs.list(CREDENTIALS_SCOPE, prefix);
    },
  };
}

export class McpOAuthStoreAdapter implements IMcpOAuthStore {
  declare readonly _serviceBrand: undefined;

  private readonly delegate: McpOAuthStore;

  constructor(
    @IAtomicDocumentStore docs: IAtomicDocumentStore,
    @ILogService private readonly log: ILogService,
  ) {
    this.delegate = createMcpOAuthStore(docs, {
      onUnreadable: (key, error) => {
        this.log.warn('mcp oauth credential could not be read; keeping the stored ciphertext', {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    });
  }

  read<T>(key: string): Promise<T | undefined> {
    return this.delegate.read<T>(key);
  }

  write(key: string, data: unknown): Promise<void> {
    return this.delegate.write(key, data);
  }

  remove(key: string): Promise<void> {
    return this.delegate.remove(key);
  }

  list(prefix?: string): Promise<readonly string[]> {
    return this.delegate.list(prefix);
  }
}

registerScopedService(
  LifecycleScope.App,
  IMcpOAuthStore,
  McpOAuthStoreAdapter,
  ScopeActivation.OnDemand,
  'mcpConfig',
);
