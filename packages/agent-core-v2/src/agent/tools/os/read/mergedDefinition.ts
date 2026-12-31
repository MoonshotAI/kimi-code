import { z } from 'zod';

import { toInputJsonSchema } from '#/tool/input-schema';
import { ReadInputSchema } from './read';

const MERGED_READ_TITLE = 'ReadTextOrMediaInput';
const MergedReadInputSchema = ReadInputSchema.extend({
  path: z
    .string()
    .describe(
      'Path to a text, image, or video file, or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories are not supported; use `ls` via Bash for a known directory, or Glob for pattern search.',
    ),
}).meta({ title: MERGED_READ_TITLE });

export const MERGED_READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(MergedReadInputSchema);

export function isMergedReadParameters(parameters: Record<string, unknown>): boolean {
  if (parameters['title'] !== undefined) return parameters['title'] === MERGED_READ_TITLE;

  // Before schemas had a title, only the path description distinguished merged Read from text-only Read.
  const properties = parameters['properties'] as { path?: { description?: unknown } } | undefined;
  const description = properties?.path?.description;
  return typeof description === 'string' && description.startsWith('Path to a text, image, or video file,');
}
