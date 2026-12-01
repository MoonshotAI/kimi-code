import type { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type AgentTool } from '#/tool/toolContract';

export interface GitHubToolSpec<Input extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly description: string;
  readonly schema: Input;
  readonly method: string;
  readonly path: (args: z.infer<Input>) => string;
  readonly query?: (args: z.infer<Input>) => Record<string, unknown>;
  readonly body?: (args: z.infer<Input>) => unknown;
  readonly accept?: string;
  readonly mutating?: boolean;
  readonly maxBytes?: number;
  readonly shape?: (
    response: { readonly body: string; readonly nextPage?: boolean },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    args: any,
  ) => string | undefined;
  readonly subject: (args: z.infer<Input>) => string;
}

export interface IGitHubTool extends AgentTool {
  readonly _serviceBrand: undefined;
}

export const IGitHubTool = createDecorator<IGitHubTool>('gitHubTool');
