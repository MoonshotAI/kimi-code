import { z } from 'zod';

import { toInputJsonSchema } from '#/tool/input-schema';
import { ReadInputSchema } from './read';

// Saved tool definitions distinguish merged and text-only Read only by this path description.
const MERGED_READ_PATH_DESCRIPTION =
  'Path to a text, image, or video file, or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories are not supported; use `ls` via Bash for a known directory, or Glob for pattern search.';

const MergedReadInputSchema = ReadInputSchema.extend({
  path: z.string().describe(MERGED_READ_PATH_DESCRIPTION),
});

export const MERGED_READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(MergedReadInputSchema);

export function isMergedReadParameters(parameters: Record<string, unknown>): boolean {
  const properties = parameters['properties'] as { path?: { description?: unknown } } | undefined;
  return properties?.path?.description === MERGED_READ_PATH_DESCRIPTION;
}
