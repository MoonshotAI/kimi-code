import { z } from 'zod';

import { createDecorator } from '#/_base/di/instantiation';
import { type NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import type { EditPrepared } from './editTool';

export const EditInputSchema = z.object({
  path: z
    .string()
    .describe(
      'Path to the text file to edit. Relative paths resolve against the working directory; a path outside the working directory must be absolute.',
    ),
  old_string: z
    .string()
    .min(1)
    .describe(
      'Exact content to replace from the Read output view, without the line-number prefix. Use LF for pure CRLF files; use actual \\r escapes where Read shows \\r.',
    ),
  new_string: z
    .string()
    .describe(
      'Replacement text in the same Read output view. LF is written back as CRLF only for pure CRLF files.',
    ),
  replace_all: z
    .boolean()
    .optional()
    .describe('Set true only when every occurrence of old_string should be replaced.'),
  allow_large_delete: z
    .boolean()
    .optional()
    .describe(
      'Set true only when intentionally deleting 3 or more lines with an empty (or whitespace-only) new_string, including cumulative multi-line replace_all matches. Omit for normal edits.',
    ),
});

export type EditInput = z.infer<typeof EditInputSchema>;

export interface IEditTool extends NativeAgentTool<EditInput, EditPrepared> {
  readonly _serviceBrand: undefined;
}
export const IEditTool = createDecorator<IEditTool>('editTool');
