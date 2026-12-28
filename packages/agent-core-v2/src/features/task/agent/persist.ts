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

const MAX_RECENT_FAILURES = 64;
const MAX_ERROR_CHARS = 1024;
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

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

interface OutputReader {
  readonly startOffset: number | (() => number | undefined);
  readonly listener: (chunk: string, offset: number) => void;
  dispose?: () => void;
}

interface ActiveOutput {
  body?: FileBody;
  writer?: ToolOutput;
  readers?: Set<OutputReader>;
}

function attachReader(body: FileBody, reader: OutputReader): void {
  const { startOffset, listener } = reader;
  if (body instanceof ExternalFileBody) {
    reader.dispose = body.follow(startOffset, listener);
    return;
  }
  const start = typeof startOffset === 'number' ? Math.max(0, Math.trunc(startOffset)) : 0;
  reader.dispose = body.onAppend((chunk, offset) => {
    if (offset >= start) {
      listener(chunk, offset);
      return;
    }
    const bytes = Buffer.from(chunk);
    if (offset + bytes.length > start) listener(bytes.subarray(start - offset).toString('utf8'), start);
  });
}

export class AgentTaskPersistence {
  private readonly active = new Map<string, ActiveOutput>();
  private readonly failures = new Map<string, string>();
  private readonly lastMirror = new WeakMap<IHostFileSystem, { path: string; scope: string; size: number }>();
  private readonly outputTails = new Map<string, Promise<unknown>>();

  constructor(
    private readonly agentDir: string,
    private readonly agentScope: string,
    private readonly bytes: IFileSystemStorageService,
    private readonly fallbackRoot?: AgentTaskPersistenceRoot,
    private readonly spillTarget?: () => AgentTaskSpillTarget | undefined,
  ) {}

