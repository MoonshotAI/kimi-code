import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type AgentTool } from '#/tool/toolContract';

export const RunCodeInputSchema = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      'The TypeScript/JavaScript program to run. The body executes as an async function, so top-level await and return work. console.log/info/warn/error/debug output is captured.',
    ),
  timeout_ms: z
    .number()
    .int()
    .min(1_000)
    .max(120_000)
    .default(30_000)
    .describe('Execution budget in milliseconds before the worker is terminated (default 30000).'),
});

export interface RunCodeInput {
  code: string;
  timeout_ms: number;
}

export interface CodeToolCallRequest {
  readonly callId: string;
  readonly name: string;
  readonly args: unknown;
  readonly signal: AbortSignal;
}

export interface CodeToolCallResult {
  readonly ok: boolean;
  readonly output?: string;
  readonly error?: string;
}

export interface CodeRunOutcome {
  readonly logs: readonly string[];

  readonly value?: unknown;

  readonly error?: { readonly kind: string; readonly message: string };
}

export interface IRunCodeTool extends AgentTool<RunCodeInput> {
  readonly _serviceBrand: undefined;
}
export const IRunCodeTool = createDecorator<IRunCodeTool>('runCodeTool');
