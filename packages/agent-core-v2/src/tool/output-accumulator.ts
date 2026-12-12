import { sliceOnCodePointBoundary } from '#/_base/text/code-points';
import type { ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  failedToolReturn,
  textToolReturn,
  type AgentToolResultFields,
} from '#/agent/toolExecutor/toolPrepared';
import {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS,
  type ExecutableToolErrorResult,
  type ExecutableToolSuccessResult,
  type ToolResultSpill,
} from './toolContract';

export type ToolOutputAccumulatorResult = (
  | ExecutableToolErrorResult
  | ExecutableToolSuccessResult
) & {
  readonly output: string;
  readonly brief?: string;
};

export class ToolOutputAccumulator {
  private readonly buffer: string[] = [];
  private retainedChars = 0;
  private totalCharsValue = 0;
  private saturated = false;

  get nChars(): number {
    return this.retainedChars;
  }

  get totalChars(): number {
    return this.totalCharsValue;
  }

  write(text: string): void {
    this.totalCharsValue += text.length;
    if (this.saturated) return;
    const remainingRetention = DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS - this.retainedChars;
    const kept =
      text.length <= remainingRetention
        ? text
        : sliceOnCodePointBoundary(text, remainingRetention);
    if (kept.length !== text.length) this.saturated = true;
    this.buffer.push(kept);
    this.retainedChars += kept.length;
  }

  ok(message = '', options: { readonly brief?: string } = {}): ToolOutputAccumulatorResult {
    let finalMessage = message;
    if (finalMessage.length > 0 && !finalMessage.endsWith('.')) {
      finalMessage += '.';
    }
    const output = this.buffer.join('');
    return {
      isError: false,
      output: output.length === 0 ? finalMessage : output,
      brief: options.brief,
      spill: this.completionSpill(finalMessage),
    };
  }

  error(
    message: string,
    options: { readonly brief?: string } = {},
  ): ToolOutputAccumulatorResult {
    const output = this.buffer.join('');
    return {
      isError: true,
      output:
        message.length === 0
          ? output
          : output.length === 0
            ? message
            : output.endsWith('\n')
              ? `${output}${message}`
              : `${output}\n${message}`,
      brief: options.brief,
      spill: this.retentionSpill(message),
    };
  }

  toToolReturn(
    ctx: { set(fields: Partial<AgentToolResultFields>): void },
    message = '',
    options: { readonly brief?: string } = {},
  ): ToolReturn {
    const result = this.ok(message, options);
    ctx.set({
      isError: false,
      ...(result.brief === undefined ? {} : { brief: result.brief }),
      ...(result.spill === undefined ? {} : { spill: result.spill }),
    });
    return textToolReturn(result.output);
  }

  toErrorToolReturn(
    ctx: { set(fields: Partial<AgentToolResultFields>): void },
    message: string,
    options: { readonly brief?: string } = {},
  ): ToolReturn {
    const result = this.error(message, options);
    ctx.set({
      ...(result.brief === undefined ? {} : { brief: result.brief }),
      ...(result.spill === undefined ? {} : { spill: result.spill }),
    });
    return failedToolReturn(result.output);
  }

  private retentionSpill(suffix?: string): ToolResultSpill | undefined {
    if (this.totalCharsValue <= this.retainedChars) return undefined;
    return {
      totalChars: this.totalCharsValue,
      suffix: suffix !== undefined && suffix.length > 0 ? suffix : undefined,
    };
  }

  private completionSpill(suffix: string): ToolResultSpill | undefined {
    const retentionSpill = this.retentionSpill();
    if (retentionSpill !== undefined) {
      return suffix.length > 0 ? { ...retentionSpill, suffix } : retentionSpill;
    }
    if (suffix.length === 0 || this.totalCharsValue <= DEFAULT_TOOL_RESULT_MAX_CHARS) {
      return undefined;
    }
    return { suffix };
  }
}
