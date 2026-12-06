import { normalize, relative, isAbsolute } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { toDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { IConfigService } from '#/app/config/config';
import { Error2, ErrorCodes, onUnexpectedError } from '#/errors';
import {
  ILspService,
  type LspProvider,
  type LspProviderQuery,
  type LspQueryResult,
} from '#/features/lsp/lsp';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { ISessionProcessRunner } from '#/session/process/processRunner';

import { LSP_SECTION, type LspConfig, type LspServerConfig } from './configSection';
import { LspTransportClosedError } from './lspConnection';
import { LspInstance } from './lspInstance';

export class LspStdioProvider implements LspProvider {
  private readonly instances = new Map<string, LspInstance>();
  private readonly starting = new Map<string, Promise<LspInstance>>();
  private disposed = false;

  constructor(
    readonly id: string,
    private readonly config: LspServerConfig,
    private readonly processRunner: ISessionProcessRunner,
    private readonly hostFs: IHostFileSystem,
  ) {}

  get extensionToLanguage(): Readonly<Record<string, string>> {
    return this.config.extensionToLanguage;
  }

  async query(request: LspProviderQuery, signal?: AbortSignal): Promise<LspQueryResult> {
    if (this.disposed) {
      throw new Error(`LSP provider "${this.id}" is disposed`);
    }
    const key = normalizeWorkspaceKey(request.workspaceRoot);
    let instance = this.instances.get(key);
    if (instance === undefined || instance.isClosed) {
      instance = await this.acquireInstance(key, signal);
    }
    let retried = false;
    try {
      return await instance.query(request, signal);
    } catch (error) {
      if (isRecoverableTransportError(error) && !retried) {
        retried = true;
        try {
          await instance.dispose();
        } catch {}
        if (this.instances.get(key) === instance) {
          this.instances.delete(key);
        }
        const fresh = await this.acquireInstance(key, signal);
        return fresh.query(request, signal);
      }
      throw error;
    }
  }

  async invalidateWorkspace(workspaceRoot: string): Promise<void> {
    const target = normalizeWorkspaceKey(workspaceRoot);
    const matchingKeys: string[] = [];
    for (const key of this.instances.keys()) {
      if (matchesWorkspaceRoot(key, target)) {
        matchingKeys.push(key);
      }
    }
    const disposedInstances: LspInstance[] = [];
    for (const key of matchingKeys) {
      const instance = this.instances.get(key);
      this.instances.delete(key);
      if (instance !== undefined) disposedInstances.push(instance);
    }
    await Promise.all(
      disposedInstances.map((instance) => instance.dispose().catch(onUnexpectedError)),
    );
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const instances = [...this.instances.values()];
    this.instances.clear();
    await Promise.all(instances.map((instance) => instance.dispose()));
  }

  private acquireInstance(workspaceRoot: string, signal?: AbortSignal): Promise<LspInstance> {
    const pending = this.starting.get(workspaceRoot);
    if (pending !== undefined) return pending;
    const promise = this.createInstance(workspaceRoot, signal).then((instance) => {
      if (this.disposed) {
        instance.dispose().catch(onUnexpectedError);
        throw new Error(`LSP provider "${this.id}" is disposed`);
      }
      this.instances.set(workspaceRoot, instance);
      return instance;
    });
    this.starting.set(workspaceRoot, promise);
    const clear = (): void => {
      if (this.starting.get(workspaceRoot) === promise) {
        this.starting.delete(workspaceRoot);
      }
    };
    promise.then(clear, clear);
    return promise;
  }

  private async createInstance(workspaceRoot: string, signal?: AbortSignal): Promise<LspInstance> {
    return LspInstance.create(
      this.config,
      this.processRunner,
      this.hostFs,
      workspaceRoot,
      signal,
      (detail) =>
        onUnexpectedError(
          new Error2(
            ErrorCodes.LSP_MALFORMED_RESPONSE,
            `LSP server "${this.id}" sent a malformed frame: ${detail}`,
          ),
        ),
    );
  }
}

export class LspStdioProviderService extends Service {
  constructor(
    @IConfigService config: IConfigService,
    @ILspService lsp: ILspService,
    @ISessionProcessRunner processRunner: ISessionProcessRunner,
    @IHostFileSystem hostFs: IHostFileSystem,
  ) {
    super();
    const servers = config.get<LspConfig | undefined>(LSP_SECTION)?.servers;
    if (servers === undefined) return;
    for (const [id, serverConfig] of Object.entries(servers)) {
      const provider = new LspStdioProvider(id, serverConfig, processRunner, hostFs);
      this._register(lsp.registerProvider(provider));
      this._register(
        toDisposable(() => {
          provider.dispose().catch(onUnexpectedError);
        }),
      );
    }
  }
}

export const ILspStdioProviderService: ServiceIdentifier<LspStdioProviderService> =
  createDecorator<LspStdioProviderService>('lspStdioProviderService');

function normalizeWorkspaceKey(workspaceRoot: string): string {
  return normalize(workspaceRoot);
}

function matchesWorkspaceRoot(candidate: string, target: string): boolean {
  if (candidate === target) return true;
  const rel = relative(target, candidate);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function isRecoverableTransportError(error: unknown): boolean {
  return error instanceof LspTransportClosedError;
}
