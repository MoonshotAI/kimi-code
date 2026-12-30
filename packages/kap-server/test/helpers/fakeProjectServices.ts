import { readdir, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

import {
  IProjectStoreService,
  ISessionMessagingService,
  ISessionThreadsService,
  getLiveSessionById,
  inferMimeType,
  type AddProjectContextItemInput,
  type AddUploadedProjectFileInput,
  type ConfigureProjectThreadInput,
  type CreateProjectInput,
  type CreateProjectThreadInput,
  type KimiProjectMeta,
  type ProjectActivity,
  type PendingProjectMessage,
  type ProjectFileEntry,
  type ProjectFolderEntry,
  type ProjectRoleEntry,
  type ProjectThreadCounts,
  type ProjectThreadRecord,
  type ProjectUsage,
  type ResolvedProjectFileContent,
  type RoleFieldChange,
  type UpdateProjectInput,
  type WriteProjectRoleInput,
  type WriteProjectRoleResult,
} from '@moonshot-ai/agent-core-v2';
import { onTestFinished, vi } from 'vitest';

import type { RunningServer } from '../../src/start';

const AT = Date.UTC(2026, 0, 1);

export function projectMeta(patch: Partial<KimiProjectMeta> & Pick<KimiProjectMeta, 'id'>): KimiProjectMeta {
  const listOf = (model: string | undefined) => (model === undefined ? [] : [{ model }]);
  return {
    version: 2,
    name: patch.id,
    description: '',
    coordinatorModels: listOf(patch.coordinatorModel),
    defaultThreadModels: listOf(patch.defaultThreadModel),
    files: [],
    createdAt: AT,
    updatedAt: AT,
    ...patch,
  };
}

export function projectFile(patch: Partial<ProjectFileEntry> & Pick<ProjectFileEntry, 'id'>): ProjectFileEntry {
  return { kind: 'file', name: patch.id, path: `/files/${patch.id}`, createdAt: AT, updatedAt: AT, ...patch };
}

export function projectRole(patch: Partial<ProjectRoleEntry> & Pick<ProjectRoleEntry, 'id'>): ProjectRoleEntry {
  return { name: patch.id, file: `${patch.id}.md`, description: '', models: [], prompt: 'Work.', raw: 'Work.', updatedAt: AT, ...patch };
}

export function projectThread(patch: Partial<ProjectThreadRecord> & Pick<ProjectThreadRecord, 'id'>): ProjectThreadRecord {
  return { title: patch.id, brief: 'Do it.', status: 'idle', createdAt: AT, updatedAt: AT, ...patch };
}

export const NO_COUNTS: ProjectThreadCounts = { waitingOnYou: 0, working: 0, queued: 0, idle: 0, done: 0, failed: 0, stopped: 0, interrupted: 0 };

export class FakeProjectStore {
  metas: KimiProjectMeta[] = [];
  roles: ProjectRoleEntry[] = [];
  roleChanges: readonly RoleFieldChange[] = [];
  counts: ProjectThreadCounts = NO_COUNTS;
  usageReport: ProjectUsage | undefined;
  readonly created: CreateProjectInput[] = [];
  readonly updates: UpdateProjectInput[] = [];
  readonly roleWrites: { roleId: string | undefined; input: WriteProjectRoleInput }[] = [];
  readonly deletedRoles: string[] = [];
  readonly uploads: AddUploadedProjectFileInput[] = [];
  readonly fileUpdates: unknown[] = [];

  async list(): Promise<readonly KimiProjectMeta[]> {
    return this.metas;
  }

  async get(projectId: string): Promise<KimiProjectMeta | undefined> {
    return this.metas.find((meta) => meta.id === projectId);
  }

  async update(projectId: string, patch: UpdateProjectInput): Promise<KimiProjectMeta> {
    this.updates.push(patch);
    return (await this.get(projectId))!;
  }

  async listRoles(_projectId: string): Promise<readonly ProjectRoleEntry[]> {
    return this.roles;
  }

  async writeRole(
    _projectId: string,
    roleId: string | undefined,
    input: WriteProjectRoleInput,
  ): Promise<WriteProjectRoleResult> {
    this.roleWrites.push({ roleId, input });
    const existing = this.roles.find((role) => role.id === roleId);
    const role = existing ?? projectRole({ id: 'made-up', name: input.name ?? 'made-up' });
    if (existing === undefined) this.roles.push(role);
    return { role, created: existing === undefined, changes: this.roleChanges };
  }

  async deleteRole(_projectId: string, roleId: string): Promise<void> {
    this.deletedRoles.push(roleId);
  }

  async addContextItem(projectId: string, input: AddProjectContextItemInput): Promise<ProjectFileEntry> {
    return this.addFile(
      projectId,
      projectFile({
        id: `ctx_${input.kind}`,
        kind: input.kind,
        name: input.name ?? input.kind,
        path: input.path ?? '',
        note: input.note,
      }),
    );
  }

  async addUploadedFile(projectId: string, input: AddUploadedProjectFileInput): Promise<ProjectFileEntry> {
    this.uploads.push(input);
    return this.addFile(
      projectId,
      projectFile({ id: 'ctx_upload', name: input.name, size: input.bytes.byteLength, note: input.note }),
    );
  }

  async relocateFile(projectId: string, fileId: string, path: string): Promise<ProjectFileEntry> {
    this.fileUpdates.push({ path });
    return this.changeFile(projectId, fileId, { path });
  }

  async updateFile(
    projectId: string,
    fileId: string,
    patch: { readonly name?: string; readonly note?: string },
  ): Promise<ProjectFileEntry> {
    this.fileUpdates.push(patch);
    return this.changeFile(projectId, fileId, patch);
  }

  async listFileEntries(projectId: string, fileId: string, subPath?: string): Promise<readonly ProjectFolderEntry[]> {
    const root = await this.fileOf(projectId, fileId);
    const folder = join(root.path, subPath ?? '');
    const names = await readdir(folder);
    const entries = await Promise.all(
      names.map(async (name): Promise<ProjectFolderEntry | undefined> => {
        const info = await stat(join(folder, name)).catch(() => undefined);
        if (info === undefined) return undefined;
        return {
          name,
          path: relative(root.path, join(folder, name)),
          isDirectory: info.isDirectory(),
          ...(info.isDirectory() ? {} : { size: info.size, mimeType: inferMimeType(name) }),
          updatedAt: Math.round(info.mtimeMs),
        };
      }),
    );
    return entries.filter((entry) => entry !== undefined).toReversed();
  }

  async resolveFilePath(projectId: string, fileId: string, subPath?: string): Promise<string> {
    return join((await this.fileOf(projectId, fileId)).path, subPath ?? '');
  }

  async revokeAuthorizedPath(projectId: string, path: string): Promise<KimiProjectMeta> {
    return this.change(projectId, (meta) => ({
      ...meta,
      authorizedPaths: meta.authorizedPaths?.filter((item) => item !== path),
    }));
  }

  async threadCounts(_projectId: string): Promise<ProjectThreadCounts> {
    return this.counts;
  }

  async activity(_projectId: string): Promise<ProjectActivity> {
    return { counts: this.counts, recentFinishes: [] };
  }

  async usage(_projectId: string): Promise<ProjectUsage> {
    return this.usageReport!;
  }

  private async fileOf(projectId: string, fileId: string): Promise<ProjectFileEntry> {
    return (await this.get(projectId))!.files.find((file) => file.id === fileId)!;
  }

  private async addFile(projectId: string, entry: ProjectFileEntry): Promise<ProjectFileEntry> {
    this.change(projectId, (meta) => ({ ...meta, files: [...meta.files, entry] }));
    return entry;
  }

  private changeFile(projectId: string, fileId: string, patch: Partial<ProjectFileEntry>): ProjectFileEntry {
    const updated = this.change(projectId, (meta) => ({
      ...meta,
      files: meta.files.map((file) => (file.id === fileId ? { ...file, ...patch } : file)),
    }));
    return updated.files.find((file) => file.id === fileId)!;
  }

  private change(projectId: string, apply: (meta: KimiProjectMeta) => KimiProjectMeta): KimiProjectMeta {
    this.metas = this.metas.map((meta) => (meta.id === projectId ? apply(meta) : meta));
    return this.metas.find((meta) => meta.id === projectId)!;
  }
}

export class FakeSessionThreads {
  records: ProjectThreadRecord[] = [];
  coordinatorWaits = false;
  readonly calls: { method: string; args: unknown[] }[] = [];

  async list(): Promise<readonly ProjectThreadRecord[]> {
    return this.records;
  }

  async get(threadId: string): Promise<ProjectThreadRecord | undefined> {
    return this.records.find((record) => record.id === threadId);
  }

  retryCoordinator(): boolean {
    const waited = this.coordinatorWaits;
    this.coordinatorWaits = false;
    return waited;
  }

  permissionModeOf(threadId: string): 'yolo' | 'auto' {
    return this.records.find((record) => record.id === threadId)?.permissionMode ?? 'yolo';
  }

  async create(input: CreateProjectThreadInput): Promise<ProjectThreadRecord> {
    this.calls.push({ method: 'create', args: [input] });
    const record = projectThread({ id: 'thread-new', title: input.title });
    this.records.push(record);
    return record;
  }

  configure(threadId: string, patch: ConfigureProjectThreadInput): Promise<ProjectThreadRecord> {
    return this.record('configure', threadId, patch);
  }

  stop(threadId: string, options: unknown): Promise<ProjectThreadRecord> {
    return this.record('stop', threadId, options);
  }

  retry(threadId: string): Promise<ProjectThreadRecord> {
    return this.record('retry', threadId);
  }

  async setBrowserState(threadId: string, state: unknown): Promise<void> {
    await this.record('setBrowserState', threadId, state);
  }

  async continueInterrupted(threadIds?: readonly string[]): Promise<readonly ProjectThreadRecord[]> {
    this.calls.push({ method: 'continueInterrupted', args: [threadIds] });
    return this.records.filter((record) => threadIds?.includes(record.id) ?? record.status === 'interrupted');
  }

  async delete(threadId: string): Promise<void> {
    this.calls.push({ method: 'delete', args: [threadId] });
    this.records = this.records.filter((record) => record.id !== threadId);
  }

  private async record(method: string, threadId: string, ...rest: unknown[]): Promise<ProjectThreadRecord> {
    this.calls.push({ method, args: [threadId, ...rest] });
    return (await this.get(threadId))!;
  }
}

export class FakeSessionMessaging {
  pending: PendingProjectMessage[] = [];
  sendNowError: Error | undefined;
  readonly sentNow: string[] = [];

  listPendingMessages(): readonly PendingProjectMessage[] {
    return this.pending;
  }

  async sendNow(messageId: string): Promise<void> {
    if (this.sendNowError !== undefined) throw this.sendNowError;
    this.sentNow.push(messageId);
  }
}

export function useFakeProjectStore(server: RunningServer): FakeProjectStore {
  return replaceMethods(server.core.accessor.get(IProjectStoreService), new FakeProjectStore(), [
    'list',
    'get',
    'update',
    'listRoles',
    'writeRole',
    'deleteRole',
    'addContextItem',
    'addUploadedFile',
    'relocateFile',
    'updateFile',
    'listFileEntries',
    'resolveFilePath',
    'revokeAuthorizedPath',
    'threadCounts',
    'activity',
    'usage',
  ]);
}

export function useFileContent(server: RunningServer, content: ResolvedProjectFileContent): void {
  const spy = vi
    .spyOn(server.core.accessor.get(IProjectStoreService), 'resolveFileContent')
    .mockResolvedValue(content);
  onTestFinished(() => {
    spy.mockRestore();
  });
}

export function useFakeSessionThreads(server: RunningServer, sessionId: string): FakeSessionThreads {
  const session = getLiveSessionById(server.core.accessor, sessionId)!;
  return replaceMethods(session.accessor.get(ISessionThreadsService), new FakeSessionThreads(), [
    'list',
    'get',
    'permissionModeOf',
    'create',
    'configure',
    'stop',
    'retry',
    'retryCoordinator',
    'setBrowserState',
    'continueInterrupted',
    'delete',
  ]);
}

export function useFakeSessionMessaging(server: RunningServer, sessionId: string): FakeSessionMessaging {
  const session = getLiveSessionById(server.core.accessor, sessionId)!;
  return replaceMethods(session.accessor.get(ISessionMessagingService), new FakeSessionMessaging(), [
    'listPendingMessages',
    'sendNow',
  ]);
}

function replaceMethods<T extends object>(service: object, fake: T, methods: readonly (keyof T & string)[]): T {
  const target = service as Record<string, unknown>;
  for (const method of methods) {
    const own = Object.getOwnPropertyDescriptor(target, method);
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => Reflect.apply(fake[method] as (...input: unknown[]) => unknown, fake, args),
    });
    onTestFinished(() => {
      if (own === undefined) delete target[method];
      else Object.defineProperty(target, method, own);
    });
  }
  return fake;
}
