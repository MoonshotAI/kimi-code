import { z } from 'zod';

import { toInputJsonSchema } from '#/tool/input-schema';
import { ReadInputSchema } from './read';

const MergedReadInputSchema = ReadInputSchema.extend({
  path: z
    .string()
    .describe(
      'Path to a text, image, or video file, or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories are not supported; use `ls` via Bash for a known directory, or Glob for pattern search.',
    ),
});

export const MERGED_READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(MergedReadInputSchema);
