import { existsSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'pathe';
import type { EnvironmentPath } from '#/environment/environment';

import { BugIndicatingError } from '#/errors';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import type { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ExternalFileBody, FileBody } from '@moonshot-ai/core/tool/output-store';
import type { ToolOutput } from '@moonshot-ai/core/tool/types';

const VALID_TASK_ID: RegExp = /^[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-z]{8}$/;

const TASKS_SCOPE = 'tasks';
const OUTPUT_LOG_KEY = 'output.log';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface AgentTaskPersistenceRoot {
  readonly dir: string;
  readonly scope: string;
}

export interface AgentTaskSpillTarget {
  readonly fs: IHostFileSystem;
  readonly dir: string;
  readonly path?: Pick<EnvironmentPath, 'join'>;
}

export interface AgentTaskStoredOutputSnapshot {
  readonly outputPath: string;
  readonly outputSizeBytes: number;
  readonly previewBytes: number;
  readonly truncated: boolean;
  readonly preview: string;
}

interface TaskOutputData {
  readonly root: AgentTaskPersistenceRoot;
  readonly data: Uint8Array;
}

function validateTaskId(taskId: string): void {
  if (!VALID_TASK_ID.test(taskId)) {
    throw new BugIndicatingError(`Invalid task id: "${taskId}"`);
  }
}

export function isTaskOutputFilePath(path: string, agentDir: string, pathApi: Pick<EnvironmentPath, 'isAbsolute' | 'relative'>): boolean {
  if (!pathApi.isAbsolute(path) || path.includes('\0')) return false;
  const parts = pathApi.relative(agentDir, path).replaceAll('\\', '/').split('/');
  return parts.length === 3 && parts[0] === TASKS_SCOPE && VALID_TASK_ID.test(parts[1]!) && parts[2] === OUTPUT_LOG_KEY;
}

export class AgentTaskPersistence {
  private readonly mirrors = new WeakMap<IHostFileSystem, Map<string, { readonly scope: string; readonly size: number }>>();
  private readonly bodies = new Map<string, FileBody>();
  private readonly outputs = new Map<string, ToolOutput>();
  private readonly outputTails = new Map<string, Promise<unknown>>();

  constructor(
    private readonly agentDir: string,
    private readonly agentScope: string,
    private readonly bytes: IFileSystemStorageService,
    private readonly fallbackRoot?: AgentTaskPersistenceRoot,
    private readonly spillTarget?: () => AgentTaskSpillTarget | undefined,
  ) {}

  private primaryRoot(): AgentTaskPersistenceRoot {
    return { dir: this.agentDir, scope: this.agentScope };
  }

  private taskOutputScope(
    taskId: string,
    root: AgentTaskPersistenceRoot = this.primaryRoot(),
  ): string {
    validateTaskId(taskId);
    return `${root.scope}/${TASKS_SCOPE}/${taskId}`;
  }

  private taskOutputFileAt(taskId: string, root: AgentTaskPersistenceRoot): string {
    validateTaskId(taskId);
    return join(root.dir, TASKS_SCOPE, taskId, OUTPUT_LOG_KEY);
  }

  private taskOutputPhysicalFile(taskId: string): string {
    return this.bytes.pathFor?.(this.taskOutputScope(taskId), OUTPUT_LOG_KEY) ??
      this.taskOutputFileAt(taskId, this.primaryRoot());
  }

  private async outputPathFor(taskId: string, output: TaskOutputData): Promise<string> {
    const target = this.spillTarget?.();
    if (target !== undefined && await this.mirrorOutput(taskId, output, target)) {
      return (target.path?.join ?? join)(target.dir, `${taskId}.log`);
    }
    return this.taskOutputFileAt(taskId, output.root);
  }

  private async mirrorOutput(taskId: string, output: TaskOutputData, target: AgentTaskSpillTarget): Promise<boolean> {
    const mirrors = this.mirrors.get(target.fs) ?? new Map<string, { readonly scope: string; readonly size: number }>();
    this.mirrors.set(target.fs, mirrors);
    const path = (target.path?.join ?? join)(target.dir, `${taskId}.log`);
    const mirrored = mirrors.get(path);
    if (mirrored?.scope === output.root.scope && mirrored.size === output.data.byteLength) return true;
    try {
      await target.fs.mkdir(target.dir, { recursive: true });
      await target.fs.writeText(path, textDecoder.decode(output.data));
      mirrors.set(path, { scope: output.root.scope, size: output.data.byteLength });
      return true;
    } catch {
      mirrors.delete(path);
      return false;
    }
  }

  private serializeOutput<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    validateTaskId(taskId);
    const run = (this.outputTails.get(taskId) ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.outputTails.set(taskId, run);
    return run.finally(() => {
      if (this.outputTails.get(taskId) === run) this.outputTails.delete(taskId);
    });
  }

  taskOutputFile(taskId: string): string {
    return this.taskOutputFileAt(taskId, this.primaryRoot());
  }

  taskOutputPhysicalPath(taskId: string): string {
    return this.taskOutputPhysicalFile(taskId);
  }

  open(taskId: string): ToolOutput {
    const current = this.outputs.get(taskId);
    if (current !== undefined && current.closed !== true) return current;
    const body = this.bodies.get(taskId) ?? new FileBody(this.taskOutputPhysicalFile(taskId), 0o700);
    this.bodies.set(taskId, body);
    const output = body.open();
    this.outputs.set(taskId, output);
    return output;
  }

  openExternalFile(taskId: string): ToolOutput {
    validateTaskId(taskId);
    if (!(this.bodies.get(taskId) instanceof ExternalFileBody)) {
      this.bodies.set(taskId, new ExternalFileBody(this.taskOutputPhysicalFile(taskId), 0o700));
      this.outputs.delete(taskId);
    }
    return this.open(taskId);
  }

  async appendTaskOutput(taskId: string, chunk: string): Promise<void> {
    if (chunk.length === 0) return;
    await this.serializeOutput(taskId, async () => {
      const previousSize = await this.taskOutputSizeBytes(taskId);
      const output = this.open(taskId);
      if (output.append(chunk) === undefined) {
        throw new Error(output.error() ?? `Unable to append task output: ${taskId}`);
      }
      await output.flush();
      const size = output.preview(0).totalBytes;
      const target = this.spillTarget?.();
      if (target === undefined) return;
      const path = (target.path?.join ?? join)(target.dir, `${taskId}.log`);
      const mirrors = this.mirrors.get(target.fs);
      const mirrored = mirrors?.get(path);
      if (mirrored?.scope === this.agentScope && mirrored.size === previousSize) {
        try {
          await target.fs.appendText(path, chunk);
          mirrors!.set(path, { scope: this.agentScope, size });
        } catch {
          mirrors!.delete(path);
        }
        return;
      }
      const persisted = await this.readTaskOutputData(taskId);
      if (persisted !== undefined) await this.mirrorOutput(taskId, persisted, target);
    });
  }

  async writeTaskOutput(taskId: string, text: string): Promise<string> {
    return this.serializeOutput(taskId, async () => {
      await this.bytes.write(this.taskOutputScope(taskId), OUTPUT_LOG_KEY, textEncoder.encode(text), { atomic: true });
      return this.taskOutputFileAt(taskId, this.primaryRoot());
    });
  }

  async taskOutputSizeBytes(taskId: string): Promise<number> {
    await this.flushTaskOutput(taskId);
    if (existsSync(this.taskOutputPhysicalFile(taskId))) {
      const size = await this.physicalFileSize(taskId);
      if (size !== undefined) return size;
    }
    const output = await this.readTaskOutputData(taskId);
    return output?.data.byteLength ?? 0;
  }

  async taskOutputExists(taskId: string): Promise<boolean> {
    return (await this.readTaskOutputData(taskId)) !== undefined;
  }

  async readTaskOutputBytes(taskId: string, offset: number, maxBytes: number): Promise<string> {
    const start = Math.max(0, Math.trunc(offset));
    const limit = Math.max(0, Math.trunc(maxBytes));
    validateTaskId(taskId);
    if (limit === 0) return '';
    await this.flushTaskOutput(taskId);
    const slice = await this.readPhysicalSlice(taskId, start, limit);
    if (slice !== undefined) return textDecoder.decode(slice.data);
    const output = await this.readTaskOutputData(taskId);
    if (output === undefined || start >= output.data.byteLength) return '';
    const end = Math.min(output.data.byteLength, start + limit);
    return textDecoder.decode(output.data.subarray(start, end));
  }

  async readTaskOutputTail(
    taskId: string,
    maxBytes: number,
  ): Promise<{ readonly offset: number; readonly data: Uint8Array } | undefined> {
    await this.flushTaskOutput(taskId);
    const limit = Math.max(0, Math.trunc(maxBytes));
    const file = await open(this.taskOutputPhysicalFile(taskId), 'r').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (file !== undefined) {
      try {
        const { size } = await file.stat();
        const offset = Math.max(0, size - limit);
        if (offset === size) return { offset, data: new Uint8Array() };
        const data = Buffer.alloc(size - offset);
        const { bytesRead } = await file.read(data, 0, data.byteLength, offset);
        return { offset, data: data.subarray(0, bytesRead) };
      } finally {
        await file.close();
      }
    }
    const root = this.fallbackRoot;
    if (root === undefined) return undefined;
    const scope = this.taskOutputScope(taskId, root);
    const size = await this.bytes.size(scope, OUTPUT_LOG_KEY);
    if (size === undefined) return undefined;
    const offset = Math.max(0, size - limit);
    if (offset === size) return { offset, data: new Uint8Array() };
    const parts: Uint8Array[] = [];
    for await (const part of this.bytes.readStream(scope, OUTPUT_LOG_KEY, { start: offset, end: size - 1 })) {
      parts.push(part);
    }
    return { offset, data: Buffer.concat(parts) };
  }

  async readTaskOutputSnapshot(
    taskId: string,
    maxPreviewBytes: number,
  ): Promise<AgentTaskStoredOutputSnapshot | undefined> {
    return this.serializeOutput(taskId, async () => {
      await this.flushTaskOutput(taskId);
      const previewLimit = Math.max(0, Math.trunc(maxPreviewBytes));
      if (existsSync(this.taskOutputPhysicalFile(taskId)) && this.spillTarget?.() === undefined) {
        const size = await this.physicalFileSize(taskId);
        if (size !== undefined) {
          const previewOffset = Math.max(0, size - previewLimit);
          const slice = await this.readPhysicalSlice(taskId, previewOffset, previewLimit);
          const data = slice?.data ?? new Uint8Array();
          return {
            outputPath: this.taskOutputFileAt(taskId, this.primaryRoot()),
            outputSizeBytes: size,
            previewBytes: data.byteLength,
            truncated: previewOffset > 0,
            preview: textDecoder.decode(data),
          };
        }
      }
      const output = await this.readTaskOutputData(taskId);
      if (output === undefined) return undefined;
      const previewBytes = Math.min(previewLimit, output.data.byteLength);
      const previewOffset = output.data.byteLength - previewBytes;
      return {
        outputPath: await this.outputPathFor(taskId, output),
        outputSizeBytes: output.data.byteLength,
        previewBytes,
        truncated: previewOffset > 0,
        preview: textDecoder.decode(output.data.subarray(previewOffset)),
      };
    });
  }

  private async flushTaskOutput(taskId: string): Promise<void> {
    const output = this.outputs.get(taskId);
    if (output !== undefined && output.error() !== 'Tool output is closed') await output.flush();
  }

  private async physicalFileSize(taskId: string): Promise<number | undefined> {
    try {
      return (await stat(this.taskOutputPhysicalFile(taskId))).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async readPhysicalSlice(
    taskId: string,
    offset: number,
    maxBytes: number,
  ): Promise<{ readonly totalBytes: number; readonly offset: number; readonly data: Uint8Array } | undefined> {
    const file = await open(this.taskOutputPhysicalFile(taskId), 'r').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (file === undefined) return undefined;
    try {
      const { size } = await file.stat();
      const start = Math.min(size, Math.max(0, Math.trunc(offset)));
      const end = Math.min(size, start + Math.max(0, Math.trunc(maxBytes)));
      if (end <= start) return { totalBytes: size, offset: start, data: new Uint8Array() };
      const data = Buffer.alloc(end - start);
      const { bytesRead } = await file.read(data, 0, data.byteLength, start);
      return { totalBytes: size, offset: start, data: data.subarray(0, bytesRead) };
    } finally {
      await file.close();
    }
  }

  private async readTaskOutputData(taskId: string): Promise<TaskOutputData | undefined> {
    await this.flushTaskOutput(taskId);
    const primaryRoot = this.primaryRoot();
    if (existsSync(this.taskOutputPhysicalFile(taskId))) {
      const output = this.open(taskId);
      const totalBytes = output.preview(0).totalBytes;
      return { root: primaryRoot, data: textEncoder.encode(await output.read(0, totalBytes)) };
    }
    const fallbackRoot = this.fallbackRoot;
    if (fallbackRoot === undefined) return undefined;
    const fallback = await this.bytes.read(
      this.taskOutputScope(taskId, fallbackRoot),
      OUTPUT_LOG_KEY,
    );
    return fallback === undefined ? undefined : { root: fallbackRoot, data: fallback };
  }
}
