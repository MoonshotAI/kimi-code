import type { ToolDescription } from '@moonshot-ai/core/llm/message';

import { renderPrompt } from '#/_base/utils/render-prompt';
import type { IConfigService } from '#/app/config/config';
import {
  MAX_MEDIA_MEGABYTES,
  READ_MEDIA_FILE_TOOL_NAME,
} from '#/agent/tools/read-media-file/read-media-file';
import { toInputJsonSchema } from '#/tool/input-schema';
import { READ_SECTION, type ReadConfig } from './configSection';
import {
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_CHARS_LIMIT,
  MergedReadInputSchema,
  ReadInputSchema,
} from './read';
import readMergedDescriptionTemplate from './read-merged.md?raw';
import readDescriptionTemplate from './read.md?raw';

export const READ_PARAMETERS: Record<string, unknown> = toInputJsonSchema(ReadInputSchema);

const MERGED_READ_PARAMETERS = toInputJsonSchema(MergedReadInputSchema);

export function resolveReadLimits(config?: IConfigService): { defaultMaxChars: number; maxChars: number } {
  const section = config?.get<ReadConfig | undefined>(READ_SECTION);
  const maxChars = section?.maxChars ?? DEFAULT_MAX_CHARS_LIMIT;
  return {
    defaultMaxChars: Math.min(section?.defaultMaxChars ?? DEFAULT_MAX_CHARS, maxChars),
    maxChars,
  };
}

export function renderReadDescription(config?: IConfigService): string {
  const limits = resolveReadLimits(config);
  return renderPrompt(readDescriptionTemplate, {
    DEFAULT_MAX_CHARS: limits.defaultMaxChars,
    MAX_CHARS: limits.maxChars,
  });
}

export function textReadToolDefinition(tool: ToolDescription, config?: IConfigService): ToolDescription {
  return {
    ...tool,
    description: renderReadDescription(config),
    parameters: READ_PARAMETERS,
  };
}

export function mergedReadToolDefinition(tool: ToolDescription, config?: IConfigService): ToolDescription {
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
  config?: IConfigService,
): readonly ToolDescription[] {
  if (!tools.some((tool) => tool.name === 'Read')) return tools;
  return tools
    .filter((tool) => tool.name !== READ_MEDIA_FILE_TOOL_NAME)
    .map((tool) => (tool.name === 'Read' ? mergedReadToolDefinition(tool, config) : tool));
}

export function isMergedReadTool(tool: ToolDescription): boolean {
  if (tool.name !== 'Read') return false;
  const properties = tool.parameters['properties'];
  if (typeof properties !== 'object' || properties === null) return false;
  const path = (properties as Record<string, unknown>)['path'];
  return (
    typeof path === 'object' &&
    path !== null &&
    (path as Record<string, unknown>)['description'] === MergedReadInputSchema.shape.path.description
  );
}
