import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import type { SkillPrepared } from './skillTool';

export interface SkillToolInput {
  skill: string;
  path?: string;
  args?: string;
}

export const SkillToolInputSchema: z.ZodType<SkillToolInput> = z.object({
  skill: z
    .string()
    .describe(
      'The exact name of the skill to invoke, copied verbatim from the current skill listing.',
    ),
  path: z
    .string()
    .optional()
    .describe('Optional exact Path from the current skill listing, used to select a same-name variant.'),
  args: z
    .string()
    .optional()
    .describe(
      'Optional argument string for the skill, written like a command line (e.g. `-m "fix bug"`, `123`, a file path). It is split on whitespace (quotes group a token) and expanded into the skill\'s placeholders ($NAME, $1, $ARGUMENTS); if the skill body has no placeholders, the whole string is still appended as a trailing `ARGUMENTS:` line. Omit it only when there is nothing to pass.',
    ),
});

export interface ISkillTool extends NativeAgentTool<SkillToolInput, SkillPrepared> { readonly _serviceBrand: undefined }
export const ISkillTool = createDecorator<ISkillTool>('skillTool');
