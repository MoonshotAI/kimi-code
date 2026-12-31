import { Disposable } from '#/_base/di/lifecycle';
import { AsyncEmitter, type Event, type IWaitUntil } from '#/_base/event';
import { ErrorCodes, Error2 } from '#/errors';

import { editMcpServers } from './mcpJsonEdit';

export type McpJsonWriteEvent = IWaitUntil;

export interface McpJsonFileIo {
  read(): Promise<Uint8Array | undefined>;
  write(bytes: Uint8Array): Promise<void>;
  remove?(): Promise<void>;
}

export interface McpJsonFormat {
  readonly eol: '\n' | '\r\n';
  readonly indent: string;
  readonly finalNewline: boolean;
}

export interface McpJsonDocument {
  readonly text: string;
  readonly raw: Record<string, unknown>;
  readonly rawServers: Record<string, unknown>;
  readonly format: McpJsonFormat;
}

export interface McpJsonSnapshot {
  readonly bytes: Uint8Array | undefined;
  readonly document: McpJsonDocument;
}

const DEFAULT_FORMAT: McpJsonFormat = { eol: '\n', indent: '  ', finalNewline: true };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
const NO_ABORT = new AbortController().signal;

export class McpJsonFile extends Disposable {
  private readonly writeEmitter = this._register(new AsyncEmitter<McpJsonWriteEvent>());
  readonly onDidWrite: Event<McpJsonWriteEvent> = this.writeEmitter.event;
  private mutationTail: Promise<void> = Promise.resolve();
  private writePending = false;

  constructor(
    readonly path: string,
    private readonly io: McpJsonFileIo,
  ) {
    super();
  }

  mutate<T>(work: () => Promise<T>): Promise<T> {
    const tail = this.mutationTail.catch(() => undefined).then(work);
    this.mutationTail = tail.then(
      () => undefined,
      () => undefined,
    );
    return tail.then(async (result) => {
      if (!this.writePending) return result;
      this.writePending = false;
      await this.writeEmitter.fireAsyncConcurrent({}, NO_ABORT);
      return result;
    });
  }

  async read(): Promise<McpJsonDocument> {
    return (await this.readSnapshot()).document;
  }

  async readSnapshot(): Promise<McpJsonSnapshot> {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await this.io.read();
    } catch (error: unknown) {
      throw configError(`Failed to read ${this.path}: ${describeError(error)}`, error);
    }
    if (bytes === undefined) {
      return { bytes, document: { text: '', raw: {}, rawServers: {}, format: DEFAULT_FORMAT } };
    }

    const text = textDecoder.decode(bytes);
    const format = detectFormat(text);
    if (text.trim().length === 0) {
      return { bytes, document: { text, raw: {}, rawServers: {}, format } };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error: unknown) {
      throw configError(`Invalid JSON in ${this.path}: ${describeError(error)}`, error);
    }
    if (!isRecord(parsed)) {
      throw configError(`Invalid MCP config in ${this.path}: expected a JSON object`);
    }
    const rawServersValue = parsed['mcpServers'];
    if (rawServersValue !== undefined && !isRecord(rawServersValue)) {
      throw configError(`Invalid MCP config in ${this.path}: "mcpServers" must be an object`);
    }
    return { bytes, document: { text, raw: parsed, rawServers: rawServersValue ?? {}, format } };
  }

  async restore(snapshot: McpJsonSnapshot): Promise<void> {
    if (snapshot.bytes === undefined) await this.io.remove?.();
    else await this.io.write(snapshot.bytes);
    this.writePending = false;
  }

  async write(document: McpJsonDocument, rawServers: Record<string, unknown>): Promise<void> {
    const text =
      (document.text.trim().length === 0
        ? undefined
        : editMcpServers(document.text, document.rawServers, rawServers, document.format)) ??
      serialize({ ...document.raw, mcpServers: rawServers }, document.format);
    await this.io.write(textEncoder.encode(text));
    this.writePending = true;
  }
}

function serialize(value: Record<string, unknown>, format: McpJsonFormat): string {
  const json = JSON.stringify(value, null, format.indent);
  return `${format.eol === '\n' ? json : json.replaceAll('\n', format.eol)}${format.finalNewline ? format.eol : ''}`;
}

function detectFormat(text: string): McpJsonFormat {
  if (text.trim().length === 0) return DEFAULT_FORMAT;
  return {
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    indent: /\n([ \t]+)\S/.exec(text)?.[1] ?? DEFAULT_FORMAT.indent,
    finalNewline: /\r?\n$/.test(text),
  };
}

function configError(message: string, cause?: unknown): Error2 {
  return new Error2(ErrorCodes.CONFIG_INVALID, message, { cause });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
