import { randomUUID } from 'node:crypto';

import { basename, join, normalize } from 'pathe';

import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { codePointBoundaryStart, sliceOnCodePointBoundary } from '#/_base/text/code-points';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { LifecycleScope } from '#/app/scopes';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import {
  renderAppendedPointer,
  renderReplacedPointer,
  renderUnpersistedPointer,
} from '#/tool/outputPointer';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS,
  type ExecutableToolResult,
} from '#/tool/toolContract';
import { AGENT_WIRE_RECORD_KEY } from '#/wire/record';
import type { ContentPart } from '#human/llm/message';

import {
  IAgentToolResultTruncationService,
  type ToolResultTruncationInput,
} from './toolResultTruncation';

const TOOL_RESULT_PREVIEW_HEAD_CHARS = 4_096;
const TOOL_RESULT_PREVIEW_TAIL_CHARS = 1_024;
const TOOL_RESULT_MAX_LINE_CHARS = 2_000;
const TRUNCATION_MARKER = '[...truncated]';

const encoder = new TextEncoder();

interface ShapedOutput {
  readonly output: ExecutableToolResult['output'];
  readonly textChars: number;
  readonly hasMedia: boolean;
}

export class ToolResultTruncationService implements IAgentToolResultTruncationService {
  declare readonly _serviceBrand: undefined;

  private readonly storageScope: string;

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IAgentScopeContext agent: IAgentScopeContext,
    @IFileSystemStorageService private readonly storage: IFileSystemStorageService,
  ) {
    this.storageScope = agent.scope('tool-results');
  }

  async truncateForModel<T extends ExecutableToolResult>(
    input: ToolResultTruncationInput<T>,
  ): Promise<T> {
    const { result } = input;
    if (result.spillExempt === true) return result;

    const rawText = persistableToolResultText(result.output);
    if (rawText.length <= DEFAULT_TOOL_RESULT_MAX_CHARS) return result;

    const { spill, ...rest } = result;
    const retainedText =
      rawText.length <= DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS
        ? rawText
        : sliceOnCodePointBoundary(rawText, DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS);
    const shapedChars = shapedCharCount(result.output, TOOL_RESULT_MAX_LINE_CHARS);
    const totalChars = spill?.totalChars ?? rawText.length;
    const suffix = spill?.suffix ?? '';

    const saved =
      spill?.outputPath !== undefined
        ? { outputPath: spill.outputPath, preservedChars: totalChars }
        : await this.saveToolResult(input.toolName, input.toolCallId, retainedText);
    if (saved === undefined) {
      const fallback = renderUnpersistedToolResult(
        input.toolName,
        input.toolCallId,
        retainedText,
        totalChars,
        DEFAULT_TOOL_RESULT_MAX_CHARS,
        suffix,
      );
      return { ...rest, output: mergeSpillPointer(result.output, fallback), truncated: true } as T;
    }

    if (shapedChars <= DEFAULT_TOOL_RESULT_MAX_CHARS) {
      const shaped = shapeOutput(result.output, TOOL_RESULT_MAX_LINE_CHARS);
      const inlineSuffix = dropInlineSuffixLines(suffix, persistableToolResultText(shaped.output));
      return {
        ...rest,
        output: appendToToolResultOutput(
          shaped.output,
          renderAppendedSpillPointer(
            saved.outputPath,
            saved.preservedChars,
            totalChars,
            inlineSuffix,
            shaped.hasMedia,
          ),
        ),
        truncated: true,
      } as T;
    }
    const pointer = renderPersistedToolResult(
      input.toolName,
      input.toolCallId,
      retainedText,
      saved.outputPath,
      saved.preservedChars,
      totalChars,
      DEFAULT_TOOL_RESULT_MAX_CHARS,
      suffix,
      hasMediaPart(result.output),
    );
    return {
      ...rest,
      output: mergeSpillPointer(result.output, pointer),
      truncated: true,
    } as T;
  }

  isSpillFilePath(path: string): boolean {
    const dir = normalize(join(this.bootstrap.homeDir, this.storageScope));
    const normalized = normalize(path);
    return normalized === dir || normalized.startsWith(`${dir}/`);
  }

  isWireJournalPath(path: string): boolean {
    const sessionsDir = normalize(join(this.bootstrap.homeDir, this.bootstrap.scope('sessions')));
    const normalized = normalize(path);
    return (
      normalized.startsWith(`${sessionsDir}/`) && basename(normalized) === AGENT_WIRE_RECORD_KEY
    );
  }

  private async saveToolResult(
    toolName: string,
    toolCallId: string,
    text: string,
  ): Promise<{ readonly outputPath: string; readonly preservedChars: number } | undefined> {
    try {
      const key = `${safeToolResultFileStem(toolName, toolCallId)}-${randomUUID()}.txt`;
      await this.storage.write(this.storageScope, key, encoder.encode(text), { atomic: true });
      return {
        outputPath: join(this.bootstrap.homeDir, this.storageScope, key),
        preservedChars: text.length,
      };
    } catch {
      return undefined;
    }
  }
}