  memoryStats() {
    let bodies = 0;
    let handles = 0;
    let writers = 0;
    let readers = 0;
    for (const entry of this.active.values()) {
      if (entry.body) bodies++;
      if (entry.writer) {
        handles++;
        if (!entry.writer.closed) writers++;
      }
      readers += entry.readers?.size ?? 0;
    }
    return { bodies, handles, writers, readers, queues: this.outputTails.size };
  }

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
    const path = (target.path?.join ?? join)(target.dir, `${taskId}.log`);
    const previous = this.lastMirror.get(target.fs);
    const scope = output.root.scope;
    const size = output.data.byteLength;
    if (previous?.path === path && previous.scope === scope && previous.size === size) return true;
    try {
      await target.fs.mkdir(target.dir, { recursive: true });
      await target.fs.writeText(path, textDecoder.decode(output.data));
      this.lastMirror.set(target.fs, { path, scope, size });
      return true;
    } catch {
      this.lastMirror.delete(target.fs);
      return false;
    }
  }

  private serializeOutput<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    validateTaskId(taskId);
    const run = (this.outputTails.get(taskId) ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.outputTails.set(taskId, run);
    return run.finally(() => {
      if (this.outputTails.get(taskId) !== run) return;
      this.outputTails.delete(taskId);
      const entry = this.active.get(taskId);
      if (entry) this.releaseIdle(taskId, entry);
    });
  }

  taskOutputFile(taskId: string): string {
    return this.taskOutputFileAt(taskId, this.primaryRoot());
  }

  taskOutputPhysicalPath(taskId: string): string {
    return this.taskOutputPhysicalFile(taskId);
  }

  private entry(taskId: string): ActiveOutput {
    validateTaskId(taskId);
    let entry = this.active.get(taskId);
    if (entry === undefined) {
      entry = {};
      this.active.set(taskId, entry);
    }
    return entry;
  }

  private releaseIdle(taskId: string, entry: ActiveOutput): void {
    if (entry.writer || entry.readers?.size || this.outputTails.has(taskId)) return;
    if (this.active.get(taskId) === entry) this.active.delete(taskId);
  }

  followTaskOutput(
    taskId: string,
    startOffset: number | (() => number | undefined),
    listener: (chunk: string, offset: number) => void,
  ): () => void {
    const entry = this.entry(taskId);
    const reader: OutputReader = { startOffset, listener };
    const readers = entry.readers ??= new Set();
    if (entry.writer && entry.body) attachReader(entry.body, reader);
    readers.add(reader);
    return () => {
      if (!readers.delete(reader)) return;
      reader.dispose?.();
      this.releaseIdle(taskId, entry);
    };
  }

  open(taskId: string): ToolOutput {
    return this.openWriter(taskId, false);
  }

  openExternalFile(taskId: string): ToolOutput {
    return this.openWriter(taskId, true);
  }

  private openWriter(taskId: string, external: boolean): ToolOutput {
    const entry = this.entry(taskId);
    const current = entry.writer;
    if (current && !current.closed) return current;
    const Body = external ? ExternalFileBody : FileBody;
    const body = !external && entry.body && !(entry.body instanceof ExternalFileBody)
      ? entry.body
      : new Body(this.taskOutputPhysicalFile(taskId), 0o700);
    const writer = body.open();
    if (!external) writer.onAppend = listener => this.followTaskOutput(taskId, 0, listener);
    entry.body = body;
    entry.writer = writer;
    for (const reader of entry.readers ?? []) {
      reader.dispose?.();
      attachReader(body, reader);
    }
    const close = writer.close.bind(writer);
    let closing: Promise<void> | undefined;
    writer.close = () => closing ??= close().finally(() => {
      if (entry.writer !== writer) return;
      entry.writer = undefined;
      entry.body = undefined;
      if (!(body instanceof ExternalFileBody)) {
        for (const reader of entry.readers ?? []) {
          reader.dispose?.();
          reader.dispose = undefined;
        }
      }
      this.failures.delete(taskId);
      const error = body.error();
      if (error !== undefined) {
        this.failures.set(taskId, error.slice(0, MAX_ERROR_CHARS));
        if (this.failures.size > MAX_RECENT_FAILURES) this.failures.delete(this.failures.keys().next().value!);
      }
      this.releaseIdle(taskId, entry);
    });
    return writer;
  }

  async appendTaskOutput(taskId: string, chunk: string): Promise<void> {
    if (chunk.length === 0) return;
    await this.serializeOutput(taskId, async () => {
      const current = this.active.get(taskId)?.writer;
      const output = this.open(taskId);
      let offset: number | undefined;
      try {
        offset = output.append(chunk);
        if (offset === undefined) {
          throw new Error(output.error() ?? `Unable to append task output: ${taskId}`);
        }
        if (output === current) await output.flush();
      } finally {
        if (output !== current) await output.close();
      }
      const target = this.spillTarget?.();
      if (target === undefined) return;
      const path = (target.path?.join ?? join)(target.dir, `${taskId}.log`);
      const previous = this.lastMirror.get(target.fs);
      if (previous?.path === path && previous.scope === this.agentScope && previous.size === offset) {
        try {
          await target.fs.appendText(path, chunk);
          this.lastMirror.set(target.fs, { path, scope: this.agentScope, size: offset + Buffer.byteLength(chunk) });
        } catch {
          this.lastMirror.delete(target.fs);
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

  private async storedSize(taskId: string): Promise<number | undefined> {
    await this.flushTaskOutput(taskId);
    const size = await this.physicalFileSize(taskId);
    if (size !== undefined || this.fallbackRoot === undefined) return size;
    return this.bytes.size(this.taskOutputScope(taskId, this.fallbackRoot), OUTPUT_LOG_KEY);
  }

  async taskOutputSizeBytes(taskId: string): Promise<number> {
    return (await this.storedSize(taskId)) ?? 0;
  }

  async taskOutputExists(taskId: string): Promise<boolean> {
    return (await this.storedSize(taskId)) !== undefined;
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
    const writer = this.active.get(taskId)?.writer;
    if (writer) return writer.flush();
    const failure = this.failures.get(taskId);
    if (failure !== undefined) throw new Error(failure);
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
    const slice = await this.readPhysicalSlice(taskId, 0, Number.MAX_SAFE_INTEGER);
    if (slice) return { root: this.primaryRoot(), data: slice.data };
    const fallbackRoot = this.fallbackRoot;
    if (fallbackRoot === undefined) return undefined;
    const fallback = await this.bytes.read(
      this.taskOutputScope(taskId, fallbackRoot),
      OUTPUT_LOG_KEY,
    );
    return fallback === undefined ? undefined : { root: fallbackRoot, data: fallback };
  }
}
