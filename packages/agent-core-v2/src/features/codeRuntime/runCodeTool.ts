import { t } from '@moonshot-ai/kimi-i18n';

import { IInstantiationService } from '#/_base/di/instantiation';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IConfigService } from '#/app/config/config';
import { toInputJsonSchema } from '#/tool/input-schema';
import {
  ToolSideEffects,
  type ExecutableToolContext,
  type ExecutableToolOutput,
  type ExecutableToolResult,
  type ToolExecution,
} from '#/tool/toolContract';
import { resolveSandboxPolicy } from '#/workspace/sandbox/sandbox';
import type { ToolCall } from '#human/llm/message';

import { runCodeInSubprocess } from './codeExecutor';
import type {
  CodeToolCallRequest,
  CodeToolCallResult,
  IRunCodeTool,
} from './codeRuntime';
import { RunCodeInputSchema, type RunCodeInput } from './codeRuntime';
import DESCRIPTION from './tools/run_code/run_code.md?raw';

export class RunCodeTool implements IRunCodeTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'run_code' as const;
  readonly sideEffect = ToolSideEffects.execute;
  readonly description: string;
  readonly parameters: Record<string, unknown>;

  constructor(
    @IConfigService private readonly config: IConfigService,
    @IInstantiationService private readonly instantiation?: IInstantiationService,
  ) {
    this.description = DESCRIPTION;
    this.parameters = toInputJsonSchema(RunCodeInputSchema);
  }

  resolveExecution(args: RunCodeInput): ToolExecution {
    return {
      description: 'Running code in an isolated subprocess',
      approvalRule: this.name,
      execute: (ctx) => this.execution(args, ctx),
    };
  }

  private inputSchema(): typeof RunCodeInputSchema {
    return RunCodeInputSchema;
  }

  private async execution(
    args: RunCodeInput,
    ctx: Pick<ExecutableToolContext, 'signal' | 'turnId' | 'origin' | 'trace'>,
  ): Promise<ExecutableToolResult> {
    const policy = resolveSandboxPolicy(this.config, process.cwd());
    if (policy.mode !== 'off') {
      return {
        isError: true,
        output: t('toolsV2.sandbox.codeExecutionBlocked', { mode: policy.mode }),
      };
    }

    const toolExecutor = this.instantiation?.invokeFunction((accessor) =>
      accessor.get(IAgentToolExecutorService),
    );
    const outcome = await runCodeInSubprocess(args.code, {
      timeoutMs: args.timeout_ms,
      signal: ctx.signal,
      onToolCall:
        toolExecutor === undefined
          ? undefined
          : (request) => executeChildToolCall(toolExecutor, request, ctx),
    });

    const parts: string[] = [];
    if (outcome.error !== undefined) {
      parts.push(`error (${outcome.error.kind}): ${outcome.error.message}`);
    } else {
      parts.push(
        outcome.value === undefined
          ? 'value: undefined'
          : `value: ${JSON.stringify(outcome.value)}`,
      );
    }
    if (outcome.logs.length > 0) {
      parts.push(`logs:\n${outcome.logs.join('\n')}`);
    }
    return {
      isError: outcome.error !== undefined,
      output: parts.join('\n'),
    };
  }
}

async function executeChildToolCall(
  toolExecutor: IAgentToolExecutorService,
  request: CodeToolCallRequest,
  parentCtx: Pick<ExecutableToolContext, 'turnId' | 'origin' | 'trace'>,
): Promise<CodeToolCallResult> {
  const childCall: ToolCall = {
    type: 'function',
    id: request.callId,
    name: request.name,
    arguments: encodeChildArguments(request.args),
  };
  let lastResult: ExecutableToolResult | undefined;
  for await (const entry of toolExecutor.execute([childCall], {
    signal: request.signal,
    turnId: parentCtx.turnId ?? 0,
    origin: parentCtx.origin,
    trace: parentCtx.trace,
  })) {
    lastResult = entry.result;
  }
  if (lastResult === undefined) {
    return { ok: false, error: `Tool "${request.name}" produced no result` };
  }
  const text = extractToolOutputText(lastResult.output);
  if (lastResult.isError === true) {
    return { ok: false, error: text.length > 0 ? text : `Tool "${request.name}" failed` };
  }
  return { ok: true, output: text };
}

function encodeChildArguments(args: unknown): string {
  if (args === undefined) return '{}';
  if (typeof args === 'string') return args;
  return JSON.stringify(args);
}

function extractToolOutputText(output: ExecutableToolOutput): string {
  if (typeof output === 'string') return output;
  const parts: string[] = [];
  for (const part of output) {
    if (part.type === 'text') {
      parts.push(part.text);
    } else {
      parts.push(JSON.stringify(part));
    }
  }
  return parts.join('\n');
}