function shapedCharCount(output: ExecutableToolResult['output'], maxLineChars: number): number {
  if (typeof output === 'string') return shapedStringChars(output, maxLineChars);
  let chars = 0;
  for (const part of output) {
    if (part.type === 'text') {
      chars += shapedStringChars(part.text, maxLineChars);
    } else if (part.type === 'think') {
      chars += part.think.length + (part.encrypted?.length ?? 0);
    }
  }
  return chars;
}

function shapedStringChars(text: string, maxLineChars: number): number {
  let chars = 0;
  let start = 0;
  let nextLf = text.indexOf('\n');
  let nextCr = text.indexOf('\r');
  while (start < text.length) {
    if (nextLf !== -1 && nextLf < start) nextLf = text.indexOf('\n', start);
    if (nextCr !== -1 && nextCr < start) nextCr = text.indexOf('\r', start);
    const breakIndex =
      nextLf === -1 ? nextCr : nextCr === -1 ? nextLf : Math.min(nextLf, nextCr);
    const terminator =
      breakIndex === -1
        ? 0
        : text.codePointAt(breakIndex) === 13 && text.codePointAt(breakIndex + 1) === 10
          ? 2
          : 1;
    const lineEnd = (breakIndex === -1 ? text.length : breakIndex) + terminator;
    const length = lineEnd - start;
    chars += length > maxLineChars ? shapeLine(text.slice(start, lineEnd), maxLineChars).length : length;
    start = lineEnd;
  }
  return chars;
}

function hasMediaPart(output: ExecutableToolResult['output']): boolean {
  if (typeof output === 'string') return false;
  return output.some((part) => part.type !== 'text' && part.type !== 'think');
}

function shapeOutput(output: ExecutableToolResult['output'], maxLineChars: number): ShapedOutput {
  if (typeof output === 'string') {
    const shaped = shapeStringPerLine(output, maxLineChars);
    return { output: shaped.text, textChars: shaped.text.length, hasMedia: false };
  }
  const out: ContentPart[] = [];
  let textChars = 0;
  let hasMedia = false;
  for (const part of output) {
    if (part.type === 'text') {
      const shaped = shapeStringPerLine(part.text, maxLineChars);
      out.push({ type: 'text', text: shaped.text });
      textChars += shaped.text.length;
      continue;
    }
    if (part.type === 'think') {
      textChars += part.think.length + (part.encrypted?.length ?? 0);
    } else {
      hasMedia = true;
    }
    out.push(part);
  }
  return { output: out, textChars, hasMedia };
}

function shapeLine(line: string, maxLineChars: number): string {
  if (line.length <= maxLineChars) return line;
  const lineBreak = /[\r\n]+$/.exec(line)?.[0] ?? '';
  const suffix = TRUNCATION_MARKER + lineBreak;
  const effectiveMaxLength = Math.max(maxLineChars, suffix.length);
  return sliceOnCodePointBoundary(line, effectiveMaxLength - suffix.length) + suffix;
}

function shapeStringPerLine(
  text: string,
  maxLineChars: number,
): { readonly text: string; readonly truncated: boolean } {
  let truncated = false;
  const lines = text.match(/[^\r\n]*(?:\r\n|[\n\r])|[^\r\n]+/g) ?? [];
  const out: string[] = [];
  for (const originalLine of lines) {
    const line = shapeLine(originalLine, maxLineChars);
    if (line !== originalLine) truncated = true;
    out.push(line);
  }
  return { text: out.join(''), truncated };
}

