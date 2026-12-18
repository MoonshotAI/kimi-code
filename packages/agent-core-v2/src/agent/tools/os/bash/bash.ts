import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import type { BashPrepared } from './bashTool';

export const BASH_INTERRUPTED_BY_USER = 'Interrupted by user';

export function isBashUserCancellation(reason: unknown): boolean {
  return isUserCancellation(reason) || reason === userCancellationReason().message;
}

export const DEFAULT_TIMEOUT_S = 60;
export const MAX_TIMEOUT_S = 5 * 60;
export const MAX_BACKGROUND_TIMEOUT_S = 24 * 60 * 60;

function timeoutCapS(isBackground: boolean): number {
  return isBackground ? MAX_BACKGROUND_TIMEOUT_S : MAX_TIMEOUT_S;
}

function isValidTimeoutValue(timeout: number, isBackground: boolean): boolean {
  return timeout <= timeoutCapS(isBackground);
}

function timeoutDescription(autoBackgroundOnTimeout: boolean): string {
  const onForegroundTimeout = autoBackgroundOnTimeout
    ? 'A foreground command that hits its timeout is moved to the background instead of being killed.'
    : 'A foreground command that hits its timeout is killed.';
  return `Optional timeout in seconds for the command to execute. Foreground default ${String(DEFAULT_TIMEOUT_S)}s, max ${String(MAX_TIMEOUT_S)}s. ${onForegroundTimeout} Background commands have no timeout by default; pass timeout on a run_in_background command to set a custom background limit (max ${String(MAX_BACKGROUND_TIMEOUT_S)}s).`;
}

export function createBashInputSchema(autoBackgroundOnTimeout = true) {
  return z
    .object({
      command: z.string().min(1, 'Command cannot be empty.').describe('The command to execute.'),
      cwd: z
        .string()
        .optional()
        .describe(
          "The working directory in which to run the command. When omitted, the command runs in the session's working directory.",
        ),
      timeout: z
        .number()
        .int()
        .positive()
        .default(DEFAULT_TIMEOUT_S)
        .describe(timeoutDescription(autoBackgroundOnTimeout))
        .optional(),
      description: z
        .string()
        .optional()
        .describe(
          'A short description for the background task. Required when run_in_background is true.',
        ),
      run_in_background: z
        .boolean()
        .optional()
        .describe('Whether to run the command as a background task.'),
      disable_timeout: z
        .boolean()
        .optional()
        .describe(
          'If true, do not apply a timeout to a background command. Background commands already have no timeout by default, so this is only needed to override a configured timeout.',
        ),
    })
    .superRefine((val, ctx) => {
      if (val.timeout === undefined) return;
      const isBackground = val.run_in_background === true;
      if (!isValidTimeoutValue(val.timeout, isBackground)) {
        const cap = isBackground ? MAX_BACKGROUND_TIMEOUT_S : MAX_TIMEOUT_S;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['timeout'],
          message: `timeout must be ≤ ${String(cap)}s (${isBackground ? 'background' : 'foreground'})`,
        });
      }
    });
}

export const BashInputSchema = createBashInputSchema();

export const BashOutputSchema = z.object({
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
});

export type BashInput = z.infer<typeof BashInputSchema>;
export type BashOutput = z.infer<typeof BashOutputSchema>;

export interface IBashTool extends NativeAgentTool<BashInput, BashPrepared> { readonly _serviceBrand: undefined }
export const IBashTool = createDecorator<IBashTool>('bashTool');
