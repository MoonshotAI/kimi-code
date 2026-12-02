import type { ToolDescription } from '@moonshot-ai/core/llm/message';

import { renderPrompt } from '#/_base/utils/render-prompt';
import type { IConfigService } from '#/app/config/config';
import { MAX_MEDIA_MEGABYTES } from '#/agent/tools/read-media-file/read-media-file';
import { toInputJsonSchema } from '#/tool/input-schema';
import { READ_SECTION, type ReadConfig } from './configSection';
import { DEFAULT_MAX_CHARS, DEFAULT_MAX_CHARS_LIMIT, MergedReadInputSchema } from './read';
import readMergedDescriptionTemplate from './read-merged.md?raw';

const MERGED_READ_PARAMETERS = toInputJsonSchema(MergedReadInputSchema);

export function resolveReadLimits(config?: IConfigService): { defaultMaxChars: number; maxChars: number } {
  const section = config?.get<ReadConfig | undefined>(READ_SECTION);
  const maxChars = section?.maxChars ?? DEFAULT_MAX_CHARS_LIMIT;
  return {
    defaultMaxChars: Math.min(section?.defaultMaxChars ?? DEFAULT_MAX_CHARS, maxChars),
    maxChars,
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