function persistableToolResultText(output: ExecutableToolResult['output']): string {
  if (typeof output === 'string') return output;
  let text = '';
  for (const part of output) {
    if (part.type === 'text') text += part.text;
    else if (part.type === 'think') text += part.think;
  }
  return text;
}

function mergeSpillPointer(
  output: ExecutableToolResult['output'],
  pointer: string,
): ExecutableToolResult['output'] {
  if (typeof output === 'string') return pointer;
  const mediaParts = output.filter((part) => part.type !== 'text' && part.type !== 'think');
  if (mediaParts.length === 0) return pointer;
  return [{ type: 'text', text: pointer }, ...mediaParts];
}

function renderAppendedSpillPointer(
  outputPath: string,
  preservedChars: number,
  totalChars: number,
  suffix: string,
  hasMedia: boolean,
): string {
  const pointer = renderAppendedPointer({
    path: outputPath,
    totalSize: totalChars,
    unit: 'chars',
    preserved: preservedChars,
    hasMedia,
  });
  if (suffix.length === 0) return pointer;
  return `${pointer}\n\n${suffix}`;
}

function appendToToolResultOutput(
  output: ExecutableToolResult['output'],
  note: string,
): ExecutableToolResult['output'] {
  if (typeof output === 'string') {
    return output.endsWith('\n') || output.length === 0 ? `${output}${note}` : `${output}\n${note}`;
  }
  const parts = [...output];
  const last = parts.at(-1);
  if (last !== undefined && last.type === 'text') {
    parts[parts.length - 1] = { type: 'text', text: `${last.text}\n${note}` };
  } else {
    parts.push({ type: 'text', text: note });
  }
  return parts;
}

function renderPersistedToolResult(
  toolName: string,
  toolCallId: string,
  previewText: string,
  outputPath: string,
  preservedChars: number,
  totalChars: number,
  maxChars: number,
  suffix: string,
  hasMedia: boolean,
): string {
  const lines = [
    renderReplacedPointer({
      path: outputPath,
      totalSize: totalChars,
      unit: 'chars',
      preserved: preservedChars,
      maxSize: maxChars,
      toolName,
      toolCallId,
      byteSize:
        preservedChars === previewText.length
          ? Buffer.byteLength(previewText, 'utf8')
          : undefined,
      hasMedia,
    }),
  ];
  appendPreviewLines(lines, previewText);
  if (suffix.length > 0) lines.push('', suffix);
  return lines.join('\n');
}

function renderUnpersistedToolResult(
  toolName: string,
  toolCallId: string,
  previewText: string,
  totalChars: number,
  maxChars: number,
  suffix: string,
): string {
  const lines = [
    renderUnpersistedPointer({
      totalSize: totalChars,
      unit: 'chars',
      maxSize: maxChars,
      toolName,
      toolCallId,
    }),
  ];
  appendPreviewLines(lines, previewText);
  if (suffix.length > 0) lines.push('', suffix);
  return lines.join('\n');
}

function appendPreviewLines(lines: string[], previewText: string): void {
  const head = sliceOnCodePointBoundary(previewText, TOOL_RESULT_PREVIEW_HEAD_CHARS);
  const tailStart = codePointBoundaryStart(
    previewText,
    Math.max(head.length, previewText.length - TOOL_RESULT_PREVIEW_TAIL_CHARS),
  );
  const tail = previewText.slice(tailStart);
  lines.push('', `[preview: chars [0, ${String(head.length)})]`, head);
  if (tail !== '') {
    if (tailStart > head.length) {
      lines.push('', `[elided: chars [${String(head.length)}, ${String(tailStart)})]`);
    }
    lines.push('', `[preview: chars [${String(tailStart)}, ${String(previewText.length)})]`, tail);
  }
}

function dropInlineSuffixLines(suffix: string, shapedText: string): string {
  if (suffix.length === 0) return '';
  const lines = suffix.split('\n');
  if (!lines.some((line) => line.length > 0 && shapedText.includes(line))) return suffix;
  return lines.filter((line) => line.length > 0 && !shapedText.includes(line)).join('\n');
}

function safeToolResultFileStem(toolName: string, toolCallId: string): string {
  const label = `${toolName}-${toolCallId}`
    .replaceAll(/[^a-zA-Z0-9._-]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .slice(0, 80);
  return label || 'tool-result';
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentToolResultTruncationService,
  ToolResultTruncationService,
  ScopeActivation.OnScopeCreated,
  'toolResultTruncation',
);
