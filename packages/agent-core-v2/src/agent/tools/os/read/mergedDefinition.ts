import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import { z } from 'zod';

import { renderPrompt } from '#/_base/utils/render-prompt';
import type { IConfigService } from '#/app/config/config';
import {
  MAX_MEDIA_MEGABYTES,
  READ_MEDIA_FILE_TOOL_NAME,
} from '#/agent/tools/read-media-file/read-media-file';
import { toInputJsonSchema } from '#/tool/input-schema';
import { resolveReadLimits } from './configSection';
import { READ_TOOL_NAME, ReadInputSchema } from './read';
import readMergedDescriptionTemplate from './read-merged.md?raw';

const MergedReadInputSchema = ReadInputSchema.extend({
  path: z
    .string()
    .describe(
      'Path to a text, image, or video file, or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories are not supported; use `ls` via Bash for a known directory, or Glob for pattern search.',
    ),
});

const MERGED_READ_PARAMETERS = toInputJsonSchema(MergedReadInputSchema);

function mergedReadToolDefinition(tool: ToolDescription, config: IConfigService): ToolDescription {
  const limits = resolveReadLimits(config);
  return {
    ...tool,
    description: renderPrompt(readMergedDescriptionTemplate, {
      DEFAULT_MAX_CHARS: limits.defaultMaxChars,
      MAX_CHARS: limits.maxChars,
      MAX_MEDIA_MEGABYTES,
    }),
    parameters: MERGED_READ_PARAMETERS,
  };
}

export function mergedReadBaseline(
  tools: readonly ToolDescription[],
  config: IConfigService,
): readonly ToolDescription[] {
  if (!tools.some((tool) => tool.name === READ_TOOL_NAME)) return tools;
  return tools
    .filter((tool) => tool.name !== READ_MEDIA_FILE_TOOL_NAME)
    .map((tool) => (tool.name === READ_TOOL_NAME ? mergedReadToolDefinition(tool, config) : tool));
}

export function isMergedReadTool(tool: ToolDescription): boolean {
  if (tool.name !== READ_TOOL_NAME) return false;
  const properties = tool.parameters['properties'];
  if (typeof properties !== 'object' || properties === null) return false;
  const path = (properties as Record<string, unknown>)['path'];
  return (
    typeof path === 'object' &&
    path !== null &&
    (path as Record<string, unknown>)['description'] === MergedReadInputSchema.shape.path.description
  );
}
